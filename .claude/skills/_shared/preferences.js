#!/usr/bin/env node
'use strict';

// Guarded writer for account preferences (PATCH /v2/preference/write). Admin keys only.
// Every skill that changes a preference goes through this file: preview with a backup, an
// explicit yes, write only the planned keys, read every one back, restore from the backup.
//
//   preferences.js show    --domain <d> --path <prefix>                    current values (secrets masked)
//   preferences.js preview --domain <d> --set '<json>' [--secrets-file <f>] writes nothing; backup + version
//   preferences.js apply   --domain <d> --version <v> --confirmed [--i-understand-security]
//   preferences.js restore --domain <d> --backup <file>                    preview of putting the backup back
//   preferences.js restore --domain <d> --backup <file> --version <v> --confirmed [--i-understand-security]
//
// --set takes dotted paths: {"general.miscellaneous.birthdayNotifications.enabled": false}.
// Secret values (keys, client secrets) never come through --set or the chat: they come from a
// JSON file in accounts/<d>/.prolibu-secrets/ (git-ignored), passed with --secrets-file.
// Exit codes: 0 ok, 1 API error or read-back mismatch, 2 usage error (nothing sent), 3 blocked.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { createClient, isLikelyProduction, validateTarget, UsageError, DEFAULT_ROOT } = require('./prolibu-api');

const BLOCKED = 3;
const PLAN_TTL_MS = 60 * 60 * 1000;
const ID_RE = /^[a-f0-9]{24}$/i;
const PATH_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+){1,12}$/;
const MAX_STRING = 2000;
const MAX_ARRAY = 500;
const BACKUP_DIR = '.prolibu-backups';
const SECRETS_DIR = '.prolibu-secrets';
const META_KEYS = ['_id', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'workspace', 'refId', 'refUrl'];
const SECRET_NAME = /(secret|password|apikey|privatekey|verificationkey|token$)/i;

// Paths no skill writes even with an admin key: the platform or Prolibu manages them.
const REFUSED = [
  { re: /^billing\./, why: 'The subscription (billing cycle, licensed users, storage) is managed by Prolibu billing, not from skills.' },
  { re: /^general\.account\.accountOwner$/, why: 'Changing the account owner is an ownership transfer: the current owner does it in the app.' },
];

// What a change does beyond its own value. Shown in the preview.
const IMPACT = [
  [/^locale\.language$/, 'Renames the standard pipeline stages that still have their default name into the new language, and sets the language for users without their own.'],
  [/^locale\.timeZone$/, 'Server-side dates (schedules, reports grouped by day) move to this time zone.'],
  [/^locale\.(currency|currencySymbol|numberFormat)$/, 'Changes how amounts show for every user; stored amounts are not converted.'],
  [/^modules\.sales\.deals\.proposalHeatThresholds\./, 'Re-rates the heat (Cold, Warm, Hot) of every deal of the account at once.'],
  [/^general\.appearance\.favicon$/, 'The platform generates the icon sizes from this image on save (PNG, JPG, WebP or GIF, at least 48x48, under 2 MB).'],
  [/^integrations\.(webhooks|lifecycleHooks|sync)\./, 'Turning this off stops every webhook, script hook or sync of the account until it is on again.'],
  [/^integrations\.mcp\./, 'Controls whether AI assistants can connect to the account through its MCP server.'],
  [/^integrations\.paymentProviders\./, 'Changes how the account charges payments.'],
  [/^integrations\.thirdParty\.sendgrid\./, 'Changes how the account sends e-mail campaigns and notices.'],
];

