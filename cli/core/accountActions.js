// Actions on a local account folder shared by the terminal menu and the local web page:
// create an account (clone or empty folder), save and check its key, git pull and push.
// Every function returns plain data and throws ActionError with a message safe to show.
// Nothing here prints a key or returns one.
const fs = require('fs');
const { execFileSync } = require('child_process');
const info = require('./accountInfo');
const accountApi = require('../../api/accountClient');
const { initGitRepo, createGitignore } = require('./gitUtil');

class ActionError extends Error {}

// Credentials inside URLs (https://user:token@host/…) anywhere in a text.
function redactUrls(text) {
  return String(text || '').replace(/([a-z+]+:\/\/)[^@/\s]+@/gi, '$1***@');
}

// Runs git. With stdio 'inherit' the output goes to the terminal and '' is returned.
function git(args, { cwd, stdio = 'pipe', timeout = 180000 } = {}) {
  try {
    const out = execFileSync('git', args, {
      cwd, timeout, stdio: stdio === 'inherit' ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    return out ? out.toString() : '';
  } catch (err) {
    const stderr = err.stderr ? err.stderr.toString().trim() : '';
    throw new ActionError(redactUrls(stderr || err.message));
  }
}

function requireAccount(rootDir, domain) {
  if (!info.listAccountNames(rootDir).includes(domain)) throw new ActionError(`accounts/${domain} does not exist.`);
  return info.describeAccount(rootDir, domain);
}

// Creates accounts/<domain>: a clone of `repo`, or an empty folder (with git init when
// initGit). Writes the key when given and checks it against the account.
async function createAccount({ rootDir, domain, repo = '', apiKey = '', initGit = true, stdio = 'pipe' }) {
  domain = String(domain || '').trim();
  if (!info.isValidDomain(domain)) throw new ActionError('Use a domain such as name.prolibu.com.');
  const dir = info.accountDir(rootDir, domain);
  if (fs.existsSync(dir)) throw new ActionError(`accounts/${domain} already exists.`);
  repo = String(repo || '').trim();
  if (repo && (repo.startsWith('-') || /\s/.test(repo))) throw new ActionError('That is not a repository URL.');
  apiKey = String(apiKey || '').trim();

  fs.mkdirSync(info.accountsRoot(rootDir), { recursive: true });
  const result = {
    domain, dir, production: info.isLikelyProduction(domain), cloned: false, gitInit: false, gitignoreCreated: false, ignore: null, keySaved: false, check: null,
  };
  if (repo) {
    try {
      git(['clone', '--', repo, dir], { stdio });
      result.cloned = true;
    } catch (err) {
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      throw new ActionError(`git clone failed: ${err.message}`);
    }
  } else {
    fs.mkdirSync(dir, { recursive: true });
    if (initGit) result.gitInit = initGitRepo(dir);
  }
  result.gitignoreCreated = createGitignore(dir);
  result.ignore = info.ensureProfileIgnored(dir);
  if (apiKey) {
    info.writeApiKey(rootDir, domain, apiKey);
    result.keySaved = true;
    result.check = await accountApi.checkKey(domain, apiKey);
  } else if (result.ignore !== 'tracked') {
    info.writeApiKey(rootDir, domain, '');
  }
  return result;
}

// Writes the key, keeps it out of git and checks it.
async function saveKey({ rootDir, domain, apiKey }) {
  const acc = requireAccount(rootDir, domain);
  if (!acc.valid) throw new ActionError('The folder name is not a domain: the CLI cannot call it.');
  apiKey = String(apiKey || '').trim();
  if (!apiKey) throw new ActionError('The key is empty.');
  info.writeApiKey(rootDir, domain, apiKey);
  const ignore = info.ensureProfileIgnored(acc.dir);
  const check = await accountApi.checkKey(domain, apiKey);
  return { domain, ignore, check };
}

function gitStatus({ rootDir, domain }) {
  const acc = requireAccount(rootDir, domain);
  if (!acc.git) throw new ActionError('Not a git repository.');
  return git(['status', '--short'], { cwd: acc.dir }).trimEnd();
}

function gitPull({ rootDir, domain, stdio = 'pipe' }) {
  const acc = requireAccount(rootDir, domain);
  if (!acc.git) throw new ActionError('Not a git repository.');
  if (!acc.git.remote) throw new ActionError('This repository has no remote.');
  const cwd = acc.dir;
  let output = '';
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd }).trim();
  try {
    git(['rev-parse', '--abbrev-ref', `${branch}@{upstream}`], { cwd });
  } catch {
    output += git(['branch', `--set-upstream-to=origin/${branch}`, branch], { cwd, stdio });
  }
  output += git(['pull'], { cwd, stdio });
  return { ok: true, output: output.trim() };
}

// Why a push must not run now, or null.
function pushBlocker(acc) {
  if (!acc.git) return 'Not a git repository.';
  if (acc.key !== 'missing' && !acc.git.profileIgnored) return 'profile.json is not git-ignored here: a push would publish the API key. Fix .gitignore first.';
  return null;
}

function gitPush({ rootDir, domain, message, stdio = 'pipe' }) {
  const acc = requireAccount(rootDir, domain);
  const blocker = pushBlocker(acc);
  if (blocker) throw new ActionError(blocker);
  message = String(message || '').trim();
  if (!message) throw new ActionError('A commit message is needed.');
  if (!acc.git.uncommitted) return { ok: true, pushed: false, output: 'Nothing to commit.' };
  const cwd = acc.dir;
  let output = git(['add', '.'], { cwd, stdio });
  output += git(['commit', '-m', message], { cwd, stdio });
  let pushed = false;
  if (acc.git.remote) {
    output += git(['push'], { cwd, stdio });
    pushed = true;
  }
  return {
    ok: true, pushed, output: output.trim(), note: acc.git.remote ? null : 'Committed locally: this repository has no remote.',
  };
}

module.exports = {
  ActionError, redactUrls, createAccount, saveKey, gitStatus, gitPull, gitPush, pushBlocker,
};
