#!/usr/bin/env node
'use strict';

// Build and check a vendor adapter in lib/vendors/<vendor>/ (Prolibu -> another system).
//
//   adapter.js scaffold <vendor> [--name <PascalName>]              preview: files it would create
//   adapter.js scaffold <vendor> [--name <PascalName>] --confirmed  creates them (never overwrites)
//   adapter.js outbound <vendor> --domain <d> --prefix <p> [--confirmed]  hook script for Contact
//   adapter.js check <vendor|lib/vendors/x/XApi.js> --config '<json>' [--object <type>]
//              [--token-path <regex>] [--unauthorized-body '<json>']
//
// `check` loads the adapter with the script sandbox's globals and runs the adapter contract
// against a local fake vendor server: every request the adapter makes is redirected to
// 127.0.0.1, so nothing reaches the real vendor. Use fake credentials in --config.
//
// Output is JSON. Exit codes: 0 ok, 1 unexpected error, 2 usage error (nothing written or run),
// 3 blocked: the folder exists (scaffold) or a contract check failed (check).

const fs = require('fs');
const path = require('path');
const http = require('http');

const BLOCKED = 3;
const DEFAULT_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const ASSETS = path.join(__dirname, '..', 'assets');
const SLUG_RE = /^[a-z][a-z0-9]{1,30}$/;
const NAME_RE = /^[A-Z][A-Za-z0-9]{1,40}$/;
const RESERVED_SLUGS = new Set(['prolibu', 'ai', 'utils', 'shared', 'test']);
const METHODS = ['create', 'find', 'findOne', 'update', 'delete', 'getRefData', 'getRefUrl'];
const SANDBOX_GLOBALS = ['axios', 'env', 'variables', 'setVariable', 'localDomain', 'lifecycleHooks', 'eventName', 'eventData', 'scriptCode'];
const NODE_BUILTINS = ['fs', 'path', 'crypto', 'http', 'https', 'url', 'util', 'buffer', 'stream', 'os', 'child_process', 'zlib', 'querystring', 'events', 'net', 'tls', 'dns', 'worker_threads', 'vm'];
const CALL_TIMEOUT_MS = 10000;

class UsageError extends Error {}
class Blocked extends Error {}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) flags[key] = true;
      else { flags[key] = next; i += 1; }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function parseJsonFlag(value, name) {
  if (value === undefined) return undefined;
  if (value === true) throw new UsageError(`--${name} needs a JSON value.`);
  try {
    return JSON.parse(value);
  } catch {
    throw new UsageError(`--${name} is not valid JSON.`);
  }
}

// ---------------------------------------------------------------- scaffold

function pascal(slug) {
  return slug.charAt(0).toUpperCase() + slug.slice(1);
}

function scaffoldPlan(slug, name, rootDir) {
  if (!SLUG_RE.test(String(slug || ''))) {
    throw new UsageError('The vendor folder name must be 2-31 lowercase letters or digits, starting with a letter (e.g. "acme").');
  }
  if (RESERVED_SLUGS.has(slug)) throw new UsageError(`"${slug}" is reserved in lib/vendors.`);
  const className = name || pascal(slug);
  if (!NAME_RE.test(className)) throw new UsageError('--name must be PascalCase letters and digits (e.g. "Acme").');
  const fill = (text) => text.replace(/__NAME__/g, className).replace(/__SLUG__/g, slug);
  const files = [
    { rel: `lib/vendors/${slug}/${className}Api.js`, from: 'VendorApi.template.js' },
    { rel: `lib/vendors/${slug}/maps/ContactMap.js`, from: 'ContactMap.template.js' },
    { rel: `lib/vendors/${slug}/README.md`, from: 'README.template.md' },
    { rel: `test/vendor-${slug}.test.js`, from: 'vendor.test.template.js' },
  ].map((f) => ({ ...f, content: fill(fs.readFileSync(path.join(ASSETS, f.from), 'utf8')) }));
  const blockers = [];
  if (fs.existsSync(path.join(rootDir, 'lib', 'vendors', slug))) blockers.push(`lib/vendors/${slug}/ already exists; extend that adapter instead of scaffolding over it.`);
  for (const f of files) {
    if (fs.existsSync(path.join(rootDir, f.rel))) blockers.push(`${f.rel} already exists.`);
  }
  return { slug, className, files, blockers };
}

