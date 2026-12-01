#!/usr/bin/env node
'use strict';

// Applies an account's brand kit (accounts/<domain>/assets/brand.json, built by
// prolibu-brand-assets) to the account's appearance: primary color, font, logo, favicon and
// sign-in background, or to one workspace's color, logo and background.
//
//   branding.js show    --domain <d> [--workspace <code>]
//   branding.js plan    --domain <d> [--workspace <code>]       prepares files, writes a backup, writes nothing on the account
//   branding.js apply   --domain <d> [--workspace <code>] --version <v> --confirmed
//   branding.js restore --domain <d> --backup <file>             preview of putting the backup back
//   branding.js restore --domain <d> --backup <file> --version <v> --confirmed
//
// Only these keys are ever written: general.appearance.{primaryColor, fontFamily, logo,
// favicon, wallpaper} on the account, {color, logo, wallpaper} on a workspace.
// Exit codes: 0 ok, 1 API error or read-back mismatch, 2 usage error (nothing sent),
// 3 blocked (nothing written).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createClient, isLikelyProduction, validateTarget, UsageError, DEFAULT_ROOT } = require('../../_shared/prolibu-api');
const brandKit = require('../../prolibu-brand-assets/scripts/brand-assets');
const prefs = require('../../_shared/preferences');

const BLOCKED = 3;
const ID_RE = /^[a-f0-9]{24}$/i;
const HEX_RE = /^#[0-9a-f]{6}$/i;
const WS_RE = /^[A-Za-z0-9_-]{1,60}$/;
// A CSS family name the app can put in font-family without quoting tricks.
const FONT_RE = /^[A-Za-z0-9][A-Za-z0-9 -]{0,59}$/;
const PLAN_TTL_MS = 60 * 60 * 1000;
const UPLOAD_TIMEOUT_MS = 120000;

const ACCOUNT_KEYS = ['primaryColor', 'fontFamily', 'logo', 'favicon', 'wallpaper'];
const WORKSPACE_KEYS = ['color', 'logo', 'wallpaper'];
const FILE_KEYS = ['logo', 'favicon', 'wallpaper'];
// What brand.json may pin in its optional "appearance" section, per target.
const OVERRIDE_KEYS = { account: ACCOUNT_KEYS, workspace: ['primaryColor', 'logo', 'wallpaper'] };

// The logo-size rule (SKILL.md): the tallest box the account logo is painted in is 48 CSS px
// (contract e-mails and the academy certificate); the internal portal paints it at 30 px. The
// file carries 2x the tallest box for retina screens, at most 2x the widest box (240 px).
const LOGO_BOX_HEIGHT = 48;
const LOGO_HEIGHT_PX = LOGO_BOX_HEIGHT * 2;
const LOGO_MAX_WIDTH_PX = 480;
const LOGO_MAX_BYTES = 1024 * 1024;
const FAVICON_PX = 512;
const FAVICON_MIN_SOURCE_PX = 48;
const FAVICON_MAX_BYTES = 2 * 1024 * 1024;
const WALLPAPER_MAX_WIDTH_PX = 2560;
const WALLPAPER_MIN_WIDTH_PX = 1280;
const WALLPAPER_TARGET_BYTES = 2 * 1024 * 1024;
const WALLPAPER_MAX_BYTES = 5 * 1024 * 1024;
const SOURCE_MAX_BYTES = 15 * 1024 * 1024;

const STOP = 'Show the user this preview in plain words (what changes, the warnings, where the backup is). STOP HERE and end your turn; '
  + 'never write in the same turn as this preview. Only after the user answers with an explicit yes in a later message, run the '
  + 'write command with this version and --confirmed.';

class Blocked extends Error {}

// ─── Small helpers ──────────────────────────────────────────────────────────

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const stableHash = (value) => sha256(Buffer.from(JSON.stringify(value))).slice(0, 16);
const qs = (params) => new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null)
  .map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v)])).toString();
const fileId = (v) => (v && typeof v === 'object' ? (v._id ? String(v._id) : null) : (v ? String(v) : null));

async function call(client, method, reqPath, opts) {
  const res = await client.request(method, reqPath, opts);
  if (!res.ok) {
    const body = res.body && typeof res.body === 'object' ? res.body : { error: res.body };
    const err = new Error(`${method} ${reqPath.split('?')[0]} answered ${res.status}: ${body.error || body.message || 'no message'}`);
    err.status = res.status;
    throw err;
  }
  return res.body;
}

function relLum(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrastWithWhite = (hex) => 1.05 / (relLum(hex) + 0.05);

function sniffMime(buf) {
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.toString('ascii', 0, 6))) return 'image/gif';
  const head = buf.slice(0, 2048).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return 'image/svg+xml';
  return null;
}

