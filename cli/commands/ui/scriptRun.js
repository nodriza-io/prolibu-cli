// The Run panel of the Scripts tab: whether the account already has the folder's code, running
// the script, and its log lines. The run and the logs are the prolibu-scripts skill's own
// (scripts/script.js): a run goes by the script's _id, because a run by scriptCode can execute
// code cached before the last deploy, and its log lines are only this script's, read before
// and after the run. The account's API key stays in the skills' client; what comes back to the
// page has it masked.
const path = require('path');
const info = require('../../core/accountInfo');
const scripts = require('../../core/sync/scripts');
const { createClient, UsageError } = require('../../../.claude/skills/_shared/prolibu-api');
const skill = require('../../../.claude/skills/prolibu-scripts/scripts/script');

const QUERY_KEY_RE = /^[A-Za-z0-9_.-]+$/;
const QUERY_MAX = 2000;
const LOG_LIMIT = 30;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clientFor = (rootDir, domain, opts = {}, timeoutMs) => createClient({
  domain, rootDir, fetchImpl: opts.fetchImpl || globalThis.fetch, stderr: { write() {} }, ...(timeoutMs ? { timeoutMs } : {}),
});
// Whatever the script returns or logs may quote the key it was given: the page never sees it.
const masked = (client, value) => JSON.parse(client.redact(JSON.stringify(value)));
// An account that cannot be reached, or that refuses, is the person's to read, not a crash.
const readable = (domain, err) => (err instanceof UsageError || (err && err.known) ? err
  : Object.assign(new Error(err && err.name === 'TimeoutError' ? `${domain} did not answer in time.` : `${err && err.message ? err.message : err}`), { known: true, status: 502 }));

// The query typed in the panel, "a=1&b=two" (or one pair per line), as script.js takes it.
function queryPairs(text) {
  const raw = String(text || '').trim().replace(/^\?/, '');
  if (!raw) return [];
  if (raw.length > QUERY_MAX) throw new UsageError('The query is too long.');
  const pairs = [];
  for (const [key, value] of new URLSearchParams(raw.replace(/\s*\n\s*/g, '&'))) {
    if (!QUERY_KEY_RE.test(key) || key === 'scriptId') throw new UsageError(`"${key}" cannot be a query key: use letters, digits, dot, dash or underscore, and not scriptId.`);
    pairs.push(`${key}=${value}`);
  }
  return pairs;
}

// Before a run: is the script on the account, is it active, and is its code the folder's code
// as Push would build it now? A build that fails is reported, not thrown: the panel shows where.
async function check(rootDir, domain, name, opts = {}) {
  const folder = path.join(info.accountDir(rootDir, domain), 'scripts', name);
  let bundle = null;
  let build = { ok: true };
  try {
    bundle = await scripts.buildBundle(folder, { write: false });
  } catch (err) {
    build = { ok: false, error: err.message, location: err.location || null };
  }
  const client = clientFor(rootDir, domain, opts);
  let res;
  try {
    res = await client.request('GET', `/v2/script/${encodeURIComponent(name)}?select=${encodeURIComponent('_id scriptCode active code timeout updatedAt')}`);
  } catch (err) {
    throw readable(domain, err);
  }
  if (res.status === 404) return { name, onAccount: false, active: null, sameCode: null, timeout: null, updatedAt: null, build };
  if (!res.ok) {
    const body = res.body && typeof res.body === 'object' ? res.body : {};
    throw Object.assign(new Error(`The account answered ${res.status} for ${name}${body.error ? `: ${body.error}` : ''}.`), { known: true, status: 502 });
  }
  const s = res.body || {};
  return masked(client, {
    name, onAccount: true, active: s.active !== false, sameCode: bundle === null ? null : s.code === bundle, timeout: s.timeout || null, updatedAt: s.updatedAt || null, build,
  });
}

// A job: Push first when asked, then the run by _id, then the log lines it left.
async function run(rootDir, domain, name, { pairs = [], push = false, log, ctx, opts = {} }) {
  if (push) {
    const r = await scripts.push(ctx, { names: [name], log });
    if (r.failed) throw new Error(`${name} was not pushed, so it did not run.`);
  }
  log(`Running ${name} on ${domain} by its id${pairs.length ? ` with ${pairs.join('&')}` : ''}…`);
  const client = clientFor(rootDir, domain, opts, skill.RUN_TIMEOUT_MS);
  const result = await skill.cmdRun(client, {
    rootDir, prefix: name, flags: { confirmed: true, query: pairs }, sleep: opts.sleep || sleep,
  });
  if (result.timedOutLocally) log('No answer within 5 minutes: the run may still be going. Read the logs in a minute.');
  else log(result.error ? `✗ ${name} failed` : `✓ ${name} ran${Number.isFinite(result.timeMs) ? ` in ${result.timeMs} ms` : ''}`);
  return masked(client, { ...result, pushed: push, query: pairs });
}

// The newest stored log lines of this script (console.info, warn, error and failures, 7 days).
async function logs(rootDir, domain, name, opts = {}) {
  const client = clientFor(rootDir, domain, opts);
  try {
    return masked(client, await skill.cmdLogs(client, { rootDir, prefix: name, flags: { limit: LOG_LIMIT } }));
  } catch (err) {
    throw readable(domain, err);
  }
}

module.exports = { queryPairs, check, run, logs };
