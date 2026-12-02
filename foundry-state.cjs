const { timingSafeEqual }=require('node:crypto');
const safeId=v=>typeof v==='string'&&v.length>0&&v.length<=200;
const number=v=>typeof v==='number'&&Number.isFinite(v);
function matchesSecret(provided,expected){
 if(typeof provided!=='string'||typeof expected!=='string'||!expected)return false;
 const a=Buffer.from(provided),b=Buffer.from(expected);
 return a.length===b.length&&timingSafeEqual(a,b);
}
function sanitizeNpcImage(src){
 if(typeof src!=='string'||!src.trim()||src.length>4096)return null;
 try{const url=new URL(src);if(!['http:','https:'].includes(url.protocol)||url.username||url.password||/\.(?:webm|mp4|mov|m4v|ogv)$/i.test(url.pathname))return null;return url.href.length<=4096?url.href:null;}catch{return null;}
}
function sanitizeSnapshot(value){
 if(!value||value.apiVersion!==1||typeof value.available!=='boolean')throw Error('Unsupported snapshot');
 if(!value.available)return {available:false,combat:{active:false},characters:[]};
 if(!Array.isArray(value.characters)||value.characters.length>200)throw Error('Invalid characters');
 const active=value.combat?.active===true;
 const rows=[];
 for(const c of value.characters){
  if(!safeId(c?.actorUuid)||typeof c.name!=='string')continue;
  const h=c.health;
  const health=h&&number(h.value)&&number(h.max)&&h.max>0?{value:Math.max(0,h.value),max:h.max,temp:number(h.temp)?Math.max(0,h.temp):null}:null;
  rows.push({actorUuid:c.actorUuid,name:c.name.slice(0,120),health,inCombat:active&&c.inCombat===true,activeTurn:active&&c.inCombat===true&&c.activeTurn===true});
 }
 const npc=value.combat?.npcTurn;
 const npcTurn=active&&!rows.some(c=>c.activeTurn)&&npc&&['enemy','ally','neutral'].includes(npc.disposition)?{name:typeof npc.name==='string'&&npc.name.trim()?npc.name.trim().slice(0,120):null,disposition:npc.disposition,image:sanitizeNpcImage(npc.image),...(typeof npc.name==='string'&&npc.name.trim()&&npc.actorImage?{actorImage:sanitizeNpcImage(npc.actorImage)}:{})}:null;
 return {available:true,combat:{active,npcTurn},characters:rows};
}
function createStore({ttl=12000,now=Date.now}={}){
 const states=new Map();
 return {
  put(campaign,snapshot){states.set(campaign,{snapshot:sanitizeSnapshot(snapshot),at:now()});},
  get(campaign){const entry=states.get(campaign);return entry&&now()-entry.at<ttl?entry.snapshot:{available:false,combat:{active:false},characters:[]};},
  clear(){states.clear();}
 };
}
module.exports={matchesSecret,sanitizeSnapshot,createStore};

// Only currently allowed sources may be retrieved or served. Preference defaults to token for existing campaigns.
function npcSources(campaign,npc){if(!campaign?.foundryEnabled||campaign.foundryNpcTurn!==true||!npc||campaign.npcArtwork==='none')return [];return [...new Set([...(campaign.npcArtwork==='actor'?[npc.actorImage]:[]),npc.image].filter(Boolean))];}
module.exports.npcSources=npcSources;
