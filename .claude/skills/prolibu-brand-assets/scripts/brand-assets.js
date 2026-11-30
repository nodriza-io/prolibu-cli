#!/usr/bin/env node
'use strict';

// Builds the standard brand folder of an account, accounts/<domain>/assets/, without a model
// doing the scraping. The agent decides (which logo is the real one, the role of each color);
// this script does the fragile parts: fetching, extracting, downloading, generating, checking.
//
//   brand-assets.js init  <domain> [--workspace <code>]          folders + brand.json skeleton + README (never overwrites)
//   brand-assets.js list  <domain>                              the account brand and every workspace folder, with what each overrides
//   brand-assets.js scan  <domain> <https://website> [--pages 3] [--render off]
//                                                              candidates into assets/_scan/ and scan.json (static pass + a
//                                                              rendered pass in headless Chrome for sites that paint with JS)
//   brand-assets.js build <domain> [--workspace <code>]         colors/colors.css, colors/cobalt.css, colors/palette.svg, fonts/fonts.css,
//                                                              brand.tokens.json (W3C DTCG) and the generated part of brand-guidelines.md
//   brand-assets.js report <domain> [--workspace <code>] [--pdf off]
//                                                              brand-guidelines.html and brand-guidelines.pdf: the kit as a visual
//                                                              document (logos, swatches, type specimens, images, the narrative)
//   brand-assets.js check <domain> [--workspace <code>]         what the folder has and lacks
//
// Workspaces: accounts/<domain>/assets/workspaces/<workspaceCode>/ holds only what differs for
// that workspace (same folders). Its brand.json replaces, section by section, the account's
// brand.json (name, website, guidelines, colors, fonts, logos, images, voice); notes add up.
// Every file path in any brand.json is relative to accounts/<domain>/ and starts with assets/.
//
// Output is JSON. Exit codes: 0 ok, 1 failed, 2 usage error (nothing fetched or written).

const fs = require('fs');
const path = require('path');
const net = require('net');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const dns = require('dns').promises;

const DEFAULT_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const DOMAIN_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
const FOLDERS = ['logos', 'fonts', 'colors', 'images', 'guidelines', '_scan'];
const WS_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/;
const SECTIONS = ['name', 'website', 'guidelines', 'colors', 'fonts', 'logos', 'images', 'voice'];
const ROLES = ['primary', 'secondary', 'accent', 'background', 'surface', 'text', 'neutral', 'success', 'warning', 'error', 'other'];
const FONT_ROLES = ['heading', 'body', 'mono', 'display', 'other'];
const LOGO_VARIANTS = ['primary', 'dark', 'mono', 'icon', 'favicon', 'wordmark', 'other'];
const IMAGE_USES = ['hero', 'product', 'team', 'background', 'other'];
const CHROME_PATHS = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].filter(Boolean);
const LIMITS = { html: 3 * 1024 * 1024, css: 1.5 * 1024 * 1024, file: 4 * 1024 * 1024, total: 40 * 1024 * 1024, stylesheets: 8, images: 10, logos: 12, fonts: 12, timeoutMs: 15000 };
const GENERIC_FONTS = new Set(['inherit', 'initial', 'unset', 'sans-serif', 'serif', 'monospace', 'system-ui', 'ui-sans-serif', 'ui-serif', 'ui-monospace', 'cursive', 'fantasy', '-apple-system', 'blinkmacsystemfont', 'segoe ui', 'roboto', 'helvetica neue', 'arial', 'helvetica', 'apple color emoji', 'segoe ui emoji', 'segoe ui symbol', 'noto color emoji', 'var(--font-sans)', 'times new roman', 'courier new']);

class UsageError extends Error {}

function assertDomain(domain) {
  if (!DOMAIN_RE.test(String(domain || ''))) throw new UsageError('Invalid domain. Expected something like example.prolibu.com.');
}

const assetsDir = (rootDir, domain) => path.join(rootDir, 'accounts', domain, 'assets');
function assertWorkspace(ws) { if (ws !== undefined && ws !== null && !WS_RE.test(String(ws))) throw new UsageError('Invalid workspace code: letters, digits, dots, underscores and hyphens.'); return ws || null; }
// The folder a command works in: the account's assets/ or one workspace under it.
const baseDir = (rootDir, domain, ws) => (ws ? path.join(assetsDir(rootDir, domain), 'workspaces', ws) : assetsDir(rootDir, domain));
const relBase = (ws) => (ws ? `assets/workspaces/${ws}/` : 'assets/');
const readJson = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`); };

function skeleton(domain) {
  return {
    name: '', domain, website: null, guidelines: [], colors: [], fonts: [], logos: [], images: [], voice: '', notes: [], updatedAt: null,
  };
}

const README = (domain) => `# Brand assets of ${domain}

Everything an agent or a person needs to build something that looks like this brand.
\`brand.json\` is the source of truth; the folders hold the files it points to.

| Folder | Holds |
|---|---|
| \`logos/\` | logo.svg (primary), logo-dark.svg, logo-mono.svg, icon.svg, favicon.png … |
| \`colors/\` | colors.css (--brand-* variables) and cobalt.css (Prolibu design-system overrides), both generated from brand.json |
| \`fonts/\` | font files (woff2 preferred) and their license |
| \`images/\` | hero, product and team pictures, each with its source in brand.json |
| \`guidelines/\` | the brand manual (PDF) and any other reference the client gave |
| \`_scan/\` | raw candidates downloaded from the website by the scan; not curated |

Edit brand.json, then run \`node .claude/skills/prolibu-brand-assets/scripts/brand-assets.js build ${domain}\`
to regenerate the CSS, and \`check ${domain}\` to see what is missing.
`;

function cmdInit(rootDir, domain, ws = null) {
  if (ws) cmdInit(rootDir, domain, null); // the account level always exists under a workspace
  const dir = baseDir(rootDir, domain, ws);
  const created = [];
  for (const f of FOLDERS) {
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) { fs.mkdirSync(p, { recursive: true }); created.push(`${relBase(ws)}${f}/`); }
  }
  const manifest = path.join(dir, 'brand.json');
  if (!fs.existsSync(manifest)) { writeJson(manifest, ws ? { workspaceCode: ws, inherits: true, notes: [], updatedAt: null } : skeleton(domain)); created.push(`${relBase(ws)}brand.json`); }
  if (!ws) {
    const readme = path.join(dir, 'README.md');
    if (!fs.existsSync(readme)) { fs.writeFileSync(readme, README(domain)); created.push('assets/README.md'); }
  }
  const ignore = path.join(dir, '_scan', '.gitignore');
  if (!fs.existsSync(ignore)) { fs.writeFileSync(ignore, '# Raw candidates from the website scan: curated files move to the folders above.\nfiles/\n'); created.push(`${relBase(ws)}_scan/.gitignore`); }
  return { domain, workspace: ws, dir: `accounts/${domain}/${relBase(ws)}`, created, nextStep: created.length ? (ws ? 'Put in this workspace only what differs from the account brand (a logo, a color set); everything else is inherited. Then scan or curate, build and check with --workspace.' : 'Ask the user for the website URL and/or the brand guidelines PDF, then run scan (website) or read the PDF (guidelines).') : 'The folder already exists. Run check to see its state.' };
}

// The effective brand of a workspace: the account's brand.json with the workspace's sections on top.
function resolveBrand(rootDir, domain, ws = null) {
  const account = readJson(path.join(assetsDir(rootDir, domain), 'brand.json'));
  const workspace = ws ? readJson(path.join(baseDir(rootDir, domain, ws), 'brand.json')) : null;
  if (!account) return { brand: null, account: null, workspace, layers: {} };
  const brand = { ...account, notes: [...(account.notes || [])] };
  const layers = {};
  for (const k of SECTIONS) layers[k] = account[k] !== undefined && account[k] !== null && !(Array.isArray(account[k]) && !account[k].length) && account[k] !== '' ? 'account' : 'none';
  if (workspace) {
    brand.workspaceCode = ws;
    for (const k of SECTIONS) if (workspace[k] !== undefined && workspace[k] !== null && !(Array.isArray(workspace[k]) && !workspace[k].length) && workspace[k] !== '') { brand[k] = workspace[k]; layers[k] = 'workspace'; }
    for (const n of workspace.notes || []) brand.notes.push(n);
  }
  return { brand, account, workspace, layers };
}

