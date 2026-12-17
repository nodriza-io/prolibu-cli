// The Claude runtime: one live Agent SDK session per topic, on the Claude Code login of this
// machine (no API key). It translates the SDK stream into the neutral events the page shows,
// routes permission prompts and AskUserQuestion to the page, and limits edits to the account.
//
// Verified 2026-11-26: with a clean env and no ANTHROPIC_API_KEY the session reports
// apiKeySource "none" (the subscription login); settingSources ['project'] loads AGENTS.md
// and the skills; AskUserQuestion arrives through canUseTool.
const path = require('path');
const crypto = require('crypto');

const ENV_KEEP = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'CLAUDE_CONFIG_DIR', 'SSH_AUTH_SOCK'];
const EDIT_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
const TOOL_TEXT_MAX = 4000;

function cleanEnv() {
  const env = {};
  for (const k of ENV_KEEP) if (process.env[k]) env[k] = process.env[k];
  return env;
}

function blockText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (c && c.type === 'text' ? c.text : '')).join('\n');
  return content == null ? '' : JSON.stringify(content);
}

const clip = (s, max = TOOL_TEXT_MAX) => (s.length > max ? `${s.slice(0, max)}… [${s.length - max} more chars]` : s);

function systemAppend({ domain, production, topic, seed, designer }) {
  const lines = [
    'You are the AI panel inside the Prolibu CLI local web page (a browser, not a terminal).',
    `The person is working on the Prolibu account ${domain} (${production ? 'a PRODUCTION account: every write needs a clear warning and an explicit yes' : 'a test account'}).`,
    `Its folder is accounts/${domain}/ and its API key is in accounts/${domain}/profile.json: use it through the skills' scripts, never print it.`,
    'Follow AGENTS.md: pick the prolibu-* skill for the task and follow .claude/skills/_shared/WRITE-FLOW.md before writing to the account.',
    'Keep replies short and concrete. Use AskUserQuestion when you need a decision from the person.',
    'The page has a code editor for scripts and sites, a live preview of a site, a Design tab and a Data model tab. A message may start with a [Page context: …] line naming what the person has open: treat it as what "this file", "this page" or "this object" means.',
    'In the Scripts and Sites tabs the person can press New (a folder from the skill\'s template, on this computer until Push) and, on a script, Run: it runs the version on the account by its _id with a query, after asking whether to push a folder that differs, and shows the output, the error and the log lines of that run. When a script is ready, tell them they can try it with Run; you run one yourself only with script.js run, after their yes.',
    `Design drafts for proposals live in accounts/${domain}/design/<name>/ (the Design tab). A draft is a design editor document (document.json, with design.json and, for a brand, a brand/ folder) that only the ✦ designer's tools change: its topic in the AI panel has them. Older drafts have one HTML file per page instead.`,
    `Custom objects and custom fields are edited in the Data model tab, one file per object: accounts/${domain}/objects/<Object>.json = { "object", "kind": "custom" (a custom object) | "standard" (an object of the platform), "version" (written by Pull and Publish: never edit it), "fields": { "<key>": { "label", "type", … } } }. A standard object also has "overrides": fields at the record's root, or the rules of a built-in field. Nested keys are dotted ("lost.reason"); lists are written ["string"]; leave out isCustomField. Field attributes are the ones in prolibu-custom-fields (label, type, enum, ref, required, unique, index, description, default, dependsOn…). To add fields to an object without a file, create it in this format with "version": null; to start a custom object, "kind": "custom". The tab shows your edits as you save them and checks them. Never publish from this page (no customfields.js apply, no ./prolibu object commands): publishing restarts the account once per object, so the person reviews the changes and presses Publish in the tab.`,
    '',
    `Topic: "${topic.title}" (files in accounts/${domain}/ai/${topic.slug}/: subject.md, summary.md).`,
  ];
  if (topic.subject && topic.subject.trim()) lines.push('', 'subject.md:', topic.subject.trim());
  if (topic.summary && topic.summary.trim()) lines.push('', 'Context from earlier sessions (summary.md):', topic.summary.trim());
  // A design draft's topic: you are the editor's ✦ designer, with its tools and instructions.
  if (designer) lines.push('', designer.instructions());
  if (seed && seed.length) {
    lines.push('', 'The last exchanges of this topic (other sessions, maybe other people):');
    for (const m of seed) lines.push(`${m.role === 'user' ? `User (${m.who || '?'})` : 'Assistant'}: ${clip(String(m.text || ''), 1200)}`);
  }
  return lines.join('\n');
}

