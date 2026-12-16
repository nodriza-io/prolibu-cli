// Local facts about the accounts under accounts/<domain>: folder, git state, whether a key
// file is there (never the key itself) and the resources the folder holds. Pure helpers:
// every function takes the repo root so tests can point them at a temporary folder.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const DOMAIN_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
// Same rule as .claude/skills/_shared/prolibu-api.js: a first label dev, dev10, stg,
// staging, qa or test is a test account; everything else is production.
const NON_PROD_RE = /^(dev\d*|stg|staging|qa|test)$/;
const PROFILE_FILE = 'profile.json';
const IGNORE_LINE = 'profile*.json';
const SKIP_DIRS = new Set(['node_modules', 'dist', 'lib', 'assets', 'wireframes']);

// Where each kind of resource lives inside an account folder.
const LOCAL_RESOURCE_TYPES = [
  { key: 'scripts', folder: 'scripts', icon: '⚡', label: 'Scripts' },
  { key: 'sites', folder: 'sites', icon: '🌐', label: 'Sites' },
  { key: 'plugins', folder: 'plugins', icon: '🧩', label: 'Plugins' },
  { key: 'vt', folder: 'vt', icon: '🎥', label: 'Virtual tour projects' },
  // One file per object of the Data model (custom fields, custom objects): objects/<Object>.json.
  { key: 'objects', folder: 'objects', icon: '🧱', label: 'Objects', files: true },
];

function isValidDomain(domain) {
  return typeof domain === 'string' && DOMAIN_RE.test(domain);
}

function isLikelyProduction(domain) {
  return !NON_PROD_RE.test(String(domain).split('.')[0]);
}

function accountsRoot(rootDir) {
  return path.join(rootDir, 'accounts');
}

function accountDir(rootDir, domain) {
  return path.join(accountsRoot(rootDir), domain);
}

function profilePath(rootDir, domain) {
  return path.join(accountDir(rootDir, domain), PROFILE_FILE);
}

// 'missing' | 'empty' | 'set' | 'not valid JSON' — never the key.
function keyState(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return 'missing';
  }
  try {
    const key = JSON.parse(text).apiKey;
    return typeof key === 'string' && key.trim() ? 'set' : 'empty';
  } catch {
    return 'not valid JSON';
  }
}

// The key for API calls. Callers must never print it.
function readApiKey(rootDir, domain) {
  try {
    const key = JSON.parse(fs.readFileSync(profilePath(rootDir, domain), 'utf8')).apiKey;
    return typeof key === 'string' && key.trim() ? key.trim() : null;
  } catch {
    return null;
  }
}

// Writes the key to profile.json readable only by the current user. Other fields in the
// file are kept. Nothing is logged.
function writeApiKey(rootDir, domain, apiKey) {
  const file = profilePath(rootDir, domain);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let profile = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object') profile = parsed;
  } catch {
    // Missing or broken file: start again.
  }
  profile.apiKey = apiKey || '';
  fs.writeFileSync(file, `${JSON.stringify(profile, null, 2)}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Not every file system supports modes.
  }
  return file;
}

function git(dir, args) {
  try {
    const out = execFileSync('git', ['-C', dir, ...args], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return { ok: true, out };
  } catch {
    return { ok: false, out: '' };
  }
}

// A remote URL can carry a token (https://user:token@host/…): keep only host and path.
function safeRemote(url) {
  return url ? url.replace(/^([a-z+]+:\/\/)[^@/]+@/i, '$1***@') : null;
}

function hasGit(dir) {
  return fs.existsSync(path.join(dir, '.git'));
}

// Git facts of an account folder, or null when it is not a repository.
function gitState(dir) {
  if (!hasGit(dir)) return null;
  const remote = git(dir, ['remote', 'get-url', 'origin']);
  const branch = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const status = git(dir, ['status', '--porcelain']);
  const tracked = git(dir, ['ls-files', '--error-unmatch', '--', PROFILE_FILE]).ok;
  const ignored = git(dir, ['check-ignore', '-q', '--', PROFILE_FILE]).ok;
  return {
    remote: remote.ok ? safeRemote(remote.out) : null,
    branch: branch.ok ? branch.out : null,
    uncommitted: status.ok ? status.out.split('\n').filter(Boolean).length : 0,
    profileTracked: tracked,
    profileIgnored: ignored,
  };
}

// Makes the account repository ignore profile files. Appends one line; never rewrites.
// Returns 'not a git repository' | 'tracked' | 'already ignored' | 'added' | 'failed'.
function ensureProfileIgnored(dir) {
  if (!hasGit(dir)) return 'not a git repository';
  if (git(dir, ['ls-files', '--error-unmatch', '--', PROFILE_FILE]).ok) return 'tracked';
  if (git(dir, ['check-ignore', '-q', '--', PROFILE_FILE]).ok) return 'already ignored';
  const ignorePath = path.join(dir, '.gitignore');
  let current = '';
  try {
    current = fs.readFileSync(ignorePath, 'utf8');
  } catch {
    // Created below.
  }
  const prefix = current && !current.endsWith('\n') ? '\n' : '';
  fs.writeFileSync(ignorePath, `${current}${prefix}# API keys of this CLI, never committed\n${IGNORE_LINE}\n`);
  return git(dir, ['check-ignore', '-q', '--', PROFILE_FILE]).ok ? 'added' : 'failed';
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function subDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

function jsonFiles(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.json'))
      .map((e) => e.name.replace(/\.json$/, ''))
      .sort();
  } catch {
    return [];
  }
}

