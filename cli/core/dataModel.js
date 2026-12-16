// The Data model of an account: one clean file per object that has custom fields or is a custom
// object, accounts/<domain>/objects/<Object>.json, compared with the platform and published
// through the prolibu-custom-fields engine (its checks, its preview and its write).
//
//   { "object": "Partner", "kind": "custom", "version": "<updatedAt it was pulled at>",
//     "fields": { "companyName": { "label": "Empresa", "type": "string", "required": true } } }
//
//   { "object": "Contact", "kind": "standard", "version": "…",
//     "fields":    { … }    → the Custom Field record's customFields (stored under customFields.<key>)
//     "overrides": { … } }  → its overrides (fields at the record's root, or rules of a built-in field)
//
// A custom object's fields are the record's overrides; the Cob record itself is only its name.
// Nested fields use dotted keys ("lost.reason"). Lists are written ["string"]. The server owns
// isCustomField and sparse: the file leaves them out and Publish adds them back.
//
// Nothing here writes to the account but publish(), which the page calls only after the person
// pressed Publish and saw the preview of exactly those objects. Every object is one write and one
// restart of the account (a new custom object, two).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const info = require('./accountInfo');
const engine = require('../../.claude/skills/prolibu-custom-fields/scripts/customfields');
const { createClient, isLikelyProduction, UsageError } = require('../../.claude/skills/_shared/prolibu-api');

const DIR = 'objects';
const OBJECT_RE = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const ROUTE_RE = /^[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z_$][A-Za-z0-9_$]*)*$/;
const MAX_FILE = 512 * 1024;
// Which block of the Custom Field record each key of the file stands for.
const DOC_SECTIONS = {
  custom: [['fields', 'overrides'], ['customFields', 'customFields']],
  standard: [['fields', 'customFields'], ['overrides', 'overrides']],
};
const DOC_KEYS = new Set(['object', 'kind', 'version', 'fields', 'overrides', 'customFields']);
// The server owns these; a file may carry them (copied from a raw record) and they are ignored.
const OWNED = new Set(['isCustomField', 'sparse']);
const FIRST_KEYS = ['label', 'description', 'type', 'ref', 'enum', 'required', 'unique', 'index', 'displayName', 'hidden', 'avoid', 'default', 'dependsOn'];
const SYSTEM_FIELDS = new Set(['_id', '__v']);

const fail = (message, status = 400) => Object.assign(new Error(message), { status, known: true });
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const sha = (text) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);
const statOrNull = (p) => { try { return fs.lstatSync(p); } catch { return null; } };

// ─── The clean form ─────────────────────────────────────────────────────────

// "[string]" → ["string"]: the two list forms the platform keeps become one.
function listForm(type) {
  const m = typeof type === 'string' ? /^\[(\w+)\]$/.exec(type) : null;
  return m ? [m[1]] : clone(type);
}

function typeKey(type) {
  return engine.typeName(type) || JSON.stringify(type);
}

function sameAttr(key, a, b) {
  return key === 'type' ? typeKey(a) === typeKey(b) : engine.sameJson(a, b);
}

function cleanAttrs(attrs) {
  const keys = Object.keys(attrs || {}).filter((k) => !OWNED.has(k));
  const ordered = [...FIRST_KEYS.filter((k) => keys.includes(k)), ...keys.filter((k) => !FIRST_KEYS.includes(k))];
  const out = {};
  for (const k of ordered) out[k] = k === 'type' ? listForm(attrs[k]) : clone(attrs[k]);
  return out;
}

// { route: attrs } from a block of the record (groups become dotted keys).
function flatten(block) {
  const out = {};
  for (const [route, attrs] of engine.listFields(block || {})) out[route] = attrs;
  return out;
}

function docFromRecord(objectName, kind, record) {
  const doc = { object: objectName, kind, version: (record && record.updatedAt) || null };
  for (const [docKey, section] of DOC_SECTIONS[kind]) {
    const flat = flatten(record && record[section]);
    const primary = docKey === 'fields';
    if (!primary && kind === 'custom' && !Object.keys(flat).length) continue;
    doc[docKey] = {};
    for (const [route, attrs] of Object.entries(flat)) doc[docKey][route] = cleanAttrs(attrs);
  }
  return doc;
}