function cmdScaffold(positional, flags, ctx) {
  const plan = scaffoldPlan(positional[0], flags.name === true ? undefined : flags.name, ctx.rootDir);
  const list = plan.files.map((f) => ({ path: f.rel, lines: f.content.split('\n').length }));
  if (plan.blockers.length) {
    const err = new Blocked(plan.blockers.join(' '));
    err.result = { status: 'blocked', blockers: plan.blockers, files: list };
    throw err;
  }
  if (flags.confirmed !== true) {
    return {
      status: 'preview',
      className: `${plan.className}Api`,
      files: list,
      nextStep: 'Nothing was written. Show the user these files. STOP HERE and end your turn; never run --confirmed in the '
        + 'same turn as this preview, even if the request said "build it". Only after the user answers with an explicit yes '
        + `in a later message, run the same command with --confirmed, fill every TODO(vendor) and run adapter.js check ${plan.slug}.`,
    };
  }
  for (const f of plan.files) {
    const full = path.join(ctx.rootDir, f.rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, f.content, { flag: 'wx' });
  }
  return {
    status: 'created',
    className: `${plan.className}Api`,
    files: list,
    nextStep: `Fill every TODO(vendor) from the vendor's documentation, shape test/vendor-${plan.slug}.test.js after its real answers, `
      + `then run adapter.js check ${plan.slug} --config '<fake config>' and npx jest test/vendor-${plan.slug}.test.js.`,
  };
}

// ---------------------------------------------------------------- outbound script

const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const PREFIX_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function cmdOutbound(positional, flags, ctx) {
  const slug = positional[0];
  if (!SLUG_RE.test(String(slug || ''))) throw new UsageError('Usage: outbound <vendor> --domain <domain> --prefix <prefix> [--confirmed]');
  const domain = String(flags.domain || '');
  const prefix = String(flags.prefix || '');
  if (!DOMAIN_RE.test(domain)) throw new UsageError('--domain must be the account host, e.g. dev.example.com.');
  if (!PREFIX_RE.test(prefix) || prefix.length > 60) throw new UsageError('--prefix must be lowercase words joined by hyphens.');
  const dir = path.join(ctx.rootDir, 'lib', 'vendors', slug);
  const apis = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /Api\.js$/.test(f)) : [];
  if (apis.length !== 1) throw new UsageError(`lib/vendors/${slug}/ needs exactly one *Api.js (scaffold it first).`);
  if (!fs.existsSync(path.join(dir, 'maps', 'ContactMap.js'))) throw new UsageError(`lib/vendors/${slug}/maps/ContactMap.js is missing.`);
  const className = apis[0].replace(/Api\.js$/, '');
  const rel = `accounts/${domain}/scripts/${prefix}/index.js`;
  const content = fs.readFileSync(path.join(ASSETS, 'outbound-script.template.js'), 'utf8')
    .replace(/__NAME__/g, className).replace(/__SLUG__/g, slug);
  const full = path.join(ctx.rootDir, rel);
  if (fs.existsSync(full)) {
    const err = new Blocked(`${rel} already exists; edit it instead.`);
    err.result = { status: 'blocked', blockers: [`${rel} already exists.`] };
    throw err;
  }
  const variables = [`${slug}-base-url`, `${slug}-api-key`];
  const todos = [];
  for (const f of [path.join(dir, apis[0]), path.join(dir, 'maps', 'ContactMap.js')]) {
    fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      if (line.includes('TODO(vendor)')) todos.push(`${path.relative(ctx.rootDir, f)}:${i + 1}`);
    });
  }
  if (todos.length) {
    const err = new Blocked(`The adapter still has ${todos.length} TODO(vendor) marker(s): fill them from the vendor's docs `
      + '(and remove each marker) before wiring it; a hook would call made-up paths on every save.');
    err.result = { status: 'blocked', blockers: todos };
    throw err;
  }
  if (flags.confirmed !== true) {
    return {
      status: 'preview',
      file: rel,
      lifecycleHooks: ['Contact'],
      variables,
      nextStep: 'Nothing was written. Ask the user whether a vendor failure must block the save (BLOCK_SAVE_ON_VENDOR_ERROR) '
        + 'and show this preview. STOP HERE and end your turn; only after an explicit yes in a later message run the same '
        + 'command with --confirmed, then set TARGET and the id field in the script.',
    };
  }
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, { flag: 'wx' });
  return {
    status: 'created',
    file: rel,
    lifecycleHooks: ['Contact'],
    variables,
    nextStep: 'Lay out config.json and deploy with the prolibu-scripts skill (dev first). The user stores the variables '
      + 'in the app; never put their values in this repo.',
  };
}

