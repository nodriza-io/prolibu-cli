/* global describe, test, expect, beforeEach, afterEach */
const fs = require('fs');
const os = require('os');
const path = require('path');
const prefs = require('../.claude/skills/_shared/preferences');

const D = 'dev99.example.com';
const KEY = 'k'.repeat(64);
const STRIPE_OLD = `sk_old_${'x'.repeat(20)}`;
const ACCESS_OLD = `ac_old_${'q'.repeat(20)}`;
const STRIPE_NEW = `sk_new_${'y'.repeat(20)}`;

// Shaped after the live schema (GET /v2/user/me → modelSchemas.Preference).
const SCHEMA = {
  _id: { type: 'objectid', avoid: 'update', hidden: true },
  general: {
    account: { accountName: { type: 'string', required: true }, accountOwner: { type: 'objectid', ref: 'User' } },
    appearance: {
      primaryColor: { type: 'string', default: '#3e82f7', uiCom: 'ColorPicker' },
      logo: { type: 'objectid', ref: 'File' },
      faviconVersion: { type: 'string', hidden: true },
      fontFamily: { type: 'string', required: true, default: 'Roboto' },
    },
    miscellaneous: { birthdayNotifications: { enabled: { type: 'boolean' } } },
  },
  locale: { language: { type: 'string', required: true, enum: ['en', 'es', 'pt'] } },
  billing: { subscription: { licensedUsers: { type: 'number', min: 1 }, additionalStorageGb: { type: 'number', avoid: 'update', disabled: true } } },
  security: {
    mfa: { requiredForAll: { type: 'boolean' } },
    httpAccess: { allowedIps: { type: ['string'] } },
  },
  modules: { sales: { deals: { quote: { extendedQuote: { enabled: { type: 'boolean', required: true }, url: { type: 'string' } } } } } },
  integrations: { paymentProviders: { stripe: { enabled: { type: 'boolean' }, secretKey: { type: 'string' }, accessCode: { type: 'string', uiCom: 'PasswordInput' } } } },
};

let rootDir;
let out;
let err;
let calls;
let state;

const respond = (status, body) => ({ status, text: async () => JSON.stringify(body) });

function setPath(obj, p, v) {
  const keys = p.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) { o[k] = o[k] || {}; o = o[k]; }
  o[keys[keys.length - 1]] = v;
}

async function fakeFetch(url, init) {
  const u = new URL(url);
  const call = { method: init.method, path: u.pathname };
  calls.push(call);
  if (u.pathname === '/v2/user/me') return respond(200, { profile: { _id: 'a'.repeat(24), isAdmin: state.isAdmin }, modelSchemas: state.isAdmin ? { Preference: SCHEMA } : {} });
  if (u.pathname === '/v2/preference/read') return state.isAdmin ? respond(200, { preference: JSON.parse(JSON.stringify(state.pref)) }) : respond(403, { error: 'Forbidden' });
  if (u.pathname === '/v2/preference/write' && init.method === 'PATCH') {
    call.body = JSON.parse(init.body);
    for (const [k, v] of Object.entries(call.body)) if (!(state.ignore || []).includes(k)) setPath(state.pref, k, v);
    return respond(200, {});
  }
  return respond(404, { error: `unexpected ${init.method} ${u.pathname}` });
}

const run = (argv) => prefs.main(argv, {
  rootDir, fetchImpl: fakeFetch, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } },
});
const writes = () => calls.filter((c) => c.method !== 'GET');
const json = () => JSON.parse(out);
const fresh = () => { out = ''; err = ''; };

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prefs-'));
  fs.mkdirSync(path.join(rootDir, 'accounts', D), { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'accounts', D, 'profile.json'), JSON.stringify({ apiKey: KEY }));
  out = '';
  err = '';
  calls = [];
  state = {
    isAdmin: true,
    pref: {
      general: { account: { accountName: 'acme' }, appearance: { primaryColor: '#3e82f7', fontFamily: 'Roboto', faviconVersion: 'abc' }, miscellaneous: { birthdayNotifications: { enabled: true } } },
      locale: { language: 'es' },
      billing: { subscription: { licensedUsers: 5, additionalStorageGb: 0 } },
      security: { mfa: { requiredForAll: false }, httpAccess: { allowedIps: [] } },
      modules: { sales: { deals: { quote: { extendedQuote: { enabled: false } } } } },
      integrations: { paymentProviders: { stripe: { enabled: false, secretKey: STRIPE_OLD, accessCode: ACCESS_OLD } } },
    },
  };
});

afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

