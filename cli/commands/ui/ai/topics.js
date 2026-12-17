// Conversations with the AI, stored in the account's own folder so they travel with git:
//
//   accounts/<domain>/ai/
//     index.json                 topics: slug, title, status, participants, resources, dates
//     <slug>/subject.md          goal and decisions (the agent keeps it up to date on request)
//     <slug>/summary.md          compressed context used to resume the topic elsewhere
//     <slug>/sessions/*.json     one file per session (person + machine): never conflicts in git
//     <slug>/transcript.md       generated from the sessions, for humans and pull requests
//     <slug>/attachments/*       images pasted into the conversation (screenshots), by name
//
// Nothing here talks to a model. Every function takes rootDir so tests use a temp folder.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const MAX_TEXT = 200000;
// The Claude Code permission modes the panel offers. 'auto' = a classifier decides and only
// asks (through the page) when it cannot; 'bypassPermissions' = never asks.
const PERMISSION_MODES = ['auto', 'acceptEdits', 'default', 'plan', 'bypassPermissions'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MODEL_RE = /^[a-z0-9][a-z0-9.:_-]{1,79}$/i;
const MAX_TOOL_TEXT = 1200;
const MAX_THINK_TEXT = 2000;

function aiDir(rootDir, domain) {
  return path.join(rootDir, 'accounts', domain, 'ai');
}

function topicDir(rootDir, domain, slug) {
  return path.join(aiDir(rootDir, domain), slug);
}

// Images attached to a message. Names are generated here (date + random), never taken from the page.
const ATTACH_RE = /^\d{8}-[0-9a-f]{8}\.(png|jpg|gif|webp)$/;
const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // Claude's limit per image
const MAX_ATTACHMENTS = 6;

// The format from the file's first bytes; the browser's claimed type is not trusted.
function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.toString('latin1', 0, 4) === 'GIF8') return 'gif';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

function attachmentPath(rootDir, domain, slug, file) {
  if (!ATTACH_RE.test(String(file || ''))) throw new Error('Not an attachment name.');
  return path.join(topicDir(rootDir, domain, slug), 'attachments', file);
}

function saveAttachment(rootDir, domain, slug, buf) {
  if (!fs.existsSync(topicDir(rootDir, domain, slug))) throw new Error(`No topic '${slug}'.`);
  const ext = sniffImage(buf);
  if (!ext) throw new Error('Only PNG, JPEG, GIF or WebP images can be attached.');
  if (buf.length > MAX_IMAGE_BYTES) throw new Error('The image is larger than 5 MB.');
  const file = `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
  const full = attachmentPath(rootDir, domain, slug, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, buf);
  return { file, mediaType: IMAGE_TYPES[ext], bytes: buf.length };
}

// For the model: base64 content blocks of the named attachments (unknown names are refused).
function readAttachments(rootDir, domain, slug, files) {
  const list = Array.isArray(files) ? files : [];
  if (list.length > MAX_ATTACHMENTS) throw new Error(`At most ${MAX_ATTACHMENTS} images per message.`);
  return list.map((file) => {
    const full = attachmentPath(rootDir, domain, slug, file);
    if (!fs.existsSync(full)) throw new Error(`The image ${file} is not in this topic.`);
    const ext = path.extname(file).slice(1);
    return { file, mediaType: IMAGE_TYPES[ext], data: fs.readFileSync(full).toString('base64') };
  });
}

function slugify(title) {
  const base = String(title || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 60).replace(/-+$/g, '');
  return base || 'topic';
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

// Who is talking: the git identity of this machine, or the OS user.
function currentUser(rootDir) {
  for (const key of ['user.email', 'user.name']) {
    try {
      const v = execFileSync('git', ['-C', rootDir, 'config', key], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
      if (v) return v;
    } catch {
      // try the next one
    }
  }
  try {
    return os.userInfo().username;
  } catch {
    return 'unknown';
  }
}

// Replaces a secret everywhere in a text. The account's API key must never land in git.
function redact(text, secret) {
  if (typeof text !== 'string' || !secret || secret.length < 8) return text;
  return text.split(secret).join('[redacted]');
}

function readIndex(rootDir, domain) {
  return readJson(path.join(aiDir(rootDir, domain), 'index.json'), { topics: [] });
}

function writeIndex(rootDir, domain, index) {
  writeJson(path.join(aiDir(rootDir, domain), 'index.json'), index);
}

function listTopics(rootDir, domain) {
  const index = readIndex(rootDir, domain);
  // Folders that exist but are not in the index (brought by git before the index merged).
  let folders = [];
  try {
    folders = fs.readdirSync(aiDir(rootDir, domain), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    folders = [];
  }
  let changed = false;
  for (const slug of folders) {
    if (index.topics.some((t) => t.slug === slug)) continue;
    const subject = readText(path.join(topicDir(rootDir, domain, slug), 'subject.md'));
    const title = (/^#\s+(.+)$/m.exec(subject) || [])[1] || slug;
    index.topics.push({ slug, title, status: 'open', createdAt: null, updatedAt: null, participants: [], resources: [], turns: 0 });
    changed = true;
  }
  if (changed) writeIndex(rootDir, domain, index);
  return index.topics.slice().sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function createTopic({ rootDir, domain, title, resources = [], who }) {
  const clean = String(title || '').trim();
  if (!clean) throw new Error('The topic needs a title.');
  const index = readIndex(rootDir, domain);
  const base = slugify(clean);
  let slug = base;
  for (let n = 2; index.topics.some((t) => t.slug === slug) || fs.existsSync(topicDir(rootDir, domain, slug)); n += 1) slug = `${base}-${n}`;
  const now = new Date().toISOString();
  const dir = topicDir(rootDir, domain, slug);
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'subject.md'), `# ${clean}\n\n## Goal\n\n(not written yet)\n\n## Decisions\n\n`);
  fs.writeFileSync(path.join(dir, 'summary.md'), '');
  const entry = {
    slug, title: clean, status: 'open', createdAt: now, updatedAt: now, participants: who ? [who] : [], resources: Array.isArray(resources) ? resources.map(String) : [], turns: 0, lastProvider: null,
  };
  index.topics.push(entry);
  writeIndex(rootDir, domain, index);
  regenerateTranscript(rootDir, domain, slug);
  return entry;
}