function docText(doc) {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

// ─── Local files ────────────────────────────────────────────────────────────

function assertName(name) {
  if (!OBJECT_RE.test(String(name || '')) || /^profile/i.test(name)) throw fail('That is not an object name: letters and digits, starting with a letter.');
}

function objectsDir(rootDir, domain) {
  return path.join(info.accountDir(rootDir, domain), DIR);
}

// The folder, if it is a real folder inside the account (a symlink may not take it out).
function safeDir(rootDir, domain) {
  const dir = objectsDir(rootDir, domain);
  const st = statOrNull(dir);
  if (!st) return null;
  if (!st.isDirectory() || st.isSymbolicLink()) throw fail(`accounts/${domain}/${DIR} is not a folder.`);
  const account = fs.realpathSync(info.accountDir(rootDir, domain));
  if (fs.realpathSync(dir) !== path.join(account, DIR)) throw fail(`accounts/${domain}/${DIR} leaves the account.`);
  return dir;
}

function fileOf(rootDir, domain, name) {
  assertName(name);
  return path.join(objectsDir(rootDir, domain), `${name}.json`);
}

function apiKeyOf(rootDir, domain) {
  return info.isValidDomain(domain) ? info.readApiKey(rootDir, domain) : null;
}

// The object files of the folder (name, size, time), without reading them. Symlinks are skipped.
function statLocal(rootDir, domain) {
  const dir = safeDir(rootDir, domain);
  if (!dir) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const name = entry.name.slice(0, -5);
    if (!OBJECT_RE.test(name) || /^profile/i.test(name)) continue;
    const st = statOrNull(path.join(dir, entry.name));
    if (st && st.isFile()) out.push({ name, file: path.join(dir, entry.name), mtime: st.mtimeMs, size: st.size });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// Every object file: name, its text parsed, or why it could not be.
function readLocal(rootDir, domain, stats = null) {
  const key = apiKeyOf(rootDir, domain);
  return (stats || statLocal(rootDir, domain)).map(({ name, file, mtime, size }) => {
    const row = { name, mtime, size, doc: null, error: null };
    if (size > MAX_FILE) { row.error = 'The file is larger than 512 KB.'; return row; }
    const text = fs.readFileSync(file, 'utf8');
    if (key && text.includes(key)) { row.error = "The file holds the account's API key: take it out."; return row; }
    try {
      row.doc = JSON.parse(text);
    } catch (err) {
      row.error = `Not valid JSON: ${err.message}`;
    }
    return row;
  });
}

// The custom objects the files create: other files may point to them before they exist.
function draftModels(rows) {
  return rows.filter((r) => isObj(r.doc) && r.doc.kind === 'custom').map((r) => r.name);
}

function readFile(rootDir, domain, name) {
  const file = fileOf(rootDir, domain, name);
  safeDir(rootDir, domain);
  const st = statOrNull(file);
  if (!st || !st.isFile()) throw fail('No such file.', 404);
  if (st.size > MAX_FILE) throw fail('The file is larger than 512 KB.', 413);
  const text = fs.readFileSync(file, 'utf8');
  const key = apiKeyOf(rootDir, domain);
  if (key && text.includes(key)) throw fail("This file holds the account's API key, so it is not shown here.", 422);
  return { object: name, path: `accounts/${domain}/${DIR}/${name}.json`, text, mtime: st.mtimeMs };
}

// Saves a file. `baseMtime` is when the page read it: a file changed since then is not
// overwritten (409), so an edit by the agent is never lost under a stale one.
function writeFile(rootDir, domain, name, { text, baseMtime, create } = {}) {
  if (typeof text !== 'string') throw fail('text is needed.');
  if (Buffer.byteLength(text) > MAX_FILE) throw fail('The file is larger than 512 KB.', 413);
  const file = fileOf(rootDir, domain, name);
  const key = apiKeyOf(rootDir, domain);
  if (key && text.includes(key)) throw fail("The text holds the account's API key: it is not saved.", 422);
  if (!safeDir(rootDir, domain)) fs.mkdirSync(objectsDir(rootDir, domain), { recursive: true });
  const st = statOrNull(file);
  if (st && !st.isFile()) throw fail('That is not a file.');
  if (st && create) throw fail(`objects/${name}.json already exists.`, 409);
  if (!st && !create && baseMtime !== undefined && baseMtime !== null) throw fail('The file was deleted since it was opened.', 409);
  if (st && baseMtime !== undefined && baseMtime !== null && Math.abs(Number(baseMtime) - st.mtimeMs) > 1) throw fail('The file changed on disk since it was opened.', 409);
  fs.writeFileSync(file, text);
  return { object: name, mtime: fs.statSync(file).mtimeMs };
}

function deleteFile(rootDir, domain, name) {
  const file = fileOf(rootDir, domain, name);
  safeDir(rootDir, domain);
  const st = statOrNull(file);
  if (!st || !st.isFile()) throw fail('No such file.', 404);
  fs.rmSync(file);
  return { ok: true };
}

// ─── The platform ───────────────────────────────────────────────────────────

const snapshots = new Map(); // domain → { readAt, records, cobs, models, builtIns, info } | { error }
const reading = new Map(); // domain → promise

function clientFor(rootDir, domain, opts = {}) {
  return createClient({ domain, rootDir, fetchImpl: opts.fetchImpl || globalThis.fetch, stderr: { write() {} } });
}

function engineCtx(rootDir, domain, opts = {}) {
  return {
    rootDir,
    domain,
    fetchImpl: opts.fetchImpl || globalThis.fetch,
    now: opts.now || Date.now,
    sleep: opts.sleep || ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); })),
    pollMs: opts.pollMs || 3000,
    settleMs: opts.settleMs === undefined ? 20000 : opts.settleMs,
    timeoutMs: opts.timeoutMs || 240000,
    onStep: opts.onStep,
  };
}

