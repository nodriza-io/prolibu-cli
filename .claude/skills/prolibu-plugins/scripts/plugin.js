#!/usr/bin/env node
'use strict';

// Guarded wrapper around `./prolibu plugin create|prod` (see ../SKILL.md).
//
//   plugin.js status          <domain> <prefix>
//   plugin.js preview-create  <domain> <prefix> '{"description": "..."}'      writes nothing
//   plugin.js create          <domain> <prefix> '<json>' --version <v> --confirmed
//   plugin.js preview-publish <domain> <prefix>        builds dist/ locally; writes nothing on the server
//   plugin.js publish         <domain> <prefix> --version <v> --confirmed [--go-live]
//
// Why a wrapper: the CLI prompts when a flag is missing or the folder exists (an agent hangs),
// prints [DONE] even when an upload failed, and the server deletes the published bundle
// BEFORE it validates a new package, so a bad publish takes the live plugin down.
// Exit codes: 0 ok, 1 API or CLI error, 2 usage error (nothing sent), 3 blocked (nothing written).

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { createClient, UsageError, DEFAULT_ROOT } = require('../../_shared/prolibu-api');

const BLOCKED = 3;
// Keeps the code usable as a JS global, a folder name and a URL segment, and leaves room for
// the `-dev` and `-plugin` suffixes.
const PREFIX_RE = /^[a-z0-9][a-z0-9-]{1,49}$/;
const DOC_FIELDS = ['_id', 'pluginCode', 'pluginName', 'active', 'version', 'package', 'icon', 'updatedAt'];

const STOP = 'Show this to the user. STOP HERE and end your turn; never write in the same turn as this preview. '
  + 'Only after the user answers with an explicit yes in a later message, run ';

class Blocked extends Error {}

function validatePrefix(prefix) {
  return typeof prefix === 'string' && PREFIX_RE.test(prefix);
}

function refId(value) {
  if (value && typeof value === 'object') return value._id || null;
  return value || null;
}

function pickDoc(doc) {
  if (!doc) return null;
  const out = {};
  for (const k of DOC_FIELDS) if (doc[k] !== undefined) out[k] = k === 'package' || k === 'icon' ? refId(doc[k]) : doc[k];
  out.hasOptionsSchema = Boolean(doc.optionsSchema);
  return out;
}

function hash(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12);
}

async function getDoc(client, code) {
  const res = await client.request('GET', `/v2/plugin/${encodeURIComponent(code)}`);
  if (res.status === 404) return null;
  if (!res.ok) {
    const body = res.body && typeof res.body === 'object' ? res.body : { error: res.body };
    throw new Error(`GET /v2/plugin/${code} answered ${res.status}: ${body.error || body.message || 'no message'}`);
  }
  return res.body;
}

function pluginDir(rootDir, domain, prefix) {
  return path.join(rootDir, 'accounts', domain, 'plugins', prefix);
}

function readLocal(rootDir, domain, prefix) {
  const dir = pluginDir(rootDir, domain, prefix);
  const exists = fs.existsSync(dir) && fs.readdirSync(dir).length > 0;
  const bundlePath = path.join(dir, 'dist', `${prefix}.js`);
  let version = null;
  try {
    version = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version || '1.0.0';
  } catch { /* no package.json */ }
  return { dir, exists, bundlePath, hasBundle: fs.existsSync(bundlePath), version };
}

