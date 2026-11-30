// Read-only calls the interactive interface makes on an account: who the key acts as and
// what the account holds (scripts, sites, endpoints, webhooks, forms, plugins, custom
// objects, custom fields, virtual tours). Nothing here writes, and no function logs the key.
const axios = require('axios');

const TIMEOUT_MS = 20000;

function headers(apiKey) {
  return {
    Authorization: `Bearer ${apiKey}`,
    Accept: 'application/json',
  };
}

// One row per platform resource type. `code`/`name` are the fields shown; `extra` are
// fields appended in the detail column.
const REMOTE_RESOURCES = [
  { key: 'scripts', label: 'Scripts', icon: '⚡', path: '/v2/script', code: 'scriptCode', name: 'scriptName' },
  { key: 'sites', label: 'Sites', icon: '🌐', path: '/v2/site', code: 'siteCode', name: 'siteName', extra: ['siteType'] },
  { key: 'endpoints', label: 'Endpoints', icon: '🔌', path: '/v2/endpoint', code: 'endpointCode', name: 'endpointName', extra: ['method', 'routeName'] },
  { key: 'webhooks', label: 'Webhooks', icon: '🔔', path: '/v2/webhook', code: 'webhookCode', name: 'webhookName' },
  { key: 'forms', label: 'Forms', icon: '📝', path: '/v2/form', code: 'formCode', name: 'formName' },
  { key: 'plugins', label: 'Plugins', icon: '🧩', path: '/v2/plugin', code: 'pluginCode', name: 'pluginName' },
  { key: 'cobs', label: 'Custom Objects', icon: '📦', path: '/v2/cob', code: 'modelName', name: null },
  { key: 'customFields', label: 'Custom Fields', icon: '📋', path: '/v2/customfield', code: 'objectAssigned', name: null },
  { key: 'virtualTours', label: 'Virtual tours', icon: '🎥', path: '/v2/virtualtour', code: 'virtualTourCode', name: 'virtualTourName', extra: ['eventType'] },
];

// A short reason, never the key. Axios error messages carry the URL at most.
function describeError(err) {
  const status = err && err.response && err.response.status;
  if (status === 401) return 'key refused (401)';
  if (status === 403) return 'no permission (403)';
  if (status === 404) return 'not on this account (404)';
  if (status) return `HTTP ${status}`;
  if (err && err.code === 'ECONNABORTED') return 'timeout';
  return (err && (err.code || err.message)) || 'request failed';
}

function toItem(res, doc) {
  const extra = (res.extra || []).map((f) => doc[f]).filter((v) => v !== undefined && v !== null && v !== '');
  return {
    id: doc._id,
    code: doc[res.code] || doc._id,
    name: res.name ? doc[res.name] || null : null,
    detail: extra.join(' '),
    active: typeof doc.active === 'boolean' ? doc.active : null,
  };
}

async function listRemoteResource(domain, apiKey, res, limit = 100) {
  const fields = [res.code, res.name, ...(res.extra || []), 'active'].filter(Boolean).join(' ');
  const url = `https://${domain}${res.path}?limit=${limit}&select=${encodeURIComponent(fields)}`;
  try {
    const { data } = await axios.get(url, { headers: headers(apiKey), timeout: TIMEOUT_MS });
    const docs = Array.isArray(data && data.data) ? data.data : [];
    const paged = data && data.pagination && typeof data.pagination.count === 'number' ? data.pagination.count : docs.length;
    return { key: res.key, count: Math.max(paged, docs.length), items: docs.map((d) => toItem(res, d)), error: null };
  } catch (err) {
    return { key: res.key, count: null, items: [], error: describeError(err) };
  }
}

// All types at once, keyed by `key`. A type that fails does not fail the others.
async function listRemoteResources(domain, apiKey) {
  const rows = await Promise.all(REMOTE_RESOURCES.map((res) => listRemoteResource(domain, apiKey, res)));
  const out = {};
  for (const row of rows) out[row.key] = row;
  return out;
}

// access: 'admin' (every permission), 'admin-scoped' (an admin's key locked to its scopes),
// 'roles' (a non-admin: the permissions it had when the key was created).
function summarizeMe(body) {
  const p = (body && body.profile) || {};
  const scopes = Array.isArray(body && body.permissions) ? body.permissions : [];
  const isAdmin = p.isAdmin === true;
  let access = 'roles';
  if (isAdmin) access = scopes.length ? 'admin-scoped' : 'admin';
  const roles = Array.isArray(p.roles) ? p.roles.map((r) => (r && typeof r === 'object' ? r.roleName || r._id : r)).filter(Boolean) : [];
  return {
    id: p._id || null,
    name: [p.firstName, p.lastName].filter(Boolean).join(' ') || null,
    email: p.email || null,
    status: p.status || null,
    isAdmin,
    access,
    roles,
  };
}

// keyWorks: true (user known), true with no user (valid but narrowly scoped), false
// (refused), null (no normal answer).
async function checkKey(domain, apiKey) {
  let res;
  try {
    res = await axios.get(`https://${domain}/v2/user/me`, {
      headers: headers(apiKey), timeout: TIMEOUT_MS, validateStatus: () => true,
    });
  } catch (err) {
    return { keyWorks: null, status: 0, message: `${domain} did not answer: ${describeError(err)}.` };
  }
  if (res.status === 401) {
    return { keyWorks: false, status: 401, message: 'The account refused the key: wrong, expired, revoked, or its user is not active. Create a new one in the app (avatar menu › Security › API Keys).' };
  }
  if (res.status === 403) {
    return { keyWorks: true, status: 403, user: null, message: 'The key works but cannot read its own user (narrow scopes): the account will refuse what it lacks.' };
  }
  if (res.status !== 200 || !res.data || typeof res.data !== 'object') {
    return { keyWorks: null, status: res.status, message: `${domain} did not answer normally (HTTP ${res.status}). Check the domain and try again.` };
  }
  return { keyWorks: true, status: 200, user: summarizeMe(res.data), message: 'The key works.' };
}

module.exports = {
  REMOTE_RESOURCES,
  describeError,
  toItem,
  listRemoteResource,
  listRemoteResources,
  summarizeMe,
  checkKey,
};
