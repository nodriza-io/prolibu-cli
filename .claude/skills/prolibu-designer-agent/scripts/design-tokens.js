'use strict';

// The brand "design-tokens" block that travels at the end of a brand skill's content:
//
//   ```json design-tokens
//   { "tokens": {...}, "photos": [...], "assets": { "folder": "/designer-assets/<brand>/" } }
//   ```
//
// The platform removes every such block from the text the model reads and validates the FIRST
// one with the rules below (the editor checks the same ones). An invalid block does not fail:
// the platform silently falls back to the base palette and the designer menu shows a warning.
// This module repeats those rules so a preview can say WHICH value is wrong before saving.

const OPEN_RE = /^```json design-tokens[ \t]*\r?$/m;
const BLOCK_RE = /^```json design-tokens[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*\r?$/gm;

const MAX_BLOCK_CHARS = 400 * 1024;
const MAX_IMAGE_CHARS = 200 * 1024;
const MAX_STRING = 200;
const MAX_URL = 500;
const MAX_ITEMS = 100;
const MAX_LOGO_SIZE = 10000;
// Text the model reads per skill, and per turn, after the block is removed; the rest is cut.
const MAX_SKILL_TEXT = 24000;
const MAX_TURN_TEXT = 48000;

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const KEY_RE = /^[A-Za-z0-9_-]{1,40}$/;
const FORBIDDEN_KEYS = new Set([...Object.getOwnPropertyNames(Object.prototype), 'prototype']);
const FAMILY_RE = /^[\p{L}\p{N} -]{1,80}$/u;
const SAFE_TEXT_RE = /^[\p{L}\p{N} _.%#/,+-]{0,200}$/u;
const FONT_STYLES = ['normal', 'italic', 'oblique'];
const FONT_TRANSFORMS = ['none', 'uppercase', 'lowercase', 'capitalize'];
// Control characters are matched on purpose: a URL carrying them is rejected.
// eslint-disable-next-line no-control-regex
const UNSAFE_URL_RE = /[\s\u0000-\u001f\u007f"'`()<>\\]/;
const DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|svg\+xml|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const FOLDER_RE = /^\/(?!\/)[A-Za-z0-9_\-./]*$/;

class Invalid extends Error {
  constructor(where, why) {
    super(`${where}: ${why}`);
    this.where = where;
  }
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function keysOf(obj, where) {
  if (!isPlainObject(obj)) throw new Invalid(where, 'must be an object');
  const keys = Object.keys(obj);
  if (keys.length > MAX_ITEMS) throw new Invalid(where, `more than ${MAX_ITEMS} keys`);
  keys.forEach((k) => {
    if (!KEY_RE.test(k) || FORBIDDEN_KEYS.has(k)) throw new Invalid(`${where}.${k}`, 'key must be 1-40 letters, digits, _ or -');
  });
  return keys;
}

function safeText(v, where) {
  if (typeof v !== 'string' || v.length > MAX_STRING || !SAFE_TEXT_RE.test(v)) {
    throw new Invalid(where, 'text may only have letters, digits, spaces and _ . % # / , + - (no quotes, <>, ;, {}, ())');
  }
  return v;
}

function httpsUrl(v, where) {
  if (typeof v !== 'string' || v.length > MAX_URL) throw new Invalid(where, `must be a URL of at most ${MAX_URL} characters`);
  if (UNSAFE_URL_RE.test(v)) throw new Invalid(where, 'URL has spaces, quotes, parentheses, <> or backslashes');
  let parsed;
  try {
    parsed = new URL(v);
  } catch {
    throw new Invalid(where, 'not a valid URL');
  }
  if (parsed.protocol !== 'https:') throw new Invalid(where, 'must start with https://');
  if (parsed.username || parsed.password) throw new Invalid(where, 'must not carry a user or password');
  if (!/^[a-z0-9.-]+$/.test(parsed.hostname)) throw new Invalid(where, 'host must be plain ASCII');
  if (UNSAFE_URL_RE.test(parsed.href)) throw new Invalid(where, 'URL has unsafe characters');
  return parsed.href;
}

function imageSrc(v, where) {
  if (typeof v === 'string' && v.startsWith('data:')) {
    if (v.length > MAX_IMAGE_CHARS) throw new Invalid(where, 'embedded image is over 200 KB');
    if (!DATA_IMAGE_RE.test(v)) throw new Invalid(where, 'embedded image must be base64 PNG, JPEG, SVG or WebP');
    return v;
  }
  return httpsUrl(v, where);
}

function number(v, where, { min = -Infinity, max = Infinity, exclusiveMin = false } = {}) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max || (exclusiveMin && v === min)) {
    throw new Invalid(where, 'must be a number in range');
  }
  return v;
}

const GROUPS = {
  color(group, where) {
    keysOf(group, where).forEach((k) => {
      if (typeof group[k] !== 'string' || !HEX_COLOR_RE.test(group[k])) throw new Invalid(`${where}.${k}`, 'must be a #rrggbb color');
    });
  },
  font(group, where) {
    keysOf(group, where).forEach((k) => {
      const f = group[k];
      const w = `${where}.${k}`;
      if (!isPlainObject(f)) throw new Invalid(w, 'must be {family, weight}');
      if (typeof f.family !== 'string' || !FAMILY_RE.test(f.family)) throw new Invalid(`${w}.family`, 'letters, digits, spaces or - (1-80)');
      number(f.weight, `${w}.weight`, { min: 1, max: 1000 });
      if (f.style !== undefined && !FONT_STYLES.includes(f.style)) throw new Invalid(`${w}.style`, `one of ${FONT_STYLES.join(', ')}`);
      if (f.transform !== undefined && !FONT_TRANSFORMS.includes(f.transform)) {
        throw new Invalid(`${w}.transform`, `one of ${FONT_TRANSFORMS.join(', ')}`);
      }
    });
  },
  logo(group, where) {
    keysOf(group, where).forEach((k) => {
      const l = group[k];
      const w = `${where}.${k}`;
      if (!isPlainObject(l)) throw new Invalid(w, 'must be {src, width, height}');
      imageSrc(l.src, `${w}.src`);
      number(l.width, `${w}.width`, { min: 0, max: MAX_LOGO_SIZE, exclusiveMin: true });
      number(l.height, `${w}.height`, { min: 0, max: MAX_LOGO_SIZE, exclusiveMin: true });
      if (l.alt !== undefined) safeText(l.alt, `${w}.alt`);
    });
  },
  type(group, where) {
    keysOf(group, where).forEach((k) => {
      const v = group[k];
      const w = `${where}.${k}`;
      if (isPlainObject(v)) {
        number(v.size, `${w}.size`, { min: 0 });
        if (v.lineHeight !== undefined) number(v.lineHeight, `${w}.lineHeight`);
        if (v.letterSpacing !== undefined) number(v.letterSpacing, `${w}.letterSpacing`);
      } else {
        number(v, w, { min: 0 });
      }
    });
  },
  space(group, where) {
    keysOf(group, where).forEach((k) => number(group[k], `${where}.${k}`, { min: 0 }));
  },
  radius(group, where) {
    keysOf(group, where).forEach((k) => number(group[k], `${where}.${k}`, { min: 0 }));
  },
};

function scalar(v, where) {
  if (typeof v === 'number') return number(v, where);
  return safeText(v, where);
}

function otherGroup(group, where) {
  keysOf(group, where).forEach((k) => {
    const v = group[k];
    if (isPlainObject(v)) keysOf(v, `${where}.${k}`).forEach((ik) => scalar(v[ik], `${where}.${k}.${ik}`));
    else scalar(v, `${where}.${k}`);
  });
}

/** Throws Invalid with the path of the first wrong value. */
function validateBlock(block) {
  if (!isPlainObject(block)) throw new Invalid('block', 'must be a JSON object');
  const groups = keysOf(block.tokens, 'tokens');
  if (!groups.length) throw new Invalid('tokens', 'has no groups');
  groups.forEach((g) => (Object.hasOwn(GROUPS, g) ? GROUPS[g] : otherGroup)(block.tokens[g], `tokens.${g}`));
  if (block.photos !== undefined) {
    if (!Array.isArray(block.photos) || block.photos.length > MAX_ITEMS) throw new Invalid('photos', `a list of at most ${MAX_ITEMS} https URLs`);
    block.photos.forEach((p, i) => httpsUrl(p, `photos[${i}]`));
  }
  if (block.assets !== undefined) {
    if (!isPlainObject(block.assets)) throw new Invalid('assets', 'must be an object');
    const { folder } = block.assets;
    if (folder !== undefined && (typeof folder !== 'string' || folder.length > MAX_STRING
      || !FOLDER_RE.test(folder) || folder.includes('..') || folder.includes('//'))) {
      throw new Invalid('assets.folder', 'must be a path like /designer-assets/<brand>/');
    }
  }
}

/**
 * Splits a skill's content the way the platform does.
 * → { text, hasBlock, blocks, valid, error, tokenGroups, textChars, textCut }
 */
function inspectContent(content) {
  const source = typeof content === 'string' ? content : '';
  let first = null;
  let blocks = 0;
  let text = source.replace(BLOCK_RE, (_m, body) => {
    blocks += 1;
    if (first === null) first = body;
    return '';
  });
  let unclosed = false;
  if (OPEN_RE.test(text)) {
    const m = OPEN_RE.exec(text);
    if (first === null) first = text.slice(m.index + m[0].length);
    text = text.slice(0, m.index);
    unclosed = true;
    blocks += 1;
  }
  text = text.replace(/\n{3,}/g, '\n\n').trim();
  const out = {
    text, hasBlock: first !== null, blocks, valid: false, error: null, tokenGroups: [], textChars: text.length,
    textCut: text.length > MAX_SKILL_TEXT,
  };
  if (first === null) return out;
  if (unclosed) {
    out.error = 'the design-tokens block is opened but never closed with ```';
    return out;
  }
  if (first.length > MAX_BLOCK_CHARS) {
    out.error = 'the design-tokens block is over 400 KB';
    return out;
  }
  let parsed;
  try {
    parsed = JSON.parse(first);
  } catch (e) {
    out.error = `the design-tokens block is not valid JSON (${e.message})`;
    return out;
  }
  try {
    validateBlock(parsed);
    out.valid = true;
    out.tokenGroups = Object.keys(parsed.tokens);
  } catch (e) {
    if (!(e instanceof Invalid)) throw e;
    out.error = e.message;
  }
  return out;
}

/** The content with its blocks replaced by one block holding `block` (null removes them). */
function withBlock(content, block) {
  const { text } = inspectContent(content);
  if (block === null) return text;
  return `${text}\n\n\`\`\`json design-tokens\n${JSON.stringify(block, null, 2)}\n\`\`\`\n`;
}

module.exports = {
  inspectContent, validateBlock, withBlock, Invalid, MAX_SKILL_TEXT, MAX_TURN_TEXT, MAX_BLOCK_CHARS,
};
