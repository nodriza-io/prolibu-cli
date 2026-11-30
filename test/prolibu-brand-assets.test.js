/* global describe, test, expect, beforeAll, afterAll */
const fs = require('fs');
const os = require('os');
const path = require('path');
const brand = require('../.claude/skills/prolibu-brand-assets/scripts/brand-assets');

const D = 'dev99.example.com';
const HTML = `<!doctype html><html><head><title>Acme Spa</title>
<meta property="og:site_name" content="Acme"><meta property="og:image" content="/img/share.png"><meta name="theme-color" content="#e94e8a">
<link rel="icon" href="/favicon.png"><link rel="apple-touch-icon" sizes="180x180" href="/touch.png">
<link rel="stylesheet" href="/css/main.css"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;700&family=Inter">
<style>:root{--color-primary:#e94e8a;--color-bg:#faf6f0} .btn-primary{background:rgb(233, 78, 138);color:#fff} body{font-family:"Inter",sans-serif;color:#222}</style>
</head><body><header><a href="/"><img src="/img/logo.svg" alt="Acme logo"></a><svg class="brand-mark" viewBox="0 0 10 10"><circle r="5"/></svg><nav><a href="/about">About</a><a href="https://other.example.org/x">Out</a></nav></header>
<main><img src="/img/hero.jpg" alt="Hero"><img src="/img/pixel.gif" alt=""><h1 style="font-family: 'Playfair Display', serif">Hi</h1></main></body></html>`;
const CSS = `@font-face{font-family:"Playfair Display";src:url(/fonts/playfair.woff2) format("woff2"),url(/fonts/playfair.woff);font-weight:400 700}
header .logo{color:#1b2a49} .muted{color:#888888} p{color:#222222;font-family:Inter,Arial} .cta{background:hsl(340 78% 61%)}`;
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

