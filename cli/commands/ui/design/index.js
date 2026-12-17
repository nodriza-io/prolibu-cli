'use strict';

// A design draft is an editor document (document.json, pages and nodes): the ✦ designer's own tools
// change it and the editor's renderer draws it. Both come from design-studio, bundled in engine/ by
// scripts/design-engine/build.mjs (npm run design:sync), so the Design tab designs the way the
// editor's ✦ does. The draft's brand/ folder holds what the platform's designer loads for its brand
// (prolibu-designer-agent `context`).

const fs = require('fs');
const path = require('path');

const ENGINE_DIR = path.join(__dirname, 'engine');
const DOC_FILE = 'document.json';
const PAGE_FILE_RE = /^page-(\d+)\.html$/;
const ICONS_DIR = path.join(path.dirname(require.resolve('@phosphor-icons/core')), '..', 'assets');
const ICON_WEIGHTS = new Set(['thin', 'light', 'regular', 'bold', 'fill', 'duotone']);
const SKILL_TURN_MAX = 48000; // the platform's cap on the skill texts one turn loads
const GENERIC_FONTS = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'inherit', 'initial']);

// The engine is built from the private design-studio repo, so this public repo never holds it:
// each computer builds it with npm run design:sync (scripts/design-engine/build.js).
const available = () => fs.existsSync(path.join(ENGINE_DIR, 'engine.cjs'));
const NOT_INSTALLED = 'The design editor engine is not installed on this computer: run npm run design:sync in the CLI folder (it needs the GitHub CLI logged in with access to nodriza-io/design-studio).';

// Loaded on the first use (1.5 MB): only a design draft needs it.
let loading = null;
const engine = () => (loading ||= Promise.resolve().then(() => {
  if (!available()) throw new Error(NOT_INSTALLED);
  return require('./engine/engine.cjs');
}));

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

// ─── The document ────────────────────────────────────────────────────────────

const hasDocument = (dir) => fs.existsSync(path.join(dir, DOC_FILE));

function readDocument(dir) {
  const doc = readJson(path.join(dir, DOC_FILE));
  return doc && Array.isArray(doc.pages) && doc.nodes && typeof doc.nodes === 'object' ? doc : null;
}

function writeDocument(dir, doc) {
  const file = path.join(dir, DOC_FILE);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(doc));
  fs.renameSync(`${file}.tmp`, file);
}

// The editor starts a template with one empty page; here the designer makes every page.
async function newDocument(title) {
  const doc = (await engine()).createDocument(title);
  for (const p of doc.pages) delete doc.nodes[p.rootId];
  doc.pages = [];
  return doc;
}

// The page shows each page of the document as one sheet, page-1.html, page-2.html… in order.
function documentPages(doc) {
  return doc.pages.map((p, i) => ({ file: `page-${i + 1}.html`, name: String(p.name || `Page ${i + 1}`), width: p.size && p.size.width, height: p.size && p.size.height }));
}

const pageIndex = (file) => { const m = PAGE_FILE_RE.exec(String(file || '')); return m ? Number(m[1]) - 1 : -1; };

