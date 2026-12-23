const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { configuredModes, parseArgs, resolveMode, waitForReady } = require('../launcher.cjs');

test('detects configured bridges without accepting example placeholders or malformed files', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-launcher-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(configuredModes(dir), []);
  fs.writeFileSync(path.join(dir, 'discord-bridge.config.json'), JSON.stringify({token:'PASTE_DISCORD_BOT_TOKEN_HERE',guildId:'123'}));
  fs.writeFileSync(path.join(dir, 'discord-rpc.config.json'), '{invalid');
  assert.deepEqual(configuredModes(dir), []);
  fs.writeFileSync(path.join(dir, 'discord-bridge.config.json'), JSON.stringify({token:'test-value',guildId:'123'}));
  assert.deepEqual(configuredModes(dir), ['bot']);
  fs.writeFileSync(path.join(dir, 'discord-rpc.config.json'), JSON.stringify({clientId:'123',clientSecret:'test-value',redirectUri:'http://127.0.0.1/callback'}));
  assert.deepEqual(configuredModes(dir), ['bot','rpc']);
});

test('select one configured bridge, manual fallback, or prompt exactly once for ambiguity', () => {
  assert.equal(resolveMode([], undefined), 'manual');
  assert.equal(resolveMode(['bot'], undefined), 'bot');
  assert.equal(resolveMode(['rpc'], undefined), 'rpc');
  assert.equal(resolveMode(['bot','rpc'], undefined), null);
  assert.equal(resolveMode(['bot','rpc'], 'rpc'), 'rpc');
  assert.equal(resolveMode(['bot'], 'rpc'), 'bot');
  assert.equal(resolveMode(['bot','rpc'], 'manual'), 'manual');
  assert.equal(resolveMode(['bot','rpc'], 'rpc', 'choose'), null);
  assert.equal(resolveMode(['bot','rpc'], 'rpc', 'bot'), 'bot');
  assert.equal(resolveMode(['bot'], 'bot', 'manual'), 'manual');
  assert.throws(() => resolveMode(['bot'], undefined, 'rpc'), /missing or incomplete/);
});

test('launcher arguments are explicit and reject conflicting modes', () => {
  assert.deepEqual(parseArgs([]), {choice:undefined,openBrowser:true});
  assert.deepEqual(parseArgs(['--bot','--no-browser']), {choice:'bot',openBrowser:false});
  assert.throws(() => parseArgs(['--bot','--rpc']), /Usage/);
  assert.throws(() => parseArgs(['--unknown']), /Usage/);
});

test('only the controller readiness message releases startup; listeners clean up', async () => {
  const child = new EventEmitter();
  let resolved = false;
  const ready = waitForReady(child, 100).then(() => { resolved = true; });
  child.emit('message', {type:'other'});
  await Promise.resolve();
  assert.equal(resolved, false);
  child.emit('message', {type:'reactive-portraits-ready'});
  await ready;
  assert.equal(resolved, true);
  assert.equal(child.listenerCount('message'), 0);
  assert.equal(child.listenerCount('exit'), 0);
});

test('startup fails on child exit, spawn error, or missing readiness', async () => {
  const exited = new EventEmitter();
  const early = waitForReady(exited, 100);
  exited.emit('exit', 1);
  await assert.rejects(early, /exited before startup/);
  const failed = new EventEmitter();
  const failedStartup = waitForReady(failed, 100);
  failed.emit('error', Error('spawn failed'));
  await assert.rejects(failedStartup, /spawn failed/);
  await assert.rejects(waitForReady(new EventEmitter(), 10), /did not become ready/);
});
