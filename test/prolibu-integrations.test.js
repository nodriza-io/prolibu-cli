/* global describe, test, expect */
const fs = require('fs');
const path = require('path');

const SKILL_DIR = path.join(__dirname, '..', '.claude', 'skills', 'prolibu-integrations');
const SKILL_MD = path.join(SKILL_DIR, 'SKILL.md');
const REFS_DIR = path.join(SKILL_DIR, 'references');

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function markdownFiles() {
  const refs = fs.readdirSync(REFS_DIR).filter((f) => f.endsWith('.md')).map((f) => path.join(REFS_DIR, f));
  return [SKILL_MD, ...refs];
}

// Relative links only: [text](target) where target is not a URL or an anchor.
function relativeLinks(text) {
  const links = [];
  const re = /\]\(([^)\s]+)\)/g;
  let m = re.exec(text);
  while (m) {
    const target = m[1];
    if (!/^[a-z]+:/i.test(target) && !target.startsWith('#')) links.push(target.split('#')[0]);
    m = re.exec(text);
  }
  return links;
}

describe('prolibu-integrations skill', () => {
  test('frontmatter has the skill name and a description with Spanish triggers', () => {
    const text = read(SKILL_MD);
    const fm = text.match(/^---\n([\s\S]*?)\n---\n/);
    expect(fm).not.toBeNull();
    expect(fm[1]).toMatch(/^name: prolibu-integrations$/m);
    const description = fm[1].match(/^description: (.+)$/m);
    expect(description).not.toBeNull();
    expect(description[1].length).toBeLessThanOrEqual(1024);
    expect(description[1]).toMatch(/Spanish triggers:/);
  });

  test('SKILL.md stays within the size the skill standard allows', () => {
    const lines = read(SKILL_MD).split('\n').length;
    expect(lines).toBeGreaterThanOrEqual(100);
    expect(lines).toBeLessThanOrEqual(200);
  });

  test('every relative link resolves to a file in the repository', () => {
    const broken = [];
    markdownFiles().forEach((file) => {
      relativeLinks(read(file)).forEach((target) => {
        if (!fs.existsSync(path.resolve(path.dirname(file), target))) {
          broken.push(`${path.relative(SKILL_DIR, file)} -> ${target}`);
        }
      });
    });
    expect(broken).toEqual([]);
  });

  test('every reference is linked from SKILL.md or another reference', () => {
    const all = markdownFiles();
    const linked = new Set();
    all.forEach((file) => {
      relativeLinks(read(file)).forEach((target) => linked.add(path.resolve(path.dirname(file), target)));
    });
    const orphans = all.filter((f) => f !== SKILL_MD && !linked.has(f)).map((f) => path.basename(f));
    expect(orphans).toEqual([]);
  });

  test('no link points into docs/, which is being retired', () => {
    const offenders = [];
    markdownFiles().forEach((file) => {
      relativeLinks(read(file)).forEach((target) => {
        const resolved = path.resolve(path.dirname(file), target);
        if (resolved.includes(`${path.sep}docs${path.sep}`)) offenders.push(`${path.basename(file)} -> ${target}`);
      });
    });
    expect(offenders).toEqual([]);
  });

  test('no credential-looking values in the skill files', () => {
    markdownFiles().forEach((file) => {
      const text = read(file);
      // A 64-hex API key, a 24-hex record id, or a bearer header with a literal value.
      expect(text).not.toMatch(/\b[a-f0-9]{64}\b/);
      expect(text).not.toMatch(/\b[a-f0-9]{24}\b/);
      expect(text).not.toMatch(/Bearer [A-Za-z0-9]{20,}/);
    });
  });

  test('API keys stay in the app; Service Credentials only through the secrets file', () => {
    const text = read(SKILL_MD);
    expect(text).not.toMatch(/prolibu-api\.js[^\n]*\b(POST|PATCH|DELETE)\b[^\n]*\/v2\/(token|oauthapp|user|role)/i);
    expect(text).toMatch(/API keys and Connected Apps are issued by an admin in the app/);
    expect(text).toMatch(/secret-body\.js/);
    const ref = read(path.join(SKILL_DIR, 'references', 'service-credentials.md'));
    expect(ref).toMatch(/\.prolibu-secrets/);
  });

  test('evals.json is valid and uses placeholders, not real accounts', () => {
    const raw = read(path.join(SKILL_DIR, 'evals', 'evals.json'));
    const evals = JSON.parse(raw);
    expect(evals.skill_name).toBe('prolibu-integrations');
    expect(evals.evals.length).toBeGreaterThanOrEqual(3);
    evals.evals.forEach((e, i) => {
      expect(e.id).toBe(i + 1);
      expect(typeof e.prompt).toBe('string');
      expect(typeof e.expected_output).toBe('string');
      expect(e.expectations.length).toBeGreaterThan(0);
    });
    expect(raw).not.toMatch(/\.prolibu\.com/);
  });
});
