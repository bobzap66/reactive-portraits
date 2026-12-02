// Independent attack/release timers. Duplicate events never restart a timer.
function createVoiceSpeakers({onChange, attackMs=100, releaseMs=500, schedule=setTimeout, cancel=clearTimeout}) {
  const entries=new Map();
  const snapshot=()=>[...entries].filter(([,e])=>e.lit).map(([id])=>id);
  function change(id, speaking) {
    if (!id) return;
    let e=entries.get(id);
    if (!e) { if (!speaking) return; e={speaking:false,lit:false,timer:null}; entries.set(id,e); }
    if (e.speaking===speaking) return;
    e.speaking=speaking;
    if(e.timer!==null) cancel(e.timer);
    e.timer=null;
    if(speaking===e.lit) { if(!speaking) entries.delete(id); return; }
    if(!speaking&&!e.lit){entries.delete(id);return;}
    const apply=()=>{if(entries.get(id)!==e||e.speaking!==speaking)return;e.timer=null;e.lit=speaking;if(!speaking)entries.delete(id);onChange(snapshot());};
    const delay=speaking?attackMs:releaseMs;
    if(delay<=0)apply();else e.timer=schedule(apply,delay);
  }
  function reset(){for(const e of entries.values())if(e.timer!==null)cancel(e.timer);entries.clear();onChange([]);}
  return {change,reset,snapshot};
}
module.exports={createVoiceSpeakers};
