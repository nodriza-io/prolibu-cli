// Custom Objects (Cob) and Custom Fields: accounts/<domain>/objects/<Kind>/<Name>.json ↔ the
// records on /v2/cob and /v2/customfield, keyed by modelName / objectAssigned. Mirrors
// ./prolibu object pull (write the whole record) and object sync (create or update, then wait
// for the account's restart).
const path = require('path');
const c = require('./common');

const RESERVED = new Set(['_id', '__v', 'modelName', 'active', 'unset', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy']);

const KINDS = {
  cobs: {
    key: 'cobs', label: 'Custom Objects', dir: ['objects', 'Cob'], path: '/v2/cob', idField: 'modelName',
    strip: ['_id', '__v', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'unset'],
    fields: (doc) => Object.keys(doc).filter((k) => !RESERVED.has(k) && doc[k] && typeof doc[k] === 'object' && doc[k].type).length,
  },
  customFields: {
    key: 'customFields', label: 'Custom Fields', dir: ['objects', 'CustomField'], path: '/v2/customfield', idField: 'objectAssigned',
    strip: ['_id', '__v', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'status'],
    fields: (doc) => (doc.customFields && typeof doc.customFields === 'object' ? Object.keys(doc.customFields).length : 0),
  },
};

const DEFAULT_WAIT = { initial: 12000, interval: 3000, max: 60000 };

function kindDir(kind, ctx) {
  return path.join(ctx.rootDir, 'accounts', ctx.domain, ...kind.dir);
}

function localDocs(kind, ctx) {
  const dir = kindDir(kind, ctx);
  const out = new Map();
  let names = [];
  try {
    names = require('fs').readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')).sort();
  } catch {
    return out;
  }
  for (const name of names) {
    const doc = c.readJson(path.join(dir, `${name}.json`));
    if (!doc) {
      out.set(name, { valid: false, detail: 'not valid JSON' });
      continue;
    }
    const n = kind.fields(doc);
    out.set(name, { valid: true, active: doc.active !== false, fields: n, detail: [doc.active === false ? 'inactive' : null, `${n} field(s)`].filter(Boolean).join(' · ') });
  }
  return out;
}

async function listRemote(kind, ctx) {
  const data = await c.get(ctx, `${kind.path}?limit=500`);
  return (Array.isArray(data.data) ? data.data : []).filter((d) => d && d[kind.idField]);
}

function remoteView(kind, doc) {
  const n = kind.fields(doc);
  return { id: doc._id, active: doc.active !== false, updatedAt: doc.updatedAt || null, detail: [doc.active === false ? 'inactive' : 'active', `${n} field(s)`].join(' · ') };
}

async function compare(kind, ctx) {
  const rows = new Map();
  for (const [name, local] of localDocs(kind, ctx)) rows.set(name, { name, local, remote: null });
  const notes = [];
  if (ctx.apiKey) {
    for (const doc of await listRemote(kind, ctx)) {
      const name = doc[kind.idField];
      if (!rows.has(name)) rows.set(name, { name, local: null, remote: null });
      rows.get(name).remote = remoteView(kind, doc);
    }
  } else {
    notes.push('No API key: only the local folder is shown.');
  }
  return { rows: [...rows.values()].sort(c.byName), notes };
}

async function waitForBackend(kind, ctx, log) {
  const t = ctx.restartWait || DEFAULT_WAIT;
  log('  waiting for the account to restart…');
  await c.sleep(t.initial);
  const start = Date.now();
  while (Date.now() - start < t.max) {
    try {
      await c.get(ctx, `${kind.path}?limit=1`, { timeout: 5000 });
      log(`  account ready (${Math.round((Date.now() - start + t.initial) / 1000)} s)`);
      return true;
    } catch {
      await c.sleep(t.interval);
    }
  }
  log('  the account did not answer within the wait; continuing');
  return false;
}

async function pull(kind, ctx, { names, log }) {
  const docs = await listRemote(kind, ctx);
  const wanted = names && names.length ? names : docs.map((d) => d[kind.idField]);
  const byName = new Map(docs.map((d) => [d[kind.idField], d]));
  const dir = kindDir(kind, ctx);
  log(`Pulling ${wanted.length} ${kind.label.toLowerCase()} from ${ctx.domain}`);
  return c.runEach(wanted, log, async (name) => {
    const doc = byName.get(name);
    if (!doc) throw new Error('not on the platform');
    c.writeJson(path.join(dir, `${name}.json`), doc);
    return null;
  }, 'saved');
}

async function push(kind, ctx, { names, log }) {
  const dir = kindDir(kind, ctx);
  const local = localDocs(kind, ctx);
  const list = names && names.length ? names : [...local.keys()];
  log(`Pushing ${list.length} ${kind.label.toLowerCase()} to ${ctx.domain}`);
  const ids = new Map((await listRemote(kind, ctx)).map((d) => [d[kind.idField], d._id]));
  let ok = 0;
  let failed = 0;
  for (const name of list) {
    try {
      const body = c.readJson(path.join(dir, `${name}.json`));
      if (!body) throw new Error('file missing or not valid JSON');
      const payload = { ...body };
      for (const f of kind.strip) delete payload[f];
      let changed = true;
      try {
        if (ids.has(name)) {
          await c.patch(ctx, `${kind.path}/${encodeURIComponent(ids.get(name))}`, payload);
          log(`✓ ${name} updated`);
        } else {
          const created = await c.post(ctx, kind.path, payload);
          if (created && created._id) ids.set(name, created._id);
          log(`✓ ${name} created`);
        }
      } catch (err) {
        if (/already exists|duplicate|11000/i.test(err.message)) {
          log(`• ${name} already exists on the platform, skipped`);
          changed = false;
        } else if (c.isRestartError(err)) {
          log(`• ${name}: the account restarted while answering (the change probably went through)`);
        } else {
          throw err;
        }
      }
      ok += 1;
      if (changed) await waitForBackend(kind, ctx, log);
    } catch (err) {
      log(`✗ ${name}: ${err.message}`);
      failed += 1;
    }
  }
  return { ok, failed };
}

function forKind(key) {
  const kind = KINDS[key];
  return {
    compare: (ctx) => compare(kind, ctx),
    pull: (ctx, opts) => pull(kind, ctx, opts),
    push: (ctx, opts) => push(kind, ctx, opts),
  };
}

module.exports = { KINDS, forKind, localDocs };
