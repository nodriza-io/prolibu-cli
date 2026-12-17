// _shared/chrome.js against a stand-in for Chrome that speaks the DevTools pipe protocol
// (commands on fd 3, answers and events on fd 4, each message ending in \0). No browser needed.
/* global describe, beforeAll, afterAll, it, expect */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { launch, openPage } = require('../.claude/skills/_shared/chrome');

// Sockets, not fs streams: a pending fs read on fd 3 would keep process.exit from ending it.
const FAKE = `#!/usr/bin/env node
const net = require('net');
const out = new net.Socket({ fd: 4, readable: false, writable: true });
const reply = (m) => out.write(JSON.stringify(m) + '\\0');
let buf = '';
new net.Socket({ fd: 3, readable: true, writable: false }).on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\\0')) !== -1) {
    const msg = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    const { id, method, params, sessionId } = msg;
    if (method === 'Target.createTarget') reply({ id, result: { targetId: 'T1' } });
    else if (method === 'Target.attachToTarget') reply({ id, result: { sessionId: 'S1' } });
    else if (method === 'Page.navigate') {
      reply({ id, sessionId, result: { frameId: 'F1' } });
      reply({ method: 'Page.loadEventFired', sessionId, params: {} });
      reply({ method: 'Page.loadEventFired', sessionId: 'OTHER', params: {} });
    } else if (method === 'Big.answer') {
      // One answer far over a WebSocket's 4 MiB, written in small pieces.
      const text = JSON.stringify({ id, sessionId, result: { data: 'x'.repeat(params.size) } }) + '\\0';
      for (let k = 0; k < text.length; k += 65536) out.write(text.slice(k, k + 65536));
    } else if (method === 'Never.answer') { /* no answer */ }
    else if (method === 'Exit.now') process.exit(3);
    else if (method === 'Browser.close') { reply({ id, result: {} }); setTimeout(() => process.exit(0), 20); }
    else reply({ id, sessionId, error: { code: -32601, message: "'" + method + "' wasn't found" } });
  }
});
`;

describe('_shared/chrome.js (DevTools over the pipe)', () => {
  let dir;
  let fake;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-chrome-'));
    fake = path.join(dir, 'chrome');
    fs.writeFileSync(fake, FAKE, { mode: 0o755 });
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('opens a page, routes its events and reads an answer bigger than a WebSocket takes', async () => {
    const browser = launch(fake);
    try {
      const page = await openPage(browser);
      expect(page.sessionId).toBe('S1');
      const seen = [];
      page.on((m) => seen.push(m.method));
      await page.send('Page.navigate', { url: 'about:blank' });
      const big = await page.send('Big.answer', { size: 12 * 1024 * 1024 });
      expect(big.data.length).toBe(12 * 1024 * 1024);
      expect(seen).toEqual(['Page.loadEventFired']); // the other session's event is not this page's
    } finally {
      await browser.close();
    }
    expect(browser.proc.exitCode).toBe(0);
  });

  it('fails a call that gets no answer after its time limit, and the next calls still work', async () => {
    const browser = launch(fake, { timeoutMs: 300 });
    try {
      const page = await openPage(browser);
      await expect(page.send('Never.answer')).rejects.toThrow('Chrome did not answer Never.answer in 0 s.');
      await expect(page.send('Never.answer', {}, { timeoutMs: 1200 })).rejects.toThrow('in 1 s.');
      await expect(page.send('Page.navigate', { url: 'about:blank' })).resolves.toEqual({ frameId: 'F1' });
    } finally {
      await browser.close();
    }
  });

  it('fails every waiting call at once when Chrome exits, and every later call', async () => {
    const browser = launch(fake, { timeoutMs: 60000 });
    const page = await openPage(browser);
    const waiting = page.send('Never.answer');
    const started = Date.now();
    page.send('Exit.now').catch(() => {});
    await expect(waiting).rejects.toThrow('Chrome exited (code 3).');
    expect(Date.now() - started).toBeLessThan(5000);
    await expect(page.send('Page.navigate', {})).rejects.toThrow('Chrome exited (code 3).');
    await browser.close();
  });

  it('turns a DevTools error answer into an error that keeps the code', async () => {
    const browser = launch(fake);
    try {
      const page = await openPage(browser);
      const err = await page.send('Nope.method').catch((e) => e);
      expect(err.message).toBe("Nope.method: 'Nope.method' wasn't found");
      expect(err.cdp.code).toBe(-32601);
    } finally {
      await browser.close();
    }
  });
});