function cmdList(rootDir, domain) {
  const dir = assetsDir(rootDir, domain);
  const account = readJson(path.join(dir, 'brand.json'));
  const wsDir = path.join(dir, 'workspaces');
  let codes = [];
  try { codes = fs.readdirSync(wsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(); } catch { codes = []; }
  const workspaces = codes.map((code) => { const w = readJson(path.join(wsDir, code, 'brand.json')); return { workspaceCode: code, hasBrand: Boolean(w), overrides: w ? SECTIONS.filter((k) => w[k] !== undefined && w[k] !== null && !(Array.isArray(w[k]) && !w[k].length) && w[k] !== '') : [] }; });
  return { domain, exists: fs.existsSync(dir), account: account ? { name: account.name || null, website: account.website || null, colors: (account.colors || []).length, fonts: (account.fonts || []).length, logos: (account.logos || []).length, images: (account.images || []).length } : null, workspaces, nextStep: account ? 'Use --workspace <code> with init, scan, build and check to work on one workspace; its brand.json holds only what differs.' : 'Run init first.' };
}

// ─── Fetching, kept inside the public web ───────────────────────────────────────

function isPrivateIp(ip) {
  if (ip.includes(':')) return ip === '::1' || /^f[cd]/i.test(ip) || /^fe80/i.test(ip) || ip === '::';
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

async function assertPublic(url, lookup) {
  let u;
  try { u = new URL(url); } catch { throw new UsageError(`Not a URL: ${url}`); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new UsageError('Only http(s) websites can be scanned.');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) || u.hostname === 'localhost' || u.hostname.includes(':')) throw new UsageError('Scan a public website by name, not an IP or localhost.');
  const addrs = await lookup(u.hostname, { all: true }).catch(() => []);
  if (!addrs.length) throw new UsageError(`${u.hostname} does not resolve.`);
  if (addrs.some((a) => isPrivateIp(a.address))) throw new UsageError(`${u.hostname} points to a private network; refusing to scan it.`);
  return u;
}

async function fetchBytes(fetchImpl, url, max) {
  const res = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(LIMITS.timeoutMs), headers: { 'User-Agent': 'Mozilla/5.0 (compatible; prolibu-cli brand scan)', Accept: '*/*' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const length = Number(res.headers.get('content-length') || 0);
  if (length > max) throw new Error(`too big (${Math.round(length / 1024)} KB)`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > max) throw new Error(`too big (${Math.round(buf.length / 1024)} KB)`);
  return { buf, type: res.headers.get('content-type') || '', url: res.url || url };
}

// ─── HTML and CSS extraction (regex based: good enough for brand hints, no DOM needed) ──

function attr(tag, name) {
  const m = new RegExp(`[\\s"']${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? (m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4]) : null;
}

const LOGO_HINT = /logo|brand|marca|isotipo|imagotipo|wordmark/i;

function extractHtml(html, base) {
  const out = { title: null, siteName: null, themeColor: null, icons: [], og: [], logos: [], images: [], inlineSvgs: [], stylesheets: [], styles: [], googleFonts: [], links: [] };
  const abs = (href) => { try { return new URL(href, base).href; } catch { return null; } };
  const t = /<title[^>]*>([^<]*)<\/title>/i.exec(html);
  out.title = t ? t[1].trim() : null;
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const prop = (attr(tag, 'property') || attr(tag, 'name') || '').toLowerCase();
    const content = attr(tag, 'content');
    if (!content) continue;
    if (prop === 'og:site_name') out.siteName = content;
    if (prop === 'og:image' || prop === 'twitter:image') { const u = abs(content); if (u) out.og.push(u); }
    if (prop === 'theme-color') out.themeColor = content;
  }
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    const rel = (attr(tag, 'rel') || '').toLowerCase();
    const href = attr(tag, 'href');
    if (!href) continue;
    const u = abs(href);
    if (!u) continue;
    if (/icon/.test(rel)) out.icons.push({ url: u, rel, sizes: attr(tag, 'sizes') });
    else if (rel.includes('stylesheet')) {
      if (/fonts\.googleapis\.com/.test(u)) out.googleFonts.push(u); else out.stylesheets.push(u);
    }
  }
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) out.styles.push(m[1]);
  const headerEnd = Math.max(html.search(/<\/header>/i), html.search(/<\/nav>/i));
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const src = attr(tag, 'src') || attr(tag, 'data-src') || (attr(tag, 'srcset') || '').split(',')[0].trim().split(' ')[0];
    if (!src || /^data:/i.test(src)) continue;
    const u = abs(src);
    if (!u) continue;
    const hint = [attr(tag, 'alt'), attr(tag, 'class'), attr(tag, 'id'), attr(tag, 'title'), src].filter(Boolean).join(' ');
    const inHeader = headerEnd > 0 && m.index < headerEnd;
    if (LOGO_HINT.test(hint) || inHeader) out.logos.push({ url: u, alt: attr(tag, 'alt') || null, hint: LOGO_HINT.test(hint) ? 'name' : 'header' });
    else out.images.push({ url: u, alt: attr(tag, 'alt') || null });
  }
  for (const m of html.matchAll(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi)) {
    const open = /<svg\b[^>]*>/i.exec(m[0])[0];
    const hint = [attr(open, 'class'), attr(open, 'id'), attr(open, 'aria-label')].filter(Boolean).join(' ');
    const inHeader = headerEnd > 0 && m.index < headerEnd;
    if ((LOGO_HINT.test(hint) || inHeader) && m[0].length < 200000) out.inlineSvgs.push({ svg: m[0], hint: LOGO_HINT.test(hint) ? 'name' : 'header' });
  }
  for (const m of html.matchAll(/<a\b[^>]*href\s*=\s*("([^"#]*)"|'([^'#]*)')/gi)) {
    const u = abs(m[2] !== undefined ? m[2] : m[3]);
    if (u) out.links.push(u);
  }
  return out;
}

function toHex(color) {
  const c = color.trim().toLowerCase();
  let m;
  if ((m = /^#([0-9a-f]{3,4})$/.exec(c))) { const s = m[1]; const h = s.slice(0, 3).split('').map((x) => x + x).join(''); const a = s.length === 4 ? parseInt(s[3] + s[3], 16) / 255 : 1; return a === 0 ? null : `#${h}`; }
  if ((m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(c))) { const a = m[2] ? parseInt(m[2], 16) / 255 : 1; return a === 0 ? null : `#${m[1]}`; }
  if ((m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)$/.exec(c))) {
    const a = m[4] === undefined ? 1 : (m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]));
    if (a === 0) return null;
    return `#${[m[1], m[2], m[3]].map((v) => Math.max(0, Math.min(255, Math.round(parseFloat(v)))).toString(16).padStart(2, '0')).join('')}`;
  }
  if ((m = /^hsla?\(\s*([\d.]+)(?:deg)?[,\s]+([\d.]+)%[,\s]+([\d.]+)%(?:[,\s/]+([\d.]+%?))?\s*\)$/.exec(c))) {
    const a = m[4] === undefined ? 1 : (m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]));
    if (a === 0) return null;
    const h = parseFloat(m[1]) / 360; const s = parseFloat(m[2]) / 100; const l = parseFloat(m[3]) / 100;
    const f = (n) => { const k = (n + h * 12) % 12; const v = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); return Math.round(v * 255).toString(16).padStart(2, '0'); };
    return `#${f(0)}${f(8)}${f(4)}`;
  }
  return null;
}

function hsl(hex) {
  const r = parseInt(hex.slice(1, 3), 16) / 255; const g = parseInt(hex.slice(3, 5), 16) / 255; const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b); const min = Math.min(r, g, b); const l = (max + min) / 2;
  const s = max === min ? 0 : l > 0.5 ? (max - min) / (2 - max - min) : (max - min) / (max + min);
  return { s, l };
}

const COLOR_RE = /#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/gi;
const WEIGHTED_SELECTOR = /header|nav|btn|button|primary|brand|cta|logo|hero|accent|\.bg-|-primary|-brand/i;
const WEIGHTED_VAR = /primary|brand|accent|main|secondary|theme/i;

function extractCss(css) {
  const colors = new Map(); // hex → { weight, names:Set, count }
  const faces = []; const families = new Map();
  const bump = (hex, w, name) => { if (!hex) return; const e = colors.get(hex) || { weight: 0, count: 0, names: new Set() }; e.weight += w; e.count += 1; if (name) e.names.add(name); colors.set(hex, e); };
  for (const block of css.split('}')) {
    const i = block.indexOf('{');
    if (i < 0) continue;
    const selector = block.slice(0, i);
    const decls = block.slice(i + 1);
    const boost = WEIGHTED_SELECTOR.test(selector) ? 3 : 1;
    if (/@font-face/i.test(selector)) {
      const fam = /font-family\s*:\s*("([^"]+)"|'([^']+)'|([^;]+))/i.exec(decls);
      const family = fam ? (fam[2] || fam[3] || fam[4]).trim() : null;
      const urls = [...decls.matchAll(/url\(\s*("([^"]+)"|'([^']+)'|([^)]+))\s*\)/gi)].map((m) => (m[2] || m[3] || m[4]).trim()).filter((u) => !/^data:/i.test(u));
      const weight = (/font-weight\s*:\s*([^;]+)/i.exec(decls) || [])[1];
      if (family) faces.push({ family, urls, weight: weight ? weight.trim() : null });
      continue;
    }
    for (const decl of decls.split(';')) {
      const [propRaw, ...rest] = decl.split(':');
      if (!rest.length) continue;
      const prop = propRaw.trim().toLowerCase();
      const value = rest.join(':').trim();
      if (prop === 'font-family' || prop === 'font') {
        for (const fam of value.split(',')) {
          const name = fam.replace(/["']/g, '').replace(/^\s*(?:\d+\s+|italic\s+|bold\s+)*/i, '').trim();
          const key = name.toLowerCase();
          if (!name || GENERIC_FONTS.has(key) || /^\d/.test(name) || name.includes('(') || name.length > 50) continue;
          families.set(name, (families.get(name) || 0) + boost);
          break;
        }
      }
      const found = value.match(COLOR_RE);
      if (!found) continue;
      const isVar = prop.startsWith('--');
      for (const raw of found) bump(toHex(raw), isVar ? (WEIGHTED_VAR.test(prop) ? 4 : 2) : boost, isVar ? prop : null);
    }
  }
  const colorList = [...colors.entries()].map(([hex, e]) => { const { s, l } = hsl(hex); return { hex, weight: e.weight, count: e.count, names: [...e.names].slice(0, 4), neutral: s < 0.12 || l > 0.96 || l < 0.06 }; })
    .sort((a, b) => b.weight - a.weight);
  const famList = [...families.entries()].map(([family, weight]) => ({ family, weight })).sort((a, b) => b.weight - a.weight);
  return { colors: colorList, faces, families: famList };
}

function googleFamilies(url) {
  try {
    const u = new URL(url);
    const fams = [];
    for (const v of u.searchParams.getAll('family')) for (const part of v.split('|')) { const name = part.split(':')[0].replace(/\+/g, ' ').trim(); if (name) fams.push(name); }
    return fams;
  } catch { return []; }
}

function extFor(url, type) {
  const fromUrl = (path.extname(new URL(url).pathname) || '').toLowerCase().slice(0, 6);
  if (/^\.(svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|eot)$/.test(fromUrl)) return fromUrl;
  const t = (type || '').split(';')[0].trim();
  return { 'image/svg+xml': '.svg', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/x-icon': '.ico', 'image/vnd.microsoft.icon': '.ico', 'font/woff2': '.woff2', 'font/woff': '.woff', 'font/ttf': '.ttf', 'font/otf': '.otf' }[t] || '.bin';
}

// ─── Rendered pass: what the browser shows after JavaScript, read through Chrome's DevTools ──

function findChrome() {
  return CHROME_PATHS.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}

const freePort = () => new Promise((resolve, reject) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }); srv.on('error', reject); });

// Runs in the page. Returns colors and fonts by how much of the screen they cover, the images
// the browser actually loaded, the icons, header SVGs, and every stylesheet it can read.
const COLLECTOR = `(() => {
  const colors = {}; const fonts = {}; const images = []; const seen = new Set();
  const add = (map, key, val) => { if (!key || val <= 0) return; map[key] = (map[key] || 0) + val; };
  const hint = (el) => [el.getAttribute && el.getAttribute('alt'), el.getAttribute && el.getAttribute('aria-label'), typeof el.className === 'string' ? el.className : '', el.id].filter(Boolean).join(' ');
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect(); const area = Math.max(0, r.width) * Math.max(0, r.height); if (!area || r.bottom < 0) continue;
    const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const tag = el.tagName.toLowerCase(); const inHead = !!el.closest('header, nav, [role="banner"]');
    const strong = /btn|button|cta|primary|brand/i.test(hint(el)) || tag === 'button' || (tag === 'a' && /btn|button/i.test(hint(el)));
    const w = strong ? 6 : inHead ? 3 : 1;
    const bg = cs.backgroundColor; if (bg && bg !== 'transparent' && !/^rgba\\(\\d+, \\d+, \\d+, 0\\)$/.test(bg)) add(colors, bg, w * Math.min(area, 150000) / 2000);
    const text = (el.childElementCount === 0 ? (el.textContent || '') : '').trim();
    if (text) { add(colors, cs.color, w * Math.min(text.length, 300) / 10); add(fonts, cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(), Math.min(text.length, 400)); }
    const bi = cs.backgroundImage; const m = bi && /url\\(("|')?([^"')]+)\\1?\\)/.exec(bi);
    if (m && !/^data:/i.test(m[2]) && area > 40000 && !seen.has(m[2])) { seen.add(m[2]); images.push({ url: m[2], alt: null, kind: 'background' }); }
    if (tag === 'svg' && (inHead || /logo|brand|marca/i.test(hint(el))) && el.outerHTML.length < 200000) images.push({ svg: el.outerHTML, kind: 'inline-svg', hint: inHead ? 'header' : 'name' });
  }
  const imgs = [...document.images].filter((i) => i.currentSrc || i.src).map((i) => ({ url: i.currentSrc || i.src, alt: i.alt || null, w: i.naturalWidth, h: i.naturalHeight, inHeader: !!i.closest('header, nav, [role="banner"]'), hint: hint(i) }));
  const icons = [...document.querySelectorAll('link[rel]')].filter((l) => /icon/i.test(l.rel)).map((l) => ({ url: l.href, rel: l.rel, sizes: l.getAttribute('sizes') }));
  const og = [...document.querySelectorAll('meta[property="og:image"], meta[name="twitter:image"]')].map((m2) => m2.content).filter(Boolean);
  const sheets = []; const external = [];
  for (const sh of document.styleSheets) { try { sheets.push([...sh.cssRules].map((r2) => r2.cssText).join('\\n')); } catch { if (sh.href) external.push(sh.href); } }
  const google = [...document.querySelectorAll('link[href*="fonts.googleapis.com"]')].map((l) => l.href);
  const links = [...document.querySelectorAll('a[href]')].map((a) => a.href).filter((h) => h.startsWith(location.origin)).slice(0, 60);
  const site = { title: document.title || null, name: (document.querySelector('meta[property="og:site_name"]') || {}).content || null, themeColor: (document.querySelector('meta[name="theme-color"]') || {}).content || null };
  return { colors, fonts, images: imgs.concat(images.filter((x) => x.kind === 'background')), svgs: images.filter((x) => x.kind === 'inline-svg'), icons, og, css: sheets.join('\\n'), external, google, links, site, url: location.href };
})()`;

// One headless Chrome with a DevTools socket; `fn` gets send/waitFor/sleep and the browser is
// always killed and its temporary profile removed afterwards.
async function withChrome(fn, { chrome = findChrome(), fetchImpl = globalThis.fetch, args = [] } = {}) {
  if (!chrome) throw new Error('no Chrome found');
  const port = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'brand-chrome-'));
  const proc = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--window-size=1440,1000', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, ...args, 'about:blank'], { stdio: 'ignore' });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    let list = null;
    for (let i = 0; i < 40 && !list; i += 1) { await sleep(250); try { list = await (await fetchImpl(`http://127.0.0.1:${port}/json/list`)).json(); } catch { list = null; } }
    const target = list && list.find((t) => t.type === 'page');
    if (!target) throw new Error('Chrome did not expose a page');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('DevTools socket failed')); });
    let id = 0; const pending = new Map(); const fired = new Set();
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else if (m.method) fired.add(m.method); };
    const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
    const waitFor = async (method, timeoutMs) => { const start = Date.now(); while (!fired.has(method) && Date.now() - start < timeoutMs) await sleep(200); return fired.has(method); };
    try { return await fn({ send, waitFor, sleep }); } finally { ws.close(); }
  } finally {
    proc.kill();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* temp */ }
  }
}

