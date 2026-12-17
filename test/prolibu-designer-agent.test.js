/* global describe, test, expect, beforeEach, afterEach */
const fs = require('fs');
const os = require('os');
const path = require('path');
const designer = require('../.claude/skills/prolibu-designer-agent/scripts/designer');
const tokens = require('../.claude/skills/prolibu-designer-agent/scripts/design-tokens');

const D = 'dev99.example.com';
const KEY = 'SECRETKEY123';
const hex = (c) => c.repeat(24);
const AGENT = hex('a');
const BRAND = hex('b');
const GENERAL = hex('c');
const PROMPT = hex('d');
const WS = hex('e');
const WS_PRIMARY = hex('9');
const FOLDER = hex('1');
const PUB = hex('2');
const PRIV = hex('3');
const ATTACH = hex('4');
const ACT_SKILLS = hex('5');
const ROLE_CHAT = hex('6');
const ROLE_SALES = hex('7');
const ME = hex('8');
const NEW_ID = hex('f');

const VALID_BLOCK = { tokens: { color: { primary: '#112233' }, font: { heading: { family: 'Inter', weight: 700 } } } };
const block = (obj) => `\n\n\`\`\`json design-tokens\n${JSON.stringify(obj)}\n\`\`\`\n`;

let rootDir;
let out;
let err;
let calls;
let state;

function respond(status, body) {
  return { status, text: async () => JSON.stringify(body) };
}

// Mongo-like matcher for the filters the script sends: $and, $or, $in, $ne, $regex, null, array contains.
function matches(doc, q) {
  return Object.entries(q || {}).every(([k, cond]) => {
    if (k === '$and') return cond.every((c) => matches(doc, c));
    if (k === '$or') return cond.some((c) => matches(doc, c));
    const v = doc[k];
    if (cond === null) return v === null || v === undefined;
    if (cond && typeof cond === 'object') {
      if (cond.$in) return cond.$in.map(String).includes(String(v));
      if ('$ne' in cond) return v !== cond.$ne;
      if (cond.$regex) return new RegExp(cond.$regex).test(String(v || ''));
    }
    if (Array.isArray(v)) return v.map(String).includes(String(cond));
    return String(v) === String(cond);
  });
}

// Shaped after the live server: lists answer {pagination, data}; a create without workspace lands
// in the creator's primary one; PATCH replaces arrays whole and `null` clears a field; resources
// the saver cannot read answer 403 and record attachments 400.
async function fakeFetch(url, init) {
  const u = new URL(url);
  const body = init.body && JSON.parse(init.body);
  calls.push({ method: init.method, path: u.pathname, query: Object.fromEntries(u.searchParams), body });
  if (u.pathname === '/v2/user/me') return respond(200, { profile: { _id: ME, email: 'admin@example.com', isAdmin: true, primaryWorkspace: WS_PRIMARY } });
  if (u.pathname === '/v2/aichat/designer/models') return respond(200, state.models);
  if (u.pathname === '/v2/preference/read') return respond(200, { preference: { security: { permissionsMode: { resourceAccessMode: state.mode } } } });
  if (u.pathname === '/v2/aichat/designer/catalog') return respond(state.catalog.status, state.catalog.body);
  const m = u.pathname.match(/^\/v2\/([a-z]+)(?:\/([^/]+))?$/);
  if (!m) return respond(404, { error: 'unexpected' });
  const [, object, id] = m;
  const table = state[object];
  if (!table) return respond(404, { error: `no ${object}` });
  if (init.method === 'GET' && !id) {
    const xq = u.searchParams.get('xquery') ? JSON.parse(u.searchParams.get('xquery')) : {};
    const rows = Object.values(table).filter((d) => matches(d, xq));
    const limit = Number(u.searchParams.get('limit') || 20);
    return respond(200, { pagination: { count: rows.length }, data: rows.slice(0, limit) });
  }
  if (init.method === 'GET') {
    const doc = table[id] || Object.values(table).find((d) => d.workspaceCode === id);
    return doc ? respond(200, doc) : respond(404, { error: 'not found' });
  }
  if (object === 'skill' && body && body.resources) {
    const docs = body.resources.map((r) => state.file[r]);
    if (body.resources.length > 20) return respond(400, { error: 'Máximo 20 recursos por skill.' });
    if (docs.some((f) => f && f.apiFile)) return respond(400, { error: 'Un archivo adjunto a otro registro no puede ser recurso de una skill.' });
    if (state.serverDenies || docs.some((f) => !f)) return respond(403, { error: 'No tienes acceso a uno de los recursos.' });
  }
  if (init.method === 'POST') {
    const doc = { active: true, ...body, _id: NEW_ID, skillCode: 'SKL-NEW', updatedAt: 'T1' };
    if (!doc.workspace) doc.workspace = WS_PRIMARY;
    table[NEW_ID] = doc;
    return respond(201, doc);
  }
  if (init.method === 'PATCH' && table[id]) {
    const next = { ...table[id], ...body, updatedAt: `${table[id].updatedAt}+` };
    Object.keys(body).forEach((k) => { if (body[k] === null) delete next[k]; });
    if (state.dropOnPatch) delete next[state.dropOnPatch];
    table[id] = next;
    return respond(200, next);
  }
  return respond(404, { error: 'unexpected' });
}

