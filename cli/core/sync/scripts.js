// Scripts: accounts/<domain>/scripts/<prefix>/ ↔ the Script records <prefix> (production copy)
// and <prefix>-dev (development copy). Push mirrors ./prolibu script sync (bundle index.js with
// esbuild, replace variables, lifecycle hooks, readme, git and code). Pull writes what the
// platform holds: config.json, README.md and dist/bundle.js; index.js is created only when
// the folder has none, from the bundled code, because the platform keeps no sources.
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
  for (const [name, local] of localScripts(ctx)) rows.set(name, { name, local, prod: null, dev: null });
  const notes = [];
  if (ctx.apiKey) {
    for (const s of await listRemote(ctx)) {
      if (!s.scriptCode) continue;
      const { prefix, env } = c.splitCode(s.scriptCode);
      if (!rows.has(prefix)) rows.set(prefix, { name: prefix, local: null, prod: null, dev: null });
      rows.get(prefix)[env] = remoteView(s);
    }
  } else {
    notes.push('No API key: only the local folder is shown.');
  }
  return { rows: [...rows.values()].sort(c.byName), notes };
}

async function pushOne(ctx, prefix, env, log) {
  const folder = path.join(scriptsDir(ctx), prefix);
  const code = c.codeFor(prefix, env);
  const entry = path.join(folder, 'index.js');
  if (!fs.existsSync(entry)) throw new Error('no index.js in the folder');
  const configPath = path.join(folder, 'config.json');
  const config = c.readJson(configPath, {}) || {};
  const readmePath = path.join(folder, 'README.md');
  if (fs.existsSync(readmePath)) {
    config.readme = fs.readFileSync(readmePath, 'utf8');
    c.writeJson(configPath, config);
  }
  const settings = c.readJson(path.join(folder, 'settings.json'), {}) || {};
  const distPath = path.join(folder, 'dist', 'bundle.js');
  fs.mkdirSync(path.dirname(distPath), { recursive: true });
  const esbuild = require('esbuild');
  const buildOptions = { entryPoints: [entry], outfile: distPath, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' };
  if (env === 'prod' && settings.minifyProductionCode) buildOptions.minify = true;
  if (settings.removeComments) {
    buildOptions.minifySyntax = true;
    buildOptions.legalComments = 'none';
  }
  try {
    await esbuild.build(buildOptions);
  } catch (err) {
    throw new Error(`build failed: ${(err.errors && err.errors[0] && err.errors[0].text) || err.message}`);
  }
  const bundled = fs.readFileSync(distPath, 'utf8');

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

async function pullOne(ctx, prefix, env, log) {
  const code = c.codeFor(prefix, env);
  const s = await c.getOrNull(ctx, `/v2/script/${encodeURIComponent(code)}?select=${encodeURIComponent(PULL_SELECT)}`);
  if (!s) throw new Error(`${code} is not on the platform`);
  const folder = path.join(scriptsDir(ctx), prefix);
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
    if (!fs.existsSync(settingsPath)) c.writeJson(settingsPath, { minifyProductionCode: false, removeComments: true });
    log(`  ${prefix}/index.js created from the bundled code on the platform (it keeps no sources)`);
  }
  return code;
}

async function push(ctx, { names, env = 'prod', log }) {
  const list = names && names.length ? names : [...localScripts(ctx).keys()];
  log(`Pushing ${list.length} script(s) to ${ctx.domain} as ${c.envLabel(env)} copies`);
  return c.runEach(list, log, (n) => pushOne(ctx, n, env, log), 'pushed');
}

async function pull(ctx, { names, env = 'prod', log }) {
  let list = names && names.length ? names : null;
  if (!list) {
    list = (await listRemote(ctx)).map((s) => c.splitCode(s.scriptCode || '')).filter((x) => x.prefix && x.env === env).map((x) => x.prefix);
  }
  log(`Pulling ${list.length} script(s) from ${ctx.domain} (${c.envLabel(env)} copies)`);
  return c.runEach(list, log, (n) => pullOne(ctx, n, env, log), 'pulled');
}

module.exports = { compare, push, pull, pushOne, pullOne, localScripts };
