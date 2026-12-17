// Local web page for the accounts: an HTTP server bound to 127.0.0.1 that serves web/index.html
// and a small JSON API over cli/core/accountInfo, accountActions, sync and api/accountClient.
//
// Safety: the server only answers requests whose Host is this computer, and every /api call
// must carry the random token printed in the page URL (so another site open in the browser
// cannot call it). No response ever contains an API key.
//
// A site or a design draft shown inside the page comes from /preview/<key>/… (workspace.js):
// that key opens one folder and is not the page token, so previewed code cannot call /api.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const info = require('../../core/accountInfo');
const actions = require('../../core/accountActions');
const sync = require('../../core/sync');
const accountApi = require('../../../api/accountClient');
const jobs = require('./jobs');
const topics = require('./ai/topics');
const { createManager } = require('./ai/manager');
const workspace = require('./workspace');
const scriptRun = require('./scriptRun');
const syncCommon = require('../../core/sync/common');
const dataModel = require('../../core/dataModel');
const { UsageError, createClient } = require('../../../.claude/skills/_shared/prolibu-api');
const designer = require('../../../.claude/skills/prolibu-designer-agent/scripts/designer');
const designDoc = require('./design');

const PAGE = path.join(__dirname, 'web', 'index.html');
const MAX_BODY = 64 * 1024;
// A saved file travels as JSON: room for 1 MB of text and its escapes.
const FILE_BODY = 3 * 1024 * 1024;

// Cobalt (Prolibu's design system), its tokens, the Phosphor icons, the Geist font and the code
// editor (Monaco) are served from node_modules so the page works without an account and
// without internet.
const NODE_MODULES = path.join(__dirname, '..', '..', '..', 'node_modules');
const VENDOR = {
  cobalt: path.join(NODE_MODULES, '@prolibu-suite', 'cobalt-core', 'dist', 'cobalt'),
  tokens: path.join(NODE_MODULES, '@prolibu-suite', 'cobalt-tokens', 'build', 'css'),
  phosphor: path.join(NODE_MODULES, '@phosphor-icons', 'core', 'assets'),
  fonts: path.join(NODE_MODULES, 'geist', 'dist', 'fonts'),
  marked: path.join(NODE_MODULES, 'marked', 'lib'),
  dompurify: path.join(NODE_MODULES, 'dompurify', 'dist'),
  monaco: path.join(NODE_MODULES, 'monaco-editor', 'min'),
};
// A site's page loads Cobalt from the account it is published on (/ui/static/cobalt/…). The
// local preview answers those paths with the packages above.
const PLATFORM_STATIC = [['/ui/static/cobalt/tokens/', 'tokens'], ['/ui/static/cobalt/cobalt/', 'cobalt']];
const MIME = {
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.json': 'application/json', '.map': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.png': 'image/png',
};

function serveFile(res, root, encoded, headers = {}) {
  let rel;
  try { rel = decodeURIComponent(encoded); } catch { return false; }
  if (rel.split('/').some((p) => p === '..' || p === '')) return false;
  const file = path.resolve(root, rel);
  if (!file.startsWith(root + path.sep)) return false;
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size, 'Cache-Control': 'public, max-age=86400', ...headers });
  fs.createReadStream(file).pipe(res);
  return true;
}

function serveVendor(res, pathname) {
  const m = /^\/vendor\/([a-z]+)\/(.+)$/.exec(pathname);
  if (!m || !VENDOR[m[1]]) return false;
  return serveFile(res, VENDOR[m[1]], m[2]);
}

// Cobalt for a previewed site. The preview may run without an origin of its own (a sandboxed
// iframe), and module scripts and fonts are only loaded across origins with this header.
function servePlatformStatic(res, pathname) {
  const hit = PLATFORM_STATIC.find(([prefix]) => pathname.startsWith(prefix));
  return Boolean(hit) && serveFile(res, VENDOR[hit[1]], pathname.slice(hit[0].length), { 'Access-Control-Allow-Origin': '*' });
}
const DEFAULT_PORT = 4848;

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