async function renderPage(url, { chrome = findChrome(), timeoutMs = 30000, fetchImpl = globalThis.fetch } = {}) {
  return withChrome(async ({ send, waitFor, sleep }) => {
    await send('Page.enable'); await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url });
    await waitFor('Page.loadEventFired', timeoutMs);
    await sleep(2500);
    await send('Runtime.evaluate', { expression: 'window.scrollTo(0, document.body.scrollHeight); true', returnByValue: true });
    await sleep(800);
    const r = await send('Runtime.evaluate', { expression: COLLECTOR, returnByValue: true, awaitPromise: true });
    if (!r.result || !r.result.result || r.result.exceptionDetails) throw new Error(`the collector failed in the page: ${r.result && r.result.exceptionDetails ? ((r.result.exceptionDetails.exception || {}).description || r.result.exceptionDetails.text || '').split('\n')[0] : 'no result'}`);
    return r.result.result.value;
  }, { chrome, fetchImpl });
}

// Merges what the browser saw into the aggregate of the static pass.
function mergeRendered(agg, r, cssInfo, warnings) {
  const colors = new Map(cssInfo.colors.map((c) => [c.hex, c]));
  for (const [raw, weight] of Object.entries(r.colors || {})) {
    const hex = toHex(raw); if (!hex) continue;
    const e = colors.get(hex) || { hex, weight: 0, count: 0, names: [], neutral: false };
    e.weight += weight; e.count += 1; e.rendered = true;
    const { s, l } = hsl(hex); e.neutral = s < 0.12 || l > 0.96 || l < 0.06;
    colors.set(hex, e);
  }
  cssInfo.colors = [...colors.values()].sort((a, b) => b.weight - a.weight);
  const fams = new Map(cssInfo.families.map((f) => [f.family, f]));
  for (const [family, weight] of Object.entries(r.fonts || {})) {
    if (!family || GENERIC_FONTS.has(family.toLowerCase())) continue;
    const e = fams.get(family) || { family, weight: 0 }; e.weight += weight; e.rendered = true; fams.set(family, e);
  }
  cssInfo.families = [...fams.values()].sort((a, b) => b.weight - a.weight);
  agg.title = agg.title || (r.site && r.site.title); agg.siteName = agg.siteName || (r.site && r.site.name); agg.themeColor = agg.themeColor || (r.site && r.site.themeColor);
  for (const i of r.icons || []) agg.icons.push(i);
  for (const u of r.og || []) agg.og.push(u);
  for (const im of r.images || []) {
    if (im.kind === 'background') { agg.images.push({ url: im.url, alt: null }); continue; }
    if (!im.url || /^data:/i.test(im.url)) continue;
    const logoLike = /logo|brand|marca|isotipo|imagotipo/i.test(im.hint || '') || im.inHeader;
    if (logoLike) agg.logos.push({ url: im.url, alt: im.alt, hint: im.inHeader ? 'header' : 'name' });
    else if ((im.w || 0) >= 160 || (im.h || 0) >= 160) agg.images.push({ url: im.url, alt: im.alt });
  }
  for (const sv of r.svgs || []) agg.inlineSvgs.push({ svg: sv.svg, hint: sv.hint });
  for (const g of r.google || []) agg.googleFonts.push(g);
  if (r.external && r.external.length) warnings.push(`${r.external.length} cross-origin stylesheet(s) could not be read in the browser; their colors come from the static pass when it fetched them.`);
}

async function cmdScan(ctx, domain, website, flags) {
  const { rootDir, fetchImpl, lookup } = ctx;
  if (!website) throw new UsageError('Usage: scan <domain> <https://website> [--pages n]');
  const start = await assertPublic(website, lookup);
  const ws = assertWorkspace(flags.workspace);
  cmdInit(rootDir, domain, ws);
  const scanDir = path.join(baseDir(rootDir, domain, ws), '_scan');
  const filesDir = path.join(scanDir, 'files');
  fs.mkdirSync(filesDir, { recursive: true });
  const warnings = [];
  const pagesWanted = Math.max(1, Math.min(10, Number.parseInt(flags.pages || '1', 10) || 1));
  const pages = [];
  const queue = [start.href];
  const seen = new Set();
  const agg = { title: null, siteName: null, themeColor: null, icons: [], og: [], logos: [], images: [], inlineSvgs: [], stylesheets: [], styles: [], googleFonts: [] };
  while (queue.length && pages.length < pagesWanted) {
    const url = queue.shift();
    if (seen.has(url)) continue;
    seen.add(url);
    let page;
    try { page = await fetchBytes(fetchImpl, url, LIMITS.html); } catch (err) { warnings.push(`${url}: ${err.message}`); continue; }
    if (!/html/i.test(page.type) && !/^\s*<!doctype html|<html/i.test(page.buf.toString('utf8', 0, 300))) { warnings.push(`${url}: not an HTML page (${page.type || 'no content type'})`); continue; }
    const html = page.buf.toString('utf8');
    const x = extractHtml(html, page.url);
    pages.push(page.url);
    agg.title = agg.title || x.title; agg.siteName = agg.siteName || x.siteName; agg.themeColor = agg.themeColor || x.themeColor;
    for (const k of ['icons', 'og', 'logos', 'images', 'inlineSvgs', 'stylesheets', 'styles', 'googleFonts']) agg[k].push(...x[k]);
    for (const l of x.links) { try { const lu = new URL(l); if (lu.hostname === start.hostname && !seen.has(lu.href) && queue.length < 30) queue.push(lu.href.split('#')[0]); } catch { /* skip */ } }
  }
  if (!pages.length) throw new Error(`Nothing could be read from ${website}: ${warnings.join('; ')}`);

  // CSS: inline styles plus the first stylesheets.
  let css = agg.styles.join('\n');
  const sheets = [...new Set(agg.stylesheets)].slice(0, LIMITS.stylesheets);
  for (const u of sheets) {
    try { const s = await fetchBytes(fetchImpl, u, LIMITS.css); css += `\n${s.buf.toString('utf8')}`; } catch (err) { warnings.push(`stylesheet ${u}: ${err.message}`); }
  }
  const cssInfo = extractCss(css);
  // Rendered pass (default on): sites that paint with JavaScript show nothing to the static pass.
  let rendered = false;
  if ((flags.render || 'auto') !== 'off') {
    const chrome = ctx.chromePath === undefined ? findChrome() : ctx.chromePath;
    if (!chrome && !ctx.render) warnings.push('No Chrome found: static pass only. A site rendered in the browser shows no colors, fonts or images this way; set CHROME_PATH or ask the user for the brand manual.');
    else {
      try {
        const r = ctx.render ? await ctx.render(pages[0]) : await renderPage(pages[0], { chrome, fetchImpl });
        const extra = extractCss(r.css || '');
        for (const c of extra.colors) { const e = cssInfo.colors.find((x) => x.hex === c.hex); if (e) { e.weight += c.weight; e.count += c.count; for (const n of c.names) if (!e.names.includes(n)) e.names.push(n); } else cssInfo.colors.push(c); }
        for (const f of extra.faces) if (!cssInfo.faces.some((x) => x.family === f.family)) cssInfo.faces.push(f);
        for (const f of extra.families) { const e = cssInfo.families.find((x) => x.family === f.family); if (e) e.weight += f.weight; else cssInfo.families.push(f); }
        for (const u of r.external || []) { if (!sheets.includes(u)) { try { const s2 = await fetchBytes(fetchImpl, u, LIMITS.css); const ex = extractCss(s2.buf.toString('utf8')); for (const c of ex.colors) { const e = cssInfo.colors.find((x) => x.hex === c.hex); if (e) e.weight += c.weight; else cssInfo.colors.push(c); } for (const f of ex.faces) if (!cssInfo.faces.some((x) => x.family === f.family)) cssInfo.faces.push(f); } catch (err) { warnings.push(`stylesheet ${u}: ${err.message}`); } } }
        mergeRendered(agg, r, cssInfo, warnings);
        rendered = true;
      } catch (err) { warnings.push(`rendered pass failed: ${err.message}`); }
    }
  }
  const google = [...new Set(agg.googleFonts.flatMap(googleFamilies))];

  // Downloads, with a total budget.
  let budget = LIMITS.total;
  const downloaded = [];
  const dedupe = (list) => { const s = new Set(); return list.filter((x) => { if (s.has(x.url)) return false; s.add(x.url); return true; }); };
  async function grab(kind, url, extra = {}) {
    if (budget <= 0) { warnings.push(`download budget spent before ${url}`); return null; }
    try {
      const f = await fetchBytes(fetchImpl, url, Math.min(LIMITS.file, budget));
      budget -= f.buf.length;
      const name = `${kind}-${String(downloaded.length + 1).padStart(2, '0')}${extFor(f.url, f.type)}`;
      fs.writeFileSync(path.join(filesDir, name), f.buf);
      const entry = { kind, url, file: `${relBase(ws)}_scan/files/${name}`, bytes: f.buf.length, type: f.type.split(';')[0], ...extra };
      downloaded.push(entry);
      return entry;
    } catch (err) { warnings.push(`${kind} ${url}: ${err.message}`); return null; }
  }
  const logos = [];
  for (const i of dedupe(agg.icons).slice(0, 6)) { const e = await grab('icon', i.url, { rel: i.rel, sizes: i.sizes }); if (e) logos.push(e); }
  for (const i of dedupe(agg.logos).slice(0, LIMITS.logos)) { const e = await grab('logo', i.url, { alt: i.alt, hint: i.hint }); if (e) logos.push(e); }
  for (const u of [...new Set(agg.og)].slice(0, 2)) { const e = await grab('og-image', u); if (e) logos.push(e); }
  agg.inlineSvgs.slice(0, 6).forEach((s, i) => {
    const name = `inline-logo-${String(i + 1).padStart(2, '0')}.svg`;
    fs.writeFileSync(path.join(filesDir, name), s.svg);
    logos.push({ kind: 'inline-svg', url: null, file: `${relBase(ws)}_scan/files/${name}`, bytes: s.svg.length, hint: s.hint });
  });
  const fonts = [];
  for (const face of cssInfo.faces) {
    for (const u of face.urls.slice(0, 2)) {
      if (fonts.length >= LIMITS.fonts) break;
      let abs; try { abs = new URL(u, sheets[0] || start.href).href; } catch { continue; }
      if (!/\.(woff2?|ttf|otf)(\?|$)/i.test(abs)) continue;
      const e = await grab('font', abs, { family: face.family, weight: face.weight }); if (e) fonts.push(e);
      if (/\.woff2(\?|$)/i.test(abs)) break;
    }
  }
  const images = [];
  for (const im of dedupe(agg.images).filter((x) => !/pixel|spacer|tracking|1x1|blank\.gif/i.test(x.url)).slice(0, LIMITS.images)) { const e = await grab('image', im.url, { alt: im.alt }); if (e) images.push(e); }

  const result = {
    domain, workspace: ws, website: start.href, pages, rendered, scannedAt: new Date().toISOString(),
    site: { title: agg.title, name: agg.siteName, themeColor: agg.themeColor },
    colors: cssInfo.colors.slice().sort((a, c) => (Number(a.neutral) - Number(c.neutral)) || (c.weight - a.weight)).slice(0, 24),
    fonts: { families: cssInfo.families.slice(0, 8), google, files: fonts },
    logos, images,
    bytes: LIMITS.total - budget, warnings,
    nextStep: `Open the downloaded files (Read them: SVGs as text, images as pictures), decide which is the real logo and its variants, name the colors by role (primary, secondary, accent, background, text…) using the weights and the names of the CSS variables as hints, and pick the heading and body fonts. Then write ${relBase(ws)}brand.json, run build, then check.`,
  };
  writeJson(path.join(scanDir, 'scan.json'), result);
  return result;
}

