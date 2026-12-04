const test=require('node:test');
const assert=require('node:assert/strict');
const {createVoiceSpeakers}=require('../voice-speakers.cjs');
function harness(){
 let now=0,id=0;const jobs=new Map(),events=[];
 const voice=createVoiceSpeakers({onChange:s=>events.push(s),schedule:(fn,ms)=>{jobs.set(++id,{fn,at:now+ms});return id;},cancel:id=>jobs.delete(id)});
 function tick(ms){const end=now+ms;for(;;){const next=[...jobs].filter(([,j])=>j.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;now=next[1].at;jobs.delete(next[0]);next[1].fn();}now=end;}
 return {voice,tick,events};
}
test('overlapping speakers stay independent',()=>{const {voice,tick}=harness();voice.change('a',true);tick(100);voice.change('b',true);tick(100);assert.deepEqual(voice.snapshot(),['a','b']);voice.change('b',false);tick(500);assert.deepEqual(voice.snapshot(),['a']);});
test('brief pauses do not extinguish the portrait',()=>{const {voice,tick}=harness();voice.change('a',true);tick(100);voice.change('a',false);tick(250);voice.change('a',true);tick(500);assert.deepEqual(voice.snapshot(),['a']);});
test('short noise and duplicate starts',()=>{const {voice,tick}=harness();voice.change('a',true);tick(60);voice.change('a',true);tick(40);assert.deepEqual(voice.snapshot(),['a']);voice.change('b',true);tick(50);voice.change('b',false);tick(500);assert.deepEqual(voice.snapshot(),['a']);});
test('reset cancels pending events',()=>{const {voice,tick}=harness();voice.change('a',true);voice.reset();tick(1000);assert.deepEqual(voice.snapshot(),[]);});