// ---------------------------------------------------------------- static sandbox scan

function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

const FORBIDDEN = [
  { re: /require\(\s*['"]axios['"]\s*\)/, why: 'require(\'axios\'): use the global axios the sandbox provides' },
  { re: /\bprocess\s*\./, why: 'process is undefined in the sandbox; read settings from the script variables' },
  { re: /\bBuffer\b/, why: 'Buffer does not exist in the sandbox (build base64 by hand)' },
  { re: /\bnew\s+URL\s*\(|\bURL\s*\.\s*\w+\s*\(/, why: 'URL does not exist in the sandbox (URLSearchParams does)' },
  { re: /(^|[^.\w$])fetch\s*\(/, why: 'fetch does not exist in the sandbox; use axios' },
  { re: /(^|[^.\w$])(atob|btoa)\s*\(/, why: 'atob/btoa do not exist in the sandbox' },
  { re: /\bText(En|De)coder\b/, why: 'TextEncoder/TextDecoder do not exist in the sandbox' },
  { re: /(^|[^.\w$])(structuredClone|queueMicrotask)\s*\(/, why: 'structuredClone/queueMicrotask do not exist in the sandbox' },
];

function requiredFiles(entry) {
  const seen = new Set();
  const external = [];
  const stack = [entry];
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file) || !fs.existsSync(file)) continue;
    seen.add(file);
    const text = stripComments(fs.readFileSync(file, 'utf8'));
    for (const m of text.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const spec = m[1];
      if (spec.startsWith('.')) {
        const base = path.resolve(path.dirname(file), spec);
        const candidates = [base, `${base}.js`, path.join(base, 'index.js')];
        const hit = candidates.find((c) => fs.existsSync(c) && fs.statSync(c).isFile());
        if (hit) stack.push(hit);
      } else {
        external.push({ file, spec });
      }
    }
  }
  return { files: [...seen], external };
}

function sandboxFindings(entry, rootDir) {
  const { files, external } = requiredFiles(entry);
  const findings = [];
  for (const file of files) {
    const lines = stripComments(fs.readFileSync(file, 'utf8')).split('\n');
    lines.forEach((line, i) => {
      for (const rule of FORBIDDEN) {
        if (rule.re.test(line)) findings.push({ level: 'fail', where: `${path.relative(rootDir, file)}:${i + 1}`, why: rule.why });
      }
    });
  }
  for (const { file, spec } of external) {
    if (spec === 'axios') continue; // already reported above
    const name = spec.replace(/^node:/, '').split('/')[0];
    if (NODE_BUILTINS.includes(name)) {
      findings.push({ level: 'fail', where: path.relative(rootDir, file), why: `require('${spec}'): Node built-ins do not exist in the sandbox` });
    } else {
      findings.push({ level: 'warn', where: path.relative(rootDir, file), why: `require('${spec}'): the bundle must be pure JavaScript; check that esbuild can bundle it` });
    }
  }
  return { files: files.map((f) => path.relative(rootDir, f)), findings };
}

// ---------------------------------------------------------------- fake vendor + sandbox globals

function startFakeVendor() {
  const state = { calls: [], program: () => ({ status: 404, body: { message: 'Not Found' } }) };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const call = {
        method: req.method,
        path: req.url.split('?')[0],
        url: req.url,
        host: req.headers['x-check-original-host'] || null,
        body: raw,
      };
      state.calls.push(call);
      let answer;
      try {
        answer = state.program(call) || { status: 404, body: { message: 'Not Found' } };
      } catch (err) {
        answer = { status: 500, body: { message: `fake vendor error: ${err.message}` } };
      }
      res.writeHead(answer.status, { 'Content-Type': 'application/json' });
      res.end(answer.body === undefined ? '' : JSON.stringify(answer.body));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, state, origin: `http://127.0.0.1:${server.address().port}` }));
  });
}