function readBody(req, max = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > max) {
        reject(new actions.ActionError('Request too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) return resolve({});
      try {
        const parsed = JSON.parse(text);
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(new actions.ActionError('The request body is not valid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

// A raw upload (an image), capped; the cap answers 413 before anything is written.
// The rest of an oversized body is read and dropped so the browser gets the 413, not a reset.
function readRaw(req, max) {
  const tooBig = () => Object.assign(new actions.ActionError('The image is larger than 5 MB.'), { status: 413 });
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length']) > max) { req.resume(); req.on('end', () => reject(tooBig())); return; }
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= max) chunks.push(chunk);
    });
    req.on('end', () => (size > max ? reject(tooBig()) : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}

const ATTACH_PATH = /^\/api\/accounts\/([^/]+)\/ai\/topics\/([a-z0-9-]+)\/attachments(?:\/([^/]+))?$/;
const IMAGE_CT = { '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

function isLocalHost(host) {
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host || '');
}

// The page loads a site's preview from this second name for the same server, so the site runs
// in an origin of its own: it cannot read what the page keeps, and nothing here takes a token.
function isPreviewHost(host) {
  return /^preview\.localhost(:\d+)?$/i.test(host || '');
}

function meta() {
  return {
    localTypes: info.LOCAL_RESOURCE_TYPES.map((t) => ({ key: t.key, label: t.label })),
    remoteTypes: accountApi.REMOTE_RESOURCES.map((r) => ({ key: r.key, label: r.label })),
    syncTypes: sync.describeTypes(),
  };
}

const names = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);
// The objects a person picked in the Publish dialog: name, and the two yeses it may carry.
const picks = (v) => (Array.isArray(v) ? v.filter((o) => o && typeof o === 'object' && typeof o.name === 'string')
  .map((o) => ({ name: o.name, accept: o.accept === true, reactivate: o.reactivate === true })) : []);

// Errors of the data model and of the custom-fields engine are the person's to read (a name, a
// conflict, a missing key), not a crash of this server.
function readable(fn) {
  return async (...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      if (err && (err.known || err instanceof UsageError)) throw Object.assign(new actions.ActionError(err.message), { status: err.status || 400 });
      throw err;
    }
  };
}

// Each route is [method, path, handler, options]. options.maxBody raises the body cap.
// dataModelOpts lets the tests drive the data model's engine (fetch, clock, waits).
function makeRoutes(rootDir, baseUrlFor, ai, previewSecret, dataModelOpts = {}) {
  const account = (domain) => {
    if (!info.listAccountNames(rootDir).includes(domain)) {
      const err = new actions.ActionError(`No account '${domain}' under accounts/.`);
      err.status = 404;
      throw err;
    }
    return info.describeAccount(rootDir, domain);
  };
  const keyed = (domain) => {
    if (!info.isValidDomain(domain)) throw new actions.ActionError('The folder name is not a domain: the CLI cannot call it.');
    const apiKey = info.readApiKey(rootDir, domain);
    if (!apiKey) throw new actions.ActionError('No API key in profile.json. Set one first.');
    return apiKey;
  };
  const ctxFor = (domain, needKey) => {
    const apiKey = needKey ? keyed(domain) : (info.isValidDomain(domain) ? info.readApiKey(rootDir, domain) : null);
    return { rootDir, domain, apiKey, baseUrl: baseUrlFor ? baseUrlFor(domain) : undefined };
  };
  // The data model calls the account through the skills' client, which builds https://<domain>
  // URLs; a test points them at its stand-in.
  const dmOpts = (domain) => {
    const base = baseUrlFor ? baseUrlFor(domain) : null;
    const fetchImpl = dataModelOpts.fetchImpl || (base ? (u, init) => fetch(String(u).replace(`https://${domain}`, base), init) : undefined);
    return { ...dataModelOpts, fetchImpl };
  };
  // The platform's ✦ designer (prolibu-designer-agent): its brands, and the brand of a new draft.
  const designerClient = (domain) => { keyed(domain); return createClient({ domain, rootDir, fetchImpl: dmOpts(domain).fetchImpl || globalThis.fetch, stderr: { write() {} } }); };
  const designerCall = async (client, what, fn) => {
    try { return await fn(); } catch (err) { throw Object.assign(new actions.ActionError(`${what}: ${client.redact(err && err.message)}`), { status: 502 }); }
  };
  const designerBrands = (client) => designerCall(client, 'The designer\'s brands could not be read', () => designer.designerBrands(client));
  // Writes into the draft's brand/ what the designer loads for that brand, and keeps it in design.json.
  const brandDraft = async (client, domain, name, brand) => {
    try {
      await designer.brandContext(client, { rootDir, domain, workspace: brand.workspace, out: path.join('accounts', domain, 'design', name, 'brand') });
    } catch (err) { throw new Error(client.redact(err && err.message)); }
    workspace.setDesignBrand(rootDir, domain, name, { workspace: brand.workspace, name: brand.name });
  };
  // The ✦ designer of a draft that is an editor document, for its topic in the AI panel.
  ai.useDesigners((domain, name) => {
    const dir = workspace.itemDir(rootDir, domain, 'design', name);
    if (!designDoc.hasDocument(dir) || !designDoc.available()) return null;
    return designDoc.createDesigner({
      dir,
      listBrands: () => designerBrands(designerClient(domain)),
      agentInstructions: () => designer.designerInstructions(designerClient(domain)),
      selectBrand: async (id) => {
        const client = designerClient(domain);
        const brand = (await designerBrands(client)).find((b) => b.workspace === String(id));
        if (!brand) throw new Error('That brand is not one the designer offers: call list_brands for the ids.');
        await brandDraft(client, domain, name, brand);
        return { name: brand.name };
      },
    });
  });

  return [
    ['GET', /^\/api\/accounts$/, async () => ({ accountsDir: info.accountsRoot(rootDir), accounts: info.listAccounts(rootDir), meta: meta() })],
    ['POST', /^\/api\/accounts$/, async (m, body) => {
      const result = await actions.createAccount({ rootDir, domain: body.domain, repo: body.repo, apiKey: body.apiKey, initGit: body.initGit !== false, stdio: 'pipe' });
      return [201, { ...result, account: info.describeAccount(rootDir, result.domain) }];
    }],
    ['GET', /^\/api\/accounts\/([^/]+)$/, async (m) => account(m[1])],
    ['GET', /^\/api\/accounts\/([^/]+)\/check$/, async (m) => { account(m[1]); return accountApi.checkKey(m[1], keyed(m[1])); }],
    ['GET', /^\/api\/accounts\/([^/]+)\/remote$/, async (m, body, url) => {
      account(m[1]);
      const only = (url.searchParams.get('types') || '').split(',').filter(Boolean);
      const apiKey = keyed(m[1]);
      const list = only.length ? accountApi.REMOTE_RESOURCES.filter((r) => only.includes(r.key)) : accountApi.REMOTE_RESOURCES;
      const rows = await Promise.all(list.map((r) => accountApi.listRemoteResource(m[1], apiKey, r)));
      return { domain: m[1], resources: Object.fromEntries(rows.map((r) => [r.key, r])) };
    }],
    ['POST', /^\/api\/accounts\/([^/]+)\/key$/, async (m, body) => { account(m[1]); dataModel.forget(m[1]); return actions.saveKey({ rootDir, domain: m[1], apiKey: body.apiKey }); }],
    ['GET', /^\/api\/accounts\/([^/]+)\/status$/, async (m) => { account(m[1]); return { domain: m[1], status: actions.gitStatus({ rootDir, domain: m[1] }) }; }],
    ['POST', /^\/api\/accounts\/([^/]+)\/pull$/, async (m) => { account(m[1]); return actions.gitPull({ rootDir, domain: m[1] }); }],
    ['POST', /^\/api\/accounts\/([^/]+)\/push$/, async (m, body) => { account(m[1]); return actions.gitPush({ rootDir, domain: m[1], message: body.message }); }],
    ['GET', /^\/api\/accounts\/([^/]+)\/sync\/([a-zA-Z]+)$/, async (m) => {
      account(m[1]);
      if (!sync.byKey[m[2]]) throw Object.assign(new actions.ActionError(`Unknown type '${m[2]}'.`), { status: 404 });
      return sync.compare(m[2], ctxFor(m[1], false));
    }],
    ['POST', /^\/api\/accounts\/([^/]+)\/sync\/([a-zA-Z]+)\/(pull|push)$/, async (m, body) => {
      const acc = account(m[1]);
      const type = sync.byKey[m[2]];
      if (!type) throw Object.assign(new actions.ActionError(`Unknown type '${m[2]}'.`), { status: 404 });
      if (!(m[3] === 'pull' ? type.canPull : type.canPush)) throw new actions.ActionError(`${type.label} cannot be ${m[3] === 'pull' ? 'pulled' : 'pushed'} from here.${type.hint ? ` ${type.hint}` : ''}`);
      const ctx = ctxFor(m[1], true);
      const opts = { names: names(body.names), log: null };
      const verb = m[3];
      const what = opts.names.length ? `${opts.names.length} ${type.label.toLowerCase()}` : `all ${type.label.toLowerCase()}`;
      const title = `${verb === 'pull' ? 'Pull' : 'Push'} ${what} ${verb === 'pull' ? 'from' : 'to'} ${acc.domain}`;
      const job = jobs.start(title, (log) => sync[verb](m[2], ctx, { ...opts, log }));
      return [202, { job: jobs.view(job) }];
    }],
    // ─── Data model: one file per object in accounts/<domain>/objects/, and Publish ───
    // Reading the platform and writing local files need no confirmation; publish runs only the
    // objects the person previewed and agreed to in the dialog (dataModel.publish checks that).
    ['GET', /^\/api\/accounts\/([^/]+)\/datamodel$/, readable(async (m, body, url) => {
      account(m[1]);
      return dataModel.state(rootDir, m[1], { since: url.searchParams.get('since') || null, opts: dmOpts(m[1]) });
    })],
    ['POST', /^\/api\/accounts\/([^/]+)\/datamodel\/refresh$/, readable(async (m) => {
      account(m[1]);
      keyed(m[1]);
      await dataModel.refreshRemote(rootDir, m[1], dmOpts(m[1]));
      return dataModel.state(rootDir, m[1], { opts: dmOpts(m[1]) });
    })],
    ['POST', /^\/api\/accounts\/([^/]+)\/datamodel\/pull$/, readable(async (m, body) => { account(m[1]); keyed(m[1]); return dataModel.pull(rootDir, m[1], names(body.objects), dmOpts(m[1])); })],
    ['POST', /^\/api\/accounts\/([^/]+)\/datamodel\/new$/, readable(async (m, body) => { account(m[1]); return [201, dataModel.createDraft(rootDir, m[1], { object: body.object, kind: body.kind })]; })],
    ['POST', /^\/api\/accounts\/([^/]+)\/datamodel\/preview$/, readable(async (m, body) => {
      account(m[1]);
      keyed(m[1]);
      const list = picks(body.objects);
      if (!list.length) throw new actions.ActionError('Pick at least one object.');
      return dataModel.preview(rootDir, m[1], list, dmOpts(m[1]));
    })],
    ['POST', /^\/api\/accounts\/([^/]+)\/datamodel\/publish$/, readable(async (m, body) => {
      const acc = account(m[1]);
      keyed(m[1]);
      const list = picks(body.objects);
      if (!list.length) throw new actions.ActionError('Pick at least one object.');
      const title = `Publish ${list.length === 1 ? list[0].name : `${list.length} objects`} to ${acc.domain}`;
      const job = jobs.start(title, (log, j) => dataModel.publish(rootDir, m[1], list, { ...dmOpts(m[1]), log }, j), { kind: 'datamodel' });
      return [202, { job: jobs.view(job) }];
    })],
    ['GET', /^\/api\/accounts\/([^/]+)\/datamodel\/([A-Za-z][A-Za-z0-9]*)\/file$/, readable(async (m) => { account(m[1]); return dataModel.readFile(rootDir, m[1], m[2]); })],
    ['POST', /^\/api\/accounts\/([^/]+)\/datamodel\/([A-Za-z][A-Za-z0-9]*)\/file$/, readable(async (m, body) => { account(m[1]); return dataModel.writeFile(rootDir, m[1], m[2], { text: body.text, baseMtime: body.baseMtime }); }), { maxBody: FILE_BODY }],
    ['DELETE', /^\/api\/accounts\/([^/]+)\/datamodel\/([A-Za-z][A-Za-z0-9]*)$/, readable(async (m) => { account(m[1]); return dataModel.deleteFile(rootDir, m[1], m[2]); })],
    // ─── AI conversations (topics per account, stored in the account folder) ───
    ['GET', /^\/api\/accounts\/([^/]+)\/ai\/topics$/, async (m) => { account(m[1]); return { who: ai.who, topics: topics.listTopics(rootDir, m[1]) }; }],
    ['POST', /^\/api\/accounts\/([^/]+)\/ai\/topics$/, async (m, body) => {
      account(m[1]);
      try {
        return [201, topics.createTopic({ rootDir, domain: m[1], title: body.title, resources: body.resources, who: ai.who })];
      } catch (err) { throw new actions.ActionError(err.message); }
    }],
    ['GET', /^\/api\/accounts\/([^/]+)\/ai\/topics\/([a-z0-9-]+)$/, async (m) => {
      account(m[1]);
      const topic = topics.getTopic(rootDir, m[1], m[2]);
      if (!topic) throw Object.assign(new actions.ActionError('No such topic.'), { status: 404 });
      return { ...topic, who: ai.who, live: ai.status(m[1], m[2]) };
    }],
    ['POST', /^\/api\/accounts\/([^/]+)\/ai\/topics\/([a-z0-9-]+)$/, async (m, body) => {
      account(m[1]);
      try {
        const entry = topics.updateTopic(rootDir, m[1], m[2], { ...body, touch: body.status !== undefined || body.title !== undefined || body.resources !== undefined });
        if (body.status === 'closed') ai.close(m[1], m[2]);
        return entry;
      } catch (err) { throw new actions.ActionError(err.message); }
    }],
    ['POST', /^\/api\/accounts\/([^/]+)\/ai\/topics\/([a-z0-9-]+)\/messages$/, async (m, body) => {
      account(m[1]);
      if (!info.isValidDomain(m[1])) throw new actions.ActionError('The folder name is not a domain: the agent needs a real account.');
      try {
        return [202, await ai.send({ domain: m[1], slug: m[2], text: body.text, context: workspace.describeContext(rootDir, m[1], body.context), attachments: Array.isArray(body.attachments) ? body.attachments.map(String) : [], permissionMode: body.permissionMode, scopeEdits: typeof body.scopeEdits === 'boolean' ? body.scopeEdits : undefined, model: body.model === undefined ? undefined : (body.model || null), effort: body.effort === undefined ? undefined : (body.effort || null) })];
      } catch (err) { throw Object.assign(new actions.ActionError(err.message), { status: err.status || 400 }); }
    }],
    ['GET', /^\/api\/accounts\/([^/]+)\/ai\/topics\/([a-z0-9-]+)\/events$/, async (m, body, url) => {
      account(m[1]);
      const after = Number.parseInt(url.searchParams.get('after') || '0', 10) || 0;
      const wait = url.searchParams.has('wait') ? Number.parseInt(url.searchParams.get('wait'), 10) || 0 : undefined;
      return ai.events(m[1], m[2], after, wait);
    }],
    ['POST', /^\/api\/accounts\/([^/]+)\/ai\/topics\/([a-z0-9-]+)\/answer$/, async (m, body) => {
      account(m[1]);
      if (!body.requestId || !['allow', 'deny'].includes(body.behavior)) throw new actions.ActionError('requestId and behavior (allow | deny) are needed.');
      try { return ai.answer(m[1], m[2], String(body.requestId), { behavior: body.behavior, answers: body.answers, message: body.message }); } catch (err) { throw new actions.ActionError(err.message); }
    }],
    ['POST', /^\/api\/accounts\/([^/]+)\/ai\/topics\/([a-z0-9-]+)\/stop$/, async (m) => { account(m[1]); return ai.stop(m[1], m[2]); }],
    ['DELETE', /^\/api\/accounts\/([^/]+)\/ai\/topics\/([a-z0-9-]+)$/, async (m) => {
      account(m[1]);
      ai.close(m[1], m[2]);
      try { return topics.deleteTopic(rootDir, m[1], m[2]); } catch (err) { throw new actions.ActionError(err.message); }
    }],
    ['POST', /^\/api\/accounts\/([^/]+)\/ai\/topics\/([a-z0-9-]+)\/end$/, async (m) => { account(m[1]); return ai.close(m[1], m[2]); }],
    ['GET', /^\/api\/ai\/account$/, async () => ai.account()],
    ['GET', /^\/api\/ai\/limits$/, async () => ai.limits()],
    ['GET', /^\/api\/ai\/templates$/, async () => ({ templates: require('./ai/templates') })],
    ['GET', /^\/api\/accounts\/([^/]+)\/ai\/usage$/, async (m) => { account(m[1]); return topics.usage(rootDir, m[1]); }],
    // ─── The page's editor: files of one script, site or design draft ───
    ['GET', /^\/api\/accounts\/([^/]+)\/work\/design$/, async (m) => { account(m[1]); return { designs: workspace.listDesigns(rootDir, m[1]) }; }],
    ['GET', /^\/api\/accounts\/([^/]+)\/work\/(scripts|sites)$/, async (m) => { account(m[1]); return { items: workspace.listItems(rootDir, m[1], m[2]) }; }],
    ['GET', /^\/api\/accounts\/([^/]+)\/design\/brands$/, async (m) => { account(m[1]); return { brands: await designerBrands(designerClient(m[1])) }; }],
    ['POST', /^\/api\/accounts\/([^/]+)\/work\/design$/, async (m, body) => {
      account(m[1]);
      if (!designDoc.available()) throw new actions.ActionError(designDoc.NOT_INSTALLED);
      const fields = { title: body.title, type: body.type, document: await designDoc.newDocument(String(body.title || '').trim().slice(0, 80) || 'Design') };
      if (!body.brand) return [201, workspace.createDesign(rootDir, m[1], fields)];
      // Only a brand the designer offers; its name comes from there, never from the page.
      const client = designerClient(m[1]);
      const brand = (await designerBrands(client)).find((b) => b.workspace === String(body.brand));
      if (!brand) throw new actions.ActionError('That brand is not one the designer offers. Reload the list of brands.');
      const meta = workspace.createDesign(rootDir, m[1], { ...fields, brand: { workspace: brand.workspace, name: brand.name } });
      // The draft exists either way: without its brand/ folder the designer is told to load it.
      try {
        await brandDraft(client, m[1], meta.name, brand);
        return [201, workspace.designMeta(workspace.itemDir(rootDir, m[1], 'design', meta.name), meta.name)];
      } catch (err) {
        return [201, { ...meta, brandError: err.message }];
      }
    }],
    ['POST', /^\/api\/accounts\/([^/]+)\/work\/design\/([^/]+)\/comments$/, async (m, body) => { account(m[1]); return [201, workspace.addComment(rootDir, m[1], m[2], body, topics.currentUser(rootDir))]; }],
    ['POST', /^\/api\/accounts\/([^/]+)\/work\/design\/([^/]+)\/comments\/([a-f0-9]{12})$/, async (m, body) => { account(m[1]); return workspace.changeComment(rootDir, m[1], m[2], m[3], body); }],
    ['POST', /^\/api\/accounts\/([^/]+)\/work\/design\/([^/]+)\/pages$/, async (m) => { account(m[1]); return [201, workspace.addPage(rootDir, m[1], m[2])]; }],
    // A new script or site: a folder laid out from its skill. A name the account already has is
    // refused, so that the next Push cannot overwrite a record nobody pulled. remoteChecked says
    // whether the account could be asked (null: no key).
    ['POST', /^\/api\/accounts\/([^/]+)\/work\/(scripts|sites)$/, async (m, body) => {
      account(m[1]);
      const code = workspace.itemCode(body.name);
      const ctx = ctxFor(m[1], false);
      let remoteChecked = null;
      if (code && ctx.apiKey) {
        const model = m[2] === 'scripts' ? 'script' : 'site';
        let existing = null;
        try {
          existing = await syncCommon.getOrNull(ctx, `/v2/${model}/${encodeURIComponent(code)}?select=_id`);
          remoteChecked = true;
        } catch { remoteChecked = false; }
        if (existing) throw Object.assign(new actions.ActionError(`${m[1]} already has a ${model} called ${code}. Pull it from the list instead of creating it again.`), { status: 409 });
      }
      return [201, { ...workspace.createItem(rootDir, m[1], m[2], { name: body.name }), remoteChecked }];
    }],
    // The Run panel of a script: check (GET), run as a job (POST), the script's latest log lines.
    ['GET', /^\/api\/accounts\/([^/]+)\/work\/scripts\/([^/]+)\/run$/, readable(async (m) => {
      account(m[1]);
      keyed(m[1]);
      workspace.itemDir(rootDir, m[1], 'scripts', m[2]);
      return scriptRun.check(rootDir, m[1], m[2], dmOpts(m[1]));
    })],
    ['POST', /^\/api\/accounts\/([^/]+)\/work\/scripts\/([^/]+)\/run$/, readable(async (m, body) => {
      const acc = account(m[1]);
      keyed(m[1]);
      workspace.itemDir(rootDir, m[1], 'scripts', m[2]);
      const pairs = scriptRun.queryPairs(body.query);
      const push = body.push === true;
      const ctx = ctxFor(m[1], true);
      const job = jobs.start(`${push ? 'Push and run' : 'Run'} ${m[2]} on ${acc.domain}`, (log) => scriptRun.run(rootDir, m[1], m[2], { pairs, push, log, ctx, opts: dmOpts(m[1]) }), { kind: 'run' });
      return [202, { job: jobs.view(job) }];
    })],
    ['GET', /^\/api\/accounts\/([^/]+)\/work\/scripts\/([^/]+)\/logs$/, readable(async (m) => {
      account(m[1]);
      keyed(m[1]);
      workspace.itemDir(rootDir, m[1], 'scripts', m[2]);
      return scriptRun.logs(rootDir, m[1], m[2], dmOpts(m[1]));
    })],
    ['GET', /^\/api\/accounts\/([^/]+)\/work\/(scripts|sites|design)\/([^/]+)\/tree$/, async (m) => {
      account(m[1]);
      const out = { ...workspace.tree(rootDir, m[1], m[2], m[3]), preview: workspace.previewPath(previewSecret, rootDir, m[1], m[2], m[3]) };
      if (m[2] === 'design') {
        out.design = workspace.designMeta(workspace.itemDir(rootDir, m[1], m[2], m[3]), m[3]);
        // The live pages are not files: their changes count too.
        if (out.design.pageSigs) out.sig = crypto.createHash('sha1').update(`${out.sig}:${out.design.pageSigs.join()}`).digest('hex').slice(0, 16);
      }
      return out;
    }],
    ['GET', /^\/api\/accounts\/([^/]+)\/work\/(scripts|sites|design)\/([^/]+)\/file$/, async (m, body, url) => { account(m[1]); return workspace.readFile(rootDir, m[1], m[2], m[3], url.searchParams.get('path')); }],
    ['POST', /^\/api\/accounts\/([^/]+)\/work\/(scripts|sites|design)\/([^/]+)\/file$/, async (m, body) => { account(m[1]); return workspace.writeFile(rootDir, m[1], m[2], m[3], body); }, { maxBody: FILE_BODY }],
    ['DELETE', /^\/api\/accounts\/([^/]+)\/work\/(scripts|sites|design)\/([^/]+)$/, async (m, body, url) => {
      const domain = m[1], kind = m[2], name = m[3];
      account(domain);
      workspace.deleteItem(rootDir, domain, kind, name);
      if (url.searchParams.get('cloud') === 'true' && kind !== 'design') {
        const apiKey = info.readApiKey(rootDir, domain);
        if (!apiKey) throw new actions.ActionError('No API key for this account — cannot delete from the platform.');
        const ctx = { rootDir, domain, apiKey };
        const mod = kind === 'scripts' ? require('../../core/sync/scripts') : require('../../core/sync/sites');
        await mod.deleteRemote(ctx, name);
      }
      return { ok: true };
    }],
    ['GET', /^\/api\/jobs\/([0-9]+)$/, async (m) => {
      const job = jobs.get(m[1]);
      if (!job) throw Object.assign(new actions.ActionError('No such job.'), { status: 404 });
      return jobs.view(job);
    }],
  ];
}

function createServer({ rootDir, token, baseUrlFor, runtimeFactory, authStatus, usageProbe, usageMinMs, dataModelOpts }) {
  // A scripted runtime (the tests) gets no usage probe unless it brings one.
  const ai = createManager({ rootDir, runtimeFactory: runtimeFactory || require('./ai/claudeRuntime').createSession, authStatus, usageProbe: usageProbe || (runtimeFactory ? null : require('./ai/claudeRuntime').fetchUsage), usageMinMs });
  // Derived from the page token, so a preview left open still loads after a restart.
  const previewSecret = crypto.createHmac('sha256', token || crypto.randomBytes(16)).update('preview').digest();
  const routes = makeRoutes(rootDir, baseUrlFor, ai, previewSecret, dataModelOpts);
  const server = http.createServer(async (req, res) => {
    try {
      const previewHost = isPreviewHost(req.headers.host);
      if (!previewHost && !isLocalHost(req.headers.host)) return send(res, 403, { error: 'Only reachable from this computer.' });
      const url = new URL(req.url, 'http://127.0.0.1');
      if (previewHost && !/^\/(preview|vendor|ui\/static)\//.test(url.pathname)) return send(res, 404, { error: 'Only previews are served on this address.' });
      // The page, at / and at every address of the app (/<account>/<tab>/…), which the page itself
      // routes. Only a navigation gets it (a GET that asks for HTML), outside the server's own
      // paths: /favicon.ico or a mistyped /api/… still answers 404.
      const appAddress = req.method === 'GET' && /text\/html/i.test(req.headers.accept || '') && !/^\/(api|vendor|preview|ui\/static)(\/|$)/.test(url.pathname);
      if (url.pathname === '/' || url.pathname === '/index.html' || appAddress) {
        if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed.' });
        const page = fs.readFileSync(PAGE);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': page.length, 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'" });
        return res.end(page);
      }
      if (url.pathname.startsWith('/vendor/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed.' });
        if (serveVendor(res, url.pathname)) return undefined;
        return send(res, 404, { error: 'Not found. Run npm install to get the design system packages.' });
      }
      if (url.pathname.startsWith('/preview/') || url.pathname.startsWith('/ui/static/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed.' });
        if (url.pathname.startsWith('/preview/')) return workspace.servePreview(res, url.pathname, { rootDir, secret: previewSecret });
        if (servePlatformStatic(res, url.pathname)) return undefined;
        return send(res, 404, { error: 'Not found.' });
      }
      if (!url.pathname.startsWith('/api/')) return send(res, 404, { error: 'Not found.' });
      const att = ATTACH_PATH.exec(url.pathname);
      // An <img> cannot send a header, so showing an attachment also accepts the token in ?t=.
      const tokenOk = token && (req.headers['x-ui-token'] === token || (att && att[3] && req.method === 'GET' && url.searchParams.get('t') === token));
      if (!tokenOk) return send(res, 401, { error: 'Open the page from the link the terminal printed.' });
      if (att) {
        const [, domain, slug, file] = att;
        if (!info.listAccountNames(rootDir).includes(domain)) return send(res, 404, { error: `No account '${domain}' under accounts/.` });
        if (file) {
          if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed.' });
          let full;
          try { full = topics.attachmentPath(rootDir, domain, slug, file); } catch { return send(res, 404, { error: 'Not found.' }); }
          if (!fs.existsSync(full)) return send(res, 404, { error: 'Not found.' });
          const data = fs.readFileSync(full);
          res.writeHead(200, { 'Content-Type': IMAGE_CT[path.extname(file)] || 'application/octet-stream', 'Content-Length': data.length, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" });
          return res.end(data);
        }
        if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed.' });
        const buf = await readRaw(req, topics.MAX_IMAGE_BYTES);
        try { return send(res, 201, topics.saveAttachment(rootDir, domain, slug, buf)); } catch (err) { throw new actions.ActionError(err.message); }
      }
      let pathMatched = false;
      for (const [method, re, handler, options] of routes) {
        const m = re.exec(url.pathname);
        if (!m) continue;
        pathMatched = true;
        if (req.method !== method) continue;
        const body = method === 'POST' ? await readBody(req, options && options.maxBody) : {};
        const out = await handler(m, body, url);
        if (Array.isArray(out)) return send(res, out[0], out[1]);
        return send(res, 200, out);
      }
      return send(res, pathMatched ? 405 : 404, { error: pathMatched ? 'Method not allowed.' : 'Not found.' });
    } catch (err) {
      if (res.headersSent) return res.end();
      const known = err instanceof actions.ActionError || (err && err.status === 409);
      if (!known) console.error(`[ui] ${err && err.stack ? err.stack : err}`);
      const status = err && Number.isInteger(err.status) && err.status >= 400 ? err.status : (known ? 400 : 500);
      send(res, status, { error: known || status < 500 ? err.message : 'Unexpected error; see the terminal.' });
    }
  });
  server.ai = ai;
  return server;
}

// Listens on the wanted port, or on a free one when it is taken.
function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('error', onError);
      if (err.code === 'EADDRINUSE' && port !== 0) return resolve(listen(server, 0));
      reject(err);
    };
    server.once('error', onError);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', onError);
      resolve(server.address().port);
    });
  });
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
      : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // The URL is printed anyway.
  }
}