function updateTopic(rootDir, domain, slug, patch) {
  const index = readIndex(rootDir, domain);
  const entry = index.topics.find((t) => t.slug === slug);
  if (!entry) throw new Error(`No topic '${slug}'.`);
  if (typeof patch.title === 'string' && patch.title.trim()) entry.title = patch.title.trim();
  if (patch.status === 'open' || patch.status === 'closed') entry.status = patch.status;
  if (Array.isArray(patch.resources)) entry.resources = patch.resources.map(String);
  if (PERMISSION_MODES.includes(patch.permissionMode)) entry.permissionMode = patch.permissionMode;
  if (typeof patch.scopeEdits === 'boolean') entry.scopeEdits = patch.scopeEdits;
  if (patch.model !== undefined) { if (patch.model && MODEL_RE.test(patch.model)) entry.model = patch.model; else if (!patch.model) delete entry.model; }
  if (patch.effort !== undefined) { if (EFFORTS.includes(patch.effort)) entry.effort = patch.effort; else if (!patch.effort) delete entry.effort; }
  if (!patch.touch) return (writeIndex(rootDir, domain, index), entry);
  entry.updatedAt = new Date().toISOString();
  writeIndex(rootDir, domain, index);
  return entry;
}

function deleteTopic(rootDir, domain, slug) {
  const index = readIndex(rootDir, domain);
  const i = index.topics.findIndex((t) => t.slug === slug);
  if (i === -1) throw new Error(`No topic '${slug}'.`);
  index.topics.splice(i, 1);
  writeIndex(rootDir, domain, index);
  const dir = topicDir(rootDir, domain, slug);
  fs.rmSync(dir, { recursive: true, force: true });
  return { ok: true };
}

function sessionsDir(rootDir, domain, slug) {
  return path.join(topicDir(rootDir, domain, slug), 'sessions');
}

function listSessions(rootDir, domain, slug) {
  const dir = sessionsDir(rootDir, domain, slug);
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  } catch {
    return [];
  }
  return files.map((f) => readJson(path.join(dir, f), null)).filter(Boolean);
}