// The built-in fields of one live schema: what the object has before any customization.
function builtInsOf(schema) {
  if (!isObj(schema)) return [];
  const out = [];
  const walk = (node, prefix) => {
    for (const [k, v] of Object.entries(node)) {
      if (!prefix && (k === 'customFields' || SYSTEM_FIELDS.has(k))) continue;
      const route = prefix ? `${prefix}.${k}` : k;
      if (engine.isFieldNode(v)) {
        if (v.isCustomField) continue;
        const row = { route, type: listForm(v.type) };
        for (const a of ['ref', 'label', 'required', 'unique', 'displayName', 'hidden', 'primaryKey']) if (v[a] !== undefined) row[a] = v[a];
        if (Array.isArray(v.enum)) row.options = v.enum.length;
        out.push(row);
      } else if (isObj(v)) walk(v, route);
    }
  };
  walk(schema, '');
  return out;
}

function snapshotFrom(acc) {
  const records = acc.records || [];
  const cobs = acc.cobs || [];
  const schemas = acc.liveSchemas || null;
  const models = new Set([...Object.keys(schemas || {}), ...cobs.map((c) => c.modelName)]);
  for (const r of records) models.add(r.objectAssigned);
  const builtIns = {};
  if (schemas) for (const name of Object.keys(schemas)) builtIns[name] = builtInsOf(schemas[name]);
  return { readAt: Date.now(), records, cobs, schemasRead: Boolean(schemas), models: [...models].sort(), builtIns, info: acc.info || null };
}

async function readRemote(rootDir, domain, opts = {}) {
  if (!info.isValidDomain(domain)) throw fail('The folder name is not a domain: the CLI cannot call it.');
  if (!info.readApiKey(rootDir, domain)) throw fail('No API key in profile.json. Set one first.');
  const client = clientFor(rootDir, domain, opts);
  const acc = await engine.readAccount(client, engineCtx(rootDir, domain, opts));
  const snap = snapshotFrom(acc);
  snapshots.set(domain, snap);
  return { snap, acc, client };
}

// Starts a read in the background (once at a time); the page polls until it lands.
function refreshRemote(rootDir, domain, opts = {}) {
  if (reading.has(domain)) return reading.get(domain);
  const p = readRemote(rootDir, domain, opts)
    .catch((err) => { snapshots.set(domain, { error: err.message, readAt: Date.now() }); })
    .finally(() => { reading.delete(domain); });
  reading.set(domain, p);
  return p;
}

// Drops what was read for an account (another key may see other objects) and its previews.
function forget(domain) {
  snapshots.delete(domain);
  for (const k of [...previews.keys()]) if (k.startsWith(`${domain}/`)) previews.delete(k);
}

// ─── Comparing a file with the platform ─────────────────────────────────────

function kindFromRemote(name, snap) {
  if (!snap || snap.error) return null;
  if (snap.cobs.some((c) => c.modelName === name)) return 'custom';
  if (snap.models.includes(name) || snap.records.some((r) => r.objectAssigned === name)) return 'standard';
  return null;
}

// What the file asks for, block by block, after checking its shape. Problems carry the route
// they are about (or none, for the file).
function readDoc(row, { remoteKind, builtIns, knownModels, remoteFlat }) {
  const problems = [];
  const err = (text, route = null) => problems.push({ level: 'error', route, text });
  const warn = (text, route = null) => problems.push({ level: 'warning', route, text });
  const doc = row.doc;
  if (!isObj(doc)) { err('The file must hold one JSON object.'); return { problems, kind: remoteKind }; }
  if (doc.object !== undefined && doc.object !== row.name) err(`"object" is "${doc.object}" but the file is ${row.name}.json: they must match.`);
  let kind = doc.kind;
  if (kind === undefined) kind = remoteKind || 'standard';
  else if (kind !== 'custom' && kind !== 'standard') { err('"kind" is "custom" (a custom object) or "standard" (an object of the platform).'); kind = remoteKind || 'standard'; }
  if (remoteKind && doc.kind && remoteKind !== doc.kind) {
    err(remoteKind === 'custom' ? `${row.name} is a custom object on this account: "kind" must be "custom".` : `${row.name} is an object of the platform, not a custom object: "kind" must be "standard".`);
  }
  for (const k of Object.keys(doc)) if (!DOC_KEYS.has(k)) warn(`"${k}" is not part of the format and is ignored.`);
  if (doc.version !== undefined && doc.version !== null && typeof doc.version !== 'string') err('"version" is written by Pull and Publish; leave it as it was.');
  if (kind === 'custom' && doc.overrides !== undefined) err('A custom object keeps all its fields in "fields": move what is in "overrides" there.');
  if (kind === 'custom' && remoteKind !== 'custom' && doc.customFields !== undefined) err('A new custom object keeps all its fields in "fields": move what is in "customFields" there.');
  if (kind === 'standard' && doc.customFields !== undefined) err('Use "fields" for the fields under customFields, and "overrides" for fields at the record\'s root.');
  const sections = {};
  const seen = new Map();
  for (const [docKey, section] of DOC_SECTIONS[kind]) {
    const block = doc[docKey];
    sections[section] = {};
    if (block === undefined) continue;
    if (!isObj(block)) { err(`"${docKey}" must be an object of fields.`); continue; }
    for (const [route, attrs] of Object.entries(block)) {
      const where = route;
      if (!ROUTE_RE.test(route)) { err(`"${route}" is not a field key: letters, digits, _ or $, groups joined with a dot.`, route); continue; }
      const existing = Boolean(remoteFlat[section] && remoteFlat[section][route]);
      if (seen.has(route) && seen.get(route) !== section) err(`"${route}" is defined twice, in fields and in overrides.`, route);
      seen.set(route, section);
      if (!isObj(attrs)) { err('The field must be an object such as { "label": "…", "type": "string" }.', route); continue; }
      const builtIn = section === 'overrides' && builtIns.some((b) => b.route === route);
      try {
        // A field the platform already has keeps the name it has; only new names follow the rules.
        engine.validateRoute(route, where, { existing: existing || builtIn });
      } catch (e) {
        if (e instanceof UsageError) err(e.message.replace(`${where}: `, ''), route);
        else throw e;
      }
      const full = { ...clean(attrs), isCustomField: true };
      try {
        const warnings = engine.validateField(full, { where, needsType: !builtIn, knownModels: null, isNew: !existing && !builtIn });
        for (const w of warnings) warn(w.replace(`${where}: `, ''), route);
      } catch (e) {
        // A field with an error stays in the plan (it reads as changed, not removed); its error
        // keeps the object from being published.
        if (e instanceof UsageError) err(e.message.replace(`${where}: `, ''), route);
        else throw e;
      }
      if (typeof attrs.ref === 'string' && knownModels && knownModels.size && !knownModels.has(attrs.ref)) {
        err(`No object named "${attrs.ref}" on this account. Check the spelling (it is case-sensitive).`, route);
      }
      sections[section][route] = clean(attrs);
    }
  }
  return { problems, kind, sections };
}

