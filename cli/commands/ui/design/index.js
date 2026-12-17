'use strict';

// A design draft is an editor document (document.json, pages and nodes): the ✦ designer's own tools
// change it and the editor's renderer draws it. Both come from design-studio, bundled in engine/ by
// scripts/design-engine/build.mjs (npm run design:sync), so the Design tab designs the way the
// editor's ✦ does. The draft's brand/ folder holds what the platform's designer loads for its brand
// (prolibu-designer-agent `context`).

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ENGINE_DIR = path.join(__dirname, 'engine');
const DOC_FILE = 'document.json';
const PAGE_FILE_RE = /^page-(\d+)\.html$/;
// Pages the designer is still writing, shown after the document's own (the editor's live preview).
const LIVE_FILE_RE = /^live-(\d+)\.html$/;
const LIVE_MS = 250; // how often at most the live pages are recomposed, as in the editor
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

// A page and every node under it: what its sheet is drawn from, so the page reloads only the sheets that changed.
function pageSig(nodes, page) {
  const h = crypto.createHash('sha1').update(JSON.stringify(page));
  const stack = [page.rootId];
  while (stack.length) {
    const n = nodes[stack.pop()];
    if (!n) continue;
    h.update(JSON.stringify(n));
    if (Array.isArray(n.children)) stack.push(...n.children);
  }
  return h.digest('hex').slice(0, 12);
}

const sheet = (prefix, nodes) => (p, i) => ({ file: `${prefix}-${i + 1}.html`, name: String(p.name || `Page ${i + 1}`), width: p.size && p.size.width, height: p.size && p.size.height, sig: pageSig(nodes, p) });

// The page shows each page of the document as one sheet, page-1.html, page-2.html… in order.
function documentPages(doc) {
  return doc.pages.map(sheet('page', doc.nodes));
}

const pageIndex = (file) => { const m = PAGE_FILE_RE.exec(String(file || '')); return m ? Number(m[1]) - 1 : -1; };
const liveIndex = (file) => { const m = LIVE_FILE_RE.exec(String(file || '')); return m ? Number(m[1]) - 1 : -1; };

// resolved draft folder → { pages, nodes }: the pages of an insert_pages call still being written.
const live = new Map();
const liveSheets = (dir) => { const l = live.get(path.resolve(dir)); return l ? l.pages.map(sheet('live', l.nodes)) : []; };