function readInput(arg) {
  let input;
  try {
    input = JSON.parse(String(arg || ''));
  } catch {
    throw new UsageError('Pass the input as inline JSON: \'{"description": "..."}\'.');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new UsageError('The input must be a JSON object.');
  if (typeof input.description !== 'string' || !input.description.trim() || input.description.length > 500) {
    throw new UsageError('"description" is required: a string of 1 to 500 characters.');
  }
  return { description: input.description.trim() };
}

function parseCli(argv) {
  const flags = { confirmed: false, goLive: false };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--confirmed') flags.confirmed = true;
    else if (arg === '--go-live') flags.goLive = true;
    else if (arg === '--version' || arg === '--profile') {
      if (i + 1 >= argv.length) throw new UsageError(`Missing value for ${arg}.`);
      i += 1;
      flags[arg.slice(2)] = argv[i];
    } else if (arg.startsWith('--')) throw new UsageError(`Unknown flag ${arg}.`);
    else rest.push(arg);
  }
  const [command, domain, prefix, ...more] = rest;
  return { command, domain, prefix, more, flags };
}

function needWrite(flags) {
  if (!flags.version) throw new UsageError('Missing --version: run the preview first and pass its version.');
  if (!flags.confirmed) throw new UsageError('Refusing to write without --confirmed. Show the user the preview and ask first.');
}

async function previewCreate(client, ctx, prefix, input) {
  const local = readLocal(ctx.rootDir, client.domain, prefix);
  const [dev, prod] = await Promise.all([getDoc(client, `${prefix}-dev`), getDoc(client, prefix)]);
  const blockers = [];
  if (local.exists) blockers.push(`The folder ${path.relative(ctx.rootDir, local.dir)} is not empty: the CLI would stop to ask whether to delete it.`);
  if (dev) blockers.push(`Plugin '${prefix}-dev' already exists on ${client.domain}.`);
  if (prod) blockers.push(`Plugin '${prefix}' already exists on ${client.domain}.`);
  if (!fs.existsSync(path.join(ctx.rootDir, 'accounts', client.domain, '.git'))) {
    blockers.push(`accounts/${client.domain} has no git repo: the CLI would stop to ask for a repository URL. Set up the account repo first (prolibu-account-setup).`);
  }
  return {
    ok: blockers.length === 0,
    blockers,
    creates: [`${prefix}-dev`, prefix],
    description: input.description,
    note: 'Both records are created and then turned off, so nothing empty shows in the editor library. '
      + 'Only the prod code ever receives a bundle; dev work happens in the local Plugin Studio.',
    nextStep: blockers.length ? 'Tell the user what blocks the creation.' : `${STOP}create with this version and --confirmed.`,
    version: hash({ prefix, input, local: local.exists, dev: dev && dev.updatedAt, prod: prod && prod.updatedAt }),
  };
}

async function create(client, ctx, prefix, input, flags) {
  needWrite(flags);
  const preview = await previewCreate(client, ctx, prefix, input);
  if (preview.version !== flags.version) throw new Blocked('Something changed since the preview. Run preview-create again.');
  if (preview.blockers.length) throw new Blocked(preview.blockers.join(' '));
  // One argument with '=': minimist then keeps the whole text as the value, so a description
  // can never be read as another flag (the CLI passes --repo to a shell).
  const args = ['plugin', 'create', '--domain', client.domain, '--prefix', prefix, `--description=${input.description}`, '--no-git'];
  const result = await ctx.runCli(args);
  const created = await Promise.all([getDoc(client, `${prefix}-dev`), getDoc(client, prefix)]);
  const missing = preview.creates.filter((_, i) => !created[i]);
  if (result.code !== 0 || missing.length) {
    throw new Error(`plugin create did not finish (exit ${result.code}); missing on the server: ${missing.join(', ') || 'none'}.`);
  }
  // The CLI creates both records active and empty; they would show in the editor library and render nothing.
  for (const code of preview.creates) {
    const res = await client.request('PATCH', `/v2/plugin/${encodeURIComponent(code)}`, { data: { active: false }, confirmed: true });
    if (!res.ok) throw new Error(`Created, but could not turn '${code}' off (${res.status}). Turn it off in the app.`);
  }
  const final = [];
  for (const code of preview.creates) final.push(await getDoc(client, code));
  return { created: final.map(pickDoc), folder: path.relative(ctx.rootDir, pluginDir(ctx.rootDir, client.domain, prefix)) };
}

