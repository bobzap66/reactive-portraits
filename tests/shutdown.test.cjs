const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { registerShutdown, stopChild, leaveBotVoice, stopMessage } = require('../shutdown.cjs');

test('shutdown handles IPC, shared console signal and parent disconnect exactly once', () => {
  const target = new EventEmitter();
  target.connected = true;
  let requests = 0;
  registerShutdown(() => requests++, target);
  target.emit('message', {type:'other'});
  assert.equal(requests,0);
  target.emit('message',{type:stopMessage});
  target.emit('SIGINT');
  target.emit('disconnect');
  assert.equal(requests,1);
});

test('launcher requests graceful IPC before killing a child', async () => {
  const child = new EventEmitter();
  child.connected = true;
  child.kill = () => assert.fail('must not kill a graceful child');
  child.send = message => {
    assert.deepEqual(message,{type:stopMessage});
    setImmediate(() => child.emit('exit',0,null));
  };
  assert.equal(await stopChild(child,100),true);
  assert.equal(child.listenerCount('exit'),0);
});

test('launcher force-stops a stuck child after the deadline', async () => {
  const child = new EventEmitter();
  child.connected = true;
  const calls = [];
  child.send = () => calls.push('send');
  child.kill = () => calls.push('kill');
  assert.equal(await stopChild(child,10),false);
  assert.deepEqual(calls,['send','kill']);
  assert.equal(await stopChild({exitCode:0}),true);
});

test('real Node child handles IPC shutdown without force termination', async t => {
  const modulePath = path.join(__dirname,'..','shutdown.cjs');
  const child = spawn(process.execPath,['-e', `require(${JSON.stringify(modulePath)}).registerShutdown(()=>process.exit(0)); process.send({ready:true});`], {stdio:['ignore','ignore','ignore','ipc']});
  t.after(()=>{if(child.exitCode===null)child.kill();});
  await new Promise((resolve,reject)=>{
    child.once('error',reject);
    child.once('message',resolve);
    child.once('exit',code=>reject(Error('Child ended before ready: '+code)));
  });
  assert.equal(await stopChild(child,1500),true);
});

test('bot leaves before gateway closes and waits for its own guild departure, not another user', async () => {
  const client = new EventEmitter();
  client.user = {id:'bot'};
  let destroyed = false;
  const connection = {destroy() {destroyed=true;}};
  let finished = false;
  const leaving = leaveBotVoice(client,connection,'guild',100).then(value=>{finished=true;return value;});
  assert.equal(destroyed,true);
  client.emit('voiceStateUpdate',{}, {id:'player',guild:{id:'guild'},channelId:null});
  client.emit('voiceStateUpdate',{}, {id:'bot',guild:{id:'other'},channelId:null});
  client.emit('voiceStateUpdate',{}, {id:'bot',guild:{id:'guild'},channelId:'voice'});
  await Promise.resolve();
  assert.equal(finished,false);
  client.emit('voiceStateUpdate',{}, {id:'bot',guild:{id:'guild'},channelId:null});
  assert.equal(await leaving,'confirmed');
  assert.equal(client.listenerCount('voiceStateUpdate'),0);
});

test('voice departure timeout is explicitly unconfirmed; no connection skips leave', async () => {
  const client = new EventEmitter(); client.user={id:'bot'};
  assert.equal(await leaveBotVoice(client,{destroy(){}},'guild',10),'unconfirmed');
  assert.equal(client.listenerCount('voiceStateUpdate'),0);
  assert.equal(await leaveBotVoice(client,null,'guild'),'not-connected');
  await assert.rejects(leaveBotVoice(client,{destroy(){throw Error('adapter failed');}},'guild'),/adapter failed/);
  assert.equal(client.listenerCount('voiceStateUpdate'),0);
});