function clean(attrs) {
  const out = {};
  for (const [k, v] of Object.entries(attrs)) if (!OWNED.has(k)) out[k] = v;
  return out;
}

// add / update / remove that turn the record into what the file asks for.
function planOf({ name, kind, sections, record, cobExists }) {
  const plan = { add: [], update: [], remove: [] };
  for (const [, section] of DOC_SECTIONS[kind]) {
    const want = sections[section] || {};
    const have = flatten(record && record[section]);
    for (const [route, attrs] of Object.entries(want)) {
      const before = have[route];
      if (!before) {
        plan.add.push({ name: route, in: section, ...(section === 'overrides' ? { overrideBuiltIn: true } : {}), ...clone(attrs) });
        continue;
      }
      const set = {};
      const unset = [];
      for (const [k, v] of Object.entries(attrs)) if (!sameAttr(k, v, before[k])) set[k] = clone(v);
      for (const k of Object.keys(before)) if (!OWNED.has(k) && k !== 'type' && !(k in attrs)) unset.push(k);
      if (Object.keys(set).length || unset.length) {
        plan.update.push({ name: route, in: section, ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}) });
      }
    }
    for (const route of Object.keys(have)) if (!(route in want)) plan.remove.push({ name: route, in: section });
  }
  const changes = plan.add.length + plan.update.length + plan.remove.length;
  if (kind === 'custom' && !cobExists) {
    return { createObject: name, add: plan.add.map(({ in: _in, overrideBuiltIn: _o, ...rest }) => rest), changes: changes + 1 };
  }
  return { object: name, ...plan, changes };
}

// Which fields are new, changed or gone, for the page's colors.
function fieldDiff(plan) {
  const out = {};
  for (const a of plan.add || []) out[a.name] = { state: 'added' };
  for (const u of plan.update || []) out[u.name] = { state: 'changed', keys: [...Object.keys(u.set || {}), ...(u.unset || [])] };
  for (const r of plan.remove || []) out[r.name] = { state: 'removed' };
  return out;
}

function conflictOf(doc, record) {
  const local = (isObj(doc) && doc.version) || null;
  const remote = (record && record.updatedAt) || null;
  if (local === remote) return null;
  if (!local) return 'This object already has fields on the platform that this file was not pulled from. Pull it to start from them (your edits to this file are replaced), or ask the agent to merge them.';
  if (!remote) return 'The fields of this object were removed on the platform after this file was pulled.';
  return 'Someone changed this object on the platform after this file was pulled. Pull it again before publishing (your edits to this file are replaced), or ask the agent to merge them.';
}

function recordState(record) {
  if (!record) return null;
  const kind = engine.statusKind(record);
  return { id: record._id, version: record.updatedAt || null, active: record.active !== false, state: kind, status: record.status || null, meaning: engine.STATUS_TEXT[kind] };
}