describe('shared preferences writer', () => {
  test('preview writes nothing on the account, keeps a git-ignored backup and stops', async () => {
    expect(await run(['preview', '--domain', D, '--set', '{"general.miscellaneous.birthdayNotifications.enabled":false}'])).toBe(0);
    const r = json();
    expect(writes()).toEqual([]);
    expect(r.changes).toEqual([expect.objectContaining({ path: 'general.miscellaneous.birthdayNotifications.enabled', before: true, after: false })]);
    expect(r.nextStep).toMatch(/STOP HERE/);
    const dir = path.join(rootDir, 'accounts', D, '.prolibu-backups');
    expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8').trim()).toBe('*');
    expect(JSON.parse(fs.readFileSync(path.join(rootDir, r.backup), 'utf8')).values).toEqual({ 'general.miscellaneous.birthdayNotifications.enabled': true });
  });

  test('a non-admin key is refused before reading or writing preferences', async () => {
    state.isAdmin = false;
    expect(await run(['preview', '--domain', D, '--set', '{"general.miscellaneous.birthdayNotifications.enabled":false}'])).toBe(3);
    expect(err).toMatch(/not an admin/);
    expect(calls.map((c) => c.path)).toEqual(['/v2/user/me']);
  });

  test('unknown, hidden, server-protected, billing and owner paths are refused', async () => {
    const set = {
      'general.appearance.nope': 'x',
      'general.appearance.faviconVersion': 'x',
      'billing.subscription.additionalStorageGb': 10,
      'billing.subscription.licensedUsers': 50,
      'general.account.accountOwner': 'b'.repeat(24),
      'general.appearance': { primaryColor: '#000000' },
    };
    expect(await run(['preview', '--domain', D, '--set', JSON.stringify(set)])).toBe(3);
    const b = json().blockers.join('\n');
    expect(b).toMatch(/nope is not a preference/);
    expect(b).toMatch(/faviconVersion is derived or hidden/);
    expect(b).toMatch(/additionalStorageGb: The subscription|additionalStorageGb is protected/);
    expect(b).toMatch(/licensedUsers: The subscription/);
    expect(b).toMatch(/accountOwner: Changing the account owner/);
    expect(b).toMatch(/general.appearance is a group/);
    expect(writes()).toEqual([]);
  });

  test('values are checked against the schema: types, enums, objects where text is expected', async () => {
    const set = { 'locale.language': 'fr', 'general.appearance.fontFamily': { $ne: '' }, 'general.appearance.logo': 'not-an-id', 'general.miscellaneous.birthdayNotifications.enabled': 'yes' };
    expect(await run(['preview', '--domain', D, '--set', JSON.stringify(set)])).toBe(3);
    const b = json().blockers.join('\n');
    expect(b).toMatch(/locale.language accepts only/);
    expect(b).toMatch(/fontFamily must be text/);
    expect(b).toMatch(/logo must be a record _id/);
    expect(b).toMatch(/must be true or false/);
  });

  test('a secret is refused on the command line and never printed', async () => {
    expect(await run(['preview', '--domain', D, '--set', JSON.stringify({ 'integrations.paymentProviders.stripe.secretKey': STRIPE_NEW })])).toBe(3);
    expect(json().blockers.join(' ')).toMatch(/secret: its value comes only from a file/);
    expect(out + err).not.toContain(STRIPE_NEW);
  });

  test('a secret comes from the git-ignored secrets folder, is masked, and reads back', async () => {
    const dir = path.join(rootDir, 'accounts', D, '.prolibu-secrets');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'stripe.json'), JSON.stringify({ 'integrations.paymentProviders.stripe.secretKey': STRIPE_NEW }));
    expect(await run(['preview', '--domain', D, '--secrets-file', `accounts/${D}/.prolibu-secrets/stripe.json`])).toBe(0);
    const r = json();
    expect(r.changes[0]).toMatchObject({ before: '***', after: '***', secret: true });
    expect(out).not.toContain(STRIPE_OLD);
    expect(out).not.toContain(STRIPE_NEW);
    expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8').trim()).toBe('*');
    fresh();
    expect(await run(['apply', '--domain', D, '--version', r.version, '--confirmed'])).toBe(0);
    expect(json().saved).toBe(true);
    expect(state.pref.integrations.paymentProviders.stripe.secretKey).toBe(STRIPE_NEW);
    expect(out + err).not.toContain(STRIPE_NEW);
  });

  test('a read-back mismatch on a password-type secret does not print the stored value', async () => {
    const dir = path.join(rootDir, 'accounts', D, '.prolibu-secrets');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'access.json'), JSON.stringify({ 'integrations.paymentProviders.stripe.accessCode': 'n'.repeat(24) }));
    expect(await run(['preview', '--domain', D, '--secrets-file', `accounts/${D}/.prolibu-secrets/access.json`])).toBe(0);
    const { version } = json();
    state.ignore = ['integrations.paymentProviders.stripe.accessCode'];
    fresh();
    expect(await run(['apply', '--domain', D, '--version', version, '--confirmed'])).toBe(1);
    expect(json().problems.join(' ')).toMatch(/accessCode reads back with another value/);
    expect(out + err).not.toContain(ACCESS_OLD);
  });

  test('a secrets file outside .prolibu-secrets is refused', async () => {
    fs.writeFileSync(path.join(rootDir, 'accounts', D, 'stripe.json'), '{}');
    expect(await run(['preview', '--domain', D, '--secrets-file', `accounts/${D}/stripe.json`])).toBe(2);
    expect(writes()).toEqual([]);
  });

  test('security changes say who is affected and need --i-understand-security', async () => {
    expect(await run(['preview', '--domain', D, '--set', '{"security.mfa.requiredForAll":true}'])).toBe(0);
    const r = json();
    expect(r.security[0]).toMatchObject({ path: 'security.mfa.requiredForAll', lockoutRisk: true });
    expect(r.warnings.join(' ')).toMatch(/--i-understand-security/);
    expect(await run(['apply', '--domain', D, '--version', r.version, '--confirmed'])).toBe(2);
    expect(writes()).toEqual([]);
    fresh();
    expect(await run(['apply', '--domain', D, '--version', r.version, '--confirmed', '--i-understand-security'])).toBe(0);
    expect(state.pref.security.mfa.requiredForAll).toBe(true);
  });

  test('apply writes only the planned keys as dotted paths and reports a read-back mismatch', async () => {
    await run(['preview', '--domain', D, '--set', '{"modules.sales.deals.quote.extendedQuote.enabled":true,"modules.sales.deals.quote.extendedQuote.url":"https://dev99.example.com/site/picker/"}']);
    const { version } = json();
    state.ignore = ['modules.sales.deals.quote.extendedQuote.url'];
    fresh();
    expect(await run(['apply', '--domain', D, '--version', version, '--confirmed'])).toBe(1);
    const patch = calls.find((c) => c.path === '/v2/preference/write').body;
    expect(Object.keys(patch).sort()).toEqual(['modules.sales.deals.quote.extendedQuote.enabled', 'modules.sales.deals.quote.extendedQuote.url']);
    expect(json().problems.join(' ')).toMatch(/url reads back/);
  });

  test('apply is blocked when the value changed after the preview, or without --confirmed', async () => {
    await run(['preview', '--domain', D, '--set', '{"locale.language":"en"}']);
    const { version } = json();
    expect(await run(['apply', '--domain', D, '--version', version])).toBe(2);
    state.pref.locale.language = 'pt';
    expect(await run(['apply', '--domain', D, '--version', version, '--confirmed'])).toBe(3);
    expect(err).toMatch(/changed since the preview/);
    expect(writes()).toEqual([]);
  });

  test('restore previews, then puts the backed-up values back and reads them', async () => {
    await run(['preview', '--domain', D, '--set', '{"general.miscellaneous.birthdayNotifications.enabled":false,"locale.language":"en"}']);
    const { version, backup } = json();
    fresh();
    await run(['apply', '--domain', D, '--version', version, '--confirmed']);
    expect(state.pref.locale.language).toBe('en');
    fresh();
    expect(await run(['restore', '--domain', D, '--backup', backup])).toBe(0);
    const p = json();
    expect(p.changes.map((c) => c.path).sort()).toEqual(['general.miscellaneous.birthdayNotifications.enabled', 'locale.language']);
    fresh();
    expect(await run(['restore', '--domain', D, '--backup', backup, '--version', p.version, '--confirmed'])).toBe(0);
    expect(state.pref.locale.language).toBe('es');
    expect(state.pref.general.miscellaneous.birthdayNotifications.enabled).toBe(true);
  });

  test('a tampered backup cannot reach a refused path', async () => {
    const dir = prefs.backupDir(rootDir, D);
    fs.writeFileSync(path.join(dir, 'preferences-x.json'), JSON.stringify({ kind: 'prolibu-preferences-backup', domain: D, values: { 'billing.subscription.licensedUsers': 999 } }));
    expect(await run(['restore', '--domain', D, '--backup', `accounts/${D}/.prolibu-backups/preferences-x.json`])).toBe(3);
    expect(writes()).toEqual([]);
  });

  test('show lists a section with secrets masked and why a field is read-only', async () => {
    expect(await run(['show', '--domain', D, '--path', 'integrations'])).toBe(0);
    expect(out).not.toContain(STRIPE_OLD);
    expect(json().rows.find((r) => r.path.endsWith('secretKey'))).toMatchObject({ value: '***', secret: true });
  });
});