// Width and height of an SVG from width/height (px or unitless) or its viewBox.
function svgSize(text) {
  const tag = (/<svg\b[^>]*>/i.exec(text) || [''])[0];
  const num = (name) => { const m = new RegExp(`\\s${name}\\s*=\\s*["']\\s*([0-9.]+)(px)?\\s*["']`, 'i').exec(tag); return m ? Number(m[1]) : null; };
  const vb = /viewBox\s*=\s*["']\s*[-0-9.]+[\s,]+[-0-9.]+[\s,]+([0-9.]+)[\s,]+([0-9.]+)\s*["']/i.exec(tag);
  const w = num('width') || (vb ? Number(vb[1]) : null);
  const h = num('height') || (vb ? Number(vb[2]) : null);
  return w > 0 && h > 0 ? { width: w, height: h } : null;
}

// ─── Paths: the kit, the backups, the prepared files ────────────────────────

function accountDir(rootDir, domain) {
  validateTarget(domain, '/v2/');
  return path.join(rootDir, 'accounts', domain);
}
const assetsDir = (rootDir, domain) => path.join(accountDir(rootDir, domain), 'assets');
// Prepared files stay with the kit; plans and backups go to the account's git-ignored backup folder,
// the same one the shared preferences writer uses.
const preparedDir = (rootDir, domain) => path.join(assetsDir(rootDir, domain), '_applied', 'prepared');
const planFile = (rootDir, domain, ws) => path.join(prefs.backupDir(rootDir, domain), ws ? `plan-branding-workspace-${ws}.json` : 'plan-branding-account.json');
const BACKUP_NAME = /^appearance-(account|workspace-[A-Za-z0-9_-]+)-[A-Za-z0-9_-]+\.json$/;

// A path written in brand.json ("assets/logos/logo.svg") resolved inside the account's assets
// folder. Anything that escapes it (../, an absolute path, a symlink out) is refused: the
// skill uploads only files of the local kit and never fetches a URL.
function kitFile(rootDir, domain, rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 300 || /^[a-z]+:/i.test(rel) || path.isAbsolute(rel)) {
    throw new Blocked(`"${String(rel).slice(0, 80)}" is not a file of the local kit (assets/...). URLs and absolute paths are not accepted.`);
  }
  const base = assetsDir(rootDir, domain);
  const full = path.resolve(accountDir(rootDir, domain), rel);
  const realBase = fs.existsSync(base) ? fs.realpathSync(base) : base;
  if (!fs.existsSync(full)) throw new Blocked(`${rel} does not exist in the kit.`);
  const real = fs.realpathSync(full);
  if (!(real === realBase || real.startsWith(realBase + path.sep)) || real.includes(`${path.sep}_scan${path.sep}`)) {
    throw new Blocked(`${rel} is outside the curated kit (assets/, not _scan/).`);
  }
  if (!fs.statSync(real).isFile()) throw new Blocked(`${rel} is not a file.`);
  return real;
}

// ─── Image preparation (headless Chrome, the same one prolibu-brand-assets uses) ───

// Runs in a blank page: decodes the image, trims transparent padding, and returns a PNG or JPEG
// at the requested size. Nothing is fetched: the source arrives as a data URL.
const RASTER_PAGE = (o) => `(async () => {
  const o = ${JSON.stringify(o)};
  const img = new Image();
  img.src = o.src;
  await img.decode();
  const sw = o.svg ? o.svg.width : img.naturalWidth;
  const sh = o.svg ? o.svg.height : img.naturalHeight;
  const scale = o.svg ? Math.max(1, (o.renderHeight || 1024) / sh) : 1;
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(sw * scale)); c.height = Math.max(1, Math.round(sh * scale));
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0, c.width, c.height);
  const d = g.getImageData(0, 0, c.width, c.height).data;
  let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
    if (d[(y * c.width + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return { empty: true, sourceWidth: sw, sourceHeight: sh };
  const corner = (x, y) => d[(y * c.width + x) * 4 + 3] > 250;
  const opaqueCorners = corner(0, 0) && corner(c.width - 1, 0) && corner(0, c.height - 1) && corner(c.width - 1, c.height - 1);
  if (o.mode === 'photo') { x0 = 0; y0 = 0; x1 = c.width - 1; y1 = c.height - 1; }
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const out = document.createElement('canvas');
  let w, h, dx = 0, dy = 0, dw, dh;
  if (o.mode === 'square') {
    w = h = o.size; const k = Math.min(o.size / cw, o.size / ch);
    dw = cw * k; dh = ch * k; dx = (o.size - dw) / 2; dy = (o.size - dh) / 2;
  } else if (o.mode === 'photo') {
    const k = Math.min(1, o.maxWidth / cw); w = dw = Math.round(cw * k); h = dh = Math.round(ch * k);
  } else {
    let k = o.height / ch; if (cw * k > o.maxWidth) k = o.maxWidth / cw;
    if (!o.svg && k > 1) k = 1;
    w = dw = Math.max(1, Math.round(cw * k)); h = dh = Math.max(1, Math.round(ch * k));
  }
  out.width = w; out.height = h;
  const og = out.getContext('2d');
  og.imageSmoothingQuality = 'high';
  og.drawImage(c, x0, y0, cw, ch, dx, dy, dw, dh);
  const dataUrl = o.mode === 'photo' ? out.toDataURL('image/jpeg', o.quality || 0.85) : out.toDataURL('image/png');
  return { dataUrl, width: w, height: h, sourceWidth: sw, sourceHeight: sh, trimmed: { left: x0, top: y0, right: c.width - 1 - x1, bottom: c.height - 1 - y1 }, renderScale: scale, opaqueCorners };
})()`;

async function chromeRaster(job) {
  const chrome = brandKit.findChrome();
  if (!chrome) throw new Blocked('No Chrome found (set CHROME_PATH): the logo, favicon and background cannot be prepared.');
  return brandKit.withChrome(async ({ send }) => {
    await send('Runtime.enable');
    const r = await send('Runtime.evaluate', { expression: RASTER_PAGE(job), returnByValue: true, awaitPromise: true });
    if (!r.result || r.result.exceptionDetails || !r.result.result) throw new Error('the image could not be decoded in Chrome');
    return r.result.result.value;
  }, { chrome, args: ['--disable-background-networking', '--disable-extensions'] });
}

