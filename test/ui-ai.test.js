const fs = require('fs');
const os = require('os');
const path = require('path');
/* global describe, beforeAll, afterAll, it, expect */

const topics = require('../cli/commands/ui/ai/topics');
const { createServer } = require('../cli/commands/ui/server');

const DOMAIN = 'dev9.prolibu.com';
const SECRET = 'super-secret-api-key-123456';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A scripted runtime: replies with text, one tool call, one permission request (or a
// question when the message says "ask"), and finishes with usage.
function fakeRuntime(opts) {
  const pending = new Map();
  let running = false;
  let closed = false;
  const emit = (e) => opts.onEvent(e);
  return {
    opts,
    get state() { return { running, closed, started: true, permissionMode: opts.permissionMode, scopeEdits: opts.scopeEdits }; },
    send(text, images = []) {
      opts.lastText = text;
      opts.lastImages = images;
      opts.ran = true;
      running = true;
      setTimeout(async () => {
        emit({ type: 'session.init', sessionId: 'fake-1', model: opts.model || 'fake-model', apiKeySource: 'none', tools: 3, skills: 2, version: '0' });
        emit({ type: 'models', models: [{ value: 'fake-model', label: 'Fake' }, { value: 'fake-fast', label: 'Fast' }] });
        emit({ type: 'account', email: 'me@claude.test', organization: 'Org', subscriptionType: 'max' });
        if (/limit/i.test(text)) {
          emit({ type: 'agent.error', kind: 'rate_limit', message: "You've hit your Fable limit · resets 11pm." });
          running = false;
          emit({ type: 'turn.done', subtype: 'success', numTurns: 1, durationMs: 5, costUsd: 0, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, error: "You've hit your Fable limit · resets 11pm." });
          return;
        }
        emit({ type: 'rate_limit', info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.42, resetsAt: 1800000000 } });
        emit({ type: 'assistant.thinking', text: `Plan: read the profile (${SECRET}).` });
        emit({ type: 'assistant.delta', text: 'Hello. ' });
        // `at` as the real runtime stamps it: the read took 2.5 s.
        emit({ type: 'tool.use', id: 't1', name: 'Read', input: { file_path: `accounts/${DOMAIN}/profile.json` }, at: 1000 });
        emit({ type: 'tool.result', id: 't1', text: `{"apiKey": "${SECRET}"}`, isError: false, at: 3500 });
        const id = 'req1';
        const decision = await new Promise((resolve) => {
          pending.set(id, resolve);
          if (/ask/i.test(text)) emit({ type: 'question.request', id, tool: 'AskUserQuestion', input: { questions: [{ question: 'Alpha or Beta?', header: 'Pick', options: [{ label: 'Alpha' }, { label: 'Beta' }], multiSelect: false }] } });
          else emit({ type: 'permission.request', id, tool: 'Bash', input: { command: 'git status' } });
        });
        emit({ type: 'assistant.delta', text: decision.behavior === 'allow' ? `Done (key was ${SECRET}).` : 'Skipped.' });
        running = false;
        emit({ type: 'turn.done', subtype: 'success', numTurns: 2, durationMs: 10, costUsd: 0.01, usage: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0 }, error: null });
      }, 10);
    },
    answer(id, decision) { const r = pending.get(id); if (!r) return false; pending.delete(id); r(decision); return true; },
    // Like the SDK, a live session may refuse a switch: here "plan" is refused once a turn ran.
    async setPermissionMode(mode) { if (mode === 'plan' && opts.ran) throw new Error('refused'); opts.permissionMode = mode; },
    async setModel(model) { opts.model = model; },
    setScopeEdits(on) { opts.scopeEdits = on; },
    async interrupt() { for (const [, r] of pending) r({ behavior: 'deny' }); pending.clear(); },
    stop() { closed = true; },
  };
}

