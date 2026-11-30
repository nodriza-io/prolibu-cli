// Sites: accounts/<domain>/sites/<prefix>/public/ ↔ the Site records <prefix> (production) and
// <prefix>-dev (development). Push mirrors ./prolibu site sync (metadata, then public/ zipped
// as the package). Pull downloads the published package and writes it into public/.
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const FormData = require('form-data');
const c = require('./common');
const { extractZip } = require('./zip');
const { zipSite } = require('../../builders/siteBuilder');

const SELECT = 'siteCode siteName siteType active package updatedAt';

function sitesDir(ctx) {
  return path.join(ctx.rootDir, 'accounts', ctx.domain, 'sites');
}

function localSites(ctx) {
  const dir = sitesDir(ctx);
  const out = new Map();
  for (const name of c.subDirs(dir)) {
    const folder = path.join(dir, name);
    const config = c.readJson(path.join(folder, 'config.json'), {}) || {};
    const hasPublic = fs.existsSync(path.join(folder, 'public'));
    const hasBuild = fs.existsSync(path.join(folder, 'package.json'));
    out.set(name, {
      siteType: config.siteType || 'Static', hasPublic, hasBuild,
      detail: [config.siteType || 'Static', hasPublic ? 'public/' : 'no public/', hasBuild ? 'build tool' : null].filter(Boolean).join(' · '),
    });
  }
  return out;
}

function remoteView(s) {
  return {
    code: s.siteCode, name: s.siteName || null, active: s.active !== false, published: Boolean(s.package), siteType: s.siteType || 'Static', updatedAt: s.updatedAt || null,
    detail: [s.siteType || 'Static', s.active === false ? 'inactive' : 'active', s.package ? 'published' : 'no package'].join(' · '),
  };
}

async function listRemote(ctx) {
  const data = await c.get(ctx, `/v2/site?limit=500&select=${encodeURIComponent(SELECT)}`);
  return Array.isArray(data.data) ? data.data : [];
}

async function compare(ctx) {
  const rows = new Map();
  for (const [name, local] of localSites(ctx)) rows.set(name, { name, local, prod: null, dev: null });
  const notes = [];
  if (ctx.apiKey) {
    for (const s of await listRemote(ctx)) {
      if (!s.siteCode) continue;
      const { prefix, env } = c.splitCode(s.siteCode);
      if (!rows.has(prefix)) rows.set(prefix, { name: prefix, local: null, prod: null, dev: null });
      rows.get(prefix)[env] = remoteView(s);
    }
  } else {
    notes.push('No API key: only the local folder is shown.');
  }
  return { rows: [...rows.values()].sort(c.byName), notes };
}

async function pushOne(ctx, prefix, env, log) {
  const folder = path.join(sitesDir(ctx), prefix);
  const publicDir = path.join(folder, 'public');
  if (!fs.existsSync(publicDir)) throw new Error('no public/ folder (build-tool sites are published with ./prolibu site prod)');
  const code = c.codeFor(prefix, env);
  const configPath = path.join(folder, 'config.json');
  const config = c.readJson(configPath, {}) || {};
  const siteType = config.siteType || 'Static';
  const existing = await c.getOrNull(ctx, `/v2/site/${encodeURIComponent(code)}?select=_id%20siteCode`);
  if (!existing) {
    await c.post(ctx, '/v2/site', { siteCode: code, siteName: `${prefix} - ${env === 'dev' ? 'Dev' : 'Prod'}`, siteType, active: true });
    log(`  created ${code} on the platform`);
  }
  const readmePath = path.join(folder, 'README.md');
  if (fs.existsSync(readmePath)) {
    config.readme = fs.readFileSync(readmePath, 'utf8');
    c.writeJson(configPath, config);
  }
  const put = (field, value) => c.patch(ctx, `/v2/site/${encodeURIComponent(code)}`, { [field]: value });
  if (config.variables) await put('variables', config.variables);
  if (config.lifecycleHooks) await put('lifecycleHooks', config.lifecycleHooks);
  if (config.readme !== undefined) await put('readme', config.readme);
  if (config.git && config.git.repositoryUrl) await put('git', { repositoryUrl: config.git.repositoryUrl });
  const distZip = path.join(folder, 'dist.zip');
  await zipSite(publicDir, distZip);
  const form = new FormData();
  form.append('package', fs.createReadStream(distZip), { filename: 'dist.zip', contentType: 'application/zip' });
  await c.request(ctx, 'patch', `/v2/site/${encodeURIComponent(code)}`, { data: form, headers: form.getHeaders() });
  log(`  package uploaded (${(fs.statSync(distZip).size / 1024).toFixed(0)} KB)`);
  return code;
}