// One page as the editor's renderer draws it, with its Google Fonts. null when there is no such page.
async function renderPage(dir, file) {
  const doc = readDocument(dir);
  const page = doc && doc.pages[pageIndex(file)];
  if (!page) return null;
  const html = (await engine()).renderDocumentToFullHTML({ ...doc, pages: [page] });
  const families = new Set();
  for (const m of html.matchAll(/font-family:\s*(?:&quot;|["'])?([^";'&,<]+)/g)) {
    const f = m[1].trim();
    if (f && !GENERIC_FONTS.has(f.toLowerCase())) families.add(f);
  }
  // The editor's own link (buildGoogleFontsUrl): every weight, missing ones are ignored.
  const links = [...families].map((f) => `<link rel="stylesheet" href="https://fonts.googleapis.com/css?family=${encodeURIComponent(f).replace(/%20/g, '+')}:100,200,300,400,500,600,700,800,900&display=swap">`).join('');
  // Functional pages (quote, signature…) are platform components the proposal viewer fills in:
  // the preview shows where each one goes.
  const style = '<style>html,body{margin:0;overflow:hidden}.page{margin:0!important;box-shadow:none!important}'
    + '[data-plugin-id]:empty{min-height:120px;display:flex;align-items:center;justify-content:center;border:1px dashed #c4c4c4;border-radius:8px;background:#fafafa}'
    + '[data-plugin-id]:empty::before{content:attr(data-plugin-id) " · filled in by the proposal viewer";font:12px/1.4 system-ui,sans-serif;color:#8a8a8a}</style>';
  return html.replace('</head>', `${links}${style}</head>`);
}

// ─── What the tools read ─────────────────────────────────────────────────────

let iconFiles = null; // PascalCase name → kebab-case file stem, from @phosphor-icons/core
function icons() {
  if (!iconFiles) {
    iconFiles = new Map(fs.readdirSync(path.join(ICONS_DIR, 'regular')).filter((f) => f.endsWith('.svg')).map((f) => {
      const stem = f.slice(0, -4);
      return [stem.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(''), stem];
    }));
  }
  return iconFiles;
}

// Same stroke as the editor's (phosphorPathFromDefs): every path of that weight, joined.
function iconPaths(keys) {
  const out = {};
  for (const key of keys) {
    const [name, weight] = String(key).split('/');
    const stem = icons().get(name);
    if (!stem || !ICON_WEIGHTS.has(weight)) continue;
    let svg;
    try { svg = fs.readFileSync(path.join(ICONS_DIR, weight, weight === 'regular' ? `${stem}.svg` : `${stem}-${weight}.svg`), 'utf8'); } catch { continue; }
    const ds = [...svg.matchAll(/\sd="([^"]+)"/g)].map((m) => m[1]);
    if (ds.length) out[key] = ds.join(' ');
  }
  return out;
}

function thumbData(id) {
  if (!/^[a-z0-9-]+$/.test(String(id))) return null;
  try { return `data:image/jpeg;base64,${fs.readFileSync(path.join(ENGINE_DIR, 'thumbs', `${id}.jpg`)).toString('base64')}`; } catch { return null; }
}

// The brand the draft was made for (brand/, written by designer.js context), merged over the
// editor's base tokens the way the editor merges them. No brand: the editor's neutral palette.
async function brandOf(dir) {
  const e = await engine();
  const base = await e.publishedBaseTokens();
  const b = readJson(path.join(dir, 'brand', 'brand.json'));
  const assets = b ? readJson(path.join(dir, 'brand', 'assets.json')) : null;
  const neutral = e.parseDesignTokens(e.mergeAgentTokens(e.NEUTRAL_TOKENS, base));
  // The menu's assets read the way the editor reads them (tags, undescribed…).
  const out = { tokens: neutral.ok ? neutral.tokens : null, assets: e.parseCatalogAssets(assets), skills: [], warning: null };
  if (!b) return out;
  out.skills = Array.isArray(b.skills) ? b.skills : [];
  if (b.tokens) {
    const parsed = e.parseDesignTokens(e.mergeAgentTokens(base, b.tokens));
    if (parsed.ok) out.tokens = parsed.tokens;
    else out.warning = 'The brand\'s tokens are not valid: designing with the base palette.';
  }
  return out;
}

// ─── The designer of one draft ───────────────────────────────────────────────

// The platform runs it on the server (builtin useDesignSkills); here it reads the draft's brand/.
const USE_DESIGN_SKILLS = {
  name: 'use_design_skills',
  description: "Without ids: returns the account's design skill catalog for this document (id, name, classification) and loads the always-on ones (the brand guide). With ids (up to 10): loads those skills. Returns their texts in `loaded`; ids outside the catalog come back in `rejected`.",
  parameters: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' }, maxItems: 10 } } },
};

// Every tool call, of any draft, runs alone: the editor's store holds one document at a time.
let chain = Promise.resolve();
const serial = (fn) => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };

/**
 * The ✦ designer for the draft in `dir`. `listBrands()` resolves to [{ workspace, name }] (the
 * brands the platform's designer offers) and `selectBrand(workspace)` switches the draft to one,
 * resolving to { name }; both come from the server, which holds the account's client.
 */
function createDesigner({ dir, listBrands, selectBrand }) {
  let gate = null;
  let pageMap = {};
  let brands = [];
  let skillChars = 0;

  function useSkills(args, brand) {
    const ids = Array.isArray(args && args.ids) ? args.ids.map(String).slice(0, 10) : null;
    const pick = ids ? brand.skills.filter((s) => ids.includes(s.id)) : brand.skills.filter((s) => s.alwaysOn);
    const loaded = [];
    for (const s of pick) {
      let text = null;
      try { text = s.file ? fs.readFileSync(path.join(dir, 'brand', s.file), 'utf8') : null; } catch { /* gone */ }
      if (text === null) continue;
      const room = SKILL_TURN_MAX - skillChars;
      if (room <= 0) break;
      if (text.length > room) text = `${text.slice(0, room)}\n\n(…recortado)`;
      skillChars += text.length;
      loaded.push({ id: s.id, name: s.name, content: text });
    }
    const rejected = ids ? ids.filter((id) => !brand.skills.some((s) => s.id === id)) : [];
    const catalog = brand.skills.map((s) => ({ id: s.id, name: s.name, classification: s.classification, alwaysOn: s.alwaysOn }));
    return { ok: true, applied: JSON.stringify(ids ? { loaded, rejected } : { catalog, loaded, rejected }) };
  }

  async function run(tool, args) {
    const e = await engine();
    const brand = await brandOf(dir);
    if (tool === 'use_design_skills') return useSkills(args, brand);
    const doc = readDocument(dir);
    if (!doc) return { ok: false, error: `${DOC_FILE} is missing or broken in this draft.` };
    if (tool === 'list_brands' || tool === 'use_brand') brands = (await listBrands()).map((b) => ({ id: b.workspace, name: b.name }));
    const meta = readJson(path.join(dir, 'design.json')) || {};
    const active = meta.brand && meta.brand.workspace ? { id: meta.brand.workspace, name: meta.brand.name } : { id: '', name: '' };
    const before = JSON.stringify(doc);
    e.useEditorStore.getState().setDocument(doc);
    const deps = {
      fetchText: e.publishedText,
      resolvePhotos: async (json) => json,
      stockPhotos: false,
      tokens: () => brand.tokens,
      assets: () => brand.assets,
      assetsFromSkem: () => true,
      pageMap: () => pageMap,
      setPageMap: (m) => { pageMap = m; },
      activePageId: () => e.useEditorStore.getState().currentPageId || null,
      barState: () => ({ brand: active.id, skills: [], libre: false }),
      brandList: () => brands,
      activeBrand: () => ({ ...active, libre: false }),
      selectBrand: async (id, libre) => {
        if (libre) throw new Error('Free mode is not available in the CLI: design with the brand, or make a draft without one.');
        return selectBrand(id);
      },
      useDeal: async () => { throw new Error("A deal's data is not available in the CLI yet: ask the person for the figures."); },
      // Nothing is laid out on screen here: the compile's own measures are the ones reported.
      editor: { ...e.defaultEditorOps, waitForLayout: async () => {}, realLayoutFeedback: () => null, bringPageIntoView: () => {} },
      iconNames: async () => [...icons().keys()],
      iconPaths: async (keys) => iconPaths(keys),
      variantCatalog: async () => ({ entries: e.bundledVariants(), thumb: async (id) => thumbData(id) }),
      ...(gate ? { baseGate: gate } : {}),
    };
    const result = await e.runDesignTool({ tool, args }, deps);
    const after = e.useEditorStore.getState().document;
    if (after && JSON.stringify(after) !== before) writeDocument(dir, after);
    return result;
  }

  const call = (tool, args) => serial(() => run(tool, args));

  return {
    // The ✦'s production instructions, and what is different here.
    instructions() {
      return `${fs.readFileSync(path.join(ENGINE_DIR, 'instructions.md'), 'utf8')}\n\n## In this CLI\n\n- The design editor here is the Design tab of the Prolibu CLI: the person sees the draft's pages on the left and talks to you on the right. Your tools are the editor's, named mcp__designer__<tool> (mcp__designer__insert_pages, mcp__designer__get_design_guide…), and they change the draft's document.json; never edit that file by hand.\n- A deal's data (use_deal) and free mode are not available here. There is no selection: to change one piece, find its id with read_page and use replace_node.`;
    },
    // A new message from the person: the guide's base must be read again before designing.
    async newTurn() { gate = (await engine()).createBaseGate(); skillChars = 0; },
    // What the editor publishes to the ✦ with each message: the page in view, the pages, the brand.
    async context(file) {
      const e = await engine();
      const doc = readDocument(dir);
      if (!doc) return '';
      const meta = readJson(path.join(dir, 'design.json')) || {};
      const b = readJson(path.join(dir, 'brand', 'brand.json'));
      return e.buildHostContext({
        page: doc.pages[pageIndex(file)] || doc.pages[0] || null,
        nodes: doc.nodes,
        selection: [],
        brandLabel: meta.brand ? meta.brand.name : null,
        skillNames: b && Array.isArray(b.skills) ? b.skills.filter((s) => s.alwaysOn).map((s) => s.name) : [],
        pageNames: doc.pages.map((p) => p.name),
        documentKind: 'template',
      });
    },
    call,
    // An in-process MCP server with the editor's tools, for the Agent SDK session.
    async mcpServer(sdk, z) {
      const e = await engine();
      const tools = [...e.DESIGN_TOOLS, USE_DESIGN_SKILLS].map((t) => sdk.tool(t.name, t.description, z.fromJSONSchema(t.parameters).shape, async (args) => {
        const r = await call(t.name, args);
        if (!r.ok) return { content: [{ type: 'text', text: r.error }], isError: true };
        const images = (r.images || []).map((uri) => /^data:([^;]+);base64,(.+)$/.exec(uri)).filter(Boolean).map((m) => ({ type: 'image', mimeType: m[1], data: m[2] }));
        return { content: [{ type: 'text', text: r.applied }, ...images] };
      }));
      return sdk.createSdkMcpServer({ name: 'designer', version: '1.0.0', tools });
    },
  };
}

module.exports = { DOC_FILE, NOT_INSTALLED, available, engine, hasDocument, readDocument, writeDocument, newDocument, documentPages, pageIndex, renderPage, iconPaths, createDesigner };