// ─── build: CSS from brand.json ────────────────────────────────────────────────

const slug = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'color';

function dtcgTokens(brand, label) {
  const color = {}; const palette = {}; const fontFamily = {};
  for (const c of brand.colors || []) {
    if (!/^#[0-9a-f]{6}$/i.test(c.hex || '')) continue;
    const token = { $type: 'color', $value: c.hex.toLowerCase(), $description: [c.name, c.source ? `source: ${c.source}` : null].filter(Boolean).join(' · ') || undefined };
    palette[slug(c.name || c.role || c.hex)] = token;
    if (c.role && !color[c.role]) color[c.role] = { ...token };
  }
  for (const f of brand.fonts || []) if (f.family && f.role && !fontFamily[f.role]) fontFamily[f.role] = { $type: 'fontFamily', $value: [f.family, f.role === 'mono' ? 'monospace' : 'sans-serif'], $description: f.license ? `license: ${f.license}` : undefined };
  return { $description: `${label}. Generated from brand.json by brand-assets.js build; W3C Design Tokens format.`, color: { ...color, palette }, fontFamily };
}

const GEN_START = '<!-- generated:start (brand-assets.js build; edit outside these markers) -->';
const GEN_END = '<!-- generated:end -->';

// A palette strip the report embeds: one swatch per color, with its hex.
function paletteSvg(colors) {
  const w = 120; const h = 90;
  const rects = colors.map((c, i) => `<g transform="translate(${i * w},0)"><rect width="${w}" height="60" fill="${c.hex.toLowerCase()}"/><text x="8" y="78" font-family="Helvetica, Arial, sans-serif" font-size="12" fill="#333">${c.hex.toLowerCase()}</text><text x="8" y="${h - 2}" font-family="Helvetica, Arial, sans-serif" font-size="10" fill="#777">${String(c.role || c.name || '').replace(/[<>&]/g, '')}</text></g>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w * colors.length}" height="${h + 4}" viewBox="0 0 ${w * colors.length} ${h + 4}">${rects}</svg>\n`;
}

// The generated part of the brand guidelines: tables and embedded files from brand.json.
function reportBody(brand, ws, base) {
  const md = (s2) => String(s2 || '').replace(/\|/g, '\\|');
  const relFile = (p) => String(p || '').replace(/^assets\//, '').replace(new RegExp(`^${base.replace(/^assets\//, '').replace(/[.*+?^${}()|[\]\\]/g, '\\function cmdBuild(rootDir, domain, ws = null) {')}`), '');
  const lines = [GEN_START, '', `## Logos`, ''];
  for (const l of brand.logos || []) lines.push(`- **${md(l.variant || 'logo')}** — \`${md(l.file)}\`${l.background ? ` · on ${md(l.background)} backgrounds` : ''}${l.source ? ` · source: ${md(l.source)}` : ''}`, '', `  ![${md(l.variant || 'logo')}](${relFile(l.file)})`, '');
  if (!(brand.logos || []).length) lines.push('_No logo yet._', '');
  lines.push('## Colors', '');
  const colors = (brand.colors || []).filter((c) => /^#[0-9a-f]{6}$/i.test(c.hex || ''));
  if (colors.length) { lines.push('![Palette](colors/palette.svg)', '', '| Role | Name | Hex | Source |', '|---|---|---|---|'); for (const c of colors) lines.push(`| ${md(c.role || '')} | ${md(c.name || '')} | \`${c.hex.toLowerCase()}\` | ${md(c.source || '')} |`); lines.push(''); } else lines.push('_No colors yet._', '');
  lines.push('## Typography', '');
  if ((brand.fonts || []).length) { lines.push('| Role | Family | Files / webfont | License |', '|---|---|---|---|'); for (const f of brand.fonts || []) lines.push(`| ${md(f.role || '')} | ${md(f.family)} | ${(f.files || []).map((x) => `\`${md(x)}\``).join('<br>') || (f.webfont ? md(f.webfont) : '')} | ${md(f.license || '')} |`); lines.push(''); } else lines.push('_No fonts yet._', '');
  lines.push('## Imagery', '');
  if ((brand.images || []).length) { for (const im of brand.images || []) lines.push(`- **${md(im.use || 'image')}** — \`${md(im.file)}\`${im.alt ? ` · ${md(im.alt)}` : ''}${im.source ? ` · source: ${md(im.source)}` : ''}`); lines.push(''); } else lines.push('_No images yet._', '');
  if ((brand.guidelines || []).length) { lines.push('## Reference documents', ''); for (const g of brand.guidelines || []) lines.push(`- \`${md(g.file || g)}\`${g.note ? ` · ${md(g.note)}` : ''}`); lines.push(''); }
  lines.push(`_Generated ${new Date().toISOString().slice(0, 10)} from brand.json${ws ? ` (workspace ${ws})` : ''}._`, '', GEN_END);
  return lines.join('\n');
}

// Writes brand-guidelines.md: a new file gets the narrative skeleton for the agent to fill;
// an existing file keeps everything outside the generated markers.
function writeReport(dir, brand, ws, base) {
  const file = path.join(dir, 'brand-guidelines.md');
  const body = reportBody(brand, ws, base);
  if (fs.existsSync(file)) {
    const current = fs.readFileSync(file, 'utf8');
    const a = current.indexOf(GEN_START); const b = current.indexOf(GEN_END);
    const next = a >= 0 && b > a ? current.slice(0, a) + body + current.slice(b + GEN_END.length) : `${current.trimEnd()}\n\n${body}\n`;
    fs.writeFileSync(file, next);
    return 'updated';
  }
  const title = ws ? `${brand.name || brand.domain} · workspace ${ws}` : (brand.name || brand.domain);
  fs.writeFileSync(file, [`# Brand guidelines — ${title}`, '', `Account ${brand.domain}${brand.website ? ` · website ${brand.website}` : ''}. This file is the report of the brand kit in this folder: what was collected, from where, and how to use it.`, '', '## Summary', '', '_The agent writes here, in the user\'s language: what the brand is, where each element came from (website, manual, client), and what is still missing._', '', body, '', '## Usage rules', '', '_Minimum sizes, clear space, forbidden uses, color pairings; from the manual when there is one._', '', '## Voice', '', brand.voice ? brand.voice : '_Tone and wording; from the manual or the website copy._', '', '## Where it is applied', '', '_Sites, proposal templates, e-mail templates, forms that use this kit, with dates._', ''].join('\n'));
  return 'created';
}

function cmdBuild(rootDir, domain, ws = null) {
  const dir = baseDir(rootDir, domain, ws);
  const assets = assetsDir(rootDir, domain);
  const { brand } = resolveBrand(rootDir, domain, ws);
  if (!brand) throw new UsageError(`No readable accounts/${domain}/assets/brand.json. Run init, then fill it.`);
  if (ws && !fs.existsSync(dir)) throw new UsageError(`No accounts/${domain}/${relBase(ws)}. Run init --workspace ${ws} first.`);
  const colors = (brand.colors || []).filter((c) => c && /^#[0-9a-f]{6}$/i.test(c.hex || ''));
  if (!colors.length) throw new UsageError('brand.json has no colors with a 6-digit hex; fill colors first.');
  const lines = ['/* Generated from brand.json by brand-assets.js build. Edit brand.json, not this file. */', ':root {'];
  const seen = new Set();
  for (const c of colors) {
    let name = slug(c.name || c.role);
    while (seen.has(name)) name = `${name}-2`;
    seen.add(name);
    lines.push(`  --brand-${name}: ${c.hex.toLowerCase()};${c.role ? ` /* ${c.role} */` : ''}`);
  }
  const byRole = (role) => colors.find((c) => c.role === role);
  for (const role of ['primary', 'secondary', 'accent', 'background', 'text']) { const c = byRole(role); if (c) lines.push(`  --brand-role-${role}: ${c.hex.toLowerCase()};`); }
  lines.push('}', '');
  fs.mkdirSync(path.join(dir, 'colors'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'colors', 'colors.css'), lines.join('\n'));
  writeJson(path.join(dir, 'brand.tokens.json'), dtcgTokens(brand, ws ? `${brand.name || domain} · workspace ${ws}` : brand.name || domain));
  fs.writeFileSync(path.join(dir, 'colors', 'palette.svg'), paletteSvg(colors));
  const report = writeReport(dir, brand, ws, relBase(ws));
  // Cobalt: a brand color goes once as a token override (see .claude/skills/_shared/COBALT.md).
  const primary = byRole('primary') || byRole('accent');
  const cobalt = ['/* Generated from brand.json. Load after Cobalt tokens to give a Prolibu page this brand. */', ':root {'];
  if (primary) cobalt.push(`  --co-color-primary-azul: ${primary.hex.toLowerCase()};`, `  --co-semantic-border-focus: ${primary.hex.toLowerCase()};`);
  const accent = byRole('accent');
  if (accent && accent !== primary) cobalt.push(`  --co-semantic-accent: ${accent.hex.toLowerCase()};`);
  cobalt.push('}', '');
  fs.writeFileSync(path.join(dir, 'colors', 'cobalt.css'), cobalt.join('\n'));
  const fontFaces = [];
  for (const f of brand.fonts || []) for (const file of f.files || []) {
    const ext = path.extname(file).toLowerCase().replace('.', '');
    const fmt = { woff2: 'woff2', woff: 'woff', ttf: 'truetype', otf: 'opentype' }[ext];
    const target = path.join(assets, String(file).replace(/^assets\//, ''));
    const relUrl = path.relative(path.join(dir, 'fonts'), target).split(path.sep).join('/');
    if (fmt && f.family) fontFaces.push(`@font-face { font-family: '${f.family.replace(/'/g, '')}'; src: url('${relUrl}') format('${fmt}'); font-weight: ${f.weightRange || '100 900'}; font-display: swap; }`);
  }
  if (fontFaces.length) { fs.mkdirSync(path.join(dir, 'fonts'), { recursive: true }); fs.writeFileSync(path.join(dir, 'fonts', 'fonts.css'), `/* Generated from brand.json. */\n${fontFaces.join('\n')}\n`); }
  const base = relBase(ws);
  return { domain, workspace: ws, written: [`${base}colors/colors.css`, `${base}colors/cobalt.css`, `${base}colors/palette.svg`, `${base}brand.tokens.json`, `${base}brand-guidelines.md (${report})`, ...(fontFaces.length ? [`${base}fonts/fonts.css`] : [])], colors: colors.length, primary: primary ? primary.hex : null, nextStep: `Fill the narrative sections of ${base}brand-guidelines.md (Summary, Usage rules, Voice, Where it is applied) outside the generated markers, run check, and show the report to the user.` };
}

// ─── report: the brand kit as a visual document (HTML + PDF) ──────────────────────
//
// The report is a print document in the client's brand (its logo, colors and fonts), not a
// Cobalt page: it is what the user keeps, sends or prints to see which resources the kit has.

// Converts the narrative of brand-guidelines.md (a small Markdown subset: headings, paragraphs,
// lists with one nesting level, tables, blockquotes, fenced code, bold, italic, code, links,
// images) into HTML. No dependency, so the skill works on any clone of the repo.
function miniMarkdown(md) {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const inline = (s) => {
    const keep = []; const hold = (html) => { keep.push(html); return `\u{E000}${keep.length - 1}\u{E000}`; };
    let t = esc(s);
    t = t.replace(/`([^`]+)`/g, (m, c) => hold(`<code>${c}</code>`));
    t = t.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, a, src) => hold(`<img src="${src}" alt="${a}">`));
    t = t.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, a, href) => hold(`<a href="${href}">${a}</a>`));
    t = t.replace(/(^|[\s(])(https?:\/\/[^\s<)]*[^\s<).,;:!?])/g, (m, pre, u) => `${pre}${hold(`<a href="${u}">${u}</a>`)}`);
    t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    t = t.replace(/(^|[\s(])_([^_\n]+)_(?=[\s.,;:!?)]|$)/g, '$1<em>$2</em>');
    t = t.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s.,;:!?)]|$)/g, '$1<em>$2</em>');
    return t.replace(/\u{E000}(\d+)\u{E000}/gu, (m, i) => keep[+i]);
  };
  const renderList = (items) => {
    let html = ''; const stack = [];
    const closeLi = () => { const top = stack[stack.length - 1]; if (top && top.liOpen) { html += '</li>'; top.liOpen = false; } };
    const closeList = () => { closeLi(); html += `</${stack.pop().tag}>`; };
    for (const it of items) {
      while (stack.length && it.indent < stack[stack.length - 1].indent) closeList();
      if (!stack.length || it.indent > stack[stack.length - 1].indent) { const tag = it.ordered ? 'ol' : 'ul'; html += `<${tag}>`; stack.push({ indent: it.indent, tag, liOpen: false }); } else closeLi();
      html += `<li>${inline(it.text)}`; stack[stack.length - 1].liOpen = true;
    }
    while (stack.length) closeList();
    return html;
  };
  const renderTable = (rows) => {
    const cells = (r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    const body = rows.filter((r) => !/^\s*\|?\s*:?-{2,}/.test(r)).map(cells);
    if (!body.length) return '';
    const [head, ...rest] = body;
    return `<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rest.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  };
  const lines = String(md || '').replace(/\r/g, '').split('\n'); const out = []; const para = []; let i = 0;
  const flush = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para.length = 0; } };
  const LIST_RE = /^(\s*)([-*]|\d+[.)])\s+(.*)$/;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) { flush(); const buf = []; i += 1; while (i < lines.length && !/^```/.test(lines[i])) { buf.push(lines[i]); i += 1; } i += 1; out.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`); continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { flush(); const level = Math.max(3, Math.min(h[1].length + 1, 5)); out.push(`<h${level}>${inline(h[2])}</h${level}>`); i += 1; continue; }
    if (LIST_RE.test(line)) {
      flush(); const items = [];
      while (i < lines.length && (LIST_RE.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) { const m = LIST_RE.exec(lines[i]); if (m) items.push({ indent: m[1].length, ordered: /\d/.test(m[2]), text: m[3] }); else items[items.length - 1].text += ` ${lines[i].trim()}`; i += 1; }
      out.push(renderList(items)); continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) { flush(); const rows = []; while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(lines[i]); i += 1; } out.push(renderTable(rows)); continue; }
    if (/^>\s?/.test(line)) { flush(); const buf = []; while (i < lines.length && /^>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^>\s?/, '')); i += 1; } out.push(`<blockquote>${miniMarkdown(buf.join('\n'))}</blockquote>`); continue; }
    if (/^(-{3,}|\*{3,})\s*$/.test(line)) { flush(); out.push('<hr>'); i += 1; continue; }
    if (/^\s*$/.test(line)) { flush(); i += 1; continue; }
    para.push(line.trim()); i += 1;
  }
  flush();
  return out.join('\n');
}