const run = (argv) => designer.main([...argv.slice(0, 1), D, ...argv.slice(1)], {
  rootDir,
  fetchImpl: fakeFetch,
  stdout: { write: (s) => { out += s; } },
  stderr: { write: (s) => { err += s; } },
});
const json = () => JSON.parse(out);
const writes = () => calls.filter((c) => c.method !== 'GET');

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prolibu-designer-'));
  fs.mkdirSync(path.join(rootDir, 'accounts', D), { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'accounts', D, 'profile.json'), JSON.stringify({ apiKey: KEY }));
  out = '';
  err = '';
  calls = [];
  state = {
    mode: 'Strict',
    models: { default: 'm-medium', minTier: 'medium', options: [{ id: 'm-small', tier: 'small' }, { id: 'm-medium', tier: 'medium' }] },
    catalog: { status: 200, body: { workspace: { id: WS, name: 'Acme' }, locked: false, choices: [], brand: { name: 'Marca · Acme', tokens: VALID_BLOCK, warning: null }, skills: [], assets: [{ family: 'Image', folder: 'acme/image' }] } },
    aiagentprofile: {
      [AGENT]: {
        _id: AGENT, agentCode: 'AGT-1', agentName: 'Designer', surfaces: ['designStudio'], active: true, assignee: hex('0'), createdBy: ME,
        providerCredential: hex('0'), allowEveryone: { view: true }, collaborators: [], skills: [BRAND, GENERAL, PROMPT], actions: [ACT_SKILLS], updatedAt: 'A1',
      },
    },
    aiaction: { [ACT_SKILLS]: { _id: ACT_SKILLS, actionCode: 'use_design_skills', type: 'builtin', builtin: { tool: 'useDesignSkills' }, active: true } },
    skill: {
      [BRAND]: { _id: BRAND, skillCode: 'SKL-B', skillName: 'Marca · Acme', skillType: 'agent', classification: 'brand', workspace: WS, active: true, content: `Guide${block(VALID_BLOCK)}`, resources: [FOLDER], updatedAt: 'S1' },
      [GENERAL]: { _id: GENERAL, skillCode: 'SKL-G', skillName: 'Price tables', skillType: 'agent', classification: 'prices', active: true, content: 'Rule', resources: [], updatedAt: 'S2' },
      [PROMPT]: { _id: PROMPT, skillCode: 'SKL-P', skillName: 'Summary', skillType: 'prompt', active: true, content: 'x', updatedAt: 'S3' },
    },
    file: {
      [FOLDER]: { _id: FOLDER, filePath: 'designer-assets/acme/', type: 'Directory', createdBy: ME, isPublic: false },
      [PUB]: { _id: PUB, filePath: 'designer-assets/acme/image/a.jpg', type: 'File', family: 'Image', isPublic: true, createdBy: ME, apiFile: null, trashedAt: null },
      [PRIV]: { _id: PRIV, filePath: 'designer-assets/acme/image/b.jpg', type: 'File', family: 'Image', isPublic: false, createdBy: ME, apiFile: null, trashedAt: null },
      [ATTACH]: { _id: ATTACH, filePath: '.api/Deal/x/file.jpg', type: 'File', family: 'Image', isPublic: true, createdBy: ME, apiFile: true },
    },
    workspace: { [WS]: { _id: WS, workspaceName: 'Acme', workspaceCode: 'WOS-1', active: true }, [WS_PRIMARY]: { _id: WS_PRIMARY, workspaceName: 'Main', active: true } },
    role: {
      [ROLE_CHAT]: { _id: ROLE_CHAT, roleName: 'Access Permissions - AI Chat', permissions: ['Resource@AiChat.*'] },
      [ROLE_SALES]: { _id: ROLE_SALES, roleName: 'Sales', permissions: ['Resource@Deal.*'] },
    },
    user: {
      [hex('0')]: { _id: hex('0'), firstName: 'Agent', status: 'Active', ai: { enableAgenticProfile: true } },
      u1: { _id: 'u1', email: 'seller@example.com', status: 'Active', isAdmin: false, roles: [ROLE_SALES], primaryWorkspace: WS, sharedWorkspaces: [], selectableWorkspaces: [] },
      u2: { _id: 'u2', email: 'chat@example.com', status: 'Active', isAdmin: false, roles: [ROLE_SALES, ROLE_CHAT], primaryWorkspace: WS },
      u3: { _id: 'u3', email: 'noroles@example.com', status: 'Active', isAdmin: false, roles: [] },
    },
  };
});
afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

