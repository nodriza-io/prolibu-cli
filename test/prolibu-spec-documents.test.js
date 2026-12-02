/* global describe, test, expect, beforeEach, afterEach */
const fs = require('fs');
const os = require('os');
const path = require('path');
const doc = require('../.claude/skills/prolibu-spec-documents/scripts/doc');

const D = 'dev99.example.com';
const SKILL = path.join(__dirname, '..', '.claude', 'skills', 'prolibu-spec-documents');

let rootDir;
let out;
let err;
let printed;

const fakePdf = (pages) => Buffer.from(`%PDF-1.4\n${'<< /Type /Page /Parent 1 0 R >>\n'.repeat(pages)}<< /Type /Pages /Count ${pages} >>\n%%EOF`, 'latin1');

const run = (argv, opts = {}) => doc.main(argv, {
  rootDir,
  stdout: { write: (s) => { out += s; } },
  stderr: { write: (s) => { err += s; } },
  ...opts,
});
const json = () => JSON.parse(out);
const docFile = (slug) => path.join(rootDir, 'accounts', D, 'docs', slug, `${slug}.html`);

// A finished specification: what a good run leaves after editing the template.
const finished = ({ status = 'Borrador', label = 'Documento interno', body = '' } = {}) => `<!doctype html>
<html><head><title>Flujo comercial</title><style>@page { @bottom-center { content: "${label.toUpperCase()}"; } }</style></head>
<body class="cliente espec web">
<header class="portada"><div class="portada-top"><div class="eyebrow">${label}</div></div>
<div class="ficha"><div><span>Estado</span><strong>${status}</strong></div></div></header>
<h2 class="seccion"><span class="num">01</span>Alcance</h2><p>Este documento define el flujo comercial.</p>
<h2 class="seccion"><span class="num">02</span>Estados</h2><p>Propuesta enviada, En espera, Aprobado y Negado.</p>
<h2 class="seccion"><span class="num">03</span>Pendientes</h2><table><tr><td>D-01</td><td>Sección 02</td></tr></table>
${body}
</body></html>`;

const write = (slug, html) => {
  fs.mkdirSync(path.join(path.dirname(docFile(slug)), 'assets', 'fonts'), { recursive: true });
  fs.writeFileSync(docFile(slug), html);
};
const rules = (html) => doc.checkHtml(html).findings.map((f) => f.rule);

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-documents-'));
  out = '';
  err = '';
  printed = [];
});

afterEach(() => { fs.rmSync(rootDir, { recursive: true, force: true }); });

describe('new', () => {
  test('copies the template and the assets under accounts/<domain>/docs/<slug>/', async () => {
    expect(await run(['new', 'spec', D, 'flujo-crm'])).toBe(0);
    expect(json().created).toBe(`accounts/${D}/docs/flujo-crm/flujo-crm.html`);
    expect(fs.readFileSync(docFile('flujo-crm'), 'utf8')).toBe(fs.readFileSync(path.join(SKILL, 'templates', 'spec.html'), 'utf8'));
    for (const f of ['prolibu-web.css', 'fragmentos.svg', 'fonts/Geist-Regular.woff2']) {
      expect(fs.existsSync(path.join(rootDir, 'accounts', D, 'docs', 'flujo-crm', 'assets', f))).toBe(true);
    }
  });

  test('never overwrites a document', async () => {
    expect(await run(['new', 'client', D, 'acta'])).toBe(0);
    fs.writeFileSync(docFile('acta'), 'edited');
    out = '';
    expect(await run(['new', 'spec', D, 'acta'])).toBe(3);
    expect(fs.readFileSync(docFile('acta'), 'utf8')).toBe('edited');
  });

  test('refuses bad templates, domains and names without writing', async () => {
    for (const argv of [['new', 'letter', D, 'x'], ['new', 'spec', 'localhost', 'x'], ['new', 'spec', D, '../x'],
      ['new', 'spec', D, 'Con Espacios'], ['new', 'spec', D], ['check', D, 'x', '--pages', '2'], ['new', 'spec', D, 'x', '--force']]) {
      expect(await run(argv)).toBe(2);
    }
    expect(fs.existsSync(path.join(rootDir, 'accounts'))).toBe(false);
  });
});