function bundleProblems(prefix, bundlePath) {
  const text = fs.readFileSync(bundlePath, 'utf8');
  const ids = [...text.matchAll(/containerId\s*:\s*["']([^"']+)["']/g)].map((m) => m[1]);
  if (!ids.length) return [];
  if (ids.some((id) => id === `${prefix}-plugin` || id === prefix)) return [];
  return [`No containerId in the bundle is '${prefix}-plugin' or '${prefix}' (found ${ids.join(', ')}): the plugin would show in the editor and stay blank in published proposals.`];
}

async function previewPublish(client, ctx, prefix) {
  const before = readLocal(ctx.rootDir, client.domain, prefix);
  if (!before.exists) throw new Blocked(`No local plugin at ${path.relative(ctx.rootDir, before.dir)}. Create it first.`);
  await ctx.build(before.dir);
  const local = readLocal(ctx.rootDir, client.domain, prefix);
  const prod = await getDoc(client, prefix);
  const blockers = [];
  let bundleSha = null;
  if (!local.hasBundle) {
    blockers.push(`dist/${prefix}.js is missing after the build: the server rejects the package and deletes the published bundle first.`);
  } else {
    bundleSha = crypto.createHash('sha256').update(fs.readFileSync(local.bundlePath)).digest('hex');
    blockers.push(...bundleProblems(prefix, local.bundlePath));
  }
  const live = pickDoc(prod);
  const goesLive = !prod || prod.active === false || !refId(prod.package);
  return {
    ok: blockers.length === 0,
    blockers,
    target: prefix,
    bundle: local.hasBundle ? `dist/${prefix}.js` : null,
    fields: { version: [live ? live.version : null, local.version], package: [live ? live.package : null, 'new upload'] },
    goesLive,
    warning: 'Plugin bundles and packages are served without a session to anyone with the URL. Never put keys or private data in them.',
    nextStep: blockers.length
      ? 'Tell the user what blocks the publish.'
      : `${STOP}publish with this version and --confirmed${goesLive ? ', plus --go-live only if the user agreed to turn the plugin on for the account' : ''}.`,
    version: hash({ prefix, bundleSha, localVersion: local.version, prod: prod && prod.updatedAt }),
    bundleSha,
  };
}

// The public bundle, fetched without a session like a proposal viewer does. The server may keep
// the package's file id on a re-upload, so comparing the served bytes is the only real proof.
async function liveBundleSha(ctx, domain, createdBy, code) {
  if (!/^[a-f0-9]{24}$/i.test(String(createdBy || ''))) return null;
  const url = `https://${domain}/plugins/${createdBy}/public/plugins/${code}/${code}.js?v=${Date.now()}`;
  try {
    const res = await ctx.fetchImpl(url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(30000) });
    if (res.status !== 200) return null;
    const bytes = res.arrayBuffer ? Buffer.from(await res.arrayBuffer()) : Buffer.from(await res.text());
    return crypto.createHash('sha256').update(bytes).digest('hex');
  } catch {
    return null;
  }
}