// security.*: who is affected and whether someone can be locked out.
const SECURITY = [
  [/^security\.mfa\./, 'Every user (or every admin) must enter a code sent by e-mail at the next sign-in; someone who cannot read that e-mail is locked out, you included.', true],
  [/^security\.httpAccess\.allowedIps$/, 'Only the listed IPs can reach the account; everyone else is blocked, you included if your IP is not listed. Check your own IP first.', true],
  [/^security\.httpAccess\./, 'Blocks or allows network addresses for every user and integration.', true],
  [/^security\.passwordPolicy\./, 'Users may be forced to change their password at the next sign-in.', true],
  [/^security\.permissionsMode\./, 'Changes which records every non-admin user can see or edit.', true],
  [/^security\.oauthProviders\./, 'Users who sign in with this provider can be locked out, and sending mail or calendar sync through it can stop.', true],
  [/^security\.oauthServer\./, 'Apps and AI assistants connected by OAuth (the MCP server included) may lose access or need to reconnect.', true],
  [/^security\.(embeddingPolicy|securityHeaders)\./, 'Pages that embed the account (sites, iframes, quote pickers) may stop loading.', false],
  [/^security\.newUsers\./, 'Applies to users created from now on.', false],
  [/^security\.auditLog\./, 'Changes what the audit log records and how long it keeps it.', false],
];

const STOP = 'Show the user this preview in plain words (each change, the impact and security notes, where the backup is). STOP HERE '
  + 'and end your turn; never write in the same turn as this preview. Only after the user answers with an explicit yes in a '
  + 'later message, run the write command with this version and --confirmed.';

class Blocked extends Error {}

const sha256 = (text) => crypto.createHash('sha256').update(String(text)).digest('hex');
const stableHash = (value) => sha256(JSON.stringify(value)).slice(0, 16);

async function call(client, method, reqPath, opts) {
  const res = await client.request(method, reqPath, opts);
  if (!res.ok) {
    const body = res.body && typeof res.body === 'object' ? res.body : { error: res.body };
    const err = new Error(`${method} ${reqPath.split('?')[0]} answered ${res.status}: ${body.error || body.message || 'no message'}`);
    err.status = res.status;
    throw err;
  }
  return res.body;
}

// ─── Schema ─────────────────────────────────────────────────────────────────

const isLeaf = (o) => o && typeof o === 'object' && !Array.isArray(o) && (typeof o.type === 'string' || Array.isArray(o.type));

// The live Preference schema (the one the app's editor uses), flattened to dotted leaves.
function flattenSchema(schema) {
  const leaves = {};
  const walk = (node, prefix) => {
    for (const [k, v] of Object.entries(node || {})) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      const p = prefix ? `${prefix}.${k}` : k;
      if (isLeaf(v)) leaves[p] = v;
      else walk(v, p);
    }
  };
  walk(schema, '');
  return leaves;
}

async function loadSchema(client) {
  const me = await call(client, 'GET', '/v2/user/me');
  const schema = me && me.modelSchemas && me.modelSchemas.Preference;
  if (!schema) throw new Blocked('The preference schema is not available to this key. Only an admin can change preferences.');
  return flattenSchema(schema);
}

async function requireAdmin(client) {
  const me = await call(client, 'GET', '/v2/user/me');
  const profile = (me && me.profile) || me || {};
  if (profile.isAdmin !== true) {
    throw new Blocked('The API key of this profile is not an admin\'s. Only an admin can change account preferences. Ask an admin '
      + 'to run this with their key, or to change it in the app. Do not try another way.');
  }
  return { profile, leaves: flattenSchema((me.modelSchemas || {}).Preference || {}) };
}

// A text field shown as a password in the app, or named like a key, secret or token.
const isSecret = (p, leaf) => Boolean(leaf) && (leaf.type === 'string' || leaf.type === undefined)
  && (leaf.uiCom === 'PasswordInput' || SECRET_NAME.test(p.split('.').pop()));

// ─── Values ─────────────────────────────────────────────────────────────────

function getPath(obj, p) {
  return p.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
}

// Populated references read back as their _id.
function normalize(v) {
  if (Array.isArray(v)) return v.map(normalize);
  if (v && typeof v === 'object' && v._id) return String(v._id);
  return v === undefined ? null : v;
}

const same = (a, b) => JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
const mask = (v) => (v === null || v === undefined || v === '' ? v ?? null : '***');

async function readCurrent(client) {
  const body = await call(client, 'GET', '/v2/preference/read');
  return (body && body.preference) || {};
}