describe('AI topics storage', () => {
  let root;
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'prolibu-ai-'));
    fs.mkdirSync(path.join(root, 'accounts', DOMAIN), { recursive: true });
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it('slugifies titles', () => {
    expect(topics.slugify('Branding de Romance Relax')).toBe('branding-de-romance-relax');
    expect(topics.slugify('  Sítio: maps / v2 ')).toBe('sitio-maps-v2');
    expect(topics.slugify('')).toBe('topic');
  });

  it('creates topics with unique slugs and lists them', () => {
    const a = topics.createTopic({ rootDir: root, domain: DOMAIN, title: 'Branding', who: 'ana@x.com' });
    const b = topics.createTopic({ rootDir: root, domain: DOMAIN, title: 'Branding', resources: ['sites/maps'] });
    expect(a.slug).toBe('branding');
    expect(b.slug).toBe('branding-2');
    expect(fs.existsSync(path.join(root, 'accounts', DOMAIN, 'ai', 'branding', 'subject.md'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'accounts', DOMAIN, 'ai', 'branding', 'transcript.md'))).toBe(true);
    const list = topics.listTopics(root, DOMAIN);
    expect(list.map((t) => t.slug).sort()).toEqual(['branding', 'branding-2']);
    expect(list.find((t) => t.slug === 'branding-2').resources).toEqual(['sites/maps']);
    expect(() => topics.createTopic({ rootDir: root, domain: DOMAIN, title: '  ' })).toThrow(/title/);
  });

  it('keeps the order of a reply only when it had more than text and the lengths add up', () => {
    const session = topics.startSession({ rootDir: root, domain: DOMAIN, slug: 'branding-2', who: 'ana@x.com', provider: 'claude' });
    const add = (message) => topics.appendMessage({ rootDir: root, domain: DOMAIN, slug: 'branding-2', session, secret: SECRET, message: { role: 'assistant', ...message } });
    expect(add({ text: 'Only text.', steps: [{ k: 'text', n: 10 }] }).steps).toBeUndefined();
    const tools = [{ name: 'Bash', input: { command: 'ls' }, result: 'a', sub: true }];
    const kept = add({ text: 'One. Two.', tools, steps: [{ k: 'text', n: 5 }, { k: 'tool', i: 0 }, { k: 'tool', i: 7 }, { k: 'text', n: 4 }] });
    expect(kept.steps).toEqual([{ k: 'text', n: 5 }, { k: 'tool', i: 0 }, { k: 'text', n: 4 }]);
    expect(kept.tools[0].sub).toBe(true);
    // The key split across two pieces is redacted in the whole text: the lengths no longer match.
    const half = Math.floor(SECRET.length / 2);
    const text = `a ${SECRET} b`;
    expect(add({ text, tools, steps: [{ k: 'text', n: 2 + half }, { k: 'tool', i: 0 }, { k: 'text', n: text.length - 2 - half }] }).steps).toBeUndefined();
  });

  it('keeps how long each tool call took, so the page can show the slow ones', () => {
    const session = topics.startSession({ rootDir: root, domain: DOMAIN, slug: 'branding-2', who: 'ana@x.com', provider: 'claude' });
    const stored = topics.appendMessage({
      rootDir: root, domain: DOMAIN, slug: 'branding-2', session, secret: SECRET,
      message: { role: 'assistant', text: 'x', tools: [{ name: 'Bash', input: {}, result: 'ok', ms: 65432.4 }, { name: 'Read', input: {}, result: 'ok', ms: -5 }, { name: 'Grep', input: {}, result: 'ok' }] },
    });
    expect(stored.tools.map((t) => t.ms)).toEqual([65432, undefined, undefined]);
  });

  it('stores messages per session, redacts the key and regenerates the transcript', () => {
    const session = topics.startSession({ rootDir: root, domain: DOMAIN, slug: 'branding', who: 'ana@x.com', provider: 'claude', model: 'm1' });
    topics.appendMessage({ rootDir: root, domain: DOMAIN, slug: 'branding', session, secret: SECRET, message: { role: 'user', who: 'ana@x.com', text: 'Start' } });
    topics.appendMessage({ rootDir: root, domain: DOMAIN, slug: 'branding', session, secret: SECRET, message: { role: 'assistant', text: `Key ${SECRET} read`, tools: [{ name: 'Read', input: { file_path: 'x' }, result: `{"apiKey":"${SECRET}"}` }], usage: { input: 1, output: 2 } } });
    const second = topics.startSession({ rootDir: root, domain: DOMAIN, slug: 'branding', who: 'luis@x.com', provider: 'claude' });
    topics.appendMessage({ rootDir: root, domain: DOMAIN, slug: 'branding', session: second, message: { role: 'user', who: 'luis@x.com', text: 'Continue' } });
    const topic = topics.getTopic(root, DOMAIN, 'branding');
    expect(topic.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(topic.messages[1].text).toBe('Key [redacted] read');
    expect(topic.messages[1].tools[0].result).toContain('[redacted]');
    expect(topic.messages[2].who).toBe('luis@x.com');
    expect(topic.participants).toEqual(['ana@x.com', 'luis@x.com']);
    expect(topic.turns).toBe(1);
    expect(topic.sessions.length).toBe(2);
    const transcript = fs.readFileSync(path.join(root, 'accounts', DOMAIN, 'ai', 'branding', 'transcript.md'), 'utf8');
    expect(transcript).toContain('## Session');
    expect(transcript).toContain('**ana@x.com');
    expect(transcript).toContain('> • Read:');
    expect(transcript).not.toContain(SECRET);
    const raw = fs.readFileSync(session.file, 'utf8');
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain('"file"');
  });

  it('updates status and picks up folders brought by git', () => {
    expect(topics.updateTopic(root, DOMAIN, 'branding', { status: 'closed' }).status).toBe('closed');
    const dir = path.join(root, 'accounts', DOMAIN, 'ai', 'from-git');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'subject.md'), '# Brought by git\n');
    const list = topics.listTopics(root, DOMAIN);
    expect(list.find((t) => t.slug === 'from-git').title).toBe('Brought by git');
    expect(() => topics.updateTopic(root, DOMAIN, 'nope', {})).toThrow(/No topic/);
  });
});

