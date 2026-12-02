/* global describe, test, expect, beforeAll, afterAll */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const secretBody = require('../.claude/skills/_shared/secret-body');
const { redactFields } = require('../.claude/skills/_shared/prolibu-api');

const D = 'dev99.example.com';

describe('secret-body: secrets reach a request body without the chat or the output', () => {
  let rootDir;
  let tmp;
  let out;
  let err;
  const run = (argv) => { out = ''; err = ''; return secretBody.main(argv, { rootDir, stdout: { write: (t) => { out += t; } }, stderr: { write: (t) => { err += t; } } }); };
  const secretsFile = () => path.join(rootDir, 'accounts', D, '.prolibu-secrets', 'vtex.json');
  const TEMPLATE = { serviceCredentialName: 'VTEX test', providerType: 'http', http: { headerName: 'X-VTEX-API-AppToken', secret: '{{secret:appToken}}', header2Name: 'X-VTEX-API-AppKey', secret2: '{{secret:appKey}}' } };

  beforeAll(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-body-root-'));
    fs.mkdirSync(path.join(rootDir, 'accounts', D), { recursive: true });
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-body-tmp-'));
    fs.writeFileSync(path.join(tmp, 'tpl.json'), JSON.stringify(TEMPLATE));
  });
  afterAll(() => { fs.rmSync(rootDir, { recursive: true, force: true }); fs.rmSync(tmp, { recursive: true, force: true }); });

  test('asks for the secrets file and makes its folder git-ignored', () => {
    expect(run([D, path.join(tmp, 'tpl.json'), 'vtex', path.join(tmp, 'body.json')])).toBe(2);
    expect(err).toContain('.prolibu-secrets/vtex.json');
    expect(fs.readFileSync(path.join(rootDir, 'accounts', D, '.prolibu-secrets', '.gitignore'), 'utf8')).toBe('*\n');
  });

  test('fills the placeholders, writes 0600, prints no value', () => {
    fs.writeFileSync(secretsFile(), JSON.stringify({ appToken: 'TOKEN-very-secret', appKey: 'vtexappkey-acme-XYZ' }));
    const body = path.join(tmp, 'body.json');
    expect(run([D, path.join(tmp, 'tpl.json'), 'vtex', body])).toBe(0);
    expect(out).not.toContain('TOKEN-very-secret');
    expect(out).not.toContain('vtexappkey-acme-XYZ');
    expect(JSON.parse(out).filled.sort()).toEqual(['appKey', 'appToken']);
    const written = JSON.parse(fs.readFileSync(body, 'utf8'));
    expect(written.http).toMatchObject({ secret: 'TOKEN-very-secret', secret2: 'vtexappkey-acme-XYZ', headerName: 'X-VTEX-API-AppToken' });
    expect(fs.statSync(body).mode & 0o777).toBe(0o600);
  });

  test('reports missing keys and writes nothing', () => {
    fs.writeFileSync(secretsFile(), JSON.stringify({ appToken: 'only-token' }));
    const body = path.join(tmp, 'missing.json');
    expect(run([D, path.join(tmp, 'tpl.json'), 'vtex', body])).toBe(1);
    expect(JSON.parse(out).missing).toEqual(['appKey']);
    expect(out).not.toContain('only-token');
    expect(fs.existsSync(body)).toBe(false);
  });

  test('refuses files outside temp folders, odd names and a tracked secrets file', () => {
    expect(run([D, path.join(rootDir, 'tpl.json'), 'vtex', path.join(tmp, 'x.json')])).toBe(2);
    expect(run([D, path.join(tmp, 'tpl.json'), 'vtex', path.join(rootDir, 'accounts', D, 'body.json')])).toBe(2);
    expect(run([D, path.join(tmp, 'tpl.json'), '../profile', path.join(tmp, 'x.json')])).toBe(2);
    fs.writeFileSync(secretsFile(), JSON.stringify({ appToken: 'a', appKey: 'b' }));
    const repo = path.join(rootDir, 'accounts', D);
    execFileSync('git', ['init', '-q', repo]);
    execFileSync('git', ['-C', repo, 'add', '-f', '.prolibu-secrets/vtex.json']);
    expect(run([D, path.join(tmp, 'tpl.json'), 'vtex', path.join(tmp, 'x.json')])).toBe(2);
    expect(err).toContain('tracked by git');
  });

  test('read-backs mask both secrets of a two-header credential', () => {
    const masked = redactFields({ http: { baseUrl: 'https://acme.vtexcommercestable.com.br', secret: 'g1:abc', secret2: 'g1:def', headerName: 'X-VTEX-API-AppToken' } });
    expect(masked.http).toEqual({ baseUrl: 'https://acme.vtexcommercestable.com.br', secret: '***', secret2: '***', headerName: 'X-VTEX-API-AppToken' });
  });
});
