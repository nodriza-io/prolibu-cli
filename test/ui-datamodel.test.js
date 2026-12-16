/* global describe, test, expect, beforeEach, afterEach */
// The Data model tab: one clean file per object, compared with a stand-in for the platform,
// and Publish through the prolibu-custom-fields engine. Nothing here reaches a real account.
const fs = require('fs');
const os = require('os');
const path = require('path');
const dataModel = require('../cli/core/dataModel');
const workspace = require('../cli/commands/ui/workspace');
const { createServer } = require('../cli/commands/ui/server');
const { createFakePlatform } = require('./support/fake-custom-fields-platform');

const D = 'dev99.example.com';
const KEY = 'SECRET-KEY-123456';
const DEAL_ID = 'a'.repeat(24);
const PARTNER_ID = 'p'.repeat(24);
const CAL_ID = 'k'.repeat(24);

let root;
let fake;
let server;
let base;

function platform() {
  return createFakePlatform({
    native: {
      Deal: { dealName: { type: 'string', required: true, displayName: true }, stage: { type: 'objectid', ref: 'Stage' }, denied: { reason: { type: 'string' }, details: { type: 'string' } } },
      Contact: { email: { type: 'string', required: true }, company: { type: 'objectid', ref: 'Company' } },
      Company: { companyName: { type: 'string' } },
      User: { email: { type: 'string' } },
      Stage: { stageName: { type: 'string' } },
      Calendar: { calendarCode: { type: 'string', unique: true } },
    },
    records: [
      {
        _id: DEAL_ID,
        objectAssigned: 'Deal',
        active: true,
        updatedAt: '2026-11-01T00:00:00.000Z',
        customFields: { code: { isCustomField: true, type: 'string', label: 'Code' }, tags: { isCustomField: true, type: '[string]', label: 'Tags' } },
        overrides: { denied: { reason: { isCustomField: true, type: 'string', enum: ['Price', 'Timing'] } } },
      },
      {
        _id: PARTNER_ID,
        objectAssigned: 'Partner',
        active: true,
        updatedAt: '2026-11-02T00:00:00.000Z',
        overrides: {
          companyName: { isCustomField: true, type: 'string', label: 'Empresa', required: true },
          email: { isCustomField: true, type: 'string', unique: true, sparse: true },
          owner: { isCustomField: true, type: 'objectid', ref: 'User', label: 'Owner' },
        },
      },
      {
        _id: CAL_ID,
        objectAssigned: 'Calendar',
        active: true,
        updatedAt: '2026-11-03T00:00:00.000Z',
        customFields: { room: { isCustomField: true, type: 'string', label: 'Room' } },
      },
    ],
    cobs: [{ _id: 'b'.repeat(24), modelName: 'Partner', active: true }],
    rows: { Deal: [{ customFields: { code: 'A1' } }, { customFields: { code: 'A1' } }, { customFields: {} }] },
  });
}

