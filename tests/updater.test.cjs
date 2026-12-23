const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { updateCheckout, installDependencies } = require('../updater.cjs');

const silent = () => {};
function git(dir, ...args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim();
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-update-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const upstream = path.join(dir, 'upstream'), local = path.join(dir, 'local');
  fs.mkdirSync(upstream);
  git(upstream, 'init', '-b', 'main');
  git(upstream, 'config', 'user.name', 'Updater Test');
  git(upstream, 'config', 'user.email', 'updater@example.invalid');
  fs.writeFileSync(path.join(upstream, 'app.js'), 'first\n');
  fs.writeFileSync(path.join(upstream, '.gitignore'), 'campaigns.json\nreactive-state.json\n');
  git(upstream, 'add', '.');
  git(upstream, 'commit', '-m', 'Initial');
  git(dir, 'clone', upstream, local);
  git(local, 'config', 'user.name', 'Updater Test');
  git(local, 'config', 'user.email', 'updater@example.invalid');
  const initial = git(local, 'rev-parse', 'HEAD');
  const update = () => updateCheckout(local, {log:silent});
  function upstreamCommit(name = 'app.js', content = 'second\n', force = false) {
    fs.writeFileSync(path.join(upstream, name), content);
    git(upstream, 'add', ...(force ? ['-f'] : []), name);
    git(upstream, 'commit', '-m', 'Upstream update');
    return git(upstream, 'rev-parse', 'HEAD');
  }
  return {local, upstream, initial, update, upstreamCommit};
}

test('fast-forwards main and leaves private config and custom untracked portraits intact', async t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.local, 'campaigns.json'), 'private settings');
  fs.writeFileSync(path.join(f.local, 'custom-portrait.webp'), 'portrait bytes');
  const target = f.upstreamCommit();
  assert.deepEqual(await f.update(), {updated:true,before:f.initial,after:target});
  assert.equal(git(f.local, 'rev-parse', 'HEAD'), target);
  assert.equal(fs.readFileSync(path.join(f.local, 'campaigns.json'),'utf8'), 'private settings');
  assert.equal(fs.readFileSync(path.join(f.local, 'custom-portrait.webp'),'utf8'), 'portrait bytes');
  assert.deepEqual(await f.update(), {updated:false,before:target,after:target});
});

test('does not overwrite tracked local changes or local commits', async t => {
  const f = fixture(t);
  f.upstreamCommit();
  fs.writeFileSync(path.join(f.local, 'app.js'), 'local edits\n');
  await assert.rejects(f.update(), /local changes/);
  assert.equal(git(f.local, 'rev-parse', 'HEAD'), f.initial);
  assert.equal(fs.readFileSync(path.join(f.local, 'app.js'),'utf8'), 'local edits\n');
  git(f.local, 'add', 'app.js');
  git(f.local, 'commit', '-m', 'Local commit');
  const localHead = git(f.local, 'rev-parse', 'HEAD');
  await assert.rejects(f.update(), /local commits/);
  assert.equal(git(f.local, 'rev-parse', 'HEAD'), localHead);
});

test('does not overwrite ignored private files even if a remote commit tracks the same path', async t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.local, 'campaigns.json'), 'my private campaigns');
  f.upstreamCommit('campaigns.json','upstream data',true);
  await assert.rejects(f.update(), /overwritten|would be lost|merge/i);
  assert.equal(git(f.local, 'rev-parse', 'HEAD'), f.initial);
  assert.equal(fs.readFileSync(path.join(f.local, 'campaigns.json'),'utf8'), 'my private campaigns');
});

test('refuses a conflicting untracked custom portrait', async t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.local, 'custom-portrait.webp'), 'my artwork');
  f.upstreamCommit('custom-portrait.webp','upstream art');
  await assert.rejects(f.update(), /overwritten|would be lost|merge/i);
  assert.equal(git(f.local, 'rev-parse', 'HEAD'), f.initial);
  assert.equal(fs.readFileSync(path.join(f.local, 'custom-portrait.webp'),'utf8'), 'my artwork');
});

test('does not update a feature branch or merge when startup safety check fails', async t => {
  const f = fixture(t);
  f.upstreamCommit();
  git(f.local,'checkout','-b','testing');
  await assert.rejects(f.update(), /main branch/);
  git(f.local,'checkout','main');
  await assert.rejects(updateCheckout(f.local,{log:silent,beforeMerge:async()=>{throw Error('Controller started');}}), /Controller started/);
  assert.equal(git(f.local,'rev-parse','HEAD'), f.initial);
});

test('dependency installs are skipped only after successful installation of matching files', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-deps-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'package.json'),'{}');
  fs.writeFileSync(path.join(dir,'package-lock.json'),'first');
  let installs = 0;
  const install = () => {
    installs++;
    fs.mkdirSync(path.join(dir,'node_modules','ws'),{recursive:true});
    fs.writeFileSync(path.join(dir,'node_modules','ws','package.json'),'{}');
  };
  const opts = {log:silent,install};
  assert.equal(installDependencies(dir,opts),true);
  assert.equal(installDependencies(dir,opts),false);
  fs.writeFileSync(path.join(dir,'package-lock.json'),'updated');
  assert.throws(()=>installDependencies(dir,{log:silent,install:()=>{throw Error('npm failed');}}),/npm failed/);
  assert.equal(installDependencies(dir,opts),true);
  assert.equal(installs,2);
});
