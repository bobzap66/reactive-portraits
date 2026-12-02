const {sanitizeSnapshot}=require('./foundry-state.cjs');
const steps=['player','enemy','enemy2','ally','neutral','hidden','missing','broken','player','end'];
const scenarios={
 cycle:steps,
 consecutive:['player','enemy','enemy2','player','end'],
 privacy:['enemy','hidden','player','end'],
 artwork:['enemy','missing','broken','enemy2','end']
};
function createCombatSimulator({now=Date.now,ttl=15000}={}){
 let session=null;
 function current(){if(session&&now()-session.touched>=ttl)session=null;return session;}
 function start(campaign,people,base){
  const seen=new Set(),roster=people.filter(p=>p.foundryActorUuid&&!seen.has(p.foundryActorUuid)&&seen.add(p.foundryActorUuid)).map(p=>({actorUuid:p.foundryActorUuid,name:String(p.name||'Character')}));
  session={campaign,roster,base,touched:now(),step:'end',player:roster[0]?.actorUuid??null};
 }
 function stop(){session=null;}
 function touch(campaign){const s=current();if(!s||s.campaign!==campaign)return false;s.touched=now();return true;}
 function set(campaign,step,player){
  const s=current();if(!s||s.campaign!==campaign)throw Error('Start combat simulator first');
  if(!steps.includes(step))throw Error('Unknown combat step');
  if(step==='player'&&(!player||!s.roster.some(p=>p.actorUuid===player)))throw Error('Choose a mapped player character');
  s.step=step;if(step==='player')s.player=player;s.touched=now();
 }
 function snapshot(campaign){
  const s=current();if(!s||s.campaign!==campaign)return null;
  const active=s.step!=='end';
  const img=name=>new URL('/assets/combat-test/'+name+'.svg',s.base).href;
  const npc={
   enemy:{name:'Training Sentinel',disposition:'enemy',image:img('sentinel'),actorImage:img('guard')},
   enemy2:{name:'Clockwork Hound',disposition:'enemy',image:img('hound')},
   ally:{name:'Friendly Guard',disposition:'ally',image:img('guard')},
   neutral:{name:'Neutral Observer',disposition:'neutral',image:img('guard')},
   missing:{name:'Enemy without artwork',disposition:'enemy',image:null},
   broken:{name:'Enemy with broken artwork',disposition:'enemy',image:img('intentionally-missing')}
  }[s.step]||null;
  const characters=s.roster.map(p=>({...p,inCombat:active,activeTurn:s.step==='player'&&s.player===p.actorUuid,health:null}));
  return {...sanitizeSnapshot({apiVersion:1,available:true,combat:{active,npcTurn:npc},characters}),simulated:true};
 }
 function status(){const s=current();return s?{campaign:s.campaign,step:s.step,player:s.player,roster:s.roster}:null;}
 return {start,stop,touch,set,snapshot,status};
}
module.exports={createCombatSimulator,scenarios};
