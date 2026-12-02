// Persistent, explicitly authorized origins and world-to-campaign mappings.
const endpoint="http://127.0.0.1:8766/api/foundry";
const obsEndpoint="http://127.0.0.1:8766/api/obs";
async function obsRequest(b,role,expectedScene,breakMinutes,breakAction,cueId,minutes){
 const headers={"Authorization":"Bearer "+b.secret};
 const write=!!role||!!breakAction;
 const response=await fetch(breakAction?obsEndpoint+"/break":role?obsEndpoint+"/scene":obsEndpoint+"/status?campaign="+encodeURIComponent(b.campaign),{headers:{...headers,...(write?{"Content-Type":"application/json"}:{})},...(write?{method:"POST",body:JSON.stringify({campaign:b.campaign,role,expectedScene,breakMinutes,action:breakAction,cueId,minutes})}:{}),signal:AbortSignal.timeout(5000)});
 if(!response.ok)throw Error((await response.text()).slice(0,200));return response.json();
}
let queue=Promise.resolve();
const serial=fn=>{const task=queue.catch(()=>{}).then(fn);queue=task;return task;};
async function saved(){return (await chrome.storage.local.get("pairings")).pairings||[];}
async function live(){return (await chrome.storage.session.get("connections")).connections||[];}
async function saveLive(connections){await chrome.storage.session.set({connections});}
async function read(tabId){
 const [r]=await chrome.scripting.executeScript({target:{tabId},world:"MAIN",func:()=>{
  const g=globalThis.game,api=g?.modules?.get("greene-gaming-stream-director")?.api?.gmIntegration;
  if(!g?.ready||!g.user?.isGM||!g.world?.id||!api)return null;
  return {origin:location.origin,world:String(g.world.id),snapshot:api.getSnapshot()};
 }});
 return r?.result;
}
const artJobs=new Map(),artRetry=new Map(),artLast=new Map();
function artLog(b,stage,detail=''){const value=stage+' '+detail;if(artLast.get(b.channel)===value)return;artLast.set(b.channel,value);if(artLast.size>128)artLast.delete(artLast.keys().next().value);console.info('[NPC art]',b.campaign,stage,detail);}
async function cacheArt(b,snapshot){
 const npc=snapshot?.available&&snapshot.combat?.active&&snapshot.combat?.npcTurn;
 const sources=[...new Set([npc?.actorImage,npc?.image].filter(src=>typeof src==='string'&&src.length<=4096))];
 if(!sources.length){artLog(b,'No active artwork');return;}
 for(const source of sources)void cacheSource(b,source);
}
async function cacheSource(b,source){
 const key=b.channel+'|'+source;if(artJobs.has(key)||Date.now()<(artRetry.get(key)||0))return;
 const task=(async()=>{
  artLog(b,'Checking cache');
  const url=new URL(source);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)return;
  // Only fetch the exact active token URL in its paired GM page, not arbitrary URLs.
  const headers={'Authorization':'Bearer '+b.secret};
  const route='http://127.0.0.1:8766/api/npc-art';
  const check=await fetch(route+'?campaign='+encodeURIComponent(b.campaign)+'&url='+encodeURIComponent(source),{headers,signal:AbortSignal.timeout(4000)});
  if(check.status===204){artLog(b,'Cache hit');return;}
  if(check.status!==404){artLog(b,'Cache lookup rejected','HTTP '+check.status+' '+(await check.text()).slice(0,120));return;}
  artLog(b,'Cache miss; retrieving in GM page');
  const [r]=await chrome.scripting.executeScript({target:{tabId:b.tabId},world:'MAIN',args:[b.origin,b.world,source],func:async(origin,world,source)=>{
   const g=globalThis.game,api=g?.modules?.get('greene-gaming-stream-director')?.api?.gmIntegration;
   const active=()=>location.origin===origin&&g?.user?.isGM&&String(g.world?.id)===world&&(()=>{const npc=api?.getSnapshot()?.combat?.npcTurn;return npc?.image===source||npc?.actorImage===source;})();
   if(!active())return {error:'GM page or active turn changed before download'};
   const url=new URL(source);
   // Same-origin private assets, or Forge's asset CDN. Never send credentials to arbitrary hosts.
   if(url.origin!==origin&&url.hostname!=='assets.forge-vtt.com')return {error:'Source host not permitted'};
   let response;try{response=await fetch(url.href,{credentials:url.origin===origin?'include':'omit',redirect:'follow',signal:AbortSignal.timeout(6000)});}catch(e){return {error:'GM fetch failed: '+e.name+' '+e.message};}
   // Fetch follows Forge's asset redirects just as the successful GM console request does.
   // Browser credentials remain subject to browser origin/cookie policy.
   let final;try{final=new URL(response.url);}catch{return {error:'Invalid final artwork URL'};}
   if(!['https:','http:'].includes(final.protocol)||final.username||final.password||(final.origin!==origin&&final.hostname!=='assets.forge-vtt.com'))return {error:'Artwork redirect destination not permitted: '+final.hostname};
   const type=(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
   if(!response.ok||!['image/webp','image/png','image/jpeg','image/gif'].includes(type)||!response.body)return {error:'Image response rejected: HTTP '+response.status+' '+type};
   const max=2*1024*1024,reader=response.body.getReader();let size=0;const chunks=[];
   try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>max){await reader.cancel();return {error:'Image exceeds 2 MiB'};}chunks.push(value);}}finally{reader.releaseLock();}
   if(!size||!active())return {error:'Empty image or active turn changed during download'};
   let binary='';for(const chunk of chunks)for(let i=0;i<chunk.length;i+=8192)binary+=String.fromCharCode(...chunk.subarray(i,i+8192));
   return {type,data:btoa(binary),redirected:response.redirected,host:final.hostname};
  }});
  if(!r?.result){artLog(b,'GM script returned no result',r?.error||'');return;}
  if(r.result.error){artLog(b,'GM download rejected',r.result.error);return;}
  artLog(b,'Image retrieved',r.result.type+'; '+r.result.data.length+' base64 characters; '+(r.result.redirected?'redirected to ':'from ')+r.result.host);
  if(!(await live()).some(x=>x.channel===b.channel)){artLog(b,'Pairing changed before upload');return;}
  const result=await fetch(route,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({campaign:b.campaign,url:source,...r.result}),signal:AbortSignal.timeout(5000)});
  if(!result.ok){artLog(b,'Upload rejected','HTTP '+result.status+' '+(await result.text()).slice(0,120));return;}
  artLog(b,'Upload accepted');
 })().catch(e=>console.warn('NPC artwork unavailable:',e.message)).finally(()=>{artJobs.delete(key);artRetry.set(key,Date.now()+10000);if(artRetry.size>256)artRetry.delete(artRetry.keys().next().value);});
 artJobs.set(key,task);
}
async function send(b,snapshot){
 const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+b.secret},body:JSON.stringify({campaign:b.campaign,snapshot}),signal:AbortSignal.timeout(4000)});
 if(!response.ok)throw Error("Local controller rejected bridge: "+response.status);
}
async function install(b){
 await chrome.scripting.executeScript({target:{tabId:b.tabId},world:"ISOLATED",func:(channel)=>{
  globalThis.__rpRelayCleanup?.();
  const relay=e=>{if(e.source===window&&e.data?.kind==="rp-foundry"&&e.data.channel===channel)chrome.runtime.sendMessage({kind:"snapshot",channel,world:e.data.world,snapshot:e.data.snapshot}).catch(()=>{});};
  const obsRelay=e=>{if(e.source!==window||e.origin!==location.origin||e.data?.kind!=="rp-obs-request"||e.data.channel!==channel)return;
   const {id,world,role,expectedScene,breakMinutes,breakAction,cueId,minutes}=e.data;
   if(typeof id!=="string"||id.length>100)return;
   chrome.runtime.sendMessage({kind:"obs",channel,world,role,expectedScene,breakMinutes,breakAction,cueId,minutes}).then(result=>window.postMessage({kind:"rp-obs-response",channel,id,result},location.origin)).catch(()=>{});
  };
  window.addEventListener("message",relay);window.addEventListener("message",obsRelay);
  globalThis.__rpRelayCleanup=()=>{window.removeEventListener("message",relay);window.removeEventListener("message",obsRelay);};
 },args:[b.channel]});
 await chrome.scripting.executeScript({target:{tabId:b.tabId},world:"MAIN",func:(channel,world)=>{
  globalThis.__rpFoundryCleanup?.();
  const g=globalThis.game,api=g?.modules?.get("greene-gaming-stream-director")?.api?.gmIntegration;
  if(!g?.user?.isGM||String(g.world?.id)!==world||!api)throw Error("Wrong Foundry world or GM API unavailable");
  const emit=snapshot=>{if(globalThis.game?.user?.isGM&&String(globalThis.game?.world?.id)===world)window.postMessage({kind:"rp-foundry",channel,world,snapshot},location.origin);};
  const stop=api.subscribe(emit);
  const heartbeat=setInterval(()=>emit(api.getSnapshot()),3000);
  const production=g.modules.get("greene-gaming-stream-director")?.api?.obsProduction;
  const detachProduction=production?.attach?.({request:({role,expectedScene,breakMinutes,breakAction,cueId,minutes}={})=>new Promise((resolve,reject)=>{
   if(!globalThis.game?.user?.isGM||String(globalThis.game?.world?.id)!==world){reject(Error("Wrong GM world"));return;}
   const id=crypto.randomUUID();
   const cleanup=()=>{clearTimeout(timeout);window.removeEventListener("message",response);};
   const response=e=>{if(e.source!==window||e.origin!==location.origin||e.data?.kind!=="rp-obs-response"||e.data.channel!==channel||e.data.id!==id)return;cleanup();const result=e.data.result;if(result?.error)reject(Error(result.error));else resolve(result?.status);};
   const timeout=setTimeout(()=>{cleanup();reject(Error("OBS bridge timed out"));},6000);
   window.addEventListener("message",response);window.postMessage({kind:"rp-obs-request",channel,id,world,role,expectedScene,breakMinutes,breakAction,cueId,minutes},location.origin);
  })});
  globalThis.__rpFoundryCleanup=()=>{stop();clearInterval(heartbeat);detachProduction?.();};
 },args:[b.channel,b.world]});
}
async function detach(b){
 try{await chrome.scripting.executeScript({target:{tabId:b.tabId},world:"MAIN",func:()=>globalThis.__rpFoundryCleanup?.()});}catch{}
 try{await chrome.scripting.executeScript({target:{tabId:b.tabId},world:"ISOLATED",func:()=>globalThis.__rpRelayCleanup?.()});}catch{}
 try{await send(b,{apiVersion:1,available:false});}catch{}
}
async function removeWhere(predicate){
 const connections=await live(),removed=connections.filter(predicate);
 await saveLive(connections.filter(b=>!predicate(b)));
 for(const b of removed)await detach(b);
}
async function connect(tabId,identity,pairing){
 if(!identity?.snapshot?.available)return;
 const existing=(await live()).find(b=>b.tabId===tabId&&b.origin===identity.origin&&b.world===identity.world&&b.campaign===pairing.campaign);
 if(existing)return;
 await removeWhere(b=>b.tabId===tabId||b.campaign===pairing.campaign);
 const b={...pairing,tabId,channel:crypto.randomUUID()};
 await send(b,identity.snapshot);
 await saveLive([...(await live()),b]);
 try{await install(b);}catch(e){await removeWhere(x=>x.channel===b.channel);throw e;}
}
async function reconcile(){
 const pairings=await saved();
 const tabs=await chrome.tabs.query({});
 const connections=await live();
 for(const b of connections){
  const tab=tabs.find(t=>t.id===b.tabId);
  if(!tab||!pairings.some(p=>p.origin===b.origin&&p.world===b.world&&p.campaign===b.campaign&&p.secret===b.secret)||!tab.url?.startsWith(b.origin+"/")){
   await removeWhere(x=>x.channel===b.channel);continue;
  }
  try{
   const identity=await read(b.tabId);
   if(!identity?.snapshot?.available||identity.origin!==b.origin||identity.world!==b.world){await removeWhere(x=>x.channel===b.channel);continue;}
   await send(b,identity.snapshot);void cacheArt(b,identity.snapshot);
   // A reload can destroy the page subscription without changing the tab ID.
   await install(b);
  }catch{await removeWhere(x=>x.channel===b.channel);}
 }
 for(const tab of tabs){
  if(!tab.url||tab.status!=="complete"||(await live()).some(b=>b.tabId===tab.id))continue;
  let origin;try{origin=new URL(tab.url).origin;}catch{continue;}
  if(!pairings.some(p=>p.origin===origin))continue;
  try{
   const identity=await read(tab.id);
   const p=pairings.find(p=>p.origin===identity?.origin&&p.world===identity?.world);
   if(p&&!(await live()).some(b=>b.campaign===p.campaign))await connect(tab.id,identity,p);
  }catch{}
 }
}
async function start(){console.info('[NPC art] Foundry Bridge 1.5.0 diagnostics enabled');await chrome.alarms.create("heartbeat",{periodInMinutes:0.5});await reconcile();}
chrome.runtime.onInstalled.addListener(()=>void serial(start));
chrome.runtime.onStartup.addListener(()=>void serial(start));
chrome.alarms.onAlarm.addListener(a=>{if(a.name==="heartbeat")void serial(reconcile);});
chrome.tabs.onUpdated.addListener((tabId,change)=>{if(change.status==="loading"||change.url)void serial(()=>removeWhere(b=>b.tabId===tabId));if(change.status==="complete")void serial(reconcile);});
chrome.tabs.onRemoved.addListener(tabId=>void serial(()=>removeWhere(b=>b.tabId===tabId)));
chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
 if(sender.id!==chrome.runtime.id)return;
 if(sender.tab){
  if(!["snapshot","obs"].includes(msg.kind)||sender.frameId!==0)return;
  serial(async()=>{
   const b=(await live()).find(b=>b.tabId===sender.tab.id&&b.channel===msg.channel&&b.world===msg.world&&sender.origin===b.origin);
   if(!b)return {error:"GM bridge unavailable"};
   if(msg.kind==="obs"){const identity=await read(b.tabId);if(!identity?.snapshot?.available||identity.origin!==b.origin||identity.world!==b.world)return {error:"GM bridge unavailable"};return {status:await obsRequest(b,msg.role,msg.expectedScene,msg.breakMinutes,msg.breakAction,msg.cueId,msg.minutes)};}
   try{await send(b,msg.snapshot);void cacheArt(b,msg.snapshot);return {ok:true};}catch(e){await removeWhere(x=>x.channel===b.channel);return {error:e.message};}
  }).then(reply,e=>reply({error:e.message}));return true;
 }
 serial(async()=>{
  if(msg.kind==="status"){
   const pairings=await saved(),connections=await live();
   return {pairings:pairings.map(({origin,world,campaign})=>({origin,world,campaign,connected:connections.some(b=>b.origin===origin&&b.world===world&&b.campaign===campaign)}))};
  }
  if(msg.kind==="connect"){
   const identity=await read(msg.tabId);
   if(!identity?.snapshot?.available)throw Error("Open the GM browser and enable Stream Director GM portrait integration first");
   if(!await chrome.permissions.contains({origins:[identity.origin+"/*"]}))throw Error("Allow access to this Foundry site for automatic reconnection");
   const b={origin:identity.origin,world:identity.world,campaign:msg.campaign,secret:msg.secret};
   // Verify the credential before replacing any saved mapping.
   await send(b,identity.snapshot);
   await removeWhere(x=>x.campaign===b.campaign||x.origin===b.origin&&x.world===b.world);
   const pairings=(await saved()).filter(p=>p.campaign!==b.campaign&&!(p.origin===b.origin&&p.world===b.world));
   await chrome.storage.local.set({pairings:[...pairings,b]});
   await connect(msg.tabId,identity,b);await chrome.alarms.create("heartbeat",{periodInMinutes:0.5});
   return {status:"Paired and connected"};
  }
  if(msg.kind==="forget"){
   const match=p=>p.origin===msg.origin&&p.world===msg.world;
   const pairings=(await saved()).filter(p=>!match(p));
   await chrome.storage.local.set({pairings});
   await removeWhere(match);
   if(!pairings.some(p=>p.origin===msg.origin))await chrome.permissions.remove({origins:[msg.origin+"/*"]});
   return {status:"Unpaired"};
  }
  if(msg.kind==="reconnect"){await reconcile();return {status:"Reconnect check complete"};}
  return {error:"Unknown request"};
 }).then(reply,e=>reply({error:e.message}));return true;
});