// The sections the agent wrote in brand-guidelines.md, outside the generated block, by `## ` heading.
function narrativeSections(md) {
  let text = String(md || '').replace(/\r/g, '');
  const a = text.indexOf(GEN_START); const b = text.indexOf(GEN_END);
  if (a >= 0 && b > a) text = text.slice(0, a) + text.slice(b + GEN_END.length);
  return text.split(/^## +/m).slice(1).map((p) => {
    const nl = p.indexOf('\n'); const title = (nl >= 0 ? p.slice(0, nl) : p).trim(); const body = (nl >= 0 ? p.slice(nl + 1) : '').trim();
    const placeholder = !body || /^_[^_]*_$/.test(body);
    return { title, body, placeholder, html: placeholder ? '' : miniMarkdown(body) };
  });
}

const relLum = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const x = relLum(a); const y = relLum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const wcag = (ratio) => (ratio >= 7 ? 'AAA' : ratio >= 4.5 ? 'AA' : ratio >= 3 ? 'AA large' : 'low');
const fmtSize = (bytes) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

// What the kit has and lacks, as a checklist the report shows on its summary page.
function kitChecklist(brand) {
  const logos = brand.logos || []; const fonts = brand.fonts || []; const images = brand.images || []; const guides = brand.guidelines || [];
  const colors = (brand.colors || []).filter((c) => /^#[0-9a-f]{6}$/i.test(c.hex || ''));
  const role = (r) => colors.some((c) => c.role === r);
  const svg = logos.filter((l) => /\.svg$/i.test(l.file || '')).length;
  const unknown = fonts.filter((f) => !f.license || /unknown/i.test(f.license)).length;
  const noSource = images.filter((im) => !im.source).length;
  return [
    { label: 'Primary logo', ok: logos.length > 0, detail: logos.length ? `${logos.length} file${logos.length > 1 ? 's' : ''}` : 'none' },
    { label: 'Vector logo (SVG)', ok: svg > 0, detail: svg ? `${svg} SVG` : 'raster files only' },
    { label: 'Logo for dark backgrounds', ok: logos.some((l) => l.variant === 'dark' || /-dark\./i.test(l.file || '')), detail: '' },
    { label: 'Single-color logo', ok: logos.some((l) => l.variant === 'mono' || /-mono\./i.test(l.file || '')), detail: '' },
    { label: 'Icon or favicon', ok: logos.some((l) => ['icon', 'favicon'].includes(l.variant) || /favicon|icon|-mark\./i.test(l.file || '')), detail: '' },
    { label: 'Primary color', ok: role('primary'), detail: `${colors.length} color${colors.length === 1 ? '' : 's'}` },
    { label: 'Text and background colors', ok: role('text') && role('background'), detail: '' },
    { label: 'Heading and body fonts', ok: fonts.some((f) => f.role === 'heading') && fonts.some((f) => f.role === 'body'), detail: `${fonts.length} font${fonts.length === 1 ? '' : 's'}` },
    { label: 'Font licenses confirmed', ok: fonts.length > 0 && unknown === 0, detail: unknown ? `${unknown} unknown` : '' },
    { label: 'Brand manual', ok: guides.length > 0, detail: guides.length ? `${guides.length} document${guides.length > 1 ? 's' : ''}` : 'none' },
    { label: 'Images with their source', ok: images.length > 0 && noSource === 0, detail: images.length ? `${images.length} image${images.length > 1 ? 's' : ''}${noSource ? `, ${noSource} without source` : ''}` : 'none' },
  ];
}

const REPORT_CSS = `
*{box-sizing:border-box}html{-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{margin:0;background:#eef0f3;color:var(--ink);font:10.5pt/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
.sheet{max-width:800px;margin:32px auto;background:#fff;padding:56px 64px;box-shadow:0 1px 3px rgba(0,0,0,.08),0 12px 40px rgba(0,0,0,.06)}
@media print{body{background:#fff}.sheet{max-width:none;margin:0;padding:0;box-shadow:none}.page{break-before:page}.cover{break-after:page}}
@media screen{.page{margin-top:56px;padding-top:40px;border-top:1px solid var(--line)}}
a{color:inherit;text-decoration:underline;text-decoration-color:#c7cbd1;text-underline-offset:2px}
code{font:9pt ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--soft);padding:1px 4px;border-radius:3px}
pre{background:var(--soft);padding:10px 12px;border-radius:6px;overflow:auto}pre code{background:none;padding:0}
h2{font-size:22pt;line-height:1.15;margin:0;letter-spacing:-.01em;font-weight:650}
h3{font-size:12.5pt;margin:22px 0 8px;font-weight:650}h4,h5{font-size:10.5pt;margin:14px 0 4px}
.kicker{font-size:8pt;letter-spacing:.14em;text-transform:uppercase;color:var(--accent-ink);font-weight:650}
.sec{margin-bottom:18px;padding-bottom:12px;border-bottom:2px solid var(--accent);display:flex;gap:16px;align-items:flex-end;justify-content:space-between}
.sec .lede{color:var(--muted);margin:0 0 2px;font-size:9.5pt;text-align:right;max-width:48%}
.muted{color:var(--muted)}.small{font-size:8.5pt}
.mono{font:8.5pt ui-monospace,SFMono-Regular,Menlo,monospace}
.badge{display:inline-block;font-size:7.5pt;font-weight:650;letter-spacing:.06em;text-transform:uppercase;padding:2px 7px;border-radius:999px;background:var(--soft);color:#374151;vertical-align:middle;line-height:1.5}
.badge.warn{background:#fff4e5;color:#9a5b00}.badge.ok{background:#e8f6ee;color:#146c43}
.cover{height:252mm;display:flex;flex-direction:column;justify-content:space-between}
.cover-title{font-size:38pt;line-height:1.05;margin:10px 0 6px;letter-spacing:-.02em;font-weight:700}
.cover-sub{font-size:14pt;color:var(--muted);margin:0}
.cover-stage{flex:1;display:flex;align-items:center;justify-content:center;margin:28px 0;border:1px solid var(--line);border-radius:12px}
.cover-stage img{max-width:42%;max-height:60%}
.meta{display:grid;grid-template-columns:auto 1fr;gap:4px 18px;font-size:9.5pt;margin:0}
.meta dt{color:var(--muted)}.meta dd{margin:0;word-break:break-word}
.strip{display:flex;height:14px;border-radius:7px;overflow:hidden;margin-top:22px;border:1px solid var(--line)}.strip span{flex:1}
.grid{display:grid;gap:14px}.g2{grid-template-columns:repeat(2,1fr)}.g3{grid-template-columns:repeat(3,1fr)}
.card{border:1px solid var(--line);border-radius:10px;overflow:hidden;break-inside:avoid;background:#fff}
.card.wide{grid-column:1/-1}
.card .body{padding:10px 12px 12px}
.card .title{font-weight:650;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.card .line{font-size:8.5pt;color:var(--muted);margin-top:3px;word-break:break-word}
.clamp{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.stage{display:flex;align-items:center;justify-content:center;height:120px;background:#fff;border-bottom:1px solid var(--line)}
.wide .stage{height:170px}
.stage img{max-width:70%;max-height:70%}
.stage[data-bg=dark]{background:#15171c}
.stage[data-bg=any]{background:repeating-conic-gradient(#eef0f3 0 25%,#fff 0 50%) 0 0/16px 16px}
.swatch{height:76px;display:flex;align-items:flex-end;padding:8px 10px;font:9pt ui-monospace,SFMono-Regular,Menlo,monospace}
.pairs{margin-top:6px;border-top:1px solid var(--line);padding-top:5px}.pair{display:flex;justify-content:space-between;gap:8px;font-size:8.5pt;color:var(--muted);line-height:1.6}.pair b{font-weight:500;color:var(--ink)}
.spec{padding:12px 16px 10px}
.spec .aa{font-size:40pt;line-height:1;margin:2px 0 8px}
.spec .alpha{font-size:10.5pt;line-height:1.5;word-break:break-all}
.spec .sample{font-size:11pt;margin-top:4px}
.type .card .body{padding:8px 12px 10px}
.thumb{width:100%;aspect-ratio:4/3;object-fit:contain;background:var(--soft);display:block;border-bottom:1px solid var(--line)}
.check{display:grid;grid-template-columns:1fr 1fr;gap:7px 28px;list-style:none;padding:0;margin:12px 0 0}
.check li{display:flex;gap:9px;align-items:baseline;font-size:9.5pt}
.check .dot{width:14px;height:14px;border-radius:50%;flex:none;display:inline-flex;align-items:center;justify-content:center;font-size:9px;color:#fff;background:var(--accent);transform:translateY(2px)}
.check .no .dot{background:transparent;border:1.5px solid #c7cbd1}
.check .no{color:var(--muted)}
.check .detail{color:var(--muted);font-size:8.5pt;margin-left:4px}
.prose p,.prose li{font-size:10.5pt}.prose ul,.prose ol{padding-left:20px}.prose li{margin:3px 0}.prose p{margin:8px 0}
.prose table{border-collapse:collapse;width:100%;font-size:9.5pt;margin:8px 0}.prose th,.prose td{border-bottom:1px solid var(--line);padding:5px 8px;text-align:left;vertical-align:top}.prose th{font-weight:650}
.prose img{max-width:100%}.prose blockquote{margin:8px 0;padding:2px 14px;border-left:3px solid var(--line);color:var(--muted)}
.placeholder{color:var(--muted);font-style:italic}
.notes{padding-left:20px}.notes li{margin:4px 0;font-size:9.5pt}
.block{margin-top:26px}.block:first-of-type{margin-top:0}
`;

const REPORT_JS = `(function(){function fill(i){var c=i.closest('.card');var d=c&&c.querySelector('.dims');if(!d)return;var s=d.getAttribute('data-size');if(i.hasAttribute('data-vector'))d.textContent='vector'+(s?' \\u00b7 '+s:'');else if(i.naturalWidth&&i.naturalHeight)d.textContent=i.naturalWidth+'\\u00d7'+i.naturalHeight+' px'+(s?' \\u00b7 '+s:'')}
var imgs=document.querySelectorAll('img[data-dims]');imgs.forEach(function(i){if(i.complete)fill(i);else i.addEventListener('load',function(){fill(i)})});window.__brandReportReady=function(){imgs.forEach(fill)}})();`;

// Builds brand-guidelines.html from the effective brand, the narrative of brand-guidelines.md
// and the files on disk. Paths are relative to `dir`, so the file also opens from its folder.
function reportHtml({ brand, ws, domain, dir, assets, narrative = [], scan = null, generatedAt = new Date() }) {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const abs = (p) => path.join(assets, String(p || '').replace(/^assets\//, ''));
  const url = (p) => path.relative(dir, abs(p)).split(path.sep).map(encodeURIComponent).join('/');
  const sizeOf = (p) => { try { return fmtSize(fs.statSync(abs(p)).size); } catch { return ''; } };
  const fmt = (p) => (path.extname(String(p || '')).toLowerCase().replace('.', '').replace('jpeg', 'jpg') || 'file').toUpperCase();
  const host = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
  const date = (d) => { try { return new Date(d).toISOString().slice(0, 10); } catch { return ''; } };
  const colors = (brand.colors || []).filter((c) => c && /^#[0-9a-f]{6}$/i.test(c.hex || '')).map((c) => ({ ...c, hex: c.hex.toLowerCase() }));
  const byRole = (r) => colors.find((c) => c.role === r);
  const primary = byRole('primary') || byRole('accent') || colors[0] || { hex: '#1c1f26' };
  const secondary = byRole('secondary');
  const textHex = (byRole('text') || { hex: '#1c1f26' }).hex;
  const accentInk = contrast(primary.hex, '#ffffff') >= 3 ? primary.hex : secondary && contrast(secondary.hex, '#ffffff') >= 3 ? secondary.hex : textHex;
  const logos = brand.logos || []; const fonts = brand.fonts || []; const images = brand.images || []; const guides = brand.guidelines || [];
  const name = brand.name || domain; const title = ws ? `${name} · ${ws}` : name;
  const section = (s) => narrative.find((n) => n.title.toLowerCase() === s.toLowerCase());
  const summary = section('Summary');
  const rest = narrative.filter((n) => n !== summary);
  const sources = [scan && scan.website ? `website scan of ${host(scan.website) || scan.website}${scan.scannedAt ? ` on ${date(scan.scannedAt)}` : ''}` : null, guides.length ? `brand manual (${guides.length} document${guides.length > 1 ? 's' : ''})` : 'no brand manual'].filter(Boolean).join(' · ');
  const prose = (s, hint) => (s && !s.placeholder ? `<div class="prose">${s.html}</div>` : `<p class="placeholder">Not written yet${hint ? `: ${hint}` : ''}.</p>`);
  const webfonts = [...new Set(fonts.map((f) => f.webfont).filter((w) => /^https:\/\//i.test(w || '')))];
  const fontsCss = fs.existsSync(path.join(dir, 'fonts', 'fonts.css')) ? '<link rel="stylesheet" href="fonts/fonts.css">' : '';
  let n = 0; const num = () => String(++n).padStart(2, '0');
  const header = (h2, lede) => `<header class="sec"><div><div class="kicker">${num()}</div><h2>${esc(h2)}</h2></div>${lede ? `<p class="lede">${esc(lede)}</p>` : ''}</header>`;
  const check = kitChecklist(brand);
  const logoCards = logos.map((l, i) => {
    const vector = /\.svg$/i.test(l.file || '');
    const bg = ['light', 'dark', 'any'].includes(l.background) ? l.background : 'light';
    return `<figure class="card${i === 0 ? ' wide' : ''}" style="margin:0"><div class="stage" data-bg="${bg}"><img src="${url(l.file)}" alt="${esc(l.variant || 'logo')}" data-dims${vector ? ' data-vector' : ''}></div><figcaption class="body"><div class="title">${esc(l.variant || 'logo')} <span class="badge">${esc(fmt(l.file))}</span> <span class="dims muted small" data-size="${esc(sizeOf(l.file))}">${esc(sizeOf(l.file))}</span></div><div class="line mono">${esc(l.file)}</div><div class="line">${l.background ? `For ${esc(l.background)} backgrounds. ` : ''}${l.source ? `Source: ${esc(l.source)}` : '<span class="badge warn">no source</span>'}</div></figcaption></figure>`;
  }).join('');
  const colorCards = colors.map((c) => {
    const onWhite = contrast(c.hex, '#ffffff'); const withText = contrast(c.hex, textHex);
    const ink = onWhite < 3 ? '#1c1f26' : '#ffffff';
    return `<div class="card"><div class="swatch" style="background:${c.hex};color:${ink}">${c.hex}</div><div class="body"><div class="kicker">${esc(c.role || 'color')}</div><div class="title">${esc(c.name || c.hex)}</div><div class="line">${c.source ? `Source: ${esc(c.source)}` : '<span class="badge warn">no source</span>'}</div><div class="pairs"><div class="pair" title="White text on this color"><span>White text on it</span><b>${onWhite.toFixed(1)}:1 · ${wcag(onWhite)}</b></div><div class="pair" title="This color next to the text color"><span>With text color</span><b>${withText.toFixed(1)}:1 · ${wcag(withText)}</b></div></div></div></div>`;
  }).join('');
  const fontCards = fonts.map((f) => {
    const files = f.files || []; const unknown = !f.license || /unknown/i.test(f.license);
    const loaded = files.length ? 'shown with the kit’s font files' : f.webfont ? 'shown from its webfont (needs internet)' : 'no file or webfont: shown with a system fallback';
    return `<div class="card"><div class="spec" style="font-family:'${esc(String(f.family).replace(/'/g, ''))}',sans-serif"><div class="aa">Aa</div><div class="alpha">ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 ¿?¡!&amp;@%</div><div class="sample">El veloz murciélago hindú comía feliz cardillo y kiwi. The quick brown fox jumps over the lazy dog.</div></div><div class="body" style="border-top:1px solid var(--line)"><div class="title">${esc(f.family)} <span class="badge">${esc(f.role || 'font')}</span> <span class="badge ${unknown ? 'warn' : 'ok'}">${esc(unknown ? 'license unknown' : 'licensed')}</span></div><div class="line">${esc(f.license || 'No license note.')}</div><div class="line mono">${files.length ? files.map(esc).join('<br>') : f.webfont ? esc(f.webfont) : 'no files'}</div><div class="line">${esc(loaded)}${f.weightRange ? ` · weights ${esc(f.weightRange)}` : ''}</div></div></div>`;
  }).join('');
  const imageCards = images.map((im) => `<figure class="card" style="margin:0"><img class="thumb" src="${url(im.file)}" alt="${esc(im.alt || '')}" data-dims><figcaption class="body"><div class="title"><span class="badge">${esc(im.use || 'image')}</span> <span class="dims muted small" data-size="${esc(sizeOf(im.file))}">${esc(sizeOf(im.file))}</span></div>${im.alt ? `<div class="line clamp" style="color:var(--ink)">${esc(im.alt)}</div>` : ''}<div class="line mono">${esc(path.basename(String(im.file || '')))}</div><div class="line">${im.source ? `Source: ${host(im.source) ? `<a href="${esc(im.source)}">${esc(host(im.source))}</a>` : esc(im.source)}` : '<span class="badge warn">no source</span>'}</div></figcaption></figure>`).join('');
  const docList = guides.length ? `<ul class="notes">${guides.map((g) => `<li><code>${esc(g.file || g)}</code>${g.note ? ` · ${esc(g.note)}` : ''}</li>`).join('')}</ul>` : '<p class="placeholder">No brand manual or reference document. Everything in this kit comes from the website and has not been confirmed by the client.</p>';
  const notes = (brand.notes || []).filter(Boolean);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Brand kit</title>
<meta name="description" content="Brand kit report of ${esc(name)}: logos, colors, fonts and images collected for ${esc(domain)}.">
${fontsCss}
${webfonts.map((w) => `<link rel="stylesheet" href="${esc(w)}">`).join('\n')}
<style>:root{--accent:${primary.hex};--accent-ink:${accentInk};--ink:#1c1f26;--muted:#6b7280;--line:#e5e7eb;--soft:#f6f7f9}${REPORT_CSS}</style>
</head>
<body>
<div class="sheet">
<section class="cover">
  <div>
    <div class="kicker">Brand kit · ${esc(domain)}${ws ? ` · workspace ${esc(ws)}` : ''}</div>
    <h1 class="cover-title">${esc(name)}</h1>
    <p class="cover-sub">Brand guidelines report</p>
  </div>
  <div class="cover-stage">${logos[0] ? `<img src="${url(logos[0].file)}" alt="${esc(name)} logo">` : '<span class="placeholder">No logo yet</span>'}</div>
  <div>
    <dl class="meta">
      ${brand.website ? `<dt>Website</dt><dd><a href="${esc(brand.website)}">${esc(brand.website)}</a></dd>` : ''}
      <dt>Sources</dt><dd>${esc(sources)}</dd>
      <dt>Kit</dt><dd>${logos.length} logo${logos.length === 1 ? '' : 's'} · ${colors.length} color${colors.length === 1 ? '' : 's'} · ${fonts.length} font${fonts.length === 1 ? '' : 's'} · ${images.length} image${images.length === 1 ? '' : 's'}</dd>
      <dt>Generated</dt><dd>${date(generatedAt)} by brand-assets.js report from <code>${esc(ws ? `assets/workspaces/${ws}/` : 'assets/')}brand.json</code>${brand.updatedAt ? ` (last edited ${date(brand.updatedAt)})` : ''} and brand-guidelines.md. Edit those files and run report again; do not edit this document.</dd>
    </dl>
    <div class="strip">${colors.map((c) => `<span style="background:${c.hex}" title="${esc(c.name || c.hex)}"></span>`).join('')}</div>
  </div>
</section>

<section class="page">
  ${header('Summary', 'What the brand is, where each element came from, what is still missing')}
  ${prose(summary, 'the Summary of brand-guidelines.md is still its placeholder')}
  <h3>Kit completeness</h3>
  <ul class="check">${check.map((c) => `<li class="${c.ok ? 'ok' : 'no'}"><span class="dot">${c.ok ? '✓' : ''}</span><span>${esc(c.label)}${c.detail ? `<span class="detail">${esc(c.detail)}</span>` : ''}</span></li>`).join('')}</ul>
  <h3>Reference documents</h3>
  ${docList}
</section>

<section class="page">
  ${header('Logos', logos.length ? `${logos.length} file${logos.length === 1 ? '' : 's'} in logos/` : 'No logo in the kit')}
  ${logos.length ? `<div class="grid g2">${logoCards}</div>` : '<p class="placeholder">No logo yet.</p>'}
</section>

<section class="page">
  ${header('Colors', colors.length ? `${colors.length} color${colors.length === 1 ? '' : 's'} with their roles and contrast` : 'No color in the kit')}
  ${colors.length ? `<div class="grid g3">${colorCards}</div><p class="small muted" style="margin-top:14px">Contrast per WCAG 2: AAA from 7:1, AA from 4.5:1 (normal text), AA large from 3:1 (large or bold text, buttons).</p>` : '<p class="placeholder">No color yet.</p>'}
</section>

<section class="page">
  ${header('Typography', fonts.length ? `${fonts.length} font${fonts.length === 1 ? '' : 's'}` : 'No font in the kit')}
  ${fonts.length ? `<div class="grid type" style="grid-template-columns:1fr;gap:12px">${fontCards}</div>` : '<p class="placeholder">No font yet.</p>'}
</section>

<section class="page">
  ${header('Imagery', images.length ? `${images.length} image${images.length === 1 ? '' : 's'} in images/` : 'No image in the kit')}
  ${images.length ? `<div class="grid g3">${imageCards}</div>` : '<p class="placeholder">No image yet.</p>'}
</section>

<section class="page">
  ${rest.map((s, i) => `<div class="block">${i === 0 ? header(s.title) : `<h2 style="font-size:16pt;margin-bottom:6px">${esc(s.title)}</h2>`}${prose(s)}</div>`).join('')}
  ${!rest.length ? `${header('Usage rules')}<p class="placeholder">Not written yet.</p>` : ''}
  ${notes.length ? `<div class="block"><h2 style="font-size:16pt;margin-bottom:6px">Notes</h2><ul class="notes">${notes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
</section>
</div>
<script>${REPORT_JS}</script>
</body>
</html>
`;
}

// Serves a folder read-only on 127.0.0.1 while Chrome prints the report (file:// blocks fonts).
function serveDir(root) {
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.pdf': 'application/pdf', '.md': 'text/markdown; charset=utf-8' };
  const base = path.resolve(root);
  const srv = http.createServer((req, res) => {
    let file;
    try { file = path.normalize(path.join(base, decodeURIComponent(new URL(req.url, 'http://local').pathname))); } catch { res.writeHead(400); res.end(); return; }
    if (file !== base && !file.startsWith(base + path.sep)) { res.writeHead(403); res.end(); return; }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': types[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
      fs.createReadStream(file).pipe(res);
    });
  });
  return new Promise((resolve, reject) => {
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(() => r())) }));
  });
}

// heavy-read-ok: runs in the report page and waits for its own <img> elements to load; no API call
const REPORT_READY = `(async () => { const t = new Promise((r) => setTimeout(r, 15000)); await Promise.race([document.fonts.ready, t]); await Promise.race([Promise.all([...document.images].map((i) => (i.complete ? null : new Promise((r) => { i.addEventListener('load', r, { once: true }); i.addEventListener('error', r, { once: true }); })))), t]); if (window.__brandReportReady) window.__brandReportReady(); return true; })()`;

// Prints <root>/<relHtml> to an A4 PDF with headless Chrome. Fonts and images load over a local
// server so webfonts, @font-face files and relative paths all resolve.
async function printPdf(root, relHtml, { chrome = findChrome(), fetchImpl = globalThis.fetch, timeoutMs = 30000, footer = '' } = {}) {
  const server = await serveDir(root);
  try {
    return await withChrome(async ({ send, waitFor }) => {
      await send('Page.enable'); await send('Runtime.enable');
      await send('Page.navigate', { url: `${server.url}/${relHtml.split('/').map(encodeURIComponent).join('/')}` });
      await waitFor('Page.loadEventFired', timeoutMs);
      await send('Runtime.evaluate', { expression: REPORT_READY, awaitPromise: true, returnByValue: true, timeout: timeoutMs });
      const r = await send('Page.printToPDF', {
        printBackground: true, paperWidth: 8.27, paperHeight: 11.69, marginTop: 0.6, marginBottom: 0.75, marginLeft: 0.63, marginRight: 0.63, displayHeaderFooter: true, headerTemplate: '<span></span>',
        footerTemplate: `<div style="font-size:8px;color:#8a8f98;width:100%;padding:0 0.63in;display:flex;justify-content:space-between;font-family:Helvetica,Arial,sans-serif"><span>${footer}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
      });
      if (!r.result || !r.result.data) throw new Error(`printToPDF failed: ${(r.error && r.error.message) || 'no data'}`);
      return Buffer.from(r.result.data, 'base64');
    }, { chrome, fetchImpl });
  } finally {
    await server.close();
  }
}

const pdfPages = (buf) => (buf.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) || []).length || null;

async function cmdReport(ctx, domain, ws, flags) {
  const { rootDir } = ctx;
  const dir = baseDir(rootDir, domain, ws);
  const assets = assetsDir(rootDir, domain);
  const { brand } = resolveBrand(rootDir, domain, ws);
  if (!brand) throw new UsageError(`No readable accounts/${domain}/assets/brand.json. Run init, then fill it.`);
  if (ws && !fs.existsSync(dir)) throw new UsageError(`No accounts/${domain}/${relBase(ws)}. Run init --workspace ${ws} first.`);
  const base = relBase(ws);
  const warnings = [];
  const mdFile = path.join(dir, 'brand-guidelines.md');
  const md = fs.existsSync(mdFile) ? fs.readFileSync(mdFile, 'utf8') : '';
  if (!md) warnings.push(`No ${base}brand-guidelines.md yet: run build and write its narrative; the report shows the inventory only.`);
  const narrative = narrativeSections(md);
  for (const s of narrative) if (s.placeholder) warnings.push(`Section "${s.title}" of brand-guidelines.md is still a placeholder; the report marks it as not written.`);
  const scan = readJson(path.join(dir, '_scan', 'scan.json')) || (ws ? readJson(path.join(assets, '_scan', 'scan.json')) : null);
  const exists = (p) => fs.existsSync(path.join(assets, String(p || '').replace(/^assets\//, '')));
  for (const l of brand.logos || []) if (!exists(l.file)) warnings.push(`Logo ${l.file} is missing: the report shows a broken image.`);
  for (const im of brand.images || []) if (!exists(im.file)) warnings.push(`Image ${im.file} is missing: the report shows a broken image.`);
  const generatedAt = new Date();
  fs.writeFileSync(path.join(dir, 'brand-guidelines.html'), reportHtml({ brand, ws, domain, dir, assets, narrative, scan, generatedAt }));
  const written = [`${base}brand-guidelines.html`];
  let pdf = null;
  if (flags.pdf !== 'off') {
    const chrome = ctx.chromePath === undefined ? findChrome() : ctx.chromePath;
    if (!chrome && !ctx.printPdf) warnings.push('No Chrome found (set CHROME_PATH): the PDF was not generated. Open brand-guidelines.html in a browser and print it to PDF.');
    else {
      const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      const footer = esc(`${ws ? `${brand.name || domain} · ${ws}` : brand.name || domain} · brand kit report · ${generatedAt.toISOString().slice(0, 10)}`);
      const rel = `${ws ? `workspaces/${ws}/` : ''}brand-guidelines.html`;
      try {
        const buf = ctx.printPdf ? await ctx.printPdf(assets, rel, { footer }) : await printPdf(assets, rel, { chrome, fetchImpl: ctx.fetchImpl, footer });
        fs.writeFileSync(path.join(dir, 'brand-guidelines.pdf'), buf);
        pdf = { file: `${base}brand-guidelines.pdf`, bytes: buf.length, pages: pdfPages(buf) };
        written.push(pdf.file);
      } catch (err) {
        warnings.push(`PDF failed: ${err && err.message ? err.message : err}. brand-guidelines.html was written; open it in a browser and print it to PDF.`);
      }
    }
  }
  const colors = (brand.colors || []).filter((c) => c && /^#[0-9a-f]{6}$/i.test(c.hex || ''));
  return {
    domain, workspace: ws, written, pdf,
    inventory: { logos: (brand.logos || []).length, colors: colors.length, fonts: (brand.fonts || []).length, images: (brand.images || []).length, guidelines: (brand.guidelines || []).length },
    checklist: kitChecklist(brand).map((c) => ({ label: c.label, ok: c.ok, detail: c.detail || undefined })),
    narrative: narrative.map((s) => ({ title: s.title, written: !s.placeholder })),
    warnings,
    nextStep: pdf ? `Open ${pdf.file} (the Read tool shows its pages) and look at every page: logos visible on their backgrounds, swatches, specimens, thumbnails. Then run check and tell the user where the PDF is.` : 'Fix the warnings (write the narrative, restore missing files, make Chrome available) and run report again.',
  };
}

// ─── check ─────────────────────────────────────────────────────────────────────

function cmdCheck(rootDir, domain, ws = null) {
  const assets = assetsDir(rootDir, domain);
  const dir = baseDir(rootDir, domain, ws);
  const rel = (p) => `accounts/${domain}/${p}`;
  if (!fs.existsSync(dir)) return { domain, workspace: ws, exists: false, problems: [`No ${rel(relBase(ws))}: run init${ws ? ` --workspace ${ws}` : ''}.`], warnings: [], nextStep: 'Run init, then scan or read the guidelines.' };
  const problems = []; const warnings = [];
  for (const f of FOLDERS) if (!fs.existsSync(path.join(dir, f))) warnings.push(`Missing folder ${relBase(ws)}${f}/ (init creates it).`);
  const resolved = resolveBrand(rootDir, domain, ws);
  const brand = resolved.brand;
  if (!brand) problems.push('assets/brand.json is missing or not valid JSON.');
  if (ws && !resolved.workspace) problems.push(`${relBase(ws)}brand.json is missing or not valid JSON.`);
  const counts = { colors: 0, fonts: 0, logos: 0, images: 0, guidelines: 0 };
  const exists = (p) => fs.existsSync(path.join(assets, String(p || '').replace(/^assets\//, '')));
  if (brand) {
    if (!brand.name) warnings.push('brand.json has no brand name.');
    for (const c of brand.colors || []) {
      counts.colors += 1;
      if (!/^#[0-9a-f]{6}$/i.test(c.hex || '')) problems.push(`Color "${c.name || '?'}" has no 6-digit hex.`);
      if (c.role && !ROLES.includes(c.role)) warnings.push(`Color "${c.name || c.hex}" has an unknown role "${c.role}" (use ${ROLES.join(', ')}).`);
    }
    if (!(brand.colors || []).some((c) => c.role === 'primary')) problems.push('No color with role "primary".');
    for (const f of brand.fonts || []) {
      counts.fonts += 1;
      if (!f.family) problems.push('A font has no family name.');
      if (f.role && !FONT_ROLES.includes(f.role)) warnings.push(`Font "${f.family}" has an unknown role "${f.role}".`);
      for (const file of f.files || []) if (!exists(file)) problems.push(`Font file ${file} is listed but missing.`);
      if (!(f.files || []).length && !f.webfont) warnings.push(`Font "${f.family}" has neither files nor a webfont URL.`);
      if (!f.license) warnings.push(`Font "${f.family}" has no license note.`);
    }
    for (const l of brand.logos || []) {
      counts.logos += 1;
      if (!exists(l.file)) problems.push(`Logo ${l.file} is listed but missing.`);
      if (l.variant && !LOGO_VARIANTS.includes(l.variant)) warnings.push(`Logo ${l.file} has an unknown variant "${l.variant}".`);
    }
    if (!(brand.logos || []).length) problems.push('No logo in brand.json.');
    for (const im of brand.images || []) {
      counts.images += 1;
      if (!exists(im.file)) problems.push(`Image ${im.file} is listed but missing.`);
      if (!im.source) warnings.push(`Image ${im.file} has no source noted (where it came from, who owns it).`);
      if (im.use && !IMAGE_USES.includes(im.use)) warnings.push(`Image ${im.file} has an unknown use "${im.use}".`);
    }
    for (const g of brand.guidelines || []) { counts.guidelines += 1; if (!exists(g.file || g)) problems.push(`Guidelines file ${g.file || g} is listed but missing.`); }
  }
  const BUILD_OUTPUTS = ['colors/colors.css', 'colors/cobalt.css', 'colors/palette.svg', 'brand.tokens.json', 'brand-guidelines.md'];
  const built = BUILD_OUTPUTS.filter((p) => fs.existsSync(path.join(dir, p)));
  const generated = [...built, ...['brand-guidelines.html', 'brand-guidelines.pdf'].filter((p) => fs.existsSync(path.join(dir, p)))];
  if (brand && (brand.colors || []).length && built.length < BUILD_OUTPUTS.length) warnings.push(`CSS, tokens or the report not generated yet: run build${ws ? ` --workspace ${ws}` : ''}.`);
  const mtime = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };
  const pdfFile = path.join(dir, 'brand-guidelines.pdf');
  const report = { html: fs.existsSync(path.join(dir, 'brand-guidelines.html')), pdf: fs.existsSync(pdfFile), stale: false };
  if (brand && built.length === BUILD_OUTPUTS.length) {
    if (!report.pdf) warnings.push(`The PDF report is not generated yet: run report${ws ? ` --workspace ${ws}` : ''} after writing the narrative.`);
    else {
      const newest = Math.max(mtime(path.join(dir, 'brand.json')), mtime(path.join(assets, 'brand.json')), mtime(path.join(dir, 'brand-guidelines.md')));
      report.stale = mtime(pdfFile) + 1000 < newest;
      if (report.stale) warnings.push(`brand-guidelines.pdf is older than brand.json or brand-guidelines.md: run report${ws ? ` --workspace ${ws}` : ''} again.`);
    }
  }
  const reportFile = path.join(dir, 'brand-guidelines.md');
  if (fs.existsSync(reportFile) && /_The agent writes here/.test(fs.readFileSync(reportFile, 'utf8'))) warnings.push('brand-guidelines.md still has its placeholder summary: write what was collected and what is missing.');
  const scan = readJson(path.join(dir, '_scan', 'scan.json'));
  if (scan && brand && !(brand.logos || []).length && !(brand.colors || []).length) warnings.push(`A scan of ${scan.website} exists but brand.json is still empty: curate it.`);
  return {
    domain, workspace: ws, exists: true, name: brand ? brand.name || null : null, website: brand ? brand.website : null, counts, layers: resolved.layers, generated, report, problems, warnings,
    complete: !problems.length,
    nextStep: problems.length ? 'Fix the problems (the agent edits brand.json and moves files), run build, then check again.' : 'The brand kit is usable: tell the user what it holds and where.',
  };
}

// ─── CLI ──────────────────────────────────────────────────────────────────────

function parseCli(argv) {
  const positional = []; const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) { const key = a.slice(2); if (i + 1 >= argv.length) throw new UsageError(`Missing value for ${a}.`); flags[key] = argv[i + 1]; i += 1; } else positional.push(a);
  }
  return { command: positional[0], domain: positional[1], rest: positional.slice(2), flags };
}

const USAGE = 'Usage: brand-assets.js <init | list | scan <https://website> [--pages n] [--render off] | build | report [--pdf off] | check> <domain> [--workspace <code>]  (domain goes right after the command)';

async function main(argv, opts = {}) {
  const rootDir = opts.rootDir || DEFAULT_ROOT;
  const stdout = opts.stdout || process.stdout;
  const stderr = opts.stderr || process.stderr;
  const print = (r) => stdout.write(`${JSON.stringify(r, null, 2)}\n`);
  try {
    const { command, domain, rest, flags } = parseCli(argv);
    if (!['init', 'list', 'scan', 'build', 'report', 'check'].includes(command) || !domain) throw new UsageError(USAGE);
    assertDomain(domain);
    const ws = assertWorkspace(flags.workspace);
    if (command === 'init') { print(cmdInit(rootDir, domain, ws)); return 0; }
    if (command === 'list') { print(cmdList(rootDir, domain)); return 0; }
    if (command === 'build') { print(cmdBuild(rootDir, domain, ws)); return 0; }
    if (command === 'check') { const r = cmdCheck(rootDir, domain, ws); print(r); return r.complete ? 0 : 1; }
    if (command === 'report') { const r = await cmdReport({ rootDir, fetchImpl: opts.fetchImpl || globalThis.fetch, chromePath: opts.chromePath, printPdf: opts.printPdf }, domain, ws, flags); print(r); return 0; }
    print(await cmdScan({ rootDir, fetchImpl: opts.fetchImpl || globalThis.fetch, lookup: opts.lookup || ((h, o) => dns.lookup(h, o)), render: opts.render, chromePath: opts.chromePath }, domain, rest[0], flags));
    return 0;
  } catch (err) {
    if (err instanceof UsageError) { stderr.write(`${err.message}\n`); return 2; }
    stderr.write(`Failed: ${err && err.message ? err.message : err}\n`);
    return 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}

module.exports = { main, cmdInit, cmdBuild, cmdCheck, cmdList, cmdReport, resolveBrand, dtcgTokens, reportBody, reportHtml, miniMarkdown, narrativeSections, kitChecklist, contrast, printPdf, withChrome, paletteSvg, extractHtml, extractCss, toHex, googleFamilies, isPrivateIp, findChrome, renderPage, mergeRendered, FOLDERS, ROLES, FONT_ROLES, LOGO_VARIANTS, IMAGE_USES, UsageError };