async function publish(client, ctx, prefix, flags) {
  needWrite(flags);
  const preview = await previewPublish(client, ctx, prefix);
  if (preview.version !== flags.version) throw new Blocked('The plugin or the local build changed since the preview. Run preview-publish again.');
  if (preview.blockers.length) throw new Blocked(preview.blockers.join(' '));
  if (preview.goesLive && !flags.goLive) {
    throw new UsageError('The prod plugin is inactive or new, and publishing turns it on for the account. Ask the user, then add --go-live.');
  }
  const result = await ctx.runCli(['plugin', 'prod', '--domain', client.domain, '--prefix', prefix]);
  const after = await getDoc(client, prefix);
  const problems = [];
  if (result.code !== 0) problems.push(`the CLI exited ${result.code}`);
  // The CLI prints "Failed to update <field>" and carries on; surface each one.
  const failed = String(result.output || '').split('\n').filter((l) => /Failed to|\u274c|\[ERROR\]/.test(l)).slice(0, 10);
  problems.push(...failed.map((l) => `CLI: ${l.trim()}`));
  if (!after) problems.push('the plugin is not on the server');
  else {
    const served = await liveBundleSha(ctx, client.domain, refId(after.createdBy), prefix);
    if (served !== preview.bundleSha) problems.push('the public bundle is not the one just built (the package did not land)');
    if (after.version !== preview.fields.version[1]) problems.push(`version is ${after.version}, expected ${preview.fields.version[1]}`);
    if (after.active !== true) problems.push('the plugin is not active');
  }
  if (problems.length) throw new Error(`Publish did not land: ${problems.join('; ')}. Check the plugin in the app before retrying.`);
  return { published: { ...pickDoc(after), bundleMatchesBuild: true } };
}

async function status(client, ctx, prefix) {
  const local = readLocal(ctx.rootDir, client.domain, prefix);
  const [dev, prod] = await Promise.all([getDoc(client, `${prefix}-dev`), getDoc(client, prefix)]);
  return {
    prefix,
    local: { exists: local.exists, hasBundle: local.hasBundle, version: local.version },
    dev: pickDoc(dev),
    prod: pickDoc(prod),
  };
}

function defaultRunCli(rootDir) {
  return (args) => new Promise((resolve) => {
    const child = spawn(path.join(rootDir, 'prolibu'), args, { cwd: rootDir, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    child.on('close', (code) => resolve({ code, output: output.slice(-4000) }));
    child.on('error', (e) => resolve({ code: 1, output: e.message }));
  });
}

function defaultBuild(dir) {
  return new Promise((resolve, reject) => {
    const child = spawn('npx', ['vite', 'build'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`vite build failed:\n${output.slice(-2000)}`))));
    child.on('error', reject);
  });
}

const COMMANDS = {
  status: (c, ctx, p) => status(c, ctx, p),
  'preview-create': (c, ctx, p, more) => previewCreate(c, ctx, p, readInput(more[0])),
  create: (c, ctx, p, more, flags) => create(c, ctx, p, readInput(more[0]), flags),
  'preview-publish': (c, ctx, p) => previewPublish(c, ctx, p),
  publish: (c, ctx, p, more, flags) => publish(c, ctx, p, flags),
};

async function main(argv, opts = {}) {
  const rootDir = opts.rootDir || DEFAULT_ROOT;
  const stdout = opts.stdout || process.stdout;
  const stderr = opts.stderr || process.stderr;
  let client;
  const hide = (text) => (client ? client.redact(text) : String(text));
  try {
    const { command, domain, prefix, more, flags } = parseCli(argv);
    const handler = COMMANDS[command];
    if (!handler || !domain || !prefix) {
      throw new UsageError('Usage: plugin.js <status|preview-create|create|preview-publish|publish> <domain> <prefix> … (see the header of this file)');
    }
    if (flags.profile && (command === 'create' || command === 'publish')) {
      throw new UsageError('--profile is not supported for create/publish: the CLI always writes with accounts/<domain>/profile.json.');
    }
    if (!validatePrefix(prefix)) {
      throw new UsageError('Invalid prefix: use 2 to 50 lowercase letters, digits and hyphens, starting with a letter or digit.');
    }
    client = createClient({ domain, rootDir, profile: flags.profile, fetchImpl: opts.fetchImpl, stderr });
    const ctx = {
      rootDir,
      runCli: opts.runCli || defaultRunCli(rootDir),
      build: opts.build || defaultBuild,
      fetchImpl: opts.fetchImpl || globalThis.fetch,
    };
    const result = await handler(client, ctx, prefix, more, flags);
    stdout.write(`${hide(JSON.stringify(result, null, 2))}\n`);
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

module.exports = { main, previewCreate, previewPublish, validatePrefix };
