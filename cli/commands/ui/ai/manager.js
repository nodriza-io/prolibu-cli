// Live conversations: one runtime session per open topic, an event buffer the page long-polls,
// and the glue that stores every turn in the topic's session file (with the account key
// redacted). The runtime is injectable so tests use a scripted one.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const info = require('../../../core/accountInfo');
const topics = require('./topics');
const { contextNote } = require('../workspace');

const BUFFER_MAX = 4000;
const POLL_WAIT_MS = 20000;
const DRAFT_RE = /^design\/([A-Za-z0-9][A-Za-z0-9._-]{0,99})$/;
const SEED_TURNS = 10;
const THINK_MAX = 20000; // characters of one reasoning step kept while the turn runs
const USAGE_MIN_MS = 10000; // the plan windows are asked again no sooner than this

// `claude auth status --json`: who this machine is logged in as. Cached a few minutes.
function claudeAuthStatus() {
  return new Promise((resolve) => {
    const env = {}; for (const k of ['PATH', 'HOME', 'USER', 'SHELL', 'TMPDIR', 'LANG', 'CLAUDE_CONFIG_DIR']) if (process.env[k]) env[k] = process.env[k];
    execFile('claude', ['auth', 'status', '--json'], { env, timeout: 15000 }, (err, stdout) => {
      try { resolve({ ...JSON.parse(String(stdout || '{}')), error: err && !stdout ? err.message : undefined }); } catch { resolve({ loggedIn: false, error: err ? err.message : 'claude auth status gave no JSON' }); }
    });
  });
}

// Plan and organization from Claude Code's own config file (no secrets in these fields).
function claudePlan() {
  const dirs = [process.env.CLAUDE_CONFIG_DIR, os.homedir()].filter(Boolean);
  for (const d of dirs) {
    try {
      const o = JSON.parse(fs.readFileSync(path.join(d, '.claude.json'), 'utf8')).oauthAccount || {};
      return { plan: o.planDisplayName || null, organization: o.organizationName || null, email: o.emailAddress || null, rateLimitTier: o.organizationRateLimitTier || null };
    } catch { /* next */ }
  }
  return {};
}

