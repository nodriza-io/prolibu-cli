// The files behind the page's editor and its previews: one script, one site or one design draft
// of an account.
//
//   accounts/<domain>/scripts/<name>/   a script (index.js, lib/, config.json…)
//   accounts/<domain>/sites/<name>/     a site (public/ is what the platform serves)
//   accounts/<domain>/design/<name>/    a design draft: design.json and an editor document
//                                       (document.json; older drafts: one HTML file per page)
//
// Nothing here leaves those folders. Key files (profile*.json), .prolibu-secrets, .git and
// node_modules are never listed, read or written; a path with `..`, or one that a symlink takes
// out of the folder, is refused. A file that holds the account's API key is not shown either.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const info = require('../../core/accountInfo');
const { ActionError } = require('../../core/accountActions');
const design = require('./design');

const KINDS = { scripts: 'scripts', sites: 'sites', design: 'design' };
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const SKIP_DIRS = new Set(['node_modules', '.git', '.prolibu-secrets']);
const SKIP_FILES = new Set(['.DS_Store', 'dist.zip']);
const KEY_FILE = /^profile.*\.json$/i;
const MAX_FILE = 1024 * 1024;
const MAX_ENTRIES = 3000;
const MAX_DEPTH = 10;

const DESIGN_TYPES = { layout: 'Layout', content: 'Content', snippet: 'Snippet' };
const PAGE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.html$/;
// A sheet in CSS pixels: Letter at 96 dpi. A snippet has a width and grows with its content.
const SHEET = { width: 816, height: 1056 };
// The design editor's page: Letter landscape (792 × 612).
const DOC_SHEET = { width: 792, height: 612 };

const fail = (message, status = 400) => Object.assign(new ActionError(message), { status });
const blocked = (segment) => SKIP_DIRS.has(segment) || KEY_FILE.test(segment);
const inside = (root, p) => p === root || p.startsWith(root + path.sep);
const statOrNull = (p) => { try { return fs.statSync(p); } catch { return null; } };
const lexists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

// The folder of one item. A symlink may not take it out of the account.
function itemDir(rootDir, domain, kind, name) {
  if (!KINDS[kind]) throw fail(`Unknown kind '${kind}'.`, 404);
  if (!NAME_RE.test(String(name || '')) || blocked(name)) throw fail('That is not a folder name.');
  const account = info.accountDir(rootDir, domain);
  const dir = path.join(account, KINDS[kind], name);
  const stat = statOrNull(dir);
  if (!stat || !stat.isDirectory()) throw fail(`No ${KINDS[kind]}/${name} in accounts/${domain}/.`, 404);
  if (!inside(fs.realpathSync(account), fs.realpathSync(dir))) throw fail('That folder is outside the account.');
  return dir;
}

function deleteItem(rootDir, domain, kind, name) {
  const dir = itemDir(rootDir, domain, kind, name);
  fs.rmSync(dir, { recursive: true, force: true });
  return { ok: true };
}

function relParts(rel) {
  const parts = String(rel || '').split('/');
  if (parts.some((p) => !p || p === '.' || p === '..' || /[\\\0]/.test(p) || blocked(p))) throw fail('That path is not allowed.');
  return parts;
}

// A file inside `dir`, existing or not. The nearest thing that exists must still be inside the
// folder once symlinks are followed.
function resolveFile(dir, rel) {
  const file = path.join(dir, ...relParts(rel));
  let probe = file;
  while (!lexists(probe)) probe = path.dirname(probe);
  let real;
  try { real = fs.realpathSync(probe); } catch { throw fail('That path is not allowed.'); }
  if (!inside(fs.realpathSync(dir), real)) throw fail('That path leaves the folder.');
  return file;
}

