#!/usr/bin/env node
'use strict';

// Branded PDF documents written as HTML and printed with headless Chrome.
//
//   doc.js templates
//   doc.js new    <template> <domain> <slug>          accounts/<domain>/docs/<slug>/<slug>.html + assets/ (never overwrites)
//   doc.js check  <domain> <slug>                     what must not reach the reader (exit 3 when something is found)
//   doc.js render <domain> <slug> [--pages n]         <slug>.pdf, page count, previews/ (needs pdftoppm), and the check
//
// Nothing here talks to the account: it only reads and writes files under accounts/<domain>/docs/.
// Output is JSON. Exit codes: 0 ok, 1 failed (Chrome), 2 usage error (nothing written),
// 3 blocked (nothing written, or check found problems).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const SKILL_DIR = path.join(__dirname, '..');
const DEFAULT_ROOT = path.resolve(SKILL_DIR, '..', '..', '..');
const TEMPLATES = { spec: 'spec.html', client: 'client.html' };
const DOMAIN_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const CHROME_PATHS = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].filter(Boolean);

// Text left from the templates. Any of these in a delivered document is an unfinished part.
const PLACEHOLDERS = [
  'TÍTULO DE LA ESPECIFICACIÓN', 'TÍTULO DEL DOCUMENTO', 'NOMBRE CORTO', 'NOMBRE DEL FLUJO',
  'Tema que cubre el documento', 'Qué se va a construir o configurar', 'Razón y límite.', 'Qué lo inicia',
  'Acción y condición.', 'Transformación, valor por defecto', 'Objeto.stage', 'Objeto.customFields.campo',
  'Qué exige, qué dispara', '¿Pregunta concreta', 'Propuesta y su razón.', 'Datos de ejemplo y qué se hace',
  'Resultado que se puede comprobar', 'Una o dos frases: de qué trata', 'Contexto y cómo leer el documento',
  'Lo que planteó el cliente, fiel', 'Respuesta directa y solución propuesta', 'Entrega concreta.',
  'Lo que queda por fuera.', 'Acción concreta.', 'Decisión uno · decisión dos', 'Sección, regla o «no bloquea»',
];

// The reader gets the product's behavior, never where it was read in the platform's code.
const CODE_REFERENCES = [
  { re: /\bskem\b/i, text: 'skem' },
  { re: /\bcommits?\b/i, text: 'commit' },
  { re: /\b(feat|fix|chore)\/[\w.-]+/i, text: 'branch name' },
  { re: /visto en (el )?c[oó]digo|le[ií]do en (el )?c[oó]digo|seen in (the )?code/i, text: 'seen in the code' },
  { re: /\b(app|lib|migrations)\/[\w./-]+\.js\b/i, text: 'source file path' },
];

const SECRETS = [
  { re: /\b[a-f0-9]{24}\b/i, text: 'record id' },
  { re: /Bearer\s+[A-Za-z0-9._-]{20,}/, text: 'bearer token' },
  { re: /api[_ -]?key\s*[:=]\s*\S{16,}/i, text: 'API key value' },
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, text: 'private key' },
];
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}/g;
const ALLOWED_EMAIL_RE = /@((help|support)\.)?prolibu\.com$|@([a-z0-9-]+\.)*example\.(com|org|net)$/i;

class UsageError extends Error {
  constructor(message) { super(message); this.name = 'UsageError'; }
}
class BlockedError extends Error {
  constructor(message) { super(message); this.name = 'BlockedError'; }
}

function parseCli(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--pages') {
      if (i + 1 >= argv.length) throw new UsageError('Missing value for --pages.');
      i += 1;
      if (!/^\d{1,3}$/.test(argv[i]) || Number(argv[i]) < 1) throw new UsageError('--pages is a whole number from 1.');
      flags.pages = Number(argv[i]);
    } else if (arg.startsWith('--')) throw new UsageError(`Unknown option ${arg}.`);
    else positional.push(arg);
  }
  return { command: positional[0], rest: positional.slice(1), flags };
}

function assertDomain(domain) {
  if (!DOMAIN_RE.test(String(domain || ''))) throw new UsageError(`'${domain}' is not a domain like example.prolibu.com.`);
}

function assertSlug(slug) {
  if (!SLUG_RE.test(String(slug || ''))) throw new UsageError(`'${slug}' is not a valid document name: lowercase letters, digits and dashes, like flujo-crm.`);
}

function docDir(rootDir, domain, slug) {
  assertDomain(domain);
  assertSlug(slug);
  return path.join(rootDir, 'accounts', domain, 'docs', slug);
}

function rel(rootDir, file) {
  return path.relative(rootDir, file).split(path.sep).join('/');
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dst);
    else fs.copyFileSync(src, dst);
  }
}

