// Shared pieces of the sync modules: API calls that throw a readable Error (never the key) and
// small file helpers. A folder's name is the remote code, verbatim: there are no paired copies.
const fs = require('fs');
const path = require('path');
const axios = require('axios');

const TIMEOUT_MS = 60000;

function baseUrl(ctx) {
  return ctx.baseUrl || `https://${ctx.domain}`;
}

function describe(err) {
  const status = err.response && err.response.status;
  const data = err.response && err.response.data;
  const msg = data && typeof data === 'object' ? data.error || data.message : null;
  if (status) return `${status}${msg ? ` ${msg}` : ''}`;
  return err.code || err.message;
}

async function request(ctx, method, reqPath, { data, headers, responseType, timeout } = {}) {
  try {
    const res = await axios({
      method,
      url: baseUrl(ctx) + reqPath,
      data,
      responseType,
      timeout: timeout || TIMEOUT_MS,
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
      headers: { Authorization: `Bearer ${ctx.apiKey}`, Accept: 'application/json', ...(headers || {}) },
    });
    return res.data;
  } catch (err) {
    const e = new Error(`${method.toUpperCase()} ${reqPath.split('?')[0]}: ${describe(err)}`);
    e.status = err.response && err.response.status;
    e.cause = err;
    throw e;
  }
}

const get = (ctx, p, o) => request(ctx, 'get', p, o);
const post = (ctx, p, data) => request(ctx, 'post', p, { data, headers: { 'Content-Type': 'application/json' } });
const patch = (ctx, p, data) => request(ctx, 'patch', p, { data, headers: { 'Content-Type': 'application/json' } });
const del = (ctx, p) => request(ctx, 'delete', p);

async function getOrNull(ctx, p) {
  try {
    return await get(ctx, p);
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

function isRestartError(err) {
  const text = `${err.message || ''} ${err.cause && err.cause.message ? err.cause.message : ''}`;
  return /socket hang up|ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT/.test(text);
}

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(obj, null, 2)}\n`);
}

function subDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules')
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

const idOf = (v) => (typeof v === 'string' ? v : v && typeof v === 'object' ? v._id || null : null);
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Runs fn for each name, logging one line per result, and counts.
async function runEach(names, log, fn, verb) {
  let ok = 0;
  let failed = 0;
  for (const name of names) {
    try {
      const code = await fn(name);
      log(`✓ ${name} ${verb}${code && code !== name ? ` (${code})` : ''}`);
      ok += 1;
    } catch (err) {
      log(`✗ ${name}: ${err.message}`);
      failed += 1;
    }
  }
  return { ok, failed };
}

module.exports = {
  baseUrl, request, get, post, patch, del, getOrNull, isRestartError, readJson, writeJson, subDirs, idOf, byName, sleep, runEach,
};
