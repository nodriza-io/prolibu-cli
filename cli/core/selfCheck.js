// Checks made when `./prolibu ui` starts, before any dependency is loaded:
//
//   1. Is this copy of the CLI behind its remote branch? It is fast-forwarded when nothing local
//      is in the way (no uncommitted change to a tracked file, no local commit); otherwise the
//      start only says how far behind it is.
//   2. Do the installed packages match package-lock.json? `npm install` runs when they do not.
//
// Skipped with `--no-checks` or PROLIBU_SKIP_CHECKS=1. Only Node built-ins are used here:
// node_modules may be missing or stale.
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const FETCH_TIMEOUT = 15000;

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function git(rootDir, args, timeout = 10000) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  // Never stop to ask for a passphrase or a password: a start that cannot fetch just skips the check.
  if (!env.GIT_SSH_COMMAND) env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes';
  const r = spawnSync('git', args, { cwd: rootDir, encoding: 'utf8', timeout, env });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

// Where this checkout stands against its remote branch.
//   { state: 'none' }                      not its own git repository, or the branch tracks nothing
//   { state: 'unreachable', upstream }     the remote could not be fetched
//   { state: 'current' | 'behind', upstream, head, ahead, behind, dirty, blocker }
// `blocker` says why a checkout that is behind cannot be fast-forwarded (null when it can).
function versionStatus(rootDir = ROOT, { fetch = true } = {}) {
  const top = git(rootDir, ['rev-parse', '--show-toplevel']);
  if (!top.ok || real(top.out) !== real(rootDir)) return { state: 'none' };
  const upstream = git(rootDir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  if (!upstream.ok || !upstream.out) return { state: 'none' };
  if (fetch && !git(rootDir, ['fetch', '--quiet'], FETCH_TIMEOUT).ok) return { state: 'unreachable', upstream: upstream.out };
  const counts = git(rootDir, ['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
  const m = /^(\d+)\s+(\d+)$/.exec(counts.out);
  if (!counts.ok || !m) return { state: 'none' };
  const ahead = Number(m[1]);
  const behind = Number(m[2]);
  const dirty = git(rootDir, ['status', '--porcelain', '--untracked-files=no']).out !== '';
  let blocker = null;
  if (behind && dirty) blocker = 'there are uncommitted changes';
  else if (behind && ahead) blocker = `there ${ahead === 1 ? 'is' : 'are'} ${plural(ahead, 'local commit')} not pushed`;
  return {
    state: behind ? 'behind' : 'current',
    upstream: upstream.out,
    head: git(rootDir, ['rev-parse', '--short', 'HEAD']).out,
    ahead,
    behind,
    dirty,
    blocker,
  };
}

// Fast-forwards to the remote branch fetched by versionStatus. Never merges or rebases.
function fastForward(rootDir = ROOT) {
  const r = git(rootDir, ['merge', '--ff-only', '--quiet', '@{u}'], 60000);
  return { ok: r.ok, head: git(rootDir, ['rev-parse', '--short', 'HEAD']).out, error: r.ok ? null : (r.err.split('\n')[0] || 'git merge --ff-only failed') };
}

// Compares package-lock.json with what is in node_modules.
//   { ok, stale: [{ name, wanted, installed }], reason }
// `installed` is null for a missing package. Packages npm may leave out are not required:
// optional ones (other platforms) and development ones (an install with --omit=dev).
function depsStatus(rootDir = ROOT) {
  const pkg = readJson(path.join(rootDir, 'package.json'));
  const lock = readJson(path.join(rootDir, 'package-lock.json'));
  if (!pkg || !lock || !lock.packages) return { ok: true, stale: [], reason: null };
  const same = (a = {}, b = {}) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
  const lockRoot = lock.packages[''] || {};
  if (!same(pkg.dependencies, lockRoot.dependencies) || !same(pkg.devDependencies, lockRoot.devDependencies)) {
    return { ok: false, stale: [], reason: 'package.json changed since package-lock.json was written' };
  }
  const modules = path.join(rootDir, 'node_modules');
  // npm's own record of what it installed: one file instead of a thousand. The packages this
  // project names directly are still read from their folders.
  const hidden = (readJson(path.join(modules, '.package-lock.json')) || {}).packages || null;
  const direct = new Set(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).map((n) => `node_modules/${n}`));
  const onDisk = (key) => (readJson(path.join(rootDir, key, 'package.json')) || {}).version || null;
  const stale = [];
  for (const [key, want] of Object.entries(lock.packages)) {
    if (!key.startsWith('node_modules/') || want.link || !want.version) continue;
    const installed = hidden && !direct.has(key) ? ((hidden[key] || {}).version || null) : onDisk(key);
    if (installed === want.version) continue;
    if (!installed && (want.optional || want.dev || want.devOptional)) continue;
    stale.push({ name: key.replace(/^(.*\/)?node_modules\//, ''), wanted: want.version, installed });
  }
  return { ok: !stale.length, stale, reason: null };
}

function describeStale(status) {
  if (status.reason) return status.reason;
  const shown = status.stale.slice(0, 3).map((s) => `${s.name} ${s.installed ? `${s.installed} → ${s.wanted}` : `${s.wanted} missing`}`);
  const more = status.stale.length - shown.length;
  return `${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

function npmInstall(rootDir) {
  const r = spawnSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: rootDir, stdio: 'inherit', shell: process.platform === 'win32' });
  return r.status === 0;
}

// Runs the same command again, so the code just pulled is the code that runs.
function restart(argv, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, argv.slice(1), { stdio: 'inherit', env });
    // Ctrl+C reaches the child too: it stops the server and this process ends with it.
    process.on('SIGINT', () => {});
    process.on('SIGTERM', () => child.kill('SIGTERM'));
    child.on('error', () => resolve(1));
    child.on('exit', (code) => resolve(code == null ? 1 : code));
  });
}

function painter(env, stream) {
  const on = stream && stream.isTTY && !env.NO_COLOR;
  const wrap = (code) => (text) => (on ? `\u001b[${code}m${text}\u001b[0m` : text);
  return { gray: wrap(90), green: wrap(32), yellow: wrap(33), red: wrap(31), cyan: wrap(36) };
}

// Returns { restarted, status } when the command was run again after an update (the caller
// exits with that status), { failed: true } when packages are missing and could not be
// installed, and {} to go on.
async function run(opts = {}) {
  const {
    rootDir = ROOT, argv = process.argv, env = process.env, log = console.log,
    install = npmInstall, rerun = restart, fetch = true,
  } = opts;
  if (env.PROLIBU_SKIP_CHECKS === '1' || argv.includes('--no-checks')) return {};
  const c = painter(env, process.stdout);

  // The copy started again after an update has already been checked against the remote.
  if (env.PROLIBU_SELF_CHECK !== 'updated') {
    const v = versionStatus(rootDir, { fetch });
    if (v.state === 'unreachable') {
      log(c.gray(`   Could not reach ${v.upstream}: not checked for a newer version.`));
    } else if (v.state === 'behind' && v.blocker) {
      log(c.yellow(`⚠  This copy of the CLI is ${plural(v.behind, 'commit')} behind ${v.upstream}. Not updated: ${v.blocker}.`));
      log(c.gray('   Run git pull when your work allows it.'));
    } else if (v.state === 'behind') {
      log(c.cyan(`⬇  Updating the CLI: ${plural(v.behind, 'new commit')} on ${v.upstream}…`));
      const ff = fastForward(rootDir);
      if (ff.ok) {
        log(c.green(`✓  Updated ${v.head} → ${ff.head}.`));
        return { restarted: true, status: await rerun(argv, { ...env, PROLIBU_SELF_CHECK: 'updated' }) };
      }
      log(c.yellow(`⚠  Could not update: ${ff.error}. Run git pull by hand.`));
    }
  }

  let deps = depsStatus(rootDir);
  if (deps.ok) return {};
  log(c.cyan(`📦 The installed packages are not the ones this version needs (${describeStale(deps)}).`));
  log(c.cyan('   Running npm install…'));
  const installed = install(rootDir);
  deps = depsStatus(rootDir);
  if (installed && deps.ok) {
    log(c.green('✓  Packages installed.'));
    return {};
  }
  const missing = deps.stale.filter((s) => !s.installed);
  if (!installed && missing.length) {
    log(c.red(`❌ npm install failed and ${plural(missing.length, 'package')} ${missing.length === 1 ? 'is' : 'are'} missing. Run npm install in ${rootDir} and start again.`));
    return { failed: true };
  }
  if (!installed) log(c.yellow('⚠  npm install failed. Starting with the packages already installed: the page may look wrong until npm install works.'));
  return {};
}

module.exports = { run, versionStatus, fastForward, depsStatus, describeStale, ROOT };
