/* global describe, test, expect, beforeEach, afterEach */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const selfCheck = require('../cli/core/selfCheck');

const CLI = path.join(__dirname, '..', 'prolibu');
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
};
const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { stdio: 'pipe' }).toString().trim();

let tmp;
beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prolibu-self-check-'))); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

// A project with two dependencies, one development package and one optional package, installed
// as the lockfile says. `hiddenLock` writes npm's own record (node_modules/.package-lock.json).
function project(root, { hiddenLock = true } = {}) {
  const deps = { cobalt: '^1.2.0', left: '^2.0.0' };
  const packages = {
    '': { name: 'demo', dependencies: deps, devDependencies: { tester: '^9.0.0' } },
    'node_modules/cobalt': { version: '1.2.3' },
    'node_modules/left': { version: '2.0.0' },
    'node_modules/left/node_modules/inner': { version: '0.1.0' },
    'node_modules/tester': { version: '9.1.0', dev: true },
    'node_modules/other-platform': { version: '3.0.0', optional: true },
  };
  writeJson(path.join(root, 'package.json'), { name: 'demo', dependencies: deps, devDependencies: { tester: '^9.0.0' } });
  writeJson(path.join(root, 'package-lock.json'), { lockfileVersion: 3, packages });
  const installed = {};
  for (const key of ['node_modules/cobalt', 'node_modules/left', 'node_modules/left/node_modules/inner']) {
    writeJson(path.join(root, key, 'package.json'), { version: packages[key].version });
    installed[key] = { version: packages[key].version };
  }
  if (hiddenLock) writeJson(path.join(root, 'node_modules', '.package-lock.json'), { packages: installed });
  return root;
}
const setInstalled = (root, key, version) => {
  writeJson(path.join(root, key, 'package.json'), { version });
  const file = path.join(root, 'node_modules', '.package-lock.json');
  if (!fs.existsSync(file)) return;
  const hidden = JSON.parse(fs.readFileSync(file, 'utf8'));
  hidden.packages[key] = { version };
  writeJson(file, hidden);
};

