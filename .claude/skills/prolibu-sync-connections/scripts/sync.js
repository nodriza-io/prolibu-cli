#!/usr/bin/env node
'use strict';

// Read-only view of the built-in sync connections (HubSpot, Shopify, WooCommerce, VTEX…).
// Changes are made with _shared/prolibu-api.js and _shared/secret-body.js (SKILL.md, set-up steps).
//
//   sync.js connectors <domain>                                   what this account can connect
//   sync.js list       <domain>                                   the connections
//   sync.js show       <domain> <id>                              one connection's setup
//   sync.js review     <domain> <id> [--live]                     problems in the setup
//   sync.js fields     <domain> <id> <Object> [--search t] [--custom]   LIVE field names
//   sync.js stages     <domain> <id> [Deal|Contact]               LIVE pipelines and stages
//   sync.js activity   <domain> [--connection <id>] [--limit n]   recent jobs and imports
//
// LIVE commands make the account read the customer's external system. Nothing here writes: the
// only requests are the GET routes below, and every answer is rebuilt from a fixed field list
// (no credentials, no mapping constants, no record values).
// Exit codes: 0 ok, 1 API error, 2 usage error (nothing sent).

const { createClient, UsageError, DEFAULT_ROOT } = require('../../_shared/prolibu-api');

const ID_RE = /^[a-f0-9]{24}$/i;
const OBJECTS = ['Contact', 'Company', 'Deal', 'Product', 'User'];
const MAX_FIELDS = 60;
const MAX_ERRORS = 10;
const LIST_LIMIT = 100;
const LIST_FIELDS = 'connectionName connector scope active autoReconcile instanceId objects';
const SHOW_FIELDS = `${LIST_FIELDS} credential permissions fieldMappings stageMappings`;

const arr = (v) => (Array.isArray(v) ? v : []);
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const idOf = (v) => (isObj(v) ? v._id : v) || null;
const iso = (ms) => (Number.isFinite(Number(ms)) && Number(ms) > 0 ? new Date(Number(ms)).toISOString() : null);

async function call(client, path, { optional = [] } = {}) {
  const res = await client.request('GET', path);
  if (res.ok) return res.body;
  if (optional.includes(res.status)) return null;
  const b = isObj(res.body) ? res.body : {};
  const err = new Error(`GET ${path.split('?')[0]} answered ${res.status}: ${clean(b.error || b.message || 'no message')}`);
  err.status = res.status;
  if (res.status === 403) err.message += ' — sync connections need an administrator key. Ask an admin; do not retry another way.';
  if (res.status === 404) err.message += ' — the connection does not exist, or this account\'s version does not have this feature.';
  throw err;
}