// The page token survives restarts (tmp/ is git-ignored, the file is readable only by this user),
// so a tab left open reconnects by itself when npm run ui starts again on the same port.
function pageToken(rootDir) {
  const file = path.join(rootDir, 'tmp', 'ui-token');
  try { const t = fs.readFileSync(file, 'utf8').trim(); if (/^[0-9a-f]{32}$/.test(t)) return t; } catch { /* first run */ }
  const t = crypto.randomBytes(16).toString('hex');
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, t, { mode: 0o600 }); } catch { /* use it for this run only */ }
  return t;
}

async function start(flags = {}) {
  const chalk = (await import('chalk')).default;
  const rootDir = process.cwd();
  const token = pageToken(rootDir);
  const server = createServer({ rootDir, token });
  const wanted = Number.parseInt(flags.port, 10);
  const port = await listen(server, Number.isInteger(wanted) && wanted > 0 ? wanted : DEFAULT_PORT);
  const url = `http://127.0.0.1:${port}/?t=${token}`;
  console.log('');
  console.log(chalk.cyan.bold('🌐 Prolibu CLI web page') + chalk.gray(`   accounts in ${info.accountsRoot(rootDir)}`));
  console.log(`   ${chalk.white.underline(url)}`);
  console.log(chalk.gray('   Only this computer can reach it. Press Ctrl+C to stop.'));
  // A failure inside one request or agent session is printed and the server keeps serving the
  // page; before, it ended the process and the page only saw "Failed to fetch".
  const report = (kind) => (err) => console.error(chalk.red(`\n⚠ ${kind}: ${err && err.stack ? err.stack.split('\n').slice(0, 4).join('\n') : err}`) + chalk.gray('\n   The server keeps running.'));
  process.on('uncaughtException', report('Unexpected error'));
  // The SDK warns on every "Never ask" session that canUseTool is skipped: that is the point of the mode.
  process.removeAllListeners('warning');
  process.on('warning', (w) => { if (w && w.code !== 'CLAUDE_SDK_CAN_USE_TOOL_SHADOWED') console.warn(`${w.name}: ${w.message}`); });
  process.on('unhandledRejection', report('Unhandled promise rejection'));
  if (flags.open !== false) openBrowser(url);
  else console.log(chalk.gray('   Open the link above in your browser.'));
  await new Promise((resolve) => {
    const stop = () => {
      server.ai.closeAll();
      server.close();
      resolve();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  console.log(chalk.gray('\nStopped.'));
}

module.exports = { createServer, listen, start, openBrowser, pageToken, DEFAULT_PORT };