function fakeFetch(url) {
  const u = new URL(url);
  const ok = (body, type) => ({ ok: true, status: 200, url, headers: { get: (k) => (k === 'content-type' ? type : k === 'content-length' ? String(Buffer.byteLength(body)) : null) }, arrayBuffer: async () => Buffer.from(body) });
  if (u.hostname !== 'acme.example') return { ok: false, status: 404, headers: { get: () => null } };
  if (u.pathname === '/') return ok(HTML, 'text/html; charset=utf-8');
  if (u.pathname === '/about') return ok('<html><body><img src="/img/team.jpg" alt="Team"></body></html>', 'text/html');
  if (u.pathname === '/css/main.css') return ok(CSS, 'text/css');
  if (u.pathname === '/img/logo.svg') return ok('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'image/svg+xml');
  if (u.pathname.endsWith('.png') || u.pathname.endsWith('.jpg') || u.pathname.endsWith('.gif')) return ok(PNG, 'image/png');
  if (u.pathname === '/fonts/playfair.woff2') return ok(Buffer.from('wOF2'), 'font/woff2');
  return { ok: false, status: 404, headers: { get: () => null } };
}
const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
const privateLookup = async () => [{ address: '192.168.1.5', family: 4 }];

describe('prolibu-brand-assets script', () => {
  let rootDir;
  let out;
  let err;
  const run = async (argv, opts = {}) => { out = ''; err = ''; const code = await brand.main(argv, { rootDir, fetchImpl: fakeFetch, lookup: publicLookup, chromePath: null, stdout: { write: (t) => { out += t; } }, stderr: { write: (t) => { err += t; } }, ...opts }); return { code, json: out ? JSON.parse(out) : null, err }; };
  const assets = () => path.join(rootDir, 'accounts', D, 'assets');

  beforeAll(() => { rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brand-')); fs.mkdirSync(path.join(rootDir, 'accounts', D), { recursive: true }); });
  afterAll(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  test('extracts brand hints from HTML and CSS', () => {
    const x = brand.extractHtml(HTML, 'https://acme.example/');
    expect(x.title).toBe('Acme Spa');
    expect(x.siteName).toBe('Acme');
    expect(x.themeColor).toBe('#e94e8a');
    expect(x.icons.map((i) => i.url)).toEqual(['https://acme.example/favicon.png', 'https://acme.example/touch.png']);
    expect(x.og).toEqual(['https://acme.example/img/share.png']);
    expect(x.logos.map((l) => l.url)).toEqual(['https://acme.example/img/logo.svg']);
    expect(x.inlineSvgs.length).toBe(1);
    expect(x.images.map((i) => i.url)).toEqual(['https://acme.example/img/hero.jpg', 'https://acme.example/img/pixel.gif']);
    expect(x.stylesheets).toEqual(['https://acme.example/css/main.css']);
    expect(x.googleFonts.length).toBe(1);
    expect(brand.googleFamilies(x.googleFonts[0])).toEqual(['Playfair Display', 'Inter']);
    const c = brand.extractCss(x.styles.join('\n') + CSS);
    expect(c.colors[0].hex).toBe('#e94e8a');
    expect(c.colors[0].names).toContain('--color-primary');
    expect(c.colors.find((k) => k.hex === '#888888').neutral).toBe(true);
    expect(c.colors.find((k) => k.hex === '#e94e8a').neutral).toBe(false);
    expect(c.faces[0]).toMatchObject({ family: 'Playfair Display', urls: ['/fonts/playfair.woff2', '/fonts/playfair.woff'], weight: '400 700' });
    expect(c.families.map((f) => f.family)).toContain('Inter');
    expect(c.families.map((f) => f.family)).not.toContain('sans-serif');
    expect(brand.toHex('hsl(340 78% 61%)')).toMatch(/^#[0-9a-f]{6}$/);
    expect(brand.isPrivateIp('10.0.0.1')).toBe(true);
    expect(brand.isPrivateIp('93.184.216.34')).toBe(false);
  });

  test('init creates the standard folders once', async () => {
    const r = await run(['init', D]);
    expect(r.code).toBe(0);
    expect(r.json.created).toEqual(expect.arrayContaining(['assets/logos/', 'assets/fonts/', 'assets/colors/', 'assets/images/', 'assets/guidelines/', 'assets/brand.json', 'assets/README.md']));
    expect(JSON.parse(fs.readFileSync(path.join(assets(), 'brand.json'), 'utf8')).domain).toBe(D);
    expect((await run(['init', D])).json.created).toEqual([]);
    expect((await run(['init', 'not a domain'])).code).toBe(2);
  });

  test('refuses private networks and non-web URLs before fetching', async () => {
    expect((await run(['scan', D, 'https://intra.example'], { lookup: privateLookup })).code).toBe(2);
    expect((await run(['scan', D, 'ftp://acme.example'])).code).toBe(2);
    expect((await run(['scan', D, 'https://127.0.0.1/'])).code).toBe(2);
    expect(fs.existsSync(path.join(assets(), '_scan', 'scan.json'))).toBe(false);
  });

  test('scans a website into _scan with colors, fonts, logos and images', async () => {
    const r = await run(['scan', D, 'https://acme.example/', '--pages', '2']);
    expect(r.code).toBe(0);
    const s = r.json;
    expect(s.pages).toEqual(['https://acme.example/', 'https://acme.example/about']);
    expect(s.site).toEqual({ title: 'Acme Spa', name: 'Acme', themeColor: '#e94e8a' });
    expect(s.colors[0].hex).toBe('#e94e8a');
    expect(s.fonts.google).toEqual(['Playfair Display', 'Inter']);
    expect(s.fonts.files.length).toBe(1);
    expect(s.fonts.files[0].family).toBe('Playfair Display');
    expect(s.logos.map((l) => l.kind)).toEqual(expect.arrayContaining(['icon', 'logo', 'og-image', 'inline-svg']));
    expect(s.images.map((i) => i.url)).toEqual(['https://acme.example/img/hero.jpg', 'https://acme.example/img/team.jpg']);
    expect(s.rendered).toBe(false);
    expect(s.warnings.join(' ')).toContain('No Chrome found');
    for (const f of [...s.logos, ...s.images, ...s.fonts.files]) expect(fs.existsSync(path.join(rootDir, 'accounts', D, f.file.replace(/^assets\//, 'assets/')))).toBe(true);
    expect(fs.existsSync(path.join(assets(), '_scan', 'scan.json'))).toBe(true);
    expect(fs.readFileSync(path.join(assets(), '_scan', '.gitignore'), 'utf8')).toContain('files/');
  });

  test('merges a rendered pass: computed colors, fonts actually used, loaded images', async () => {
    const render = async () => ({ url: 'https://acme.example/', site: { title: null, name: null, themeColor: null }, colors: { 'rgb(233, 78, 138)': 900, 'rgb(27, 42, 73)': 400, 'rgb(255, 255, 255)': 5000 }, fonts: { 'Playfair Display': 1200, Inter: 3000, 'Times New Roman': 10 }, images: [{ url: 'https://acme.example/img/rendered-hero.jpg', alt: 'R', w: 1200, h: 600, inHeader: false, hint: '' }, { url: 'https://acme.example/img/tiny.png', alt: '', w: 24, h: 24, inHeader: false, hint: '' }, { url: 'https://acme.example/img/logo-rendered.png', alt: 'Acme', w: 300, h: 80, inHeader: true, hint: '' }], svgs: [], icons: [], og: [], css: '.rendered-only{color:#00aa88}', external: ['https://cdn.example/x.css'], google: [], links: [], });
    const r = await run(['scan', D, 'https://acme.example/'], { render });
    expect(r.code).toBe(0);
    expect(r.json.rendered).toBe(true);
    expect(r.json.colors[0].hex).toBe('#e94e8a');
    expect(r.json.colors.find((c) => c.hex === '#ffffff').neutral).toBe(true);
    expect(r.json.colors.some((c) => c.hex === '#00aa88')).toBe(true);
    expect(r.json.fonts.families[0].family).toBe('Inter');
    expect(r.json.fonts.families.map((f) => f.family)).not.toContain('Times New Roman');
    expect(r.json.images.map((i) => i.url)).toContain('https://acme.example/img/rendered-hero.jpg');
    expect(r.json.images.map((i) => i.url)).not.toContain('https://acme.example/img/tiny.png');
    expect(r.json.logos.map((l) => l.url)).toContain('https://acme.example/img/logo-rendered.png');
    expect(r.json.warnings.join(' ')).toContain('cross-origin stylesheet');
    const failing = await run(['scan', D, 'https://acme.example/'], { render: async () => { throw new Error('boom'); } });
    expect(failing.code).toBe(0);
    expect(failing.json.rendered).toBe(false);
    expect(failing.json.warnings.join(' ')).toContain('rendered pass failed: boom');
  });

  test('check reports what is missing, build generates the CSS, then check passes', async () => {
    let r = await run(['check', D]);
    expect(r.code).toBe(1);
    expect(r.json.problems).toEqual(expect.arrayContaining(['No color with role "primary".', 'No logo in brand.json.']));
    expect((await run(['build', D])).code).toBe(2);
    fs.mkdirSync(path.join(assets(), 'logos'), { recursive: true });
    fs.writeFileSync(path.join(assets(), 'logos', 'logo.svg'), '<svg/>');
    fs.writeFileSync(path.join(assets(), 'fonts', 'Playfair-Variable.woff2'), 'wOF2');
    const manifest = { ...JSON.parse(fs.readFileSync(path.join(assets(), 'brand.json'), 'utf8')), name: 'Acme', website: 'https://acme.example',
      colors: [{ name: 'Rosa', hex: '#E94E8A', role: 'primary' }, { name: 'Noche', hex: '#1b2a49', role: 'secondary' }, { name: 'Gold', hex: '#c9a227', role: 'accent' }],
      fonts: [{ family: 'Playfair Display', role: 'heading', files: ['assets/fonts/Playfair-Variable.woff2'], license: 'OFL' }, { family: 'Inter', role: 'body', webfont: 'https://fonts.googleapis.com/css2?family=Inter' }],
      logos: [{ file: 'assets/logos/logo.svg', variant: 'primary', background: 'light', source: 'https://acme.example/img/logo.svg' }],
      images: [{ file: 'assets/images/missing.jpg', use: 'hero' }] };
    fs.writeFileSync(path.join(assets(), 'brand.json'), JSON.stringify(manifest));
    r = await run(['build', D]);
    expect(r.code).toBe(0);
    const css = fs.readFileSync(path.join(assets(), 'colors', 'colors.css'), 'utf8');
    expect(css).toContain('--brand-rosa: #e94e8a; /* primary */');
    expect(css).toContain('--brand-role-secondary: #1b2a49;');
    const cobalt = fs.readFileSync(path.join(assets(), 'colors', 'cobalt.css'), 'utf8');
    expect(cobalt).toContain('--co-color-primary-azul: #e94e8a;');
    expect(cobalt).toContain('--co-semantic-accent: #c9a227;');
    expect(fs.readFileSync(path.join(assets(), 'fonts', 'fonts.css'), 'utf8')).toContain("font-family: 'Playfair Display'");
    r = await run(['check', D]);
    expect(r.code).toBe(1);
    expect(r.json.problems).toEqual(['Image assets/images/missing.jpg is listed but missing.']);
    expect(r.json.warnings.join(' ')).toContain('no license note');
    manifest.images = [];
    fs.writeFileSync(path.join(assets(), 'brand.json'), JSON.stringify(manifest));
    r = await run(['check', D]);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ complete: true, counts: { colors: 3, fonts: 2, logos: 1, images: 0 }, generated: ['colors/colors.css', 'colors/cobalt.css', 'colors/palette.svg', 'brand.tokens.json', 'brand-guidelines.md'] });
    expect(r.json.warnings.join(' ')).toContain('placeholder summary');
    const report = fs.readFileSync(path.join(assets(), 'brand-guidelines.md'), 'utf8');
    expect(report).toContain('# Brand guidelines — Acme');
    expect(report).toContain('| primary | Rosa | `#e94e8a` |');
    expect(report).toContain('![primary](logos/logo.svg)');
    expect(report).toContain('![Palette](colors/palette.svg)');
    expect(fs.readFileSync(path.join(assets(), 'colors', 'palette.svg'), 'utf8')).toContain('fill="#e94e8a"');
    // The narrative survives a rebuild; the generated block is replaced.
    fs.writeFileSync(path.join(assets(), 'brand-guidelines.md'), report.replace("_The agent writes here, in the user's language: what the brand is, where each element came from (website, manual, client), and what is still missing._", 'Acme is a spa brand; colors from the website.'));
    manifest.colors[0].name = 'Rosa Acme';
    fs.writeFileSync(path.join(assets(), 'brand.json'), JSON.stringify(manifest));
    await run(['build', D]);
    const again = fs.readFileSync(path.join(assets(), 'brand-guidelines.md'), 'utf8');
    expect(again).toContain('Acme is a spa brand; colors from the website.');
    expect(again).toContain('| primary | Rosa Acme |');
    expect(again.split('<!-- generated:start').length).toBe(2);
    expect((await run(['check', D])).json.warnings.join(' ')).not.toContain('placeholder summary');
    const tokens = JSON.parse(fs.readFileSync(path.join(assets(), 'brand.tokens.json'), 'utf8'));
    expect(tokens.color.primary).toMatchObject({ $type: 'color', $value: '#e94e8a' });
    expect(tokens.color.palette['rosa-acme'].$value).toBe('#e94e8a');
    expect(tokens.fontFamily.heading.$value[0]).toBe('Playfair Display');
  });

  test('report writes the visual HTML and the PDF, and check tracks it', async () => {
    fs.writeFileSync(path.join(assets(), 'logos', 'logo-dark.svg'), '<svg/>');
    const original = fs.readFileSync(path.join(assets(), 'brand.json'), 'utf8');
    const manifest = JSON.parse(original);
    manifest.logos.push({ file: 'assets/logos/logo-dark.svg', variant: 'dark', background: 'dark' });
    manifest.notes = ['Logo <b>from</b> the site'];
    fs.writeFileSync(path.join(assets(), 'brand.json'), JSON.stringify(manifest));
    await run(['build', D]);
    expect((await run(['check', D])).json.warnings.join(' ')).toContain('PDF report is not generated');
    const calls = [];
    const printPdf = async (root, rel, o) => { calls.push({ root, rel, footer: o.footer }); return Buffer.from('%PDF-1.4 /Type /Page /Type /Page /Type /Pages'); };
    let r = await run(['report', D], { printPdf });
    expect(r.code).toBe(0);
    expect(r.json.written).toEqual(['assets/brand-guidelines.html', 'assets/brand-guidelines.pdf']);
    expect(r.json.pdf).toMatchObject({ file: 'assets/brand-guidelines.pdf', pages: 2 });
    expect(calls[0]).toMatchObject({ root: assets(), rel: 'brand-guidelines.html' });
    expect(calls[0].footer).toContain('Acme');
    expect(r.json.checklist.find((c) => c.label === 'Logo for dark backgrounds').ok).toBe(true);
    expect(r.json.checklist.find((c) => c.label === 'Brand manual').ok).toBe(false);
    expect(r.json.narrative.find((s) => s.title === 'Summary').written).toBe(true);
    const html = fs.readFileSync(path.join(assets(), 'brand-guidelines.html'), 'utf8');
    expect(html).toContain('<h1 class="cover-title">Acme</h1>');
    expect(html).toContain('src="logos/logo-dark.svg"');
    expect(html).toContain('data-bg="dark"');
    expect(html).toContain('background:#e94e8a');
    expect(html).toContain('Acme is a spa brand; colors from the website.');
    expect(html).toContain('Logo &lt;b&gt;from&lt;/b&gt; the site');
    expect(html).toContain('<link rel="stylesheet" href="fonts/fonts.css">');
    expect(html).toContain('href="https://fonts.googleapis.com/css2?family=Inter"');
    r = await run(['check', D]);
    expect(r.json.report).toEqual({ html: true, pdf: true, stale: false });
    expect(r.json.generated).toEqual(expect.arrayContaining(['brand-guidelines.html', 'brand-guidelines.pdf']));
    const old = new Date(Date.now() - 60000);
    fs.utimesSync(path.join(assets(), 'brand-guidelines.pdf'), old, old);
    expect((await run(['check', D])).json.warnings.join(' ')).toContain('brand-guidelines.pdf is older');
    r = await run(['report', D, '--pdf', 'off']);
    expect(r.json.written).toEqual(['assets/brand-guidelines.html']);
    r = await run(['report', D], { printPdf: async () => { throw new Error('boom'); } });
    expect(r.code).toBe(0);
    expect(r.json.pdf).toBeNull();
    expect(r.json.warnings.join(' ')).toContain('PDF failed: boom');
    fs.writeFileSync(path.join(assets(), 'brand.json'), original);
  });

  test('miniMarkdown escapes HTML and renders the narrative subset', () => {
    const html = brand.miniMarkdown('**Bold** <script>x</script> `a<b`\n\n- one\n  - two\n\n| A | B |\n|---|---|\n| 1 | 2 |');
    expect(html).toContain('<strong>Bold</strong> &lt;script&gt;');
    expect(html).toContain('<code>a&lt;b</code>');
    expect(html).toContain('<ul><li>one<ul><li>two</li></ul></li></ul>');
    expect(html).toContain('<td>1</td>');
    expect(brand.contrast('#ffffff', '#000000')).toBeCloseTo(21, 0);
  });

  test('workspaces override sections and inherit the rest', async () => {
    expect((await run(['init', D, '--workspace', 'bad code!'])).code).toBe(2);
    let r = await run(['init', D, '--workspace', 'spa-medellin']);
    expect(r.code).toBe(0);
    expect(r.json.created).toEqual(expect.arrayContaining(['assets/workspaces/spa-medellin/brand.json', 'assets/workspaces/spa-medellin/logos/']));
    const wsDir = path.join(assets(), 'workspaces', 'spa-medellin');
    expect(JSON.parse(fs.readFileSync(path.join(wsDir, 'brand.json'), 'utf8'))).toMatchObject({ workspaceCode: 'spa-medellin', inherits: true });
    // Before overriding anything: the workspace is complete through inheritance.
    r = await run(['check', D, '--workspace', 'spa-medellin']);
    expect(r.code).toBe(0);
    expect(r.json.layers).toMatchObject({ colors: 'account', logos: 'account', fonts: 'account', images: 'none' });
    fs.writeFileSync(path.join(wsDir, 'logos', 'logo.svg'), '<svg/>');
    fs.writeFileSync(path.join(wsDir, 'brand.json'), JSON.stringify({ workspaceCode: 'spa-medellin', inherits: true, logos: [{ file: 'assets/workspaces/spa-medellin/logos/logo.svg', variant: 'primary' }], colors: [{ name: 'Verde Medellín', hex: '#0b7a5c', role: 'primary' }], notes: ['same fonts'] }));
    const resolved = brand.resolveBrand(rootDir, D, 'spa-medellin');
    expect(resolved.brand.colors.map((c) => c.hex)).toEqual(['#0b7a5c']);
    expect(resolved.brand.fonts.length).toBe(2);
    expect(resolved.brand.name).toBe('Acme');
    expect(resolved.brand.notes).toContain('same fonts');
    expect(resolved.layers).toMatchObject({ colors: 'workspace', logos: 'workspace', fonts: 'account' });
    r = await run(['build', D, '--workspace', 'spa-medellin']);
    expect(r.code).toBe(0);
    expect(fs.readFileSync(path.join(wsDir, 'colors', 'cobalt.css'), 'utf8')).toContain('--co-color-primary-azul: #0b7a5c;');
    expect(fs.readFileSync(path.join(wsDir, 'colors', 'colors.css'), 'utf8')).toContain('--brand-verde-medellin: #0b7a5c; /* primary */');
    const fontsCss = fs.readFileSync(path.join(wsDir, 'fonts', 'fonts.css'), 'utf8');
    expect(fontsCss).toContain("url('../../../fonts/Playfair-Variable.woff2')");
    expect(JSON.parse(fs.readFileSync(path.join(wsDir, 'brand.tokens.json'), 'utf8')).color.primary.$value).toBe('#0b7a5c');
    r = await run(['check', D, '--workspace', 'spa-medellin']);
    expect(r.code).toBe(0);
    expect(r.json.counts).toMatchObject({ colors: 1, logos: 1, fonts: 2 });
    const list = await run(['list', D]);
    expect(list.json.account).toMatchObject({ name: 'Acme', colors: 3, logos: 1 });
    expect(list.json.workspaces).toEqual([{ workspaceCode: 'spa-medellin', hasBrand: true, overrides: ['colors', 'logos'] }]);
    expect((await run(['check', D, '--workspace', 'nope'])).code).toBe(1);
  });
});