function getTopic(rootDir, domain, slug) {
  const entry = readIndex(rootDir, domain).topics.find((t) => t.slug === slug);
  if (!entry) return null;
  const dir = topicDir(rootDir, domain, slug);
  const sessions = listSessions(rootDir, domain, slug);
  const messages = [];
  for (const s of sessions) {
    for (const m of s.messages || []) messages.push({ ...m, sessionId: s.id, who: m.who || s.who, provider: s.provider, model: s.model });
  }
  messages.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return {
    ...entry,
    subject: readText(path.join(dir, 'subject.md')),
    summary: readText(path.join(dir, 'summary.md')),
    sessions: sessions.map((s) => ({ id: s.id, startedAt: s.startedAt, who: s.who, provider: s.provider, model: s.model, messages: (s.messages || []).length })),
    messages,
  };
}

function startSession({ rootDir, domain, slug, who, provider, model }) {
  const id = crypto.randomBytes(4).toString('hex');
  const startedAt = new Date().toISOString();
  const safeWho = String(who || 'unknown').replace(/[^a-z0-9@._-]/gi, '_').slice(0, 40);
  const file = path.join(sessionsDir(rootDir, domain, slug), `${startedAt.slice(0, 10)}-${safeWho}-${id}.json`);
  const session = { id, file, startedAt, who: who || 'unknown', provider: provider || 'claude', model: model || null, providerSessionId: null, messages: [] };
  writeJson(file, stripFile(session));
  const index = readIndex(rootDir, domain);
  const entry = index.topics.find((t) => t.slug === slug);
  if (entry) {
    if (who && !entry.participants.includes(who)) entry.participants.push(who);
    entry.lastProvider = session.provider;
    writeIndex(rootDir, domain, index);
  }
  return session;
}

const stripFile = ({ file, ...rest }) => rest;

function saveSession(session) {
  writeJson(session.file, stripFile(session));
}

function clip(text, max) {
  const s = typeof text === 'string' ? text : JSON.stringify(text);
  if (!s) return '';
  return s.length > max ? `${s.slice(0, max)}… [${s.length - max} more chars]` : s;
}

// Appends one message to a session file and refreshes the index and the transcript.
function appendMessage({ rootDir, domain, slug, session, message, secret }) {
  const m = {
    id: message.id || crypto.randomBytes(4).toString('hex'),
    role: message.role,
    at: message.at || new Date().toISOString(),
    who: message.who,
    kind: message.kind || 'message',
    text: clip(redact(message.text || '', secret), MAX_TEXT),
  };
  if (Array.isArray(message.tools) && message.tools.length) {
    m.tools = message.tools.map((t) => ({
      name: t.name,
      input: clip(redact(typeof t.input === 'string' ? t.input : JSON.stringify(t.input || {}), secret), MAX_TOOL_TEXT),
      result: t.result === undefined ? undefined : clip(redact(typeof t.result === 'string' ? t.result : JSON.stringify(t.result), secret), MAX_TOOL_TEXT),
      isError: Boolean(t.isError),
      decision: t.decision,
      sub: t.sub ? true : undefined,
      ms: Number.isFinite(t.ms) && t.ms >= 0 ? Math.round(t.ms) : undefined,
    }));
  }
  const steps = storedSteps(message, m, secret);
  if (steps) m.steps = steps;
  if (message.usage) m.usage = message.usage;
  if (Array.isArray(message.attachments) && message.attachments.length) m.attachments = message.attachments.filter((a) => a && ATTACH_RE.test(a.file)).map((a) => ({ file: a.file, mediaType: a.mediaType }));
  if (message.context && message.context.kind && message.context.name) m.context = { kind: String(message.context.kind), name: String(message.context.name), file: message.context.file ? String(message.context.file) : undefined };
  if (message.error && message.error.kind) m.error = { kind: String(message.error.kind).slice(0, 40), message: clip(redact(String(message.error.message || ''), secret), MAX_TOOL_TEXT) };
  session.messages.push(m);
  saveSession(session);
  const index = readIndex(rootDir, domain);
  const entry = index.topics.find((t) => t.slug === slug);
  if (entry) {
    entry.updatedAt = m.at;
    if (m.role === 'assistant') entry.turns = (entry.turns || 0) + 1;
    if (session.model) entry.lastModel = session.model;
    writeIndex(rootDir, domain, index);
  }
  regenerateTranscript(rootDir, domain, slug);
  return m;
}