function cmdNew(rootDir, [template, domain, slug]) {
  if (!Object.prototype.hasOwnProperty.call(TEMPLATES, template || '')) {
    throw new UsageError(`Template must be one of: ${Object.keys(TEMPLATES).join(', ')}.`);
  }
  const dir = docDir(rootDir, domain, slug);
  const html = path.join(dir, `${slug}.html`);
  if (fs.existsSync(html)) throw new BlockedError(`${rel(rootDir, html)} already exists; edit it, or pick another name.`);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(SKILL_DIR, 'templates', TEMPLATES[template]), html);
  copyDir(path.join(SKILL_DIR, 'assets'), path.join(dir, 'assets'));
  return {
    created: rel(rootDir, html),
    assets: rel(rootDir, path.join(dir, 'assets')),
    nextStep: 'Write the approved outline into the HTML (keep only the blocks it needs, renumber), then run check and render.',
  };
}

// Visible text of the page: comments, <style> and tags removed, entities for the few that matter.
// CSS `content: "…"` strings are kept: they print (the running header and footer come from @page).
function visibleText(html) {
  const noComments = String(html).replace(/<!--[\s\S]*?-->/g, ' ');
  const printed = [...noComments.matchAll(/<style[\s\S]*?<\/style>/gi)]
    .flatMap((m) => [...m[0].replace(/\/\*[\s\S]*?\*\//g, ' ').matchAll(/content:\s*"([^"]*)"/g)].map((c) => c[1]));
  return [noComments, ...printed].join(' ')
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
}

function snippet(text, index, length) {
  return text.slice(Math.max(0, index - 40), index + length + 40).trim();
}

function checkHtml(html) {
  const findings = [];
  const text = visibleText(html);
  const add = (rule, message, at = -1, len = 0) => findings.push({ rule, message, ...(at >= 0 ? { near: snippet(text, at, len) } : {}) });

  for (const p of PLACEHOLDERS) {
    const at = text.indexOf(p);
    if (at >= 0) add('placeholder', `Template text left: «${p}».`, at, p.length);
  }
  for (const { re, text: what } of CODE_REFERENCES) {
    const m = re.exec(text);
    if (m) add('code-reference', `Mentions the platform's code (${what}). Say what Prolibu does or what must be configured or built instead.`, m.index, m[0].length);
  }
  for (const { re, text: what } of SECRETS) {
    const m = re.exec(text);
    if (m) add('secret', `Looks like a ${what}. Documents never carry ids, keys or tokens.`, m.index, m[0].length);
  }
  for (const m of text.matchAll(EMAIL_RE)) {
    if (!ALLOWED_EMAIL_RE.test(m[0])) add('personal-data', 'Contains an e-mail address. Name people by role.', m.index, m[0].length);
  }

  // "Sección 07" and "Secciones 06 y 07" must point at a numbered section that exists.
  const sections = new Set([...String(html).matchAll(/<span class="num">(\d{2})<\/span>/g)].map((m) => m[1]));
  if (sections.size) {
    for (const m of text.matchAll(/Secci[oó]n(?:es)?\s+((?:\d{2})(?:\s*(?:,|y|e)\s*\d{2})*)/gi)) {
      for (const n of m[1].match(/\d{2}/g)) {
        if (!sections.has(n)) add('section-reference', `«${m[0]}» points at section ${n}, which does not exist (renumber after removing a section).`, m.index, m[0].length);
      }
    }
    const nums = [...sections].map(Number).sort((a, b) => a - b);
    nums.forEach((n, i) => { if (n !== i + 1) add('numbering', `Sections are not numbered 01, 02, 03… in order (found ${String(n).padStart(2, '0')} at position ${i + 1}).`); });
  }

  // The status in the facts card and the internal/confidential label must agree.
  const status = (/<span>Estado<\/span>\s*<strong>([^<]+)<\/strong>/i.exec(html) || [])[1];
  const internal = /documento interno/i.test(text) || /DOCUMENTO INTERNO/.test(html);
  if (status && /propuesto|aprobado/i.test(status) && internal) {
    add('status-label', `Status is «${status.trim()}» but the document still says «Documento interno»: switch the cover label and @bottom-center to «Documento confidencial».`);
  }
  if (status && /borrador/i.test(status) && !internal && /class="[^"]*\bespec\b/.test(html)) {
    add('status-label', 'Status is «Borrador» but the specification is not labelled «Documento interno».');
  }
  if (/class="[^"]*\bespec\b/.test(html) && /<section class="resumen">/.test(html)) {
    add('summary-block', 'Specifications start at «01 Alcance»: remove the summary block after the cover.');
  }
  return { ok: findings.length === 0, findings };
}

function findHtml(rootDir, domain, slug) {
  const dir = docDir(rootDir, domain, slug);
  const html = path.join(dir, `${slug}.html`);
  if (!fs.existsSync(html)) throw new UsageError(`No ${rel(rootDir, html)}. Create it with: doc.js new <template> ${domain} ${slug}`);
  return { dir, html };
}

function cmdCheck(rootDir, [domain, slug]) {
  const { html } = findHtml(rootDir, domain, slug);
  return { file: rel(rootDir, html), ...checkHtml(fs.readFileSync(html, 'utf8')) };
}

function findChrome(exists = fs.existsSync) {
  return CHROME_PATHS.find((p) => exists(p)) || null;
}

function hasCommand(cmd) {
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' });
  return r.status === 0;
}

// Counts page objects in the PDF Chrome writes (they are not compressed).
function pdfPages(buf) {
  return (buf.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) || []).length || null;
}