// Every file of an item, folders first. `sig` changes when any file is added, removed or saved:
// the page polls it to follow what the agent writes.
function tree(rootDir, domain, kind, name) {
  const dir = itemDir(rootDir, domain, kind, name);
  const files = [];
  const walk = (folder, prefix, depth) => {
    let entries;
    try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name));
    for (const e of entries) {
      if (files.length >= MAX_ENTRIES) return;
      if (blocked(e.name) || SKIP_FILES.has(e.name) || e.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) { if (depth < MAX_DEPTH) walk(path.join(folder, e.name), rel, depth + 1); continue; }
      if (!e.isFile()) continue;
      const st = statOrNull(path.join(folder, e.name));
      if (st) files.push({ path: rel, size: st.size, mtime: st.mtimeMs });
    }
  };
  walk(dir, '', 0);
  const sig = crypto.createHash('sha1').update(files.map((f) => `${f.path}:${f.size}:${f.mtime}`).join('\n')).digest('hex').slice(0, 16);
  return { domain, kind, name, root: `accounts/${domain}/${KINDS[kind]}/${name}`, files, sig, truncated: files.length >= MAX_ENTRIES };
}

function readFile(rootDir, domain, kind, name, rel) {
  const file = resolveFile(itemDir(rootDir, domain, kind, name), rel);
  const st = statOrNull(file);
  if (!st) throw fail('No such file.', 404);
  if (!st.isFile()) throw fail('That is not a file.');
  if (st.size > MAX_FILE) throw fail('The file is larger than 1 MB: open it in your own editor.', 413);
  const buf = fs.readFileSync(file);
  if (buf.subarray(0, 8000).includes(0)) throw fail('Not a text file.', 415);
  const text = buf.toString('utf8');
  const apiKey = info.isValidDomain(domain) ? info.readApiKey(rootDir, domain) : null;
  if (apiKey && text.includes(apiKey)) throw fail("This file holds the account's API key, so it is not shown here. Take the key out of the file: it belongs only in the account's profile file.", 422);
  return { path: rel, text, mtime: st.mtimeMs, size: st.size };
}

// Saves a file. `baseMtime` is the time the page read it: a file that changed on disk since then
// is not overwritten (409). `create` makes a new file and refuses an existing one.
function writeFile(rootDir, domain, kind, name, { path: rel, text, baseMtime, create } = {}) {
  if (typeof text !== 'string') throw fail('text is needed.');
  if (Buffer.byteLength(text) > MAX_FILE) throw fail('The file is larger than 1 MB.', 413);
  const file = resolveFile(itemDir(rootDir, domain, kind, name), rel);
  const st = statOrNull(file);
  if (st && !st.isFile()) throw fail('That is not a file.');
  if (st && create) throw fail(`${rel} already exists.`, 409);
  if (!st && !create) throw fail('No such file.', 404);
  if (st && baseMtime !== undefined && baseMtime !== null && Math.abs(Number(baseMtime) - st.mtimeMs) > 1) throw fail('The file changed on disk since it was opened.', 409);
  if (!st) fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  const now = fs.statSync(file);
  return { path: rel, mtime: now.mtimeMs, size: now.size };
}