// The order of a reply (text, reasoning, tool calls) for the page's timeline. Text steps are
// lengths into the stored text, tool steps are indexes into the stored tools. Kept only when the
// reply had more than text, and only when the lengths still add up to the text as it was stored.
function storedSteps(message, m, secret) {
  const steps = Array.isArray(message.steps) ? message.steps : [];
  if (!steps.some((s) => s && (s.k === 'tool' || s.k === 'think'))) return null;
  const out = [];
  let total = 0;
  for (const s of steps) {
    if (!s) continue;
    if (s.k === 'text' && Number.isInteger(s.n) && s.n > 0) { out.push({ k: 'text', n: s.n }); total += s.n; }
    else if (s.k === 'tool' && m.tools && m.tools[s.i]) out.push({ k: 'tool', i: s.i });
    else if (s.k === 'think' && String(s.text || '').trim()) out.push({ k: 'think', text: clip(redact(String(s.text), secret), MAX_THINK_TEXT) });
  }
  // A redaction across two pieces or a clipped text changes the lengths: the page then shows text and tools the plain way.
  if (total !== m.text.length) return null;
  return out;
}

function setProviderSession(session, providerSessionId, model) {
  session.providerSessionId = providerSessionId || session.providerSessionId;
  if (model) session.model = model;
  saveSession(session);
}

function regenerateTranscript(rootDir, domain, slug) {
  const entry = readIndex(rootDir, domain).topics.find((t) => t.slug === slug);
  const sessions = listSessions(rootDir, domain, slug);
  const lines = [`# ${entry ? entry.title : slug}`, '', `Account: ${domain} · topic: ${slug} · status: ${entry ? entry.status : 'open'}`, ''];
  for (const s of sessions) {
    lines.push(`## Session ${String(s.startedAt).slice(0, 16).replace('T', ' ')} · ${s.who} · ${s.provider}${s.model ? ` (${s.model})` : ''}`, '');
    for (const m of s.messages || []) {
      const stamp = String(m.at).slice(11, 16);
      if (m.role === 'user') {
        lines.push(`**${m.who || s.who} ${stamp}:** ${m.text}`, '');
        for (const a of m.attachments || []) lines.push(`![image](attachments/${a.file})`, '');
      }
      else {
        lines.push(`**Assistant ${stamp}:** ${m.text}`, '');
        if (m.error) lines.push(`> ⚠ Error (${m.error.kind}): ${firstLine(m.error.message)}`, '');
        if (m.tools && m.tools.length) {
          for (const t of m.tools) lines.push(`> ${t.decision === 'deny' ? '✗' : '•'} ${t.name}: ${firstLine(t.input)}${t.isError ? ' (error)' : ''}`);
          lines.push('');
        }
      }
    }
  }
  fs.writeFileSync(path.join(topicDir(rootDir, domain, slug), 'transcript.md'), `${lines.join('\n').trimEnd()}\n`);
}

const firstLine = (s) => String(s || '').split('\n')[0].slice(0, 140);

function writeTopicFile(rootDir, domain, slug, name, text) {
  if (!['subject.md', 'summary.md'].includes(name)) throw new Error('Only subject.md and summary.md can be written here.');
  fs.writeFileSync(path.join(topicDir(rootDir, domain, slug), name), String(text || ''));
}

// Token totals per topic and for the whole account, from the stored turns.
function usage(rootDir, domain) {
  const zero = () => ({ turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
  const total = zero();
  const perTopic = [];
  for (const t of listTopics(rootDir, domain)) {
    const u = zero();
    for (const s of listSessions(rootDir, domain, t.slug)) {
      for (const m of s.messages || []) {
        if (!m.usage) continue;
        u.turns += 1; u.input += m.usage.input || 0; u.output += m.usage.output || 0; u.cacheRead += m.usage.cacheRead || 0; u.cacheWrite += m.usage.cacheWrite || 0; u.costUsd += m.usage.costUsd || 0;
      }
    }
    perTopic.push({ slug: t.slug, title: t.title, ...u });
    for (const k of Object.keys(total)) total[k] += u[k];
  }
  return { topics: perTopic, total };
}

module.exports = {
  PERMISSION_MODES, EFFORTS, MAX_IMAGE_BYTES, MAX_ATTACHMENTS, sniffImage, attachmentPath, saveAttachment, readAttachments, usage, aiDir, topicDir, slugify, currentUser, redact, listTopics, createTopic, updateTopic, deleteTopic, getTopic, startSession, appendMessage, setProviderSession, regenerateTranscript, writeTopicFile, listSessions,
};
