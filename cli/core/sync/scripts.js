// Scripts: accounts/<domain>/scripts/<name>/ ↔ the Script record whose scriptCode is <name>.
// One folder, one record: to keep a copy for testing, clone the folder under another name.
// Push mirrors ./prolibu script sync (bundle index.js with esbuild, replace variables, lifecycle
// hooks, readme, git and code). Pull writes what the platform holds: config.json, README.md and
// dist/bundle.js; index.js is created only when the folder has none, from the bundled code,
// because the platform keeps no sources.
const fs = require('fs');
const path = require('path');
const c = require('./common');

const SELECT = 'scriptCode scriptName active lifecycleHooks variables readme updatedAt';
const PULL_SELECT = `${SELECT} git code`;

function scriptsDir(ctx) {
  return path.join(ctx.rootDir, 'accounts', ctx.domain, 'scripts');
}

function localScripts(ctx) {
  const dir = scriptsDir(ctx);
  const out = new Map();
  for (const name of c.subDirs(dir)) {
    const folder = path.join(dir, name);
    const config = c.readJson(path.join(folder, 'config.json'), {}) || {};
    const hooks = Array.isArray(config.lifecycleHooks) ? config.lifecycleHooks : [];
    const hasIndex = fs.existsSync(path.join(folder, 'index.js'));
    const hasBundle = fs.existsSync(path.join(folder, 'dist', 'bundle.js'));
    out.set(name, {
      hasIndex, hasBundle, hooks,
      detail: [hasIndex ? 'index.js' : 'no index.js', hooks.length ? `hooks: ${hooks.join(', ')}` : null].filter(Boolean).join(' · '),
    });
  }
  return out;
}

function remoteView(s) {
  const hooks = Array.isArray(s.lifecycleHooks) ? s.lifecycleHooks : [];
  return {
    code: s.scriptCode, name: s.scriptName || null, active: s.active !== false, updatedAt: s.updatedAt || null,
    detail: [s.active === false ? 'inactive' : 'active', hooks.length ? `hooks: ${hooks.join(', ')}` : null].filter(Boolean).join(' · '),
  };
}

async function listRemote(ctx) {
  const data = await c.get(ctx, `/v2/script?limit=500&select=${encodeURIComponent(SELECT)}`);
  return Array.isArray(data.data) ? data.data : [];
}

async function compare(ctx) {
  const rows = new Map();
  for (const [name, local] of localScripts(ctx)) rows.set(name, { name, local, remote: null });
  const notes = [];
  if (ctx.apiKey) {
    for (const s of await listRemote(ctx)) {
      if (!s.scriptCode) continue;
      const name = s.scriptCode;
      if (!rows.has(name)) rows.set(name, { name, local: null, remote: null });
      rows.get(name).remote = remoteView(s);
    }
  } else {
    notes.push('No API key: only the local folder is shown.');
  }
  return { rows: [...rows.values()].sort(c.byName), notes };
}

