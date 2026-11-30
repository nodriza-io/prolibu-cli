// Interactive interface over the accounts under accounts/: see what each one holds (in the
// folder and on the platform), add an account (git repository + API key), check or replace a
// key, pull and push.
//
//   ./prolibu ui          menu in the terminal (needs a TTY; scripts and agents use the flag
//                         commands ./prolibu account list | import | pull | push instead)
//   ./prolibu ui --web    local web page at http://127.0.0.1:4848, opens the browser
//
// The API key is typed in a masked prompt, written to accounts/<domain>/profile.json
// (mode 0600) and never printed. The actions themselves live in cli/core/accountActions.js
// and are shared with the web page.
const fs = require('fs');
const info = require('../../core/accountInfo');
const actions = require('../../core/accountActions');
const accountApi = require('../../../api/accountClient');

const ADD = '__add__';
const REFRESH = '__refresh__';
const EXIT = '__exit__';
const BACK = '__back__';

module.exports = async function uiHandler(flags = {}) {
  if (flags.web) {
    const { start } = require('./server');
    await start(flags);
    return;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('❌ The interactive interface needs a terminal.');
    console.error('   Use the flag commands instead: ./prolibu account list | import | pull | push');
    console.error('   Or the local web page: ./prolibu ui --web');
    process.exit(1);
  }
  const inquirer = (await import('inquirer')).default;
  const chalk = (await import('chalk')).default;
  const ui = createUi({ inquirer, chalk, rootDir: process.cwd() });

  let domain = typeof flags.domain === 'string' && flags.domain ? flags.domain : null;
  if (domain && !fs.existsSync(info.accountDir(ui.rootDir, domain))) {
    console.log(chalk.yellow(`⚠️  Account '${domain}' is not under accounts/. Pick one from the list.`));
    domain = null;
  }

  for (;;) {
    if (!domain) {
      const pick = await ui.mainMenu();
      if (pick === EXIT) return;
      if (pick === REFRESH) continue;
      if (pick === ADD) {
        domain = await ui.addAccount();
        continue;
      }
      domain = pick;
    }
    await ui.accountMenu(domain);
    domain = null;
  }
};

