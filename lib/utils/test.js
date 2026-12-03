const fs = require('fs');
const path = require('path');

function loadGlobalVariables() {
  const scriptCode = process.env.SCRIPT_PREFIX;
  global.scriptCode = scriptCode;
  // The platform reads "prod" only for a scriptCode ending in -prod; everything else is "dev".
  global.env = /-prod$/.test(scriptCode || '') ? 'prod' : 'dev';
  global.localDomain = process.env.DOMAIN;
  const projectPath = path.join(process.cwd(), 'accounts', process.env.DOMAIN, 'scripts', process.env.SCRIPT_PREFIX);
  const configPath = path.join(projectPath, 'config.json');
  
  // Read variables and lifecycleHooks from config.json
  if (fs.existsSync(configPath)) {
    const configData = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    global.variables = configData.variables || [];
    global.lifecycleHooks = configData.lifecycleHooks || [];
  } else {
    global.variables = [];
    global.lifecycleHooks = [];
  }
  
  global.axios = require('axios');
  global.getVariable = require('../../lib/utils/variables').getVariable;
}

module.exports = { loadGlobalVariables };