// Prints with the page's own @page rules (size, margins, running header and footer).
// A fresh profile on every run: with a shared one Chrome reuses cached CSS and SVG.
function printWithChrome(chrome, htmlFile, pdfFile) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-doc-chrome-'));
  try {
    execFileSync(chrome, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--no-pdf-header-footer',
      '--allow-file-access-from-files', `--user-data-dir=${profile}`, '--virtual-time-budget=3000',
      `--print-to-pdf=${pdfFile}`, `file://${htmlFile}`,
    ], { stdio: 'ignore', timeout: 90000 });
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

function makePreviews(pdfFile, outDir) {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  execFileSync('pdftoppm', ['-png', '-r', '70', pdfFile, path.join(outDir, 'p')], { stdio: 'ignore', timeout: 90000 });
  return fs.readdirSync(outDir).filter((f) => f.endsWith('.png')).sort().map((f) => path.join(outDir, f));
}

async function cmdRender(ctx, [domain, slug], flags) {
  const { rootDir } = ctx;
  const { dir, html } = findHtml(rootDir, domain, slug);
  if (!fs.existsSync(path.join(dir, 'assets', 'fonts'))) {
    throw new UsageError(`No assets/ next to ${rel(rootDir, html)}: fonts and logos would be missing. Create documents with doc.js new.`);
  }
  const chrome = ctx.chromePath === undefined ? findChrome() : ctx.chromePath;
  if (!chrome) throw new UsageError('Google Chrome was not found. Install it or set CHROME_PATH.');
  const pdf = path.join(dir, `${slug}.pdf`);
  (ctx.print || printWithChrome)(chrome, html, pdf);
  if (!fs.existsSync(pdf)) throw new Error('Chrome did not write the PDF.');

  const warnings = [];
  const pages = pdfPages(fs.readFileSync(pdf));
  if (flags.pages && pages !== flags.pages) warnings.push(`Expected ${flags.pages} page(s), got ${pages}.`);

  let previews = [];
  const canPreview = ctx.previews ? true : hasCommand('pdftoppm');
  if (canPreview) previews = (ctx.previews || makePreviews)(pdf, path.join(dir, 'previews')).map((f) => rel(rootDir, f));
  else warnings.push('pdftoppm (poppler) is not installed: no previews. Open the PDF and look at every page before delivering.');

  const check = checkHtml(fs.readFileSync(html, 'utf8'));
  if (!check.ok) warnings.push(`check found ${check.findings.length} problem(s): fix them before delivering.`);
  return {
    pdf: rel(rootDir, pdf),
    pages,
    previews,
    check,
    warnings,
    nextStep: 'Open the cover and every preview with your image reader (cut text, a heading alone at the bottom of a page, '
      + 'a missing footer) and fix what check reports. Only then give the user the PDF path.',
  };
}

const USAGE = 'Usage: doc.js templates | new <spec|client> <domain> <slug> | check <domain> <slug> | render <domain> <slug> [--pages n]';

async function main(argv, opts = {}) {
  const rootDir = opts.rootDir || DEFAULT_ROOT;
  const stdout = opts.stdout || process.stdout;
  const stderr = opts.stderr || process.stderr;
  const print = (r) => stdout.write(`${JSON.stringify(r, null, 2)}\n`);
  try {
    const { command, rest, flags } = parseCli(argv);
    if (flags.pages && command !== 'render') throw new UsageError('--pages applies to render only.');
    if (command === 'templates') {
      print({ templates: { spec: 'internal specification: integration, custom flow or CRM setup', client: 'working document for a client: answers to comments, proposal, scope, minutes' } });
      return 0;
    }
    if (command === 'new' && rest.length === 3) { print(cmdNew(rootDir, rest)); return 0; }
    if (command === 'check' && rest.length === 2) {
      const r = cmdCheck(rootDir, rest);
      print(r);
      return r.ok ? 0 : 3;
    }
    if (command === 'render' && rest.length === 2) {
      print(await cmdRender({ rootDir, chromePath: opts.chromePath, print: opts.print, previews: opts.previews }, rest, flags));
      return 0;
    }
    throw new UsageError(USAGE);
  } catch (err) {
    if (err instanceof UsageError) { stderr.write(`${err.message}\n`); return 2; }
    if (err instanceof BlockedError) { stderr.write(`${err.message}\n`); return 3; }
    stderr.write(`Failed: ${err && err.message ? err.message : err}\n`);
    return 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}

module.exports = {
  main, checkHtml, visibleText, pdfPages, findChrome, PLACEHOLDERS, TEMPLATES, UsageError,
};
