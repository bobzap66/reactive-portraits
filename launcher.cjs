const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline/promises');
const { stopChild, signals } = require('./shutdown.cjs');

const root = __dirname;
const url = 'http://127.0.0.1:8766/';
const modes = {
  bot: { file: 'discord-bridge.config.json', script: 'discord-bridge.cjs', fields: ['token', 'guildId'], label: 'Discord bot' },
  rpc: { file: 'discord-rpc.config.json', script: 'rpc-bridge.cjs', fields: ['clientId', 'clientSecret', 'redirectUri'], label: 'Discord desktop RPC' },
};
const preferenceFile = 'launcher.config.json';

function readJson(directory, file) {
  try { return JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8')); }
  catch { return null; }
}

function configuredModes(directory) {
  return Object.keys(modes).filter(mode => {
    const spec = modes[mode];
    const config = readJson(directory, spec.file);
    return config && spec.fields.every(field => {
      const value = config[field];
      return (typeof value === 'string' || typeof value === 'number') &&
        String(value).trim() && !String(value).startsWith('PASTE_');
    });
  });
}

function parseArgs(args) {
  const flags = new Set(args);
  const choices = ['bot', 'rpc', 'manual', 'choose'].filter(mode => flags.has('--' + mode));
  if (choices.length > 1 || args.some(arg => !['--bot', '--rpc', '--manual', '--choose', '--no-browser'].includes(arg))) {
    throw Error('Usage: node launcher.cjs [--bot | --rpc | --manual | --choose] [--no-browser]');
  }
  return { choice: choices[0], openBrowser: !flags.has('--no-browser') };
}

function resolveMode(available, preferred, choice) {
  if (choice === 'manual') return 'manual';
  if (choice === 'bot' || choice === 'rpc') {
    if (!available.includes(choice)) throw Error(modes[choice].file + ' is missing or incomplete. Configure it first.');
    return choice;
  }
  if (choice === 'choose') return available.length ? null : 'manual';
  if (preferred === 'manual' || available.includes(preferred)) return preferred;
  if (available.length === 1) return available[0];
  return available.length ? null : 'manual';
}

async function selectMode(directory, choice) {
  const available = configuredModes(directory);
  const preferred = readJson(directory, preferenceFile)?.voiceBridge;
  let mode = resolveMode(available, preferred, choice);
  let remember = false;
  if (mode === null) {
    if (!process.stdin.isTTY) throw Error('Choose a voice bridge using --bot, --rpc, or --manual.');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const options = [...available, 'manual'];
    try {
      console.log('Choose your default voice source:');
      options.forEach((option, i) => console.log(`  ${i + 1}. ${modes[option]?.label || 'Manual speakers only'}`));
      while (!mode) {
        const answer = (await rl.question('Selection: ')).trim();
        if (/^\d+$/.test(answer)) mode = options[Number(answer) - 1];
      }
    } finally { rl.close(); }
    remember = true;
  }
  if (remember) fs.writeFileSync(path.join(directory, preferenceFile), JSON.stringify({ voiceBridge: mode }, null, 2) + '\n');
  if (mode === 'manual' && !available.length) console.log('No configured Discord bridge found; starting in manual speaker mode.');
  return mode;
}

function portInUse() {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ port: 8766, host: '127.0.0.1' });
    socket.setTimeout(1500, () => socket.destroy(Error('Timed out checking controller port.')));
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', error => error.code === 'ECONNREFUSED' ? resolve(false) : reject(error));
  });
}

// IPC proves that our own child is listening; another process on the port
// cannot be mistaken for a successfully started controller.
function waitForReady(child, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(Error('Controller did not become ready within 15 seconds.')), timeoutMs);
    function finish(error) {
      clearTimeout(timer);
      child.off('message', onMessage);
      child.off('exit', onExit);
      child.off('error', onError);
      error ? reject(error) : resolve();
    }
    function onMessage(message) { if (message?.type === 'reactive-portraits-ready') finish(); }
    function onExit(code, signal) { finish(Error(`Controller exited before startup (${signal || code}).`)); }
    function onError(error) { finish(error); }
    child.on('message', onMessage);
    child.once('exit', onExit);
    child.once('error', onError);
  });
}

function openController() {
  const options = { stdio: 'ignore', detached: true, windowsHide: true };
  const child = process.platform === 'win32'
    ? spawn('cmd.exe', ['/d', '/c', 'start', '""', url], { ...options, windowsVerbatimArguments: true })
    : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], options);
  child.on('error', () => console.log('Could not open the browser automatically. Open ' + url));
  child.on('exit', code => { if (code) console.log('Open the controller manually at ' + url); });
  child.unref();
}

function checkDependencies(mode) {
  const packages = ['ws', ...(mode === 'bot' ? ['discord.js', '@discordjs/voice', '@snazzah/davey'] : [])];
  for (const name of packages) {
    try { require.resolve(name, { paths: [root] }); }
    catch { throw Error('Missing dependency ' + name + '. Run npm ci in the Reactive Portraits folder, then launch again.'); }
  }
}

async function main(args = process.argv.slice(2)) {
  if (Number(process.versions.node.split('.')[0]) < 20) throw Error('Node.js 20 or newer is required.');
  const options = parseArgs(args);
  if (await portInUse()) {
    throw Error('Port 8766 is already in use. If Reactive Portraits is running, use ' + url +
      ' or stop the existing controller and voice bridge before launching again. No duplicate bridge was started.');
  }
  const mode = await selectMode(root, options.choice);
  checkDependencies(mode);
  let controllerChild, bridgeChild;
  let stopping = false;
  async function stop(code = 0) {
    if (stopping) return;
    stopping = true;
    process.exitCode = code;
    console.log('\nStopping Reactive Portraits...');
    // The local controller remains available while the bridge leaves Discord
    // and clears its last speaker state.
    if (!await stopChild(bridgeChild)) {
      console.warn('Voice bridge did not shut down cleanly; Discord may take a moment to show it as disconnected.');
    }
    if (!await stopChild(controllerChild, 3000)) console.warn('Controller did not shut down cleanly.');
  }
  for (const signal of signals) process.on(signal, () => { void stop(); });
  function start(script, controller = false) {
    const child = spawn(process.execPath, [path.join(root, script)], {
      cwd: root, env: { ...process.env, PORT: '8766' },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    if (controller) controllerChild = child;
    else bridgeChild = child;
    child.once('exit', (code, signal) => {
      if (stopping) return;
      if (controller) {
        console.error('Controller stopped; shutting down the voice bridge.');
        stop(code === 0 ? 0 : 1);
      } else {
        console.error(`Voice bridge stopped (${signal || code}). Manual speaker controls remain available. Fix the issue, then close and relaunch.`);
      }
    });
    child.on('error', error => {
      if (!stopping) console.error(`Could not start ${script}: ${error.message}`);
      if (controller) stop(1);
    });
    return child;
  }

  console.log('Starting Reactive Portraits...');
  try {
    await waitForReady(start('server.cjs', true));
    if (stopping) return;
    if (mode !== 'manual') {
      console.log('Starting ' + modes[mode].label + ' voice bridge...');
      start(modes[mode].script);
    } else console.log('Manual speaker mode.');
    if (options.openBrowser) openController();
    console.log('Controller: ' + url + '\nKeep this window open. Press Ctrl+C to leave Discord and stop both services.');
  } catch (error) {
    if (!stopping) console.error(error.message);
    stop(1);
  }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { configuredModes, parseArgs, resolveMode, waitForReady, portInUse };
