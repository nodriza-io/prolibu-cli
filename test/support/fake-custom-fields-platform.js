// A stand-in for the parts of a Prolibu account that custom fields touch, shaped after the
// server behavior the prolibu-custom-fields skill verified: every write restarts the account,
// nothing answers while the servers start, and a starting server loads each active Custom Field
// record and writes its status. Used by the Data model tests; it never reaches the network.
//
//   const fake = createFakePlatform({ native, records, cobs, rows });
//   fake.fetch(url, init)   the fetch the engine calls (https://<domain>/…)
//   fake.now(), fake.sleep  its clock: sleeping moves it, so a restart takes no real time
//   fake.state              records, cobs, calls…, to look at or change in a test
const clone = (v) => JSON.parse(JSON.stringify(v));

function uptime(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h ${Math.floor((s % 3600) / 60)}m ${s % 60}s`;
}

function respond(status, body) {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) };
}

// What nginx answers for a server that is gone.
const BAD_GATEWAY = '<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body>\r\n<center><h1>502 Bad Gateway</h1></center>\r\n</body>\r\n</html>\r\n';
const badGateway = () => ({ status: 502, ok: false, text: async () => BAD_GATEWAY });

// gateway: while the servers start, a gateway answers 502 (instead of the connection failing).
// cutWrites: a write is saved, but the restart it starts cuts its answer off: the gateway answers 502.
function createFakePlatform({
  native = {}, records = [], cobs = [], rows = {}, start = '2026-12-01T12:00:00Z', bootMs = 25000, realtime = false,
  gateway = false, cutWrites = false,
} = {}) {
  let seq = 0;
  const st = {
    clock: Date.parse(start),
    native: clone(native),
    records: clone(records),
    cobs: clone(cobs),
    // Saved records of each object, for the checks before a new required or unique rule.
    rows: clone(rows),
    live: {},
    restartAt: 0,
    bootedAt: Date.parse(start) - 86400000,
    calls: [],
    rejectWrite: null,
    gateway,
    cutWrites,
  };
  const now = () => (realtime ? Date.now() : st.clock);
  const sleep = realtime ? (ms) => new Promise((r) => { setTimeout(r, ms); }) : async (ms) => { st.clock += ms; };
  const id = (c) => { seq += 1; return `${c}${String(seq).padStart(23, '0')}`; };

  const isField = (n) => n && typeof n === 'object' && !Array.isArray(n) && ('isCustomField' in n || n.type !== undefined);
  // Overrides merge into the built-in schema: a field replaces its rules, a group goes deeper.
  function mergeOverrides(schema, block) {
    for (const [k, v] of Object.entries(block || {})) {
      if (isField(v)) schema[k] = { ...(isField(schema[k]) ? schema[k] : {}), ...clone(v), isCustomField: true };
      else if (v && typeof v === 'object') { if (!schema[k] || isField(schema[k])) schema[k] = {}; mergeOverrides(schema[k], v); }
    }
  }
  function boot() {
    st.bootedAt = now() + 1000 + bootMs;
    st.live = {};
    for (const record of st.records) {
      if (record.active === false) continue;
      record.status = `Success: '${record.objectAssigned}' Custom fields loaded succesfully.`;
    }
    for (const name of Object.keys(st.native)) st.live[name] = clone(st.native[name]);
    for (const cob of st.cobs) if (!st.live[cob.modelName]) st.live[cob.modelName] = { createdAt: { type: 'date' } };
    for (const record of st.records) {
      if (record.active === false) continue;
      const schema = st.live[record.objectAssigned] || {};
      mergeOverrides(schema, record.overrides);
      if (record.customFields) schema.customFields = clone(record.customFields);
      st.live[record.objectAssigned] = schema;
    }
  }
  boot();
  st.bootedAt = Date.parse(start) - 86400000;

  const down = () => now() > st.restartAt && now() < st.bootedAt;
  function restart() {
    st.restartAt = now() + 500;
    boot();
  }
  function write(record, body) {
    for (const key of ['customFields', 'overrides']) {
      if (key in body) {
        if (body[key] && Object.keys(body[key]).length) record[key] = clone(body[key]);
        else delete record[key];
      }
    }
    if (body.active !== undefined) record.active = body.active;
    record.updatedAt = new Date(now()).toISOString();
    restart();
  }
  const getIn = (obj, p) => p.split('.').reduce((a, k) => (a && typeof a === 'object' ? a[k] : undefined), obj);

  async function fetchImpl(url, init = {}) {
    const res = await answer(url, init);
    // The write was saved and the account went down before its answer left.
    if (st.cutWrites && (init.method || 'GET') !== 'GET' && res.ok) return badGateway();
    return res;
  }

  async function answer(url, init) {
    const u = new URL(url);
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    st.calls.push({ method, path: u.pathname, query: Object.fromEntries(u.searchParams), body });
    if (down()) {
      if (st.gateway) return badGateway();
      throw new TypeError('fetch failed');
    }
    if (u.pathname === '/prlversion') {
      return respond(200, { uptime: uptime(now() - st.bootedAt), podBirth: new Date(st.bootedAt).toISOString() });
    }
    const p = u.pathname;
    if (method === 'GET' && p === '/v2/customfield') return respond(200, { pagination: { count: st.records.length }, data: st.records });
    if (method === 'GET' && p.startsWith('/v2/customfield/')) {
      const record = st.records.find((r) => r._id === p.split('/').pop());
      return record ? respond(200, record) : respond(404, { error: 'Not found' });
    }
    if (method === 'GET' && p === '/v2/cob') return respond(200, { data: st.cobs });
    if (method === 'GET' && p === '/v2/user/me') return respond(200, { _id: 'u1', modelSchemas: st.live });
    if (method === 'PATCH' && p.startsWith('/v2/customfield/')) {
      if (st.rejectWrite) return respond(400, { error: st.rejectWrite });
      const record = st.records.find((r) => r._id === p.split('/').pop());
      if (!record) return respond(404, { error: 'Not found' });
      write(record, body);
      return respond(200, record);
    }
    if (method === 'POST' && p === '/v2/customfield') {
      if (st.rejectWrite) return respond(400, { error: st.rejectWrite });
      if (st.records.some((r) => r.objectAssigned === body.objectAssigned)) return respond(400, { error: 'Duplicated value' });
      const record = { _id: id('c'), objectAssigned: body.objectAssigned, createdAt: new Date(now()).toISOString() };
      st.records.push(record);
      write(record, body);
      return respond(200, record);
    }
    if (method === 'DELETE' && p.startsWith('/v2/customfield/')) {
      st.records = st.records.filter((r) => r._id !== p.split('/').pop());
      restart();
      return respond(200, {});
    }
    if (method === 'POST' && p === '/v2/cob') {
      const cob = { _id: id('b'), modelName: body.modelName.replace(/s$/, ''), active: true };
      st.cobs.push(cob);
      restart();
      return respond(200, cob);
    }
    const m = /^\/v2\/([a-z0-9]+)$/.exec(p);
    if (method === 'GET' && m) {
      const name = Object.keys(st.live).find((n) => n.toLowerCase() === m[1]);
      if (!name) return respond(404, { error: 'Not found' });
      const list = st.rows[name] || [];
      const xquery = u.searchParams.get('xquery');
      if (xquery) {
        const [[field]] = Object.entries(JSON.parse(xquery));
        const count = list.filter((r) => [null, undefined, ''].includes(getIn(r, field))).length;
        return respond(200, { pagination: { count }, data: [] });
      }
      const limit = Number(u.searchParams.get('limit') || 50);
      const page = Number(u.searchParams.get('page') || 1);
      return respond(200, { pagination: { count: list.length }, data: list.slice((page - 1) * limit, page * limit) });
    }
    return respond(404, { error: `unexpected ${method} ${p}` });
  }

  return { state: st, fetch: fetchImpl, now, sleep, boot, restart };
}

module.exports = { createFakePlatform };
