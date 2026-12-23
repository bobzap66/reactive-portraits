const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { portInUse } = require('./launcher.cjs');

const root = __dirname;
const stampName = '.reactive-portraits-lock-sha';

function git(directory, args, timeout = 15000) {
  const result = spawnSync('git', args, {
    cwd: directory, encoding: 'utf8', timeout,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    windowsHide: true,
  });
  if (result.error?.code === 'ENOENT') throw Error('Git is required to update this installation. Install Git for Windows and try again.');
  if (result.error) throw Error('Git command failed: ' + result.error.message);
  if (result.status !== 0) throw Error((result.stderr || result.stdout || 'Git command failed.').trim());
  return result.stdout.trim();
}

function sameDirectory(a, b) {
  const x = fs.realpathSync(a), y = fs.realpathSync(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

function checkCheckout(directory) {
  let top;
  try { top = git(directory, ['rev-parse', '--show-toplevel']); }
  catch (error) { throw Error('This updater requires a Git clone of Reactive Portraits. ' + error.message); }
  if (!sameDirectory(top, directory)) throw Error('The updater must run from the root of the Reactive Portraits repository.');
  if (git(directory, ['branch', '--show-current']) !== 'main') {
    throw Error('Switch to the main branch before updating. No changes were made.');
  }
  if (git(directory, ['status', '--porcelain', '--untracked-files=no'])) {
    throw Error('Tracked files have local changes. Commit or back them up and resolve those changes before updating. No changes were made.');
  }
  // A clean-looking checkout can still be in the middle of a Git operation.
  for (const marker of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply']) {
    const operation = git(directory, ['rev-parse', '--git-path', marker]);
    if (fs.existsSync(path.resolve(directory, operation))) {
      throw Error('Finish or abort the existing Git operation before updating.');
    }
  }
}

async function ensureStopped() {
  if (await portInUse()) throw Error('Reactive Portraits is running or port 8766 is occupied. Stop the controller and voice bridge before updating.');
}

async function updateCheckout(directory, { beforeMerge = async () => {}, log = console.log } = {}) {
  checkCheckout(directory);
  const before = git(directory, ['rev-parse', 'HEAD']);
  log('Checking GitHub for updates...');
  // Fetch only main, and do not force a rewritten upstream history.
  git(directory, ['fetch', '--no-tags', 'origin', 'refs/heads/main:refs/remotes/origin/main'], 45000);
  const target = git(directory, ['rev-parse', 'refs/remotes/origin/main']);
  const [ahead, behind] = git(directory, ['rev-list', '--left-right', '--count', before + '...' + target]).split(/\s+/).map(Number);
  if (ahead > 0) throw Error('Your main branch contains local commits not on GitHub. Resolve them manually; the updater will not reset or rewrite your history.');
  if (!behind) return { updated: false, before, after: before };
  await beforeMerge();
  checkCheckout(directory);
  if (git(directory, ['rev-parse', 'HEAD']) !== before) throw Error('The local branch changed during the update. Try again.');
  log(`Installing ${behind} new commit${behind === 1 ? '' : 's'}...`);
  // Never reset, clean, stash, or overwrite an ignored local file. Git also
  // refuses ordinary untracked files that would be overwritten by the merge.
  git(directory, ['merge', '--ff-only', '--no-overwrite-ignore', target]);
  return { updated: true, before, after: target };
}

function lockFingerprint(directory) {
  const hash = createHash('sha256');
  for (const name of ['package.json', 'package-lock.json']) hash.update(fs.readFileSync(path.join(directory, name)));
  // Native dependencies may also need reinstalling after a Node upgrade.
  hash.update(process.version);
  hash.update(process.platform);
  hash.update(process.arch);
  return hash.digest('hex');
}

function installDependencies(directory, { install = runNpmCi, log = console.log } = {}) {
  const fingerprint = lockFingerprint(directory);
  const stamp = path.join(directory, 'node_modules', stampName);
  let current;
  try { current = fs.readFileSync(stamp, 'utf8').trim(); } catch {}
  if (current === fingerprint && fs.existsSync(path.join(directory, 'node_modules', 'ws', 'package.json'))) {
    log('Dependencies are already up to date.');
    return false;
  }
  // Mark only successful installs; an interrupted install will be retried.
  fs.rmSync(stamp, { force: true });
  log('Installing dependencies (first updater run, changed lockfile, or changed Node version)...');
  install(directory);
  fs.writeFileSync(stamp, fingerprint + '\n');
  return true;
}

function runNpmCi(directory) {
  const options = { cwd: directory, stdio: 'inherit', windowsHide: true };
  const result = process.platform === 'win32'
    ? spawnSync('cmd.exe', ['/d', '/c', 'npm', 'ci'], options)
    : spawnSync('npm', ['ci'], options);
  if (result.error || result.status !== 0) throw Error('Dependency installation failed. The checkout may already be updated; rerun the updater to retry before launching.');
}

async function main(args = process.argv.slice(2)) {
  if (Number(process.versions.node.split('.')[0]) < 20) throw Error('Node.js 20 or newer is required.');
  if (args.some(arg => arg !== '--launch')) throw Error('Usage: node updater.cjs [--launch]');
  await ensureStopped();
  const result = await updateCheckout(root, { beforeMerge: ensureStopped });
  await ensureStopped();
  installDependencies(root);
  console.log(result.updated ? 'Update complete: ' + result.after.slice(0, 7) : 'Reactive Portraits is already up to date: ' + result.after.slice(0, 7));
  if (args.includes('--launch')) {
    console.log('Launching the updated application...');
    // Run the freshly updated launcher, never an old in-memory copy.
    const child = spawnSync(process.execPath, [path.join(root, 'launcher.cjs')], { cwd: root, stdio: 'inherit' });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  }
}

if (require.main === module) main().catch(error => { console.error('\nUpdate stopped: ' + error.message); process.exitCode = 1; });
module.exports = { updateCheckout, installDependencies, lockFingerprint };
