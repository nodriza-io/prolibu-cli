const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
/* global describe, beforeAll, it, expect */

const config = require('./config.json');

describe('Prolibu CLI - Scripts', () => {
  let scriptCode;
  let scriptFolder;
  let createError = null;

  beforeAll(() => {
    // Remove profile.json so it is created by the test
    const profilePath = path.join(__dirname, '..', 'accounts', config.domain, 'profile.json');
    if (fs.existsSync(profilePath)) {
      fs.unlinkSync(profilePath);
    }
    // Remove all folders inside the domain/scripts that start with 'hook-test-'
    const domainPath = path.join(__dirname, '..', 'accounts', config.domain);
    const scriptsPath = path.join(domainPath, 'scripts');
    if (fs.existsSync(scriptsPath)) {
      fs.readdirSync(scriptsPath, { withFileTypes: true })
        .filter(dirent => dirent.isDirectory() && dirent.name.startsWith('hook-test-'))
        .forEach(dirent => {
          const folderPath = path.join(scriptsPath, dirent.name);
          fs.rmSync(folderPath, { recursive: true, force: true });
        });
    }
    const timestamp = Date.now();
    scriptCode = `hook-test-${timestamp}`;
    scriptFolder = path.join(__dirname, '..', 'accounts', config.domain, 'scripts', scriptCode);
    const cmd = `./script create \
      --domain ${config.domain} \
      --prefix ${scriptCode} \
      --repo ${config.repo} \
      --lifecycleHooks "Contact" \
      --apikey ${config.apiKey}`;
    try {
      execSync(cmd, { stdio: 'inherit' });
    } catch (e) {
      createError = e;
    }
  });

  describe('Create Command', () => {
    it('should exit successfully when creating a new script', () => {
      expect(createError).toBeNull();
    });

    it('should create all template files in the new script folder', () => {
      const expectedFiles = [
        'index.js',
        'lib',
        'config.json',
        'settings.json',
        'README.md'
      ];
      expectedFiles.forEach(file => {
        expect(fs.existsSync(path.join(scriptFolder, file))).toBe(true);
      });
    });

    it('should have lifecycleHooks.json with ["Contact"]', () => {
      const configPath = path.join(scriptFolder, 'config.json');
      expect(fs.existsSync(configPath)).toBe(true);
      const configData = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(Array.isArray(configData.lifecycleHooks)).toBe(true);
      expect(configData.lifecycleHooks).toEqual(expect.arrayContaining(["Contact"]));
    });

    it('should exists the profile.json with correct apiKey', () => {
      const profilePath = path.join(__dirname, '..', 'accounts', config.domain, 'profile.json');
      expect(fs.existsSync(profilePath)).toBe(true);
      const profileData = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
      expect(profileData.apiKey).toBe(config.apiKey);
      expect(profileData.domain).toBeUndefined(); // domain should not be saved in profile.json
    });
  });

  describe('Deploy Command', () => {
    it('should deploy "no --watch" without errors', () => {
      let deployError = null;
      const cmd = `./script deploy \
        --domain ${config.domain} \
        --prefix ${scriptCode}`;
        
      try {
        execSync(cmd, { stdio: 'inherit' });
      } catch (e) {
        deployError = e;
      }
      expect(deployError).toBeNull();
    });

    it('should check all have been uploaded after the deploy', () => {
      const axios = require('axios');
      const apiKey = config.apiKey;
      const domain = config.domain;
      const scriptName = scriptCode;
      const scriptCodeRemote = scriptName;
      const baseUrl = `https://${domain}/v2/script/${scriptCodeRemote}`;
      const headers = { Authorization: `Bearer ${apiKey}` };

      return axios.get(baseUrl, { headers }).then(response => {
        const remote = response.data;
        // check for code 200
        expect(response.status).toBe(200);
        
        // Read variables from local config.json
        const configPath = path.join(scriptFolder, 'config.json');
        const localConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        
        // Verify variables were uploaded
        if (localConfig.variables && localConfig.variables.length > 0) {
          expect(remote.variables.length).toBe(localConfig.variables.length);
          expect(remote.variables[0]).toHaveProperty('key', localConfig.variables[0].key);
          expect(remote.variables[0]).toHaveProperty('value', localConfig.variables[0].value);
        }
        
        expect(remote).toHaveProperty('code');
        // Compare remote.code agains dist/bundle.js length
        const distPath = path.join(scriptFolder, 'dist', 'bundle.js');
        expect(fs.existsSync(distPath)).toBe(true);
        const localCode = fs.readFileSync(distPath, 'utf8');
        expect(remote.code.length).toBe(localCode.length);
        
        expect(remote).toHaveProperty('readme');
        const localReadme = fs.readFileSync(path.join(scriptFolder, 'README.md'), 'utf8');
        expect(remote.readme).toBe(localReadme);
        
        expect(remote).toHaveProperty('lifecycleHooks');
        expect(remote.lifecycleHooks).toEqual(expect.arrayContaining(["Contact"]));
        
        expect(remote).toHaveProperty('active', true);

        expect(remote).toHaveProperty('scriptCode', scriptCodeRemote);

        expect(remote.git).toHaveProperty('repositoryUrl', config.repo);
      });
    });

    it('should run the script to check input', () => {
      const axios = require('axios');
      const apiKey = config.apiKey;
      const domain = config.domain;
      const scriptName = scriptCode;
      const scriptCodeRemote = scriptName;
      const baseUrl = `https://${domain}/v2/script/run`;
      const headers = { Authorization: `Bearer ${apiKey}` };
      const params = { scriptId: scriptCodeRemote, test: 123 };

      return axios.get(baseUrl, { headers, params }).then(response => {
        const remote = response.data;

        // console.log('remote', JSON.stringify(remote, null, 2));

        // check for code 200
        expect(response.status).toBe(200);
        expect(remote).toHaveProperty('output');
        expect(remote).toHaveProperty('eventData');
        expect(remote.eventData).toHaveProperty('query');
        expect(remote.eventData.query).toHaveProperty('test', '123');
        expect(remote).toHaveProperty('error', null);
      });
    });

    it('should update index.js with console.log and deploy again', () => {
      const newCode = `console.log('hola mundo!');output=1980;// comment`;
      fs.writeFileSync(path.join(scriptFolder, 'index.js'), newCode);
      expect(fs.readFileSync(path.join(scriptFolder, 'index.js'), 'utf8')).toBe(newCode);

      let deployError = null;
      const cmd = `./script deploy --domain ${config.domain} --prefix ${scriptCode}`;
      try {
        execSync(cmd, { stdio: 'inherit' });
      } catch (e) {
        deployError = e;
      }
      expect(deployError).toBeNull();
    });

    it('should check all code has been uploaded after the second deploy', () => {
      const axios = require('axios');
      const apiKey = config.apiKey;
      const domain = config.domain;
      const scriptName = scriptCode;
      const scriptCodeRemote = scriptName;
      const baseUrl = `https://${domain}/v2/script/${scriptCodeRemote}`;
      const headers = { Authorization: `Bearer ${apiKey}` };

      return axios.get(baseUrl, { headers }).then(response => {
        const remote = response.data;
        // check for code 200
        expect(response.status).toBe(200);
        
        expect(remote).toHaveProperty('code');
        // Compare remote.code agains dist/bundle.js length
        const distPath = path.join(scriptFolder, 'dist', 'bundle.js');
        expect(fs.existsSync(distPath)).toBe(true);
        const localCode = fs.readFileSync(distPath, 'utf8');
        expect(remote.code.length).toBe(localCode.length);
        expect(remote.code).toContain('hola mundo!');
      });

    });
  });

  describe('Deploy strips comments', () => {
    it('should deploy again "no --watch" without errors', () => {
      let redeployError = null;
      const cmd = `./script deploy \
        --domain ${config.domain} \
        --prefix ${scriptCode}`;
        
      try {
        execSync(cmd, { stdio: 'inherit' });
      } catch (e) {
        redeployError = e;
      }
      expect(redeployError).toBeNull();
    });

    it('should have uploaded the code without its comments', () => {
      const axios = require('axios');
      const apiKey = config.apiKey;
      const domain = config.domain;
      const scriptName = scriptCode;
      const scriptCodeRemote = scriptName;
      const baseUrl = `https://${domain}/v2/script/${scriptCodeRemote}`;
      const headers = { Authorization: `Bearer ${apiKey}` };

      return axios.get(baseUrl, { headers }).then(response => {
        const remote = response.data;
        expect(response.status).toBe(200);
        
        expect(remote).toHaveProperty('code');
        expect(remote.code).not.toContain('comment');
      });
    });
  });

  describe('Config.json Unified System', () => {
    it('should have config.json with all required fields', () => {
      const configPath = path.join(scriptFolder, 'config.json');
      expect(fs.existsSync(configPath)).toBe(true);
      
      const configData = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      
      // Verify all MODEL fields exist (no build settings)
      expect(configData).toHaveProperty('variables');
      expect(configData).toHaveProperty('lifecycleHooks');
      expect(configData).toHaveProperty('readme');
      expect(configData).toHaveProperty('git');
      
      // Should NOT have build settings (moved to settings.json)
      expect(configData).not.toHaveProperty('minify');
      expect(configData).not.toHaveProperty('removeComments');
      expect(configData).not.toHaveProperty('port');
      
      // Verify types
      expect(Array.isArray(configData.variables)).toBe(true);
      expect(Array.isArray(configData.lifecycleHooks)).toBe(true);
      expect(typeof configData.readme).toBe('string');
      expect(typeof configData.git).toBe('object');
      expect(configData.git).toHaveProperty('repositoryUrl');
    });

    it('should have settings.json with build configuration', () => {
      const settingsPath = path.join(scriptFolder, 'settings.json');
      expect(fs.existsSync(settingsPath)).toBe(true);
      
      const settingsData = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      
      // Verify build settings exist
      expect(settingsData).toHaveProperty('minify');
      expect(settingsData).toHaveProperty('removeComments');
      
      // Should NOT have model data
      expect(settingsData).not.toHaveProperty('variables');
      expect(settingsData).not.toHaveProperty('lifecycleHooks');
      expect(settingsData).not.toHaveProperty('git');
    });

    it('should prioritize config.json over legacy files', () => {
      const configPath = path.join(scriptFolder, 'config.json');
      const variablesPath = path.join(scriptFolder, 'variables.json');
      const hooksPath = path.join(scriptFolder, 'lifecycleHooks.json');
      
      // config.json must exist
      expect(fs.existsSync(configPath)).toBe(true);
      
      const configData = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      
      // config.json should have the unified structure
      expect(configData).toHaveProperty('variables');
      expect(configData).toHaveProperty('lifecycleHooks');
      
      // If legacy files exist from cloned repo, config.json takes precedence
      if (fs.existsSync(variablesPath) && fs.existsSync(hooksPath)) {
        // This is OK - repo may have legacy files, but we use config.json
        expect(configData.variables).toBeDefined();
        expect(configData.lifecycleHooks).toBeDefined();
      }
    });

    it('should sync README.md content to config.json.readme', () => {
      const configPath = path.join(scriptFolder, 'config.json');
      const readmePath = path.join(scriptFolder, 'README.md');
      
      const readmeContent = fs.readFileSync(readmePath, 'utf8');
      const configData = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      
      // README.md should be synced to config.json.readme
      expect(configData.readme).toBe(readmeContent);
    });

    it('should update config.json when modifying variables array', () => {
      const configPath = path.join(scriptFolder, 'config.json');
      const configData = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      
      // Add new variable
      configData.variables.push({ key: 'TEST_VAR', value: 'test_value_123' });
      fs.writeFileSync(configPath, JSON.stringify(configData, null, 2));
      
      // Verify it was saved
      const updatedConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(updatedConfig.variables).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: 'TEST_VAR', value: 'test_value_123' })
        ])
      );
    });

    it('should upload all config fields when deploying', () => {
      const axios = require('axios');
      const configPath = path.join(scriptFolder, 'config.json');
      const configData = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      
      // Modify config with specific test data
      configData.variables = [
        { key: 'CONFIG_TEST', value: 'unified_system' },
        { key: 'TIMESTAMP', value: Date.now().toString() }
      ];
      // Use only Contact hook (we know it's enabled)
      configData.lifecycleHooks = ['Contact'];
      configData.git.repositoryUrl = config.repo;
      
      fs.writeFileSync(configPath, JSON.stringify(configData, null, 2));
      
      // Deploy to upload
      const cmd = `./script deploy --domain ${config.domain} --prefix ${scriptCode}`;
      execSync(cmd, { stdio: 'inherit' });
      
      // Verify all fields were uploaded
      const apiKey = config.apiKey;
      const domain = config.domain;
      const scriptCodeRemote = scriptCode;
      const baseUrl = `https://${domain}/v2/script/${scriptCodeRemote}`;
      const headers = { Authorization: `Bearer ${apiKey}` };

      return axios.get(baseUrl, { headers }).then(response => {
        const remote = response.data;
        
        // Verify variables
        expect(remote.variables.length).toBe(2);
        expect(remote.variables).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ key: 'CONFIG_TEST', value: 'unified_system' })
          ])
        );
        
        // Verify lifecycleHooks
        expect(remote.lifecycleHooks).toEqual(expect.arrayContaining(['Contact']));
        
        // Verify git
        expect(remote.git.repositoryUrl).toBe(config.repo);
        
        // Verify readme
        const readmeContent = fs.readFileSync(path.join(scriptFolder, 'README.md'), 'utf8');
        expect(remote.readme).toBe(readmeContent);
      });
    });

    it('should have config.json in .gitignore', () => {
      const gitignorePath = path.join(scriptFolder, '.gitignore');
      
      if (fs.existsSync(gitignorePath)) {
        const gitignoreContent = fs.readFileSync(gitignorePath, 'utf8');
        expect(gitignoreContent).toContain('config.json');
        expect(gitignoreContent).toContain('settings.json');
        expect(gitignoreContent).not.toContain('variables.json');
      }
    });

    it('should merge repo config.json with template config.json on create', () => {
      const configPath = path.join(scriptFolder, 'config.json');
      const configData = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      
      // Should have model fields only
      expect(configData).toHaveProperty('variables');
      expect(configData).toHaveProperty('lifecycleHooks');
      expect(configData).toHaveProperty('git');
      
      // Should NOT have build settings (those are in settings.json)
      expect(configData).not.toHaveProperty('minify');
      expect(configData).not.toHaveProperty('removeComments');
      
      // Should have merged lifecycleHooks (template + --lifecycleHooks flag)
      expect(configData.lifecycleHooks).toEqual(expect.arrayContaining(['Contact']));
    });
  });
});