// Error texts come from outside systems and may quote personal data, links or keys.
function clean(text) {
  return String(text === undefined || text === null ? '' : (typeof text === 'string' ? text : JSON.stringify(text)))
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[link]')
    .replace(/[^\s@"'<>]+@[^\s@"'<>]+\.[a-z]{2,}/gi, '[e-mail]')
    .replace(/\b(bearer|basic)\s+[^\s"']+/gi, '$1 ***')
    .replace(/\b((?:api|app|access|refresh|consumer|client)?[_-]?(?:key|token|secret|password))(["']?\s*[:=]\s*["']?)[^\s"',}&]+/gi, '$1$2***')
    .replace(/\b(?:shp[a-z]{2}|c[ks])_[a-z0-9]+/gi, '***')
    .replace(/[A-Za-z0-9+/_-]{32,}={0,2}/g, '***')
    .slice(0, 300);
}

// ── what the account offers ─────────────────────────────────────────────
function connectorView(c) {
  const caps = isObj(c.capabilities) ? c.capabilities : {};
  const credential = isObj(caps.credential) ? caps.credential : null;
  return {
    key: c.key,
    label: c.label || c.key,
    objects: isObj(caps.objects) ? caps.objects : {},
    units: isObj(caps.externalObjectTypes) ? caps.externalObjectTypes : {},
    authType: caps.authType || null,
    needsCredential: Boolean(credential && credential.required),
    hasWebhooks: caps.hasWebhooks === true,
    hasStages: caps.hasStages === true,
    objectFeatures: isObj(c.objectFeatures) ? c.objectFeatures : {},
  };
}

async function loadConnectors(client) {
  const body = await call(client, '/v2/syncconnection/connectors');
  return arr(body && body.connectors).filter((c) => c && c.key !== 'fake').map(connectorView);
}

async function loadSwitch(client) {
  const prefs = await call(client, '/v2/user/preferences');
  const sync = isObj(prefs) && isObj(prefs.integrations) ? prefs.integrations.sync : null;
  if (!isObj(sync) || typeof sync.enabled !== 'boolean') return { enabled: null, onlyObjects: [] };
  return { enabled: sync.enabled, onlyObjects: arr(sync.enabledEntities) };
}

// ── one connection, without secrets ─────────────────────────────────────
function rowView(r) {
  const out = {
    objectType: r.objectType,
    unit: r.externalObjectType || null,
    active: r.active !== false,
    // No direction: the sync engine moves nothing for the row.
    direction: r.direction || null,
  };
  ['syncRelations', 'syncDeletes', 'onlyActive'].forEach((k) => { if (typeof r[k] === 'boolean') out[k] = r[k]; });
  if (arr(r.pipelines).length) out.pipelines = r.pipelines.map(String);
  if (r.pricebook) out.pricebook = idOf(r.pricebook);
  if (arr(r.pricebooks).length) {
    out.pricebooks = r.pricebooks.filter(isObj).map((p) => ({
      source: p.source || 'base', field: p.field || null, pricebook: idOf(p.pricebook), currency: p.currency || null,
    }));
  }
  if (isObj(r.inboundProposal)) out.proposalFromLines = r.inboundProposal.enabled === true;
  return out;
}

function mappingView(m) {
  return {
    objectType: m.objectType,
    prolibuField: m.prolibuField || null,
    externalField: m.externalField || null,
    direction: m.direction || 'bidirectional',
    transform: m.transform || 'none',
    ...(m.constant !== undefined && m.constant !== null && m.constant !== '' ? { hasConstant: true } : {}),
    ...(m.allowClear === true ? { allowClear: true } : {}),
  };
}

function permissionsView(p) {
  if (!isObj(p) || !isObj(p.objects)) return null;
  const objects = {};
  Object.entries(p.objects).forEach(([name, v]) => {
    if (!isObj(v)) return;
    objects[name] = {};
    ['read', 'write'].forEach((k) => { if (typeof v[k] === 'boolean') objects[name][k] = v[k]; });
  });
  return { objects, checkedAt: p.at || null };
}

function connectionView(c, full) {
  const base = {
    _id: c._id,
    connectionName: c.connectionName || null,
    connector: c.connector,
    scope: c.scope || 'account',
    active: c.active !== false,
    autoReconcile: c.autoReconcile === true,
    externalAccount: c.instanceId || null,
    objects: arr(c.objects).filter(isObj).map(rowView),
  };
  if (!full) return base;
  return {
    ...base,
    hasCredential: Boolean(c.credential),
    permissions: permissionsView(c.permissions),
    fieldMappings: arr(c.fieldMappings).filter(isObj).map(mappingView),
    stageMappings: arr(c.stageMappings).filter(isObj).map((s) => ({
      objectType: s.objectType,
      prolibuPipeline: s.prolibuPipeline || null,
      stage: idOf(s.stage),
      externalPipeline: s.externalPipeline === undefined ? null : s.externalPipeline,
      externalStage: s.externalStage === undefined ? null : s.externalStage,
    })),
  };
}

function needId(id) {
  if (!ID_RE.test(String(id))) throw new UsageError('A connection id (24 hex characters) is needed. Run list first.');
  return id;
}

async function loadConnection(client, id) {
  const query = new URLSearchParams({ select: SHOW_FIELDS });
  return connectionView(await call(client, `/v2/syncconnection/${needId(id)}?${query}`), true);
}

// ── review ──────────────────────────────────────────────────────────────
const moves = (direction, flow) => direction === flow || direction === 'bidirectional';

// Exact name, or a path under a listed one (image_urls.0 under image_urls).
function isListed(names, path) {
  const parts = String(path).split('.');
  for (let n = parts.length; n > 0; n -= 1) if (names.has(parts.slice(0, n).join('.'))) return true;
  return false;
}

// Names the platform can only learn by sampling records: missing from the list ≠ missing there.
const SAMPLED = /^(product\.)?(spec|meta)\./;

function reviewSetup({ connection, connector, sync, live }) {
  const findings = [];
  const add = (level, code, message, object) => findings.push({ level, code, ...(object ? { object } : {}), message });

  if (sync.enabled === false) add('problem', 'SYNC_OFF', 'The account\'s sync switch is off: nothing syncs, whatever the connection says.');
  if (sync.enabled === null) add('note', 'SYNC_SWITCH_UNKNOWN', 'The account did not report its sync switch.');
  if (!connection.active) add('problem', 'CONNECTION_OFF', 'The connection is off.');
  if (!connector) {
    add('problem', 'CONNECTOR_MISSING', `This account's version does not offer the "${connection.connector}" connector.`);
    return findings;
  }
  if (connector.needsCredential && !connection.hasCredential) {
    add('problem', 'NO_CREDENTIAL', 'This connector needs a credential and the connection has none. Create it from the secrets file and link it (set-up step 1).');
  }

  const working = connection.objects.filter((r) => r.active && r.direction && r.direction !== 'off');
  if (!working.length) add('problem', 'NO_ACTIVE_OBJECTS', 'No object is on with a direction. Every object starts off.');
  const seen = new Set();
  connection.objects.forEach((r) => {
    if (seen.has(r.objectType)) add('warning', 'DUPLICATE_OBJECT', 'This object has more than one row. Keep one: which row is used depends on the step.', r.objectType);
    seen.add(r.objectType);
    if (r.active && !r.direction) add('problem', 'NO_DIRECTION', 'The row is on but has no direction: nothing moves.', r.objectType);
  });

  working.forEach((r) => {
    const o = r.objectType;
    if (sync.onlyObjects.length && !sync.onlyObjects.includes(o)) {
      add('problem', 'OBJECT_NOT_ENABLED', 'The account limits sync to other objects.', o);
    }
    const supported = arr(connector.objects[o]);
    const permission = connection.permissions && connection.permissions.objects[o];
    ['inbound', 'outbound'].filter((flow) => moves(r.direction, flow)).forEach((flow) => {
      if (!supported.includes(flow)) {
        add('problem', 'DIRECTION_NOT_SUPPORTED', `${connector.label} does not support ${flow} for this object.`, o);
        return;
      }
      const need = flow === 'inbound' ? 'read' : 'write';
      if (permission && permission[need] === false) {
        add('problem', 'NO_PERMISSION', `At the last check the credential could not ${need} this object (needed for ${flow}).`, o);
      }
      if (!connection.fieldMappings.some((m) => m.objectType === o && moves(m.direction, flow))) {
        add('problem', 'NO_FIELD_MAPPING', `No field is mapped for ${flow}.`, o);
      }
    });

    const features = connector.objectFeatures[o] || {};
    if (moves(r.direction, 'inbound') && features.pricebook) {
      const priceRows = arr(r.pricebooks);
      if (!r.pricebook && !priceRows.some((p) => p.pricebook)) {
        add('warning', 'NO_PRICEBOOK', 'No price list is set: products arrive without prices.', o);
      }
      priceRows.forEach((p) => {
        if (!p.pricebook) add('warning', 'PRICE_ROW_WITHOUT_PRICEBOOK', `The price source "${p.source}" has no price list: it is ignored.`, o);
        else if (p.source !== 'base' && !p.field) add('warning', 'PRICE_ROW_WITHOUT_FIELD', `The price source "${p.source}" has no field: it is ignored.`, o);
      });
    }
    if (r.onlyActive && features.onlyActive === false) add('warning', 'ONLY_ACTIVE_NO_EFFECT', '"Only active" does nothing for this connector.', o);
    if (r.syncDeletes) add('note', 'DELETES_ON', 'Deletions also sync for this object.', o);
    if (moves(r.direction, 'outbound')) add('note', 'WRITES_OUTSIDE', `Changes in Prolibu are also written to ${connector.label}.`, o);

    const usesStages = connection.fieldMappings.some((m) => m.objectType === o && m.transform === 'stageRef');
    const crosswalk = connection.stageMappings.filter((s) => s.objectType === o);
    if (usesStages && !crosswalk.length) add('warning', 'NO_STAGE_MAPPING', 'The stage field is mapped but no stages are paired: the stage does not sync.', o);
    if (moves(r.direction, 'inbound')) {
      const targets = new Map();
      crosswalk.forEach((s) => {
        const key = JSON.stringify([s.prolibuPipeline, s.externalPipeline, s.externalStage]);
        targets.set(key, (targets.get(key) || new Set()).add(String(s.stage)));
      });
      [...targets].filter(([, stages]) => stages.size > 1).forEach(([key]) => {
        add('warning', 'AMBIGUOUS_STAGE', `External stage "${JSON.parse(key)[2]}" is paired with several Prolibu stages: only the first is used when it comes in.`, o);
      });
    }

    const catalog = live && live[o];
    if (catalog && catalog.error) add('warning', 'LIVE_FIELDS_FAILED', `The external fields could not be read: ${catalog.error}`, o);
    if (catalog) {
      connection.fieldMappings.filter((m) => m.objectType === o).forEach((m) => {
        if (catalog.prolibu && m.prolibuField && !isListed(catalog.prolibu, m.prolibuField) && m.prolibuField !== '_id') {
          add('warning', 'UNKNOWN_PROLIBU_FIELD', `"${m.prolibuField}" is not in Prolibu's field list. Check it.`, o);
        }
        if (catalog.external && m.externalField && !m.hasConstant && !isListed(catalog.external, m.externalField)) {
          if (SAMPLED.test(m.externalField)) add('note', 'NOT_IN_SAMPLE', `"${m.externalField}" was not in the sampled records. It may still exist.`, o);
          else add('warning', 'UNKNOWN_EXTERNAL_FIELD', `"${m.externalField}" is not in ${connector.label}'s field list. Check it.`, o);
        }
      });
    }
  });

  if (connection.permissions === null) add('note', 'PERMISSIONS_UNKNOWN', 'The credential\'s permissions have not been recorded.');
  if (!connection.autoReconcile) add('note', 'AUTO_RECONCILE_OFF', 'The periodic catch-up is off: changes depend on notices and manual runs.');
  return findings;
}

// ── live field catalog ──────────────────────────────────────────────────
async function loadFields(client, id) {
  const body = await call(client, `/v2/syncconnection/fields/${needId(id)}`);
  return isObj(body && body.objects) ? body.objects : {};
}

// JavaScript words cannot be keys: the platform adds "Field" to them.
const RESERVED = new Set(('break case catch class const continue debugger default delete do else export extends '
  + 'finally for function if import in instanceof let new return super switch this throw try typeof var void '
  + 'while with yield').split(' '));

// The key the platform gives to a custom field created from an external one.
function customFieldKey(name) {
  const words = String(name || '').replace(/[^A-Za-z0-9]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim().split(/\s+/).filter(Boolean);
  const key = words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase())).join('');
  if (RESERVED.has(key.toLowerCase())) return `${key}Field`;
  return /^[0-9]/.test(key) ? `f${key}` : key;
}

function externalFieldView(f) {
  const out = { name: f.name, label: f.label || f.name, type: f.type || 'string', readOnly: f.readOnly === true };
  if (isObj(f.price)) out.priceSource = f.price.source || 'base';
  if (isObj(f.customField)) {
    const source = f.customField.key || f.name;
    out.suggestedKey = customFieldKey(source);
    if (/[^\x20-\x7e]/.test(source)) out.keyWarning = 'Letters with accents and ñ are dropped from this key. Check it before the field is created.';
  }
  return out;
}

// ── activity ────────────────────────────────────────────────────────────
function jobMatches(data, connection) {
  if (data.connectionId) return String(data.connectionId) === String(connection._id);
  return data.connector === connection.connector
    && Boolean(data.instanceId) && String(data.instanceId) === String(connection.externalAccount);
}

// A rejected record ends as a COMPLETED job: the result, not the state, tells.
function jobOutcome(job) {
  if (job.state !== 'completed') return job.state || 'unknown';
  const r = isObj(job.returnvalue) ? job.returnvalue : {};
  if (r.skipped === 'rejected-by-model') return 'rejected';
  if (r.skipped) return `skipped: ${clean(r.skipped)}`;
  return 'completed';
}

function summarizeJobs(jobs) {
  const outcomes = {};
  const errors = new Map();
  jobs.forEach((job) => {
    const outcome = jobOutcome(job);
    outcomes[outcome] = (outcomes[outcome] || 0) + 1;
    if (outcome !== 'failed' && outcome !== 'rejected') return;
    const data = isObj(job.data) ? job.data : {};
    const message = clean(outcome === 'failed' ? job.failedReason : (job.returnvalue || {}).reason) || 'no message';
    const object = data.modelName || data.externalObjectType || null;
    const key = JSON.stringify([outcome, data.connector, object, message]);
    const entry = errors.get(key) || {
      outcome, connector: data.connector || null, direction: data.kind || null, object, message, count: 0, lastAt: null,
    };
    entry.count += 1;
    const at = iso(job.finishedOn || job.timestamp);
    if (at && (!entry.lastAt || at > entry.lastAt)) entry.lastAt = at;
    errors.set(key, entry);
  });
  const sorted = [...errors.values()].sort((a, b) => b.count - a.count);
  return { outcomes, errors: sorted.slice(0, MAX_ERRORS), moreErrors: Math.max(0, sorted.length - MAX_ERRORS) };
}

function importView(i) {
  const out = { connectionId: i.connectionId, objectType: i.objectType, state: i.state };
  ['percent', 'total', 'scanned', 'reviewed', 'created', 'updated', 'skipped', 'failed'].forEach((k) => {
    if (typeof i[k] === 'number') out[k] = i[k];
  });
  return { ...out, startedAt: iso(i.startedAt), finishedAt: iso(i.finishedAt) };
}

// ── commands ────────────────────────────────────────────────────────────
async function cmdConnectors(client) {
  return { sync: await loadSwitch(client), connectors: await loadConnectors(client) };
}

async function cmdList(client) {
  const query = new URLSearchParams({ select: LIST_FIELDS, limit: String(LIST_LIMIT) });
  const body = await call(client, `/v2/syncconnection?${query}`);
  const connections = arr(body && body.data).map((c) => connectionView(c, false));
  const total = body && body.pagination && body.pagination.count;
  return { total: typeof total === 'number' ? total : connections.length, connections };
}

async function cmdShow(client, [id]) {
  return { connection: await loadConnection(client, id) };
}

async function cmdReview(client, [id], flags) {
  const connection = await loadConnection(client, id);
  const sync = await loadSwitch(client);
  const connector = (await loadConnectors(client)).find((c) => c.key === connection.connector) || null;
  let live = null;
  let liveError = null;
  if (flags.live && connector) {
    try {
      live = {};
      Object.entries(await loadFields(client, id)).forEach(([name, v]) => {
        const names = (list) => (Array.isArray(list) ? new Set(list.filter(isObj).map((f) => f.name)) : null);
        live[name] = {
          prolibu: names(v.prolibu),
          external: names(v.external && v.external.fields),
          error: v.externalError ? clean(v.externalError) : null,
        };
      });
    } catch (err) {
      if (err instanceof UsageError) throw err;
      live = null;
      liveError = clean(err.message);
    }
  }
  const findings = reviewSetup({ connection, connector, sync, live });
  if (liveError) findings.push({ level: 'warning', code: 'LIVE_FIELDS_FAILED', message: liveError });
  const count = (level) => findings.filter((f) => f.level === level).length;
  return {
    connection: { _id: connection._id, connectionName: connection.connectionName, connector: connection.connector },
    live: live !== null,
    summary: { problems: count('problem'), warnings: count('warning'), notes: count('note') },
    findings,
    nextStep: 'Explain the findings, then fix them with the set-up steps of SKILL.md (preview, the user\'s yes, read back). No findings does not prove that records sync: check activity too.',
  };
}

async function cmdFields(client, [id, object], flags) {
  needId(id);
  if (!OBJECTS.includes(object)) throw new UsageError(`The object must be one of: ${OBJECTS.join(', ')}.`);
  const entry = (await loadFields(client, id))[object];
  if (!entry) return { object, available: false, note: 'This connection does not offer that object.' };
  const external = isObj(entry.external) ? entry.external : null;
  const search = String(flags.search || '').toLowerCase();
  const matching = arr(external && external.fields).filter(isObj)
    .filter((f) => !flags.custom || isObj(f.customField))
    .filter((f) => !search || `${f.name} ${f.label || ''}`.toLowerCase().includes(search));
  return {
    object,
    available: Boolean(external),
    ...(entry.externalError ? { error: clean(entry.externalError) } : {}),
    ...(external && external.note ? { note: clean(external.note) } : {}),
    total: matching.length,
    shown: Math.min(matching.length, MAX_FIELDS),
    fields: matching.slice(0, MAX_FIELDS).map(externalFieldView),
  };
}

async function cmdStages(client, [id, object = 'Deal']) {
  needId(id);
  if (!['Deal', 'Contact'].includes(object)) throw new UsageError('Stages exist for Deal or Contact.');
  // Older versions only have the query form of this read.
  const body = await call(client, `/v2/syncconnection/stages/${id}/${object}`, { optional: [404] })
    || await call(client, `/v2/syncconnection/stages?${new URLSearchParams({ connectionId: id, objectType: object })}`);
  return {
    object,
    pipelines: arr(body && body.pipelines).filter(isObj).map((p) => ({
      pipelineId: p.pipelineId,
      pipelineLabel: p.pipelineLabel || null,
      stages: arr(p.stages).filter(isObj).map((s) => ({ id: s.id, label: s.label || null })),
    })),
  };
}

async function cmdActivity(client, _rest, flags) {
  const connection = flags.connection ? await loadConnection(client, flags.connection) : null;
  const body = await call(client, `/v2/syncconnection/queue-status?limit=${flags.limit || 50}`);
  const jobs = arr(body && body.jobs).filter(isObj)
    .filter((j) => !connection || jobMatches(isObj(j.data) ? j.data : {}, connection));
  const imports = Array.isArray(body && body.imports)
    ? body.imports.filter(isObj).filter((i) => !connection || String(i.connectionId) === String(connection._id)).map(importView)
    : null;
  return {
    jobsRead: jobs.length,
    ...summarizeJobs(jobs),
    imports,
    note: 'A recent sample, not the full history. No jobs does not mean that nothing synced, and bulk imports appear under imports, not as jobs.'
      + (imports === null ? ' This version does not report import progress.' : ''),
  };
}

const COMMANDS = {
  connectors: { run: cmdConnectors, args: [0, 0], flags: [] },
  list: { run: cmdList, args: [0, 0], flags: [] },
  show: { run: cmdShow, args: [1, 1], flags: [] },
  review: { run: cmdReview, args: [1, 1], flags: ['live'] },
  fields: { run: cmdFields, args: [2, 2], flags: ['search', 'custom'] },
  stages: { run: cmdStages, args: [1, 2], flags: [] },
  activity: { run: cmdActivity, args: [0, 0], flags: ['connection', 'limit'] },
};

function parseCli(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--live' || arg === '--custom') flags[arg.slice(2)] = true;
    else if (['--search', '--connection', '--limit', '--profile'].includes(arg)) {
      if (i + 1 >= argv.length) throw new UsageError(`Missing value for ${arg}.`);
      i += 1;
      flags[arg.slice(2)] = argv[i];
    } else if (arg.startsWith('--')) throw new UsageError(`Unknown option ${arg}.`);
    else positional.push(arg);
  }
  const [command, domain, ...rest] = positional;
  const spec = Object.prototype.hasOwnProperty.call(COMMANDS, command) ? COMMANDS[command] : null;
  if (!spec || !domain) throw new UsageError(`Usage: sync.js <${Object.keys(COMMANDS).join('|')}> <domain> …`);
  if (rest.length < spec.args[0] || rest.length > spec.args[1]) throw new UsageError(`Wrong number of arguments for ${command}.`);
  const extra = Object.keys(flags).find((f) => f !== 'profile' && !spec.flags.includes(f));
  if (extra) throw new UsageError(`--${extra} does not apply to ${command}.`);
  if (flags.connection !== undefined) needId(flags.connection);
  if (flags.limit !== undefined) {
    if (!/^\d{1,3}$/.test(flags.limit) || Number(flags.limit) < 1 || Number(flags.limit) > 100) throw new UsageError('--limit goes from 1 to 100.');
    flags.limit = Number(flags.limit);
  }
  return { spec, domain, rest, flags };
}

async function main(argv, opts = {}) {
  const stdout = opts.stdout || process.stdout;
  const stderr = opts.stderr || process.stderr;
  let client;
  const hide = (text) => (client ? client.redact(text) : String(text));
  try {
    const { spec, domain, rest, flags } = parseCli(argv);
    client = createClient({
      domain, rootDir: opts.rootDir || DEFAULT_ROOT, profile: flags.profile, fetchImpl: opts.fetchImpl, stderr,
    });
    stdout.write(`${hide(JSON.stringify(await spec.run(client, rest, flags), null, 2))}\n`);
    return 0;
  } catch (err) {
    if (err instanceof UsageError) {
      stderr.write(`${hide(err.message)}\n`);
      return 2;
    }
    stderr.write(`Request failed: ${hide(err && err.message)}\n`);
    return 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}

module.exports = {
  main, reviewSetup, summarizeJobs, customFieldKey, clean, connectionView,
};