// Everything the page shows for one object. `drafts` are the custom objects the files create.
function describe(name, row, snap, drafts = []) {
  const remoteKind = kindFromRemote(name, snap);
  const ok = snap && !snap.error;
  const record = ok ? snap.records.find((r) => r.objectAssigned === name) || null : null;
  const cob = ok ? snap.cobs.find((c) => c.modelName === name) || null : null;
  const builtIns = ok ? snap.builtIns[name] || [] : [];
  const out = { name, kind: remoteKind || 'standard', local: null, remote: null, builtIns: ok && snap.schemasRead ? builtIns : null, problems: [], diff: {}, changes: 0, conflict: null };
  if (ok && (record || cob)) {
    const kind = remoteKind || 'standard';
    out.remote = { record: recordState(record), cob: cob ? { id: cob._id, active: cob.active !== false } : null, doc: docFromRecord(name, kind, record) };
  }
  if (!row) return out;
  out.local = { mtime: row.mtime, error: row.error, doc: row.doc };
  if (row.error) { out.problems.push({ level: 'error', route: null, text: row.error }); return out; }
  const remoteFlat = { customFields: flatten(record && record.customFields), overrides: flatten(record && record.overrides) };
  const known = ok && snap.schemasRead ? new Set([...snap.models, ...drafts]) : null;
  const parsed = readDoc(row, { remoteKind, builtIns, knownModels: known, remoteFlat });
  out.kind = parsed.kind;
  out.problems = parsed.problems;
  if (!parsed.sections || !ok) return out;
  const plan = planOf({ name, kind: parsed.kind, sections: parsed.sections, record, cobExists: Boolean(cob) });
  out.diff = fieldDiff(plan);
  out.changes = plan.changes;
  out.conflict = (record || (isObj(row.doc) && row.doc.version)) ? conflictOf(row.doc, record) : null;
  return out;
}

// The page's view of the account's data model. `sig` changes when a file or the platform's
// state changes, so a poll that carries the last sig gets { same: true } back.
function state(rootDir, domain, { since, opts } = {}) {
  const stats = statLocal(rootDir, domain);
  const snap = snapshots.get(domain) || null;
  if (!snap && !reading.has(domain) && info.isValidDomain(domain) && info.readApiKey(rootDir, domain)) refreshRemote(rootDir, domain, opts);
  const loading = reading.has(domain);
  const sig = sha(`${stats.map((r) => `${r.name}:${r.mtime}:${r.size}`).join('\n')}|${snap ? `${snap.readAt}:${snap.error || ''}` : 'none'}|${loading}`);
  if (since && since === sig) return { sig, same: true };
  const rows = readLocal(rootDir, domain, stats);
  const drafts = draftModels(rows);
  const byName = new Map(rows.map((r) => [r.name, r]));
  const names = new Set(rows.map((r) => r.name));
  if (snap && !snap.error) {
    for (const r of snap.records) names.add(r.objectAssigned);
    for (const c of snap.cobs) names.add(c.modelName);
  }
  const objects = [...names].sort((a, b) => a.localeCompare(b)).map((name) => describe(name, byName.get(name) || null, snap, drafts));
  return {
    sig,
    domain,
    folder: `accounts/${domain}/${DIR}`,
    production: isLikelyProduction(domain),
    remote: snap ? (snap.error ? { error: snap.error, readAt: snap.readAt, loading } : { readAt: snap.readAt, loading, models: snap.models, schemasRead: snap.schemasRead, custom: snap.cobs.map((c) => c.modelName) }) : { loading, readAt: null },
    objects,
  };
}

// ─── Pull ───────────────────────────────────────────────────────────────────

// Writes the platform's definition of the objects named (all of them when none is named).
async function pull(rootDir, domain, names, opts = {}) {
  const { snap } = await readRemote(rootDir, domain, opts);
  const all = new Set([...snap.records.map((r) => r.objectAssigned), ...snap.cobs.map((c) => c.modelName)]);
  const wanted = names && names.length ? names : [...all].sort();
  const written = [];
  const skipped = [];
  for (const name of wanted) {
    if (!OBJECT_RE.test(String(name)) || /^profile/i.test(name)) { skipped.push({ name: String(name), why: 'not a name a file of this folder can have' }); continue; }
    if (!all.has(name)) { skipped.push({ name, why: 'not on the platform: nothing to pull' }); continue; }
    const kind = kindFromRemote(name, snap) || 'standard';
    const record = snap.records.find((r) => r.objectAssigned === name) || null;
    const file = fileOf(rootDir, domain, name);
    if (!safeDir(rootDir, domain)) fs.mkdirSync(objectsDir(rootDir, domain), { recursive: true });
    fs.writeFileSync(file, docText(docFromRecord(name, kind, record)));
    written.push(name);
  }
  return { written, skipped };
}

// A new local file: a custom object to create, or the start of fields on an object of the
// platform that has none yet. Nothing reaches the account until Publish.
function createDraft(rootDir, domain, { object, kind } = {}) {
  assertName(object);
  if (kind !== 'custom' && kind !== 'standard') throw fail('kind is "custom" or "standard".');
  if (kind === 'custom' && !/^[A-Z][A-Za-z0-9]*$/.test(object)) throw fail('A custom object is named in PascalCase, singular: Vehicle, Partner, SurveyAnswer.');
  if (kind === 'custom' && engine.COB_RESERVED.has(object)) throw fail(`"${object}" is reserved by the platform. Pick another name.`);
  const snap = snapshots.get(domain);
  if (snap && !snap.error) {
    const taken = snap.models.find((m) => m.toLowerCase() === object.toLowerCase());
    if (kind === 'custom' && taken) throw fail(`An object named "${taken}" already exists on this account.`, 409);
    if (kind === 'standard' && snap.schemasRead && !snap.models.includes(object)) throw fail(`No object named "${object}" on this account.`, 404);
    if (snap.records.some((r) => r.objectAssigned === object)) throw fail(`${object} already has fields on the platform: pull it instead.`, 409);
  }
  const doc = kind === 'custom' ? { object, kind, version: null, fields: {} } : { object, kind, version: null, fields: {}, overrides: {} };
  return writeFile(rootDir, domain, object, { text: docText(doc), create: true });
}