// One page as the editor's renderer draws it, with its Google Fonts. null when there is no such page.
// The script that draws a page the way the proposal viewer does: doc-render fills its variables
// and components (quote, signature, cover letter header, agent card…) with the editor's sample deal.
const PAINT = "(function(){var D=window.DocRender;var root=document.getElementById('doc').attachShadow({mode:'open'});"
  + "var f=D.shadowFontInjector&&D.shadowFontInjector.getSharedFontSheet&&D.shadowFontInjector.getSharedFontSheet();"
  // The proposal viewer's sheets (useProposalDocRender): the components' styles, then the shared fonts.
  + "root.adoptedStyleSheets=[D.styles,f].filter(Boolean);"
  + "var wrap=document.createElement('div');wrap.setAttribute('data-dr-root','');root.appendChild(wrap);"
  + "var read=function(d,id){return JSON.parse(d.getElementById(id).textContent);};"
  // Emptied and painted in the same task as the render, like the suite: no blank frame in between.
  + "var paint=function(d){var t=read(d,'template'),s=read(d,'sample');wrap.replaceChildren();"
  + "try{wrap.innerHTML=D.render({shadowRoot:root,doc:s.doc,template:t,styleSheet:D.styles,preferences:s.preferences,mode:'replace'});}"
  + "catch(e){wrap.innerHTML=t;console.error('doc-render',e);}};"
  + "paint(document);"
  // The page changed: the preview bridge asks for this instead of reloading, so the sheet is redrawn in place
  // (no white flash, no second load of doc-render). Fonts the new version uses are linked too.
  + "window.__prolibuRefresh=function(){return fetch(location.href,{cache:'no-store'}).then(function(r){if(!r.ok)throw new Error(r.status);return r.text();})"
  + ".then(function(h){var d=new DOMParser().parseFromString(h,'text/html');var have=[].map.call(document.querySelectorAll('link[rel=stylesheet]'),function(l){return l.getAttribute('href');});"
  + "d.querySelectorAll('link[rel=stylesheet]').forEach(function(l){if(have.indexOf(l.getAttribute('href'))<0)document.head.appendChild(l.cloneNode());});paint(d);});};"
  // Comment mode (the page turns it on): the piece under the pointer is outlined, and a click on it is
  // told to the page instead of reaching the document (its links and buttons do nothing meanwhile).
  + "var mode=false,box=document.createElement('div'),cur=document.createElement('style');cur.textContent='*{cursor:crosshair!important}';"
  + "box.style.cssText='position:fixed;display:none;pointer-events:none;z-index:2147483647;border-radius:2px;outline:2px solid #2563eb;outline-offset:1px';document.body.appendChild(box);"
  + "var at=function(e){var p=e.composedPath?e.composedPath():[];for(var i=0;i<p.length;i++){if(p[i]&&p[i].getAttribute&&p[i].getAttribute('data-node-id'))return p[i];}return null;};"
  + "addEventListener('mousemove',function(e){if(!mode)return;var n=at(e);if(!n){box.style.display='none';return;}var r=n.getBoundingClientRect();"
  + "box.style.left=r.left+'px';box.style.top=r.top+'px';box.style.width=r.width+'px';box.style.height=r.height+'px';box.style.display='block';},true);"
  + "document.addEventListener('mouseleave',function(){box.style.display='none';});"
  + "addEventListener('click',function(e){if(!mode)return;e.preventDefault();e.stopPropagation();var n=at(e);"
  + "if(n)parent.postMessage({source:'prolibu-preview',type:'pick',node:n.getAttribute('data-node-id'),x:e.clientX,y:e.clientY},'*');},true);"
  + "addEventListener('message',function(e){if(e.source!==parent||!e.data||e.data.source!=='prolibu-ui'||e.data.type!=='comment-mode')return;"
  + "mode=!!e.data.on;if(e.data.color)box.style.outlineColor=String(e.data.color);if(mode)root.appendChild(cur);else{cur.remove();box.style.display='none';}});"
  + "})();";
// Functional components doc-render could not fill still show where they go.
const PLACEHOLDER_STYLE = '<style>.page{margin:0!important;box-shadow:none!important}'
  + '[data-plugin-id]:empty{min-height:120px;display:flex;align-items:center;justify-content:center;border:1px dashed #c4c4c4;border-radius:8px;background:#fafafa}'
  + '[data-plugin-id]:empty::before{content:"Filled in with the deal\'s data when the proposal opens";font:12px/1.4 system-ui,sans-serif;color:#8a8a8a}</style>';
// JSON inside a <script> block: "</script>" or "<!--" in a text must not end it.
const scriptJson = (value) => JSON.stringify(value).replace(/</g, '\\u003c');

// The editor shows variables as chips; here they are filled, so the sample also gets the ones its
// variable menu offers (lib/wildcards/variables.ts) and its mock data leaves out.
function sampleDeal(e) {
  const m = e.mockAgentData;
  const c = e.mockProposalData.contact;
  const a = m.address || {};
  const my = { companyName: m.company && m.company.companyName, fullAddress: [a.street, a.city, a.state].filter(Boolean).join(', '), ...m };
  const contact = { fullName: `${c.firstName} ${c.lastName}`, jobTitle: 'Operations Director', companyName: 'Northwind Traders', mobile: '+1 (555) 010-0200', whatsapp: '+1 (555) 010-0200', fullAddress: '450 Market St, San Francisco, CA', ...c };
  const quote = { ...e.mockQuoteData, paymentPlan: e.mockPaymentPlanData };
  return { doc: { ...e.mockProposalData, my, contact, proposal: { ...e.mockProposalData.proposal, quote } }, preferences: e.mockPreferenceData };
}

