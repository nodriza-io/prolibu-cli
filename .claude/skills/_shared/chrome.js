// Headless Chrome driven over its DevTools pipe (--remote-debugging-pipe) instead of a WebSocket.
//
// Node's built-in WebSocket drops any message over 4 MiB ("Max decompressed message size
// exceeded", measured with Node 22 in Dec 2026). A printed PDF or a tall screenshot is bigger: the
// socket closed and the call waiting for that answer waited forever, so the script hung until
// whoever ran it killed it. Over the pipe a message has no size limit. A call Chrome does not
// answer fails after its time limit, every waiting call fails at once if Chrome exits, and Chrome
// exits by itself when this process ends (it reads its commands from the pipe).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const CALL_TIMEOUT_MS = 60000;

// Starts Chrome. `args` adds flags; `timeoutMs` is the default time limit of one call.
function launch(chromePath, { args = [], timeoutMs = CALL_TIMEOUT_MS } = {}) {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-pipe-'));
  // fd 3: Chrome reads commands; fd 4: Chrome writes answers and events. Each message ends in \0.
  const proc = spawn(chromePath, [
    '--headless=new', '--remote-debugging-pipe', `--user-data-dir=${userDir}`, '--no-first-run',
    '--no-default-browser-check', ...args, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const toChrome = proc.stdio[3];
  const fromChrome = proc.stdio[4];
  const pending = new Map();
  const listeners = new Set();
  let seq = 0;
  let ended = null;

  const end = (err) => {
    if (ended) return;
    ended = err;
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(err); }
    pending.clear();
  };
  const exited = new Promise((resolve) => {
    proc.on('exit', (code, signal) => { end(new Error(`Chrome exited (${signal || `code ${code}`}).`)); resolve(); });
    proc.on('error', (err) => { end(new Error(`Chrome could not start: ${err.message}`)); resolve(); });
  });
  toChrome.on('error', () => { /* a write after Chrome exited: the exit is what gets reported */ });
  fromChrome.on('error', () => {});

  const dispatch = (msg) => {
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(Object.assign(new Error(`${p.method}: ${msg.error.message}`), { cdp: msg.error }));
      else p.resolve(msg.result || {});
      return;
    }
    for (const fn of listeners) { try { fn(msg); } catch { /* a listener's error is its own */ } }
  };
  let partial = [];
  fromChrome.on('data', (chunk) => {
    let start = 0;
    for (let i = chunk.indexOf(0); i !== -1; i = chunk.indexOf(0, start)) {
      partial.push(chunk.subarray(start, i));
      const text = Buffer.concat(partial).toString('utf8');
      partial = [];
      start = i + 1;
      let msg;
      try { msg = JSON.parse(text); } catch { continue; }
      dispatch(msg);
    }
    if (start < chunk.length) partial.push(chunk.subarray(start));
  });

  function send(method, params = {}, { sessionId, timeoutMs: limit = timeoutMs } = {}) {
    if (ended) return Promise.reject(ended);
    seq += 1;
    const id = seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Chrome did not answer ${method} in ${Math.round(limit / 1000)} s.`));
      }, limit);
      pending.set(id, { resolve, reject, timer, method });
      toChrome.write(`${JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params })}\0`);
    });
  }

  function on(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  // Ends Chrome (politely, then for sure) and removes its temporary profile.
  async function close() {
    if (!ended) { try { await send('Browser.close', {}, { timeoutMs: 3000 }); } catch { /* killed below */ } }
    await Promise.race([exited, new Promise((r) => setTimeout(r, 2000).unref())]);
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    end(new Error('Chrome was closed.'));
    try { fs.rmSync(userDir, { recursive: true, force: true }); } catch { /* a temporary folder */ }
  }

  return { send, on, close, proc };
}

// A new page with a flat session of its own: its `send` and `on` speak to that page only.
async function openPage(browser) {
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  return {
    sessionId,
    send: (method, params, opts = {}) => browser.send(method, params, { ...opts, sessionId }),
    on: (fn) => browser.on((msg) => { if (msg.sessionId === sessionId) fn(msg); }),
  };
}

module.exports = { launch, openPage, CALL_TIMEOUT_MS };
