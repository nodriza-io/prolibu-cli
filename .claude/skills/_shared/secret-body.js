#!/usr/bin/env node
'use strict';

// Builds a request body that carries secrets without the secrets passing through the chat,
// a command line or the output.
//
//   secret-body.js <domain> <template.json> <secrets-name> <out.json>
//
// <template.json>  the body with placeholders "{{secret:<key>}}" as whole string values,
//                  in a temp folder (the agent writes it; it holds no secret).
// <secrets-name>   a file accounts/<domain>/.prolibu-secrets/<secrets-name>.json that the user
//                  fills: { "<key>": "<value>", … }. The folder is git-ignored by this script and
//                  a file git tracks is refused.
// <out.json>       the finished body, written 0600 in a temp folder, to pass to
//                  prolibu-api.js --data-file and delete right after.
//
// Prints only which placeholders were filled and which keys were missing, never a value.
// Exit codes: 0 ok, 1 missing secrets, 2 usage error (nothing written).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const DEFAULT_ROOT = path.resolve(__dirname, '..', '..', '..');
const DOMAIN_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
const NAME_RE = /^[A-Za-z0-9_-]{1,60}$/;
const KEY_RE = /^[A-Za-z0-9_.-]{1,80}$/;
const PLACEHOLDER = /^\{\{secret:([A-Za-z0-9_.-]{1,80})\}\}$/;
const SECRETS_DIR = '.prolibu-secrets';

class UsageError extends Error {}

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
function tempDirs() {
  return [...new Set([os.tmpdir(), process.env.TMPDIR, '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'].filter(Boolean).map(real))];
}
const inTemp = (file) => { const r = real(path.dirname(path.resolve(file))); return tempDirs().some((d) => r === d || r.startsWith(d + path.sep)); };

// The secrets folder of an account: created with a .gitignore of "*" so nothing in it is committed.
function secretsDir(rootDir, domain) {
  const dir = path.join(rootDir, 'accounts', domain, SECRETS_DIR);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const gi = path.join(dir, '.gitignore');
  if (!fs.existsSync(gi) || fs.readFileSync(gi, 'utf8').trim() !== '*') fs.writeFileSync(gi, '*\n');
  return dir;
}

function readSecrets(rootDir, domain, name) {
  if (!NAME_RE.test(String(name))) throw new UsageError('The secrets name is letters, digits, "-" or "_" (the file is accounts/<domain>/.prolibu-secrets/<name>.json).');
  const dir = secretsDir(rootDir, domain);
  const file = path.join(dir, `${name}.json`);
  if (!fs.existsSync(file)) {
    throw new UsageError(`Missing accounts/${domain}/${SECRETS_DIR}/${name}.json. Ask the user to create it with the keys, e.g. { "appKey": "…", "appToken": "…" }.`);
  }
  if (real(path.dirname(real(file))) !== real(dir)) throw new UsageError('The secrets file must be directly in the account\'s .prolibu-secrets folder.');
  let tracked = false;
  try { execFileSync('git', ['-C', dir, 'ls-files', '--error-unmatch', path.basename(file)], { stdio: 'ignore' }); tracked = true; } catch { /* not tracked: good */ }
  if (tracked) throw new UsageError('The secrets file is tracked by git. Remove it from the repository and rotate the keys before using it.');
  let values;
  try { values = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new UsageError('The secrets file is not valid JSON.'); }
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new UsageError('The secrets file must be a JSON object of "key": "value".');
  for (const [k, v] of Object.entries(values)) {
    if (!KEY_RE.test(k) || typeof v !== 'string') throw new UsageError('Every entry of the secrets file is "key": "text value".');
  }
  return values;
}

// Replaces every "{{secret:<key>}}" string, at any depth.
function fill(node, values, used, missing) {
  if (Array.isArray(node)) return node.map((v) => fill(v, values, used, missing));
  if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, fill(v, values, used, missing)]));
  if (typeof node === 'string') {
    const m = PLACEHOLDER.exec(node);
    if (!m) return node;
    if (values[m[1]] === undefined || values[m[1]] === '') { missing.add(m[1]); return node; }
    used.add(m[1]);
    return values[m[1]];
  }
  return node;
}

function build({ rootDir = DEFAULT_ROOT, domain, template, name, out }) {
  if (!DOMAIN_RE.test(String(domain || ''))) throw new UsageError('A domain like dev10.prolibu.com is needed.');
  if (!fs.existsSync(path.join(rootDir, 'accounts', domain))) throw new UsageError(`No accounts/${domain}/ folder.`);
  // Nothing under accounts/ (a filled body there could be committed with the account).
  const accounts = real(path.join(rootDir, 'accounts'));
  const underAccounts = (file) => { const r = real(path.dirname(path.resolve(file))); return r === accounts || r.startsWith(accounts + path.sep); };
  if (!template || !inTemp(template) || underAccounts(template)) throw new UsageError('The template must be in a temp folder, outside accounts/.');
  if (!out || !inTemp(out) || underAccounts(out)) throw new UsageError('The output must go to a temp folder, outside accounts/.');
  let body;
  try { body = JSON.parse(fs.readFileSync(template, 'utf8')); } catch { throw new UsageError('The template is not valid JSON.'); }
  const values = readSecrets(rootDir, domain, name);
  const used = new Set();
  const missing = new Set();
  const filled = fill(body, values, used, missing);
  if (!used.size && !missing.size) throw new UsageError('The template has no "{{secret:<key>}}" placeholder.');
  if (missing.size) return { ok: false, filled: [...used], missing: [...missing], note: 'Nothing was written. Ask the user to add these keys to the secrets file.' };
  fs.writeFileSync(out, JSON.stringify(filled), { mode: 0o600 });
  return { ok: true, filled: [...used], out, nextStep: 'Send it with prolibu-api.js --data-file <out> --confirmed after the user\'s yes, then delete the file.' };
}

function main(argv, opts = {}) {
  const stdout = opts.stdout || process.stdout;
  const stderr = opts.stderr || process.stderr;
  try {
    const [domain, template, name, out, ...extra] = argv;
    if (!out || extra.length) throw new UsageError('Usage: secret-body.js <domain> <template.json> <secrets-name> <out.json>');
    const r = build({ rootDir: opts.rootDir || DEFAULT_ROOT, domain, template, name, out });
    stdout.write(`${JSON.stringify(r, null, 2)}\n`);
    return r.ok ? 0 : 1;
  } catch (err) {
    stderr.write(`${err instanceof UsageError ? '' : 'Failed: '}${err && err.message ? err.message : err}\n`);
    return 2;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { main, build, readSecrets, secretsDir, UsageError };