async function renderPage(dir, file) {
  const doc = readDocument(dir);
  if (!doc) return null;
  const l = liveIndex(file) >= 0 ? live.get(path.resolve(dir)) : null;
  const page = l ? l.pages[liveIndex(file)] : doc.pages[pageIndex(file)];
  if (!page) return null;
  const e = await engine();
  const html = e.renderDocumentToFullHTML({ ...doc, nodes: l ? { ...doc.nodes, ...l.nodes } : doc.nodes, pages: [page] });
  const families = new Set();
  for (const m of html.matchAll(/font-family:\s*(?:&quot;|["'])?([^";'&,<]+)/g)) {
    const f = m[1].trim();
    if (f && !GENERIC_FONTS.has(f.toLowerCase())) families.add(f);
  }
  // The editor's own link (buildGoogleFontsUrl): every weight, missing ones are ignored.
  const links = [...families].map((f) => `<link rel="stylesheet" href="https://fonts.googleapis.com/css?family=${encodeURIComponent(f).replace(/%20/g, '+')}:100,200,300,400,500,600,700,800,900&display=swap">`).join('');
  const headEnd = html.search(/<\/head>/i);
  const styles = [...html.slice(0, headEnd < 0 ? 0 : headEnd).matchAll(/<style[\s\S]*?<\/style>/gi)].map((m) => m[0]).join('');
  const body = (/<body[^>]*>([\s\S]*)<\/body>/i.exec(html) || [null, html])[1];
  const template = styles + PLACEHOLDER_STYLE + body;
  // An engine built before doc-render was bundled: the page as the editor's renderer gives it.
  const bundle = docRenderAsset();
  if (!bundle) return html.replace('</head>', `${links}${PLACEHOLDER_STYLE}<style>html,body{margin:0;overflow:hidden}</style></head>`);
  const version = Math.round(fs.statSync(bundle).mtimeMs);
  return `<!DOCTYPE html><html><head><meta charset="utf-8">${links}<style>html,body{margin:0;overflow:hidden}</style></head><body><div id="doc"></div>`
    + `<script src="${DOC_RENDER_FILE}?v=${version}"></script>`
    + `<script type="application/json" id="template">${scriptJson(template)}</script>`
    + `<script type="application/json" id="sample">${scriptJson(sampleDeal(e))}</script>`
    + `<script>${PAINT}</script></body></html>`;
}

// doc-render's bundle, served next to the pages it draws (gzipped: 1.7 MB instead of 7.8).
const DOC_RENDER_FILE = '_doc-render.js';
function docRenderAsset() {
  const file = path.join(ENGINE_DIR, 'doc-render.js.gz');
  return fs.existsSync(file) ? file : null;
}

// ─── Comments pinned on the pages ────────────────────────────────────────────
// The person pins a comment on a piece of a page; the page sends them to the designer as one message.

const COMMENTS_FILE = 'comments.json';
const COMMENT_MAX = 2000;
const COMMENTS_MAX = 200;
// The editor renderer's data-node-id: the node's type, then the start of its id.
const RENDERED_ID_RE = /^node-[a-z]+-([0-9a-f-]{8,36})$/;

function readComments(dir) {
  const raw = readJson(path.join(dir, COMMENTS_FILE));
  return raw && Array.isArray(raw.comments) ? raw.comments.filter((c) => c && typeof c.id === 'string' && typeof c.text === 'string' && typeof c.page === 'string') : [];
}

function writeComments(dir, comments) {
  const file = path.join(dir, COMMENTS_FILE);
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify({ comments }, null, 2)}\n`);
  fs.renameSync(`${file}.tmp`, file);
}

// The piece a click picked: the one node of the page whose id starts as the rendered one says.
function pickedNode(doc, page, rendered) {
  const m = RENDERED_ID_RE.exec(String(rendered || ''));
  if (!m) return null;
  const hits = [];
  const stack = [page.rootId];
  while (stack.length) {
    const n = doc.nodes[stack.pop()];
    if (!n) continue;
    if (String(n.id).startsWith(m[1])) hits.push(n);
    if (Array.isArray(n.children)) stack.push(...n.children);
  }
  return hits.length === 1 ? hits[0] : null;
}

function nodeLabel(n) {
  const type = String(n.type || 'node').toLowerCase();
  const text = String(typeof n.characters === 'string' ? n.characters : n.name || '').replace(/\s+/g, ' ').trim();
  return text ? `${type} «${text.length > 60 ? `${text.slice(0, 60)}…` : text}»` : type;
}

// As the page shows them: numbered in reading order (page, then top to bottom), each with its sheet.
// A comment whose page is gone is kept in the file but not shown.
function listComments(dir, doc) {
  const pages = new Map(doc.pages.map((p, i) => [p.id, { i, name: String(p.name || `Page ${i + 1}`) }]));
  return readComments(dir).filter((c) => pages.has(c.page))
    .sort((a, b) => pages.get(a.page).i - pages.get(b.page).i || a.y - b.y || a.x - b.x)
    .map((c, k) => {
      const p = pages.get(c.page);
      return { id: c.id, n: k + 1, file: `page-${p.i + 1}.html`, pageName: p.name, node: c.node, label: c.label, text: c.text, status: c.status === 'sent' ? 'sent' : 'open', x: c.x, y: c.y, who: c.who || null, at: c.at || null };
    });
}

const commentText = (v) => (typeof v === 'string' ? v.trim() : '');

// body: { page: 'page-N.html', node: rendered data-node-id, x, y (where it was clicked, in page px), text }
function addComment(dir, body, who) {
  const doc = readDocument(dir);
  if (!doc) throw new Error('Comments are for drafts the designer makes.');
  const text = commentText(body && body.text);
  if (!text) throw new Error('Write the comment first.');
  if (text.length > COMMENT_MAX) throw new Error(`A comment has at most ${COMMENT_MAX} characters.`);
  const page = doc.pages[pageIndex(body.page)];
  if (!page) throw new Error('That page is not in the draft any more.');
  const node = pickedNode(doc, page, body.node);
  if (!node) throw new Error('That piece is not on the page any more: pick it again.');
  const comments = readComments(dir);
  if (comments.length >= COMMENTS_MAX) throw new Error('This draft has too many comments: resolve some first.');
  const at = (v, max) => Math.round(Math.max(0, Math.min(Number(max) || 4000, Number(v) || 0)));
  const size = page.size || {};
  const comment = { id: crypto.randomBytes(6).toString('hex'), page: page.id, node: node.id, label: nodeLabel(node), text, x: at(body.x, size.width), y: at(body.y, size.height), status: 'open', who: who || null, at: new Date().toISOString() };
  writeComments(dir, [...comments, comment]);
  return comment.id;
}

// changes: { text?, status?: 'open'|'sent' }, or { delete: true }
function changeComment(dir, id, changes) {
  const comments = readComments(dir);
  const i = comments.findIndex((c) => c.id === id);
  if (i < 0) throw new Error('That comment is not in the draft any more.');
  if (changes && changes.delete === true) comments.splice(i, 1);
  else {
    if (changes && changes.text !== undefined) {
      const text = commentText(changes.text);
      if (!text) throw new Error('Write the comment first, or delete it.');
      if (text.length > COMMENT_MAX) throw new Error(`A comment has at most ${COMMENT_MAX} characters.`);
      comments[i].text = text;
    }
    if (changes && changes.status !== undefined) {
      if (!['open', 'sent'].includes(changes.status)) throw new Error('Unknown comment status.');
      comments[i].status = changes.status;
    }
  }
  writeComments(dir, comments);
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
function createDesigner({ dir, listBrands, selectBrand, agentInstructions }) {
  let gate = null;
  // The instructions of the account's own ✦ (read when the session starts); the engine's copy without them.
  let agentText = null;
  let pageMap = {};
  let brands = [];
  let skillChars = 0;
  // The live preview of the insert_pages call being written (livePreview.ts in the editor).
  const key = path.resolve(dir);
  const stream = { text: '', timer: null, tokens: null, sig: '', gen: 0, notify: null };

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

  // The real insert replaces the live pages, whatever its outcome (a rejected one is rewritten).
  const call = (tool, args) => serial(() => run(tool, args)).finally(() => { if (tool === 'insert_pages') clearLive(); });

  function clearLive() {
    clearTimeout(stream.timer);
    Object.assign(stream, { text: '', timer: null, tokens: null, sig: '', gen: stream.gen + 1 });
    live.delete(key);
  }

  // Composes the pages that can already be composed, skipped when no new piece arrived.
  async function recompose() {
    stream.timer = null;
    const gen = stream.gen;
    const e = await engine();
    if (!stream.tokens) stream.tokens = (await brandOf(dir)).tokens;
    if (gen !== stream.gen || !stream.tokens) return;
    const reply = e.partialArgsToReplyText(stream.text);
    let pages = [];
    try { pages = reply ? e.compilePartialReply(reply, stream.tokens) : []; } catch { /* the next piece fixes it */ }
    const sig = pages.map((p) => `${p.page.name}:${(p.childNodes || []).length}`).join('|');
    if (!pages.length || sig === stream.sig) return;
    stream.sig = sig;
    const nodes = {};
    for (const p of pages) for (const n of [p.rootFrame, ...(p.childNodes || [])]) nodes[n.id] = n;
    live.set(key, { pages: pages.map((p) => p.page), nodes });
    if (stream.notify) stream.notify();
  }

  return {
    // The ✦'s production instructions, and what is different here.
    instructions() {
      return `${agentText || fs.readFileSync(path.join(ENGINE_DIR, 'instructions.md'), 'utf8')}\n\n## In this CLI\n\n- The design editor here is the Design tab of the Prolibu CLI: the person sees the draft's pages on the left and talks to you on the right. Your tools are the editor's, named mcp__designer__<tool> (mcp__designer__insert_pages, mcp__designer__get_design_guide…), and they change the draft's document.json; never edit that file by hand.\n- A deal's data (use_deal) and free mode are not available here. There is no selection: to change one piece, find its id with read_page and use replace_node.\n- The person can pin comments on pieces of the pages; they arrive as one numbered message, each with the piece's node id. Change exactly those pieces (read_page, then replace_node), and answer by number.\n- There is no undo (Ctrl+Z) here, whatever a tool result says: never offer it, and before deleting pages or replacing a whole page the person did not name, ask.\n- The proposal's cover letter is DESIGNED from the letter-01…letter-03 variants (get_variants), as the rules above say; the letter-of-intention template is a letter of intent, only when the person asks for one. A «complete» proposal has 4–6 content sheets, no more.`;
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
    // The arguments of an insert_pages call so far (the whole text, not a piece); notify() runs when the
    // live pages change. shortcut: one call at a time (a second call in the same reply replaces the first's preview).
    partial(text, notify) {
      if (!text.startsWith(stream.text)) stream.sig = '';
      stream.text = text;
      stream.notify = notify;
      if (!stream.timer) stream.timer = setTimeout(() => recompose().catch(() => {}), LIVE_MS);
    },
    clearLive,
    // An in-process MCP server with the editor's tools, for the Agent SDK session.
    // Called when the session starts, before instructions().
    async mcpServer(sdk, z) {
      const e = await engine();
      if (agentInstructions) agentText = await agentInstructions().catch(() => null);
      const tools = [...e.DESIGN_TOOLS, USE_DESIGN_SKILLS].map((t) => sdk.tool(t.name, t.description, z.fromJSONSchema(t.parameters).shape, async (args) => {
        const r = await call(t.name, args);
        if (!r.ok) return { content: [{ type: 'text', text: r.error }], isError: true };
        const images = (r.images || []).map((uri) => /^data:([^;]+);base64,(.+)$/.exec(uri)).filter(Boolean).map((m) => ({ type: 'image', mimeType: m[1], data: m[2] }));
        return { content: [{ type: 'text', text: r.applied }, ...images] };
      }));
      // Always in the prompt, as in the editor: deferred behind tool search, the model guessed arguments.
      return sdk.createSdkMcpServer({ name: 'designer', version: '1.0.0', tools, alwaysLoad: true });
    },
  };
}

module.exports = { DOC_FILE, DOC_RENDER_FILE, NOT_INSTALLED, available, engine, docRenderAsset, hasDocument, readDocument, writeDocument, newDocument, documentPages, liveSheets, pageIndex, liveIndex, renderPage, listComments, addComment, changeComment, iconPaths, createDesigner };
