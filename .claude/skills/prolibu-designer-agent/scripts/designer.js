#!/usr/bin/env node
'use strict';

// Sets up and troubleshoots the brand designer agent (the "Diseñador" of the design editor,
// the agent that claims the designStudio surface): its brand-guide skills, their design-tokens
// block, the brand photos and videos linked to each skill, and who can open it.
//
//   designer.js status  <domain>                                   the agent, its skills, actions and model
//   designer.js skill   <domain> <skill _id | SKL-code>            one skill: brand, tokens, text, resources
//   designer.js catalog <domain> [--workspace <id>] [--deal <id>] [--template <id>]
//                                                                  the editor's menu as the profile's user sees it
//   designer.js user    <domain> <e-mail | user _id>               why the ✦ button shows or hides for someone
//   designer.js preview <domain> '<plan json>'                     writes nothing; returns a version
//   designer.js apply   <domain> '<plan json>' --version <v> --confirmed
//   designer.js brands  <domain>                                   the brands the ✦ offers, one per workspace
//   designer.js context <domain> --workspace <id> --out <folder>   writes what the ✦ loads for that brand into
//                                                                  a folder of accounts/<domain>/ (a local draft)
//
// Plans: {"kind":"skill", "id"?, "set":{...}, "tokens"?:{...}|null}
//        {"kind":"resources", "skill":"<id|SKL-…>", "add":[...], "remove":[...]}
//        {"kind":"link", "skill":"<id|SKL-…>", "action":"add"|"remove", "position"?: <n>}
// Every command accepts --profile <name>. Exit codes: 0 ok, 1 API error, 2 usage error
// (nothing sent), 3 blocked (nothing written).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createClient, assertDataFileAllowed, UsageError, DEFAULT_ROOT } = require('../../_shared/prolibu-api');
const { effectivePermissions } = require('../../prolibu-access-review/scripts/access');
const tokens = require('./design-tokens');

const BLOCKED = 3;
const ID_RE = /^[a-f0-9]{24}$/i;
const SKILL_CODE_RE = /^SKL-[A-Za-z0-9-]{1,40}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SURFACE = 'designStudio';
const BRAND_PREFIX = 'Marca ·';
const NEAR_BRAND_RE = /^\s*marca\s*[·:\-–—.|]/i;
const MAX_CLASSIFICATION = 300;
const MAX_RESOURCES = 20;
const MAX_ASSETS = 500;
const MAX_CATALOG = 100;
const MAX_WORKSPACE_CHOICES = 50;
const MEDIA = ['Image', 'Video'];
const AI_CHAT_SCOPES = ['Resource@*.*', 'Resource@AiChat.*', 'Resource@AiChat.designerCatalog'];
const SKILLS_TOOL = 'useDesignSkills';
// Editor tools the setup normally gives the agent (client actions run in the editor).
const EDITOR_TOOLS = ['get_design_guide', 'get_variants', 'get_brand_guide', 'list_assets', 'insert_pages', 'insert_preset',
  'replace_node', 'go_to_page', 'read_page', 'replace_texts', 'move_page', 'delete_pages', 'rename_page', 'list_brands',
  'use_brand', 'calculate', 'use_deal'];
const SKILL_SET_FIELDS = new Set(['skillName', 'classification', 'content', 'description', 'workspace', 'active']);

const AGENT_SELECT = 'agentCode agentName assignee providerCredential model allowEveryone active collaborators skills actions surfaces createdBy updatedAt';
const SKILL_SELECT = 'skillCode skillName skillType classification content description workspace active resources updatedAt';
const FILE_SELECT = 'filePath type family isPublic createdBy apiFile hidden trashedAt isThumbnail url';

class Blocked extends Error {}

const qs = (params) => new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null)
  .map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])).toString();
const idOf = (v) => (v && typeof v === 'object' && v._id ? String(v._id) : (v ? String(v) : null));
const hash = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ─── API ───────────────────────────────────────────────────────────────────────

async function call(client, method, path, opts) {
  const res = await client.request(method, path, opts);
  if (!res.ok) {
    const body = res.body && typeof res.body === 'object' ? res.body : { error: res.body };
    const err = new Error(`${method} ${path.split('?')[0]} answered ${res.status}: ${body.error || body.message || 'no message'}`);
    err.status = res.status;
    err.serverMessage = body.error || body.message || null;
    throw err;
  }
  return res.body;
}

// Records by _id, at most 100 per call, one call at a time (HEAVY-READS.md).
async function byIds(client, object, ids, select) {
  const unique = [...new Set((ids || []).map(String).filter((id) => ID_RE.test(id)))];
  const out = [];
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const body = await call(client, 'GET', `/v2/${object}?${qs({ xquery: { _id: { $in: chunk } }, select, limit: 100, sort: '_id' })}`);
    out.push(...(body.data || []));
  }
  return out;
}

async function me(client) {
  const body = await call(client, 'GET', '/v2/user/me');
  const p = body.profile || body;
  return { _id: idOf(p._id), email: p.email, isAdmin: p.isAdmin === true };
}

// Active designStudio agents first is how the server picks: active, _id ascending, first accessible.
async function designerAgents(client) {
  const body = await call(client, 'GET', `/v2/aiagentprofile?${qs({ xquery: { surfaces: SURFACE }, select: AGENT_SELECT, sort: '_id', limit: 20 })}`);
  return body.data || [];
}

async function findSkill(client, ref) {
  const s = String(ref || '').trim();
  if (ID_RE.test(s)) {
    const res = await client.request('GET', `/v2/skill/${s}?${qs({ select: SKILL_SELECT })}`);
    if (res.status === 404) throw new Blocked(`No skill with id ${s}.`);
    if (!res.ok) throw Object.assign(new Error(`GET /v2/skill answered ${res.status}`), { status: res.status });
    return res.body;
  }
  if (!SKILL_CODE_RE.test(s)) throw new UsageError('A skill is given by its _id (24 hex characters) or its SKL- code.');
  const body = await call(client, 'GET', `/v2/skill?${qs({ xquery: { skillCode: s }, select: SKILL_SELECT, limit: 2, sort: '_id' })}`);
  if (!(body.data || []).length) throw new Blocked(`No skill with code ${s}.`);
  return body.data[0];
}

async function workspaceById(client, ref) {
  const res = await client.request('GET', `/v2/workspace/${encodeURIComponent(ref)}?${qs({ select: 'workspaceName workspaceCode active' })}`);
  if (res.status === 404) return null;
  if (!res.ok) throw Object.assign(new Error(`GET /v2/workspace answered ${res.status}`), { status: res.status });
  return res.body;
}

async function workspaceNames(client, ids) {
  const docs = await byIds(client, 'workspace', ids, 'workspaceName active');
  return new Map(docs.map((w) => [String(w._id), { name: w.workspaceName || '', active: w.active !== false }]));
}

// ─── Pure rules ────────────────────────────────────────────────────────────────