// Packages live on the account's own domain or on the storage hosts the platform uses.
function storageUrlAllowed(url, ctx) {
  if (ctx.baseUrl && url.startsWith(ctx.baseUrl)) return true;
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  return u.hostname === ctx.domain || /^([a-z0-9.-]+\.)?amazonaws\.com$/.test(u.hostname);
}

async function pullOne(ctx, prefix, env, log) {
  const code = c.codeFor(prefix, env);
  const s = await c.getOrNull(ctx, `/v2/site/${encodeURIComponent(code)}?select=${encodeURIComponent(SELECT)}`);
  if (!s) throw new Error(`${code} is not on the platform`);
  const pkgId = c.idOf(s.package);
  if (!pkgId) throw new Error(`${code} has no published package`);
  const file = await c.get(ctx, `/v2/file/${encodeURIComponent(pkgId)}`);
  if (!file || !file.url) throw new Error('the package file has no download URL');
  if (!storageUrlAllowed(file.url, ctx)) throw new Error('the package is stored on an unexpected host');
  const onAccount = file.url.startsWith(c.baseUrl(ctx));
  let buf;
  try {
    const res = await axios.get(file.url, {
      responseType: 'arraybuffer', timeout: 120000, maxContentLength: Infinity, headers: onAccount ? { Authorization: `Bearer ${ctx.apiKey}` } : {},
    });
    buf = Buffer.from(res.data);
  } catch (err) {
    throw new Error(`package download failed: ${err.response ? err.response.status : err.code || err.message}`);
  }
  const folder = path.join(sitesDir(ctx), prefix);
  const publicDir = path.join(folder, 'public');
  if (fs.existsSync(publicDir)) fs.rmSync(publicDir, { recursive: true, force: true });
  const count = extractZip(buf, publicDir);
  const configPath = path.join(folder, 'config.json');
  const config = c.readJson(configPath, {}) || {};
  config.siteType = s.siteType || config.siteType || 'Static';
  c.writeJson(configPath, config);
  log(`  ${count} file(s) written to sites/${prefix}/public/`);
  return code;
}

async function push(ctx, { names, env = 'prod', log }) {
  const list = names && names.length ? names : [...localSites(ctx).keys()];
  log(`Pushing ${list.length} site(s) to ${ctx.domain} as ${c.envLabel(env)} copies`);
  return c.runEach(list, log, (n) => pushOne(ctx, n, env, log), 'pushed');
}

async function pull(ctx, { names, env = 'prod', log }) {
  let list = names && names.length ? names : null;
  if (!list) {
    list = (await listRemote(ctx)).filter((s) => s.siteCode && s.package).map((s) => c.splitCode(s.siteCode)).filter((x) => x.env === env).map((x) => x.prefix);
  }
  log(`Pulling ${list.length} site(s) from ${ctx.domain} (${c.envLabel(env)} copies)`);
  return c.runEach(list, log, (n) => pullOne(ctx, n, env, log), 'pulled');
}

module.exports = { compare, push, pull, pushOne, pullOne, localSites, storageUrlAllowed };
