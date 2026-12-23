// Shutdown over IPC because killing a child on Windows may terminate it
// immediately, without invoking its JavaScript signal handlers.
const stopMessage = 'reactive-portraits-stop';
const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];

function registerShutdown(handler, target = process) {
  let requested = false;
  function stop() {
    if (requested) return;
    requested = true;
    return handler();
  }
  for (const signal of signals) target.on(signal, stop);
  target.on('message', message => { if (message?.type === stopMessage) stop(); });
  if (target.connected) target.on('disconnect', stop);
  return stop;
}

function stopChild(child, timeoutMs = 8000) {
  if (!child || child.exitCode != null || child.signalCode != null) return Promise.resolve(true);
  return new Promise(resolve => {
    let finished = false;
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(false);
    }, timeoutMs);
    function finish(clean) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.off('exit', onExit);
      child.off('error', onError);
      resolve(clean);
    }
    function onExit(code, signal) { finish(code === 0 && !signal); }
    function onError() { finish(false); }
    child.once('exit', onExit);
    child.once('error', onError);
    if (child.connected) {
      // If IPC has already closed, the child's disconnect handler should
      // still get a chance to finish before the force-stop deadline.
      try { child.send({ type: stopMessage }, () => {}); } catch {}
    }
  });
}

// Keep the Discord gateway open until the voice-state update confirms that
// this bot, in this guild, is no longer connected (or the deadline expires).
async function leaveBotVoice(client, connection, guildId, timeoutMs = 2500) {
  if (!connection) return 'not-connected';
  const botId = client?.user?.id;
  if (!botId) {
    connection.destroy();
    return 'unconfirmed';
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish('unconfirmed'), timeoutMs);
    function finish(result, error) {
      clearTimeout(timer);
      client.off('voiceStateUpdate', onVoice);
      error ? reject(error) : resolve(result);
    }
    function onVoice(_old, next) {
      if (next.id === botId && next.guild?.id === String(guildId) && next.channelId === null) finish('confirmed');
    }
    client.on('voiceStateUpdate', onVoice);
    try { connection.destroy(); } catch (error) { finish(undefined, error); }
  });
}

module.exports = { registerShutdown, stopChild, leaveBotVoice, stopMessage, signals };