describe('check', () => {
  test('a fresh template is not deliverable', async () => {
    await run(['new', 'spec', D, 'nuevo']);
    out = '';
    expect(await run(['check', D, 'nuevo'])).toBe(3);
    expect(json().findings.filter((f) => f.rule === 'placeholder').length).toBeGreaterThan(5);
  });

  test('every template placeholder is caught in both templates', () => {
    const both = ['spec.html', 'client.html'].map((t) => doc.visibleText(fs.readFileSync(path.join(SKILL, 'templates', t), 'utf8'))).join(' ');
    for (const p of doc.PLACEHOLDERS) expect(both).toContain(p);
  });

  test('a finished document passes', async () => {
    write('ok', finished());
    expect(await run(['check', D, 'ok'])).toBe(0);
    expect(json()).toMatchObject({ ok: true, findings: [] });
  });

  test('flags references to the platform code, not product words', () => {
    expect(rules(finished({ body: '<p>Visto en el código de skem, rama feat/sync-fixes, commit 1a2b3c4.</p>' })))
      .toEqual(expect.arrayContaining(['code-reference']));
    expect(doc.checkHtml(finished({ body: '<p>Lo hace Prolibu. Requiere Script. Por validar.</p>' })).ok).toBe(true);
    expect(rules(finished({ body: '<p>Ver app/lib/stage/rules.js</p>' }))).toContain('code-reference');
  });

  test('flags ids, keys and personal e-mails, but not example or support addresses', () => {
    expect(rules(finished({ body: `<p>Etapa ${'c'.repeat(24)}</p>` }))).toContain('secret');
    expect(rules(finished({ body: `<p>api key: ${'k'.repeat(32)}</p>` }))).toContain('secret');
    expect(rules(finished({ body: `<p>Escribir a ${['ana.perez', 'cliente.co'].join('@')}</p>` }))).toContain('personal-data');
    expect(doc.checkHtml(finished({ body: '<p>Soporte: help@prolibu.com o qa@example.com</p>' })).ok).toBe(true);
  });

  test('ignores comments and CSS rules, but reads what CSS prints (running header and footer)', () => {
    expect(doc.checkHtml(finished({ body: '<!-- skem commit abc NOMBRE CORTO --><style>.skem { color: red } /* content: "skem" */</style>' })).ok).toBe(true);
    expect(rules(finished({ body: '<style>@page { @top-right { content: "NOMBRE CORTO"; } }</style>' }))).toContain('placeholder');
  });

  test('section references must point at a section that exists, and numbering has no gaps', () => {
    expect(rules(finished({ body: '<p>Bloquea: Secciones 02 y 07</p>' }))).toContain('section-reference');
    expect(rules(finished({ body: '<p>Ver Sección 03</p>' }))).not.toContain('section-reference');
    const gap = finished().replace('<span class="num">03</span>', '<span class="num">04</span>');
    expect(rules(gap)).toContain('numbering');
  });

  test('the status and the internal or confidential label must agree', () => {
    expect(rules(finished({ status: 'Propuesto', label: 'Documento interno' }))).toContain('status-label');
    expect(doc.checkHtml(finished({ status: 'Propuesto', label: 'Documento confidencial' })).ok).toBe(true);
    expect(rules(finished({ status: 'Borrador', label: 'Documento confidencial' }))).toContain('status-label');
    // The footer alone still saying internal is caught too.
    const footerOnly = finished({ status: 'Aprobado', label: 'Documento confidencial' }).replace('DOCUMENTO CONFIDENCIAL', 'DOCUMENTO INTERNO');
    expect(rules(footerOnly)).toContain('status-label');
  });

  test('a specification has no summary block', () => {
    expect(rules(finished({ body: '<section class="resumen"><h2>En resumen</h2></section>' }))).toContain('summary-block');
  });
});

describe('render', () => {
  const print = (pages) => (chrome, html, pdf) => { printed.push({ chrome, html, pdf }); fs.writeFileSync(pdf, fakePdf(pages)); };
  const previews = (pdf, dir) => { fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, 'p-1.png'); fs.writeFileSync(f, ''); return [f]; };

  test('prints the HTML next to its assets and reports pages, previews and the check', async () => {
    write('ok', finished());
    expect(await run(['render', D, 'ok', '--pages', '3'], { chromePath: '/fake/chrome', print: print(3), previews })).toBe(0);
    expect(printed).toEqual([{ chrome: '/fake/chrome', html: docFile('ok'), pdf: path.join(path.dirname(docFile('ok')), 'ok.pdf') }]);
    expect(json()).toMatchObject({ pdf: `accounts/${D}/docs/ok/ok.pdf`, pages: 3, warnings: [], check: { ok: true } });
    expect(json().previews).toEqual([`accounts/${D}/docs/ok/previews/p-1.png`]);
    expect(json().nextStep).toMatch(/every preview/);
  });

  test('warns when the page count differs and when check finds problems', async () => {
    write('mal', finished({ body: '<p>NOMBRE CORTO</p>' }));
    expect(await run(['render', D, 'mal', '--pages', '2'], { chromePath: '/fake/chrome', print: print(4), previews })).toBe(0);
    expect(json().warnings).toEqual([expect.stringMatching(/Expected 2 page\(s\), got 4/), expect.stringMatching(/check found 1 problem/)]);
  });

  test('refuses without Chrome or without assets, and fails when no PDF comes out', async () => {
    write('ok', finished());
    expect(await run(['render', D, 'ok'], { chromePath: null, print: print(1), previews })).toBe(2);
    expect(err).toMatch(/Chrome was not found/);
    fs.rmSync(path.join(path.dirname(docFile('ok')), 'assets'), { recursive: true });
    expect(await run(['render', D, 'ok'], { chromePath: '/fake/chrome', print: print(1), previews })).toBe(2);
    write('vacio', finished());
    expect(await run(['render', D, 'vacio'], { chromePath: '/fake/chrome', print: () => {}, previews })).toBe(1);
    expect(err).toMatch(/Chrome did not write the PDF/);
    expect(printed).toEqual([]);
  });

  test('counts the pages Chrome writes', () => {
    expect(doc.pdfPages(fakePdf(12))).toBe(12);
    expect(doc.pdfPages(Buffer.from('not a pdf'))).toBeNull();
  });
});
