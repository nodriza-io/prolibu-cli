const fs = require('fs');
const os = require('os');
const path = require('path');
/* global describe, beforeAll, afterAll, it, expect */

const info = require('../cli/core/accountInfo');
const workspace = require('../cli/commands/ui/workspace');
const design = require('../cli/commands/ui/design');

const withEngine = design.available() ? it : it.skip;
const { createServer } = require('../cli/commands/ui/server');

const DOMAIN = 'qa.prolibu.com';
const OTHER = 'other.prolibu.com';
const SECRET = 'workspace-secret-key-987654';
const TOKEN = 'ws-token';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The platform as the ✦ designer's brands and menu see it (prolibu-designer-agent).
const WS = 'e'.repeat(24);
const BRAND_SKILL = 'b'.repeat(24);
const designerApi = { catalogStatus: 200 };
async function designerFetch(url) {
  const u = new URL(url);
  const reply = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
  if (u.pathname === '/v2/aiagentprofile') return reply(200, { data: [{ _id: 'a'.repeat(24), surfaces: ['designStudio'], active: true, skills: [BRAND_SKILL] }] });
  if (u.pathname === '/v2/skill') return reply(200, { data: [{ _id: BRAND_SKILL, skillName: 'Marca · Acme', skillType: 'agent', workspace: WS, active: true, content: 'Warm and calm.' }] });
  if (u.pathname === '/v2/workspace') return reply(200, { data: [{ _id: WS, workspaceName: 'Acme', active: true }] });
  if (u.pathname === '/v2/aichat/designer/catalog') {
    if (designerApi.catalogStatus !== 200) return reply(designerApi.catalogStatus, { error: 'no access' });
    return reply(200, { workspace: { id: WS, name: 'Acme' }, brand: { name: 'Marca · Acme', tokens: { tokens: { color: { primary: '#112233' } } } }, skills: [{ id: BRAND_SKILL, name: 'Marca · Acme', classification: 'brand', alwaysOn: true }], assets: [] });
  }
  return reply(404, { error: 'unexpected' });
}