describe('AI routes with a scripted runtime', () => {
  let root;
  let server;
  let base;
  let created;
  const call = async (p, opts = {}) => {
    const res = await fetch(base + p, { method: opts.method || 'GET', headers: { 'x-ui-token': 't', ...(opts.body ? { 'content-type': 'application/json' } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
    return { status: res.status, data: await res.json() };
  };
  const waitFor = async (slug, type, after = 0) => {
    for (let i = 0; i < 60; i += 1) {
      const r = await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/events?after=${after}&wait=0`);
      const hit = r.data.events.find((e) => e.type === type);
      if (hit) return { hit, events: r.data.events, next: r.data.next };
      await sleep(25);
    }
    throw new Error(`no ${type} event`);
  };

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'prolibu-ai-srv-'));
    fs.mkdirSync(path.join(root, 'accounts', DOMAIN), { recursive: true });
    fs.writeFileSync(path.join(root, 'accounts', DOMAIN, 'profile.json'), JSON.stringify({ apiKey: SECRET }));
    created = [];
    server = createServer({ rootDir: root, token: 't', runtimeFactory: (opts) => { const r = fakeRuntime(opts); created.push(r); return r; }, authStatus: async () => ({ loggedIn: true, authMethod: 'claude.ai', email: 'me@claude.test', orgName: 'Org', subscriptionType: 'max' }) });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(async () => {
    server.ai.closeAll();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('creates and lists topics', async () => {
    const r = await call(`/api/accounts/${DOMAIN}/ai/topics`, { method: 'POST', body: { title: 'Site maps', resources: ['sites/maps'] } });
    expect(r.status).toBe(201);
    expect(r.data.slug).toBe('site-maps');
    const list = await call(`/api/accounts/${DOMAIN}/ai/topics`);
    expect(list.data.topics.map((t) => t.slug)).toEqual(['site-maps']);
    expect(typeof list.data.who).toBe('string');
    expect((await call(`/api/accounts/${DOMAIN}/ai/topics`, { method: 'POST', body: { title: '' } })).status).toBe(400);
    expect((await call(`/api/accounts/${DOMAIN}/ai/topics/nope`)).status).toBe(404);
  });

  it('runs a turn: streams events, routes the permission to the page and stores the reply redacted', async () => {
    const sent = await call(`/api/accounts/${DOMAIN}/ai/topics/site-maps/messages`, { method: 'POST', body: { text: 'Check the site', permissionMode: 'default' } });
    expect(sent.status).toBe(202);
    expect(created.length).toBe(1);
    expect(created[0].opts.topic.title).toBe('Site maps');
    expect(created[0].opts.permissionMode).toBe('default');
    expect(created[0].opts.production).toBe(false);
    const { hit, events } = await waitFor('site-maps', 'permission.request');
    expect(events[0].type).toBe('turn.start');
    expect(events.some((e) => e.type === 'tool.result' && e.text.includes('[redacted]') && !e.text.includes(SECRET))).toBe(true);
    expect(hit.tool).toBe('Bash');
    const ans = await call(`/api/accounts/${DOMAIN}/ai/topics/site-maps/answer`, { method: 'POST', body: { requestId: hit.id, behavior: 'allow' } });
    expect(ans.status).toBe(200);
    const done = await waitFor('site-maps', 'turn.done');
    expect(done.hit.usage.output).toBe(20);
    expect(done.events.some((e) => e.type === 'assistant.delta' && e.text.includes('[redacted]'))).toBe(true);
    const topic = await call(`/api/accounts/${DOMAIN}/ai/topics/site-maps`);
    expect(topic.data.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(topic.data.messages[1].text).toBe('Hello. Done (key was [redacted]).');
    expect(topic.data.messages[1].tools[0].name).toBe('Read');
    expect(topic.data.messages[1].tools[0].ms).toBe(2500);
    // The order of the reply is kept for the timeline: reasoning, text, the tool call, text.
    const steps = topic.data.messages[1].steps;
    expect(steps.map((x) => x.k)).toEqual(['think', 'text', 'tool', 'text']);
    expect(steps[0].text).toBe('Plan: read the profile ([redacted]).');
    expect(steps[1].n).toBe('Hello. '.length);
    expect(steps[2].i).toBe(0);
    expect(steps[1].n + steps[3].n).toBe(topic.data.messages[1].text.length);
    expect(topic.data.messages[1].usage.costUsd).toBe(0.01);
    expect(topic.data.live.active).toBe(true);
    expect(topic.data.live.init.model).toBe('fake-model');
    const files = fs.readdirSync(path.join(root, 'accounts', DOMAIN, 'ai', 'site-maps', 'sessions'));
    expect(files.length).toBe(1);
    expect(fs.readFileSync(path.join(root, 'accounts', DOMAIN, 'ai', 'site-maps', 'sessions', files[0]), 'utf8')).not.toContain(SECRET);
    expect((await call(`/api/accounts/${DOMAIN}/ai/topics/site-maps/answer`, { method: 'POST', body: { requestId: hit.id, behavior: 'allow' } })).status).toBe(400);
  });

  it('routes a question from the agent and answers it', async () => {
    const before = (await call(`/api/accounts/${DOMAIN}/ai/topics/site-maps/events?after=0&wait=0`)).data.next;
    await call(`/api/accounts/${DOMAIN}/ai/topics/site-maps/messages`, { method: 'POST', body: { text: 'please ask me', scopeEdits: false } });
    expect(created.length).toBe(1);
    expect(created[0].opts.scopeEdits).toBe(false);
    const { hit } = await waitFor('site-maps', 'question.request', before);
    expect(hit.input.questions[0].options.length).toBe(2);
    await call(`/api/accounts/${DOMAIN}/ai/topics/site-maps/answer`, { method: 'POST', body: { requestId: hit.id, behavior: 'allow', answers: { 'Alpha or Beta?': 'Beta' } } });
    await waitFor('site-maps', 'turn.done', before);
    const topic = await call(`/api/accounts/${DOMAIN}/ai/topics/site-maps`);
    expect(topic.data.messages.length).toBe(4);
    expect(topic.data.turns).toBe(2);
  });

  it('long-polls and ends the live session when the topic is closed', async () => {
    const t0 = Date.now();
    const r = await call(`/api/accounts/${DOMAIN}/ai/topics/site-maps/events?after=9999&wait=150`);
    expect(r.data.events).toEqual([]);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(140);
    const closed = await call(`/api/accounts/${DOMAIN}/ai/topics/site-maps`, { method: 'POST', body: { status: 'closed' } });
    expect(closed.data.status).toBe('closed');
    expect((await call(`/api/accounts/${DOMAIN}/ai/topics/site-maps`)).data.live.active).toBe(false);
    expect((await call(`/api/accounts/${DOMAIN}/ai/topics/site-maps/events?after=0&wait=0`)).data.active).toBe(false);
    const again = await call(`/api/accounts/${DOMAIN}/ai/topics/site-maps/messages`, { method: 'POST', body: { text: 'new session' } });
    expect(again.status).toBe(202);
    expect(created.length).toBe(2);
    expect(created[1].opts.seed.length).toBe(4);
    expect(created[1].opts.topic.summary).toBe('');
    // A message that names no mode gets the default: never ask.
    expect(created[1].opts.permissionMode).toBe('bypassPermissions');
  });

  it('persists the permission mode and scope per topic and uses them for the next session', async () => {
    const t = await call(`/api/accounts/${DOMAIN}/ai/topics`, { method: 'POST', body: { title: 'Modes' } });
    const upd = await call(`/api/accounts/${DOMAIN}/ai/topics/${t.data.slug}`, { method: 'POST', body: { permissionMode: 'bypassPermissions', scopeEdits: false } });
    expect(upd.data.permissionMode).toBe('bypassPermissions');
    expect(upd.data.scopeEdits).toBe(false);
    expect((await call(`/api/accounts/${DOMAIN}/ai/topics/${t.data.slug}`, { method: 'POST', body: { permissionMode: 'nope' } })).data.permissionMode).toBe('bypassPermissions');
    await call(`/api/accounts/${DOMAIN}/ai/topics/${t.data.slug}/messages`, { method: 'POST', body: { text: 'go' } });
    const r = created[created.length - 1];
    expect(r.opts.permissionMode).toBe('bypassPermissions');
    expect(r.opts.scopeEdits).toBe(false);
    await waitFor(t.data.slug, 'permission.request');
    server.ai.close(DOMAIN, t.data.slug);
  });

  it('offers topic templates that name a skill and a first message', async () => {
    const r = await call('/api/ai/templates');
    expect(r.status).toBe(200);
    expect(r.data.templates.length).toBeGreaterThanOrEqual(5);
    for (const t of r.data.templates) { expect(t).toMatchObject({ id: expect.any(String), title: expect.any(String), icon: expect.any(String), description: expect.any(String), firstMessage: expect.stringMatching(/prolibu-[a-z-]+/) }); }
    expect(r.data.templates[0].id).toBe('brand-assets');
  });

  it('reports the Claude login, usage windows, the model catalog and token totals', async () => {
    const acc = await call('/api/ai/account');
    expect(acc.status).toBe(200);
    expect(acc.data).toMatchObject({ loggedIn: true, email: 'me@claude.test', subscriptionType: 'max' });
    expect(acc.data.rateLimits.five_hour.utilization).toBe(0.42);
    expect(acc.data.models.map((m) => m.value)).toEqual(['fake-model', 'fake-fast']);
    const usage = await call(`/api/accounts/${DOMAIN}/ai/usage`);
    expect(usage.status).toBe(200);
    expect(usage.data.total.turns).toBeGreaterThanOrEqual(2);
    expect(usage.data.total.output).toBeGreaterThanOrEqual(40);
    expect(usage.data.topics.find((t) => t.slug === 'site-maps').turns).toBe(2);
  });

  it('keeps model and effort per topic; a model change reaches the live session, an effort change restarts it', async () => {
    const t = await call(`/api/accounts/${DOMAIN}/ai/topics`, { method: 'POST', body: { title: 'Models' } });
    const slug = t.data.slug;
    expect((await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}`, { method: 'POST', body: { model: 'fake-fast', effort: 'high' } })).data).toMatchObject({ model: 'fake-fast', effort: 'high' });
    expect((await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}`, { method: 'POST', body: { model: 'bad model!' } })).data.model).toBe('fake-fast');
    const n = created.length;
    await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/messages`, { method: 'POST', body: { text: 'one' } });
    expect(created.length).toBe(n + 1);
    expect(created[n].opts.model).toBe('fake-fast');
    expect(created[n].opts.effort).toBe('high');
    let { hit } = await waitFor(slug, 'permission.request');
    await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/answer`, { method: 'POST', body: { requestId: hit.id, behavior: 'deny' } });
    await waitFor(slug, 'turn.done');
    const seq = (await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/events?after=0&wait=0`)).data.next;
    await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/messages`, { method: 'POST', body: { text: 'two', model: 'fake-model' } });
    expect(created.length).toBe(n + 1);
    expect(created[n].opts.model).toBe('fake-model');
    ({ hit } = await waitFor(slug, 'permission.request', seq));
    await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/answer`, { method: 'POST', body: { requestId: hit.id, behavior: 'deny' } });
    await waitFor(slug, 'turn.done', seq);
    const seq2 = (await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/events?after=0&wait=0`)).data.next;
    await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/messages`, { method: 'POST', body: { text: 'three', effort: 'low' } });
    expect(created.length).toBe(n + 2);
    expect(created[n + 1].opts.effort).toBe('low');
    expect(created[n + 1].opts.seed.length).toBe(4);
    ({ hit } = await waitFor(slug, 'permission.request', seq2));
    await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/answer`, { method: 'POST', body: { requestId: hit.id, behavior: 'deny' } });
    await waitFor(slug, 'turn.done', seq2);
    server.ai.close(DOMAIN, slug);
  });

  it('keeps the reason of a turn that failed (usage limit) on the stored reply and in the transcript', async () => {
    const slug = (await call(`/api/accounts/${DOMAIN}/ai/topics`, { method: 'POST', body: { title: 'Limits' } })).data.slug;
    await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/messages`, { method: 'POST', body: { text: 'hit the limit' } });
    const done = await waitFor(slug, 'turn.done');
    expect(done.events.some((e) => e.type === 'agent.error' && e.kind === 'rate_limit')).toBe(true);
    expect(done.hit.kind).toBe('rate_limit');
    const topic = await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}`);
    const reply = topic.data.messages[1];
    expect(reply.text).toBe('');
    expect(reply.error).toEqual({ kind: 'rate_limit', message: "You've hit your Fable limit · resets 11pm." });
    expect(fs.readFileSync(path.join(root, 'accounts', DOMAIN, 'ai', slug, 'transcript.md'), 'utf8')).toContain('Error (rate_limit): You');
    server.ai.close(DOMAIN, slug);
  });

  it('an explicit Default from the page wins over the model saved on the topic', async () => {
    const slug = (await call(`/api/accounts/${DOMAIN}/ai/topics`, { method: 'POST', body: { title: 'Default model' } })).data.slug;
    await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}`, { method: 'POST', body: { model: 'fake-fast' } });
    const n = created.length;
    await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/messages`, { method: 'POST', body: { text: 'hit the limit', model: '' } });
    await waitFor(slug, 'turn.done');
    expect(created[n].opts.model).toBeUndefined();
    server.ai.close(DOMAIN, slug);
  });

  (require('../cli/commands/ui/design').available() ? it : it.skip)('gives a design draft\'s topic the editor\'s ✦ designer, and each message the editor\'s context', async () => {
    expect((await call(`/api/accounts/${DOMAIN}/work/design`, { method: 'POST', body: { title: 'Cover', type: 'layout' } })).status).toBe(201);
    const t = await call(`/api/accounts/${DOMAIN}/ai/topics`, { method: 'POST', body: { title: 'Design: Cover', resources: ['design/cover'] } });
    const before = created.length;
    const sent = await call(`/api/accounts/${DOMAIN}/ai/topics/${t.data.slug}/messages`, { method: 'POST', body: { text: 'Haz una portada', context: { kind: 'design', name: 'cover', view: 'preview' } } });
    expect(sent.status).toBe(202);
    const rt = created[before];
    expect(typeof rt.opts.designer.mcpServer).toBe('function');
    expect(rt.opts.designer.instructions()).toContain('# Proposal designer');
    expect(rt.opts.lastText).toContain('design it only with the mcp__designer__ tools');
    expect(rt.opts.lastText).toContain('[Design editor context]');
    expect(rt.opts.lastText).toMatch(/Haz una portada$/);
    // Any other topic has no designer.
    expect(created[0].opts.designer).toBeUndefined();
    await call(`/api/accounts/${DOMAIN}/ai/topics/${t.data.slug}/stop`, { method: 'POST' });
  });

  it('queues a message sent while the turn still runs, instead of refusing it', async () => {
    const slug = (await call(`/api/accounts/${DOMAIN}/ai/topics`, { method: 'POST', body: { title: 'Follow up' } })).data.slug;
    await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/messages`, { method: 'POST', body: { text: 'first' } });
    const { hit } = await waitFor(slug, 'permission.request');
    // The turn is still waiting on that permission, so the next message is taken and queued.
    const second = await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/messages`, { method: 'POST', body: { text: 'and also this' } });
    expect(second.status).toBe(202);
    expect(second.data.queued).toBe(true);
    const topic = await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}`);
    expect(topic.data.messages.filter((m) => m.role === 'user').map((m) => m.text)).toEqual(['first', 'and also this']);
    await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/answer`, { method: 'POST', body: { requestId: hit.id, behavior: 'allow' } });
    server.ai.close(DOMAIN, slug);
  });

  it('takes pasted images: upload, show with the token in the URL, send to the model and store by name', async () => {
    const slug = (await call(`/api/accounts/${DOMAIN}/ai/topics`, { method: 'POST', body: { title: 'Screens' } })).data.slug;
    const upload = (buf, type = 'image/png') => fetch(`${base}/api/accounts/${DOMAIN}/ai/topics/${slug}/attachments`, { method: 'POST', headers: { 'x-ui-token': 't', 'content-type': type }, body: buf });
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(40, 1)]);
    let res = await upload(png);
    expect(res.status).toBe(201);
    const att = await res.json();
    expect(att).toMatchObject({ mediaType: 'image/png', bytes: png.length });
    expect(att.file).toMatch(/^\d{8}-[0-9a-f]{8}\.png$/);
    // Not an image (whatever the browser claims), too large, no token.
    expect((await upload(Buffer.from('<svg onload=alert(1)></svg>'), 'image/png')).status).toBe(400);
    expect((await upload(Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024)]))).status).toBe(413);
    expect((await fetch(`${base}/api/accounts/${DOMAIN}/ai/topics/${slug}/attachments`, { method: 'POST', body: png })).status).toBe(401);
    // The <img> URL carries the token; other names and paths are refused.
    res = await fetch(`${base}/api/accounts/${DOMAIN}/ai/topics/${slug}/attachments/${att.file}?t=t`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await res.arrayBuffer()).equals(png)).toBe(true);
    expect((await fetch(`${base}/api/accounts/${DOMAIN}/ai/topics/${slug}/attachments/${att.file}`)).status).toBe(401);
    expect((await fetch(`${base}/api/accounts/${DOMAIN}/ai/topics/${slug}/attachments/..%2Findex.json?t=t`)).status).toBe(404);
    expect((await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/messages`, { method: 'POST', body: { text: 'x', attachments: ['20260101-deadbeef.png'] } })).status).toBe(400);
    // Sent with an image and no text: the model gets the image, the turn stores its name.
    const n = created.length;
    expect((await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/messages`, { method: 'POST', body: { text: '', attachments: [att.file] } })).status).toBe(202);
    const start = await waitFor(slug, 'turn.start');
    expect(start.hit.attachments).toEqual([{ file: att.file, mediaType: 'image/png' }]);
    expect(created[n].opts.lastImages).toEqual([{ mediaType: 'image/png', data: png.toString('base64') }]);
    const { hit } = await waitFor(slug, 'permission.request');
    await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/answer`, { method: 'POST', body: { requestId: hit.id, behavior: 'deny' } });
    await waitFor(slug, 'turn.done');
    const topic = await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}`);
    expect(topic.data.messages[0].attachments).toEqual([{ file: att.file, mediaType: 'image/png' }]);
    expect(fs.readFileSync(path.join(root, 'accounts', DOMAIN, 'ai', slug, 'transcript.md'), 'utf8')).toContain(`![image](attachments/${att.file})`);
    server.ai.close(DOMAIN, slug);
  });

  it('a mode the live session refuses starts a new session in that mode, keeping the conversation', async () => {
    const slug = (await call(`/api/accounts/${DOMAIN}/ai/topics`, { method: 'POST', body: { title: 'Mode switch' } })).data.slug;
    const n = created.length;
    await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/messages`, { method: 'POST', body: { text: 'hit the limit', permissionMode: 'default' } });
    await waitFor(slug, 'turn.done');
    const seq = (await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/events?after=0&wait=0`)).data.next;
    expect((await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/messages`, { method: 'POST', body: { text: 'hit the limit again', permissionMode: 'plan' } })).status).toBe(202);
    expect(created.length).toBe(n + 2);
    expect(created[n + 1].opts.permissionMode).toBe('plan');
    expect(created[n + 1].opts.seed.map((m) => m.text)).toContain('hit the limit');
    const { events } = await waitFor(slug, 'turn.done', seq);
    expect(events.some((e) => e.type === 'session.restarted' && e.reason === 'permissionMode')).toBe(true);
    server.ai.close(DOMAIN, slug);
  });
});