// ─── Design drafts ───────────────────────────────────────────────────────────
// The scripts or the sites that have a folder on this computer: the editor's list does not wait
// for the platform, and works without it.
function listItems(rootDir, domain, kind) {
  if (!KINDS[kind]) throw fail(`Unknown kind '${kind}'.`, 404);
  const base = path.join(info.accountDir(rootDir, domain), KINDS[kind]);
  let entries = [];
  try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch { return []; }
  return entries.filter((e) => e.isDirectory() && NAME_RE.test(e.name) && !blocked(e.name))
    .map((e) => ({ name: e.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// The designer brand a draft was made for: { workspace (24 hex), name }, or null.
function designBrand(raw) {
  if (!raw || typeof raw !== 'object' || !/^[a-f0-9]{24}$/i.test(String(raw.workspace || ''))) return null;
  return { workspace: String(raw.workspace), name: typeof raw.name === 'string' ? raw.name.trim().slice(0, 120) : '' };
}

// ─── New scripts and sites ───────────────────────────────────────────────────
// A new script or site is a folder laid out the way its skill starts one. It stays on this
// computer until the person pushes it (the server first refuses a name the account already has,
// so that Push cannot overwrite a record nobody pulled).
const SKILLS_DIR = path.join(__dirname, '..', '..', '..', '.claude', 'skills');
const ITEM_CODE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// What a typed name becomes: the folder, the scriptCode or siteCode, and for a site the end of
// its address. Lowercase letters, digits and hyphens, as the skills ask.
function itemCode(raw) {
  return String(raw || '').trim().normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 60).replace(/-+$/, '');
}

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

function scriptFiles(code) {
  return {
    // The skill's own entry: an ApiRun handler that the Run panel can call, and the main() call last.
    'index.js': fs.readFileSync(path.join(SKILLS_DIR, 'prolibu-scripts', 'assets', 'index.js'), 'utf8'),
    'config.json': json({ variables: [], lifecycleHooks: [], readme: '', git: { repositoryUrl: '' } }),
    'settings.json': json({ minify: false, removeComments: true }),
    'README.md': `# ${code}\n\nWhat this script does, what starts it (a run, a record event, a schedule) and what it changes.\n`,
  };
}

function siteFiles(code, domain) {
  const title = escapeHtml(code);
  return {
    'config.json': json({ siteType: 'Static' }),
    'public/index.html': `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <!-- Cobalt, Prolibu's design system, served by the account itself (the same version as the app). -->
  <link rel="stylesheet" href="/ui/static/cobalt/tokens/tokens.css">
  <script type="module" src="/ui/static/cobalt/cobalt/cobalt.esm.js"></script>
  <style>
    /* Layout only: every color, space and font comes from a --co-* token. */
    * { box-sizing: border-box; }
    [hidden] { display: none !important; } /* co-* set display on :host, which beats the hidden attribute */
    body { margin: 0; padding: var(--co-spacing-2xl) var(--co-spacing-lg); font-family: var(--co-font-family-primary); color: var(--co-semantic-text-default); background: var(--co-semantic-surface-page); }
    main { max-width: 720px; margin: 0 auto; display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--co-spacing-md); }
    h1 { font-size: var(--co-font-size-24); margin: 0; }
    p { margin: 0; color: var(--co-semantic-text-muted); }
  </style>
</head>
<body>
  <main>
    <h1>${title}</h1>
    <p>Push publishes this folder's public/ at https://${escapeHtml(domain)}/site/${title}/</p>
    <co-card variant="outlined" padding="sm">
      <co-empty-state icon="browser" heading="An empty page" description="Write it in public/index.html, or ask the AI panel what it should show." variant="plain"></co-empty-state>
    </co-card>
  </main>
</body>
</html>
`,
  };
}

// Writes the new folder and returns its name and the file to open first.
function createItem(rootDir, domain, kind, { name } = {}) {
  if (kind !== 'scripts' && kind !== 'sites') throw fail(`Only scripts and sites are created here, not '${kind}'.`, 404);
  const code = itemCode(name);
  if (!code) throw fail('Use letters or numbers in the name.');
  if (!ITEM_CODE_RE.test(code)) throw fail('That is not a name the platform takes.');
  const base = path.join(info.accountDir(rootDir, domain), KINDS[kind]);
  const dir = path.join(base, code);
  if (lexists(dir)) throw fail(`${KINDS[kind]}/${code} already exists on this computer.`, 409);
  const files = kind === 'scripts' ? scriptFiles(code) : siteFiles(code, domain);
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return { name: code, kind, file: kind === 'scripts' ? 'index.js' : 'public/index.html' };
}

function designMeta(dir, name) {
  const json = readJson(path.join(dir, 'design.json')) || {};
  const type = DESIGN_TYPES[json.type] ? json.type : 'layout';
  const title = typeof json.title === 'string' && json.title.trim() ? json.title.trim().slice(0, 120) : name;
  // An editor document (document.json): its pages are shown as page-1.html, page-2.html…
  if (design.hasDocument(dir)) {
    const doc = design.readDocument(dir);
    // The pages the designer is still writing come after the document's own.
    const pages = doc ? [...design.documentPages(doc), ...design.liveSheets(dir)] : [];
    const st = statOrNull(path.join(dir, design.DOC_FILE));
    return {
      name, title, type, document: true,
      width: (pages[0] && pages[0].width) || DOC_SHEET.width,
      height: (pages[0] && pages[0].height) || DOC_SHEET.height,
      brand: designBrand(json.brand),
      pages: pages.map((p) => p.file),
      pageNames: pages.map((p) => p.name),
      pageSigs: pages.map((p) => p.sig),
      live: pages.filter((p) => p.file.startsWith('live-')).length,
      comments: doc ? design.listComments(dir, doc) : [],
      mtime: st ? st.mtimeMs : 0,
    };
  }
  const size = (v, fallback) => (Number.isFinite(Number(v)) && Number(v) >= 200 && Number(v) <= 4000 ? Math.round(Number(v)) : fallback);
  let pages = [];
  let mtime = 0;
  try {
    pages = fs.readdirSync(dir).filter((f) => PAGE_RE.test(f) && !blocked(f)).filter((f) => {
      const st = statOrNull(path.join(dir, f));
      if (st && st.isFile()) mtime = Math.max(mtime, st.mtimeMs);
      return Boolean(st && st.isFile());
    });
  } catch { /* no folder */ }
  pages.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return {
    name,
    title,
    type,
    width: size(json.width, type === 'snippet' ? 720 : SHEET.width),
    height: type === 'snippet' && !json.height ? null : size(json.height, SHEET.height),
    brand: designBrand(json.brand),
    pages,
    mtime,
  };
}

function listDesigns(rootDir, domain) {
  const base = path.join(info.accountDir(rootDir, domain), KINDS.design);
  let entries = [];
  try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch { return []; }
  return entries.filter((e) => e.isDirectory() && NAME_RE.test(e.name) && !blocked(e.name))
    .map((e) => designMeta(path.join(base, e.name), e.name))
    .sort((a, b) => a.title.localeCompare(b.title));
}

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function starterPage({ title, type, width, height, kicker }) {
  const sheet = height ? `width: ${width}px; height: ${height}px; overflow: hidden;` : `width: ${width}px;`;
  const hint = {
    layout: 'Tell the agent what this page is: the cover, the introduction, the quote, the terms.',
    content: 'Tell the agent what these pages add to a proposal: a case study, the team, a product sheet.',
    snippet: 'Tell the agent what this block says under each product: terms, warranty, delivery.',
  }[type];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>
  /* ${height ? `One page of the design: a fixed sheet of ${width} × ${height} px.` : `A block ${width} px wide that grows with its content.`} Keep every style in this file. */
  html, body { margin: 0; }
  body { ${sheet} font-family: Georgia, 'Times New Roman', serif; color: #1c1c21; background: #ffffff; }
  .page { box-sizing: border-box; ${height ? 'height: 100%; ' : ''}padding: ${height ? '96px 88px' : '40px'}; display: flex; flex-direction: column; justify-content: ${height ? 'flex-end' : 'flex-start'}; gap: 18px; }
  .kicker { font: 600 11px/1 'Helvetica Neue', Arial, sans-serif; letter-spacing: .18em; text-transform: uppercase; color: #8a8a94; }
  h1 { margin: 0; font-size: ${height ? 54 : 28}px; line-height: 1.08; font-weight: 400; letter-spacing: -.01em; }
  p { margin: 0; max-width: 46ch; font: 15px/1.6 'Helvetica Neue', Arial, sans-serif; color: #5b5b66; }
  .rule { width: 56px; height: 2px; background: #1c1c21; }
</style>
</head>
<body>
  <div class="page">
    <div class="kicker">${escapeHtml(kicker || `${DESIGN_TYPES[type]} draft`)}</div>
    <h1>${escapeHtml(title)}</h1>
    <div class="rule"></div>
    <p>${escapeHtml(hint)}</p>
  </div>
</body>
</html>
`;
}

// brand: { workspace, name } from the designer's list (the server checks it), or nothing.
// document: an empty editor document (design.newDocument); without it, the older HTML draft.
function createDesign(rootDir, domain, { title, type, brand, document } = {}) {
  const clean = String(title || '').trim().slice(0, 80);
  if (!clean) throw fail('Give the design a name.');
  if (!DESIGN_TYPES[type]) throw fail('The type is layout, content or snippet.');
  const slug = clean.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  if (!slug) throw fail('Use letters or numbers in the name.');
  const dir = path.join(info.accountDir(rootDir, domain), KINDS.design, slug);
  if (lexists(dir)) throw fail(`design/${slug} already exists.`, 409);
  const meta = document ? { title: clean, type } : { title: clean, type, width: type === 'snippet' ? 720 : SHEET.width, height: type === 'snippet' ? null : SHEET.height };
  if (designBrand(brand)) meta.brand = designBrand(brand);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'design.json'), `${JSON.stringify(meta, null, 2)}\n`);
  if (document) design.writeDocument(dir, document);
  else fs.writeFileSync(path.join(dir, 'page-1.html'), starterPage(meta));
  return designMeta(dir, slug);
}

// The brand a draft designs with, once its brand/ folder was written.
function setDesignBrand(rootDir, domain, name, brand) {
  const file = path.join(itemDir(rootDir, domain, 'design', name), 'design.json');
  const json = readJson(file) || {};
  json.brand = designBrand(brand);
  fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
}

// One more page for a draft, on the same sheet, named after the next free number.
function addPage(rootDir, domain, name) {
  const dir = itemDir(rootDir, domain, 'design', name);
  const meta = designMeta(dir, name);
  if (meta.document) throw fail('The designer makes the pages of this draft: ask for them in the AI chat.');
  if (meta.type === 'snippet') throw fail('A snippet is one block: it has no pages to add.');
  if (meta.pages.length >= 200) throw fail('That is too many pages for one draft.');
  let n = meta.pages.length + 1;
  while (lexists(path.join(dir, `page-${n}.html`))) n += 1;
  const file = `page-${n}.html`;
  fs.writeFileSync(path.join(dir, file), starterPage({ ...meta, kicker: `Page ${n}` }));
  return { path: file, design: designMeta(dir, name) };
}

// Comments pinned on a document draft's pages: each call answers with the draft as the page lists it.
function commentDraft(rootDir, domain, name, fn) {
  const dir = itemDir(rootDir, domain, 'design', name);
  if (!design.hasDocument(dir)) throw fail('Comments are for drafts the designer makes.');
  try { fn(dir); } catch (err) { throw fail(err.message); }
  return designMeta(dir, name);
}
const addComment = (rootDir, domain, name, body, who) => commentDraft(rootDir, domain, name, (dir) => design.addComment(dir, body || {}, who));
const changeComment = (rootDir, domain, name, id, changes) => commentDraft(rootDir, domain, name, (dir) => design.changeComment(dir, id, changes || {}));

// ─── What the person has open, for the agent ─────────────────────────────────
// The Data model tab sends { kind: 'objects', name: <Object>, field, view }: the object may not
// have a file yet (not pulled), and the agent is told so.
const OBJECT_RE = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const ROUTE_RE = /^[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z_$][A-Za-z0-9_$]*)*$/;

function describeObjectContext(rootDir, domain, raw) {
  if (typeof raw.name !== 'string' || !OBJECT_RE.test(raw.name) || /^profile/i.test(raw.name)) return null;
  const st = statOrNull(path.join(info.accountDir(rootDir, domain), 'objects', `${raw.name}.json`));
  const out = { kind: 'objects', name: raw.name, pulled: Boolean(st && st.isFile()) };
  if (typeof raw.field === 'string' && raw.field.length < 200 && ROUTE_RE.test(raw.field)) out.field = raw.field;
  if (['fields', 'form', 'diagram', 'json'].includes(raw.view)) out.view = raw.view;
  return out;
}

// The page sends { kind, name, file, line, view }; anything that is not a real item is dropped.
function describeContext(rootDir, domain, raw) {
  if (raw && typeof raw === 'object' && raw.kind === 'objects') return describeObjectContext(rootDir, domain, raw);
  if (!raw || typeof raw !== 'object' || !KINDS[raw.kind]) return null;
  let dir;
  try { dir = itemDir(rootDir, domain, raw.kind, raw.name); } catch { return null; }
  const out = { kind: raw.kind, name: raw.name };
  const doc = raw.kind === 'design' && design.hasDocument(dir);
  if (typeof raw.file === 'string' && raw.file) {
    if (doc) { if (designMeta(dir, raw.name).pages.includes(raw.file)) out.file = raw.file; } else {
      try { if (statOrNull(resolveFile(dir, raw.file))) out.file = raw.file; } catch { /* not a file of this item */ }
    }
  }
  const line = Number.parseInt(raw.line, 10);
  if (out.file && Number.isInteger(line) && line > 0 && line < 1e6) out.line = line;
  if (['code', 'split', 'preview'].includes(raw.view)) out.view = raw.view;
  if (raw.kind === 'design') {
    const { brand } = designMeta(dir, raw.name);
    if (brand) out.brand = { ...brand, ready: Boolean(statOrNull(path.join(dir, 'brand', 'brand.json'))) };
    if (doc) out.document = true;
  }
  return out;
}

// One line placed before the person's message, for the agent only.
function contextNote(domain, ctx) {
  if (ctx && ctx.kind === 'objects') {
    const file = `accounts/${domain}/objects/${ctx.name}.json`;
    const where = ctx.pulled ? `(${file})` : `(not pulled yet: ${file} does not exist; the person can pull it from the tab)`;
    const field = ctx.field ? `, field "${ctx.field}" selected` : '';
    return `[Page context: the person has the object "${ctx.name}" open in the Data model tab ${where}${field}. "This object" or "this field" mean that. Your edits to that file show up in the tab right away; they reach the account only when the person presses Publish there.]`;
  }
  if (!ctx || !KINDS[ctx.kind]) return '';
  const folder = `accounts/${domain}/${KINDS[ctx.kind]}/${ctx.name}`;
  const what = { scripts: 'script', sites: 'site', design: 'design draft' }[ctx.kind];
  const seeing = ctx.view === 'preview' || ctx.view === 'split' ? ' and is looking at its live preview, which reloads after each of your edits' : '';
  const file = ctx.file ? `, file ${folder}/${ctx.file}${ctx.line ? ` (cursor on line ${ctx.line})` : ''}` : '';
  const b = ctx.brand;
  if (ctx.kind === 'design' && ctx.document) {
    const page = ctx.file ? `, viewing ${ctx.file}` : '';
    if (!design.available()) return `[Page context: the person has the design draft "${ctx.name}" open in the Design tab (${folder}/). ${design.NOT_INSTALLED} Tell the person so; do not design it by editing its files.]`;
    const missing = b && !b.ready ? ` Its brand "${b.name}" did not load: call mcp__designer__use_brand with brandId ${b.workspace} before designing.` : '';
    return `[Page context: the person has the design draft "${ctx.name}" open in the Design tab (${folder}/)${page}. It is a design editor document (document.json) that the page draws as it changes: design it only with the mcp__designer__ tools, never by editing its files.${missing}]`;
  }
  const brand = b ? ` Its brand is "${b.name}" (workspace ${b.workspace}): ${b.ready ? `what the ✦ designer loads for it is in ${folder}/brand/` : `${folder}/brand/ is missing, so build it first with node .claude/skills/prolibu-designer-agent/scripts/designer.js context ${domain} --workspace ${b.workspace} --out ${folder}/brand`}.` : '';
  return `[Page context: the person has the ${what} "${ctx.name}" open in the page's editor (${folder}/)${file}${seeing}. "This file", "this ${ctx.kind === 'design' ? 'page' : what}" or "here" mean that. Edits you make there show up in the page right away.${brand}]`;
}

// ─── Preview ─────────────────────────────────────────────────────────────────
// A site or a design draft is shown in an iframe from /preview/<key>/<domain>/<kind>/<name>/…
// The key is made for that one folder, so the page inside cannot read any other folder, and it
// is not the page token: the previewed code can never call the API of this server.
const PREVIEW_RE = /^\/preview\/([0-9a-f]{32})\/([^/]+)\/(sites|design)\/([^/]+)(\/.*)?$/;
const PREVIEW_MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.map': 'application/json', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wasm': 'application/wasm', '.pdf': 'application/pdf',
};
// Checked for the account's API key before they are served, like a file opened in the editor.
const PREVIEW_TEXT = new Set(['.html', '.htm', '.js', '.mjs', '.css', '.json', '.map', '.txt', '.xml', '.svg', '.webmanifest']);
const PREVIEW_HEAD = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };

// Tells the page around the iframe where the preview is, its title, its height (`content` is
// where the body ends, so a snippet's frame can also shrink) and its script errors. It reads
// nothing else from the page it runs in.
const BRIDGE = "<script data-prolibu-preview>(function(){if(parent===window)return;var n=0;var post=function(m){m.source='prolibu-preview';try{parent.postMessage(m,'*');}catch(e){}};var state=function(){var d=document.documentElement,b=document.body;post({type:'state',path:location.pathname+location.search+location.hash,title:document.title||'',errors:n,height:Math.max(d?d.scrollHeight:0,b?b.scrollHeight:0),content:b?Math.ceil(b.getBoundingClientRect().bottom+(window.pageYOffset||0)):0});};addEventListener('error',function(e){n+=1;post({type:'error',message:String(e.message||'Script error'),line:e.lineno||0,file:String(e.filename||'').split('/').pop()});state();});addEventListener('unhandledrejection',function(e){n+=1;var r=e.reason;post({type:'error',message:String((r&&r.message)||r||'Unhandled rejection')});state();});['DOMContentLoaded','load','hashchange','popstate'].forEach(function(k){addEventListener(k,state);});addEventListener('DOMContentLoaded',function(){if(window.ResizeObserver&&document.body)new ResizeObserver(state).observe(document.body);});addEventListener('message',function(e){if(e.source===parent&&e.data&&e.data.source==='prolibu-ui'&&e.data.type==='reload'){if(window.__prolibuRefresh)window.__prolibuRefresh().then(state,function(){location.reload();});else location.reload();}});})();</script>";

function withBridge(html) {
  const head = /<head[^>]*>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + BRIDGE + html.slice(head.index + head[0].length);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  return doctype ? doctype[0] + BRIDGE + html.slice(doctype[0].length) : BRIDGE + html;
}

function previewKey(secret, domain, kind, name) {
  return crypto.createHmac('sha256', secret).update(`${domain}\n${kind}\n${name}`).digest('hex').slice(0, 32);
}

// The folder a preview serves: a site's public/ (or the site itself when index.html sits at its
// top), a design draft's own folder. null when there is nothing to show yet.
function previewRoot(rootDir, domain, kind, name) {
  const dir = itemDir(rootDir, domain, kind, name);
  if (kind === 'design') return dir;
  if (kind !== 'sites') return null;
  const pub = path.join(dir, 'public');
  if (statOrNull(path.join(pub, 'index.html'))) return pub;
  return null;
}

function previewPath(secret, rootDir, domain, kind, name) {
  let root = null;
  try { root = previewRoot(rootDir, domain, kind, name); } catch { return null; }
  return root ? `/preview/${previewKey(secret, domain, kind, name)}/${domain}/${kind}/${name}/` : null;
}

// Answers a /preview/… request. Always answers: a wrong key and a missing file look the same.
function servePreview(res, pathname, { rootDir, secret }) {
  const plain = (status, text) => { res.writeHead(status, { ...PREVIEW_HEAD, 'Content-Type': 'text/plain; charset=utf-8' }); res.end(text); };
  const redirect = () => { res.writeHead(302, { ...PREVIEW_HEAD, Location: `${pathname}/` }); res.end(); };
  if (pathname === '/preview/ping') { res.writeHead(204, PREVIEW_HEAD); return res.end(); }
  const m = PREVIEW_RE.exec(pathname);
  if (!m) return plain(404, 'Not found.');
  let rest;
  try { rest = decodeURIComponent(m[5] || ''); } catch { return plain(404, 'Not found.'); }
  const [, key, domain, kind, name] = m;
  const want = previewKey(secret, domain, kind, name);
  if (!crypto.timingSafeEqual(Buffer.from(key), Buffer.from(want)) || !info.listAccountNames(rootDir).includes(domain)) return plain(404, 'Not found.');
  let root;
  try { root = previewRoot(rootDir, domain, kind, name); } catch { return plain(404, 'Not found.'); }
  if (!root) return plain(404, 'This site has no public/ folder to show yet.');
  if (!m[5]) return redirect();
  let rel = rest.replace(/^\/+/, '');
  if (!rel || rel.endsWith('/')) rel += 'index.html';
  // An editor document's pages are drawn on request by the editor's renderer.
  if (kind === 'design' && design.hasDocument(root)) {
    if (rel === design.DOC_RENDER_FILE) {
      const asset = design.docRenderAsset();
      if (!asset) return plain(404, 'Not found.');
      const data = fs.readFileSync(asset);
      // Versioned by the engine build in its URL, so every page of every draft reuses one download.
      res.writeHead(200, { ...PREVIEW_HEAD, 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Encoding': 'gzip', 'Content-Length': data.length });
      return res.end(data);
    }
    if (design.pageIndex(rel) < 0 && design.liveIndex(rel) < 0) return plain(404, 'Not found.');
    if (!design.available()) return plain(503, design.NOT_INSTALLED);
    return design.renderPage(root, rel).then((html) => {
      if (html === null) return plain(404, 'Not found.');
      const apiKey = info.isValidDomain(domain) ? info.readApiKey(rootDir, domain) : null;
      if (apiKey && html.includes(apiKey)) return plain(404, "This page holds the account's API key, so it is not shown.");
      const data = Buffer.from(withBridge(html));
      res.writeHead(200, { ...PREVIEW_HEAD, 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': data.length });
      return res.end(data);
    }, () => plain(500, 'This page could not be drawn.'));
  }
  let file;
  try { file = resolveFile(root, rel); } catch { return plain(404, 'Not found.'); }
  let st = statOrNull(file);
  if (st && st.isDirectory()) return redirect();
  // A single-page app answers its own routes with index.html.
  if (!st && kind === 'sites' && !path.extname(rel)) { file = path.join(root, 'index.html'); st = statOrNull(file); }
  if (!st || !st.isFile()) return plain(404, 'Not found.');
  const ext = path.extname(file).toLowerCase();
  const type = PREVIEW_MIME[ext] || 'application/octet-stream';
  if (PREVIEW_TEXT.has(ext)) {
    let data = fs.readFileSync(file);
    const apiKey = info.isValidDomain(domain) ? info.readApiKey(rootDir, domain) : null;
    if (apiKey && data.includes(apiKey)) return plain(404, "This file holds the account's API key, so it is not shown.");
    if (ext === '.html' || ext === '.htm') data = Buffer.from(withBridge(data.toString('utf8')));
    res.writeHead(200, { ...PREVIEW_HEAD, 'Content-Type': type, 'Content-Length': data.length });
    return res.end(data);
  }
  res.writeHead(200, { ...PREVIEW_HEAD, 'Content-Type': type, 'Content-Length': st.size });
  return fs.createReadStream(file).pipe(res);
}

module.exports = {
  KINDS, DESIGN_TYPES, MAX_FILE,
  tree, readFile, writeFile, deleteItem,
  listItems, listDesigns, createDesign, setDesignBrand, addPage, addComment, changeComment, designMeta, itemDir,
  itemCode, createItem,
  describeContext, contextNote,
  previewKey, previewPath, servePreview, withBridge,
};