function checkScalar(type, v, leaf, p) {
  if (type === 'string') {
    if (typeof v !== 'string') return `${p} must be text, not ${Array.isArray(v) ? 'a list' : typeof v}.`;
    if (v.length > (leaf.maxLength || MAX_STRING)) return `${p} is longer than ${leaf.maxLength || MAX_STRING} characters.`;
  } else if (type === 'number') {
    if (typeof v !== 'number' || !Number.isFinite(v)) return `${p} must be a number.`;
    if (leaf.min !== undefined && v < leaf.min) return `${p} must be at least ${leaf.min}.`;
    if (leaf.max !== undefined && v > leaf.max) return `${p} must be at most ${leaf.max}.`;
  } else if (type === 'boolean') {
    if (typeof v !== 'boolean') return `${p} must be true or false.`;
  } else if (type === 'objectid') {
    if (typeof v !== 'string' || !ID_RE.test(v)) return `${p} must be a record _id (24 hex characters).`;
  } else if (type === 'date') {
    if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) return `${p} must be an ISO date.`;
  } else {
    return `${p} has type "${type}", which this writer does not change.`;
  }
  return null;
}

// Why a path may not be written, or null. Same rules for --set, secrets files and backups.
function refusal(p, leaves) {
  if (typeof p !== 'string' || !PATH_RE.test(p)) return `"${String(p).slice(0, 80)}" is not a dotted preference path.`;
  if (META_KEYS.includes(p.split('.')[0])) return `${p} is set by the platform.`;
  const rule = REFUSED.find((r) => r.re.test(p));
  if (rule) return `${p}: ${rule.why}`;
  const leaf = leaves[p];
  if (!leaf) {
    const parent = Object.keys(leaves).some((k) => k.startsWith(`${p}.`));
    return parent ? `${p} is a group; write its fields one by one (${p}.<field>).` : `${p} is not a preference of this account (unknown path).`;
  }
  if (leaf.hidden) return `${p} is derived or hidden: the platform sets it.`;
  if (leaf.avoid || leaf.disabled) return `${p} is protected by the server (read-only).`;
  if (leaf.type === 'mixed') return `${p} is a free-form field; this writer does not change it.`;
  return null;
}

function validateValue(p, v, leaf) {
  if (v === null) return leaf.required ? `${p} is required; it cannot be emptied.` : null;
  if (Array.isArray(leaf.type)) {
    if (!Array.isArray(v)) return `${p} must be a list.`;
    if (v.length > MAX_ARRAY) return `${p} has more than ${MAX_ARRAY} items.`;
    for (const item of v) {
      const e = checkScalar(String(leaf.type[0]), item, leaf, `${p}[]`);
      if (e) return e;
      if (leaf.enum && !leaf.enum.includes(item)) return `${p} does not accept "${String(item).slice(0, 40)}".`;
    }
    return null;
  }
  const e = checkScalar(leaf.type, v, leaf, p);
  if (e) return e;
  if (leaf.enum && !leaf.enum.includes(v)) return `${p} accepts only: ${leaf.enum.slice(0, 30).join(', ')}.`;
  return null;
}