describe('design-tokens block (same rules as the platform)', () => {
  test('a valid block is split from the text the model reads', () => {
    const r = tokens.inspectContent(`# Guide\n${block(VALID_BLOCK)}`);
    expect(r).toMatchObject({ hasBlock: true, valid: true, text: '# Guide', tokenGroups: ['color', 'font'] });
  });
  test('each broken rule names the wrong value', () => {
    const bad = (t) => tokens.inspectContent(block({ tokens: t })).error;
    expect(bad({ color: { primary: 'blue' } })).toMatch(/tokens\.color\.primary/);
    expect(bad({ color: { primary: '#123' } })).toMatch(/#rrggbb/);
    expect(bad({ font: { h: { family: 'Inter' } } })).toMatch(/weight/);
    expect(bad({ font: { h: { family: 'Inter;x', weight: 400 } } })).toMatch(/family/);
    expect(bad({ logo: { main: { src: 'http://x.example.com/a.png', width: 10, height: 10 } } })).toMatch(/https/);
    expect(bad({ logo: { main: { src: 'https://x.example.com/a.png', width: 0, height: 10 } } })).toMatch(/width/);
    expect(bad({ space: { s: -1 } })).toMatch(/tokens\.space\.s/);
    expect(bad({ brand: { tagline: 'say "hi"' } })).toMatch(/quotes/);
    expect(bad({})).toMatch(/no groups/);
    expect(tokens.inspectContent(block({ tokens: { color: { a: '#000000' } }, photos: ['ftp://x'] })).error).toMatch(/photos\[0\]/);
    expect(tokens.inspectContent(block({ tokens: { color: { a: '#000000' } }, assets: { folder: '/a/../b/' } })).error).toMatch(/assets\.folder/);
  });
  test('an unclosed or non-JSON block is invalid; only the first of two counts', () => {
    expect(tokens.inspectContent('x\n```json design-tokens\n{"tokens":{}}').error).toMatch(/never closed/);
    expect(tokens.inspectContent(`x\n\`\`\`json design-tokens\n{bad\n\`\`\`\n`).error).toMatch(/not valid JSON/);
    const two = tokens.inspectContent(`x${block(VALID_BLOCK)}${block({ tokens: { color: { a: 'no' } } })}`);
    expect(two).toMatchObject({ valid: true, blocks: 2 });
  });
  test('text over 24000 characters is flagged as cut', () => {
    expect(tokens.inspectContent('a'.repeat(24001)).textCut).toBe(true);
    expect(tokens.inspectContent('a'.repeat(24000)).textCut).toBe(false);
  });
  test('withBlock replaces every block with one', () => {
    const c = tokens.withBlock(`Guide${block({ tokens: { color: { a: 'bad' } } })}`, VALID_BLOCK);
    expect(tokens.inspectContent(c)).toMatchObject({ valid: true, blocks: 1, text: 'Guide' });
    expect(tokens.withBlock(c, null)).toBe('Guide');
  });
});

describe('rules', () => {
  test('only "Marca · " with a workspace is the always-on brand', () => {
    expect(designer.classifySkill({ skillType: 'agent', skillName: 'Marca · Acme', workspace: WS, classification: 'x' })).toMatchObject({ role: 'brand', alwaysOn: true });
    const noWs = designer.classifySkill({ skillType: 'agent', skillName: 'Marca · Acme', classification: 'x' });
    expect(noWs).toMatchObject({ role: 'general', alwaysOn: false });
    expect(noWs.problems.join()).toMatch(/no workspace/);
    expect(designer.classifySkill({ skillType: 'agent', skillName: 'Marca - Acme', workspace: WS, classification: 'x' }).problems.join()).toMatch(/does not start exactly/);
    expect(designer.classifySkill({ skillType: 'prompt', skillName: 'Marca · Acme', workspace: WS }).role).toBe('ignored');
    expect(designer.classifySkill({ skillType: 'agent', skillName: 'Marca · Acme', workspace: WS, active: false, classification: 'x' }).role).toBe('ignored');
  });
  test('a brand with an invalid block is a problem, not a silent pass', () => {
    const c = designer.classifySkill({ skillType: 'agent', skillName: 'Marca · Acme', workspace: WS, classification: 'x', content: block({ tokens: { color: { a: 'red' } } }) });
    expect(c.problems.join()).toMatch(/invalid/);
  });
  test('resources the designer cannot use are explained', () => {
    expect(designer.classifyResource(PRIV, state.file[PRIV]).problems.join()).toMatch(/Private/);
    expect(designer.classifyResource(ATTACH, state.file[ATTACH]).problems.join()).toMatch(/record attachment/);
    expect(designer.classifyResource('x', { filePath: 'Trash/a.jpg', type: 'File', family: 'Image' }).problems.join()).toMatch(/trash/);
    expect(designer.classifyResource('x', { filePath: '/', type: 'Directory' }).problems.join()).toMatch(/root/);
    expect(designer.classifyResource('x', { filePath: 'designer-assets/a/doc.pdf', type: 'File', family: 'Document' }).problems.join()).toMatch(/Not an image/);
    expect(designer.classifyResource('x', undefined).kind).toBe('missing');
    expect(designer.classifyResource(PUB, state.file[PUB]).usable).toBe(true);
  });
  test('the three gates of the ✦ button', () => {
    const agent = state.aiagentprofile[AGENT];
    expect(designer.userGates({ user: { _id: 'x', isAdmin: true }, agent, rolePerms: [], strict: true }).canOpen).toBe(true);
    expect(designer.userGates({ user: { _id: 'x', roles: ['r'] }, agent, rolePerms: ['Resource@AiChat.*'], strict: true }).canOpen).toBe(true);
    expect(designer.userGates({ user: { _id: 'x', roles: ['r'] }, agent, rolePerms: ['Resource@Deal.*'], strict: true }).reasons.join()).toMatch(/AI chat/);
    expect(designer.userGates({ user: { _id: 'x', roles: [] }, agent, rolePerms: [], strict: true }).reasons.join()).toMatch(/Strict/);
    expect(designer.userGates({ user: { _id: 'x', roles: [] }, agent, rolePerms: [], strict: false }).canOpen).toBe(true);
    const closed = { ...agent, allowEveryone: { view: false } };
    expect(designer.userGates({ user: { _id: 'x', roles: [] }, agent: closed, rolePerms: [], strict: false }).reasons.join()).toMatch(/not open/);
    expect(designer.userGates({ user: { _id: String(ME), roles: [] }, agent: closed, rolePerms: [], strict: false }).canOpen).toBe(true);
    expect(designer.userGates({ user: { _id: 'x', isAdmin: true }, agent: null, rolePerms: [], strict: false }).canOpen).toBe(false);
  });
  test('catalog per workspace: its skills plus general ones, brand kept past the cap of 100', () => {
    const many = Array.from({ length: 120 }, (_, i) => ({ _id: `g${i}`, skillName: `G${i}`, skillType: 'agent', active: true }));
    const brand = { _id: 'b', skillName: 'Marca · Acme', skillType: 'agent', active: true, workspace: WS };
    const other = { _id: 'o', skillName: 'Marca · Other', skillType: 'agent', active: true, workspace: hex('d') };
    const cat = designer.catalogFor([...many, other, brand], WS);
    expect(cat.brand._id).toBe('b');
    expect(cat.skills).toHaveLength(100);
    expect(cat.skills.map((s) => s._id)).toContain('b');
    expect(cat.skills.map((s) => s._id)).not.toContain('o');
    expect(cat.truncated).toBe(true);
  });
});

describe('reads', () => {
  test('status: agent, brand per workspace, ignored prompt skill, resource counts', async () => {
    expect(await run(['status'])).toBe(0);
    const r = json();
    expect(r.served.skills.map((s) => s.role)).toEqual(['brand', 'general', 'ignored']);
    expect(r.served.actions.useDesignSkills).toBe(true);
    expect(r.whoCanOpen.rolesThatAllowAiChat).toEqual(['Access Permissions - AI Chat']);
    expect(calls.filter((c) => c.query.sort).every((c) => c.query.sort === '_id')).toBe(true);
  });
  test('status: no use_design_skills action and a small model are reported', async () => {
    state.aiagentprofile[AGENT].actions = [];
    state.aiagentprofile[AGENT].model = 'm-small';
    await run(['status']);
    expect(json().problems.join()).toMatch(/use_design_skills/);
    expect(json().warnings.join()).toMatch(/small model/);
  });
  test('status: no designer agent hides the button for everyone', async () => {
    state.aiagentprofile[AGENT].surfaces = [];
    await run(['status']);
    expect(json().problems.join()).toMatch(/hidden for everyone/);
  });
  test('skill: folder resource counts only public media of the folder owner', async () => {
    expect(await run(['skill', 'SKL-B'])).toBe(0);
    const r = json();
    expect(r.resources[0].assets).toEqual({ usable: 1, capped: false, privateOrHidden: 1 });
    expect(r.linkedToDesigner).toBe(true);
  });
  test('user: role without AI chat in Strict mode hides the button', async () => {
    await run(['user', 'seller@example.com']);
    expect(json().buttonShows).toBe(false);
    out = '';
    await run(['user', 'chat@example.com']);
    expect(json().buttonShows).toBe(true);
    expect(json().workspaces[0]).toMatchObject({ name: 'Acme', brand: 'Marca · Acme' });
  });
  test('catalog: 403/404 mean the button is hidden', async () => {
    state.catalog = { status: 404, body: { error: 'The designer is not set up in this account.' } };
    await run(['catalog']);
    expect(json()).toMatchObject({ status: 404, buttonHidden: true });
    expect(await run(['catalog', '--workspace', '{"$ne":1}'])).toBe(2);
  });
  test('the API key never reaches the output', async () => {
    state.skill[BRAND].skillName = `Marca · ${KEY}`;
    await run(['skill', BRAND]);
    expect(out).not.toContain(KEY);
  });
});

describe('writes', () => {
  const preview = async (plan) => {
    out = '';
    const code = await run(['preview', JSON.stringify(plan)]);
    return { code, r: code === 2 ? null : json() };
  };
  const apply = async (plan, version, extra = ['--confirmed']) => {
    out = '';
    return run(['apply', JSON.stringify(plan), '--version', version, ...extra]);
  };

  test('a new skill must say its workspace (null = general)', async () => {
    const { code, r } = await preview({ kind: 'skill', set: { skillName: 'Rules', classification: 'x' } });
    expect(code).toBe(3);
    expect(r.blockers.join()).toMatch(/workspace/);
    expect(writes()).toEqual([]);
  });
  test('a general skill is created and its primary workspace cleared', async () => {
    const plan = { kind: 'skill', set: { skillName: 'Rules', classification: 'x', content: 'Rule', workspace: null } };
    const { r } = await preview(plan);
    expect(r.role).toBe('general');
    expect(writes()).toEqual([]);
    expect(await apply(plan, r.version)).toBe(0);
    expect(writes().map((c) => [c.method, c.body.workspace])).toEqual([['POST', null], ['PATCH', null]]);
    expect(json()).toMatchObject({ saved: true, workspace: null, role: 'general' });
  });
  test('a brand skill gets its tokens block; an invalid block blocks the write', async () => {
    const bad = { kind: 'skill', set: { skillName: 'Marca · New', classification: 'x', content: 'G', workspace: 'WOS-1' }, tokens: { tokens: { color: { p: 'red' } } } };
    expect((await preview(bad)).code).toBe(3);
    const good = { ...bad, tokens: VALID_BLOCK };
    const { r } = await preview(good);
    expect(r).toMatchObject({ role: 'brand', alwaysOn: true, workspace: 'Acme' });
    expect(r.warnings.join()).toMatch(/already has the brand guide/);
    expect(await apply(good, r.version)).toBe(0);
    expect(state.skill[NEW_ID].workspace).toBe(WS);
    expect(tokens.inspectContent(state.skill[NEW_ID].content).valid).toBe(true);
  });
  test('apply refuses without --confirmed, with a stale version, and reports what did not save', async () => {
    const plan = { kind: 'skill', id: 'SKL-G', set: { classification: 'tables of prices' } };
    const { r } = await preview(plan);
    expect(await apply(plan, r.version, [])).toBe(2);
    expect(await apply(plan, 'old')).toBe(3);
    expect(writes()).toEqual([]);
    state.dropOnPatch = 'classification';
    expect(await apply(plan, r.version)).toBe(1);
    expect(json().problems.join()).toMatch(/classification/);
  });
  test('a duplicate name is blocked on create', async () => {
    const { code, r } = await preview({ kind: 'skill', set: { skillName: 'Price tables', classification: 'x', workspace: null } });
    expect(code).toBe(3);
    expect(r.blockers.join()).toMatch(/already exists/);
  });
  test('resources: unreadable files and attachments are blocked before the server refuses', async () => {
    const { code, r } = await preview({ kind: 'resources', skill: 'SKL-G', add: [ATTACH, hex('0')] });
    expect(code).toBe(3);
    expect(r.blockers.join()).toMatch(/record attachment/);
    expect(r.blockers.join()).toMatch(/cannot read/);
  });
  test('resources: more than 20 is blocked', async () => {
    state.skill[GENERAL].resources = Array.from({ length: 20 }, (_, i) => `${'0'.repeat(22)}${i.toString(16).padStart(2, '0')}`);
    const { code, r } = await preview({ kind: 'resources', skill: 'SKL-G', add: [PUB] });
    expect(code).toBe(3);
    expect(r.blockers.join()).toMatch(/at most 20/);
  });
  test('resources: paths resolve in the own drive, the whole list is sent, private files warn', async () => {
    const plan = { kind: 'resources', skill: 'SKL-G', add: ['/designer-assets/acme/image/a.jpg', PRIV] };
    const { r } = await preview(plan);
    expect(r.blockers).toEqual([]);
    expect(r.warnings.join()).toMatch(/Private/);
    expect(r.whoGetsThem).toMatch(/whatever their own drive access/);
    expect(await apply(plan, r.version)).toBe(0);
    expect(writes()[0].body).toEqual({ resources: [PUB, PRIV] });
  });
  test('resources: a 403 from the server writes nothing and says why', async () => {
    const plan = { kind: 'resources', skill: 'SKL-G', add: [PUB] };
    const { r } = await preview(plan);
    state.serverDenies = true;
    expect(await apply(plan, r.version)).toBe(3);
    expect(err).toMatch(/cannot read one of the files/);
    expect(state.skill[GENERAL].resources).toEqual([]);
  });
  test('link: add puts the skill in the agent list (whole list sent); remove takes it out', async () => {
    const plan = { kind: 'link', skill: NEW_ID, action: 'add' };
    state.skill[NEW_ID] = { _id: NEW_ID, skillCode: 'SKL-N', skillName: 'Rules 2', skillType: 'agent', classification: 'x', active: true, updatedAt: 'N1' };
    const { r } = await preview(plan);
    expect(r).toMatchObject({ position: 3, skillsAfter: 4 });
    expect(await apply(plan, r.version)).toBe(0);
    expect(writes()[0]).toMatchObject({ method: 'PATCH', path: `/v2/aiagentprofile/${AGENT}`, body: { skills: [BRAND, GENERAL, PROMPT, NEW_ID] } });
    const rm = { kind: 'link', skill: 'SKL-G', action: 'remove' };
    const p2 = await preview(rm);
    expect(await apply(rm, p2.r.version)).toBe(0);
    expect(state.aiagentprofile[AGENT].skills).toEqual([BRAND, PROMPT, NEW_ID]);
  });
  test('link: a prompt skill is blocked', async () => {
    const { code } = await preview({ kind: 'link', skill: 'SKL-P', action: 'add', position: 0 });
    expect(code).toBe(3);
  });
  test('bad plans are usage errors and send nothing', async () => {
    for (const plan of [{ kind: 'x' }, { kind: 'skill', set: { skillType: 'prompt' } }, { kind: 'skill', set: { workspace: { $ne: 1 } } },
      { kind: 'resources', skill: 'SKL-G' }, { kind: 'resources', skill: 'SKL-G', add: [{ $ne: 1 }] }, { kind: 'link', skill: 'SKL-G', action: 'move' }]) {
      calls = [];
      expect((await preview(plan)).code).toBe(2);
      expect(calls).toEqual([]);
    }
  });
});

describe('a brand for a local design draft', () => {
  const LOGO = 'iVBORw0KGgo=';
  const OUT = `accounts/${D}/design/cover/brand`;
  const outDir = () => path.join(rootDir, OUT);
  beforeEach(() => {
    state.catalog.body = {
      workspace: { id: WS, name: 'Acme' }, locked: false, choices: [],
      brand: { name: 'Marca · Acme', warning: null, tokens: { tokens: { color: { primary: '#112233' }, logo: { main: { src: `data:image/png;base64,${LOGO}`, width: 10, height: 10 } } }, photos: ['https://cdn.example.com/p.jpg'] } },
      skills: [
        { id: BRAND, name: 'Marca · Acme', classification: 'brand', general: false, alwaysOn: true },
        { id: GENERAL, name: 'Price tables', classification: 'prices', general: true, alwaysOn: false },
      ],
      assets: [{ url: 'https://cdn.example.com/a.jpg', family: 'Image', path: '/designer-assets/acme/a.jpg', mimeType: 'image/jpeg', description: 'Lobby' }],
    };
  });

  test('brands: one per workspace with a brand guide, nothing else', async () => {
    expect(await run(['brands'])).toBe(0);
    expect(json().brands).toEqual([{ workspace: WS, name: 'Acme', guide: 'Marca · Acme' }]);
    expect(writes()).toEqual([]);
  });

  test('designerInstructions reads the served agent\'s own instructions, and none without an active agent', async () => {
    const { createClient } = require('../.claude/skills/_shared/prolibu-api');
    const client = createClient({ domain: D, rootDir, fetchImpl: fakeFetch, stderr: { write() {} } });
    state.aiagentprofile[AGENT].instructions = '# Proposal designer\nAccount rules.';
    expect(await designer.designerInstructions(client)).toBe('# Proposal designer\nAccount rules.');
    state.aiagentprofile[AGENT].active = false;
    expect(await designer.designerInstructions(client)).toBeNull();
    expect(writes()).toEqual([]);
  });

  test('context writes what the designer loads, as the menu gives it: tokens, skill texts, assets', async () => {
    expect(await run(['context', '--workspace', WS, '--out', OUT])).toBe(0);
    const brand = JSON.parse(fs.readFileSync(path.join(outDir(), 'brand.json'), 'utf8'));
    expect(brand.workspace).toEqual({ id: WS, name: 'Acme' });
    // The brand's own tokens, unmerged: the editor's engine merges them over its base.
    expect(brand.tokens).toEqual({ color: { primary: '#112233' }, logo: { main: { src: `data:image/png;base64,${LOGO}`, width: 10, height: 10 } } });
    expect(brand.skills.map((s) => [s.id, s.alwaysOn, s.classification])).toEqual([[BRAND, true, 'brand'], [GENERAL, false, 'prices']]);
    const guide = fs.readFileSync(path.join(outDir(), brand.skills[0].file), 'utf8');
    expect(guide).toMatch(/Guide/);
    expect(guide).not.toMatch(/design-tokens/);
    const assets = JSON.parse(fs.readFileSync(path.join(outDir(), 'assets.json'), 'utf8'));
    expect(assets).toEqual(state.catalog.body.assets);
    expect(brand.assets).toMatchObject({ file: 'assets.json', images: 1, videos: 0 });
    expect(writes()).toEqual([]);
  });

  test('context replaces its own folder and refuses any other', async () => {
    fs.mkdirSync(path.join(outDir(), 'skills'), { recursive: true });
    fs.writeFileSync(path.join(outDir(), 'brand.json'), '{}');
    fs.writeFileSync(path.join(outDir(), 'skills', '09-old.md'), 'old');
    expect(await run(['context', '--workspace', WS, '--out', OUT])).toBe(0);
    expect(fs.existsSync(path.join(outDir(), 'skills', '09-old.md'))).toBe(false);
    const other = `accounts/${D}/design/cover`;
    fs.writeFileSync(path.join(rootDir, other, 'page-1.html'), '<p>mine</p>');
    expect(await run(['context', '--workspace', WS, '--out', other])).toBe(3);
    expect(fs.readFileSync(path.join(rootDir, other, 'page-1.html'), 'utf8')).toBe('<p>mine</p>');
  });

  test('context: --out outside the account or a bad id is a usage error and sends nothing', async () => {
    for (const argv of [['--workspace', WS, '--out', 'accounts/other.example.com/x'], ['--workspace', WS, '--out', `accounts/${D}/../../x`],
      ['--workspace', WS], ['--workspace', '{"$ne":1}', '--out', OUT]]) {
      calls = [];
      expect(await run(['context', ...argv])).toBe(2);
      expect(calls).toEqual([]);
    }
  });

  test('context: a menu that refuses is an API error and writes nothing', async () => {
    state.catalog = { status: 403, body: { error: 'no access' } };
    expect(await run(['context', '--workspace', WS, '--out', OUT])).toBe(1);
    expect(err).toMatch(/403/);
    expect(fs.existsSync(outDir())).toBe(false);
  });
});