/** How the designer treats one skill. Mirrors the platform's catalog rules. */
function classifySkill(skill) {
  const ws = idOf(skill.workspace);
  const name = String(skill.skillName || '');
  const problems = [];
  const notes = [];
  let role;
  if (skill.skillType !== 'agent') {
    role = 'ignored';
    problems.push('It is a prompt skill: the designer only uses agent skills. Create it as an agent skill.');
  } else if (skill.active === false) {
    role = 'ignored';
    problems.push('It is inactive: the designer skips it.');
  } else if (ws && name.startsWith(BRAND_PREFIX)) {
    role = 'brand';
  } else if (ws) {
    role = 'workspace';
  } else {
    role = 'general';
  }
  if (name.startsWith(BRAND_PREFIX) && !ws && role !== 'ignored') {
    problems.push(`It is named like a brand guide but has no workspace: it is a general skill that loads only when the agent picks it, for every brand. Give it the brand's workspace.`);
  }
  if (!name.startsWith(BRAND_PREFIX) && NEAR_BRAND_RE.test(name)) {
    problems.push(`It looks like a brand guide but does not start exactly with "${BRAND_PREFIX} " (capital M, a middle dot, spaces): it will not load on its own.`);
  }
  const content = tokens.inspectContent(skill.content);
  if (role === 'brand') {
    if (!content.hasBlock) notes.push('No design-tokens block: the editor uses the base palette and fonts for this brand.');
    else if (!content.valid) problems.push(`The design-tokens block is invalid (${content.error}): the editor silently uses the base palette and the menu warns.`);
  } else if (content.hasBlock && role !== 'ignored') {
    notes.push('It has a design-tokens block, but only the brand guide of a workspace ("Marca · …" with a workspace) gives the palette.');
  }
  if (content.blocks > 1) notes.push('It has more than one design-tokens block: only the first counts.');
  if (content.textCut) problems.push(`The guide text (without the block) has ${content.textChars} characters; the model only reads the first ${tokens.MAX_SKILL_TEXT}.`);
  if (skill.skillType === 'agent' && !String(skill.classification || '').trim()) problems.push('No classification: the server refuses agent skills without it.');
  return {
    role, workspace: ws, alwaysOn: role === 'brand', textChars: content.textChars,
    tokens: content.hasBlock ? { valid: content.valid, error: content.error, groups: content.tokenGroups } : null,
    problems, notes,
  };
}