function insideAccount(rootDir, domain, file) {
  if (typeof file !== 'string' || !file) return true;
  const root = path.resolve(rootDir, 'accounts', domain);
  const full = path.resolve(rootDir, file);
  return full === root || full.startsWith(root + path.sep);
}

// opts: { rootDir, domain, production, topic: {slug, title, subject, summary}, seed, permissionMode, scopeEdits, model, onEvent }
function createSession(opts) {
  const { rootDir, domain, onEvent } = opts;
  const pending = new Map();
  const queue = [];
  let wake = null;
  let closed = false;
  let started = false;
  let q = null;
  let running = false;
  const abort = new AbortController();
  const state = { sessionId: null, model: null, apiKeySource: null, permissionMode: opts.permissionMode || 'default', scopeEdits: opts.scopeEdits !== false };

  const emit = (event) => { try { onEvent({ ...event, at: Date.now() }); } catch { /* the page is gone */ } };
  const push = (item) => { queue.push(item); if (wake) { const w = wake; wake = null; w(); } };
  async function* input() {
    while (!closed) {
      if (!queue.length) { await new Promise((r) => { wake = r; }); continue; }
      const { text, images } = queue.shift();
      // Images go as content blocks before the text, the way Claude reads a pasted screenshot.
      const content = images && images.length
        ? [...images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.mediaType, data: im.data } })), { type: 'text', text: text || 'See the attached image.' }]
        : text;
      yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: '' };
    }
  }

  const canUseTool = (toolName, toolInput, options) => new Promise((resolve) => {
    const id = crypto.randomBytes(6).toString('hex');
    const kind = toolName === 'AskUserQuestion' ? 'question' : 'permission';
    pending.set(id, { resolve, toolName, toolInput });
    emit({ type: `${kind}.request`, id, tool: toolName, input: toolInput, reason: options && options.decisionReason ? String(options.decisionReason) : undefined, toolUseId: options && options.toolUseID });
    if (options && options.signal) options.signal.addEventListener('abort', () => { if (pending.delete(id)) resolve({ behavior: 'deny', message: 'Cancelled.' }); });
  });

  const hooks = {
    PreToolUse: [{
      matcher: EDIT_TOOLS.join('|'),
      hooks: [async (hookInput) => {
        if (!state.scopeEdits) return {};
        const ti = hookInput.tool_input || {};
        const file = ti.file_path || ti.notebook_path;
        if (insideAccount(rootDir, domain, file)) return {};
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `Edits are limited to accounts/${domain}/ in this topic, and ${file} is outside it.` } };
      }],
    }],
  };

  async function run() {
    const sdk = await import('@anthropic-ai/claude-agent-sdk');
    const { query } = sdk;
    // The design editor's tools, in process; they only change the draft's document.
    const designer = opts.designer ? await opts.designer.mcpServer(sdk, require('zod')) : null;
    q = query({
      prompt: input(),
      options: {
        cwd: rootDir,
        env: cleanEnv(),
        settingSources: ['project'],
        systemPrompt: { type: 'preset', preset: 'claude_code', append: systemAppend(opts) },
        permissionMode: state.permissionMode,
        // Lets the person switch to "Never ask" later in the same session; the SDK refuses that
        // switch otherwise. It changes nothing by itself: the chosen mode still decides.
        allowDangerouslySkipPermissions: true,
        includePartialMessages: true,
        // The model's thinking arrives as a summary, for the timeline (the default sends none).
        thinking: { type: 'adaptive', display: 'summarized' },
        abortController: abort,
        canUseTool,
        hooks,
        ...(designer ? { mcpServers: { designer }, allowedTools: ['mcp__designer'] } : {}),
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.effort ? { effort: opts.effort } : {}),
      },
    });
    // Text of a model reply arrives as deltas; a reply the runtime writes itself (a usage limit, a
    // login problem, an API error) arrives only as a whole assistant message. Track which replies
    // streamed so the others are not lost.
    const streamed = new Set();
    const thought = new Set(); // replies whose thinking streamed
    let streaming = null;
    let liveCall = null; // the insert_pages call being written: { index of its block, its arguments so far }
    try {
      for await (const msg of q) {
        if (msg.type === 'system' && msg.subtype === 'init') {
          state.sessionId = msg.session_id;
          state.model = msg.model;
          state.apiKeySource = msg.apiKeySource;
          emit({ type: 'session.init', sessionId: msg.session_id, model: msg.model, apiKeySource: msg.apiKeySource, tools: (msg.tools || []).length, skills: (msg.skills || []).length, version: msg.claude_code_version });
          // Catalog and account, asked once per session without blocking the stream.
          Promise.resolve().then(async () => {
            try { const models = await q.supportedModels(); emit({ type: 'models', models: (models || []).map((m) => ({ value: m.value, label: m.displayName || m.value, resolvedModel: m.resolvedModel || null, description: m.description || null })) }); } catch { /* older runtime */ }
            try { const a = await q.accountInfo(); emit({ type: 'account', email: a.email || null, organization: a.organization || null, subscriptionType: a.subscriptionType || null, apiProvider: a.apiProvider || null }); } catch { /* older runtime */ }
          });
        } else if (msg.type === 'system' && msg.subtype === 'rate_limit_event') {
          emit({ type: 'rate_limit', info: msg.rate_limit_info || msg });
        } else if (msg.type === 'stream_event') {
          const ev = msg.event || {};
          // The editor's live preview: the pages of an insert_pages call appear while the model writes them.
          if (opts.designer && !msg.parent_tool_use_id) {
            if (ev.type === 'content_block_start') liveCall = ev.content_block && ev.content_block.type === 'tool_use' && ev.content_block.name === 'mcp__designer__insert_pages' ? { index: ev.index, text: '' } : null;
            else if (liveCall && ev.type === 'content_block_delta' && ev.index === liveCall.index && ev.delta && ev.delta.type === 'input_json_delta') {
              liveCall.text += ev.delta.partial_json || '';
              opts.designer.partial(liveCall.text, () => emit({ type: 'design.live' }));
            }
          }
          if (ev.type === 'message_start' && ev.message) streaming = ev.message.id || null;
          if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta' && !msg.parent_tool_use_id) { if (streaming) streamed.add(streaming); emit({ type: 'assistant.delta', text: ev.delta.text }); }
          // The model's reasoning, when the runtime shares it: a step of the page's timeline.
          if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'thinking_delta' && ev.delta.thinking && !msg.parent_tool_use_id) { if (streaming) thought.add(streaming); emit({ type: 'assistant.thinking', text: ev.delta.thinking }); }
        } else if (msg.type === 'assistant') {
          const content = (msg.message && Array.isArray(msg.message.content)) ? msg.message.content : [];
          const text = content.filter((b) => b.type === 'text').map((b) => b.text || '').join('');
          const thinking = content.filter((b) => b.type === 'thinking').map((b) => b.thinking || '').join('\n');
          if (!msg.error && thinking.trim() && !msg.parent_tool_use_id && !thought.has(msg.message && msg.message.id)) emit({ type: 'assistant.thinking', text: thinking });
          if (msg.error) emit({ type: 'agent.error', kind: String(msg.error), message: text || String(msg.error) });
          else if (text && !msg.parent_tool_use_id && !streamed.has(msg.message && msg.message.id)) emit({ type: 'assistant.delta', text });
          for (const b of content) {
            if (b.type === 'tool_use') emit({ type: 'tool.use', id: b.id, name: b.name, input: b.input, parent: msg.parent_tool_use_id || null });
          }
        } else if (msg.type === 'user') {
          for (const b of (msg.message && Array.isArray(msg.message.content) ? msg.message.content : [])) {
            if (b.type === 'tool_result') emit({ type: 'tool.result', id: b.tool_use_id, text: clip(blockText(b.content)), isError: Boolean(b.is_error) });
          }
        } else if (msg.type === 'result') {
          running = false;
          // A call that was written but never ran (denied, stopped) leaves no live pages behind.
          liveCall = null;
          if (opts.designer) opts.designer.clearLive();
          emit({
            type: 'turn.done', subtype: msg.subtype, numTurns: msg.num_turns, durationMs: msg.duration_ms, costUsd: msg.total_cost_usd,
            usage: msg.usage ? { input: msg.usage.input_tokens, output: msg.usage.output_tokens, cacheRead: msg.usage.cache_read_input_tokens, cacheWrite: msg.usage.cache_creation_input_tokens } : null,
            error: msg.is_error || (msg.subtype && msg.subtype !== 'success') ? (msg.result || (Array.isArray(msg.errors) && msg.errors.join('; ')) || msg.subtype || 'error') : null,
          });
        }
      }
      emit({ type: 'session.closed' });
    } catch (err) {
      running = false;
      emit({ type: 'error', message: err && err.message ? err.message : String(err) });
      emit({ type: 'session.closed' });
    } finally {
      closed = true;
      if (opts.designer) opts.designer.clearLive();
      for (const [, p] of pending) p.resolve({ behavior: 'deny', message: 'Session ended.' });
      pending.clear();
    }
  }

  return {
    get state() { return { ...state, running, started, closed }; },
    // images: [{ mediaType, data (base64) }]
    send(text, images = []) {
      if (closed) throw new Error('This session has ended. Open the topic again to start a new one.');
      if (!started) { started = true; run(); }
      running = true;
      push({ text, images });
    },
    answer(id, decision) {
      const p = pending.get(id);
      if (!p) return false;
      pending.delete(id);
      if (decision.behavior === 'allow') {
        if (p.toolName === 'AskUserQuestion') p.resolve({ behavior: 'allow', updatedInput: { questions: p.toolInput.questions, answers: decision.answers || {} } });
        else p.resolve({ behavior: 'allow', updatedInput: p.toolInput });
      } else {
        p.resolve({ behavior: 'deny', message: decision.message || 'Denied from the Prolibu CLI page.' });
      }
      return true;
    },
    async setPermissionMode(mode) {
      state.permissionMode = mode;
      if (q && q.setPermissionMode && started) {
        await q.setPermissionMode(mode); // a refusal reaches the manager, which restarts the session in this mode
      }
    },
    setScopeEdits(on) { state.scopeEdits = Boolean(on); },
    async setModel(model) {
      opts.model = model || undefined;
      if (q && q.setModel) { try { await q.setModel(model || undefined); } catch { /* not live yet */ } }
    },
    async interrupt() { if (q && q.interrupt) { try { await q.interrupt(); } catch { /* ignore */ } } },
    stop() { closed = true; if (wake) { const w = wake; wake = null; w(); } abort.abort(); },
  };
}

