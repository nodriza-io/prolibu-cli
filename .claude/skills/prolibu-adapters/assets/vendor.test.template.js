/* global describe, test, expect, beforeAll, afterAll, beforeEach */
'use strict';

// Tests for lib/vendors/__SLUG__/__NAME__Api.js against a local fake __NAME__ server.
// Shape the fake after the vendor's documented answers (paths, status codes, bodies). Nothing
// here reaches the real vendor. Run: npx jest test/vendor-__SLUG__.test.js

const http = require('http');

const SAVED = {};
const GLOBALS = ['axios', 'env', 'variables', 'setVariable'];
let server;
let origin;
let calls;
let store;
let routes;

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(body === undefined ? '' : JSON.stringify(body));
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const call = { method: req.method, url: req.url, auth: req.headers.authorization || null, body: raw };
      calls.push(call);
      const handler = routes.find((r) => r.method === req.method && r.match.test(req.url.split('?')[0]));
      if (!handler) return json(res, 404, { message: 'Not Found' });
      const { status, body } = handler.reply(call);
      return json(res, status, body);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  for (const g of GLOBALS) SAVED[g] = globalThis[g];
  globalThis.axios = require('axios');
  globalThis.env = 'dev';
});

afterAll(async () => {
  for (const g of GLOBALS) globalThis[g] = SAVED[g];
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  calls = [];
  store = {};
  globalThis.variables = [];
  globalThis.setVariable = async (key, value) => { store[key] = value; return { variables: [] }; };
  // TODO(vendor): replace with the vendor's real paths and answers.
  routes = [
    { method: 'POST', match: /^\/oauth\/token$/, reply: () => ({ status: 200, body: { access_token: 'fake-token', expires_in: 3600 } }) },
    { method: 'POST', match: /^\/contacts$/, reply: () => ({ status: 201, body: { id: 'c-1' } }) },
    { method: 'GET', match: /^\/contacts\/c-1$/, reply: () => ({ status: 200, body: { id: 'c-1', email: 'ana@example.com' } }) },
  ];
});

function load() {
  return require('../lib/vendors/__SLUG__/__NAME__Api');
}

function oauthApi() {
  const Api = load();
  return new Api({ baseUrl: origin, clientId: 'fake-id', clientSecret: 'fake-secret', tokenUrl: `${origin}/oauth/token` });
}

describe('__NAME__Api', () => {
  test('create returns the complete record read after the write', async () => {
    const created = await oauthApi().create('contacts', { email: 'ana@example.com' });
    expect(created).toEqual({ id: 'c-1', email: 'ana@example.com' });
    expect(calls.map((c) => `${c.method} ${c.url.split('?')[0]}`)).toEqual(['POST /oauth/token', 'POST /contacts', 'GET /contacts/c-1']);
  });

  test('findOne answers null on 404 and delete answers false', async () => {
    const api = oauthApi();
    expect(await api.findOne('contacts', 'missing')).toBeNull();
    expect(await api.delete('contacts', 'missing')).toBe(false);
  });

  test('the token is cached in variables and reused by the next run', async () => {
    await oauthApi().findOne('contacts', 'c-1');
    const key = Object.keys(store)[0];
    globalThis.variables = [{ key, value: store[key] }];
    calls = [];
    await oauthApi().findOne('contacts', 'c-1');
    expect(calls.map((c) => c.url.split('?')[0])).toEqual(['/contacts/c-1']);
  });

  test('a 401 gets a new token and retries once', async () => {
    let first = true;
    routes.unshift({
      method: 'GET',
      match: /^\/contacts\/c-1$/,
      reply: () => (first ? ((first = false), { status: 401, body: { message: 'expired' } }) : { status: 200, body: { id: 'c-1' } }),
    });
    expect(await oauthApi().findOne('contacts', 'c-1')).toEqual({ id: 'c-1' });
    expect(calls.filter((c) => c.url === '/oauth/token').length).toBe(2);
  });

  test('a failed authentication leaves a cache the next run can read', async () => {
    routes[0] = { method: 'POST', match: /^\/oauth\/token$/, reply: () => ({ status: 401, body: { error: 'invalid_client' } }) };
    await expect(oauthApi().findOne('contacts', 'c-1')).rejects.toThrow(/authentication failed/);
    globalThis.variables = Object.entries(store).map(([key, value]) => ({ key, value }));
    expect(() => oauthApi()).not.toThrow();
  });
});
