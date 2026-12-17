#!/usr/bin/env node
// Installs cli/commands/ui/design/engine/: the design editor's ✦ designer, knowledge and renderer
// (design-studio), so the Design tab designs the way the editor does. That code is private and this
// repo is public, so the engine is never committed: it is shared as a release of design-studio.
//
//   npm run design:sync
//       downloads the shared engine (needs the GitHub CLI logged in with access to design-studio).
//   npm run design:sync -- --design-studio <checkout> --doc-render <folder> [--ref origin/develop] [--publish]
//       builds it from the editor's code; --publish then shares it as that release.
//
// --design-studio  a git checkout of nodriza-io/design-studio with its dependencies installed
//                  (pnpm install); the code is read from --ref, never from the working tree.
// --doc-render     a clone of nodriza-io/doc-render with its dependencies: the commit design-studio
//                  pins is used when the clone has it, otherwise its working folder.
const { build } = require('esbuild');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const here = __dirname;
const OUT = path.resolve(here, '../../cli/commands/ui/design/engine');
const SKILL = '.claude/skills/composing-editor-pages';
const INSTRUCTIONS = 'docs/designer-agent/instructions.md';
// Only people with access to the private design-studio repo can download it.
const RELEASE = { repo: 'nodriza-io/design-studio', tag: 'cli-design-engine', file: 'cli-design-engine.tgz' };

function args(argv) {
  const out = { ref: 'origin/develop', publish: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--publish') { out.publish = true; continue; }
    const key = { '--design-studio': 'ds', '--doc-render': 'docRender', '--ref': 'ref' }[argv[i]];
    if (!key || !argv[i + 1]) throw new Error(`Unknown or empty option ${argv[i]}`);
    out[key] = argv[++i];
  }
  if (!argv.length) return null;
  if (!out.ds || !out.docRender) throw new Error('Usage: build.js [--design-studio <checkout> --doc-render <folder> [--ref origin/develop] [--publish]]');
  out.ds = path.resolve(out.ds);
  out.docRender = path.resolve(out.docRender);
  if (!fs.existsSync(path.join(out.docRender, 'src/com-context'))) throw new Error(`${out.docRender} has no src/com-context: it is not doc-render.`);
  return out;
}

const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8' }).trim();

// Vite features the editor's code uses, done the way Vite does them at build time.
const viteCompat = {
  name: 'vite-compat',
  setup(b) {
    b.onResolve({ filter: /\?raw$/ }, (a) => ({ path: path.resolve(a.resolveDir, a.path.slice(0, -4)), namespace: 'raw' }));
    b.onLoad({ filter: /.*/, namespace: 'raw' }, (a) => ({ contents: fs.readFileSync(a.path, 'utf8'), loader: 'text' }));
    b.onLoad({ filter: /\.tsx?$/ }, (a) => {
      let src = fs.readFileSync(a.path, 'utf8');
      if (!src.includes('import.meta.glob') && !src.includes('import.meta.env')) return undefined;
      let n = 0;
      const head = [];
      src = src.replace(/import\.meta\.glob(?:<[^>]*>)?\(\s*'([^']+)'\s*,\s*(\{[\s\S]*?\})\s*\)/g, (_, pattern, opts) => {
        const dir = path.dirname(a.path);
        const entries = fs.globSync(pattern, { cwd: dir }).sort().map((f) => {
          const key = JSON.stringify(f.startsWith('.') ? f : `./${f}`);
          const abs = path.resolve(dir, f);
          // A URL becomes the file's name: the CLI serves the catalog's thumbnails itself.
          if (/'\?url'/.test(opts)) return `${key}: ${JSON.stringify(path.basename(f))}`;
          // Raw files loaded on demand are the editor's icons: the CLI reads them from @phosphor-icons/core.
          if (/'\?raw'/.test(opts)) return `${key}: () => Promise.reject(new Error('Not bundled'))`;
          const id = `__glob${n++}`;
          head.push(`import ${id} from ${JSON.stringify(abs)};`);
          return /eager:\s*true/.test(opts) ? `${key}: ${id}` : `${key}: () => Promise.resolve(${id})`;
        });
        return `({${entries.join(',\n')}})`;
      });
      src = src.replace(/import\.meta\.env\.DEV/g, 'false').replace(/import\.meta\.env\.\w+/g, 'undefined');
      return { contents: `${head.join('\n')}\n${src}`, loader: a.path.endsWith('x') ? 'tsx' : 'ts' };
    });
  },
};