// ─── Preview and publish ────────────────────────────────────────────────────

const previews = new Map(); // `${domain}/${object}` → what the person saw

function sortDeep(v) {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (isObj(v)) return Object.keys(v).sort().reduce((acc, k) => { acc[k] = sortDeep(v[k]); return acc; }, {});
  return v;
}

function planHash(plan) {
  return sha(JSON.stringify(sortDeep(plan)));
}

// The plan for one object as its file stands now, or why there is none.
function currentPlan(rootDir, domain, name, snap, reactivate) {
  const rows = readLocal(rootDir, domain);
  const row = rows.find((r) => r.name === name) || null;
  const drafts = draftModels(rows);
  const d = describe(name, row, snap, drafts);
  const blockers = [];
  if (!row) blockers.push('There is no local file for this object.');
  for (const p of d.problems) if (p.level === 'error') blockers.push(p.route ? `${p.route}: ${p.text}` : p.text);
  if (d.conflict) blockers.push(d.conflict);
  const record = snap.records.find((r) => r.objectAssigned === name) || null;
  const cob = snap.cobs.find((c) => c.modelName === name) || null;
  if (blockers.length || !row) return { d, blockers, plan: null, record };
  const known = snap.schemasRead ? new Set([...snap.models, ...drafts]) : null;
  const parsed = readDoc(row, { remoteKind: kindFromRemote(name, snap), builtIns: snap.builtIns[name] || [], knownModels: known, remoteFlat: { customFields: flatten(record && record.customFields), overrides: flatten(record && record.overrides) } });
  const plan = planOf({ name, kind: parsed.kind, sections: parsed.sections, record, cobExists: Boolean(cob) });
  if (record && record.active === false) plan.reactivate = reactivate === true;
  return { d, blockers, plan, record };
}

function levelOf(entry) {
  if (entry.blockers.length) return 'blocked';
  if (entry.needsYes.length) return 'yes';
  if (entry.notes.length) return 'warn';
  return 'safe';
}

// What Publish would do with each object, after the engine's own checks (records left without
// a value by a new "required", repeated values under a new "unique"). Writes nothing.
async function preview(rootDir, domain, items, opts = {}) {
  const { snap, acc, client } = await readRemote(rootDir, domain, opts);
  const ctx = engineCtx(rootDir, domain, opts);
  const out = [];
  for (const item of items) {
    const name = String(item && item.name);
    assertName(name);
    const { d, blockers, plan, record } = currentPlan(rootDir, domain, name, snap, item.reactivate);
    const entry = { object: name, kind: d.kind, action: null, version: null, changes: [], notes: [], needsYes: [], blockers: [...blockers], restarts: 1, hash: null, reactivate: null };
    if (record && record.active === false) entry.reactivate = { status: record.status || 'switched off', on: item.reactivate === true };
    if (plan && !plan.changes && !(record && record.active === false && item.reactivate === true)) entry.blockers.push('Nothing to publish: the file matches the platform.');
    if (!entry.blockers.length && plan) {
      try {
        const p = await engine.prepare(client, ctx, plan, acc);
        entry.action = p.kind;
        entry.version = p.version;
        entry.changes = p.built.changes.map((ch) => ({ change: ch.change, section: ch.in, route: ch.name, before: ch.before ? cleanAttrs(ch.before) : null, after: ch.after ? cleanAttrs(ch.after) : null }));
        if (p.kind === 'createObject') entry.restarts = p.requests.length > 1 ? 2 : 1;
        entry.blockers.push(...p.blockers);
        for (const c of p.checks || []) {
          if (c.rule === 'required' && c.recordsWithoutValue) entry.needsYes.push(`${c.recordsWithoutValue} saved ${name} record(s) have no value in ${c.field}: each one fails its next save until someone fills it.`);
        }
        // The engine names plan entries (remove[0]: …); the person sees the field instead. Its note
        // about built-in fields only matters for a field the object really has built in.
        const builtIn = new Set((snap.builtIns[name] || []).map((b) => b.route));
        for (const w of p.warnings) {
          if (/have no value in/.test(w)) continue;
          if (/overrides a built-in field/.test(w) && !(/"([^"]+)"/.exec(w) && builtIn.has(/"([^"]+)"/.exec(w)[1]))) continue;
          entry.notes.push(w.replace(/^(add|update|remove)\[\d+\]: /, ''));
        }
        // A removed field and an added one of the same type may be a rename, which moves no values:
        // same label on both, or the only removal and the only addition of that type.
        const removed = entry.changes.filter((c) => c.change === 'remove' && c.before);
        const added = entry.changes.filter((c) => c.change === 'add' && c.after);
        for (const r of removed) {
          const same = added.filter((a) => a.section === r.section && typeKey(a.after.type) === typeKey(r.before.type));
          const sameType = (list) => list.filter((x) => typeKey((x.before || x.after).type) === typeKey(r.before.type)).length;
          const twin = same.find((a) => a.after.label && a.after.label === r.before.label)
            || (same.length === 1 && sameType(removed) === 1 ? same[0] : null);
          if (twin) entry.notes.push(`If ${r.route} → ${twin.route} is a rename: values saved in ${r.route} do not move to ${twin.route}. To change only the name people see, keep the key and change the label.`);
        }
        entry.hash = planHash(plan);
      } catch (err) {
        if (err instanceof UsageError) entry.blockers.push(err.message);
        else throw err;
      }
    }
    entry.level = levelOf(entry);
    previews.set(`${domain}/${name}`, {
      hash: entry.hash, version: entry.version, needsYes: entry.needsYes.length > 0, blocked: entry.blockers.length > 0, at: Date.now(),
      action: entry.action, changes: entry.changes.map((c) => ({ change: c.change, route: c.route })),
    });
    out.push(entry);
  }
  // New custom objects first: the others may point to them.
  out.sort((a, b) => (a.action === 'createObject' ? 0 : 1) - (b.action === 'createObject' ? 0 : 1) || a.object.localeCompare(b.object));
  return { domain, production: isLikelyProduction(domain), restartNote: engine.RESTART_NOTE, objects: out };
}

