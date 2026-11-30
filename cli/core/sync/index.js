// The object types the web page shows as tabs, with what each one can do.
const scripts = require('./scripts');
const sites = require('./sites');
const objects = require('./objects');
const compareOnly = require('./compareOnly');

const TYPES = [
  {
    key: 'scripts', label: 'Scripts', envs: true, folder: 'scripts/<prefix>/', mod: scripts, canPull: true, canPush: true,
    pullNote: 'Writes config.json, README.md and dist/bundle.js from the platform. index.js is created only when the folder has none (from the bundled code).',
    pushNote: 'Bundles index.js and replaces code, variables, lifecycle hooks and readme on the platform.',
  },
  {
    key: 'sites', label: 'Sites', envs: true, folder: 'sites/<prefix>/', mod: sites, canPull: true, canPush: true,
    pullNote: 'Downloads the published package and replaces public/ with it.',
    pushNote: 'Zips public/ and publishes it as the package, after the metadata in config.json.',
  },
  {
    key: 'cobs', label: 'Custom Objects', envs: false, folder: 'objects/Cob/', mod: objects.forKind('cobs'), canPull: true, canPush: true,
    pullNote: 'Writes objects/Cob/<Model>.json (overwrites the local file).',
    pushNote: 'Creates or updates each custom object. The account restarts after every write (about 15 s each).',
  },
  {
    key: 'customFields', label: 'Custom Fields', envs: false, folder: 'objects/CustomField/', mod: objects.forKind('customFields'), canPull: true, canPush: true,
    pullNote: 'Writes objects/CustomField/<Object>.json (overwrites the local file).',
    pushNote: 'Creates or updates the custom fields of each object. The account restarts after every write (about 15 s each).',
  },
  {
    key: 'plugins', label: 'Plugins', envs: true, folder: 'plugins/<prefix>/', mod: compareOnly.plugins(), canPull: false, canPush: false,
    hint: 'Plugins are built and published with ./prolibu plugin prod --domain <domain> --prefix <prefix>.',
  },
  {
    key: 'virtualTours', label: 'Virtual tours', envs: false, folder: 'vt/<project>/virtualTours/', mod: compareOnly.virtualTours(), canPull: false, canPush: false,
    hint: 'Tours are downloaded with ./prolibu vt pull --domain <domain> --prefix <project>; pushing an existing tour deletes its scenes, so follow the prolibu-virtual-tours skill.',
  },
];

const byKey = Object.fromEntries(TYPES.map((t) => [t.key, t]));

function describeTypes() {
  return TYPES.map(({ key, label, envs, folder, canPull, canPush, pullNote, pushNote, hint }) => ({ key, label, envs, folder, canPull, canPush, pullNote: pullNote || null, pushNote: pushNote || null, hint: hint || null }));
}

async function compare(key, ctx) {
  const type = byKey[key];
  if (!type) throw new Error(`Unknown type '${key}'.`);
  const result = await type.mod.compare(ctx);
  return { type: key, envs: type.envs, canPull: type.canPull, canPush: type.canPush, ...result };
}

async function pull(key, ctx, opts) {
  const type = byKey[key];
  if (!type || !type.canPull) throw new Error(`${type ? type.label : key} cannot be pulled from here.`);
  return type.mod.pull(ctx, opts);
}

async function push(key, ctx, opts) {
  const type = byKey[key];
  if (!type || !type.canPush) throw new Error(`${type ? type.label : key} cannot be pushed from here.`);
  return type.mod.push(ctx, opts);
}

module.exports = { TYPES, byKey, describeTypes, compare, pull, push };