// The editor's icon names, PascalCase, against the ones @phosphor-icons/core gives the CLI.
function iconParity(ds) {
  const defs = path.join(ds, 'apps/web/node_modules/@phosphor-icons/react/dist/defs');
  const core = path.resolve(here, '../../node_modules/@phosphor-icons/core/assets/regular');
  if (!fs.existsSync(defs) || !fs.existsSync(core)) return 'not checked (an icon package is missing)';
  const editor = new Set(fs.readdirSync(defs).filter((f) => f.endsWith('.es.js')).map((f) => f.slice(0, -6)));
  const cli = new Set(fs.readdirSync(core).filter((f) => f.endsWith('.svg')).map((f) => f.slice(0, -4).split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join('')));
  const missing = [...editor].filter((x) => !cli.has(x));
  return missing.length ? `${missing.length} editor icons missing in @phosphor-icons/core: ${missing.slice(0, 10).join(', ')}` : `same ${editor.size} icons`;
}

async function main() {
  const o = args(process.argv.slice(2));
  if (!o) return download();
  const commit = git(o.ds, 'rev-parse', o.ref);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'design-engine-'));
  try {
    const archive = execFileSync('git', ['-C', o.ds, 'archive', commit, 'apps/web/src', 'apps/web/tsconfig.json', 'apps/web/package.json', 'packages', SKILL, INSTRUCTIONS, 'package.json'], { maxBuffer: 1 << 30 });
    execFileSync('tar', ['-x', '-C', tmp], { input: archive });
    const pinned = git(o.ds, 'ls-tree', commit, 'doc-render').split(/\s+/)[2] || null;
    let docRender = null;
    try { docRender = git(o.docRender, 'rev-parse', '--verify', `${pinned}^{commit}`); } catch { /* not in this clone */ }
    if (docRender) {
      fs.mkdirSync(path.join(tmp, 'doc-render'));
      execFileSync('tar', ['-x', '-C', path.join(tmp, 'doc-render')], { input: execFileSync('git', ['-C', o.docRender, 'archive', docRender], { maxBuffer: 1 << 30 }) });
      if (fs.existsSync(path.join(o.docRender, 'node_modules'))) fs.symlinkSync(path.join(o.docRender, 'node_modules'), path.join(tmp, 'doc-render/node_modules'));
    } else {
      console.warn(`doc-render: ${o.docRender} lacks the commit design-studio pins (${pinned}): its working folder is used.`);
      fs.symlinkSync(o.docRender, path.join(tmp, 'doc-render'));
      try { docRender = git(o.docRender, 'log', '-1', '--format=%H', '--', '.'); } catch { /* not a git folder */ }
    }
    for (const rel of ['node_modules', 'apps/web/node_modules', 'packages/schema/node_modules', 'packages/ui/node_modules']) {
      if (fs.existsSync(path.join(o.ds, rel)) && fs.existsSync(path.dirname(path.join(tmp, rel)))) fs.symlinkSync(path.join(o.ds, rel), path.join(tmp, rel));
    }
    fs.copyFileSync(path.join(here, 'entry.ts'), path.join(tmp, 'apps/web/cli-entry.ts'));

    fs.rmSync(OUT, { recursive: true, force: true });
    fs.mkdirSync(path.join(OUT, 'thumbs'), { recursive: true });
    await build({
      entryPoints: [path.join(tmp, 'apps/web/cli-entry.ts')],
      bundle: true, platform: 'node', format: 'cjs', target: 'node20', minify: true, legalComments: 'eof',
      outfile: path.join(OUT, 'engine.cjs'), absWorkingDir: tmp, tsconfig: path.join(tmp, 'apps/web/tsconfig.json'),
      inject: [path.join(here, 'shims.mjs')], plugins: [viteCompat], logLevel: 'error',
    });
    const thumbs = path.join(tmp, SKILL, 'catalog/thumbs');
    for (const f of fs.readdirSync(thumbs)) fs.copyFileSync(path.join(thumbs, f), path.join(OUT, 'thumbs', f));
    fs.copyFileSync(path.join(tmp, INSTRUCTIONS), path.join(OUT, 'instructions.md'));
    buildDocRender(o.docRender, docRender);
    const source = {
      designStudio: { repository: RELEASE.repo, ref: o.ref, commit },
      docRender: { commit: docRender, pinnedByDesignStudio: pinned },
      builtAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(OUT, 'SOURCE.json'), `${JSON.stringify(source, null, 2)}\n`);
    const size = fs.statSync(path.join(OUT, 'engine.cjs')).size;
    console.log(`engine.cjs ${(size / 1024).toFixed(0)} KB from design-studio ${commit.slice(0, 10)}; icons: ${iconParity(o.ds)}`);
    if (o.publish) publish(tmp, commit);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// doc-render's self-contained bundle (window.DocRender), the one the proposal viewer runs: the preview
// draws the components with it.
function buildDocRender(clone, commit) {
  // Next to the clone, not inside node_modules (Vite skips tsconfig there), with the clone's
  // node_modules linked: its dependencies and the monorepo's above it resolve as in the clone.
  const dir = path.join(path.dirname(clone), '.doc-render-engine-build');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  try {
    execFileSync('tar', ['-x', '-C', dir], { input: execFileSync('git', ['-C', clone, 'archive', commit], { maxBuffer: 1 << 30 }) });
    fs.symlinkSync(path.join(clone, 'node_modules'), path.join(dir, 'node_modules'));
    execFileSync(process.execPath, ['scripts/vite-cli.mjs', 'build', '--mode', 'single'], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
    // Only the gzipped copy: the preview serves it as is.
    fs.copyFileSync(path.join(dir, 'dist', 'docRender.single.js.gz'), path.join(OUT, 'doc-render.js.gz'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function publish(tmp, commit) {
  const tgz = path.join(tmp, RELEASE.file);
  execFileSync('tar', ['-czf', tgz, '-C', OUT, '.']);
  const gh = (...a) => execFileSync('gh', [...a, '-R', RELEASE.repo], { stdio: ['ignore', 'pipe', 'pipe'] });
  try { gh('release', 'view', RELEASE.tag); } catch {
    gh('release', 'create', RELEASE.tag, '--target', commit, '--prerelease', '--title', 'CLI design engine',
      '--notes', 'The design engine of prolibu-cli\'s Design tab, built from this repo (SOURCE.json inside says the commit). Installed with npm run design:sync in prolibu-cli.');
  }
  gh('release', 'upload', RELEASE.tag, tgz, '--clobber');
  console.log(`Shared as ${RELEASE.file} in the ${RELEASE.tag} release of ${RELEASE.repo}.`);
}

function download() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'design-engine-'));
  try {
    try {
      execFileSync('gh', ['release', 'download', RELEASE.tag, '-R', RELEASE.repo, '-p', RELEASE.file, '-D', tmp], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      const why = String((e.stderr && e.stderr.length ? e.stderr : e.message)).trim();
      throw new Error(`Could not download the design engine from ${RELEASE.repo}: ${why}\nIt needs the GitHub CLI (gh auth login) with access to that private repo.`);
    }
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.mkdirSync(OUT, { recursive: true });
    execFileSync('tar', ['-xzf', path.join(tmp, RELEASE.file), '-C', OUT]);
    const source = JSON.parse(fs.readFileSync(path.join(OUT, 'SOURCE.json'), 'utf8'));
    console.log(`Design engine installed: design-studio ${source.designStudio.commit.slice(0, 10)}, built ${source.builtAt}.`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