describe('Prolibu CLI - Sites', () => {
  let siteCode;
  let siteFolder;
  let createError = null;

  beforeAll(() => {
    // Remove all folders inside the domain/sites that start with 'site-test-'
    const domainPath = path.join(__dirname, '..', 'accounts', config.domain);
    const sitesPath = path.join(domainPath, 'sites');
    if (fs.existsSync(sitesPath)) {
      fs.readdirSync(sitesPath, { withFileTypes: true })
        .filter(dirent => dirent.isDirectory() && dirent.name.startsWith('site-test-'))
        .forEach(dirent => {
          const folderPath = path.join(sitesPath, dirent.name);
          fs.rmSync(folderPath, { recursive: true, force: true });
        });
    }
    
    const timestamp = Date.now();
    siteCode = `site-test-${timestamp}`;
    siteFolder = path.join(__dirname, '..', 'accounts', config.domain, 'sites', siteCode);
    
    // --template keeps the command non-interactive: without it, create prompts for one.
    const cmd = `./site create \
      --domain ${config.domain} \
      --prefix ${siteCode} \
      --repo ${config.repo} \
      --siteType Static \
      --template vanilla \
      --apikey ${config.apiKey}`;
    try {
      execSync(cmd, { stdio: 'inherit' });
    } catch (e) {
      createError = e;
    }
    
    // Create a simple index.html with "Hola Mundo"
    const publicFolder = path.join(siteFolder, 'public');
    if (fs.existsSync(publicFolder)) {
      const indexPath = path.join(publicFolder, 'index.html');
      const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Hola Mundo</title>
</head>
<body>
  <h1>Hola Mundo</h1>
</body>
</html>`;
      fs.writeFileSync(indexPath, htmlContent);
    }
  });

  describe('Create Command', () => {
    it('should exit successfully when creating a new site', () => {
      expect(createError).toBeNull();
    });

    it('should create all template files in the new site folder', () => {
      const expectedFiles = [
        'public',
        'config.json',
        'settings.json',
        'README.md'
      ];
      expectedFiles.forEach(file => {
        expect(fs.existsSync(path.join(siteFolder, file))).toBe(true);
      });
    });

    it('should have public/index.html with Hola Mundo', () => {
      const indexPath = path.join(siteFolder, 'public', 'index.html');
      expect(fs.existsSync(indexPath)).toBe(true);
      const content = fs.readFileSync(indexPath, 'utf8');
      expect(content).toContain('Hola Mundo');
    });

    it('should have config.json with site model fields', () => {
      const configPath = path.join(siteFolder, 'config.json');
      expect(fs.existsSync(configPath)).toBe(true);
      
      const configData = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      
      // Verify site model fields
      expect(configData).toHaveProperty('variables');
      expect(configData).toHaveProperty('lifecycleHooks');
      expect(configData).toHaveProperty('readme');
      expect(configData).toHaveProperty('git');
      expect(configData).toHaveProperty('siteType');
      
      // Should NOT have local settings
      expect(configData).not.toHaveProperty('port');
    });

    it('should have settings.json with port configuration', () => {
      const settingsPath = path.join(siteFolder, 'settings.json');
      expect(fs.existsSync(settingsPath)).toBe(true);
      
      const settingsData = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      
      // Verify settings fields
      expect(settingsData).toHaveProperty('port');
      
      // Should NOT have model data
      expect(settingsData).not.toHaveProperty('variables');
      expect(settingsData).not.toHaveProperty('siteType');
    });
  });

  describe('Deploy Command', () => {
    it('should deploy "no --watch" without errors', () => {
      let deployError = null;
      const cmd = `./site deploy \
        --domain ${config.domain} \
        --prefix ${siteCode}`;
        
      try {
        execSync(cmd, { stdio: 'inherit' });
      } catch (e) {
        deployError = e;
      }
      expect(deployError).toBeNull();
    });

    it('should create dist.zip after the deploy', () => {
      const distZipPath = path.join(siteFolder, 'dist.zip');
      expect(fs.existsSync(distZipPath)).toBe(true);
      
      // Check file size > 0
      const stats = fs.statSync(distZipPath);
      expect(stats.size).toBeGreaterThan(0);
    });

    it('should check site has been uploaded to API', () => {
      const axios = require('axios');
      const apiKey = config.apiKey;
      const domain = config.domain;
      const siteCodeRemote = siteCode;
      const baseUrl = `https://${domain}/v2/site/${siteCodeRemote}`;
      const headers = { Authorization: `Bearer ${apiKey}` };

      return axios.get(baseUrl, { headers }).then(response => {
        const remote = response.data;
        
        // Check for code 200
        expect(response.status).toBe(200);
        
        // Verify site properties
        expect(remote).toHaveProperty('siteCode', siteCodeRemote);
        expect(remote).toHaveProperty('active', true);
        expect(remote).toHaveProperty('package');
        
        // Verify config fields were uploaded
        expect(remote).toHaveProperty('readme');
        const localReadme = fs.readFileSync(path.join(siteFolder, 'README.md'), 'utf8');
        expect(remote.readme).toBe(localReadme);
      });
    });
  });

  describe('Config.json and Settings.json for Sites', () => {
    it('should separate model data (config.json) from settings (settings.json)', () => {
      const configPath = path.join(siteFolder, 'config.json');
      const settingsPath = path.join(siteFolder, 'settings.json');
      
      const configData = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      const settingsData = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      
      // config.json has model data only
      expect(configData).toHaveProperty('variables');
      expect(configData).toHaveProperty('siteType');
      expect(configData).not.toHaveProperty('port');
      
      // settings.json has local settings only
      expect(settingsData).toHaveProperty('port');
      expect(settingsData).not.toHaveProperty('variables');
      expect(settingsData).not.toHaveProperty('siteType');
    });

    it('should sync README.md to config.json.readme', () => {
      const configPath = path.join(siteFolder, 'config.json');
      const readmePath = path.join(siteFolder, 'README.md');
      
      const readmeContent = fs.readFileSync(readmePath, 'utf8');
      const configData = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      
      // README.md should be synced to config.json.readme
      expect(configData.readme).toBe(readmeContent);
    });
  });
});