async function call(p, { method = 'GET', body } = {}) {
  const res = await fetch(base + p, { method, headers: { 'x-ui-token': 't', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}

const api = (p) => `/api/accounts/${D}/datamodel${p}`;

async function settled() {
  for (let i = 0; i < 100; i += 1) {
    const r = await call(api(''));
    if (r.data.remote && r.data.remote.readAt && !r.data.remote.loading) return r.data;
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
  throw new Error('the platform was never read');
}

const objectOf = (state, name) => state.objects.find((o) => o.name === name);
const fileOf = (name) => path.join(root, 'accounts', D, 'objects', `${name}.json`);
const readDoc = (name) => JSON.parse(fs.readFileSync(fileOf(name), 'utf8'));

async function writeDoc(name, doc) {
  const st = await settled();
  const o = objectOf(st, name);
  const r = await call(api(`/${name}/file`), { method: 'POST', body: { text: `${JSON.stringify(doc, null, 2)}\n`, baseMtime: o && o.local ? o.local.mtime : undefined } });
  expect(r.status).toBe(200);
  return r.data;
}

async function finish(job) {
  for (let i = 0; i < 400; i += 1) {
    const r = await call(`/api/jobs/${job.id}`);
    if (r.data.status !== 'running') return r.data;
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
  throw new Error('the job never ended');
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'prolibu-dm-'));
  fs.mkdirSync(path.join(root, 'accounts', D), { recursive: true });
  fs.writeFileSync(path.join(root, 'accounts', D, 'profile.json'), JSON.stringify({ apiKey: KEY }));
  fake = platform();
  dataModel.forget(D);
  server = createServer({ rootDir: root, token: 't', dataModelOpts: { fetchImpl: fake.fetch, now: fake.now, sleep: fake.sleep } });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  await new Promise((resolve) => { server.close(resolve); });
  fs.rmSync(root, { recursive: true, force: true });
});

describe('the clean form of a Custom Field record', () => {
  test('dotted keys for groups, one list form, and nothing the server owns', () => {
    const doc = dataModel.docFromRecord('Deal', 'standard', fake.state.records[0]);
    expect(doc).toEqual({
      object: 'Deal',
      kind: 'standard',
      version: '2026-11-01T00:00:00.000Z',
      fields: { code: { label: 'Code', type: 'string' }, tags: { label: 'Tags', type: ['string'] } },
      overrides: { 'denied.reason': { type: 'string', enum: ['Price', 'Timing'] } },
    });
    const partner = dataModel.docFromRecord('Partner', 'custom', fake.state.records[1]);
    expect(partner.fields.email).toEqual({ type: 'string', unique: true });
    expect(partner.overrides).toBeUndefined();
  });

  test('a plan turns the record into the file: add, update with set and unset, remove; both list forms are the same type', () => {
    const record = fake.state.records[0];
    const plan = dataModel.planOf({
      name: 'Deal',
      kind: 'standard',
      record,
      cobExists: false,
      sections: {
        customFields: { code: { type: 'string' }, tags: { label: 'Tags', type: '[string]' }, website: { label: 'Website', type: 'string' } },
        overrides: { 'denied.reason': { type: 'string', enum: ['Price', 'Timing'], required: true } },
      },
    });
    expect(plan.add).toEqual([{ name: 'website', in: 'customFields', label: 'Website', type: 'string' }]);
    expect(plan.update).toEqual([
      { name: 'code', in: 'customFields', unset: ['label'] },
      { name: 'denied.reason', in: 'overrides', set: { required: true } },
    ]);
    expect(plan.remove).toEqual([]);
    const created = dataModel.planOf({ name: 'Vehicle', kind: 'custom', record: null, cobExists: false, sections: { overrides: { plate: { type: 'string' } }, customFields: {} } });
    expect(created).toEqual({ createObject: 'Vehicle', add: [{ name: 'plate', type: 'string' }], changes: 2 });
  });
});

describe('the steps Publish narrates', () => {
  const texts = (seen) => dataModel.publishSteps('Pet', seen).map((s) => s.text);
  const ch = (change, route) => ({ change, route });

  test('a new custom object is two writes with a restart each; the rest one write and one restart', () => {
    expect(texts({ action: 'createObject', changes: [ch('add', 'age'), ch('add', 'Color')] })).toEqual([
      'Check against the account',
      'Create the object Pet',
      'Restart 1 of 2: the account loads Pet',
      'Send its fields: age, Color',
      'Restart 2 of 2: the account loads the fields',
      'Check that the fields are live',
    ]);
    expect(texts({ action: 'createObject', changes: [] })).toEqual(['Check against the account', 'Create the object Pet', 'Restart: the account loads Pet', 'Check that /v2/pet answers']);
    expect(texts({ action: 'create', changes: [ch('add', 'age'), ch('add', 'Color')] })).toEqual(['Check against the account', 'Send its fields: age, Color', 'Restart: the account loads them', 'Check that the fields are live']);
    expect(texts({ action: 'update', changes: [ch('add', 'website'), ch('update', 'code'), ch('remove', 'notes')] })[1]).toBe('Send the changes: add website, change code, remove notes');
    expect(texts({ action: 'create', changes: ['a', 'b', 'c', 'd', 'e'].map((r) => ch('add', r)) })[1]).toBe('Send its fields: a, b, c and 2 more');
    expect(texts({ action: 'update', changes: [] })[1]).toBe('Turn its fields back on');
    expect(texts({ action: 'delete', changes: [ch('remove', 'age')] }).slice(1)).toEqual(['Remove all its custom fields', 'Restart: the account unloads them', 'Check that they are gone']);
  });

  test('the steps follow the engine: one under way, the ones before done, waits as notes', () => {
    const steps = dataModel.publishSteps('Pet', { action: 'createObject', changes: [ch('add', 'age')] });
    const flow = dataModel.followSteps(steps);
    const now = () => steps.map((s) => `${s.state}${s.note ? `(${s.note})` : ''}`).join(' ');
    expect(now()).toBe('now todo todo todo todo todo');
    flow.on('unavailable', { seconds: 6 });
    expect(now()).toBe('now(the account is still restarting · 6 s) todo todo todo todo todo');
    flow.on('sending', { what: 'object' });
    expect(now()).toBe('done now todo todo todo todo');
    flow.on('written', { what: 'object', outcome: 'unknown' });
    flow.on('restarting', { seconds: 12 });
    expect(now()).toBe('done done now(12 s) todo todo todo');
    flow.on('restarted', { seconds: 28 });
    expect(now()).toBe('done done done(back after 28 s) now todo todo');
    // A read before the fields meets a server still starting: a note, then it goes on.
    flow.on('restarting', { seconds: 31 });
    expect(now()).toBe('done done done(back after 28 s) now(the account is still restarting · 31 s) todo todo');
    flow.on('restarted', { seconds: 34 });
    flow.on('sending', { what: 'fields' });
    expect(now()).toBe('done done done(back after 28 s) now todo todo');
    flow.on('written', { what: 'fields' });
    flow.on('restarting', { seconds: 9 });
    flow.on('restarted', { seconds: 25 });
    flow.on('verifying');
    expect(now()).toBe('done done done(back after 28 s) done done(back after 25 s) now');
    flow.on('verified', { fields: 1, problems: 0 });
    flow.done();
    expect(now()).toBe('done done done(back after 28 s) done done(back after 25 s) done(1 field live)');
  });
});

describe('the Data model tab', () => {
  test('lists the platform\'s objects before anything is pulled, with built-in fields and load errors', async () => {
    fake.state.records[2].active = false;
    fake.state.records[2].status = 'Index sync error: E11000 duplicate key error collection: calendars index: calendarCode_1';
    const st = await settled();
    expect(st.objects.map((o) => [o.name, o.kind, Boolean(o.local)])).toEqual([['Calendar', 'standard', false], ['Deal', 'standard', false], ['Partner', 'custom', false]]);
    const deal = objectOf(st, 'Deal');
    expect(deal.remote.doc.fields.tags.type).toEqual(['string']);
    expect(deal.builtIns.map((b) => b.route)).toEqual(['dealName', 'stage', 'denied.details']);
    expect(objectOf(st, 'Calendar').remote.record).toMatchObject({ state: 'indexError', active: false });
    expect(st.remote.models).toEqual(expect.arrayContaining(['Contact', 'Partner', 'Stage']));
    expect((await call(api(`?since=${st.sig}`))).data).toEqual({ sig: st.sig, same: true });
    expect(JSON.stringify(st)).not.toContain(KEY);
  });

  test('pulls one clean file per object, which then matches the platform', async () => {
    await settled();
    const r = await call(api('/pull'), { method: 'POST', body: {} });
    expect(r.data.written).toEqual(['Calendar', 'Deal', 'Partner']);
    expect(readDoc('Partner')).toMatchObject({ object: 'Partner', kind: 'custom', version: '2026-11-02T00:00:00.000Z' });
    expect(readDoc('Partner').fields.email).toEqual({ type: 'string', unique: true });
    const st = await settled();
    for (const o of st.objects) {
      expect([o.name, o.changes, o.conflict, o.problems]).toEqual([o.name, 0, null, []]);
    }
    expect((await call(api('/pull'), { method: 'POST', body: { objects: ['Nope'] } })).data.skipped).toEqual([{ name: 'Nope', why: 'not on the platform: nothing to pull' }]);
  });

  test('shows what an edit changes and checks the file as it is written', async () => {
    await settled();
    await call(api('/pull'), { method: 'POST', body: { objects: ['Deal'] } });
    const doc = readDoc('Deal');
    doc.fields.website = { label: 'Website', type: 'string' };
    doc.fields.code.label = 'Deal code';
    delete doc.fields.tags;
    doc.fields.default = { label: 'Default', type: 'string' };
    doc.fields.owner = { label: 'Owner', type: 'objectid', ref: 'Nope' };
    doc.overrides['denied.reason'].enum = [];
    await writeDoc('Deal', doc);
    const deal = objectOf(await settled(), 'Deal');
    // A field with an error still reads as changed, not as removed.
    expect(deal.diff).toEqual({
      website: { state: 'added' },
      default: { state: 'added' },
      owner: { state: 'added' },
      code: { state: 'changed', keys: ['label'] },
      'denied.reason': { state: 'changed', keys: ['enum'] },
      tags: { state: 'removed' },
    });
    const errors = deal.problems.filter((p) => p.level === 'error').map((p) => [p.route, p.text]);
    expect(errors).toEqual([
      ['default', expect.stringMatching(/reserved word/)],
      ['owner', expect.stringMatching(/No object named "Nope"/)],
      ['denied.reason', expect.stringMatching(/"enum" must be a non-empty list/)],
    ]);
    const stale = await call(api('/Deal/file'), { method: 'POST', body: { text: '{}', baseMtime: 1 } });
    expect(stale.status).toBe(409);
    const secret = await call(api('/Deal/file'), { method: 'POST', body: { text: `{"x":"${KEY}"}` } });
    expect(secret.status).toBe(422);
    expect((await call(api('/profile/file'))).status).toBe(400);
    expect((await call(api('/..%2Fx/file'))).status).toBe(404);
  });

  test('previews with the platform\'s checks: a new required rule needs its own yes, a unique rule over repeated values is blocked', async () => {
    await settled();
    await call(api('/pull'), { method: 'POST', body: { objects: ['Deal'] } });
    const doc = readDoc('Deal');
    doc.fields.code.required = true;
    await writeDoc('Deal', doc);
    let r = await call(api('/preview'), { method: 'POST', body: { objects: [{ name: 'Deal' }] } });
    expect(r.status).toBe(200);
    const [deal] = r.data.objects;
    expect(deal).toMatchObject({ object: 'Deal', level: 'yes', action: 'update', version: '2026-11-01T00:00:00.000Z', blockers: [] });
    expect(deal.needsYes).toEqual([expect.stringMatching(/^1 saved Deal record\(s\) have no value in customFields\.code/)]);
    expect(deal.changes).toEqual([expect.objectContaining({ change: 'update', route: 'code', after: expect.objectContaining({ required: true }) })]);
    doc.fields.code.unique = true;
    await writeDoc('Deal', doc);
    r = await call(api('/preview'), { method: 'POST', body: { objects: [{ name: 'Deal' }] } });
    expect(r.data.objects[0].level).toBe('blocked');
    expect(r.data.objects[0].blockers.join(' ')).toMatch(/repeat values in customFields\.code \(A1\)/);
    expect(fake.state.calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });

  test('publishes what was previewed, one write and one restart per object, and rewrites each file from the platform', async () => {
    await settled();
    await call(api('/pull'), { method: 'POST', body: {} });
    const deal = readDoc('Deal');
    deal.fields.website = { label: 'Website', type: 'string' };
    await writeDoc('Deal', deal);
    const partner = readDoc('Partner');
    partner.fields.owner.label = 'Account owner';
    await writeDoc('Partner', partner);
    const pre = await call(api('/preview'), { method: 'POST', body: { objects: [{ name: 'Deal' }, { name: 'Partner' }] } });
    expect(pre.data.objects.map((o) => [o.object, o.level])).toEqual([['Deal', 'safe'], ['Partner', 'safe']]);
    const started = await call(api('/publish'), { method: 'POST', body: { objects: [{ name: 'Deal' }, { name: 'Partner' }] } });
    expect(started.status).toBe(202);
    const job = await finish(started.data.job);
    expect(job).toMatchObject({ status: 'done', kind: 'datamodel', result: { ok: 2, failed: 0, skipped: 0 } });
    expect(job.progress.items.Deal).toMatchObject({ state: 'done', fields: 4 });
    const writes = fake.state.calls.filter((c) => c.method !== 'GET');
    expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual([`PATCH /v2/customfield/${DEAL_ID}`, `PATCH /v2/customfield/${PARTNER_ID}`]);
    expect(writes[0].body.customFields.website).toEqual({ isCustomField: true, label: 'Website', type: 'string' });
    expect(writes[0].body.overrides.denied.reason.enum).toEqual(['Price', 'Timing']);
    expect(writes[1].body.overrides.email).toEqual({ isCustomField: true, type: 'string', unique: true, sparse: true });
    expect(readDoc('Deal').version).toBe(fake.state.records[0].updatedAt);
    const st = await settled();
    expect(st.objects.map((o) => [o.name, o.changes, o.conflict])).toEqual([['Calendar', 0, null], ['Deal', 0, null], ['Partner', 0, null]]);
  });

  test('refuses to publish without a preview, without the separate yes, or after the file changed', async () => {
    await settled();
    await call(api('/pull'), { method: 'POST', body: { objects: ['Deal'] } });
    const doc = readDoc('Deal');
    doc.fields.code.required = true;
    await writeDoc('Deal', doc);
    const run = async (body) => finish((await call(api('/publish'), { method: 'POST', body })).data.job);
    let job = await run({ objects: [{ name: 'Deal', accept: true }] });
    expect(job.progress.items.Deal).toMatchObject({ state: 'failed', error: expect.stringMatching(/Open Publish again/) });
    await call(api('/preview'), { method: 'POST', body: { objects: [{ name: 'Deal' }] } });
    job = await run({ objects: [{ name: 'Deal' }] });
    expect(job.progress.items.Deal.error).toMatch(/needs its own yes/);
    await call(api('/preview'), { method: 'POST', body: { objects: [{ name: 'Deal' }] } });
    doc.fields.code.label = 'Changed after the preview';
    await writeDoc('Deal', doc);
    job = await run({ objects: [{ name: 'Deal', accept: true }] });
    expect(job.progress.items.Deal.error).toMatch(/changed after the preview/);
    expect(fake.state.calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });

  test('a change made on the platform after the pull is a conflict, and publishing it is blocked', async () => {
    await settled();
    await call(api('/pull'), { method: 'POST', body: { objects: ['Deal'] } });
    const doc = readDoc('Deal');
    doc.fields.code.label = 'Mine';
    await writeDoc('Deal', doc);
    fake.state.records[0].customFields.fromTheApp = { isCustomField: true, type: 'string' };
    fake.state.records[0].updatedAt = '2026-12-01T09:00:00.000Z';
    await call(api('/refresh'), { method: 'POST', body: {} });
    const deal = objectOf(await settled(), 'Deal');
    expect(deal.conflict).toMatch(/changed this object on the platform after this file was pulled/);
    const r = await call(api('/preview'), { method: 'POST', body: { objects: [{ name: 'Deal' }] } });
    expect(r.data.objects[0].level).toBe('blocked');
  });

  test('a new custom object goes first, takes two restarts, and its file follows the name the platform stored', async () => {
    await settled();
    await call(api('/pull'), { method: 'POST', body: { objects: ['Deal'] } });
    expect((await call(api('/new'), { method: 'POST', body: { object: 'Vehicles', kind: 'custom' } })).status).toBe(201);
    await writeDoc('Vehicles', { object: 'Vehicles', kind: 'custom', version: null, fields: { plate: { label: 'Plate', type: 'string', required: true }, owner: { label: 'Owner', type: 'objectid', ref: 'Partner' } } });
    const deal = readDoc('Deal');
    deal.fields.vehicle = { label: 'Vehicle', type: 'objectid', ref: 'Vehicles' };
    await writeDoc('Deal', deal);
    const st = await settled();
    expect(objectOf(st, 'Deal').problems).toEqual([]);
    const pre = await call(api('/preview'), { method: 'POST', body: { objects: [{ name: 'Deal' }, { name: 'Vehicles' }] } });
    expect(pre.data.objects.map((o) => [o.object, o.action, o.restarts])).toEqual([['Vehicles', 'createObject', 2], ['Deal', 'update', 1]]);
    expect(pre.data.objects[0].notes.join(' ')).toMatch(/singular/);
    const job = await finish((await call(api('/publish'), { method: 'POST', body: { objects: [{ name: 'Vehicles' }] } })).data.job);
    expect(job.progress.items.Vehicles).toMatchObject({ state: 'done', stored: 'Vehicle', written: 2 });
    expect(fake.state.cobs.map((c) => c.modelName)).toEqual(['Partner', 'Vehicle']);
    expect(fs.existsSync(fileOf('Vehicles'))).toBe(false);
    expect(readDoc('Vehicle')).toMatchObject({ object: 'Vehicle', kind: 'custom', fields: { plate: { label: 'Plate', type: 'string', required: true } } });
  });

  test('a restart that cuts the write\'s answer off (502 from the gateway) is waited out and verified, not shown as a failure', async () => {
    fake.state.gateway = true;
    fake.state.cutWrites = true;
    await settled();
    await call(api('/pull'), { method: 'POST', body: { objects: ['Deal'] } });
    expect((await call(api('/new'), { method: 'POST', body: { object: 'Pet', kind: 'custom' } })).status).toBe(201);
    await writeDoc('Pet', { object: 'Pet', kind: 'custom', version: null, fields: { age: { label: 'Age', type: 'number' } } });
    const deal = readDoc('Deal');
    deal.fields.pet = { label: 'Pet', type: 'objectid', ref: 'Pet' };
    await writeDoc('Deal', deal);
    await call(api('/preview'), { method: 'POST', body: { objects: [{ name: 'Pet' }, { name: 'Deal' }] } });
    // The second object starts while the gateway may still answer for the first restart.
    const job = await finish((await call(api('/publish'), { method: 'POST', body: { objects: [{ name: 'Pet' }, { name: 'Deal' }] } })).data.job);
    expect(job).toMatchObject({ status: 'done', result: { ok: 2, failed: 0, skipped: 0 } });
    expect(job.progress.items.Pet).toMatchObject({ state: 'done', written: 2 });
    expect(job.progress.items.Deal).toMatchObject({ state: 'done', written: 1 });
    expect(job.progress.items.Pet.error).toBeUndefined();
    // The dialog said what it was doing: the object, its restart, its fields, their restart.
    expect(job.progress.items.Pet.steps.map((s) => [s.text, s.state])).toEqual([
      ['Check against the account', 'done'],
      ['Create the object Pet', 'done'],
      ['Restart 1 of 2: the account loads Pet', 'done'],
      ['Send its fields: age', 'done'],
      ['Restart 2 of 2: the account loads the fields', 'done'],
      ['Check that the fields are live', 'done'],
    ]);
    expect(job.progress.items.Pet.steps.map((s) => s.note)).toEqual(['', '', expect.stringMatching(/^back after \d+ s$/), '', expect.stringMatching(/^back after \d+ s$/), '1 field live']);
    expect(job.progress.items.Deal.steps.map((s) => s.text)).toEqual(['Check against the account', 'Send the changes: add pet', 'Restart: the account loads them', 'Check that the fields are live']);
    expect(job.lines.join('\n')).toMatch(/restarted before answering/);
    expect(JSON.stringify(job)).not.toContain('Bad Gateway');
    expect(fake.state.calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`)).toEqual(['POST /v2/cob', 'POST /v2/customfield', `PATCH /v2/customfield/${DEAL_ID}`]);
    expect(readDoc('Pet').version).toBe(fake.state.records.find((r) => r.objectAssigned === 'Pet').updatedAt);
    expect(readDoc('Deal').fields.pet).toEqual({ label: 'Pet', type: 'objectid', ref: 'Pet' });
  });

  test('a new object whose fields are refused shows where it stopped: object created, fields not', async () => {
    await settled();
    expect((await call(api('/new'), { method: 'POST', body: { object: 'Pet', kind: 'custom' } })).status).toBe(201);
    await writeDoc('Pet', { object: 'Pet', kind: 'custom', version: null, fields: { age: { label: 'Age', type: 'number' } } });
    await call(api('/preview'), { method: 'POST', body: { objects: [{ name: 'Pet' }] } });
    fake.state.rejectWrite = 'The type is required in customFields.';
    const job = await finish((await call(api('/publish'), { method: 'POST', body: { objects: [{ name: 'Pet' }] } })).data.job);
    const pet = job.progress.items.Pet;
    expect(pet.steps.map((s) => s.state)).toEqual(['done', 'done', 'done', 'failed', 'todo', 'todo']);
    expect(pet.steps[3].text).toBe('Send its fields: age');
    expect(pet.error).toBe('POST /v2/customfield answered 400: The type is required in customFields.');
    expect(fake.state.cobs.map((c) => c.modelName)).toContain('Pet');
  });

  test('an account still restarting when Publish starts is waited for before the checks', async () => {
    fake.state.gateway = true;
    await settled();
    await call(api('/pull'), { method: 'POST', body: { objects: ['Deal'] } });
    const deal = readDoc('Deal');
    deal.fields.website = { label: 'Website', type: 'string' };
    await writeDoc('Deal', deal);
    await call(api('/preview'), { method: 'POST', body: { objects: [{ name: 'Deal' }] } });
    fake.state.restartAt = fake.now() - 1;
    fake.state.bootedAt = fake.now() + 20000;
    const job = await finish((await call(api('/publish'), { method: 'POST', body: { objects: [{ name: 'Deal' }] } })).data.job);
    expect(job.progress.items.Deal).toMatchObject({ state: 'done', written: 1 });
    expect(job.progress.items.Deal.waiting).toBeGreaterThan(0);
  });

  test('an object created without its fields (a publish cut short) gets them as a plain change', async () => {
    // What a cut-off publish left behind: the object exists, with no fields; the file has them.
    fake.state.cobs.push({ _id: 'e'.repeat(24), modelName: 'Pet', active: true });
    fake.state.live.Pet = { createdAt: { type: 'date' } };
    fs.mkdirSync(path.dirname(fileOf('Pet')), { recursive: true });
    fs.writeFileSync(fileOf('Pet'), `${JSON.stringify({ object: 'Pet', kind: 'custom', version: null, fields: { age: { label: 'Age', type: 'number' } } }, null, 2)}\n`);
    expect(objectOf(await settled(), 'Pet')).toMatchObject({ kind: 'custom', changes: 1, conflict: null });
    const pre = await call(api('/preview'), { method: 'POST', body: { objects: [{ name: 'Pet' }] } });
    expect(pre.data.objects[0]).toMatchObject({ object: 'Pet', action: 'create', restarts: 1, level: 'safe' });
    const job = await finish((await call(api('/publish'), { method: 'POST', body: { objects: [{ name: 'Pet' }] } })).data.job);
    expect(job.progress.items.Pet).toMatchObject({ state: 'done', written: 1 });
    expect(fake.state.calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`)).toEqual(['POST /v2/customfield']);
  });

  test('removing every field of a custom object deletes its Custom Field record and keeps the object', async () => {
    await settled();
    await call(api('/pull'), { method: 'POST', body: { objects: ['Partner'] } });
    const doc = readDoc('Partner');
    doc.fields = {};
    await writeDoc('Partner', doc);
    const pre = await call(api('/preview'), { method: 'POST', body: { objects: [{ name: 'Partner' }] } });
    expect(pre.data.objects[0]).toMatchObject({ action: 'delete', restarts: 1 });
    expect(pre.data.objects[0].changes.map((c) => `${c.change} ${c.route}`)).toEqual(['remove companyName', 'remove email', 'remove owner']);
    const job = await finish((await call(api('/publish'), { method: 'POST', body: { objects: [{ name: 'Partner' }] } })).data.job);
    expect(job.progress.items.Partner.state).toBe('done');
    expect(job.progress.items.Partner.steps.map((s) => s.text).slice(1)).toEqual(['Remove all its custom fields', 'Restart: the account unloads them', 'Check that they are gone']);
    expect(fake.state.calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`)).toEqual([`DELETE /v2/customfield/${PARTNER_ID}`]);
    expect(fake.state.cobs.map((c) => c.modelName)).toContain('Partner');
    expect(readDoc('Partner')).toEqual({ object: 'Partner', kind: 'custom', version: null, fields: {} });
    expect(objectOf(await settled(), 'Partner')).toMatchObject({ changes: 0, conflict: null, remote: { cob: { active: true }, record: null } });
  });

  test('an object the server switched off can be turned back on from Publish', async () => {
    fake.state.records[2].active = false;
    fake.state.records[2].status = 'Index sync error: E11000 duplicate key';
    await settled();
    await call(api('/pull'), { method: 'POST', body: { objects: ['Calendar'] } });
    let r = await call(api('/preview'), { method: 'POST', body: { objects: [{ name: 'Calendar' }] } });
    expect(r.data.objects[0].blockers).toEqual(['Nothing to publish: the file matches the platform.']);
    r = await call(api('/preview'), { method: 'POST', body: { objects: [{ name: 'Calendar', reactivate: true }] } });
    // The engine warns that an index error comes back unless the repeated values are fixed.
    expect(r.data.objects[0]).toMatchObject({ level: 'warn', reactivate: { on: true } });
    expect(r.data.objects[0].notes.join(' ')).toMatch(/switches it off again/);
    const job = await finish((await call(api('/publish'), { method: 'POST', body: { objects: [{ name: 'Calendar', reactivate: true }] } })).data.job);
    expect(job.progress.items.Calendar.state).toBe('done');
    const write = fake.state.calls.find((c) => c.method === 'PATCH');
    expect(write.body.active).toBe(true);
  });

  test('drafts: fields for an object of the platform, names checked, and a draft deleted', async () => {
    await settled();
    expect((await call(api('/new'), { method: 'POST', body: { object: 'Contact', kind: 'standard' } })).status).toBe(201);
    expect(readDoc('Contact')).toEqual({ object: 'Contact', kind: 'standard', version: null, fields: {}, overrides: {} });
    expect((await call(api('/new'), { method: 'POST', body: { object: 'Contact', kind: 'standard' } })).status).toBe(409);
    expect((await call(api('/new'), { method: 'POST', body: { object: 'Nothing', kind: 'standard' } })).status).toBe(404);
    expect((await call(api('/new'), { method: 'POST', body: { object: 'Test', kind: 'custom' } })).data.error).toMatch(/reserved/);
    expect((await call(api('/new'), { method: 'POST', body: { object: 'Deal', kind: 'standard' } })).status).toBe(409);
    const st = await settled();
    expect(objectOf(st, 'Contact')).toMatchObject({ kind: 'standard', changes: 0, conflict: null });
    expect((await call(api('/Contact'), { method: 'DELETE' })).status).toBe(200);
    expect(fs.existsSync(fileOf('Contact'))).toBe(false);
  });

  test('tells the agent which object and field are open, and that only Publish sends them', () => {
    fs.mkdirSync(path.join(root, 'accounts', D, 'objects'), { recursive: true });
    fs.writeFileSync(fileOf('Deal'), '{}');
    const ctx = workspace.describeContext(root, D, { kind: 'objects', name: 'Deal', field: 'denied.reason', view: 'fields' });
    expect(ctx).toEqual({ kind: 'objects', name: 'Deal', pulled: true, field: 'denied.reason', view: 'fields' });
    const note = workspace.contextNote(D, ctx);
    expect(note).toContain(`accounts/${D}/objects/Deal.json`);
    expect(note).toContain('field "denied.reason"');
    expect(note).toContain('only when the person presses Publish');
    expect(workspace.contextNote(D, workspace.describeContext(root, D, { kind: 'objects', name: 'Lead' }))).toContain('not pulled yet');
    expect(workspace.describeContext(root, D, { kind: 'objects', name: '../x' })).toBeNull();
    expect(workspace.describeContext(root, D, { kind: 'objects', name: 'Deal', field: 'a b' })).toEqual({ kind: 'objects', name: 'Deal', pulled: true });
  });
});