function createUi({ inquirer, chalk, rootDir }) {
  const line = () => console.log(chalk.gray('─'.repeat(60)));
  // A plain status line: terminal spinners misbehave on terminals that report no width.
  const busy = (message) => console.log(chalk.gray(`… ${message}`));
  const prompt = (question) => inquirer.prompt(question);
  const pick = (message, choices, pageSize = 15) => prompt({ type: 'list', name: 'v', message, choices, pageSize }).then((r) => r.v);
  const ask = (message, extra = {}) => prompt({ type: 'input', name: 'v', message, ...extra }).then((r) => r.v.trim());
  const confirm = (message, def = false) => prompt({ type: 'confirm', name: 'v', message, default: def }).then((r) => r.v);
  const askKey = (message) => prompt({ type: 'password', name: 'v', mask: '*', message }).then((r) => r.v.trim());

  const envTag = (acc) => {
    if (!acc.valid) return chalk.red('bad ');
    return acc.production ? chalk.magenta.bold('PROD') : chalk.green('test');
  };
  const keyTag = (acc) => (acc.key === 'set' ? chalk.green('key ✓') : chalk.yellow('key ✗'));
  const gitTag = (acc) => (acc.git ? chalk.cyan('git ✓') : chalk.gray('git ✗'));

  const countsSummary = (acc) => {
    const parts = [];
    for (const type of info.LOCAL_RESOURCE_TYPES) {
      const n = acc.counts[type.key];
      if (n) parts.push(`${type.icon} ${n}`);
    }
    if (acc.counts.other) parts.push(`📁 ${acc.counts.other}`);
    return parts.length ? parts.join('  ') : chalk.gray('empty');
  };

  async function mainMenu() {
    const accounts = info.listAccounts(rootDir);
    console.log('');
    console.log(chalk.cyan.bold('📦 Prolibu accounts') + chalk.gray(`  (${info.accountsRoot(rootDir)})`));
    if (!accounts.length) console.log(chalk.yellow('   No accounts yet. Add the first one below.'));
    const width = Math.max(18, ...accounts.map((a) => a.domain.length));
    const choices = accounts.map((a) => ({
      name: `${a.domain.padEnd(width)}  ${envTag(a)}  ${keyTag(a)}  ${gitTag(a)}  ${countsSummary(a)}`,
      value: a.domain,
      short: a.domain,
    }));
    choices.push(new inquirer.Separator());
    choices.push({ name: '➕ Add a new account', value: ADD });
    choices.push({ name: '↻  Refresh', value: REFRESH });
    choices.push({ name: '✕  Exit', value: EXIT });
    return pick('Select an account:', choices, 20);
  }

  function printHeader(acc, me) {
    console.log('');
    line();
    const env = acc.valid ? (acc.production ? chalk.magenta.bold('production account') : chalk.green('test account')) : chalk.red('folder name is not a domain');
    console.log(`🏢 ${chalk.white.bold(acc.domain)}   ${env}`);
    console.log(chalk.gray(`   Folder: accounts/${acc.domain}/`));
    if (acc.git) {
      const bits = [acc.git.branch ? `branch ${acc.git.branch}` : null, acc.git.uncommitted ? chalk.yellow(`${acc.git.uncommitted} uncommitted change(s)`) : chalk.green('clean')].filter(Boolean);
      console.log(`   Git:    🔗 ${acc.git.remote || chalk.gray('no remote')}  ${chalk.gray('(')}${bits.join(chalk.gray(', '))}${chalk.gray(')')}`);
    } else {
      console.log(`   Git:    ${chalk.gray('not a git repository')}`);
    }
    const keyText = { set: chalk.green('set'), empty: chalk.yellow('file exists, no key yet'), missing: chalk.yellow('no profile.json'), 'not valid JSON': chalk.red('profile.json is not valid JSON') }[acc.key];
    const who = me ? chalk.gray(`  → ${me.name || me.email || 'user'}${me.isAdmin ? ' (admin)' : ''}`) : '';
    console.log(`   Key:    ${keyText}${who}`);
    const local = [];
    for (const type of info.LOCAL_RESOURCE_TYPES) {
      if (acc.counts[type.key]) local.push(`${type.icon} ${type.label} ${chalk.white.bold(acc.counts[type.key])}`);
    }
    if (acc.counts.other) local.push(`📁 Other folders ${chalk.white.bold(acc.counts.other)}`);
    console.log(`   Local:  ${local.length ? local.join(chalk.gray(' · ')) : chalk.gray('nothing yet')}`);
    for (const w of acc.warnings) console.log(chalk.yellow(`   ⚠️  ${w}`));
    line();
  }

  async function accountMenu(domain) {
    let me = null;
    for (;;) {
      const acc = info.describeAccount(rootDir, domain);
      printHeader(acc, me);
      const choices = [
        { name: '📂 Browse local resources (this folder)', value: 'local' },
        { name: '☁️  Browse platform resources (API)', value: 'remote', disabled: acc.key !== 'set' ? 'set an API key first' : false },
        { name: '🔎 Check API key (who it acts as)', value: 'check', disabled: acc.key !== 'set' ? 'set an API key first' : false },
        { name: acc.key === 'set' ? '🔑 Replace API key' : '🔑 Set API key', value: 'key' },
      ];
      if (acc.git && acc.git.remote) choices.push({ name: '📥 Git pull', value: 'pull' });
      if (acc.git) choices.push({ name: `🚀 Git push${acc.git.uncommitted ? ` (${acc.git.uncommitted} change(s))` : ''}`, value: 'push', disabled: acc.git.uncommitted ? false : 'nothing to push' });
      choices.push(new inquirer.Separator());
      choices.push({ name: '← Back to accounts', value: BACK });

      const action = await pick('What do you want to do?', choices);
      if (action === BACK) return;
      if (action === 'local') await browseLocal(acc);
      else if (action === 'remote') await browseRemote(acc);
      else if (action === 'check') me = await checkKey(domain);
      else if (action === 'key') me = await setKey(domain);
      else if (action === 'pull') gitPull(acc);
      else if (action === 'push') await gitPush(acc);
    }
  }

  async function browseLocal(acc) {
    for (;;) {
      const choices = info.LOCAL_RESOURCE_TYPES
        .map((t) => ({ name: `${t.icon} ${t.label} (${acc.counts[t.key]})`, value: t.key, disabled: acc.counts[t.key] ? false : 'none' }));
      if (acc.counts.other) choices.push({ name: `📁 Other folders (${acc.counts.other})`, value: 'other' });
      choices.push(new inquirer.Separator());
      choices.push({ name: '← Back', value: BACK });
      const key = await pick('Local resources:', choices);
      if (key === BACK) return;
      const type = info.LOCAL_RESOURCE_TYPES.find((t) => t.key === key);
      const label = type ? `${type.icon} ${type.label}` : '📁 Other folders';
      const folder = type ? type.folder : '';
      console.log('');
      console.log(chalk.cyan(`${label} in accounts/${acc.domain}/${folder}`));
      for (const item of acc.resources[key]) {
        console.log(`   ${chalk.white(item.name)}${item.detail ? chalk.gray(`  ${item.detail}`) : ''}`);
      }
      console.log('');
    }
  }

  async function browseRemote(acc) {
    const apiKey = info.readApiKey(rootDir, acc.domain);
    if (!apiKey) {
      console.log(chalk.yellow('⚠️  No API key in profile.json.'));
      return;
    }
    busy(`Reading ${acc.domain}`);
    const results = await accountApi.listRemoteResources(acc.domain, apiKey);
    for (;;) {
      console.log('');
      console.log(chalk.cyan(`☁️  Resources on ${acc.domain}`));
      const choices = [];
      for (const res of accountApi.REMOTE_RESOURCES) {
        const r = results[res.key];
        const count = r.error ? chalk.red(r.error) : chalk.white.bold(String(r.count));
        console.log(`   ${res.icon} ${res.label.padEnd(16)} ${count}`);
        choices.push({ name: `${res.icon} ${res.label} (${r.error ? 'error' : r.count})`, value: res.key, disabled: r.error || !r.count ? (r.error ? 'not readable' : 'none') : false });
      }
      choices.push(new inquirer.Separator());
      choices.push({ name: '← Back', value: BACK });
      const key = await pick('Open a type:', choices);
      if (key === BACK) return;
      const res = accountApi.REMOTE_RESOURCES.find((r) => r.key === key);
      const r = results[key];
      console.log('');
      console.log(chalk.cyan(`${res.icon} ${res.label} on ${acc.domain}${r.count > r.items.length ? chalk.gray(`  (first ${r.items.length} of ${r.count})`) : ''}`));
      for (const item of r.items) {
        const state = item.active === false ? chalk.red('  inactive') : '';
        console.log(`   ${chalk.white(item.code || item.id)}${item.name && item.name !== item.code ? chalk.gray(`  ${item.name}`) : ''}${item.detail ? chalk.gray(`  ${item.detail}`) : ''}${state}`);
      }
    }
  }

  function printCheck(result) {
    if (!result) return null;
    if (result.keyWorks === false) {
      console.log(chalk.red(`❌ ${result.message}`));
      return null;
    }
    if (result.keyWorks === null) {
      console.log(chalk.yellow(`⚠️  ${result.message}`));
      return null;
    }
    if (!result.user) {
      console.log(chalk.yellow(`⚠️  ${result.message}`));
      return { name: null, email: null, isAdmin: false, access: 'limited' };
    }
    const u = result.user;
    const accessText = { admin: 'admin: everything', 'admin-scoped': 'admin key limited to its scopes', roles: 'the permissions of its roles' }[u.access] || u.access;
    console.log(chalk.green('✅ The key works.'));
    console.log(`   Acts as: ${chalk.white.bold(u.name || '(no name)')} ${chalk.gray(u.email || '')}${u.status && u.status !== 'Active' ? chalk.yellow(`  [${u.status}]`) : ''}`);
    console.log(`   Access:  ${accessText}${u.roles.length ? chalk.gray(`  roles: ${u.roles.join(', ')}`) : ''}`);
    return u;
  }

  async function checkKey(domain) {
    const apiKey = info.readApiKey(rootDir, domain);
    if (!apiKey) {
      console.log(chalk.yellow('⚠️  No API key in profile.json.'));
      return null;
    }
    busy(`Checking the key on ${domain}`);
    return printCheck(await accountApi.checkKey(domain, apiKey));
  }

  async function setKey(domain) {
    const acc = info.describeAccount(rootDir, domain);
    if (acc.production) console.log(chalk.magenta(`⚠️  ${domain} looks like a production account: use a key with only the roles the work needs.`));
    console.log(chalk.gray('   Create one in the app: avatar menu › Security › API Keys › New. It is shown once.'));
    for (;;) {
      const apiKey = await askKey(`API key for ${domain} (stored in accounts/${domain}/profile.json, never shown; empty = cancel):`);
      if (!apiKey) {
        console.log(chalk.gray('   Key unchanged.'));
        return null;
      }
      let result;
      try {
        busy(`Checking the key on ${domain}`);
        result = await actions.saveKey({ rootDir, domain, apiKey });
      } catch (err) {
        console.log(chalk.red(`❌ ${err.message}`));
        return null;
      }
      if (result.ignore === 'tracked') console.log(chalk.red('   ⚠️  profile.json is committed in this repository: remove it from git (git rm --cached profile.json) and revoke old keys.'));
      console.log(chalk.green(`   ✓ Key saved to accounts/${domain}/profile.json`));
      const me = printCheck(result.check);
      if (result.check.keyWorks !== false) return me;
      if (!(await confirm('Try another key?', true))) return null;
    }
  }

  function gitPull(acc) {
    console.log(chalk.cyan(`\n📥 git pull in accounts/${acc.domain}…`));
    try {
      actions.gitPull({ rootDir, domain: acc.domain, stdio: 'inherit' });
      console.log(chalk.green(`✅ ${acc.domain} is up to date.`));
    } catch (err) {
      console.log(chalk.red(`❌ git pull failed: ${err.message}`));
    }
  }

  async function gitPush(acc) {
    const blocker = actions.pushBlocker(acc);
    if (blocker) {
      console.log(chalk.red(`❌ ${blocker}`));
      return;
    }
    console.log(chalk.cyan(`\n📋 Changes in accounts/${acc.domain}:`));
    console.log(actions.gitStatus({ rootDir, domain: acc.domain }));
    const message = await ask('Commit message (empty = cancel):');
    if (!message) {
      console.log(chalk.gray('   Nothing pushed.'));
      return;
    }
    if (acc.production && !(await confirm(`${acc.domain} looks like production. Push anyway?`, false))) return;
    try {
      const result = actions.gitPush({ rootDir, domain: acc.domain, message, stdio: 'inherit' });
      if (result.note) console.log(chalk.yellow(`   ${result.note}`));
      console.log(chalk.green(result.pushed ? `✅ ${acc.domain} pushed.` : `✅ ${acc.domain} committed.`));
    } catch (err) {
      console.log(chalk.red(`❌ push failed: ${err.message}`));
    }
  }

  // Returns the new domain, or null when nothing was created.
  async function addAccount() {
    console.log('');
    console.log(chalk.cyan.bold('➕ Add an account'));
    const domain = await ask('Account domain (e.g. name.prolibu.com; empty = cancel):', {
      validate: (v) => {
        const d = v.trim();
        if (!d) return true;
        if (!info.isValidDomain(d)) return 'Use a domain such as name.prolibu.com.';
        if (fs.existsSync(info.accountDir(rootDir, d))) return `accounts/${d} already exists: pick it from the list.`;
        return true;
      },
    });
    if (!domain) return null;
    if (info.isLikelyProduction(domain)) console.log(chalk.magenta(`   ${domain} looks like a production account.`));

    const repo = await ask('Git repository URL of the account (empty = start an empty folder):', {
      validate: (v) => (v.trim().startsWith('-') ? 'That is not a URL.' : true),
    });
    let initGit = true;
    if (!repo) initGit = await confirm('Initialize an empty git repository in it?', true);
    console.log(chalk.gray('   Create a key in the app: avatar menu › Security › API Keys › New. It is shown once.'));
    const apiKey = await askKey(`API key for ${domain} (stored in accounts/${domain}/profile.json, never shown; empty = set it later):`);

    let result;
    try {
      if (repo) console.log(chalk.cyan(`\n📥 Cloning ${actions.redactUrls(repo)} into accounts/${domain}/…`));
      if (apiKey) busy(`Checking the key on ${domain}`);
      result = await actions.createAccount({ rootDir, domain, repo, apiKey, initGit, stdio: 'inherit' });
    } catch (err) {
      console.log(chalk.red(`❌ ${err.message}`));
      return null;
    }
    if (result.gitignoreCreated) console.log(chalk.green('   ✓ .gitignore created'));
    if (result.ignore === 'added') console.log(chalk.green('   ✓ profile*.json added to .gitignore'));
    if (result.ignore === 'tracked') console.log(chalk.red('   ⚠️  profile.json is committed in this repository: the key in it is public. Revoke it and remove the file from git.'));
    if (result.keySaved) {
      console.log(chalk.green(`   ✓ Key saved to accounts/${domain}/profile.json`));
      printCheck(result.check);
    } else if (result.ignore !== 'tracked') {
      console.log(chalk.yellow(`   No key yet: paste it in accounts/${domain}/profile.json or use "Set API key" in the account menu.`));
    }
    const acc = info.describeAccount(rootDir, domain);
    console.log(chalk.green(`\n✅ Account '${domain}' added.`) + chalk.gray(`  ${countsSummary(acc)}`));
    return domain;
  }

  return { rootDir, mainMenu, accountMenu, addAccount };
}