function dataUrlBuffer(dataUrl) {
  const m = /^data:image\/(png|jpeg);base64,(.+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Error('the prepared image is not a PNG or JPEG');
  return Buffer.from(m[2], 'base64');
}

// Turns one kit file into the file the platform should receive.
async function prepare(kind, source, outDir, raster, warnings) {
  const buf = fs.readFileSync(source.full);
  if (buf.length > SOURCE_MAX_BYTES) throw new Blocked(`${source.rel} is ${(buf.length / 1048576).toFixed(1)} MB; the kit file must be under 15 MB.`);
  const mime = sniffMime(buf);
  if (!mime || mime === 'image/gif') throw new Blocked(`${source.rel} is not an SVG, PNG, JPEG or WebP image (checked by content, not by name).`);
  const svg = mime === 'image/svg+xml' ? svgSize(buf.toString('utf8')) : null;
  if (mime === 'image/svg+xml' && !svg) throw new Blocked(`${source.rel} has no width/height or viewBox: its size cannot be known.`);
  const src = `data:${mime};base64,${buf.toString('base64')}`;
  let job;
  if (kind === 'logo') job = { mode: 'logo', src, svg, height: LOGO_HEIGHT_PX, maxWidth: LOGO_MAX_WIDTH_PX, renderHeight: LOGO_HEIGHT_PX * 8 };
  else if (kind === 'favicon') job = { mode: 'square', src, svg, size: FAVICON_PX, renderHeight: FAVICON_PX * 2 };
  else job = { mode: 'photo', src, svg, maxWidth: WALLPAPER_MAX_WIDTH_PX, quality: 0.85, renderHeight: 1600 };

  // A photo that already fits is uploaded as it is (no re-encoding loss).
  if (kind === 'wallpaper' && (mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp') && buf.length <= WALLPAPER_TARGET_BYTES) {
    const probe = await raster({ ...job, maxWidth: 1e9 });
    if (probe.sourceWidth <= WALLPAPER_MAX_WIDTH_PX) {
      if (probe.sourceWidth < WALLPAPER_MIN_WIDTH_PX) warnings.push(`The background is ${probe.sourceWidth}px wide: it will look blurry on large screens (${WALLPAPER_MIN_WIDTH_PX}px or more recommended).`);
      if (probe.sourceWidth < probe.sourceHeight) warnings.push('The background is portrait: the sign-in page covers a landscape screen and will crop most of it.');
      const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[mime];
      const out = path.join(outDir, `wallpaper.${ext}`);
      fs.writeFileSync(out, buf);
      return { file: out, mime, bytes: buf.length, width: probe.sourceWidth, height: probe.sourceHeight, sha256: sha256(buf), from: source.rel, reencoded: false };
    }
  }

  const r = await raster(job);
  if (r.empty) throw new Blocked(`${source.rel} is fully transparent.`);
  const outBuf = dataUrlBuffer(r.dataUrl);
  const outMime = kind === 'wallpaper' ? 'image/jpeg' : 'image/png';
  const out = path.join(outDir, kind === 'wallpaper' ? 'wallpaper.jpg' : `${kind}.png`);
  fs.writeFileSync(out, outBuf);
  const info = { file: out, mime: outMime, bytes: outBuf.length, width: r.width, height: r.height, sha256: sha256(outBuf), from: source.rel };
  if (kind === 'logo') {
    const t = r.trimmed || {};
    if ((t.left || 0) + (t.right || 0) + (t.top || 0) + (t.bottom || 0) > 0) info.trimmedPadding = true;
    if (r.opaqueCorners) warnings.push(`${source.rel} has an opaque background (not transparent): it will show as a box on colored or dark bars. A transparent PNG or SVG is better.`);
    if (!svg && r.height < LOGO_HEIGHT_PX) warnings.push(`${source.rel} is only ${r.sourceHeight}px tall: below ${LOGO_HEIGHT_PX}px it looks blurry on retina screens. Ask for an SVG or a larger PNG.`);
    if (r.width / r.height < 1.2) warnings.push('The logo is square or vertical: in the app\'s horizontal bar it will look small. A horizontal version is better if the brand has one.');
    if (outBuf.length > LOGO_MAX_BYTES) throw new Blocked(`The prepared logo weighs ${(outBuf.length / 1024).toFixed(0)} KB; keep it under 1 MB.`);
  }
  if (kind === 'favicon') {
    if (Math.min(r.sourceWidth, r.sourceHeight) < FAVICON_MIN_SOURCE_PX && !svg) throw new Blocked(`The favicon source is ${r.sourceWidth}x${r.sourceHeight}px; the platform needs at least 48x48.`);
    if (!svg && Math.min(r.sourceWidth, r.sourceHeight) < 192) warnings.push(`The favicon source is only ${r.sourceWidth}x${r.sourceHeight}px: the 192 and 512 px icons (phones, installed app) will be blurry.`);
    if (Math.abs(r.sourceWidth / r.sourceHeight - 1) > 0.15) warnings.push('The favicon source is not square: it is centered with transparent margins. A square symbol (icon) reads better at 16px.');
    if (outBuf.length > FAVICON_MAX_BYTES) throw new Blocked('The prepared favicon is over 2 MB, the platform limit.');
  }
  if (kind === 'wallpaper') {
    info.reencoded = true;
    if (r.sourceWidth < WALLPAPER_MIN_WIDTH_PX) warnings.push(`The background is ${r.sourceWidth}px wide: it will look blurry on large screens.`);
    if (outBuf.length > WALLPAPER_MAX_BYTES) throw new Blocked('The prepared background is still over 5 MB.');
  }
  return info;
}

// ─── Reading the account ────────────────────────────────────────────────────

// Admin check of the shared writer; its refusal becomes this script's "blocked".
async function requireAdmin(client) {
  try {
    return await prefs.requireAdmin(client);
  } catch (err) {
    if (err instanceof prefs.Blocked) throw new Blocked(err.message);
    throw err;
  }
}

function fileMeta(f) {
  if (!f || typeof f !== 'object') return f ? { _id: String(f) } : null;
  return { _id: String(f._id), filePath: f.filePath || null, isPublic: Boolean(f.isPublic), mimeType: f.mimeType || null, size: f.size || null, sha256: f.sha256 || null };
}

async function readAccount(client) {
  const raw = await prefs.readCurrent(client);
  const a = ((raw || {}).general || {}).appearance || {};
  return {
    raw,
    values: {
      primaryColor: a.primaryColor || null,
      fontFamily: a.fontFamily || null,
      logo: fileId(a.logo),
      favicon: fileId(a.favicon),
      wallpaper: fileId(a.wallpaper),
    },
    files: { logo: fileMeta(a.logo), favicon: fileMeta(a.favicon), wallpaper: fileMeta(a.wallpaper) },
    faviconVersion: a.faviconVersion || null,
    faviconBaseUrl: a.faviconBaseUrl ? true : null,
  };
}

// The platform turns the favicon into PNG sizes and a .ico and stores them as files. When the
// account's Cloud Drive "advanced security" allows only some types and .ico is not one, that save
// fails ("File type not allowed") and the whole appearance write is refused. Skip the favicon then.
function faviconBlockedByUploadRules(raw) {
  const sec = (((((raw || {}).modules || {}).tools || {}).cloudDrive || {}).advancedSecurity) || {};
  const allowed = Array.isArray(sec.allowedMimeTypes) ? sec.allowedMimeTypes : [];
  if (!sec.enabled || !allowed.length) return null;
  if (allowed.includes('image/vnd.microsoft.icon') || allowed.includes('image/x-icon')) return null;
  return 'The favicon is left as it is: this account\'s Cloud Drive security allows only some file types and not icons '
    + '(image/vnd.microsoft.icon), so the platform cannot store the .ico it generates and would refuse the whole save. '
    + 'An admin can add that type to modules.tools.cloudDrive.advancedSecurity.allowedMimeTypes (shared preferences writer), then plan again.';
}

async function findWorkspace(client, code) {
  const body = await call(client, 'GET', `/v2/workspace?${qs({ xquery: { workspaceCode: code }, select: 'workspaceCode workspaceName color logo wallpaper', limit: 2 })}`);
  const rows = (body && body.data) || [];
  if (rows.length !== 1) throw new Blocked(`No single workspace with workspaceCode "${code}" (found ${rows.length}).`);
  return rows[0];
}

async function readWorkspace(client, id) {
  const w = await call(client, 'GET', `/v2/workspace/${id}?${qs({ select: 'workspaceCode workspaceName color logo wallpaper', populate: 'logo wallpaper' })}`);
  return {
    id: String(w._id),
    code: w.workspaceCode,
    name: w.workspaceName,
    values: { color: w.color || null, logo: fileId(w.logo), wallpaper: fileId(w.wallpaper) },
    files: { logo: fileMeta(w.logo), wallpaper: fileMeta(w.wallpaper) },
  };
}

async function readTarget(client, target) {
  if (target.kind === 'account') return readAccount(client);
  return readWorkspace(client, target.id);
}

// ─── What the kit asks for ──────────────────────────────────────────────────

function pickLogo(logos, variants) {
  for (const v of variants) {
    const hit = (logos || []).find((l) => l && l.variant === v && l.file && !/\.ico$/i.test(l.file));
    if (hit) return hit.file;
  }
  return null;
}

function desiredFromKit(rootDir, domain, ws) {
  const { brand, account, workspace } = brandKit.resolveBrand(rootDir, domain, ws);
  if (!brand) return { missingKit: true };
  const kind = ws ? 'workspace' : 'account';
  const blockers = [];
  const warnings = [];
  const notes = [];
  const overrides = (ws ? (workspace && workspace.appearance) : (account && account.appearance)) || {};
  if (overrides && (typeof overrides !== 'object' || Array.isArray(overrides))) blockers.push('"appearance" in brand.json must be an object.');
  const outside = Object.keys(overrides || {}).filter((k) => !OVERRIDE_KEYS[kind].includes(k));
  if (outside.length) {
    blockers.push(`brand.json "appearance" asks for ${outside.join(', ')}: this skill only writes ${OVERRIDE_KEYS[kind].join(', ')}`
      + `${kind === 'account' ? ' (general.appearance)' : ' of the workspace'}. Remove the others; any other setting is changed in the app by an admin.`);
  }

  const want = {};
  const colors = brand.colors || [];
  const primary = overrides.primaryColor || (colors.find((c) => c && c.role === 'primary') || {}).hex || null;
  if (primary !== null) {
    if (typeof primary !== 'string' || !HEX_RE.test(primary)) blockers.push(`Primary color "${String(primary).slice(0, 20)}" is not a 6-digit hex (#rrggbb).`);
    else {
      want[kind === 'account' ? 'primaryColor' : 'color'] = primary.toLowerCase();
      const ratio = contrastWithWhite(primary);
      if (ratio < 3) warnings.push(`White text on ${primary} has a contrast of ${ratio.toFixed(2)}:1 (under 3:1): buttons and the selected menu item will be hard to read. Consider a darker shade of the brand color for the app.`);
      else if (ratio < 4.5) warnings.push(`White text on ${primary} has a contrast of ${ratio.toFixed(2)}:1: fine for large text and buttons, under 4.5:1 for small text.`);
    }
  } else notes.push('The kit has no primary color: the color is left as it is.');

  if (kind === 'account') {
    const fonts = brand.fonts || [];
    const body = overrides.fontFamily ? { family: overrides.fontFamily, pinned: true } : (fonts.find((f) => f && f.role === 'body') || fonts[0] || null);
    if (body) {
      const fam = String(body.family || '').trim();
      if (!FONT_RE.test(fam)) blockers.push(`Font "${fam.slice(0, 40)}" is not a plain family name (letters, digits, spaces and hyphens, up to 60).`);
      else {
        want.fontFamily = fam;
        const check = body.pinned ? null : fontCheck(body);
        if (check) warnings.push(check);
      }
    } else notes.push('The kit has no font: the font is left as it is.');
  }

  const logoRel = overrides.logo || pickLogo(brand.logos, ['primary', 'wordmark', 'other', 'mono']);
  if (logoRel) want.logo = { rel: logoRel };
  else notes.push('The kit has no main logo: the logo is left as it is.');
  if (kind === 'account') {
    const favRel = overrides.favicon || pickLogo(brand.logos, ['icon', 'favicon']);
    if (favRel) want.favicon = { rel: favRel };
    else notes.push('The kit has no icon or favicon: the favicon is left as it is.');
  }
  const bg = overrides.wallpaper || ((brand.images || []).find((i) => i && i.use === 'background') || {}).file;
  if (bg) want.wallpaper = { rel: bg };
  else notes.push('The kit has no image with use "background": the sign-in background is left as it is.');
  return { want, blockers, warnings, notes, kind };
}

// The families the platform's own font list knows (all Google Fonts). The preference accepts any
// string; a family outside this list is kept but nothing guarantees it can be loaded.
const PLATFORM_FONTS = ['Roboto', 'Open Sans', 'Montserrat', 'Lato', 'Noto Sans', 'PT Sans', 'Source Sans Pro', 'Ubuntu',
  'Raleway', 'Poppins', 'Playfair Display', 'Merriweather', 'Oswald', 'Nunito', 'Inter', 'Montserrat Alternates', 'Dosis',
  'Lora', 'Arimo'];

function fontCheck(font) {
  const fam = String(font.family || '').trim();
  if (PLATFORM_FONTS.some((f) => f.toLowerCase() === fam.toLowerCase())) return null;
  return `"${fam}" is not in the platform's font list (${PLATFORM_FONTS.join(', ')}). It is saved as written, but nothing guarantees `
    + 'it can be loaded. If the brand font is not there, set the closest one in brand.json "appearance.fontFamily".';
}

// ─── plan ───────────────────────────────────────────────────────────────────

async function resolveTarget(client, ws) {
  if (!ws) return { kind: 'account' };
  if (!WS_RE.test(ws)) throw new UsageError('Invalid --workspace: use the workspaceCode (letters, digits, - and _).');
  const w = await findWorkspace(client, ws);
  return { kind: 'workspace', id: String(w._id), code: ws };
}

const KEY_PATH = (target, key) => (target.kind === 'account' ? `general.appearance.${key}` : key);

async function cmdPlan(client, flags, ctx) {
  const { rootDir, domain } = ctx;
  if (!fs.existsSync(path.join(assetsDir(rootDir, domain), 'brand.json'))) {
    return {
      blockers: ['There is no brand kit: accounts/<domain>/assets/brand.json is missing.'],
      nextStep: 'Build the kit first with the prolibu-brand-assets skill (scan the website or read the brand manual, agree on logo and colors with the user). Then run plan again.',
    };
  }
  const { leaves } = await requireAdmin(client);
  const target = await resolveTarget(client, flags.workspace);
  const kit = desiredFromKit(rootDir, domain, flags.workspace);
  const current = await readTarget(client, target);
  const blockers = [...kit.blockers];
  const warnings = [...kit.warnings];
  const outDir = path.join(preparedDir(rootDir, domain), target.kind === 'account' ? 'account' : `workspace-${target.code}`);
  fs.mkdirSync(outDir, { recursive: true });

  const changes = [];
  const prepared = {};
  const iconBlocked = target.kind === 'account' ? faviconBlockedByUploadRules(current.raw) : null;
  for (const key of target.kind === 'account' ? ACCOUNT_KEYS : WORKSPACE_KEYS) {
    const want = kit.want[key];
    if (want === undefined) continue;
    if (key === 'favicon' && iconBlocked) { warnings.push(iconBlocked); continue; }
    if (FILE_KEYS.includes(key)) {
      try {
        const source = { rel: want.rel, full: kitFile(rootDir, domain, want.rel) };
        const info = await prepare(key, source, outDir, ctx.raster, warnings);
        const cur = current.files[key];
        if (cur && cur.sha256 && cur.sha256 === info.sha256) continue;
        prepared[key] = { ...info, file: path.relative(rootDir, info.file) };
        changes.push({ key: KEY_PATH(target, key), before: cur ? { id: cur._id, filePath: cur.filePath } : null, after: { file: prepared[key].file, from: info.from, size: `${info.width}x${info.height}`, bytes: info.bytes } });
      } catch (err) {
        if (err instanceof Blocked) blockers.push(err.message);
        else blockers.push(`${key}: ${err.message}`);
      }
    } else {
      const before = current.values[key];
      if (String(before || '').toLowerCase() === String(want).toLowerCase()) continue;
      changes.push({ key: KEY_PATH(target, key), before, after: want });
    }
  }

  if (target.kind === 'account') {
    // The shared writer checks the plain values against the live schema (type, length, read-only).
    const plain = Object.fromEntries(changes.filter((c) => !FILE_KEYS.includes(c.key.split('.').pop())).map((c) => [c.key, c.after]));
    blockers.push(...prefs.checkChanges(leaves, current.raw, plain).blockers);
    for (const key of FILE_KEYS) if (prepared[key] && prefs.refusal(`general.appearance.${key}`, leaves)) blockers.push(prefs.refusal(`general.appearance.${key}`, leaves));
  }
  const snapshot = { values: current.values, faviconVersion: current.faviconVersion || null };
  const version = stableHash({ snapshot, changes, prepared: Object.fromEntries(Object.entries(prepared).map(([k, v]) => [k, v.sha256])) });
  const stamp = (ctx.now ? ctx.now() : new Date()).toISOString();
  let backupRel = null;
  if (changes.length && !blockers.length) {
    const backup = {
      kind: 'prolibu-account-branding-backup',
      domain,
      target: target.kind === 'account' ? { kind: 'account' } : { kind: 'workspace', id: target.id, code: target.code },
      takenAt: stamp,
      values: current.values,
      files: current.files,
      faviconVersion: current.faviconVersion || null,
    };
    const { domain: _d, takenAt: _t, ...data } = backup;
    backupRel = prefs.writeBackup(rootDir, domain, `appearance-${target.kind === 'account' ? 'account' : `workspace-${target.code}`}`, data, new Date(stamp));
    prefs.writePrivateJson(planFile(rootDir, domain, target.code), { version, createdAt: stamp, target, snapshot, changes, prepared, backup: backupRel });
  }
  const production = isLikelyProduction(domain);
  if (production && changes.length) warnings.unshift(`${domain} looks like a PRODUCTION account: the change is seen at once by every user, on the sign-in page and in e-mails.`);
  return {
    target: target.kind === 'account' ? 'account' : `workspace ${target.code}`,
    production,
    current: current.values,
    changes,
    prepared,
    unchanged: changes.length === 0 && !blockers.length,
    warnings,
    notes: kit.notes,
    blockers,
    backup: backupRel,
    version: changes.length && !blockers.length ? version : null,
    nextStep: blockers.length ? 'Blocked: tell the user why in plain words; nothing was written.'
      : changes.length ? STOP : 'The account already matches the kit. Nothing to apply.',
  };
}

// ─── apply ──────────────────────────────────────────────────────────────────

function loadPlan(rootDir, domain, ws, flags, now) {
  if (!flags.version) throw new UsageError('Missing --version. Run plan first and pass the version it printed.');
  if (!flags.confirmed) throw new UsageError('Refusing to write without --confirmed. Show the plan and wait for an explicit yes.');
  const file = planFile(rootDir, domain, ws);
  if (!fs.existsSync(file)) throw new Blocked('There is no plan to apply. Run plan first.');
  const plan = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (plan.version !== flags.version) throw new Blocked('The version does not match the last plan. Run plan again and show the user the new preview.');
  if (now - Date.parse(plan.createdAt) > PLAN_TTL_MS) throw new Blocked('The plan is older than one hour. Run plan again and show the user the preview.');
  return plan;
}

async function upload(client, ctx, key, info, target) {
  const buf = fs.readFileSync(path.resolve(ctx.rootDir, info.file));
  if (sha256(buf) !== info.sha256) throw new Blocked(`The prepared ${key} file changed since the plan. Run plan again.`);
  const ext = path.extname(info.file);
  const folder = target.kind === 'account' ? 'branding' : `branding/${target.code}`;
  const filePath = `${folder}/${key}-${info.sha256.slice(0, 12)}${ext}`;
  const me = await call(client, 'GET', '/v2/user/me');
  const owner = ((me && me.profile) || me || {})._id;
  const found = await call(client, 'GET', `/v2/file?${qs({ xquery: { $and: [{ createdBy: owner }, { filePath }] }, select: '_id filePath isPublic size sha256', limit: 1 })}`);
  const existing = ((found && found.data) || [])[0];
  if (existing && existing.size === buf.length && existing.isPublic) return { id: String(existing._id), filePath, reused: true };
  if (existing) throw new Blocked(`"${filePath}" already exists with other content or private. Move it to the trash in the app, then apply again.`);
  const form = new FormData();
  form.append('file', new Blob([buf], { type: info.mime }), path.basename(filePath));
  const uploader = createClient({
    domain: client.domain, rootDir: ctx.rootDir, profile: ctx.profile, stderr: ctx.stderr, timeoutMs: UPLOAD_TIMEOUT_MS,
    fetchImpl: (url, init) => ctx.apiFetch(url, { ...init, body: form }),
  });
  const created = await call(uploader, 'POST', `/v2/file?${qs({ filePath, isPublic: true })}`, { confirmed: true });
  const after = await call(client, 'GET', `/v2/file/${created._id}?${qs({ select: '_id filePath isPublic size' })}`);
  const problems = [];
  if (!after.isPublic) problems.push(`${key}: the uploaded file is not public; the sign-in page and e-mails could not show it.`);
  if (after.size !== undefined && after.size !== buf.length) problems.push(`${key}: the stored size differs from the prepared file.`);
  if (problems.length) throw new Error(problems.join(' '));
  return { id: String(after._id), filePath, reused: false };
}

// Account: through the shared preferences writer (only general.appearance.* keys, read back).
// Workspace: a PATCH of color, logo and wallpaper only.
async function writeValues(client, target, patch) {
  if (target.kind === 'account') {
    const body = Object.fromEntries(Object.entries(patch).map(([k, v]) => [`general.appearance.${k}`, v]));
    if (Object.keys(body).some((k) => !ACCOUNT_KEYS.includes(k.slice('general.appearance.'.length)))) throw new Blocked('Only general.appearance keys are written here.');
    return (await prefs.writeAndVerify(client, body)).problems;
  }
  await call(client, 'PATCH', `/v2/workspace/${target.id}`, { data: patch, confirmed: true });
  return [];
}

function readBackProblems(after, patch) {
  const problems = [];
  for (const [k, v] of Object.entries(patch)) {
    const got = after.values[k];
    const same = typeof v === 'string' && HEX_RE.test(v) ? String(got || '').toLowerCase() === v.toLowerCase() : String(got ?? '') === String(v ?? '');
    if (!same) problems.push(`${k} reads back as ${JSON.stringify(got)}, not ${JSON.stringify(v)}.`);
  }
  return problems;
}

async function cmdApply(client, flags, ctx) {
  const { rootDir, domain } = ctx;
  const plan = loadPlan(rootDir, domain, flags.workspace, flags, ctx.now ? ctx.now().getTime() : Date.now());
  await requireAdmin(client);
  const target = plan.target;
  const before = await readTarget(client, target);
  const snapshot = { values: before.values, faviconVersion: before.faviconVersion || null };
  if (stableHash(snapshot) !== stableHash(plan.snapshot)) throw new Blocked('The appearance changed since the plan (someone saved it in the app?). Run plan again and show the user the new preview.');

  const patch = {};
  const uploads = [];
  for (const ch of plan.changes) {
    const key = ch.key.split('.').pop();
    if (!(target.kind === 'account' ? ACCOUNT_KEYS : WORKSPACE_KEYS).includes(key)) throw new Blocked(`The plan asks for "${ch.key}", outside the allowed keys.`);
    if (FILE_KEYS.includes(key)) {
      const up = await upload(client, ctx, key, plan.prepared[key], target);
      uploads.push({ key, ...up });
      patch[key] = up.id;
    } else patch[key] = ch.after;
  }
  const writeProblems = await writeValues(client, target, patch);
  const after = await readTarget(client, target);
  const problems = target.kind === 'account' ? writeProblems : readBackProblems(after, patch);
  if (patch.favicon) {
    if (!after.faviconBaseUrl || !after.faviconVersion || after.faviconVersion === before.faviconVersion) {
      problems.push('The favicon was saved but its icon sizes were not generated (faviconVersion did not change).');
    }
  }
  fs.rmSync(planFile(rootDir, domain, target.code), { force: true });
  return {
    saved: problems.length === 0,
    target: target.kind === 'account' ? 'account' : `workspace ${target.code}`,
    written: Object.keys(patch).map((k) => KEY_PATH(target, k)),
    uploads,
    readBack: after.values,
    faviconGenerated: patch.favicon ? Boolean(after.faviconVersion && after.faviconVersion !== before.faviconVersion) : undefined,
    problems,
    backup: plan.backup,
    undo: `restore --domain ${domain} --backup ${plan.backup}`,
    nextStep: problems.length ? 'Tell the user exactly what did not save; offer the restore.' : 'Tell the user what changed. Ask them to reload the app (and open the sign-in page in a private window) to see it; browsers cache the favicon for a while.',
  };
}

// ─── restore ────────────────────────────────────────────────────────────────

function readBackup(rootDir, domain, file) {
  if (!file) throw new UsageError('Missing --backup <file>.');
  const dir = prefs.backupDir(rootDir, domain);
  const full = path.resolve(rootDir, file);
  const realDir = fs.existsSync(dir) ? fs.realpathSync(dir) : dir;
  if (!fs.existsSync(full)) throw new UsageError(`The backup ${file} does not exist.`);
  const real = fs.realpathSync(full);
  if (path.dirname(real) !== realDir || !BACKUP_NAME.test(path.basename(real))) {
    throw new UsageError('The backup must be an appearance-*.json file in accounts/<domain>/.prolibu-backups/ written by plan.');
  }
  let b;
  try {
    b = JSON.parse(fs.readFileSync(real, 'utf8'));
  } catch {
    throw new UsageError('The backup is not valid JSON.');
  }
  if (!b || b.kind !== 'prolibu-account-branding-backup' || b.domain !== domain || !b.values || typeof b.values !== 'object') {
    throw new UsageError('The file is not a backup of this account written by this skill.');
  }
  const t = b.target || {};
  const kind = t.kind === 'workspace' ? 'workspace' : t.kind === 'account' ? 'account' : null;
  if (!kind || (kind === 'workspace' && (!ID_RE.test(String(t.id)) || !WS_RE.test(String(t.code))))) throw new UsageError('The backup target is not valid.');
  const allowed = kind === 'account' ? ACCOUNT_KEYS : WORKSPACE_KEYS;
  const outside = Object.keys(b.values).filter((k) => !allowed.includes(k));
  if (outside.length) throw new Blocked(`The backup holds ${outside.join(', ')}: outside the allowed appearance keys. Nothing was written.`);
  for (const [k, v] of Object.entries(b.values)) {
    if (v === null) {
      if (k === 'fontFamily') throw new Blocked('The backup has no font; the platform requires one.');
      continue;
    }
    if (FILE_KEYS.includes(k) && !ID_RE.test(String(v))) throw new Blocked(`The backup value of ${k} is not a file id.`);
    if ((k === 'primaryColor' || k === 'color') && (typeof v !== 'string' || v.length > 20 || !/^#[0-9a-f]{3,8}\s*$/i.test(v))) throw new Blocked(`The backup value of ${k} is not a hex color.`);
    if (k === 'fontFamily' && (typeof v !== 'string' || v.length > 100 || /[;{}<>()"'\\]/.test(v))) throw new Blocked('The backup font is not a plain family name.');
  }
  return { backup: b, target: kind === 'account' ? { kind } : { kind, id: String(t.id), code: String(t.code) }, rel: path.relative(rootDir, real) };
}

async function cmdRestore(client, flags, ctx) {
  const { rootDir, domain } = ctx;
  const { backup, target, rel } = readBackup(rootDir, domain, flags.backup);
  await requireAdmin(client);
  const current = await readTarget(client, target);
  const patch = {};
  const changes = [];
  const blockers = [];
  for (const [k, v] of Object.entries(backup.values)) {
    if (String(current.values[k] ?? '') === String(v ?? '')) continue;
    if (FILE_KEYS.includes(k) && v) {
      const res = await client.request('GET', `/v2/file/${v}?${qs({ select: '_id isPublic trashedAt filePath' })}`);
      if (!res.ok || !res.body || String(res.body._id) !== String(v)) {
        blockers.push(`The previous ${k} file (${v}) no longer exists. Restore it from the Cloud Drive trash with prolibu-files, then run restore again.`);
        continue;
      }
    }
    patch[k] = v;
    changes.push({ key: KEY_PATH(target, k), before: current.values[k], after: v });
  }
  const version = stableHash({ current: current.values, patch });
  if (!flags.confirmed) {
    return {
      target: target.kind === 'account' ? 'account' : `workspace ${target.code}`,
      backup: rel,
      takenAt: backup.takenAt,
      changes,
      blockers,
      version: changes.length && !blockers.length ? version : null,
      nextStep: blockers.length ? 'Blocked: tell the user why; nothing was written.' : changes.length ? STOP : 'The account already matches the backup. Nothing to restore.',
    };
  }
  if (!flags.version) throw new UsageError('Missing --version. Run restore without --confirmed first and pass the version it printed.');
  if (flags.version !== version) throw new Blocked('The appearance changed since the restore preview. Preview again.');
  if (blockers.length) throw new Blocked(blockers.join(' '));
  if (!changes.length) return { saved: true, unchanged: true, problems: [] };
  const writeProblems = await writeValues(client, target, patch);
  const after = await readTarget(client, target);
  const problems = target.kind === 'account' ? writeProblems : readBackProblems(after, patch);
  if (target.kind === 'account' && patch.favicon && backup.faviconVersion && after.faviconVersion !== backup.faviconVersion) {
    problems.push('The favicon id is back but its icon sizes do not match the backup (faviconVersion differs).');
  }
  return { saved: problems.length === 0, restored: Object.keys(patch).map((k) => KEY_PATH(target, k)), readBack: after.values, problems };
}

// ─── show ───────────────────────────────────────────────────────────────────

async function cmdShow(client, flags) {
  await requireAdmin(client);
  const target = await resolveTarget(client, flags.workspace);
  const current = await readTarget(client, target);
  return { target: target.kind === 'account' ? 'account' : `workspace ${target.code}`, values: current.values, files: current.files, faviconGenerated: target.kind === 'account' ? Boolean(current.faviconBaseUrl) : undefined };
}

// ─── CLI ────────────────────────────────────────────────────────────────────

function parseCli(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length || String(argv[i + 1]).startsWith('--')) throw new UsageError(`Missing value for ${arg}.`);
      i += 1;
      return argv[i];
    };
    if (arg === '--confirmed') flags.confirmed = true;
    else if (arg === '--domain') flags.domain = next();
    else if (arg === '--workspace') flags.workspace = next();
    else if (arg === '--version') flags.version = next();
    else if (arg === '--backup') flags.backup = next();
    else if (arg === '--profile') flags.profile = next();
    else if (arg.startsWith('--')) throw new UsageError(`Unknown option ${arg}.`);
    else positional.push(arg);
  }
  return { command: positional[0], flags };
}

const COMMANDS = { show: cmdShow, plan: cmdPlan, apply: cmdApply, restore: cmdRestore };
const USAGE = 'Usage: branding.js <show|plan|apply|restore> --domain <domain> [--workspace <code>] [--version <v> --confirmed] [--backup <file>]';

async function main(argv, opts = {}) {
  const rootDir = opts.rootDir || DEFAULT_ROOT;
  const stdout = opts.stdout || process.stdout;
  const stderr = opts.stderr || process.stderr;
  let client;
  const hide = (text) => (client ? client.redact(text) : String(text));
  try {
    const { command, flags } = parseCli(argv);
    const handler = COMMANDS[command];
    if (!handler || !flags.domain) throw new UsageError(USAGE);
    if (command === 'restore' && flags.workspace) throw new UsageError('restore takes the target from the backup; do not pass --workspace.');
    client = createClient({ domain: flags.domain, rootDir, profile: flags.profile, fetchImpl: opts.fetchImpl, stderr });
    const ctx = {
      rootDir,
      domain: flags.domain,
      profile: flags.profile,
      stderr,
      now: opts.now,
      apiFetch: opts.fetchImpl || globalThis.fetch,
      raster: opts.raster || chromeRaster,
    };
    const result = await handler(client, flags, ctx);
    stdout.write(`${hide(JSON.stringify(result, null, 2))}\n`);
    if ((command === 'apply' || (command === 'restore' && flags.confirmed)) && result.saved === false) return 1;
    return result.blockers && result.blockers.length ? BLOCKED : 0;
  } catch (err) {
    if (err instanceof UsageError) {
      stderr.write(`${hide(err.message)}\n`);
      return 2;
    }
    if (err instanceof Blocked) {
      stderr.write(`BLOCKED: ${hide(err.message)}\n`);
      return BLOCKED;
    }
    stderr.write(`Request failed: ${hide(err && err.message)}\n`);
    return 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}

module.exports = { main, sniffMime, svgSize, contrastWithWhite, desiredFromKit, fontCheck, ACCOUNT_KEYS, WORKSPACE_KEYS, LOGO_HEIGHT_PX, PLATFORM_FONTS };
