// Types the page only compares (local folder vs platform); their deploys stay with the CLI
// commands that know how to build them.
const path = require('path');
const c = require('./common');

function plugins() {
  return {
    async compare(ctx) {
      const dir = path.join(ctx.rootDir, 'accounts', ctx.domain, 'plugins');
      const rows = new Map();
      for (const name of c.subDirs(dir)) rows.set(name, { name, local: { detail: 'folder' }, prod: null, dev: null });
      const notes = [];
      if (ctx.apiKey) {
        const data = await c.get(ctx, `/v2/plugin?limit=500&select=${encodeURIComponent('pluginCode pluginName active updatedAt')}`);
        for (const p of Array.isArray(data.data) ? data.data : []) {
          if (!p.pluginCode) continue;
          const { prefix, env } = c.splitCode(p.pluginCode);
          if (!rows.has(prefix)) rows.set(prefix, { name: prefix, local: null, prod: null, dev: null });
          rows.get(prefix)[env] = { code: p.pluginCode, name: p.pluginName || null, active: p.active !== false, updatedAt: p.updatedAt || null, detail: p.active === false ? 'inactive' : 'active' };
        }
      } else {
        notes.push('No API key: only the local folder is shown.');
      }
      return { rows: [...rows.values()].sort(c.byName), notes };
    },
  };
}

function virtualTours() {
  return {
    async compare(ctx) {
      const vtDir = path.join(ctx.rootDir, 'accounts', ctx.domain, 'vt');
      const rows = new Map();
      for (const project of c.subDirs(vtDir)) {
        for (const code of c.subDirs(path.join(vtDir, project, 'virtualTours'))) {
          if (code === 'EXAMPLE_TOUR') continue;
          const config = c.readJson(path.join(vtDir, project, 'virtualTours', code, '_config.json'), {}) || {};
          rows.set(code, { name: code, local: { project, detail: [`project ${project}`, config.eventType || null].filter(Boolean).join(' · ') }, remote: null });
        }
      }
      const notes = [];
      if (ctx.apiKey) {
        const data = await c.get(ctx, `/v2/virtualtour?limit=500&select=${encodeURIComponent('virtualTourCode virtualTourName eventType updatedAt')}`);
        for (const t of Array.isArray(data.data) ? data.data : []) {
          if (!t.virtualTourCode) continue;
          if (!rows.has(t.virtualTourCode)) rows.set(t.virtualTourCode, { name: t.virtualTourCode, local: null, remote: null });
          rows.get(t.virtualTourCode).remote = { id: t._id, name: t.virtualTourName || null, updatedAt: t.updatedAt || null, detail: [t.virtualTourName, t.eventType].filter(Boolean).join(' · ') };
        }
      } else {
        notes.push('No API key: only the local folder is shown.');
      }
      return { rows: [...rows.values()].sort(c.byName), notes };
    },
  };
}

module.exports = { plugins, virtualTours };