function createManager({ rootDir, runtimeFactory, authStatus = claudeAuthStatus, usageProbe = null, usageMinMs = USAGE_MIN_MS }) {
  const live = new Map();
  let designerFor = null;
  const limits = {}; // rateLimitType → latest info (the Claude account's windows, shared by every topic)
  let models = null; // last catalog the runtime reported
  let claudeAccount = null; // last accountInfo() the runtime reported
  const usage = { at: 0, value: null, pending: null }; // the plan's usage windows, from usageProbe
  let authCache = { at: 0, value: null }; // `${domain}/${slug}` → { domain, slug, runtime, session, events, seq, waiters, turn, who, secret }
  const key = (domain, slug) => `${domain}/${slug}`;
  const who = topics.currentUser(rootDir);

  function record(entry, event) {
    const e = { seq: ++entry.seq, ...event };
    entry.events.push(e);
    if (entry.events.length > BUFFER_MAX) entry.events.splice(0, entry.events.length - BUFFER_MAX);
    for (const w of entry.waiters.splice(0)) w();
    return e;
  }

  function redactEvent(event, secret) {
    if (!secret) return event;
    const out = { ...event };
    if (typeof out.text === 'string') out.text = topics.redact(out.text, secret);
    if (out.input !== undefined) out.input = JSON.parse(topics.redact(JSON.stringify(out.input), secret));
    return out;
  }

  function handle(entry, raw) {
    const event = redactEvent(raw, entry.secret);
    const t = entry.turn;
    if (event.type === 'session.init') {
      topics.setProviderSession(entry.session, event.sessionId, event.model);
      entry.init = event;
    } else if (event.type === 'rate_limit' && event.info) {
      const i = event.info;
      limits[i.rateLimitType || 'unknown'] = { status: i.status, utilization: typeof i.utilization === 'number' ? i.utilization : null, resetsAt: i.resetsAt || null, isUsingOverage: Boolean(i.isUsingOverage), at: Date.now() };
    } else if (event.type === 'models') {
      models = event.models;
    } else if (event.type === 'account') {
      claudeAccount = event;
    } else if (event.type === 'agent.error' && t) {
      t.error = { kind: event.kind || 'error', message: event.message || '' };
    } else if (event.type === 'assistant.delta' && t) {
      // steps: the order things happened in (text, reasoning, tool calls), for the page's timeline.
      t.text += event.text;
      const last = t.steps[t.steps.length - 1];
      if (last && last.k === 'text') last.n += event.text.length; else t.steps.push({ k: 'text', n: event.text.length });
    } else if (event.type === 'assistant.thinking' && t) {
      const last = t.steps[t.steps.length - 1];
      if (last && last.k === 'think') { if (last.text.length < THINK_MAX) last.text += event.text; } else t.steps.push({ k: 'think', text: String(event.text || '') });
    } else if (event.type === 'tool.use' && t) {
      t.steps.push({ k: 'tool', i: t.tools.length });
      t.tools.push({ id: event.id, name: event.name, input: event.input, result: undefined, isError: false, sub: Boolean(event.parent), startedAt: event.at });
    } else if (event.type === 'tool.result' && t) {
      const tool = t.tools.find((x) => x.id === event.id);
      if (tool) {
        tool.result = event.text;
        tool.isError = event.isError;
        // How long the call took, kept with the reply (the page shows the slow ones).
        if (Number.isFinite(event.at) && Number.isFinite(tool.startedAt)) tool.ms = event.at - tool.startedAt;
      }
    } else if ((event.type === 'permission.request' || event.type === 'question.request') && t) {
      t.requests.push({ id: event.id, tool: event.tool, decision: null });
    } else if (event.type === 'turn.done' || event.type === 'error') {
      if (t) {
        if (!t.error && event.type === 'error') t.error = { kind: 'session', message: event.message || '' };
        if (!t.error && event.error) t.error = { kind: event.subtype && event.subtype !== 'success' ? event.subtype : 'error', message: String(event.error) };
        if (t.error && !event.kind) event.kind = t.error.kind;
        const tools = t.tools.map((x) => ({ ...x, decision: (t.requests.find((r) => r.tool === x.name && r.decision) || {}).decision }));
        const stored = topics.appendMessage({
          rootDir, domain: entry.domain, slug: entry.slug, session: entry.session, secret: entry.secret,
          message: { role: 'assistant', text: t.text, steps: t.steps, error: t.error || undefined, tools, usage: event.usage ? { ...event.usage, costUsd: event.costUsd, durationMs: event.durationMs } : undefined },
        });
        event.messageId = stored.id;
        entry.turn = null;
      }
    }
    record(entry, event);
  }

  // carry: the event buffer and sequence of a session being replaced, so the page's polling continues.
  function ensure(domain, slug, prefs = {}, carry = null) {
    const k = key(domain, slug);
    const existing = live.get(k);
    if (existing && !existing.runtime.state.closed) return existing;
    const acc = info.describeAccount(rootDir, domain);
    const topic = topics.getTopic(rootDir, domain, slug);
    if (!topic) throw new Error(`No topic '${slug}'.`);
    const secret = info.readApiKey(rootDir, domain);
    // A topic made for a design draft designs it with the editor's ✦ tools (design/index.js).
    const draft = (topic.resources || []).map((r) => DRAFT_RE.exec(String(r))).find(Boolean);
    let designer = null;
    if (draft && designerFor) { try { designer = designerFor(domain, draft[1]); } catch { /* the draft is gone */ } }
    const entry = {
      domain, slug, events: carry ? carry.events : (existing ? existing.events : []), seq: carry ? carry.seq : (existing ? existing.seq : 0), waiters: [], turn: null, secret, init: null,
      // What the page sends wins, including an explicit "Default" (null); the topic's saved choice is the fallback.
      model: prefs.model !== undefined ? prefs.model || null : topic.model || null,
      effort: prefs.effort !== undefined ? prefs.effort || null : topic.effort || null,
      permissionMode: prefs.permissionMode || topic.permissionMode || 'bypassPermissions',
      scopeEdits: typeof prefs.scopeEdits === 'boolean' ? prefs.scopeEdits : (typeof topic.scopeEdits === 'boolean' ? topic.scopeEdits : true),
    };
    entry.session = topics.startSession({ rootDir, domain, slug, who, provider: 'claude' });
    entry.runtime = runtimeFactory({
      rootDir, domain, production: Boolean(acc.production),
      topic: { slug, title: topic.title, subject: topic.subject, summary: topic.summary },
      seed: topic.messages.slice(-SEED_TURNS).map((m) => ({ role: m.role, who: m.who, text: m.attachments && m.attachments.length ? `${m.text} [${m.attachments.length} image(s) attached: ${m.attachments.map((a) => `ai/${slug}/attachments/${a.file}`).join(', ')}]` : m.text })),
      permissionMode: entry.permissionMode, scopeEdits: entry.scopeEdits, model: entry.model || undefined, effort: entry.effort || undefined,
      ...(designer ? { designer } : {}),
      onEvent: (event) => handle(entry, event),
    });
    entry.designer = designer;
    entry.draft = designer ? draft[1] : null;
    live.set(k, entry);
    return entry;
  }

  return {
    who,
    // The server's factory of a draft's designer: (domain, name) → designer, or null.
    useDesigners(fn) { designerFor = fn; },
    status(domain, slug) {
      const entry = live.get(key(domain, slug));
      if (!entry) return { active: false };
      const s = entry.runtime.state;
      return { active: !s.closed, running: s.running, permissionMode: entry.permissionMode, scopeEdits: entry.scopeEdits, model: entry.model, effort: entry.effort, init: entry.init, seq: entry.seq, pending: entry.turn ? entry.turn.requests.filter((r) => !r.decision) : [] };
    },
    // `context` is what the person has open in the page's editor ({ kind, name, file, line, view }):
    // the agent is told in one line before the message; the stored message keeps the text as typed.
    async send({ domain, slug, text, context, attachments, permissionMode, scopeEdits, model, effort }) {
      const clean = String(text || '').trim();
      const images = topics.readAttachments(rootDir, domain, slug, attachments);
      if (!clean && !images.length) throw new Error('Write a message first.');
      let entry = ensure(domain, slug, { permissionMode, scopeEdits, model, effort });
      // Effort is fixed when a session starts: a change ends the live session and seeds a new one.
      if (effort !== undefined && (effort || null) !== (entry.effort || null) && entry.runtime.state.started) {
        const carry = { seq: entry.seq, events: entry.events };
        entry.runtime.stop();
        live.delete(key(domain, slug));
        entry = ensure(domain, slug, { permissionMode, scopeEdits, model, effort }, carry);
        record(entry, { type: 'session.restarted', reason: 'effort' });
      }
      if (model !== undefined && (model || null) !== (entry.model || null)) { entry.model = model || null; await entry.runtime.setModel(entry.model || undefined); }
      if (entry.runtime.state.running) {
        entry.runtime.send(clean, images.map((im) => ({ mediaType: im.mediaType, data: im.data })));
        topics.appendMessage({ rootDir, domain, slug, session: entry.session, secret: entry.secret, message: { role: 'user', who, text: clean, attachments: [], context } });
        record(entry, { type: 'turn.queued', who, text: topics.redact(clean, entry.secret) });
        return { seq: entry.seq, queued: true };
      }
      if (permissionMode && permissionMode !== entry.permissionMode) {
        try {
          await entry.runtime.setPermissionMode(permissionMode);
          entry.permissionMode = permissionMode;
        } catch {
          // The live session refused the switch: start a new one in that mode, keeping the conversation.
          const carry = { seq: entry.seq, events: entry.events };
          entry.runtime.stop();
          live.delete(key(domain, slug));
          entry = ensure(domain, slug, { permissionMode, scopeEdits, model, effort }, carry);
          record(entry, { type: 'session.restarted', reason: 'permissionMode' });
        }
      }
      if (typeof scopeEdits === 'boolean' && scopeEdits !== entry.scopeEdits) { entry.scopeEdits = scopeEdits; entry.runtime.setScopeEdits(scopeEdits); }
      const attached = images.map((im) => ({ file: im.file, mediaType: im.mediaType }));
      topics.appendMessage({ rootDir, domain, slug, session: entry.session, secret: entry.secret, message: { role: 'user', who, text: clean, attachments: attached, context } });
      entry.turn = { text: '', tools: [], requests: [], steps: [] };
      record(entry, { type: 'turn.start', who, text: topics.redact(clean, entry.secret), attachments: attached, context: context || undefined });
      let note = contextNote(domain, context);
      if (entry.designer) {
        // Like the editor: every message starts a turn that reads the guide's base again, and
        // carries the page in view, the pages and the brand.
        await entry.designer.newTurn();
        const viewing = context && context.kind === 'design' && context.name === entry.draft ? context.file : null;
        const host = await entry.designer.context(viewing).catch(() => '');
        if (host) note = `${note ? `${note}\n\n` : ''}[Design editor context]\n${host}`;
      }
      entry.runtime.send(note ? `${note}\n\n${clean}` : clean, images.map((im) => ({ mediaType: im.mediaType, data: im.data })));
      return { seq: entry.seq };
    },
    async events(domain, slug, after = 0, waitMs = POLL_WAIT_MS) {
      const entry = live.get(key(domain, slug));
      if (!entry) return { events: [], next: after, active: false };
      const pick = () => entry.events.filter((e) => e.seq > after);
      let out = pick();
      if (!out.length && waitMs > 0) {
        await new Promise((resolve) => { entry.waiters.push(resolve); setTimeout(resolve, waitMs); });
        out = pick();
      }
      return { events: out, next: out.length ? out[out.length - 1].seq : after, active: !entry.runtime.state.closed, running: entry.runtime.state.running };
    },
    answer(domain, slug, requestId, decision) {
      const entry = live.get(key(domain, slug));
      if (!entry) throw new Error('No live session for this topic.');
      const ok = entry.runtime.answer(requestId, decision);
      if (!ok) throw new Error('That request was already answered.');
      if (entry.turn) { const r = entry.turn.requests.find((x) => x.id === requestId); if (r) r.decision = decision.behavior; }
      record(entry, { type: 'request.answered', id: requestId, behavior: decision.behavior });
      return { ok: true };
    },
    async stop(domain, slug) {
      const entry = live.get(key(domain, slug));
      if (!entry) return { ok: true };
      await entry.runtime.interrupt();
      return { ok: true };
    },
    async account() {
      if (Date.now() - authCache.at > 120000) { authCache = { at: Date.now(), value: await authStatus() }; }
      const auth = authCache.value || {};
      const plan = claudePlan();
      return {
        loggedIn: Boolean(auth.loggedIn), email: auth.email || (claudeAccount && claudeAccount.email) || plan.email || null, authMethod: auth.authMethod || null, apiProvider: auth.apiProvider || null,
        organization: (claudeAccount && claudeAccount.organization) || auth.orgName || plan.organization || null, subscriptionType: auth.subscriptionType || (claudeAccount && claudeAccount.subscriptionType) || null, plan: plan.plan || null, rateLimitTier: plan.rateLimitTier || null,
        error: auth.error || null, rateLimits: limits, models, who: who,
      };
    },
    // The plan's usage windows, read again when the last reading is older than usageMinMs (one
    // probe at a time). A failed reading, or one without windows, keeps the previous one.
    async limits() {
      if (usageProbe && !usage.pending && Date.now() - usage.at >= usageMinMs) {
        usage.pending = Promise.resolve().then(() => usageProbe({ rootDir })).then((v) => {
          if (v && (v.windows.length || !v.available || !usage.value)) usage.value = v;
        }, () => {}).then(() => { usage.at = Date.now(); usage.pending = null; });
      }
      if (usage.pending) await usage.pending;
      return { usage: usage.value, rateLimits: limits };
    },
    close(domain, slug) {
      const entry = live.get(key(domain, slug));
      if (!entry) return { ok: true };
      entry.runtime.stop();
      live.delete(key(domain, slug));
      return { ok: true };
    },
    closeAll() { for (const [k, entry] of live) { entry.runtime.stop(); live.delete(k); } },
  };
}

module.exports = { createManager };