// origin (bare) <- seed (pushes new commits) and `work`, the checkout under test.
function repos(root) {
  const origin = path.join(root, 'origin.git');
  const seed = path.join(root, 'seed');
  const work = path.join(root, 'work');
  execFileSync('git', ['init', '--quiet', '--bare', '--initial-branch=main', origin]);
  execFileSync('git', ['clone', '--quiet', origin, seed], { stdio: 'pipe' });
  fs.writeFileSync(path.join(seed, 'a.txt'), 'one\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '--quiet', '-m', 'first');
  git(seed, 'push', '--quiet', 'origin', 'HEAD:main');
  execFileSync('git', ['clone', '--quiet', origin, work], { stdio: 'pipe' });
  const publish = (name) => {
    fs.writeFileSync(path.join(seed, name), `${name}\n`);
    git(seed, 'add', '.');
    git(seed, 'commit', '--quiet', '-m', `add ${name}`);
    git(seed, 'push', '--quiet', 'origin', 'HEAD:main');
  };
  return { origin, seed, work, publish };
}

describe('self-check: installed packages', () => {
  test('an install that matches the lockfile is fine, without the optional and development packages', () => {
    expect(selfCheck.depsStatus(project(tmp))).toEqual({ ok: true, stale: [], reason: null });
  });

  test('a direct dependency left at an older version is reported, even when npm\'s record says otherwise', () => {
    project(tmp);
    writeJson(path.join(tmp, 'node_modules', 'cobalt', 'package.json'), { version: '1.1.0' });
    const status = selfCheck.depsStatus(tmp);
    expect(status.ok).toBe(false);
    expect(status.stale).toEqual([{ name: 'cobalt', wanted: '1.2.3', installed: '1.1.0' }]);
    expect(selfCheck.describeStale(status)).toBe('cobalt 1.1.0 → 1.2.3');
  });

  test('a nested package at another version is reported from npm\'s record', () => {
    project(tmp);
    setInstalled(tmp, 'node_modules/left/node_modules/inner', '0.0.9');
    expect(selfCheck.depsStatus(tmp).stale).toEqual([{ name: 'inner', wanted: '0.1.0', installed: '0.0.9' }]);
  });

  test('without npm\'s record every package is read from its folder', () => {
    project(tmp, { hiddenLock: false });
    expect(selfCheck.depsStatus(tmp).ok).toBe(true);
    fs.rmSync(path.join(tmp, 'node_modules', 'left', 'node_modules'), { recursive: true });
    expect(selfCheck.depsStatus(tmp).stale).toEqual([{ name: 'inner', wanted: '0.1.0', installed: null }]);
  });

  test('no node_modules at all: every required package is missing', () => {
    project(tmp);
    fs.rmSync(path.join(tmp, 'node_modules'), { recursive: true });
    const status = selfCheck.depsStatus(tmp);
    expect(status.stale.map((s) => s.name)).toEqual(['cobalt', 'left', 'inner']);
    expect(selfCheck.describeStale(status)).toBe('cobalt 1.2.3 missing, left 2.0.0 missing, inner 0.1.0 missing');
  });

  test('an installed development package at the wrong version is reported', () => {
    project(tmp);
    setInstalled(tmp, 'node_modules/tester', '9.0.0');
    expect(selfCheck.depsStatus(tmp).stale).toEqual([{ name: 'tester', wanted: '9.1.0', installed: '9.0.0' }]);
  });

  test('a package.json that no longer matches the lockfile needs an install', () => {
    project(tmp);
    const pkg = JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8'));
    pkg.dependencies.added = '^1.0.0';
    writeJson(path.join(tmp, 'package.json'), pkg);
    const status = selfCheck.depsStatus(tmp);
    expect(status.ok).toBe(false);
    expect(status.reason).toMatch(/package\.json changed/);
  });

  test('a folder without a lockfile is left alone', () => {
    writeJson(path.join(tmp, 'package.json'), { name: 'demo' });
    expect(selfCheck.depsStatus(tmp).ok).toBe(true);
  });

  test('the packages of this repository match its lockfile', () => {
    expect(selfCheck.depsStatus().stale).toEqual([]);
  });
});

describe('self-check: version against the remote', () => {
  test('a folder that is not its own git repository is not checked', () => {
    expect(selfCheck.versionStatus(tmp)).toEqual({ state: 'none' });
    const { work } = repos(tmp);
    fs.mkdirSync(path.join(work, 'inside'));
    expect(selfCheck.versionStatus(path.join(work, 'inside'))).toEqual({ state: 'none' });
  });

  test('a branch that tracks nothing is not checked', () => {
    const { work } = repos(tmp);
    git(work, 'checkout', '--quiet', '-b', 'local-only');
    expect(selfCheck.versionStatus(work)).toEqual({ state: 'none' });
  });

  test('up to date, then behind after the remote moves, then fast-forwarded', () => {
    const { work, seed, publish } = repos(tmp);
    expect(selfCheck.versionStatus(work)).toMatchObject({ state: 'current', upstream: 'origin/main', behind: 0, ahead: 0 });
    publish('b.txt');
    publish('c.txt');
    expect(selfCheck.versionStatus(work, { fetch: false }).state).toBe('current');
    expect(selfCheck.versionStatus(work)).toMatchObject({ state: 'behind', behind: 2, ahead: 0, dirty: false, blocker: null });
    const ff = selfCheck.fastForward(work);
    expect(ff.ok).toBe(true);
    expect(git(work, 'rev-parse', 'HEAD')).toBe(git(seed, 'rev-parse', 'HEAD'));
    expect(fs.existsSync(path.join(work, 'c.txt'))).toBe(true);
  });

  test('uncommitted changes or local commits block the update; untracked files do not', () => {
    const { work, publish } = repos(tmp);
    publish('b.txt');
    fs.writeFileSync(path.join(work, 'notes.txt'), 'mine\n');
    expect(selfCheck.versionStatus(work)).toMatchObject({ state: 'behind', dirty: false, blocker: null });
    fs.writeFileSync(path.join(work, 'a.txt'), 'edited\n');
    expect(selfCheck.versionStatus(work)).toMatchObject({ state: 'behind', dirty: true, blocker: 'there are uncommitted changes' });
    git(work, 'commit', '--quiet', '-am', 'local work');
    expect(selfCheck.versionStatus(work)).toMatchObject({ state: 'behind', ahead: 1, blocker: 'there is 1 local commit not pushed' });
  });

  test('a remote that cannot be reached is reported, not an error', () => {
    const { work, origin } = repos(tmp);
    fs.rmSync(origin, { recursive: true });
    expect(selfCheck.versionStatus(work)).toEqual({ state: 'unreachable', upstream: 'origin/main' });
  });
});

describe('self-check: run', () => {
  const collect = () => { const lines = []; return { lines, log: (line) => lines.push(line) }; };

  test('nothing to do: no install, no restart, nothing printed', async () => {
    const { work } = repos(tmp);
    const { lines, log } = collect();
    let installs = 0;
    const result = await selfCheck.run({ rootDir: work, argv: ['node', 'prolibu', 'ui'], env: {}, log, install: () => { installs += 1; return true; }, rerun: () => { throw new Error('no restart'); } });
    expect(result).toEqual({});
    expect(installs).toBe(0);
    expect(lines).toEqual([]);
  });

  test('stale packages: npm install runs once and the start goes on', async () => {
    project(tmp);
    setInstalled(tmp, 'node_modules/cobalt', '1.1.0');
    const { lines, log } = collect();
    let installs = 0;
    const install = (root) => { installs += 1; setInstalled(root, 'node_modules/cobalt', '1.2.3'); return true; };
    expect(await selfCheck.run({ rootDir: tmp, argv: ['node', 'prolibu', 'ui'], env: {}, log, install })).toEqual({});
    expect(installs).toBe(1);
    expect(lines.join('\n')).toMatch(/cobalt 1\.1\.0 → 1\.2\.3/);
    expect(lines.join('\n')).toMatch(/Packages installed/);
  });

  test('a failed install stops the start only when a package is missing', async () => {
    project(tmp);
    setInstalled(tmp, 'node_modules/cobalt', '1.1.0');
    const base = { rootDir: tmp, argv: ['node', 'prolibu', 'ui'], env: {}, install: () => false };
    const outdated = collect();
    expect(await selfCheck.run({ ...base, log: outdated.log })).toEqual({});
    expect(outdated.lines.join('\n')).toMatch(/npm install failed/);
    fs.rmSync(path.join(tmp, 'node_modules', 'cobalt'), { recursive: true });
    const missing = collect();
    expect(await selfCheck.run({ ...base, log: missing.log })).toEqual({ failed: true });
    expect(missing.lines.join('\n')).toMatch(/1 package is missing/);
  });

  test('behind the remote: fast-forwards and runs the command again, which skips the remote check', async () => {
    const { work, seed, publish } = repos(tmp);
    publish('b.txt');
    const { lines, log } = collect();
    const reruns = [];
    const rerun = async (argv, env) => { reruns.push({ argv, env }); return 7; };
    const argv = ['node', 'prolibu', 'ui', '--web'];
    expect(await selfCheck.run({ rootDir: work, argv, env: {}, log, rerun })).toEqual({ restarted: true, status: 7 });
    expect(git(work, 'rev-parse', 'HEAD')).toBe(git(seed, 'rev-parse', 'HEAD'));
    expect(reruns).toEqual([{ argv, env: { PROLIBU_SELF_CHECK: 'updated' } }]);
    expect(lines.join('\n')).toMatch(/1 new commit on origin\/main/);
    publish('c.txt');
    expect(await selfCheck.run({ rootDir: work, argv, env: reruns[0].env, log, rerun })).toEqual({});
    expect(reruns).toHaveLength(1);
  });

  test('behind with local changes: says so and does not touch the checkout', async () => {
    const { work, publish } = repos(tmp);
    publish('b.txt');
    fs.writeFileSync(path.join(work, 'a.txt'), 'edited\n');
    const before = git(work, 'rev-parse', 'HEAD');
    const { lines, log } = collect();
    expect(await selfCheck.run({ rootDir: work, argv: ['node', 'prolibu', 'ui'], env: {}, log, rerun: () => { throw new Error('no restart'); } })).toEqual({});
    expect(git(work, 'rev-parse', 'HEAD')).toBe(before);
    expect(fs.readFileSync(path.join(work, 'a.txt'), 'utf8')).toBe('edited\n');
    expect(lines.join('\n')).toMatch(/1 commit behind origin\/main\. Not updated: there are uncommitted changes/);
  });

  test('--no-checks and PROLIBU_SKIP_CHECKS=1 skip everything', async () => {
    const { work, publish } = repos(tmp);
    publish('b.txt');
    const before = git(work, 'rev-parse', 'HEAD');
    const fail = () => { throw new Error('must not run'); };
    expect(await selfCheck.run({ rootDir: work, argv: ['node', 'prolibu', 'ui', '--no-checks'], env: {}, log: fail, install: fail, rerun: fail })).toEqual({});
    expect(await selfCheck.run({ rootDir: work, argv: ['node', 'prolibu', 'ui'], env: { PROLIBU_SKIP_CHECKS: '1' }, log: fail, install: fail, rerun: fail })).toEqual({});
    expect(git(work, 'rev-parse', 'HEAD')).toBe(before);
  });

  test('the entry point runs the check before loading any dependency, and only for the interface', () => {
    const text = fs.readFileSync(CLI, 'utf8');
    const check = text.indexOf("require('./cli/core/selfCheck')");
    const firstOther = text.search(/require\('\.\/cli\/(?!core\/selfCheck)/);
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(firstOther);
    expect(text.slice(0, check)).toMatch(/objectType === 'ui' \|\| objectType === 'menu'\) \{\s+const check = await $/);
    const builtins = [...fs.readFileSync(path.join(__dirname, '..', 'cli', 'core', 'selfCheck.js'), 'utf8').matchAll(/require\('([^']+)'\)/g)].map((m) => m[1]);
    expect(builtins.sort()).toEqual(['child_process', 'fs', 'path']);
  });
});