// Builds the change list. `set` holds plain values; `secretSet` the secret ones (never printed).
function checkChanges(leaves, current, set, secretSet = {}) {
  const changes = [];
  const blockers = [];
  const impacts = [];
  const security = [];
  const all = [...Object.entries(set).map(([p, v]) => [p, v, false]), ...Object.entries(secretSet).map(([p, v]) => [p, v, true])];
  for (const [p, v, fromSecrets] of all) {
    const why = refusal(p, leaves);
    if (why) { blockers.push(why); continue; }
    const leaf = leaves[p];
    const secret = isSecret(p, leaf);
    if (secret && !fromSecrets) { blockers.push(`${p} is a secret: its value comes only from a file in accounts/<domain>/${SECRETS_DIR}/ (--secrets-file), never from the command line or the chat.`); continue; }
    if (!secret && fromSecrets) { blockers.push(`${p} is not a secret: pass it with --set.`); continue; }
    const bad = validateValue(p, v, leaf);
    if (bad) { blockers.push(secret ? `${p}: the value in the secrets file is not valid (${leaf.type}).` : bad); continue; }
    const before = normalize(getPath(current, p));
    if (same(before, v)) continue;
    changes.push({ path: p, before: secret ? mask(before) : before, after: secret ? '***' : v, secret, list: Array.isArray(leaf.type) });
    for (const [re, text] of IMPACT) if (re.test(p)) impacts.push(`${p}: ${text}`);
    if (p.startsWith('security.')) {
      const hit = SECURITY.find(([re]) => re.test(p));
      security.push({ path: p, affects: hit ? hit[1] : 'Changes a security rule of the whole account.', lockoutRisk: hit ? hit[2] : true });
    }
  }
  if (changes.some((c) => c.list)) impacts.push('Lists are replaced whole: the new list is the full value, not items added to the old one.');
  return { changes, blockers, impacts, security };
}

// One PATCH with dotted keys (the shape the platform and its favicon hook expect), then a read
// of every key. Nothing else is sent. `leaves` (the schema) lets password-type fields be masked too.
async function writeAndVerify(client, values, leaves = {}) {
  await call(client, 'PATCH', '/v2/preference/write', { data: values, confirmed: true });
  const after = await readCurrent(client);
  const problems = [];
  for (const [p, v] of Object.entries(values)) {
    const got = normalize(getPath(after, p));
    if (!same(got, v)) problems.push(`${p} reads back ${isSecret(p, leaves[p] || { type: 'string' }) ? 'with another value' : `as ${JSON.stringify(got)}`}, not as sent.`);
  }
  return { after, problems };
}

// ─── Files: backups, plans, secrets ────────────────────────────────────────

// A folder under the account that never reaches git: its own .gitignore ignores everything.
function privateDir(rootDir, domain, name) {
  validateTarget(domain, '/v2/');
  const dir = path.join(rootDir, 'accounts', domain, name);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const gi = path.join(dir, '.gitignore');
  if (!fs.existsSync(gi) || fs.readFileSync(gi, 'utf8').trim() !== '*') fs.writeFileSync(gi, '*\n');
  return dir;
}

const backupDir = (rootDir, domain) => privateDir(rootDir, domain, BACKUP_DIR);

function writePrivateJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

function writeBackup(rootDir, domain, prefix, data, now) {
  const stamp = now.toISOString();
  const file = path.join(backupDir(rootDir, domain), `${prefix}-${stamp.replace(/[:.]/g, '-')}.json`);
  writePrivateJson(file, { ...data, domain, takenAt: stamp });
  return path.relative(rootDir, file);
}

function readSecrets(rootDir, domain, file) {
  if (!file) return { values: {}, fingerprint: null };
  const dir = privateDir(rootDir, domain, SECRETS_DIR);
  const full = path.resolve(rootDir, file);
  if (!fs.existsSync(full)) throw new UsageError(`The secrets file ${file} does not exist.`);
  const real = fs.realpathSync(full);
  if (path.dirname(real) !== fs.realpathSync(dir) || !/^[A-Za-z0-9_-]+\.json$/.test(path.basename(real))) {
    throw new UsageError(`The secrets file must be a .json file directly in accounts/${domain}/${SECRETS_DIR}/ (git-ignored).`);
  }
  try {
    execFileSync('git', ['-C', path.dirname(real), 'ls-files', '--error-unmatch', path.basename(real)], { stdio: 'ignore' });
    throw new Blocked('The secrets file is tracked by git. Remove it from the repository (and rotate the secret) before using it.');
  } catch (err) {
    if (err instanceof Blocked) throw err;
  }
  let values;
  try {
    values = JSON.parse(fs.readFileSync(real, 'utf8'));
  } catch {
    throw new UsageError('The secrets file is not valid JSON.');
  }
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new UsageError('The secrets file must be a JSON object of "dotted.path": "value".');
  return { values, fingerprint: sha256(JSON.stringify(values)), rel: path.relative(rootDir, real) };
}