describe('Plan usage windows', () => {
  const { normalizeUsage } = require('../cli/commands/ui/ai/claudeRuntime');
  const { createManager } = require('../cli/commands/ui/ai/manager');

  it('turns the /usage data into windows in percent, skipping the empty ones', () => {
    const u = normalizeUsage({
      subscription_type: 'max', rate_limits_available: true,
      rate_limits: {
        five_hour: null,
        seven_day: { utilization: 33, utilization_precise: 32.74, resets_at: '2026-12-08T04:00:00+00:00' },
        seven_day_opus: { utilization: null, resets_at: null },
        model_scoped: [{ display_name: 'Fable', utilization: 46, resets_at: '2026-12-08T04:00:00+00:00' }, { display_name: 'Fable', utilization: 99, resets_at: null }, { utilization: 5 }],
        extra_usage: { is_enabled: false, utilization: 10 },
      },
    }, 1000);
    expect(u).toEqual({ at: 1000, available: true, subscriptionType: 'max', windows: [
      { key: 'seven_day', short: '7d', label: '7-day window', pct: 32.7, resetsAt: '2026-12-08T04:00:00+00:00' },
      { key: 'model:Fable', short: 'Fable', label: '7-day window of Fable', pct: 46, resetsAt: '2026-12-08T04:00:00+00:00' },
    ] });
    expect(normalizeUsage({ subscription_type: null, rate_limits_available: false, rate_limits: null })).toMatchObject({ available: false, windows: [] });
    expect(normalizeUsage(null)).toBeNull();
  });

  it('reads the windows one probe at a time, not more often than the minimum, and keeps the last good reading', async () => {
    const answers = [{ at: 1, available: true, windows: [{ key: 'seven_day', pct: 10 }] }, null, { at: 3, available: true, windows: [] }, { at: 4, available: true, windows: [{ key: 'seven_day', pct: 12 }] }];
    let calls = 0;
    const usageProbe = async () => { calls += 1; await sleep(20); const v = answers.shift(); if (v === null) throw new Error('no network'); return v; };
    const manager = createManager({ rootDir: os.tmpdir(), runtimeFactory: () => ({}), authStatus: async () => ({ loggedIn: true }), usageProbe, usageMinMs: 60 });
    const [a, b] = await Promise.all([manager.limits(), manager.limits()]);
    expect(calls).toBe(1);
    expect(a.usage.windows[0].pct).toBe(10);
    expect(b).toEqual(a);
    expect((await manager.limits()).usage.at).toBe(1); // too soon: no new probe
    expect(calls).toBe(1);
    await sleep(70);
    expect((await manager.limits()).usage.at).toBe(1); // the probe failed
    await sleep(70);
    expect((await manager.limits()).usage.at).toBe(1); // a reading without windows does not erase them
    await sleep(70);
    expect((await manager.limits()).usage.windows[0].pct).toBe(12);
    expect(calls).toBe(4);
  });

  it('answers without a probe', async () => {
    const manager = createManager({ rootDir: os.tmpdir(), runtimeFactory: () => ({}), authStatus: async () => ({ loggedIn: true }) });
    expect(await manager.limits()).toEqual({ usage: null, rateLimits: {} });
  });
});
