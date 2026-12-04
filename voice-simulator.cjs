const {createVoiceSpeakers}=require('./voice-speakers.cjs');
const scenarios={
  conversation:[[0,0,true],[1200,0,false],[1700,1,true],[2900,1,false],[3500,2,true],[4700,2,false]],
  interruption:[[0,0,true],[1000,1,true],[2200,1,false],[3800,0,false]],
  laughter:[[0,0,true],[100,1,true],[200,2,true],[300,3,true],[1600,1,false],[2000,0,false],[2400,2,false],[2800,3,false]],
  rapid:[[0,0,true],[350,0,false],[400,1,true],[750,1,false],[800,2,true],[1150,2,false],[1200,0,true],[1550,0,false]],
  pauses:[[0,0,true],[800,0,false],[1100,0,true],[1900,0,false],[2600,0,true],[3400,0,false]]
};
function createSimulator({publish,schedule=setTimeout,cancel=clearTimeout,attackMs=100,releaseMs=500}){
 let campaign=null,people=[],jobs=[],running=null,raw=new Set();
 const voice=createVoiceSpeakers({attackMs,releaseMs,schedule,cancel,onChange:ids=>{if(campaign)publish(campaign,ids);}});
 function stop(){for(const j of jobs)cancel(j);jobs=[];running=null;raw.clear();voice.reset();campaign=null;people=[];}
 function start(id,ids){stop();campaign=id;people=[...new Set(ids)];voice.reset();}
 function change(id,on){if(!campaign||!people.includes(id))throw Error('Unknown simulated participant');if(on)raw.add(id);else raw.delete(id);voice.change(id,on);}
 function run(name){if(!campaign)throw Error('Start simulator first');const steps=scenarios[name];if(!steps)throw Error('Unknown scenario');if(people.length<2)throw Error('At least two participants required');for(const j of jobs)cancel(j);jobs=[];raw.clear();voice.reset();running=name;
  const valid=steps.filter(([,i])=>i<people.length);
  for(const [ms,i,on] of valid)jobs.push(schedule(()=>change(people[i],on),ms));
  jobs.push(schedule(()=>{running=null;jobs=[];},Math.max(...valid.map(s=>s[0]))+releaseMs+100));
 }
 function status(){return {campaign,running,raw:[...raw],active:voice.snapshot()};}
 return {start,stop,change,run,status};
}
module.exports={createSimulator,scenarios};