// ─── Commands ───────────────────────────────────────────────────────────────

function parseSet(text) {
  if (!text) return {};
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    throw new UsageError('--set is not valid JSON.');
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new UsageError('--set must be a JSON object of "dotted.path": value.');
  return v;
}

const planFile = (rootDir, domain) => path.join(backupDir(rootDir, domain), 'plan-preferences.json');

function securityNote(security) {
  if (!security.length) return null;
  const locks = security.filter((s) => s.lockoutRisk).map((s) => s.path);
  return `SECURITY change. ${locks.length ? `Can lock users or the admin out: ${locks.join(', ')}. ` : ''}Applying needs --i-understand-security with --confirmed, `
    + 'given only after the user read who is affected.';
}

// Reads the account and checks the requested values; writes nothing.
async function compute(client, { set = {}, secretsFile } = {}, ctx) {
  const { leaves } = await requireAdmin(client);
  const secrets = readSecrets(ctx.rootDir, ctx.domain, secretsFile);
  const current = await readCurrent(client);
  const checked = checkChanges(leaves, current, set, secrets.values);
  const paths = checked.changes.map((c) => c.path);
  const before = Object.fromEntries(paths.map((p) => [p, normalize(getPath(current, p))]));
  const version = stableHash({ before: Object.fromEntries(paths.map((p) => [p, sha256(JSON.stringify(before[p]))])), changes: checked.changes, secrets: secrets.fingerprint });
  return { checked, secrets, before, paths, version, leaves };
}

async function preview(client, { set = {}, secretsFile } = {}, ctx) {
  const { rootDir, domain } = ctx;
  const { checked, secrets, before, paths, version } = await compute(client, { set, secretsFile }, ctx);
  const out = {
    production: isLikelyProduction(domain),
    changes: checked.changes,
    impacts: checked.impacts,
    security: checked.security,
    warnings: [],
    blockers: checked.blockers,
    backup: null,
    version: null,
  };
  if (out.production && checked.changes.length) out.warnings.push(`${domain} looks like a PRODUCTION account: every user sees the change within about 30 seconds (no restart).`);
  const sec = securityNote(checked.security);
  if (sec) out.warnings.push(sec);
  if (!checked.changes.length || checked.blockers.length) {
    out.nextStep = checked.blockers.length ? 'Blocked: tell the user why in plain words; nothing was written.' : 'Nothing changes: the account already has these values.';
    return out;
  }
  const now = ctx.now ? ctx.now() : new Date();
  out.backup = writeBackup(rootDir, domain, 'preferences', { kind: 'prolibu-preferences-backup', values: before }, now);
  out.version = version;
  writePrivateJson(planFile(rootDir, domain), {
    version, createdAt: now.toISOString(), set: Object.fromEntries(Object.entries(set).filter(([p]) => paths.includes(p))),
    secretsFile: secrets.rel || null, backup: out.backup, security: checked.security.length > 0,
  });
  out.nextStep = STOP;
  return out;
}

function assertWriteFlags(flags, security) {
  if (!flags.version) throw new UsageError('Missing --version. Run the preview first and pass the version it printed.');
  if (!flags.confirmed) throw new UsageError('Refusing to write without --confirmed. Show the preview and wait for an explicit yes.');
  if (security && !flags.iUnderstandSecurity) {
    throw new UsageError('This changes security settings: it also needs --i-understand-security, given only after the user read who is affected.');
  }
}