// ─── The steps Publish narrates ───

// What one object goes through, in the words the dialog shows while it happens. A new custom
// object is written twice, each write followed by its own restart: the object first (the
// account must load it before it accepts fields), then its fields.
function publishSteps(name, seen) {
  const changes = seen.changes || [];
  const words = (list) => (list.length > 4 ? `${list.slice(0, 3).join(', ')} and ${list.length - 3} more` : list.join(', '));
  const added = changes.filter((c) => c.change === 'add').map((c) => c.route);
  const all = changes.map((c) => `${{ add: 'add', remove: 'remove' }[c.change] || 'change'} ${c.route}`);
  const step = (id, text) => ({ id, text, state: 'todo', note: '' });
  const steps = [step('check', 'Check against the account')];
  if (seen.action === 'createObject') {
    const two = added.length > 0;
    steps.push(step('write', `Create the object ${name}`), step('restart', `Restart${two ? ' 1 of 2' : ''}: the account loads ${name}`));
    if (two) steps.push(step('write', `Send its fields: ${words(added)}`), step('restart', 'Restart 2 of 2: the account loads the fields'), step('verify', 'Check that the fields are live'));
    else steps.push(step('verify', `Check that /v2/${name.toLowerCase()} answers`));
  } else if (seen.action === 'delete') {
    steps.push(step('write', 'Remove all its custom fields'), step('restart', 'Restart: the account unloads them'), step('verify', 'Check that they are gone'));
  } else {
    const text = !changes.length ? 'Turn its fields back on' : (seen.action === 'create' ? `Send its fields: ${words(added)}` : `Send the changes: ${words(all)}`);
    steps.push(step('write', text), step('restart', 'Restart: the account loads them'), step('verify', 'Check that the fields are live'));
  }
  return steps;
}

// Moves the steps along with the engine's events: the step under way is "now", the ones before
// it "done". Waiting for the account outside a restart step (before the first write, or a read
// that meets the restart) is a note on the step under way.
function followSteps(steps) {
  let cur = 0;
  const waiting = (seconds) => `the account is still restarting · ${seconds} s`;
  const go = (i) => {
    if (i < 0 || i >= steps.length) return;
    for (let k = 0; k < i; k += 1) {
      if (steps[k].state !== 'failed') steps[k].state = 'done';
      if (steps[k].wait) { steps[k].note = ''; delete steps[k].wait; }
    }
    steps[i].state = 'now';
    cur = i;
  };
  const find = (id) => steps.findIndex((s, k) => k >= cur && s.id === id);
  const wait = (seconds) => { steps[cur].note = waiting(seconds); steps[cur].wait = true; };
  go(0);
  return {
    on(name, detail = {}) {
      const here = steps[cur];
      if (name === 'unavailable') wait(detail.seconds);
      else if (name === 'sending') go(find('write'));
      else if (name === 'written') { const i = find('write'); if (i >= 0) go(i + 1); }
      else if (name === 'restarting') {
        if (here.id === 'restart') here.note = `${detail.seconds} s`;
        else wait(detail.seconds);
      } else if (name === 'restarted') {
        if (here.id === 'restart') { here.note = `back after ${detail.seconds} s`; go(cur + 1); }
        else if (here.wait) { here.note = ''; delete here.wait; }
      } else if (name === 'verifying') go(find('verify'));
      else if (name === 'verified' && !detail.problems) {
        const v = steps.find((s) => s.id === 'verify');
        if (v) v.note = `${detail.fields} field${detail.fields === 1 ? '' : 's'} live`;
      }
    },
    done() { for (const s of steps) { s.state = 'done'; if (s.wait) { s.note = ''; delete s.wait; } } },
    failed() { steps[cur].state = 'failed'; },
  };
}