// The code Push uploads: index.js and what it requires, bundled by esbuild into dist/bundle.js.
// With write: false the same text comes back and dist/ is left alone: the Run panel builds this
// way to tell whether the account already has the folder's code. A failed build carries where
// it failed (err.location: file, line, column, lineText).
async function buildBundle(folder, { write = true } = {}) {
  const entry = path.join(folder, 'index.js');
  if (!fs.existsSync(entry)) throw new Error('no index.js in the folder');
  const settings = c.readJson(path.join(folder, 'settings.json'), {}) || {};
  const distPath = path.join(folder, 'dist', 'bundle.js');
  if (write) fs.mkdirSync(path.dirname(distPath), { recursive: true });
  const esbuild = require('esbuild');
  const buildOptions = { entryPoints: [entry], outfile: distPath, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent', write };
  if (settings.minify) buildOptions.minify = true;
  if (settings.removeComments) {
    buildOptions.minifySyntax = true;
    buildOptions.legalComments = 'none';
  }
  let result;
  try {
    result = await esbuild.build(buildOptions);
  } catch (err) {
    const first = err.errors && err.errors[0];
    const failed = new Error(`build failed: ${(first && first.text) || err.message}`);
    if (first && first.location) {
      const { file, line, column, lineText } = first.location;
      // esbuild names files by their real path, relative to the working folder.
      failed.location = { file: path.relative(fs.realpathSync(folder), path.resolve(file)).split(path.sep).join('/'), line, column, lineText };
    }
    throw failed;
  }
  return write ? fs.readFileSync(distPath, 'utf8') : result.outputFiles[0].text;
}

async function pushOne(ctx, name, log) {
  const folder = path.join(scriptsDir(ctx), name);
  const code = name;
  const entry = path.join(folder, 'index.js');
  if (!fs.existsSync(entry)) throw new Error('no index.js in the folder');
  const configPath = path.join(folder, 'config.json');
  const config = c.readJson(configPath, {}) || {};
  const readmePath = path.join(folder, 'README.md');
  if (fs.existsSync(readmePath)) {
    config.readme = fs.readFileSync(readmePath, 'utf8');
    c.writeJson(configPath, config);
  }
  const bundled = await buildBundle(folder);

  const existing = await c.getOrNull(ctx, `/v2/script/${encodeURIComponent(code)}?select=_id%20scriptCode`);
  if (!existing) {
    await c.post(ctx, '/v2/script', {
      scriptCode: code, scriptName: code, code: '// Script will be synced from local files', active: true, readme: config.readme || '', variables: [], lifecycleHooks: [],
    });
    log(`  created ${code} on the platform`);
  }
  const put = (field, value) => c.patch(ctx, `/v2/script/${encodeURIComponent(code)}`, { [field]: value });
  if (config.variables) await put('variables', config.variables);
  if (config.lifecycleHooks) await put('lifecycleHooks', config.lifecycleHooks);
  if (config.readme !== undefined) await put('readme', config.readme);
  if (config.git && config.git.repositoryUrl) await put('git', { repositoryUrl: config.git.repositoryUrl });
  await put('code', bundled);
  return code;
}

async function pullOne(ctx, name, log) {
  const code = name;
  const s = await c.getOrNull(ctx, `/v2/script/${encodeURIComponent(code)}?select=${encodeURIComponent(PULL_SELECT)}`);
  if (!s) throw new Error(`${code} is not on the platform`);
  const folder = path.join(scriptsDir(ctx), name);
  fs.mkdirSync(folder, { recursive: true });
  const configPath = path.join(folder, 'config.json');
  const config = c.readJson(configPath, {}) || {};
  if (Array.isArray(s.variables)) config.variables = s.variables;
  if (Array.isArray(s.lifecycleHooks)) config.lifecycleHooks = s.lifecycleHooks;
  config.readme = s.readme || '';
  if (s.git && s.git.repositoryUrl) config.git = { repositoryUrl: s.git.repositoryUrl };
  c.writeJson(configPath, config);
  fs.writeFileSync(path.join(folder, 'README.md'), s.readme || '');
  fs.mkdirSync(path.join(folder, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'dist', 'bundle.js'), s.code || '');
  const entry = path.join(folder, 'index.js');
  if (!fs.existsSync(entry)) {
    fs.writeFileSync(entry, s.code || '');
    const settingsPath = path.join(folder, 'settings.json');
    if (!fs.existsSync(settingsPath)) c.writeJson(settingsPath, { minify: false, removeComments: true });
    log(`  ${name}/index.js created from the bundled code on the platform (it keeps no sources)`);
  }
  return code;
}

async function push(ctx, { names, log }) {
  const list = names && names.length ? names : [...localScripts(ctx).keys()];
  log(`Pushing ${list.length} script(s) to ${ctx.domain}`);
  return c.runEach(list, log, (n) => pushOne(ctx, n, log), 'pushed');
}

async function pull(ctx, { names, log }) {
  let list = names && names.length ? names : null;
  if (!list) list = (await listRemote(ctx)).map((s) => s.scriptCode).filter(Boolean);
  log(`Pulling ${list.length} script(s) from ${ctx.domain}`);
  return c.runEach(list, log, (n) => pullOne(ctx, n, log), 'pulled');
}

async function deleteRemote(ctx, name) {
  try { await c.del(ctx, `/v2/script/${encodeURIComponent(name)}`); } catch (err) { if (err.status !== 404) throw err; }
}

module.exports = { compare, push, pull, pushOne, pullOne, deleteRemote, localScripts, buildBundle };