async function apply(client, flags, ctx) {
  const { rootDir, domain } = ctx;
  const file = planFile(rootDir, domain);
  if (!fs.existsSync(file)) throw new Blocked('There is no preview to apply. Run preview first.');
  const plan = JSON.parse(fs.readFileSync(file, 'utf8'));
  assertWriteFlags(flags, plan.security);
  if (plan.version !== flags.version) throw new Blocked('The version does not match the last preview. Preview again and show the user.');
  const now = (ctx.now ? ctx.now() : new Date()).getTime();
  if (now - Date.parse(plan.createdAt) > PLAN_TTL_MS) throw new Blocked('The preview is older than one hour. Preview again.');
  const again = await compute(client, { set: plan.set, secretsFile: plan.secretsFile || undefined }, ctx);
  if (again.checked.blockers.length) throw new Blocked(again.checked.blockers.join(' '));
  if (again.version !== plan.version) throw new Blocked('The preferences or the secrets file changed since the preview. Preview again and show the user.');
  const values = Object.fromEntries(again.paths.map((p) => [p, p in plan.set ? plan.set[p] : again.secrets.values[p]]));
  const { problems } = await writeAndVerify(client, values, again.leaves);
  fs.rmSync(file, { force: true });
  return {
    saved: problems.length === 0,
    written: Object.keys(values),
    problems,
    backup: plan.backup,
    undo: `restore --domain ${domain} --backup ${plan.backup}`,
    nextStep: problems.length ? 'Tell the user exactly what did not save; offer the restore.' : 'Tell the user what changed. Users see it within about 30 seconds, or after reloading.',
  };
}

function readBackup(rootDir, domain, file) {
  if (!file) throw new UsageError('Missing --backup <file>.');
  const dir = backupDir(rootDir, domain);
  const full = path.resolve(rootDir, file);
  if (!fs.existsSync(full)) throw new UsageError(`The backup ${file} does not exist.`);
  const real = fs.realpathSync(full);
  if (path.dirname(real) !== fs.realpathSync(dir) || !/^preferences-[A-Za-z0-9_-]+\.json$/.test(path.basename(real))) {
    throw new UsageError(`The backup must be a preferences-*.json file in accounts/${domain}/${BACKUP_DIR}/ written by preview.`);
  }
  let b;
  try {
    b = JSON.parse(fs.readFileSync(real, 'utf8'));
  } catch {
    throw new UsageError('The backup is not valid JSON.');
  }
  if (!b || b.kind !== 'prolibu-preferences-backup' || b.domain !== domain || !b.values || typeof b.values !== 'object') {
    throw new UsageError('The file is not a preferences backup of this account.');
  }
  return { backup: b, rel: path.relative(rootDir, real) };
}

async function restore(client, flags, ctx) {
  const { rootDir, domain } = ctx;
  const { backup, rel } = readBackup(rootDir, domain, flags.backup);
  const { leaves } = await requireAdmin(client);
  const current = await readCurrent(client);
  const plain = {};
  const secret = {};
  for (const [p, v] of Object.entries(backup.values)) (isSecret(p, leaves[p]) ? secret : plain)[p] = v;
  const checked = checkChanges(leaves, current, plain, secret);
  const version = stableHash({ current: Object.fromEntries(Object.keys(backup.values).map((p) => [p, sha256(JSON.stringify(normalize(getPath(current, p))))])), backup: rel });
  if (!flags.confirmed) {
    const sec = securityNote(checked.security);
    return {
      backup: rel,
      takenAt: backup.takenAt,
      changes: checked.changes,
      security: checked.security,
      warnings: sec ? [sec] : [],
      blockers: checked.blockers,
      version: checked.changes.length && !checked.blockers.length ? version : null,
      nextStep: checked.blockers.length ? 'Blocked: tell the user why; nothing was written.' : checked.changes.length ? STOP : 'The account already matches the backup.',
    };
  }
  assertWriteFlags(flags, checked.security.length > 0);
  if (checked.blockers.length) throw new Blocked(checked.blockers.join(' '));
  if (flags.version !== version) throw new Blocked('The preferences changed since the restore preview. Preview again.');
  if (!checked.changes.length) return { saved: true, unchanged: true, problems: [] };
  const values = Object.fromEntries(checked.changes.map((c) => [c.path, backup.values[c.path]]));
  const { problems } = await writeAndVerify(client, values, leaves);
  return { saved: problems.length === 0, restored: Object.keys(values), problems };
}