function describeScript(dir, name) {
  const folder = path.join(dir, name);
  const config = readJson(path.join(folder, 'config.json')) || {};
  const hooks = Array.isArray(config.lifecycleHooks) ? config.lifecycleHooks : [];
  const notes = [];
  if (!fs.existsSync(path.join(folder, 'index.js'))) notes.push('no index.js');
  if (hooks.length) notes.push(`hooks: ${hooks.join(', ')}`);
  if (config.git && config.git.repositoryUrl) notes.push('git');
  return { name, detail: notes.join(' · ') };
}

function describeSite(dir, name) {
  const folder = path.join(dir, name);
  const config = readJson(path.join(folder, 'config.json')) || {};
  const notes = [config.siteType || 'Static'];
  if (!fs.existsSync(path.join(folder, 'public'))) notes.push('no public/');
  return { name, detail: notes.join(' · ') };
}

function describeVt(dir, name) {
  const tours = subDirs(path.join(dir, name, 'virtualTours')).filter((t) => t !== 'EXAMPLE_TOUR');
  return { name, detail: `${tours.length} tour(s)` };
}

// A file of the Data model: { object, kind, fields, overrides }.
function describeObjectFile(dir, name) {
  const doc = readJson(path.join(dir, `${name}.json`));
  if (!doc || typeof doc !== 'object') return { name, detail: 'not valid JSON' };
  const count = (block) => (block && typeof block === 'object' && !Array.isArray(block) ? Object.keys(block).length : 0);
  const n = count(doc.fields) + count(doc.overrides) + count(doc.customFields);
  return { name, detail: `${doc.kind === 'custom' ? 'custom object' : 'object'} · ${n} field(s)` };
}

// Every resource the folder holds, by type. `other` lists top-level folders that are not a
// known type (older accounts keep scripts directly under the domain folder).
function listLocalResources(dir) {
  const resources = {};
  for (const type of LOCAL_RESOURCE_TYPES) {
    const typeDir = path.join(dir, type.folder);
    let items;
    if (type.files) {
      items = jsonFiles(typeDir).map((name) => describeObjectFile(typeDir, name));
    } else if (type.key === 'scripts') {
      items = subDirs(typeDir).map((name) => describeScript(typeDir, name));
    } else if (type.key === 'sites') {
      items = subDirs(typeDir).map((name) => describeSite(typeDir, name));
    } else if (type.key === 'vt') {
      items = subDirs(typeDir).map((name) => describeVt(typeDir, name));
    } else {
      items = subDirs(typeDir).map((name) => ({ name, detail: '' }));
    }
    resources[type.key] = items;
  }
  const known = new Set(['scripts', 'sites', 'plugins', 'vt', 'objects', 'design']);
  resources.other = subDirs(dir).filter((name) => !known.has(name)).map((name) => ({ name, detail: '' }));
  return resources;
}

function describeAccount(rootDir, domain) {
  const dir = accountDir(rootDir, domain);
  const valid = isValidDomain(domain);
  const key = keyState(path.join(dir, PROFILE_FILE));
  const gitInfo = gitState(dir);
  const resources = listLocalResources(dir);
  const counts = {};
  for (const [k, v] of Object.entries(resources)) counts[k] = v.length;
  const warnings = [];
  if (!valid) warnings.push('The folder name is not a domain: the CLI cannot call it.');
  if (key === 'missing') warnings.push('No profile.json: set an API key.');
  if (key === 'empty') warnings.push('profile.json has no key yet.');
  if (key === 'not valid JSON') warnings.push('profile.json is not valid JSON: it must be {"apiKey": "…"}.');
  if (gitInfo && gitInfo.profileTracked) warnings.push('profile.json is committed in the account repository: revoke that key and create a new one.');
  else if (gitInfo && key !== 'missing' && !gitInfo.profileIgnored) warnings.push('profile.json is not git-ignored: a push would publish the key.');
  return {
    domain,
    dir,
    valid,
    production: valid ? isLikelyProduction(domain) : null,
    key,
    git: gitInfo,
    resources,
    counts,
    warnings,
  };
}

function listAccountNames(rootDir) {
  try {
    return fs.readdirSync(accountsRoot(rootDir), { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

function listAccounts(rootDir) {
  return listAccountNames(rootDir).map((domain) => describeAccount(rootDir, domain));
}

module.exports = {
  DOMAIN_RE,
  PROFILE_FILE,
  LOCAL_RESOURCE_TYPES,
  isValidDomain,
  isLikelyProduction,
  accountsRoot,
  accountDir,
  profilePath,
  keyState,
  readApiKey,
  writeApiKey,
  safeRemote,
  hasGit,
  gitState,
  ensureProfileIgnored,
  listLocalResources,
  describeAccount,
  listAccountNames,
  listAccounts,
};