// The plan's usage windows (what /usage shows), as the page draws them: percent used, 0 to 100.
function normalizeUsage(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const rl = raw.rate_limits && typeof raw.rate_limits === 'object' ? raw.rate_limits : {};
  const windows = [];
  const add = (key, short, label, w) => {
    if (!w || typeof w !== 'object' || windows.some((x) => x.short === short)) return;
    const pct = typeof w.utilization_precise === 'number' ? w.utilization_precise : w.utilization;
    if (typeof pct !== 'number' || !Number.isFinite(pct)) return;
    windows.push({ key, short, label, pct: Math.max(0, Math.round(pct * 10) / 10), resetsAt: typeof w.resets_at === 'string' ? w.resets_at : null });
  };
  add('five_hour', '5h', '5-hour window', rl.five_hour);
  add('seven_day', '7d', '7-day window', rl.seven_day);
  add('seven_day_opus', 'Opus', '7-day window of Opus', rl.seven_day_opus);
  add('seven_day_sonnet', 'Sonnet', '7-day window of Sonnet', rl.seven_day_sonnet);
  for (const m of Array.isArray(rl.model_scoped) ? rl.model_scoped : []) {
    const name = m && typeof m.display_name === 'string' ? m.display_name.trim().slice(0, 24) : '';
    if (name) add(`model:${name}`, name, `7-day window of ${name}`, m);
  }
  if (rl.extra_usage && rl.extra_usage.is_enabled) add('overage', 'Extra', 'Extra usage this month', rl.extra_usage);
  return { at: now, available: Boolean(raw.rate_limits_available), subscriptionType: typeof raw.subscription_type === 'string' ? raw.subscription_type : null, windows };
}