async function show(client, flags) {
  const { leaves } = await requireAdmin(client);
  const prefix = String(flags.path || '');
  if (!prefix || !/^[A-Za-z0-9_.]+$/.test(prefix)) throw new UsageError('show needs --path <prefix>, e.g. --path general.appearance');
  const current = await readCurrent(client);
  const rows = Object.keys(leaves).filter((p) => p === prefix || p.startsWith(`${prefix}.`)).map((p) => {
    const leaf = leaves[p];
    const v = normalize(getPath(current, p));
    const why = refusal(p, leaves);
    return { path: p, value: isSecret(p, leaf) ? mask(v) : v, type: Array.isArray(leaf.type) ? `[${leaf.type[0]}]` : leaf.type, ...(leaf.enum ? { enum: leaf.enum } : {}), writable: !why, ...(why ? { why } : {}), ...(isSecret(p, leaf) ? { secret: true } : {}) };
  });
  if (!rows.length) throw new UsageError(`No preference under ${prefix}.`);
  return { prefix, rows };
}

// ─── CLI ────────────────────────────────────────────────────────────────────

function parseCli(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new UsageError(`Missing value for ${arg}.`);
      i += 1;
      return argv[i];
    };
    if (arg === '--confirmed') flags.confirmed = true;
    else if (arg === '--i-understand-security') flags.iUnderstandSecurity = true;
    else if (arg === '--domain') flags.domain = next();
    else if (arg === '--set') flags.set = next();
    else if (arg === '--secrets-file') flags.secretsFile = next();
    else if (arg === '--version') flags.version = next();
    else if (arg === '--backup') flags.backup = next();
    else if (arg === '--path') flags.path = next();
    else if (arg === '--profile') flags.profile = next();
    else if (arg.startsWith('--')) throw new UsageError(`Unknown option ${arg}.`);
    else positional.push(arg);
  }
  return { command: positional[0], flags };
}

const USAGE = 'Usage: preferences.js <show|preview|apply|restore> --domain <d> [--path <prefix>] [--set \'<json>\'] [--secrets-file <f>] '
  + '[--backup <file>] [--version <v> --confirmed [--i-understand-security]] [--profile <name>]';

async function main(argv, opts = {}) {
  const rootDir = opts.rootDir || DEFAULT_ROOT;
  const stdout = opts.stdout || process.stdout;
  const stderr = opts.stderr || process.stderr;
  let client;
  const hide = (text) => (client ? client.redact(text) : String(text));
  try {
    const { command, flags } = parseCli(argv);
    if (!flags.domain || !['show', 'preview', 'apply', 'restore'].includes(command)) throw new UsageError(USAGE);
    client = createClient({ domain: flags.domain, rootDir, profile: flags.profile, fetchImpl: opts.fetchImpl, stderr });
    const ctx = { rootDir, domain: flags.domain, now: opts.now };
    let result;
    if (command === 'show') result = await show(client, flags);
    else if (command === 'preview') result = await preview(client, { set: parseSet(flags.set), secretsFile: flags.secretsFile }, ctx);
    else if (command === 'apply') result = await apply(client, flags, ctx);
    else result = await restore(client, flags, ctx);
    stdout.write(`${hide(JSON.stringify(result, null, 2))}\n`);
    if (result.saved === false) return 1;
    return result.blockers && result.blockers.length ? BLOCKED : 0;
  } catch (err) {
    if (err instanceof UsageError) {
      stderr.write(`${hide(err.message)}\n`);
      return 2;
    }
    if (err instanceof Blocked) {
      stderr.write(`BLOCKED: ${hide(err.message)}\n`);
      return BLOCKED;
    }
    stderr.write(`Request failed: ${hide(err && err.message)}\n`);
    return 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}

module.exports = {
  main, flattenSchema, loadSchema, requireAdmin, isSecret, refusal, validateValue, checkChanges, writeAndVerify,
  readCurrent, normalize, getPath, backupDir, writeBackup, writePrivateJson, preview, apply, restore, Blocked, BLOCKED,
};