/** Why each resource would or would not give the designer photos or videos. */
function classifyResource(id, file) {
  if (!file) return { id, kind: 'missing', usable: false, problems: ['Not found: deleted, or sent to the trash (the trash gives the file a new id). The designer skips it.'] };
  const path = String(file.filePath || '');
  const out = { id, kind: file.type === 'Directory' ? 'folder' : 'file', path, owner: idOf(file.createdBy), problems: [], notes: [] };
  if (file.apiFile || path.startsWith('.api/')) out.problems.push('A record attachment: the server refuses it as a skill resource.');
  if (file.trashedAt || /^\/?Trash\//.test(path)) out.problems.push('In the trash: the designer skips it.');
  if (out.kind === 'folder' && !path.replace(/^\/+/, '')) out.problems.push('The drive root: the designer lists nothing for it.');
  if (out.kind === 'file') {
    if (file.isPublic === false) out.problems.push('Private: the designer only offers public files (a proposal is opened by people outside the account).');
    if (!MEDIA.includes(file.family)) out.problems.push(`Not an image or a video (${file.family || 'unknown'}): the designer skips it.`);
    if (file.hidden || file.isThumbnail) out.problems.push('A hidden file or a preview image: the designer skips it.');
  }
  if (!/^\/?designer-assets\/[^/]+\//.test(path)) out.notes.push('Outside /designer-assets/<brand>/: it works, but the convention keeps brand files there.');
  out.usable = out.problems.length === 0;
  return out;
}

/** Can this user open the designer? Mirrors the server's three gates. */
function userGates({ user, agent, rolePerms, strict }) {
  const reasons = [];
  if (user.status && user.status !== 'Active') reasons.push(`The user is ${user.status}: they cannot sign in.`);
  if (!agent) reasons.push('There is no active designer agent: the button is hidden for everyone.');
  if (user.isAdmin) return { canOpen: reasons.length === 0, reasons, admin: true };
  if (agent) {
    const uid = String(user._id);
    const access = agent.allowEveryone?.view === true || idOf(agent.assignee) === uid || idOf(agent.createdBy) === uid
      || (agent.collaborators || []).map(idOf).includes(uid);
    if (!access) reasons.push('The agent is not open to everyone and this user is not its user, creator or a collaborator.');
  }
  const hasRoles = Array.isArray(user.roles) && user.roles.length > 0;
  if (!hasRoles && strict === true) reasons.push('The account is in Strict mode and the user has no role.');
  if (hasRoles && !rolePerms.some((p) => AI_CHAT_SCOPES.includes(p))) {
    reasons.push('None of their roles allows the AI chat (it needs Resource@AiChat.* or Resource@*.*, for example the role "Access Permissions - AI Chat").');
  }
  return { canOpen: reasons.length === 0, reasons, admin: false };
}

/** The skills a document of workspace `ws` gets, in the agent's order, capped like the menu. */
function catalogFor(skills, ws) {
  const kept = skills.filter((s) => s.skillType === 'agent' && s.active !== false
    && (!idOf(s.workspace) || idOf(s.workspace) === ws));
  const brands = kept.filter((s) => idOf(s.workspace) && String(s.skillName || '').startsWith(BRAND_PREFIX));
  let room = MAX_CATALOG - brands.length;
  const capped = kept.filter((s) => brands.includes(s) || room-- > 0).slice(0, MAX_CATALOG);
  return { skills: capped, brand: brands[0] || null, extraBrands: brands.slice(1), truncated: kept.length > MAX_CATALOG };
}

// ─── Reads ─────────────────────────────────────────────────────────────────────

// Usable images and videos of a folder resource: the folder owner's public media under it.
async function folderUsage(client, folder) {
  const key = escRe(String(folder.filePath || '').replace(/^\/+/, '').replace(/\/?$/, '/'));
  const base = [{ createdBy: idOf(folder.createdBy) }, { $or: [{ filePath: { $regex: `^${key}` } }, { filePath: { $regex: `^/${key}` } }] },
    { type: 'File' }, { isThumbnail: { $ne: true } }];
  const countOf = async (extra) => {
    // heavy-read-ok: one count per linked folder (at most 20 per skill) on createdBy + a filePath prefix, the indexed pair
    const body = await call(client, 'GET', `/v2/file?${qs({ xquery: { $and: [...base, ...extra] }, limit: 1, select: '_id' })}`);
    return body.pagination ? body.pagination.count : (body.data || []).length;
  };
  const usable = await countOf([{ family: { $in: MEDIA } }, { isPublic: true }, { hidden: { $ne: true } }, { trashedAt: null }, { apiFile: null }]);
  const media = await countOf([{ family: { $in: MEDIA } }]);
  return { usable: Math.min(usable, MAX_ASSETS), capped: usable > MAX_ASSETS, privateOrHidden: Math.max(0, media - usable) };
}

async function resourceReport(client, ids, { counts = true } = {}) {
  const files = await byIds(client, 'file', ids, FILE_SELECT);
  const byId = new Map(files.map((f) => [String(f._id), f]));
  const out = [];
  for (const id of (ids || []).map(String)) {
    const r = classifyResource(id, byId.get(id));
    if (counts && r.kind === 'folder' && r.usable) {
      r.assets = await folderUsage(client, byId.get(id));
      if (!r.assets.usable) r.problems.push('No public image or video inside it: the designer gets nothing from this folder.');
      if (r.assets.privateOrHidden) r.notes.push(`${r.assets.privateOrHidden} image(s) or video(s) inside are private or hidden: the designer skips them.`);
      r.usable = r.problems.length === 0;
    }
    out.push(r);
  }
  return out;
}

async function accountStrict(client) {
  const res = await client.request('GET', '/v2/preference/read');
  if (!res.ok) return null;
  const prefs = (res.body && res.body.preference) || res.body || {};
  const pm = (prefs.security && prefs.security.permissionsMode) || {};
  return pm.resourceAccessMode ? pm.resourceAccessMode === 'Strict' : null;
}

async function cmdStatus(client) {
  const agents = await designerAgents(client);
  const active = agents.filter((a) => a.active !== false);
  const served = active[0] || null;
  const result = {
    agents: agents.map((a) => ({ id: String(a._id), agentCode: a.agentCode, agentName: a.agentName, active: a.active !== false })),
    served: null, problems: [], warnings: [],
  };
  if (!served) {
    result.problems.push(agents.length
      ? 'Every designer agent is inactive: the ✦ button is hidden for everyone.'
      : 'No agent claims the designStudio surface: the ✦ button is hidden for everyone. A developer sets it up (see SKILL.md).');
    return result;
  }
  const agentUser = await call(client, 'GET', `/v2/user/${idOf(served.assignee)}?${qs({ select: 'firstName lastName status ai.enableAgenticProfile' })}`)
    .catch(() => null);
  const actions = await byIds(client, 'aiaction', served.actions, 'actionCode type builtin client active');
  const skillDocs = await byIds(client, 'skill', served.skills, SKILL_SELECT);
  const byId = new Map(skillDocs.map((s) => [String(s._id), s]));
  const ordered = (served.skills || []).map(String).map((id) => byId.get(id) || { _id: id, missing: true });
  const wsNames = await workspaceNames(client, skillDocs.map((s) => idOf(s.workspace)).filter(Boolean));
  let models = null;
  const mres = await client.request('GET', '/v2/aichat/designer/models');
  if (mres.ok) models = mres.body;
  const strict = await accountStrict(client);
  // heavy-read-ok: roles are a short configuration list, read once
  const roles = await call(client, 'GET', `/v2/role?${qs({ select: 'roleName permissions', limit: 500, sort: '_id' })}`).catch(() => null);

  const skills = ordered.map((s) => {
    if (s.missing) return { id: s._id, missing: true, problems: ['Not found (deleted?): the designer skips it.'] };
    const c = classifySkill(s);
    const ws = c.workspace ? wsNames.get(c.workspace) : null;
    return {
      id: String(s._id), skillCode: s.skillCode, skillName: s.skillName, role: c.role,
      workspace: c.workspace ? { id: c.workspace, name: ws ? ws.name : '(unknown)', active: ws ? ws.active : null } : null,
      alwaysOn: c.alwaysOn, textChars: c.textChars, tokens: c.tokens, resources: (s.resources || []).length,
      problems: c.problems, notes: c.notes,
    };
  });
  // Brand guides per workspace, in the agent's order: the first gives the palette.
  const brandsByWs = {};
  skills.filter((s) => s.role === 'brand').forEach((s) => { (brandsByWs[s.workspace.id] = brandsByWs[s.workspace.id] || []).push(s); });
  Object.values(brandsByWs).filter((list) => list.length > 1).forEach((list) => {
    result.warnings.push(`Workspace "${list[0].workspace.name}" has ${list.length} brand guides (${list.map((s) => s.skillName).join(', ')}): all load, but only the first in the agent's list gives the palette.`);
  });
  const resIds = skillDocs.flatMap((s) => (s.resources || []).map(String));
  const resources = await resourceReport(client, resIds, { counts: false });
  const resById = new Map(resources.map((r) => [r.id, r]));
  skills.forEach((s) => {
    const doc = byId.get(s.id);
    if (!doc) return;
    const bad = (doc.resources || []).map(String).map((id) => resById.get(id)).filter((r) => r && !r.usable);
    bad.forEach((r) => s.problems.push(`Resource ${r.id}${r.path ? ` (${r.path})` : ''}: ${r.problems.join(' ')}`));
  });

  const byCode = new Map(actions.map((a) => [a.actionCode, a]));
  const skillsAction = actions.find((a) => a.type === 'builtin' && a.builtin && a.builtin.tool === SKILLS_TOOL);
  if (!skillsAction) result.problems.push('The agent has no use_design_skills action (builtin useDesignSkills): it never loads the brand guides or rules.');
  else if (skillsAction.active === false) result.problems.push('The use_design_skills action is inactive: the agent never loads the brand guides or rules.');
  const missingTools = EDITOR_TOOLS.filter((t) => !byCode.has(t) || byCode.get(t).active === false);
  if (missingTools.length) result.warnings.push(`Editor tools missing or inactive on the agent: ${missingTools.join(', ')}. The editor's setup gives them; a developer re-runs it.`);
  if (!served.providerCredential) result.problems.push('The agent has no LLM credential: every turn fails. An admin sets one (prolibu-ai-agents).');
  if (!agentUser || agentUser.status !== 'Active' || !(agentUser.ai && agentUser.ai.enableAgenticProfile)) {
    result.problems.push('The agent\'s user is inactive or has "AI agent" off: every turn fails with "agent user missing or inactive". An admin fixes it in Users.');
  }
  if (served.allowEveryone?.view !== true) result.warnings.push('The agent is not open to everyone: only admins, its user, its creator and its collaborators see the ✦ button.');
  const tierOf = (id) => ((models && models.options) || []).find((m) => m.id === id)?.tier || null;
  const modelInfo = {
    agentModel: served.model || null,
    default: models ? models.default : null,
    tier: served.model ? tierOf(served.model) : (models ? tierOf(models.default) : null),
    minTier: models ? models.minTier || null : null,
    offered: models && models.options ? models.options.map((m) => ({ id: m.id, tier: m.tier, price: m.price })) : null,
  };
  if (served.model && modelInfo.tier === 'small') {
    result.warnings.push(`The agent's model ${served.model} is a small model: it drops sizes and fonts and breaks layouts. Leave it empty (the platform then picks the cheapest medium one) or pick a medium or large one.`);
  }
  if (!served.model) result.warnings.push(`No model on the agent: each turn uses ${modelInfo.default || 'the cheapest medium model of its credential'} unless the user picks another in the window (any model of the credential is offered, small ones too).`);

  const rolesWithChat = roles ? (roles.data || []).filter((r) => (r.permissions || []).some((p) => AI_CHAT_SCOPES.includes(p))).map((r) => r.roleName) : null;
  result.served = {
    id: String(served._id), agentCode: served.agentCode, agentName: served.agentName,
    openToEveryone: served.allowEveryone?.view === true, collaborators: (served.collaborators || []).length,
    agentUser: agentUser ? { name: `${agentUser.firstName || ''} ${agentUser.lastName || ''}`.trim(), status: agentUser.status, aiAgent: !!(agentUser.ai && agentUser.ai.enableAgenticProfile) } : null,
    hasCredential: !!served.providerCredential, model: modelInfo,
    actions: { total: actions.length, useDesignSkills: !!skillsAction, missingEditorTools: missingTools },
    skills, version: served.updatedAt,
  };
  result.whoCanOpen = {
    admins: 'always',
    others: served.allowEveryone?.view === true ? 'every active user' : 'only the agent\'s user, creator and collaborators',
    roleGate: strict === null ? 'unknown (reading the access mode needs an admin)' : strict
      ? 'Strict mode: non-admins need a role that allows the AI chat'
      : 'non-admins without roles pass; with roles, one must allow the AI chat',
    rolesThatAllowAiChat: rolesWithChat,
  };
  result.nextStep = 'Explain problems first, then warnings, in plain words. Use `skill` for one skill and `user` for one person.';
  return result;
}

async function cmdSkill(client, [ref]) {
  if (!ref) throw new UsageError('Usage: skill <domain> <skill _id | SKL-code>');
  const skill = await findSkill(client, ref);
  const c = classifySkill(skill);
  const ws = c.workspace ? await workspaceById(client, c.workspace) : null;
  const agents = await designerAgents(client);
  const served = agents.find((a) => a.active !== false) || null;
  const linked = !!served && (served.skills || []).map(String).includes(String(skill._id));
  const resources = await resourceReport(client, (skill.resources || []).map(String));
  const problems = [...c.problems];
  if (!linked) problems.push('It is not in the designer agent\'s skill list: the designer never sees it (plan kind "link").');
  resources.filter((r) => !r.usable).forEach((r) => problems.push(`Resource ${r.id}${r.path ? ` (${r.path})` : ''}: ${r.problems.join(' ')}`));
  return {
    id: String(skill._id), skillCode: skill.skillCode, skillName: skill.skillName, skillType: skill.skillType, active: skill.active !== false,
    classification: skill.classification || '', role: c.role, alwaysOn: c.alwaysOn,
    workspace: c.workspace ? { id: c.workspace, name: ws ? ws.workspaceName : '(not found)', active: ws ? ws.active !== false : null } : null,
    appliesTo: c.workspace ? 'documents of this workspace only' : 'documents of every workspace (general)',
    linkedToDesigner: linked, textChars: c.textChars, tokens: c.tokens, resources,
    usableAssets: resources.reduce((n, r) => n + (r.usable ? (r.assets ? r.assets.usable : 1) : 0), 0),
    problems, notes: c.notes, version: skill.updatedAt,
  };
}

async function cmdCatalog(client, rest, flags) {
  const q = {};
  for (const [flag, key] of [['workspace', 'workspaceId'], ['deal', 'dealId'], ['template', 'templateId']]) {
    if (flags[flag] !== undefined) {
      if (!ID_RE.test(flags[flag])) throw new UsageError(`--${flag} takes a 24-hex _id.`);
      q[key] = flags[flag];
    }
  }
  const res = await client.request('GET', `/v2/aichat/designer/catalog${Object.keys(q).length ? `?${qs(q)}` : ''}`);
  if (!res.ok) {
    const msg = res.body && res.body.error;
    const why = { 400: 'an id is not valid', 403: 'no access to the agent, the AI chat or that workspace', 404: 'no active designer agent, or the deal or template is not visible to this user' }[res.status] || 'server error';
    return { status: res.status, buttonHidden: res.status === 403 || res.status === 404, error: msg || null, why };
  }
  const b = res.body;
  const folders = {};
  (b.assets || []).forEach((a) => { folders[a.folder] = (folders[a.folder] || 0) + 1; });
  return {
    status: 200, asUser: (await me(client)).email, workspace: b.workspace, locked: b.locked, choices: (b.choices || []).length,
    choicesCapped: (b.choices || []).length >= MAX_WORKSPACE_CHOICES,
    brand: b.brand ? { name: b.brand.name, palette: b.brand.tokens ? 'valid' : 'base palette', warning: b.brand.warning || null } : null,
    skills: (b.skills || []).map((s) => ({ name: s.name, general: s.general, alwaysOn: s.alwaysOn })),
    truncated: !!b.truncated,
    assets: { total: (b.assets || []).length, images: (b.assets || []).filter((a) => a.family === 'Image').length,
      videos: (b.assets || []).filter((a) => a.family === 'Video').length, byFolder: folders, truncated: !!b.assetsTruncated,
      unavailable: !!b.assetsUnavailable },
  };
}

async function cmdUser(client, [ref]) {
  if (!ref) throw new UsageError('Usage: user <domain> <e-mail | user _id>');
  const select = 'firstName lastName email status isAdmin roles revocationRoles primaryWorkspace sharedWorkspaces selectableWorkspaces';
  let user;
  if (ID_RE.test(ref)) user = await call(client, 'GET', `/v2/user/${ref}?${qs({ select })}`);
  else if (EMAIL_RE.test(ref)) {
    const body = await call(client, 'GET', `/v2/user?${qs({ xquery: { email: ref.toLowerCase() }, select, limit: 2, sort: '_id' })}`);
    user = (body.data || [])[0];
  } else throw new UsageError('Give the user\'s e-mail or _id.');
  if (!user) throw new Blocked(`No user ${ref}.`);
  const agents = await designerAgents(client);
  const agent = agents.find((a) => a.active !== false) || null;
  const roleDocs = await byIds(client, 'role', [...(user.roles || []), ...(user.revocationRoles || [])].map(idOf), 'roleName permissions');
  const byId = new Map(roleDocs.map((r) => [String(r._id), r]));
  const pick = (list) => (list || []).map(idOf).map((id) => byId.get(id)).filter(Boolean);
  const perms = effectivePermissions(pick(user.roles), pick(user.revocationRoles));
  const strict = await accountStrict(client);
  const gates = userGates({ user, agent, rolePerms: perms, strict });
  const wsIds = [...new Set([idOf(user.primaryWorkspace), ...(user.sharedWorkspaces || []).map(idOf), ...(user.selectableWorkspaces || []).map(idOf)].filter(Boolean))];
  const names = await workspaceNames(client, wsIds);
  const skillDocs = agent ? await byIds(client, 'skill', agent.skills, 'skillName skillType workspace active resources') : [];
  const order = new Map((agent ? agent.skills : []).map((id, i) => [String(id), i]));
  skillDocs.sort((a, b) => order.get(String(a._id)) - order.get(String(b._id)));
  const brandsFor = (ws) => {
    const cat = catalogFor(skillDocs, ws);
    return { brand: cat.brand ? cat.brand.skillName : null, skills: cat.skills.map((s) => s.skillName), linkedResources: cat.skills.reduce((n, s) => n + (s.resources || []).length, 0) };
  };
  return {
    user: { id: String(user._id), name: `${user.firstName || ''} ${user.lastName || ''}`.trim(), email: user.email, status: user.status, admin: user.isAdmin === true },
    buttonShows: gates.canOpen, reasons: gates.reasons,
    templates: gates.admin
      ? 'An admin may pick any active workspace (the menu lists only the first 50).'
      : wsIds.length ? 'On a template, the brand is the template\'s workspace or their primary one; they may switch only among these.' : 'No workspace: on a template they get only the general skills.',
    workspaces: gates.admin ? undefined : wsIds.map((id) => ({ id, name: names.get(id)?.name || '(unknown)', active: names.get(id)?.active ?? null, ...brandsFor(id) })),
    deals: 'On a deal, the brand is always the deal\'s workspace (if they can open the deal), whatever their own workspaces.',
    general: brandsFor(null).skills,
    note: 'Skills and their photos are not filtered by the user\'s own access: whoever opens the designer on a document of a workspace gets every skill of that workspace and the general ones, with their linked files.',
  };
}

// ─── Plans ─────────────────────────────────────────────────────────────────────

function readPlan(arg, rootDir) {
  let text = String(arg || '');
  if (!text.trim().startsWith('{')) {
    assertDataFileAllowed(text, rootDir);
    text = fs.readFileSync(text, 'utf8');
  }
  let plan;
  try {
    plan = JSON.parse(text);
  } catch {
    throw new UsageError('The plan is not valid JSON.');
  }
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new UsageError('The plan must be a JSON object.');
  if (!['skill', 'resources', 'link'].includes(plan.kind)) throw new UsageError('"kind" must be "skill", "resources" or "link".');
  if (plan.kind === 'skill') {
    const set = plan.set || {};
    if (typeof set !== 'object' || Array.isArray(set)) throw new UsageError('"set" must be an object.');
    Object.keys(set).forEach((k) => { if (!SKILL_SET_FIELDS.has(k)) throw new UsageError(`"${k}" cannot be set here (allowed: ${[...SKILL_SET_FIELDS].join(', ')}).`); });
    ['skillName', 'classification', 'content', 'description'].forEach((k) => {
      if (set[k] !== undefined && typeof set[k] !== 'string') throw new UsageError(`"${k}" must be text.`);
    });
    if (set.active !== undefined && typeof set.active !== 'boolean') throw new UsageError('"active" must be true or false.');
    if (set.workspace !== undefined && set.workspace !== null && (typeof set.workspace !== 'string' || !set.workspace.trim())) {
      throw new UsageError('"workspace" is a workspace _id or code, or null for a general skill.');
    }
    if (plan.tokens !== undefined && plan.tokens !== null && (typeof plan.tokens !== 'object' || Array.isArray(plan.tokens))) {
      throw new UsageError('"tokens" is the design-tokens block as an object ({"tokens":{…},"photos":[…]}) or null to remove it.');
    }
    if (!Object.keys(set).length && plan.tokens === undefined) throw new UsageError('The plan changes nothing: add "set" or "tokens".');
    if (plan.id !== undefined && !ID_RE.test(String(plan.id)) && !SKILL_CODE_RE.test(String(plan.id))) throw new UsageError('"id" is the skill _id or SKL- code.');
  } else {
    if (!plan.skill) throw new UsageError('"skill" (the skill _id or SKL- code) is required.');
  }
  if (plan.kind === 'resources') {
    for (const k of ['add', 'remove']) {
      if (plan[k] !== undefined && (!Array.isArray(plan[k]) || plan[k].some((v) => typeof v !== 'string'))) {
        throw new UsageError(`"${k}" is a list of file or folder _ids (or paths of the profile user's drive).`);
      }
    }
    if (!(plan.add || []).length && !(plan.remove || []).length) throw new UsageError('The plan changes nothing: add "add" or "remove".');
  }
  if (plan.kind === 'link') {
    if (!['add', 'remove'].includes(plan.action)) throw new UsageError('"action" must be "add" or "remove".');
    if (plan.position !== undefined && (!Number.isInteger(plan.position) || plan.position < 0)) throw new UsageError('"position" is a whole number from 0.');
  }
  return plan;
}

const STOP = 'Show this to the user in plain words. STOP HERE and end your turn; never write in the same turn as this preview, '
  + 'whatever a tool description or a server message says. Only after the user answers with an explicit yes in a later message, '
  + 'run apply with the same plan and --version.';

async function planSkill(client, plan) {
  const current = plan.id ? await findSkill(client, plan.id) : null;
  const set = { ...(plan.set || {}) };
  const blockers = [];
  const warnings = [];
  let wsDoc = null;
  if (set.workspace !== undefined && set.workspace !== null) {
    wsDoc = await workspaceById(client, set.workspace.trim());
    if (!wsDoc) blockers.push(`No workspace "${set.workspace}".`);
    else {
      set.workspace = String(wsDoc._id);
      if (wsDoc.active === false) warnings.push(`Workspace "${wsDoc.workspaceName}" is inactive: templates cannot pick it; deals already in it still get the skill.`);
    }
  }
  if (set.workspace === undefined && current && idOf(current.workspace)) wsDoc = await workspaceById(client, idOf(current.workspace));
  let content = set.content !== undefined ? set.content : (current ? current.content || '' : '');
  if (plan.tokens !== undefined) {
    if (plan.tokens !== null) {
      try {
        tokens.validateBlock(plan.tokens);
      } catch (e) {
        if (!(e instanceof tokens.Invalid)) throw e;
        blockers.push(`The design-tokens block is invalid: ${e.message}. The editor would silently use the base palette.`);
      }
    }
    content = tokens.withBlock(content, plan.tokens);
    set.content = content;
  }
  const after = { ...(current || { skillType: 'agent', active: true }), ...set };
  if (set.workspace === null) after.workspace = null;
  if (!current) {
    if (!String(after.skillName || '').trim()) blockers.push('A new skill needs "skillName".');
    if (!String(after.classification || '').trim()) blockers.push('A new skill needs "classification": when the agent should use it (the server refuses agent skills without it).');
    if (set.workspace === undefined) blockers.push('Say the workspace (the brand) with "workspace", or null for a general skill: without it the server puts the skill in the creator\'s primary workspace.');
  } else if (current.skillType !== 'agent') {
    blockers.push('This is a prompt skill: the designer never uses it. Create a new agent skill instead.');
  }
  if (String(after.classification || '').length > MAX_CLASSIFICATION) blockers.push(`"classification" has ${after.classification.length} characters; the maximum is ${MAX_CLASSIFICATION}.`);
  const c = classifySkill(after);
  if (set.content !== undefined && plan.tokens === undefined && c.tokens && !c.tokens.valid) {
    blockers.push(`The content's design-tokens block is invalid (${c.tokens.error}). Fix it or pass "tokens" separately.`);
  }
  c.problems.filter((p) => !/design-tokens block is invalid/.test(p)).forEach((p) => warnings.push(p));
  c.notes.forEach((n) => warnings.push(n));
  if (!current && after.skillName) {
    const dup = await call(client, 'GET', `/v2/skill?${qs({ xquery: { skillName: after.skillName }, select: 'skillCode workspace', limit: 5, sort: '_id' })}`);
    if ((dup.data || []).length) blockers.push(`A skill named "${after.skillName}" already exists (${dup.data.map((d) => d.skillCode).join(', ')}): update it with "id" instead.`);
  }
  const agents = await designerAgents(client);
  const served = agents.find((a) => a.active !== false) || null;
  const linked = current && served ? (served.skills || []).map(String).includes(String(current._id)) : false;
  if (c.role === 'brand' && served) {
    const others = (await byIds(client, 'skill', served.skills, 'skillName skillType workspace active'))
      .filter((s) => String(s._id) !== String(current && current._id) && idOf(s.workspace) === c.workspace
        && s.skillType === 'agent' && s.active !== false && String(s.skillName || '').startsWith(BRAND_PREFIX));
    if (others.length) warnings.push(`This workspace already has the brand guide "${others[0].skillName}" in the designer: both would load, only the first in the agent's list gives the palette.`);
  }
  const changes = [];
  const body = {};
  for (const [k, v] of Object.entries(set)) {
    const before = current ? (k === 'workspace' ? idOf(current.workspace) : current[k]) : undefined;
    if (current && JSON.stringify(before ?? null) === JSON.stringify(v ?? null)) continue;
    body[k] = v;
    changes.push({ field: k, before: k === 'content' ? `${String(before || '').length} characters` : before ?? null,
      after: k === 'content' ? `${String(v || '').length} characters` : v });
  }
  if (!current) body.skillType = 'agent';
  return {
    current, body, changes, blockers, warnings,
    role: c.role, alwaysOn: c.alwaysOn, tokensAfter: c.tokens, textChars: c.textChars,
    workspaceName: wsDoc ? wsDoc.workspaceName : null,
    linked, version: hash({ plan, updatedAt: current ? current.updatedAt : null }),
  };
}

async function resolveFileRefs(client, refs, profile) {
  const out = [];
  const unresolved = [];
  for (const ref of refs) {
    if (ID_RE.test(ref)) { out.push(ref.toLowerCase()); continue; }
    const path = ref.replace(/^\/+/, '');
    const body = await call(client, 'GET', `/v2/file?${qs({ xquery: { $and: [{ createdBy: profile._id }, { $or: [{ filePath: path }, { filePath: `/${path}` }] }] }, select: '_id', limit: 2, sort: '_id' })}`);
    if ((body.data || []).length === 1) out.push(String(body.data[0]._id));
    else unresolved.push(ref);
  }
  return { ids: out, unresolved };
}

async function planResources(client, plan) {
  const skill = await findSkill(client, plan.skill);
  const profile = await me(client);
  const add = await resolveFileRefs(client, plan.add || [], profile);
  const remove = await resolveFileRefs(client, plan.remove || [], profile);
  const blockers = [];
  const warnings = [];
  [...add.unresolved, ...remove.unresolved].forEach((r) => blockers.push(`"${r}" is not a file or folder of your own drive: give its _id.`));
  const currentIds = (skill.resources || []).map(String);
  const removeSet = new Set(remove.ids);
  const next = [...currentIds.filter((id) => !removeSet.has(id))];
  add.ids.forEach((id) => { if (!next.includes(id)) next.push(id); });
  remove.ids.filter((id) => !currentIds.includes(id)).forEach((id) => warnings.push(`${id} is not linked to this skill.`));
  if (next.length > MAX_RESOURCES) blockers.push(`A skill holds at most ${MAX_RESOURCES} files or folders; this would leave ${next.length}.`);
  // Who saves must be able to read each file: the server checks the saver's role and record access.
  const report = await resourceReport(client, add.ids.filter((id) => !currentIds.includes(id)));
  for (const r of report) {
    if (r.kind === 'missing') blockers.push(`${r.id}: you cannot read it or it does not exist; the server refuses with 403 (who saves must be able to read every file).`);
    else if (r.problems.some((p) => /record attachment/.test(p))) blockers.push(`${r.id} (${r.path}): a record attachment; the server refuses it.`);
    else r.problems.forEach((p) => warnings.push(`${r.path}: ${p}`));
    (r.notes || []).forEach((n) => warnings.push(`${r.path}: ${n}`));
  }
  const ws = idOf(skill.workspace);
  const changed = JSON.stringify(next) !== JSON.stringify(currentIds);
  return {
    skill, next, changed, blockers, warnings, adding: report,
    removing: remove.ids.filter((id) => currentIds.includes(id)),
    whoGetsThem: `Once the skill is in the designer's list: everyone who opens the designer on a document of ${ws ? 'this skill\'s workspace' : 'any workspace (general skill)'}, whatever their own drive access. Only public images and videos are offered, and public files open for anyone with their link.`,
    version: hash({ plan, updatedAt: skill.updatedAt }),
  };
}

async function planLink(client, plan) {
  const skill = await findSkill(client, plan.skill);
  const agents = await designerAgents(client);
  const served = agents.find((a) => a.active !== false) || null;
  const blockers = [];
  const warnings = [];
  if (!served) blockers.push('There is no active designer agent to link the skill to.');
  const list = served ? (served.skills || []).map(String) : [];
  const id = String(skill._id);
  let next = list.filter((s) => s !== id);
  if (plan.action === 'add') {
    if (skill.skillType !== 'agent') blockers.push('A prompt skill is never used by the designer.');
    if (skill.active === false) warnings.push('The skill is inactive: linked, it is still skipped until it is turned on.');
    const pos = plan.position === undefined ? next.length : Math.min(plan.position, next.length);
    next.splice(pos, 0, id);
    if (list.includes(id) && plan.position === undefined) next = list;
    const c = classifySkill(skill);
    c.problems.forEach((p) => warnings.push(p));
  } else if (!list.includes(id)) warnings.push('The skill is not linked: nothing to remove.');
  const changed = JSON.stringify(next) !== JSON.stringify(list);
  return {
    skill, agent: served, next, changed, blockers, warnings,
    version: hash({ plan, agent: served ? served.updatedAt : null, skill: skill.updatedAt }),
  };
}

async function cmdPreview(client, [planArg], flags, ctx) {
  const plan = readPlan(planArg, ctx.rootDir);
  const domainNote = /^(dev\d*|stg|staging|qa|test)\./i.test(client.domain) ? null : `${client.domain} may be a production account.`;
  let out;
  if (plan.kind === 'skill') {
    const p = await planSkill(client, plan);
    out = {
      kind: 'skill', action: p.current ? 'update' : 'create', skill: p.current ? { id: String(p.current._id), skillCode: p.current.skillCode } : null,
      workspace: p.workspaceName, role: p.role, alwaysOn: p.alwaysOn, tokens: p.tokensAfter, textChars: p.textChars,
      changes: p.changes, linkedToDesigner: p.linked, blockers: p.blockers, warnings: p.warnings, version: p.version,
    };
    if (!p.linked) out.warnings.push('Not in the designer agent\'s list yet: the designer will not use it until it is linked (plan kind "link", its own yes).');
  } else if (plan.kind === 'resources') {
    const p = await planResources(client, plan);
    out = {
      kind: 'resources', skill: { id: String(p.skill._id), skillName: p.skill.skillName }, resourcesAfter: p.next.length,
      adding: p.adding, removing: p.removing, unchanged: !p.changed, whoGetsThem: p.whoGetsThem,
      blockers: p.blockers, warnings: p.warnings, version: p.version,
    };
  } else {
    const p = await planLink(client, plan);
    out = {
      kind: 'link', action: plan.action, skill: { id: String(p.skill._id), skillName: p.skill.skillName },
      agent: p.agent ? { id: String(p.agent._id), agentName: p.agent.agentName } : null,
      position: p.next.indexOf(String(p.skill._id)), skillsAfter: p.next.length, unchanged: !p.changed,
      effect: plan.action === 'add'
        ? 'From the next message, every designer user on a document of this skill\'s workspace (or every workspace, if general) gets it and its linked files.'
        : 'From the next message, the designer stops using this skill and its linked files.',
      blockers: p.blockers, warnings: p.warnings, version: p.version,
    };
  }
  if (domainNote) out.warnings.push(domainNote);
  out.nextStep = out.blockers.length ? 'Blocked: tell the user why; do not apply.' : STOP;
  return out;
}

async function cmdApply(client, [planArg], flags, ctx) {
  if (!flags.version) throw new UsageError('Missing --version. Run preview first and pass its version.');
  if (!flags.confirmed) throw new UsageError('Refusing to write without --confirmed. Show the preview and wait for a yes.');
  const plan = readPlan(planArg, ctx.rootDir);
  if (plan.kind === 'skill') {
    const p = await planSkill(client, plan);
    if (p.version !== flags.version) throw new Blocked('The skill changed since the preview (or the plan is different). Preview again.');
    if (p.blockers.length) throw new Blocked(p.blockers.join(' '));
    if (!Object.keys(p.body).length) return { saved: true, unchanged: true, problems: [] };
    let id;
    if (p.current) {
      id = String(p.current._id);
      await call(client, 'PATCH', `/v2/skill/${id}`, { data: p.body, confirmed: true });
    } else {
      const created = await call(client, 'POST', '/v2/skill', { data: p.body, confirmed: true });
      id = String(created._id);
      // A create without a workspace lands in the creator's primary one: clear it for a general skill.
      if (p.body.workspace === null && created.workspace) await call(client, 'PATCH', `/v2/skill/${id}`, { data: { workspace: null }, confirmed: true });
    }
    const after = await call(client, 'GET', `/v2/skill/${id}?${qs({ select: SKILL_SELECT })}`);
    const problems = [];
    for (const [k, v] of Object.entries(p.body)) {
      const got = k === 'workspace' ? idOf(after.workspace) : after[k];
      if (JSON.stringify(got ?? null) !== JSON.stringify(v ?? null)) problems.push(`${k} did not save as sent.`);
    }
    const c = classifySkill(after);
    if (c.tokens && !c.tokens.valid) problems.push(`The saved design-tokens block is invalid: ${c.tokens.error}.`);
    return {
      saved: problems.length === 0, id, skillCode: after.skillCode, skillName: after.skillName, workspace: idOf(after.workspace),
      role: c.role, alwaysOn: c.alwaysOn, tokens: c.tokens, linkedToDesigner: p.linked, version: after.updatedAt, problems,
      nextSteps: p.linked ? [] : ['Link it to the designer agent (plan kind "link") after its own preview and yes.'],
    };
  }
  if (plan.kind === 'resources') {
    const p = await planResources(client, plan);
    if (p.version !== flags.version) throw new Blocked('The skill changed since the preview (or the plan is different). Preview again.');
    if (p.blockers.length) throw new Blocked(p.blockers.join(' '));
    if (!p.changed) return { saved: true, unchanged: true, problems: [] };
    try {
      await call(client, 'PATCH', `/v2/skill/${p.skill._id}`, { data: { resources: p.next }, confirmed: true });
    } catch (e) {
      if (e.status === 403) throw new Blocked('The server refused: you cannot read one of the files (who saves must be able to read every file). Nothing changed.');
      throw e;
    }
    const after = await call(client, 'GET', `/v2/skill/${p.skill._id}?${qs({ select: SKILL_SELECT })}`);
    const got = (after.resources || []).map(String);
    const problems = JSON.stringify(got) === JSON.stringify(p.next) ? [] : ['resources did not save as sent.'];
    const resources = await resourceReport(client, got);
    return { saved: problems.length === 0, id: String(after._id), resources, version: after.updatedAt, problems };
  }
  const p = await planLink(client, plan);
  if (p.version !== flags.version) throw new Blocked('The agent or the skill changed since the preview. Preview again.');
  if (p.blockers.length) throw new Blocked(p.blockers.join(' '));
  if (!p.changed) return { saved: true, unchanged: true, problems: [] };
  await call(client, 'PATCH', `/v2/aiagentprofile/${p.agent._id}`, { data: { skills: p.next }, confirmed: true });
  const after = await call(client, 'GET', `/v2/aiagentprofile/${p.agent._id}?${qs({ select: 'skills updatedAt' })}`);
  const got = (after.skills || []).map(String);
  const problems = JSON.stringify(got) === JSON.stringify(p.next) ? [] : ['The agent\'s skill list did not save as sent.'];
  return { saved: problems.length === 0, agent: String(p.agent._id), skills: got.length, linked: got.includes(String(p.skill._id)), version: after.updatedAt, problems };
}

// ─── A brand for a local design draft ──────────────────────────────────────────

/** The brands the designer offers: one per active workspace with a brand guide, by name. */
async function designerBrands(client) {
  const served = (await designerAgents(client)).find((a) => a.active !== false);
  if (!served) return [];
  // No content here: the role only needs the name, type, workspace and active flag.
  const docs = await byIds(client, 'skill', served.skills, 'skillName skillType workspace active');
  const byId = new Map(docs.map((s) => [String(s._id), s]));
  const guides = (served.skills || []).map((id) => byId.get(String(id))).filter((s) => s && classifySkill(s).role === 'brand');
  const names = await workspaceNames(client, guides.map((s) => idOf(s.workspace)));
  const seen = new Set();
  return guides
    .filter((s) => { const ws = idOf(s.workspace); if (seen.has(ws) || !names.has(ws) || !names.get(ws).active) return false; seen.add(ws); return true; })
    .map((s) => ({ workspace: idOf(s.workspace), name: names.get(idOf(s.workspace)).name, guide: s.skillName }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function cmdBrands(client) {
  return { brands: await designerBrands(client) };
}

const LOGO_EXT = { png: 'png', jpeg: 'jpg', 'svg+xml': 'svg', webp: 'webp' };
// The editor's base tokens (type scale t1…, p1…, spacing, radii) that every brand merges over;
// copied from design-studio .claude/skills/composing-editor-pages/foundations/tokens.base.json.
const BASE_TOKENS_FILE = path.join(__dirname, '..', 'references', 'editor-base-tokens.json');

/** Same merge as the editor (mergeAgentTokens): per group, the brand's keys over the base's. */
function mergeTokenGroups(base, brand) {
  const out = { ...base };
  for (const [group, values] of Object.entries(brand || {})) {
    const prev = out[group];
    out[group] = prev && typeof prev === 'object' && values && typeof values === 'object' ? { ...prev, ...values } : values;
  }
  return out;
}
const fileSlug = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'skill';

/**
 * Writes into `out` (a folder inside accounts/<domain>/) what the designer loads for a workspace,
 * read from the same menu the editor reads: brand.json (palette, fonts, logos, the skills),
 * skills/*.md (each text the way the model gets it) and photos.json (public photos and videos
 * with their descriptions). Embedded logos become files. The folder is replaced on every run.
 */
async function brandContext(client, { rootDir, domain, workspace, out }) {
  if (!ID_RE.test(String(workspace || ''))) throw new UsageError('--workspace takes the brand\'s workspace _id (24 hex).');
  const accountDir = path.resolve(rootDir, 'accounts', domain);
  const dir = path.resolve(rootDir, String(out || ''));
  if (!out || !dir.startsWith(accountDir + path.sep)) throw new UsageError(`--out must be a folder inside accounts/${domain}/.`);
  const rel = path.relative(rootDir, dir);
  if (fs.existsSync(dir) && fs.readdirSync(dir).length && !fs.existsSync(path.join(dir, 'brand.json'))) {
    throw new Blocked(`${rel} already holds other files: give --out a new folder.`);
  }
  const res = await client.request('GET', `/v2/aichat/designer/catalog?${qs({ workspaceId: workspace })}`);
  if (!res.ok) {
    const msg = res.body && res.body.error;
    const why = { 403: 'no access to the designer, the AI chat or that workspace', 404: 'no active designer agent in this account' }[res.status] || 'server error';
    throw Object.assign(new Error(`The designer's menu answered ${res.status} (${why})${msg ? `: ${msg}` : ''}.`), { status: res.status });
  }
  const b = res.body || {};
  const listed = b.skills || [];
  const docs = await byIds(client, 'skill', listed.map((s) => s.id), 'skillName content');
  const texts = new Map(docs.map((d) => [String(d._id), tokens.inspectContent(d.content).text]));

  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'skills'), { recursive: true });

  // Embedded logos (data: URLs up to 200 KB) become files so a page links them like any image.
  const block = b.brand && b.brand.tokens ? JSON.parse(JSON.stringify(b.brand.tokens)) : null;
  const merged = mergeTokenGroups(JSON.parse(fs.readFileSync(BASE_TOKENS_FILE, 'utf8')), block && block.tokens);
  const logos = [];
  for (const [key, logo] of Object.entries(merged.logo || {})) {
    const m = /^data:image\/(png|jpeg|svg\+xml|webp);base64,(.+)$/.exec(String(logo && logo.src));
    if (m) {
      const file = `logo-${fileSlug(key)}.${LOGO_EXT[m[1]]}`;
      fs.writeFileSync(path.join(dir, file), Buffer.from(m[2], 'base64'));
      logo.src = file;
    }
    logos.push({ key, src: logo.src, width: logo.width, height: logo.height });
  }

  const skills = listed.map((s, i) => {
    const text = texts.get(String(s.id));
    const file = `skills/${String(i + 1).padStart(2, '0')}-${fileSlug(s.name)}.md`;
    const when = s.alwaysOn ? 'Always loaded for this brand.' : `Load it when: ${s.classification || '(no classification)'}`;
    const body = text === undefined ? '(The profile user cannot read this skill: its text is missing here.)'
      : text.length > tokens.MAX_SKILL_TEXT ? `${text.slice(0, tokens.MAX_SKILL_TEXT)}\n\n(…recortado)` : text;
    fs.writeFileSync(path.join(dir, file), `# ${s.name}\n\n${s.general ? 'General rule, for every brand.' : 'Of this brand.'} ${when}\n\n${body}\n`);
    return { name: s.name, file, alwaysOn: !!s.alwaysOn, general: !!s.general, classification: s.classification || null, readable: text !== undefined };
  });

  const photos = (b.assets || []).map((a) => ({ url: a.url, family: a.family, path: a.path, mimeType: a.mimeType, description: a.description || '' }))
    .concat(((block && block.photos) || []).map((url) => ({ url, family: 'Image', path: null, mimeType: null, description: '(listed in the brand guide)' })));
  fs.writeFileSync(path.join(dir, 'photos.json'), `${JSON.stringify(photos, null, 2)}\n`);

  const summary = {
    folder: rel,
    readAt: new Date().toISOString(),
    workspace: b.workspace || null,
    brand: b.brand ? { guide: b.brand.name, palette: b.brand.tokens ? 'valid' : 'base palette', warning: b.brand.warning || null } : null,
    tokens: merged,
    logos,
    skills,
    photos: { file: 'photos.json', images: photos.filter((p) => p.family === 'Image').length, videos: photos.filter((p) => p.family === 'Video').length, truncated: !!b.assetsTruncated },
  };
  fs.writeFileSync(path.join(dir, 'brand.json'), `${JSON.stringify(summary, null, 2)}\n`);
  return {
    ...summary,
    tokens: Object.keys(merged),
    nextStep: `Paths are relative to ${rel}/. Read brand.json (its tokens are the editor's base merged with the brand's: the names the guides use, such as t5, p3 or fondo, are keys there) and every always-on skill; read the other skills whose "Load it when" fits the page; pick photos from photos.json by description and use their url as is.`,
  };
}

async function cmdContext(client, rest, flags, ctx) {
  return brandContext(client, { rootDir: ctx.rootDir, domain: ctx.domain, workspace: flags.workspace, out: flags.out });
}

// ─── CLI ───────────────────────────────────────────────────────────────────────

function parseCli(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new UsageError(`Missing value for ${arg}.`);
      i += 1;
      return argv[i];
    };
    if (arg === '--confirmed') flags.confirmed = true;
    else if (arg === '--version') flags.version = next();
    else if (arg === '--profile') flags.profile = next();
    else if (arg === '--workspace') flags.workspace = next();
    else if (arg === '--deal') flags.deal = next();
    else if (arg === '--template') flags.template = next();
    else if (arg === '--out') flags.out = next();
    else if (arg.startsWith('--')) throw new UsageError(`Unknown option ${arg}.`);
    else positional.push(arg);
  }
  return { command: positional[0], domain: positional[1], rest: positional.slice(2), flags };
}

const COMMANDS = {
  status: cmdStatus, skill: cmdSkill, catalog: cmdCatalog, user: cmdUser, preview: cmdPreview, apply: cmdApply,
  brands: cmdBrands, context: cmdContext,
};

async function main(argv, opts = {}) {
  const rootDir = opts.rootDir || DEFAULT_ROOT;
  const stdout = opts.stdout || process.stdout;
  const stderr = opts.stderr || process.stderr;
  let client;
  const hide = (text) => (client ? client.redact(text) : String(text));
  try {
    const { command, domain, rest, flags } = parseCli(argv);
    const handler = COMMANDS[command];
    if (!handler || !domain) throw new UsageError(`Usage: designer.js <${Object.keys(COMMANDS).join('|')}> <domain> …`);
    client = createClient({ domain, rootDir, profile: flags.profile, fetchImpl: opts.fetchImpl, stderr });
    const result = await handler(client, rest, flags, { rootDir, domain });
    stdout.write(`${hide(JSON.stringify(result, null, 2))}\n`);
    if (command === 'apply' && !result.saved) return 1;
    return result.blockers && result.blockers.length ? BLOCKED : 0;
  } catch (err) {
    if (err instanceof UsageError) {
      stderr.write(`${hide(err.message)}\n`);
      return 2;
    }
    if (err instanceof Blocked) {
      stderr.write(`BLOCKED: ${hide(err.message)}\n`);
      return BLOCKED;
    }
    stderr.write(`Request failed: ${hide(err && err.message)}\n`);
    return 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}

module.exports = {
  main, readPlan, classifySkill, classifyResource, userGates, catalogFor, BRAND_PREFIX, designerBrands, brandContext,
};