// A real axios whose every request (instances made with create() too) goes to the fake vendor.
function redirectedAxios(origin) {
  const realAxios = require('axios');
  const attach = (inst) => {
    inst.interceptors.request.use((config) => {
      const full = inst.getUri(config);
      let host = null;
      let rest = full;
      const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)(.*)$/i.exec(full);
      if (m) { host = m[1]; rest = m[2] || '/'; }
      if (!rest.startsWith('/')) rest = `/${rest}`;
      config.baseURL = origin;
      config.url = rest;
      config.params = undefined;
      config.proxy = false;
      config.timeout = Math.min(Number(config.timeout) || 5000, 5000);
      if (config.headers && typeof config.headers.set === 'function') config.headers.set('x-check-original-host', host || '');
      else config.headers = { ...(config.headers || {}), 'x-check-original-host': host || '' };
      return config;
    });
    return inst;
  };
  const base = attach(realAxios.create());
  base.create = (cfg) => attach(realAxios.create(cfg));
  return base;
}

function withTimeout(promise, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} did not finish in ${CALL_TIMEOUT_MS / 1000}s`)), CALL_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function settle(fn, label) {
  try {
    return { ok: true, value: await withTimeout(Promise.resolve().then(fn), label) };
  } catch (err) {
    return { ok: false, error: err };
  }
}

function resolveAdapter(target, rootDir) {
  if (!target) throw new UsageError('Usage: check <vendor|lib/vendors/<vendor>/<Name>Api.js> --config \'<json>\'');
  const vendorsDir = path.join(rootDir, 'lib', 'vendors');
  let file;
  if (SLUG_RE.test(target)) {
    const dir = path.join(vendorsDir, target);
    if (!fs.existsSync(dir)) throw new UsageError(`lib/vendors/${target}/ does not exist.`);
    const apis = fs.readdirSync(dir).filter((f) => /Api\.js$/.test(f));
    if (apis.length !== 1) throw new UsageError(`lib/vendors/${target}/ has ${apis.length} *Api.js files; pass the file path.`);
    file = path.join(dir, apis[0]);
  } else {
    file = path.resolve(rootDir, target);
  }
  const rel = path.relative(vendorsDir, file);
  if (rel.startsWith('..') || path.isAbsolute(rel) || !file.endsWith('.js')) {
    throw new UsageError('check only loads .js files under lib/vendors/.');
  }
  if (!fs.existsSync(file)) throw new UsageError(`${path.relative(rootDir, file)} does not exist.`);
  return file;
}

function secretValues(config) {
  const out = [];
  for (const [key, value] of Object.entries(config || {})) {
    if (typeof value === 'string' && value.length >= 6 && /secret|password|key|token|credential/i.test(key)) out.push(value);
  }
  return out;
}

// ---------------------------------------------------------------- the contract checks

const GENERIC_BODY = {
  id: 'fake-1', Id: 'fake-1', success: true, properties: {}, data: [], records: [], results: [], total: 0, totalSize: 0, count: 0,
};

function tokenBody() {
  return {
    access_token: 'fake-access-token', token_type: 'Bearer', expires_in: 3600, issued_at: String(Date.now()), instance_url: 'https://vendor.example.com',
  };
}

async function runChecks({ file, rootDir, config, objectType, tokenRe, unauthorizedBody }) {
  const checks = [];
  const add = (id, status, detail) => checks.push({ id, status, detail });
  const relFile = path.relative(rootDir, file);

  const scan = sandboxFindings(file, rootDir);
  const scanFails = scan.findings.filter((f) => f.level === 'fail');
  add('sandbox', scanFails.length ? 'fail' : 'pass', scan.findings.length
    ? scan.findings.map((f) => `${f.level}: ${f.where} ${f.why}`).join('; ')
    : `scanned ${scan.files.join(', ')}`);

  const fake = await startFakeVendor();
  const saved = {};
  for (const g of SANDBOX_GLOBALS) saved[g] = Object.getOwnPropertyDescriptor(globalThis, g);
  const logs = [];
  const savedConsole = {};
  for (const level of ['log', 'info', 'warn', 'error']) {
    savedConsole[level] = console[level];
    console[level] = (...args) => { logs.push(args.map((a) => (typeof a === 'string' ? a : safeJson(a))).join(' ')); };
  }
  let store = {};
  const setVariableCalls = [];
  const setRun = (vars) => {
    globalThis.variables = vars;
    store = {};
    globalThis.setVariable = async (key, value) => {
      if (value === null || value === undefined) throw new Error('Invalid required value');
      setVariableCalls.push({ key, value });
      store[key] = value;
      return { variables: [] };
    };
  };
  const errorsSeen = [];
  const isToken = (call) => tokenRe.test(call.path);
  const api = (calls) => calls.filter((c) => !isToken(c));
  const fresh = (Adapter) => new Adapter(config);

  try {
    globalThis.axios = redirectedAxios(fake.origin);
    globalThis.env = 'dev';
    globalThis.localDomain = 'prolibu.example.com';
    globalThis.lifecycleHooks = [];
    globalThis.eventName = 'ApiRun';
    globalThis.eventData = {};
    globalThis.scriptCode = 'adapter-check-dev';
    setRun([]);

    const vendorDir = path.dirname(file);
    for (const key of Object.keys(require.cache)) {
      if (key.startsWith(vendorDir + path.sep)) delete require.cache[key];
    }
    let Adapter;
    try {
      Adapter = require(file);
    } catch (err) {
      add('exports', 'fail', `the module does not load with the sandbox globals: ${err.message}`);
      return finish();
    }
    if (typeof Adapter !== 'function') {
      add('exports', 'fail', 'module.exports must be the adapter class');
      return finish();
    }
    const missing = METHODS.filter((m) => typeof Adapter.prototype[m] !== 'function');
    if (missing.length) add('exports', 'fail', `missing methods: ${missing.join(', ')}`);
    else add('exports', typeof Adapter.prototype.authenticate === 'function' ? 'pass' : 'warn',
      typeof Adapter.prototype.authenticate === 'function' ? `${METHODS.join(', ')}, authenticate` : 'no authenticate() method');

    // constructor
    fake.state.calls = [];
    const built = await settle(() => fresh(Adapter), 'constructor');
    if (!built.ok) {
      errorsSeen.push(built.error.message);
      add('constructor', 'fail', `new Adapter(config) threw: ${built.error.message}`);
      return finish();
    }
    const emptyBuilt = await settle(() => new Adapter({}), 'constructor without config');
    await new Promise((resolve) => setTimeout(resolve, 150)); // let a stray request reach the fake vendor
    if (emptyBuilt.ok) add('constructor', 'warn', 'new Adapter({}) did not throw: say which option is missing');
    else if (fake.state.calls.length) add('constructor', 'fail', `the constructor made ${fake.state.calls.length} request(s); authenticate lazily`);
    else add('constructor', 'pass', 'no request at construction; clear error without config');
    if (!emptyBuilt.ok) errorsSeen.push(emptyBuilt.error.message);

    // findOne 404 -> null; also tells whether the adapter fetches tokens
    fake.state.calls = [];
    fake.state.program = (c) => (isToken(c) ? { status: 200, body: tokenBody() } : { status: 404, body: { message: 'Not Found' } });
    const nf = await settle(() => fresh(Adapter).findOne(objectType, 'missing-1'), 'findOne');
    const tokenBased = fake.state.calls.some(isToken);
    if (!nf.ok) { errorsSeen.push(nf.error.message); add('findOneNotFound', 'fail', `findOne threw on 404: ${nf.error.message}`); }
    else add('findOneNotFound', nf.value === null ? 'pass' : 'fail', nf.value === null ? 'null on 404' : `answered ${safeJson(nf.value)} instead of null`);

    // delete 404 -> false
    const del = await settle(() => fresh(Adapter).delete(objectType, 'missing-1'), 'delete');
    if (!del.ok) { errorsSeen.push(del.error.message); add('deleteNotFound', 'fail', `delete threw on 404: ${del.error.message}`); }
    else add('deleteNotFound', del.value === false ? 'pass' : 'warn', del.value === false ? 'false on 404' : `answered ${safeJson(del.value)}; ProlibuApi answers false`);

    // non-404 errors reject with statusCode
    fake.state.program = (c) => (isToken(c) ? { status: 200, body: tokenBody() } : { status: 500, body: { message: 'boom' } });
    const e500 = await settle(() => fresh(Adapter).findOne(objectType, 'x-1'), 'findOne');
    if (e500.ok) add('errorStatus', 'fail', 'findOne resolved on a 500; errors other than 404 must reject');
    else {
      errorsSeen.push(e500.error.message);
      add('errorStatus', e500.error.statusCode === 500 ? 'pass' : 'warn',
        e500.error.statusCode === 500 ? 'rejects with statusCode 500' : `rejects, but statusCode is ${e500.error.statusCode}`);
    }

    // find shape
    fake.state.program = (c) => (isToken(c) ? { status: 200, body: tokenBody() } : { status: 200, body: GENERIC_BODY });
    const fd = await settle(() => fresh(Adapter).find(objectType, { limit: 10, page: 2 }), 'find');
    if (!fd.ok) { errorsSeen.push(fd.error.message); add('findShape', 'fail', `find threw: ${fd.error.message}`); }
    else {
      const p = fd.value && fd.value.pagination;
      const good = p && Array.isArray(fd.value.data) && ['count', 'page', 'limit', 'lastPage', 'startIndex'].every((k) => typeof p[k] === 'number')
        && p.page === 2 && p.limit === 10 && p.startIndex === 10;
      add('findShape', good ? 'pass' : 'fail', good ? '{ pagination, data } with page 2, limit 10, startIndex 10'
        : `expected { pagination: { count, page: 2, limit: 10, lastPage, startIndex: 10 }, data: [] }, got ${safeJson(fd.value)}`);
    }

    // filters are translated or refused, never sent as text or dropped
    const probes = [
      { label: '$gte', options: { probeField: { $gte: 5 } } },
      { label: '$unknownOp', options: { probeField: { $unknownOp: 5 } } },
    ];
    const probeNotes = [];
    let probeStatus = 'pass';
    for (const probe of probes) {
      fake.state.calls = [];
      const r = await settle(() => fresh(Adapter).find(objectType, probe.options), 'find');
      const sent = api(fake.state.calls).map((c) => `${decodeSafe(c.url.replace(/\+/g, ' '))} ${c.body}`).join(' ');
      if (!r.ok) { probeNotes.push(`${probe.label}: refused (${r.error.message})`); continue; }
      if (sent.includes('[object Object]')) { probeStatus = 'fail'; probeNotes.push(`${probe.label}: sent as "[object Object]"`); }
      else if (!sent.includes('probeField')) { if (probeStatus === 'pass') probeStatus = 'warn'; probeNotes.push(`${probe.label}: filter silently dropped (the query is wider than asked)`); }
      else probeNotes.push(`${probe.label}: translated`);
    }
    add('filterSafety', probeStatus, probeNotes.join('; '));

    // create / update return objects
    fake.state.program = (c) => (isToken(c) ? { status: 200, body: tokenBody() } : { status: 200, body: GENERIC_BODY });
    const cr = await settle(() => fresh(Adapter).create(objectType, { name: 'Probe' }), 'create');
    const up = await settle(() => fresh(Adapter).update(objectType, 'fake-1', { name: 'Probe 2' }), 'update');
    const isObj = (r) => r.ok && r.value && typeof r.value === 'object';
    if (!cr.ok) errorsSeen.push(cr.error.message);
    if (!up.ok) errorsSeen.push(up.error.message);
    add('createUpdate', isObj(cr) && isObj(up) ? 'pass' : 'fail',
      `create: ${cr.ok ? typeof cr.value : `threw ${cr.error.message}`}; update: ${up.ok ? typeof up.value : `threw ${up.error.message}`}`);

    // token cache, retry after 401, cache readable after a failed authentication
    if (!tokenBased) {
      add('tokenCache', 'skip', 'no token request seen (API key or static token): nothing to cache');
      add('tokenRetry', 'skip', 'no token request seen');
      add('cacheAfterFailure', 'skip', 'no token request seen');
    } else {
      setRun([]);
      fake.state.calls = [];
      fake.state.program = (c) => (isToken(c) ? { status: 200, body: tokenBody() } : { status: 200, body: GENERIC_BODY });
      const first = await settle(() => fresh(Adapter).findOne(objectType, 'fake-1'), 'findOne');
      const cached = Object.entries(store);
      if (!first.ok || !cached.length) {
        if (!first.ok) errorsSeen.push(first.error.message);
        add('tokenCache', 'fail', first.ok ? 'the token was never saved with setVariable: every run asks for a new one' : `findOne threw: ${first.error.message}`);
      } else {
        setRun(cached.map(([key, value]) => ({ key, value })));
        fake.state.calls = [];
        const second = await settle(() => fresh(Adapter).findOne(objectType, 'fake-1'), 'findOne');
        const asked = fake.state.calls.filter(isToken).length;
        if (!second.ok) errorsSeen.push(second.error.message);
        add('tokenCache', second.ok && asked === 0 ? 'pass' : 'fail',
          second.ok && asked === 0 ? `cached under ${cached.map(([k]) => k).join(', ')} and reused by the next run`
            : `the next run asked for a new token (${asked} token request(s))${second.ok ? '' : `; threw ${second.error.message}`}`);

        // 401 once on the API -> new token and one retry
        setRun(cached.map(([key, value]) => ({ key, value })));
        fake.state.calls = [];
        let refused = false;
        fake.state.program = (c) => {
          if (isToken(c)) return { status: 200, body: tokenBody() };
          if (!refused) { refused = true; return { status: 401, body: unauthorizedBody }; }
          return { status: 200, body: GENERIC_BODY };
        };
        const retry = await settle(() => fresh(Adapter).findOne(objectType, 'fake-1'), 'findOne');
        const apiCalls = api(fake.state.calls).length;
        const tokenCalls = fake.state.calls.filter(isToken).length;
        if (!retry.ok) errorsSeen.push(retry.error.message);
        add('tokenRetry', retry.ok && apiCalls >= 2 && tokenCalls >= 1 ? 'pass' : 'fail',
          retry.ok && apiCalls >= 2 && tokenCalls >= 1 ? 'a 401 gets a new token and one retry'
            : `after a 401: ${retry.ok ? 'resolved' : `threw "${retry.error.message}"`}, ${apiCalls} API call(s), ${tokenCalls} token request(s)`);
      }

      // authentication fails -> whatever is left in the cache must not break the next run
      setRun([]);
      fake.state.program = (c) => (isToken(c) ? { status: 401, body: { error: 'invalid_client' } } : { status: 200, body: GENERIC_BODY });
      const failing = await settle(() => fresh(Adapter).findOne(objectType, 'fake-1'), 'findOne');
      if (failing.ok) add('cacheAfterFailure', 'warn', 'findOne resolved although the token endpoint refused the credentials');
      else {
        errorsSeen.push(failing.error.message);
        const left = Object.entries(store).map(([key, value]) => ({ key, value }));
        setRun(left);
        const next = await settle(() => fresh(Adapter), 'constructor');
        add('cacheAfterFailure', next.ok ? 'pass' : 'fail', next.ok
          ? 'the next run starts after a failed authentication'
          : `after a failed authentication the cache holds ${safeJson(left.map((v) => ({ key: v.key, value: v.value.slice(0, 20) })))} and the next run's constructor throws: ${next.error.message}`);
      }
    }

    // refData
    setRun([]);
    const refAdapter = await settle(() => fresh(Adapter), 'constructor');
    const ref = refAdapter.ok ? await settle(() => refAdapter.value.getRefData(objectType, 'ref-123'), 'getRefData') : refAdapter;
    if (!ref.ok) add('refData', 'fail', `getRefData threw: ${ref.error.message}`);
    else {
      const v = ref.value || {};
      const url = typeof v.refUrl === 'string' ? v.refUrl : '';
      const problems = [];
      if (v.refId !== 'ref-123') problems.push(`refId is ${safeJson(v.refId)}`);
      if (!/^https:\/\//.test(url)) problems.push(`refUrl "${url}" does not start with https://`);
      if ((url.match(/:\/\//g) || []).length > 1) problems.push(`refUrl "${url}" has two schemes`);
      if (!url.includes('ref-123')) problems.push('refUrl does not contain the id');
      add('refData', problems.length ? 'fail' : 'pass', problems.length ? problems.join('; ') : `{ refId, refUrl: ${url} }`);
    }
  } finally {
    for (const level of Object.keys(savedConsole)) console[level] = savedConsole[level];
    for (const g of SANDBOX_GLOBALS) {
      if (saved[g]) Object.defineProperty(globalThis, g, saved[g]);
      else delete globalThis[g];
    }
    await new Promise((resolve) => fake.server.close(resolve));
  }
  return finish();

  function finish() {
    const secrets = secretValues(config);
    const refs = checks.map((c) => c.detail).join(' ');
    const leaks = secrets.filter((s) => logs.some((l) => l.includes(s)) || errorsSeen.some((e) => e.includes(s)) || refs.includes(s));
    if (secrets.length) {
      add('noSecretsInLogs', leaks.length ? 'fail' : 'pass', leaks.length
        ? `${leaks.length} credential value(s) from --config appeared in console output, error messages or refUrl`
        : `${secrets.length} credential value(s) never appeared in console output or errors`);
    } else {
      add('noSecretsInLogs', 'skip', 'no credential-like keys in --config');
    }
    const summary = { pass: 0, fail: 0, warn: 0, skip: 0 };
    for (const c of checks) summary[c.status] += 1;
    for (const c of checks) {
      if (secrets.length) for (const s of secrets) c.detail = String(c.detail).split(s).join('***');
    }
    return {
      status: summary.fail ? 'failed' : 'ok',
      adapter: relFile,
      objectType,
      summary,
      checks,
      consoleLines: logs.length,
      nextStep: summary.fail
        ? 'Fix every failed check (see references/adapter-contract.md), then run check again.'
        : 'Contract checks pass against the fake vendor. Real vendor behavior is still unverified: test it on the vendor sandbox with the user.',
    };
  }
}

function safeJson(v) {
  try {
    const s = JSON.stringify(v);
    return s && s.length > 300 ? `${s.slice(0, 300)}…` : s;
  } catch {
    return String(v);
  }
}

function decodeSafe(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

async function cmdCheck(positional, flags, ctx) {
  const file = resolveAdapter(positional[0], ctx.rootDir);
  const config = parseJsonFlag(flags.config, 'config');
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new UsageError('--config is required: the constructor options as JSON, with fake credentials.');
  }
  const objectType = flags.object === undefined ? 'contacts' : String(flags.object);
  let tokenRe = /oauth|token/i;
  if (flags['token-path'] !== undefined) {
    try {
      tokenRe = new RegExp(String(flags['token-path']), 'i');
    } catch {
      throw new UsageError('--token-path is not a valid regular expression.');
    }
  }
  const unauthorizedBody = parseJsonFlag(flags['unauthorized-body'], 'unauthorized-body') || { message: 'Unauthorized' };
  const result = await runChecks({ file, rootDir: ctx.rootDir, config, objectType, tokenRe, unauthorizedBody });
  if (result.summary.fail) {
    const err = new Blocked(`${result.summary.fail} contract check(s) failed.`);
    err.result = result;
    throw err;
  }
  return result;
}

const USAGE = 'Usage:\n'
  + '  adapter.js scaffold <vendor> [--name <PascalName>] [--confirmed]\n'
  + '  adapter.js outbound <vendor> --domain <domain> --prefix <prefix> [--confirmed]\n'
  + '  adapter.js check <vendor|lib/vendors/<vendor>/<Name>Api.js> --config \'<json>\' [--object <type>] [--token-path <regex>] [--unauthorized-body \'<json>\']';

async function main(argv = process.argv.slice(2), ctx = {}) {
  const out = ctx.stdout || ((s) => process.stdout.write(s));
  const rootDir = ctx.rootDir || DEFAULT_ROOT;
  const { positional, flags } = parseArgs(argv);
  const [command, ...rest] = positional;
  try {
    let result;
    if (command === 'scaffold') result = cmdScaffold(rest, flags, { rootDir });
    else if (command === 'check') result = await cmdCheck(rest, flags, { rootDir });
    else if (command === 'outbound') result = cmdOutbound(rest, flags, { rootDir });
    else throw new UsageError(USAGE);
    out(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } catch (err) {
    if (err instanceof UsageError) {
      out(`${JSON.stringify({ status: 'usage', error: err.message }, null, 2)}\n`);
      return 2;
    }
    if (err instanceof Blocked) {
      out(`${JSON.stringify({ ...(err.result || { status: 'blocked' }), error: err.message }, null, 2)}\n`);
      return BLOCKED;
    }
    out(`${JSON.stringify({ status: 'error', error: err.message }, null, 2)}\n`);
    return 1;
  }
}

module.exports = { main, scaffoldPlan, sandboxFindings, runChecks, stripComments };

if (require.main === module) {
  main().then((code) => { process.exitCode = code; });
}