// Asks a short-lived runtime for those windows. No message is sent, so it spends no tokens.
// The SDK marks the call experimental: a missing method, a failure or a timeout gives null,
// and the page then shows only the limits the conversation stream reports.
const USAGE_CALL = 'usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET';
async function fetchUsage({ rootDir, timeoutMs = 15000 }) {
  const { query } = await import('@anthropic-ai/claude-agent-sdk');
  const abort = new AbortController();
  let release = () => {};
  let timer = null;
  // An input that never says anything and ends when released.
  const idle = { [Symbol.asyncIterator]: () => ({ next: () => new Promise((r) => { release = () => r({ done: true, value: undefined }); }) }) };
  const q = query({ prompt: idle, options: { cwd: rootDir, env: cleanEnv(), settingSources: [], abortController: abort } });
  (async () => { try { for await (const msg of q) void msg; } catch { /* aborted below */ } })();
  try {
    if (typeof q[USAGE_CALL] !== 'function') return null;
    const raw = await Promise.race([
      q[USAGE_CALL]({ skipBehaviors: true }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The usage call timed out.')), timeoutMs); }),
    ]);
    return normalizeUsage(raw);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    release();
    abort.abort();
  }
}

module.exports = { createSession, systemAppend, insideAccount, cleanEnv, normalizeUsage, fetchUsage };