describe('ui workspace: files, design drafts and previews', () => {
  let root;
  let server;
  let base;
  let sent;
  const acc = (...parts) => path.join(root, 'accounts', DOMAIN, ...parts);
  const put = (rel, text) => {
    const file = acc(...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  const call = async (p, opts = {}) => {
    const headers = { ...(opts.token === false ? {} : { 'x-ui-token': TOKEN }), ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}) };
    const res = await fetch(base + p, { method: opts.method || 'GET', headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body), redirect: 'manual' });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, data, text, headers: res.headers };
  };
  const work = (kind, name, rest) => `/api/accounts/${DOMAIN}/work/${kind}/${name}/${rest}`;
  const fileUrl = (kind, name, rel) => work(kind, name, `file?path=${encodeURIComponent(rel)}`);

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'prolibu-work-'));
    put('scripts/welcome/index.js', "module.exports = async () => 'hi';\n");
    put('scripts/welcome/lib/util.js', 'exports.x = 1;\n');
    put('scripts/welcome/config.json', '{}\n');
    put('scripts/welcome/node_modules/dep/index.js', 'x');
    put('scripts/welcome/.git/config', 'x');
    put('scripts/welcome/.prolibu-secrets/vtex.json', '{"token":"x"}');
    put('scripts/welcome/profile.json', '{"apiKey":"x"}');
    put('scripts/welcome/dist.zip', 'zip');
    put('scripts/welcome/logo.bin', Buffer.from([1, 2, 0, 3]));
    put('scripts/welcome/leaky.js', `const key = '${SECRET}';\n`);
    put('scripts/welcome/big.txt', 'a'.repeat(workspace.MAX_FILE + 10));
    put('outside.txt', 'outside the script');
    fs.symlinkSync(acc('outside.txt'), acc('scripts', 'welcome', 'link.txt'));
    put('sites/portal/public/index.html', '<!doctype html><html><head><title>Portal</title></head><body>portal</body></html>');
    put('sites/portal/public/app.js', 'console.log(1);\n');
    put('sites/portal/public/leaky.js', `fetch('/v2/x', { headers: { Authorization: 'Bearer ${SECRET}' } });\n`);
    put('sites/portal/src/main.js', '// source\n');
    put('sites/empty/readme.md', '# nothing to serve\n');
    info.writeApiKey(root, DOMAIN, SECRET);
    fs.mkdirSync(path.join(root, 'accounts', OTHER, 'sites', 'portal', 'public'), { recursive: true });
    fs.writeFileSync(path.join(root, 'accounts', OTHER, 'sites', 'portal', 'public', 'index.html'), '<html><head></head><body>other</body></html>');
    sent = [];
    const runtimeFactory = (opts) => ({
      opts,
      get state() { return { running: false, closed: false, started: true, permissionMode: opts.permissionMode, scopeEdits: opts.scopeEdits }; },
      send(text) { sent.push(text); setTimeout(() => opts.onEvent({ type: 'turn.done', subtype: 'success', numTurns: 1, durationMs: 1, costUsd: 0, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, error: null }), 5); },
      answer() { return false; },
      async setPermissionMode() {},
      async setModel() {},
      setScopeEdits() {},
      async interrupt() {},
      stop() {},
    });
    server = createServer({ rootDir: root, token: TOKEN, runtimeFactory, dataModelOpts: { fetchImpl: designerFetch }, authStatus: async () => ({ loggedIn: true, authMethod: 'claude.ai', email: 'me@example.com' }) });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    server.ai.closeAll();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('lists the files of a script without key files, secrets, git, packages or links', async () => {
    const r = await call(work('scripts', 'welcome', 'tree'));
    expect(r.status).toBe(200);
    const paths = r.data.files.map((f) => f.path);
    expect(paths).toEqual(['lib/util.js', 'big.txt', 'config.json', 'index.js', 'leaky.js', 'logo.bin']);
    expect(r.data.root).toBe(`accounts/${DOMAIN}/scripts/welcome`);
    expect(r.data.sig).toMatch(/^[0-9a-f]{16}$/);
    expect(r.data.preview).toBeNull();
    expect(JSON.stringify(r.data)).not.toContain(SECRET);
  });

  it('needs the page token and a real folder', async () => {
    expect((await call(work('scripts', 'welcome', 'tree'), { token: false })).status).toBe(401);
    expect((await call(fileUrl('scripts', 'welcome', 'index.js'), { token: false })).status).toBe(401);
    expect((await call(work('scripts', 'nope', 'tree'))).status).toBe(404);
    expect((await call(work('plugins', 'welcome', 'tree'))).status).toBe(404);
    expect((await call(`/api/accounts/missing.prolibu.com/work/scripts/welcome/tree`)).status).toBe(404);
    expect((await call(work('scripts', '..', 'tree'))).status).toBeGreaterThanOrEqual(400);
  });

  it('reads a text file and refuses everything else', async () => {
    const ok = await call(fileUrl('scripts', 'welcome', 'lib/util.js'));
    expect(ok.status).toBe(200);
    expect(ok.data.text).toBe('exports.x = 1;\n');
    expect(typeof ok.data.mtime).toBe('number');
    expect((await call(fileUrl('scripts', 'welcome', 'missing.js'))).status).toBe(404);
    expect((await call(fileUrl('scripts', 'welcome', 'logo.bin'))).status).toBe(415);
    expect((await call(fileUrl('scripts', 'welcome', 'big.txt'))).status).toBe(413);
    for (const rel of ['../../outside.txt', '../welcome/index.js', 'lib/../../../outside.txt', '/etc/hosts', 'lib\\util.js', 'profile.json', 'PROFILE.dev.json', '.prolibu-secrets/vtex.json', '.git/config', 'node_modules/dep/index.js', '']) {
      const r = await call(fileUrl('scripts', 'welcome', rel));
      expect([rel, r.status]).toEqual([rel, 400]);
      expect(r.text).not.toContain('apiKey');
    }
    // A link that leaves the folder is not followed.
    const link = await call(fileUrl('scripts', 'welcome', 'link.txt'));
    expect(link.status).toBe(400);
    expect(link.text).not.toContain('outside the script');
  });

  it('never shows a file that holds the account key', async () => {
    const r = await call(fileUrl('scripts', 'welcome', 'leaky.js'));
    expect(r.status).toBe(422);
    expect(r.text).not.toContain(SECRET);
    expect(r.data.error).toMatch(/API key/);
  });

  it('saves a file, and refuses to overwrite one that changed on disk', async () => {
    const first = await call(fileUrl('scripts', 'welcome', 'index.js'));
    const saved = await call(work('scripts', 'welcome', 'file'), { method: 'POST', body: { path: 'index.js', text: 'module.exports = 1;\n', baseMtime: first.data.mtime } });
    expect(saved.status).toBe(200);
    expect(fs.readFileSync(acc('scripts', 'welcome', 'index.js'), 'utf8')).toBe('module.exports = 1;\n');
    expect(saved.data.mtime).toBeGreaterThanOrEqual(first.data.mtime);
    // Someone else (the agent, an editor) writes the file.
    await sleep(15);
    fs.writeFileSync(acc('scripts', 'welcome', 'index.js'), 'module.exports = 2;\n');
    const stale = await call(work('scripts', 'welcome', 'file'), { method: 'POST', body: { path: 'index.js', text: 'mine', baseMtime: saved.data.mtime } });
    expect(stale.status).toBe(409);
    expect(fs.readFileSync(acc('scripts', 'welcome', 'index.js'), 'utf8')).toBe('module.exports = 2;\n');
    // Without baseMtime the person chose to overwrite.
    expect((await call(work('scripts', 'welcome', 'file'), { method: 'POST', body: { path: 'index.js', text: 'mine\n' } })).status).toBe(200);
  });

  it('changes the tree signature when a file is saved or added', async () => {
    const before = (await call(work('scripts', 'welcome', 'tree'))).data.sig;
    await sleep(15);
    const made = await call(work('scripts', 'welcome', 'file'), { method: 'POST', body: { path: 'lib/deep/new.js', text: '// new\n', create: true } });
    expect(made.status).toBe(200);
    expect(fs.existsSync(acc('scripts', 'welcome', 'lib', 'deep', 'new.js'))).toBe(true);
    expect((await call(work('scripts', 'welcome', 'tree'))).data.sig).not.toBe(before);
    expect((await call(work('scripts', 'welcome', 'file'), { method: 'POST', body: { path: 'lib/deep/new.js', text: 'x', create: true } })).status).toBe(409);
    expect((await call(work('scripts', 'welcome', 'file'), { method: 'POST', body: { path: 'not-there.js', text: 'x' } })).status).toBe(404);
  });

  it('refuses to write key files, secrets or anything outside the folder', async () => {
    for (const rel of ['profile.json', 'profile.dev.json', '.prolibu-secrets/x.json', '.git/hooks/pre-commit', '../escape.js', 'node_modules/x.js', 'link.txt']) {
      const r = await call(work('scripts', 'welcome', 'file'), { method: 'POST', body: { path: rel, text: 'x', create: true } });
      expect([rel, r.status >= 400 && r.status < 500]).toEqual([rel, true]);
    }
    expect(fs.existsSync(acc('scripts', 'escape.js'))).toBe(false);
    expect(fs.readFileSync(acc('outside.txt'), 'utf8')).toBe('outside the script');
    expect(fs.readFileSync(acc('scripts', 'welcome', 'profile.json'), 'utf8')).toBe('{"apiKey":"x"}');
    expect((await call(work('scripts', 'welcome', 'file'), { method: 'POST', body: { path: 'index.js' } })).status).toBe(400);
  });

  it('takes a file larger than the usual body limit', async () => {
    const text = `// ${'x'.repeat(200 * 1024)}\n`;
    const r = await call(work('scripts', 'welcome', 'file'), { method: 'POST', body: { path: 'lib/util.js', text } });
    expect(r.status).toBe(200);
    expect(fs.readFileSync(acc('scripts', 'welcome', 'lib', 'util.js'), 'utf8')).toBe(text);
  });

  it('lists and previews older HTML drafts: design.json and one file per page', async () => {
    expect((await call(`/api/accounts/${DOMAIN}/work/design`)).data.designs).toEqual([]);
    put('design/viejo/design.json', JSON.stringify({ title: 'Viejo', type: 'layout' }));
    put('design/viejo/page-1.html', '<html><head></head><body>1</body></html>');
    put('design/viejo/page-10.html', '<html><head></head><body>10</body></html>');
    put('design/viejo/page-2.html', '<html><head></head><body>2</body></html>');
    const list = await call(`/api/accounts/${DOMAIN}/work/design`);
    expect(list.data.designs).toHaveLength(1);
    expect(list.data.designs[0]).toMatchObject({ name: 'viejo', width: 816, height: 1056, pages: ['page-1.html', 'page-2.html', 'page-10.html'] });
    expect(list.data.designs[0].document).toBeUndefined();
    const tree = await call(work('design', 'viejo', 'tree'));
    expect(tree.data.design.pages.length).toBe(3);
    expect(tree.data.preview).toMatch(new RegExp(`^/preview/[0-9a-f]{32}/${DOMAIN}/design/viejo/$`));
    expect((await call(`${tree.data.preview}page-2.html`, { token: false })).text).toContain('<body>2</body>');
    // The design folder does not count as an unknown folder of the account.
    expect(info.describeAccount(root, DOMAIN).counts.other).toBe(0);
  });

  // The engine comes from the private design-studio repo (npm run design:sync): a public
  // checkout, like CI, has none and checks the message instead.
  (design.available() ? it.skip : it)('without the design engine, a new draft says how to install it', async () => {
    const r = await call(`/api/accounts/${DOMAIN}/work/design`, { method: 'POST', body: { title: 'Sin motor', type: 'layout' } });
    expect(r.status).toBe(400);
    expect(r.data.error).toContain('npm run design:sync');
    expect(fs.existsSync(acc('design', 'sin-motor'))).toBe(false);
  });

  withEngine('creates editor document drafts', async () => {
    const made = await call(`/api/accounts/${DOMAIN}/work/design`, { method: 'POST', body: { title: 'Propuesta Verano 2027', type: 'layout' } });
    expect(made.status).toBe(201);
    // An editor document that starts without pages: the designer makes every page.
    expect(made.data).toMatchObject({ name: 'propuesta-verano-2027', title: 'Propuesta Verano 2027', type: 'layout', document: true, width: 792, height: 612, pages: [] });
    expect(JSON.parse(fs.readFileSync(acc('design', 'propuesta-verano-2027', 'document.json'), 'utf8')).pages).toEqual([]);
    expect(fs.existsSync(acc('design', 'propuesta-verano-2027', 'page-1.html'))).toBe(false);
    const snippet = await call(`/api/accounts/${DOMAIN}/work/design`, { method: 'POST', body: { title: 'Garantía', type: 'snippet' } });
    expect(snippet.data).toMatchObject({ name: 'garantia', type: 'snippet', document: true });
    expect((await call(`/api/accounts/${DOMAIN}/work/design`, { method: 'POST', body: { title: 'Garantía', type: 'snippet' } })).status).toBe(409);
    expect((await call(`/api/accounts/${DOMAIN}/work/design`, { method: 'POST', body: { title: 'X', type: 'poster' } })).status).toBe(400);
    expect((await call(`/api/accounts/${DOMAIN}/work/design`, { method: 'POST', body: { title: '  ', type: 'layout' } })).status).toBe(400);
    // The designer adds a document's pages, not the + button.
    expect((await call(`${work('design', 'propuesta-verano-2027', 'pages')}`, { method: 'POST' })).status).toBe(400);
    const list = await call(`/api/accounts/${DOMAIN}/work/design`);
    expect(list.data.designs.map((d) => d.name)).toEqual(['garantia', 'propuesta-verano-2027', 'viejo']);
  });

  withEngine('creates a draft for a designer brand, with what the designer loads for it', async () => {
    const brands = await call(`/api/accounts/${DOMAIN}/design/brands`);
    expect(brands.data.brands).toEqual([{ workspace: WS, name: 'Acme', guide: 'Marca · Acme' }]);
    const made = await call(`/api/accounts/${DOMAIN}/work/design`, { method: 'POST', body: { title: 'Acme cover', type: 'layout', brand: WS } });
    expect(made.status).toBe(201);
    expect(made.data).toMatchObject({ name: 'acme-cover', document: true, brand: { workspace: WS, name: 'Acme' } });
    expect(made.data.brandError).toBeUndefined();
    const brandJson = JSON.parse(fs.readFileSync(acc('design', 'acme-cover', 'brand', 'brand.json'), 'utf8'));
    expect(brandJson.tokens.color.primary).toBe('#112233');
    expect(fs.readFileSync(acc('design', 'acme-cover', 'brand', 'skills', '01-marca-acme.md'), 'utf8')).toContain('Warm and calm.');
    // The page names a workspace only; the name comes from the designer, and an unknown one is refused.
    const bad = await call(`/api/accounts/${DOMAIN}/work/design`, { method: 'POST', body: { title: 'Other', type: 'layout', brand: 'f'.repeat(24) } });
    expect(bad.status).toBe(400);
    expect(fs.existsSync(acc('design', 'other'))).toBe(false);
    const ctx = workspace.describeContext(root, DOMAIN, { kind: 'design', name: 'acme-cover', view: 'preview', file: 'page-1.html' });
    expect(ctx).toMatchObject({ document: true, brand: { workspace: WS, name: 'Acme', ready: true } });
    expect(ctx.file).toBeUndefined(); // no such page yet
    const note = workspace.contextNote(DOMAIN, ctx);
    expect(note).toContain('design it only with the mcp__designer__ tools');
    expect(note).not.toContain('did not load');
  });

  withEngine('keeps a branded draft when the designer menu fails, and tells the designer to load its brand', async () => {
    designerApi.catalogStatus = 403;
    try {
      const made = await call(`/api/accounts/${DOMAIN}/work/design`, { method: 'POST', body: { title: 'Acme menu down', type: 'layout', brand: WS } });
      expect(made.status).toBe(201);
      expect(made.data.brandError).toMatch(/403/);
      expect(made.data.brandError).not.toContain(SECRET);
      expect(fs.existsSync(acc('design', 'acme-menu-down', 'brand'))).toBe(false);
      const ctx = workspace.describeContext(root, DOMAIN, { kind: 'design', name: 'acme-menu-down' });
      expect(ctx.brand.ready).toBe(false);
      expect(workspace.contextNote(DOMAIN, ctx)).toContain(`call mcp__designer__use_brand with brandId ${WS}`);
    } finally {
      designerApi.catalogStatus = 200;
    }
  });

  withEngine('designs a document with the editor\'s ✦ tools and previews each page with the editor\'s renderer', async () => {
    const dir = acc('design', 'acme-cover');
    const brands = [];
    const designer = design.createDesigner({ dir, listBrands: async () => brands, selectBrand: async () => ({ name: 'Acme' }) });
    await designer.newTurn();
    const page = { name: 'Portada', root: { type: 'column', options: { padding: 'page', gap: 'lg' }, children: [{ type: 'text', text: 'Propuesta para Acme' }] } };
    // Like the editor: nothing is designed before the guide's base is read in this turn.
    expect((await designer.call('insert_pages', { pages: [page] })).ok).toBe(false);
    for (const section of ['base', 'base-2']) expect((await designer.call('get_design_guide', { section })).ok).toBe(true);
    const skills = JSON.parse((await designer.call('use_design_skills', {})).applied);
    expect(skills.loaded.map((x) => [x.name, x.content])).toEqual([['Marca · Acme', 'Warm and calm.']]);
    const variants = await designer.call('get_variants', { ids: ['cover-01'] });
    expect(variants.ok).toBe(true);
    expect(variants.images[0]).toMatch(/^data:image\/jpeg;base64,/);
    const inserted = await designer.call('insert_pages', { pages: [page] });
    expect(inserted).toMatchObject({ ok: true });
    expect(inserted.applied).toContain('Inserted: Portada');

    const tree = await call(work('design', 'acme-cover', 'tree'));
    expect(tree.data.design).toMatchObject({ pages: ['page-1.html'], pageNames: ['Portada'], width: 792, height: 612 });
    const shown = await call(`${tree.data.preview}page-1.html`, { token: false });
    expect(shown.status).toBe(200);
    expect(shown.text).toContain('<script data-prolibu-preview>');
    expect(shown.text).toContain('Propuesta para Acme');
    // doc-render draws the page in the browser, from its template and the editor's sample deal.
    const json = (id) => JSON.parse(new RegExp(`<script type="application/json" id="${id}">(.*?)</script>`).exec(shown.text)[1]);
    expect(design.docRenderAsset() ? json('template') : shown.text).toContain('data-page-name="Portada"');
    if (design.docRenderAsset()) {
      expect(json('sample').doc).toMatchObject({ contact: { firstName: 'John', fullName: 'John Smith' }, my: { companyName: 'Acme Corporation' } });
      const bundle = await call(`${tree.data.preview}${design.DOC_RENDER_FILE}`, { token: false });
      expect(bundle.status).toBe(200);
      expect(bundle.headers.get('content-type')).toContain('javascript');
      expect(bundle.text).toContain('DocRender');
    }
    // Only the pages are served: no other file of the draft, no page that does not exist.
    for (const rel of ['page-2.html', 'document.json', 'brand/brand.json']) expect((await call(`${tree.data.preview}${rel}`, { token: false })).status).toBe(404);

    const ctx = workspace.describeContext(root, DOMAIN, { kind: 'design', name: 'acme-cover', file: 'page-1.html' });
    expect(ctx.file).toBe('page-1.html');
    const host = await designer.context('page-1.html');
    expect(host).toContain('[Current page]\nPage "Portada" (792×612)');
    expect(host).toContain('[Brand]\nAcme · skills: Marca · Acme');
    // A tool the CLI cannot run answers why, and changes nothing.
    const before = fs.readFileSync(path.join(dir, 'document.json'), 'utf8');
    expect((await designer.call('use_deal', { dealId: 'a'.repeat(24) })).ok).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'document.json'), 'utf8')).toBe(before);
  });

  withEngine('pins comments on pieces of a page, numbered in reading order, without touching the document', async () => {
    const dir = acc('design', 'acme-cover');
    const doc = design.readDocument(dir);
    const before = fs.readFileSync(path.join(dir, 'document.json'), 'utf8');
    // The piece is named as the sheet names it: data-node-id is the node's type and the start of its id.
    const html = await design.renderPage(dir, 'page-1.html');
    const rendered = [...html.matchAll(/data-node-id=\\?"(node-text-[^"\\]+)/g)].map((m) => m[1]);
    expect(rendered.length).toBeGreaterThan(0);
    const url = `${work('design', 'acme-cover', 'comments')}`;
    const low = await call(url, { method: 'POST', body: { page: 'page-1.html', node: rendered[0], x: 100, y: 400, text: '  Más grande  ' } });
    expect(low.status).toBe(201);
    const high = await call(url, { method: 'POST', body: { page: 'page-1.html', node: rendered[0], x: 100, y: 80, text: 'Otro tono' } });
    const list = high.data.comments;
    expect(list.map((m) => [m.n, m.text, m.status, m.file, m.pageName])).toEqual([[1, 'Otro tono', 'open', 'page-1.html', 'Portada'], [2, 'Más grande', 'open', 'page-1.html', 'Portada']]);
    expect(doc.nodes[list[0].node]).toBeTruthy();
    expect(list[0].label).toMatch(/^text «/);
    // Refused: no text, a page or piece that is not there, an unknown comment.
    for (const body of [{ page: 'page-1.html', node: rendered[0], text: ' ' }, { page: 'page-9.html', node: rendered[0], text: 'x' }, { page: 'page-1.html', node: 'node-text-00000000', text: 'x' }, { page: 'page-1.html', node: '<img>', text: 'x' }]) {
      expect((await call(url, { method: 'POST', body })).status).toBe(400);
    }
    expect((await call(`${url}/${'0'.repeat(12)}`, { method: 'POST', body: { text: 'x' } })).status).toBe(400);
    // Changed, sent, deleted.
    const sent = await call(`${url}/${list[1].id}`, { method: 'POST', body: { text: 'Mucho más grande', status: 'sent' } });
    expect(sent.data.comments[1]).toMatchObject({ text: 'Mucho más grande', status: 'sent' });
    expect((await call(`${url}/${list[1].id}`, { method: 'POST', body: { status: 'done' } })).status).toBe(400);
    const gone = await call(`${url}/${list[0].id}`, { method: 'POST', body: { delete: true } });
    expect(gone.data.comments.map((m) => [m.n, m.text])).toEqual([[1, 'Mucho más grande']]);
    expect(fs.readFileSync(path.join(dir, 'document.json'), 'utf8')).toBe(before);
    await call(`${url}/${list[1].id}`, { method: 'POST', body: { delete: true } });
  });

  withEngine('shows the pages of an insert_pages call while it is written, outside the document, until the call runs', async () => {
    const dir = acc('design', 'acme-cover');
    const designer = design.createDesigner({ dir, listBrands: async () => [], selectBrand: async () => ({ name: 'Acme' }) });
    await designer.newTurn();
    for (const section of ['base', 'base-2']) expect((await designer.call('get_design_guide', { section })).ok).toBe(true);
    const page = { name: 'Cierre', root: { type: 'column', options: { padding: 'page', gap: 'lg' }, children: [{ type: 'text', text: 'Gracias' }, { type: 'text', text: 'Nos vemos' }] } };
    const args = JSON.stringify({ pages: [page] });
    const before = fs.readFileSync(path.join(dir, 'document.json'), 'utf8');
    const sigs = (await call(work('design', 'acme-cover', 'tree'))).data.design.pageSigs;
    let notified = 0;
    // The model writes the call in pieces; nothing can be composed before the first page's root is there.
    designer.partial(args.slice(0, 12), () => { notified += 1; });
    await new Promise((r) => setTimeout(r, 400));
    expect(design.liveSheets(dir)).toEqual([]);
    designer.partial(args.slice(0, args.indexOf('Nos vemos')), () => { notified += 1; });
    await new Promise((r) => setTimeout(r, 400));
    expect(notified).toBe(1);
    const tree = await call(work('design', 'acme-cover', 'tree'));
    expect(tree.data.design).toMatchObject({ pages: ['page-1.html', 'live-1.html'], pageNames: ['Portada', 'Cierre'], live: 1 });
    expect(tree.data.design.pageSigs[0]).toBe(sigs[0]); // the document's page did not change: its sheet stays
    const shown = await call(`${tree.data.preview}live-1.html`, { token: false });
    expect(shown.status).toBe(200);
    expect(shown.text).toContain('Gracias');
    expect(fs.readFileSync(path.join(dir, 'document.json'), 'utf8')).toBe(before);
    // The real call replaces them.
    expect((await designer.call('insert_pages', { pages: [page] })).ok).toBe(true);
    expect(design.liveSheets(dir)).toEqual([]);
    const after = (await call(work('design', 'acme-cover', 'tree'))).data.design;
    expect(after).toMatchObject({ pages: ['page-1.html', 'page-2.html'], pageNames: ['Portada', 'Cierre'], live: 0 });
    expect((await call(`${tree.data.preview}live-1.html`, { token: false })).status).toBe(404);
    // A call that never runs leaves nothing behind once the turn ends.
    designer.partial(args, () => {});
    await new Promise((r) => setTimeout(r, 400));
    expect(design.liveSheets(dir)).toHaveLength(1);
    designer.clearLive();
    expect(design.liveSheets(dir)).toEqual([]);
  });

  it('serves a site preview without the page token, with the bridge in every page', async () => {
    const tree = await call(work('sites', 'portal', 'tree'));
    const preview = tree.data.preview;
    expect(preview).toMatch(new RegExp(`^/preview/[0-9a-f]{32}/${DOMAIN}/sites/portal/$`));
    expect(preview).not.toContain(TOKEN);
    const page = await call(preview, { token: false });
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(page.text).toContain('<head><script data-prolibu-preview>');
    expect(page.text).toContain('portal</body>');
    const js = await call(`${preview}app.js`, { token: false });
    expect(js.status).toBe(200);
    expect(js.text).toBe('console.log(1);\n');
    expect(js.headers.get('content-type')).toContain('text/javascript');
    // A route of a single-page app gets index.html; a missing file does not.
    expect((await call(`${preview}clients/42`, { token: false })).text).toContain('portal</body>');
    expect((await call(`${preview}missing.css`, { token: false })).status).toBe(404);
    // Only public/ is served.
    expect((await call(`${preview}../src/main.js`, { token: false })).status).toBe(404);
    expect((await call(`${preview}..%2Fsrc%2Fmain.js`, { token: false })).status).toBe(404);
    expect((await call(`${preview}%2e%2e/%2e%2e/outside.txt`, { token: false })).status).toBe(404);
    const noSlash = await call(preview.replace(/\/$/, ''), { token: false });
    expect(noSlash.status).toBe(302);
    expect(noSlash.headers.get('location')).toBe(preview);
    expect((await call('/preview/ping', { token: false })).status).toBe(204);
    expect((await call(preview, { token: false, method: 'POST', body: {} })).status).toBe(405);
  });

  it('keeps a preview key to its own folder', async () => {
    const preview = (await call(work('sites', 'portal', 'tree'))).data.preview;
    const key = preview.split('/')[2];
    expect((await call(`/preview/${key}/${OTHER}/sites/portal/`, { token: false })).status).toBe(404);
    expect((await call(`/preview/${key}/${DOMAIN}/design/garantia/`, { token: false })).status).toBe(404);
    expect((await call(`/preview/${key}/${DOMAIN}/scripts/welcome/index.js`, { token: false })).status).toBe(404);
    expect((await call(`/preview/${'0'.repeat(32)}/${DOMAIN}/sites/portal/`, { token: false })).status).toBe(404);
    expect((await call(`/preview/${TOKEN}/${DOMAIN}/sites/portal/`, { token: false })).status).toBe(404);
    // A site with nothing to serve has no preview.
    expect((await call(work('sites', 'empty', 'tree'))).data.preview).toBeNull();
    // The key is not the page token, so the previewed page cannot call the API.
    expect((await call(work('sites', 'portal', 'tree'), { token: false })).status).toBe(401);
    expect((await fetch(`${base}${work('sites', 'portal', 'tree')}`, { headers: { 'x-ui-token': key } })).status).toBe(401);
  });

  it('does not serve a previewed file that holds the account key', async () => {
    const preview = (await call(work('sites', 'portal', 'tree'))).data.preview;
    const r = await call(`${preview}leaky.js`, { token: false });
    expect(r.status).toBe(404);
    expect(r.text).not.toContain(SECRET);
  });

  it('serves the design system at the path a site uses on the platform', async () => {
    const css = await call('/ui/static/cobalt/tokens/tokens.css', { token: false });
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toContain('text/css');
    expect(css.headers.get('access-control-allow-origin')).toBe('*');
    expect((await call('/ui/static/cobalt/cobalt/cobalt.esm.js', { token: false })).status).toBe(200);
    expect((await call('/ui/static/cobalt/../../package.json', { token: false })).status).toBe(404);
    expect((await call('/ui/static/other/x.js', { token: false })).status).toBe(404);
    expect((await call('/vendor/monaco/vs/loader.js', { token: false })).status).toBe(200);
  });

  it('describes what is open only when it exists', () => {
    expect(workspace.describeContext(root, DOMAIN, { kind: 'scripts', name: 'welcome', file: 'index.js', line: '12', view: 'code' })).toEqual({ kind: 'scripts', name: 'welcome', file: 'index.js', line: 12, view: 'code' });
    expect(workspace.describeContext(root, DOMAIN, { kind: 'scripts', name: 'welcome', file: '../../outside.txt', line: 3 })).toEqual({ kind: 'scripts', name: 'welcome' });
    expect(workspace.describeContext(root, DOMAIN, { kind: 'scripts', name: 'welcome', file: 'profile.json' })).toEqual({ kind: 'scripts', name: 'welcome' });
    expect(workspace.describeContext(root, DOMAIN, { kind: 'scripts', name: 'nope' })).toBeNull();
    expect(workspace.describeContext(root, DOMAIN, { kind: 'vt', name: 'welcome' })).toBeNull();
    expect(workspace.describeContext(root, DOMAIN, 'scripts/welcome')).toBeNull();
    const note = workspace.contextNote(DOMAIN, { kind: 'sites', name: 'portal', file: 'public/index.html', line: 7, view: 'split' });
    expect(note).toContain(`accounts/${DOMAIN}/sites/portal/public/index.html (cursor on line 7)`);
    expect(note).toContain('live preview');
    expect(workspace.contextNote(DOMAIN, null)).toBe('');
  });

  it('tells the agent what is open and keeps the stored message clean', async () => {
    const topic = await call(`/api/accounts/${DOMAIN}/ai/topics`, { method: 'POST', body: { title: 'Portal work' } });
    expect(topic.status).toBe(201);
    const slug = topic.data.slug;
    const r = await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/messages`, { method: 'POST', body: { text: 'Make the title bigger', context: { kind: 'sites', name: 'portal', file: 'public/index.html', line: 1, view: 'preview' } } });
    expect(r.status).toBe(202);
    for (let i = 0; i < 60 && !sent.length; i += 1) await sleep(20);
    expect(sent[0]).toMatch(/^\[Page context: the person has the site "portal" open/);
    expect(sent[0]).toContain(`accounts/${DOMAIN}/sites/portal/public/index.html`);
    expect(sent[0].endsWith('Make the title bigger')).toBe(true);
    const events = (await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/events?after=0&wait=0`)).data.events;
    const start = events.find((e) => e.type === 'turn.start');
    expect(start.text).toBe('Make the title bigger');
    expect(start.context).toMatchObject({ kind: 'sites', name: 'portal', file: 'public/index.html' });
    // A context that names nothing real is dropped instead of reaching the agent.
    for (let i = 0; i < 60; i += 1) {
      const again = await call(`/api/accounts/${DOMAIN}/ai/topics/${slug}/messages`, { method: 'POST', body: { text: 'And now?', context: { kind: 'sites', name: '../../etc' } } });
      if (again.status === 202) break;
      await sleep(25);
    }
    for (let i = 0; i < 60 && sent.length < 2; i += 1) await sleep(20);
    expect(sent[1]).toBe('And now?');
  });
});