// Sends each object the person agreed to, one at a time, in the order of the preview. Stops at
// the first one that fails: the account may be in the middle of a restart. `job.progress` is
// what the page draws: each object's state, and its steps (publishSteps) as they happen.
async function publish(rootDir, domain, items, opts = {}, job = {}) {
  const log = opts.log || (() => {});
  const order = items.map((i) => String(i.name));
  const planned = (n) => { const seen = previews.get(`${domain}/${n}`); return seen && seen.hash && !seen.blocked ? publishSteps(n, seen) : null; };
  const progress = { order, items: Object.fromEntries(order.map((n) => [n, { state: 'waiting', steps: planned(n) }])) };
  job.progress = progress;
  const set = (name, patch) => { progress.items[name] = { ...progress.items[name], ...patch }; };
  let failed = false;
  for (const item of items) {
    const name = String(item.name);
    if (failed) { set(name, { state: 'skipped' }); continue; }
    const steps = progress.items[name].steps;
    const flow = steps ? followSteps(steps) : null;
    try {
      assertName(name);
      const seen = previews.get(`${domain}/${name}`);
      if (!seen || seen.blocked || !seen.hash) throw fail('Open Publish again: this object was not previewed, or its preview was blocked.');
      if (seen.needsYes && item.accept !== true) throw fail('This change needs its own yes in the Publish dialog.');
      set(name, { state: 'checking' });
      log(`${name}: checking`);
      // The plan is rebuilt from the file and the state the preview read; the engine reads the
      // account again before it writes and refuses a record changed since that preview.
      const snap = snapshots.get(domain) && !snapshots.get(domain).error ? snapshots.get(domain) : (await readRemote(rootDir, domain, opts)).snap;
      const { blockers, plan } = currentPlan(rootDir, domain, name, snap, item.reactivate);
      if (blockers.length) throw fail(blockers.join(' '));
      if (planHash(plan) !== seen.hash) throw fail('The file changed after the preview. Open Publish again to see what would be sent.');
      const client = clientFor(rootDir, domain, opts);
      const ctx = engineCtx(rootDir, domain, {
        ...opts,
        onStep: (stepName, detail) => {
          if (flow) flow.on(stepName, detail);
          // Before anything is written: the account is still restarting (from the object before).
          if (stepName === 'unavailable') set(name, { state: 'checking', waiting: detail.seconds });
          if (stepName === 'sending') log(`${name}: sending ${detail.what === 'object' ? 'the new object' : 'its fields'}`);
          if (stepName === 'written') {
            set(name, { state: 'written', written: (progress.items[name].written || 0) + 1 });
            log(`${name}: written (${detail.what || 'fields'})${detail.outcome === 'unknown' ? '; the account restarted before answering, so it is read back once it is up' : ''}`);
          }
          if (stepName === 'restarting') set(name, { state: 'restarting', seconds: detail.seconds });
          if (stepName === 'restarted') { set(name, { state: 'restarted', seconds: detail.seconds }); log(`${name}: the account is back after ${detail.seconds} s`); }
          if (stepName === 'verifying') set(name, { state: 'verifying' });
        },
      });
      const result = await engine.applyPlan(client, ctx, plan, seen.version);
      previews.delete(`${domain}/${name}`);
      const stored = result.object || name;
      if (result.savedRecord || result.deleted) {
        const kind = plan.createObject ? 'custom' : (kindFromRemote(name, snap) || 'standard');
        const doc = docFromRecord(stored, kind, result.deleted ? null : result.savedRecord);
        fs.writeFileSync(fileOf(rootDir, domain, stored), docText(doc));
        if (stored !== name) fs.rmSync(fileOf(rootDir, domain, name), { force: true });
      }
      const problems = result.problems || [];
      if (flow) { if (problems.length) flow.failed(); else flow.done(); }
      set(name, { state: problems.length ? 'failed' : 'done', fields: Array.isArray(result.fields) ? result.fields.length : null, problems, stored: stored !== name ? stored : undefined, status: result.record ? result.record.status : null });
      log(`${name}: ${problems.length ? `published with problems: ${problems.join(' ')}` : 'published and verified'}`);
      if (problems.length) failed = true;
    } catch (err) {
      failed = true;
      if (flow) flow.failed();
      set(name, { state: 'failed', error: err.message });
      log(`${name}: ${err.message}`);
    }
  }
  await refreshRemote(rootDir, domain, opts);
  const states = Object.values(progress.items).map((i) => i.state);
  return { ok: states.filter((s) => s === 'done').length, failed: states.filter((s) => s === 'failed').length, skipped: states.filter((s) => s === 'skipped').length };
}

module.exports = {
  DIR, OBJECT_RE,
  docFromRecord, docText, cleanAttrs, flatten, listForm, planOf, readDoc, conflictOf, builtInsOf,
  statLocal, readLocal, readFile, writeFile, deleteFile, createDraft, describe,
  readRemote, refreshRemote, forget, state, pull, preview, publish, publishSteps, followSteps,
};
