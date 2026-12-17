---
name: prolibu-brand-assets
description: Build and keep the brand kit of a Prolibu account in accounts/<domain>/assets/ (logos, colors, fonts, images, the brand guidelines) the standard way every other skill expects — scan the client's website for candidates with a script, read the brand manual PDF when there is one, decide with the user which logo and colors are the real ones, write brand.json, generate the CSS (brand variables and the Cobalt override) and check that nothing is missing. Use it whenever someone wants the brand, identity, logo, colors or fonts of an account set up, downloaded from a website or taken from a PDF, or asks where a site or template should take the brand from. Spanish triggers: "bajar los assets de la marca", "identidad de la cuenta", "sacar el logo y los colores de la página", "manual de marca", "brand guidelines", "colores corporativos", "fuentes de la marca", "los assets de la cuenta". To apply the kit to the account's own appearance (color, logo, favicon, sign-in background), use prolibu-account-branding.
---

# Prolibu Brand Assets

## Central idea

Every visual thing built for an account (a site with Cobalt, a proposal template, an e-mail
campaign, a form page) needs the client's brand, and today each skill asks for it again or
tells you never to invent it. This skill gives the account **one brand kit**, in its own
folder so it travels with git:

```
accounts/<domain>/assets/
  brand.json        the source of truth: name, colors with roles, fonts, logos, images, guidelines
  README.md         what the folder is, for people and agents
  logos/            logo.svg, logo-dark.svg, logo-mono.svg, icon.svg, favicon.png …
  brand-guidelines.md   the report: what was collected, from where, how to use it (generated tables + your narrative)
  brand-guidelines.pdf  the same report as a visual document (and .html): logos, swatches, type specimens, images
  colors/           colors.css, cobalt.css (design-system override) and palette.svg, generated
  fonts/            font files (woff2 preferred), their license, fonts.css (generated)
  images/           hero, product, team pictures; every one with its source in brand.json
  guidelines/       the brand manual PDF and other references the client gave
  _scan/            raw candidates downloaded from the website; never used directly
  workspaces/<workspaceCode>/   only what differs for that workspace, same folders
```

An account's workspaces (the platform's `workspaceCode`) may carry their own logo, palette or
fonts: each gets `assets/workspaces/<code>/` with a `brand.json` that overrides **sections**
(`logos`, `colors`, `fonts`, `images`, `name`, `website`, `guidelines`, `voice`) of the account
brand and inherits the rest. `brand.tokens.json` (W3C Design Tokens format) is generated next
to each `brand.json` so design tools and Style Dictionary pipelines read the same kit.

The layout, the `brand.json` fields and how other skills consume the kit are in
[`references/assets-structure.md`](references/assets-structure.md).

`scripts/brand-assets.js` does the fragile parts; **you do the judgement** (which image is
the real logo, which color is primary, which font is for headings):

```
node .claude/skills/prolibu-brand-assets/scripts/brand-assets.js <command> …
  init  <domain> [--workspace <code>]        folders, brand.json skeleton, README (never overwrites)
  list  <domain>                             the account brand and every workspace folder, with what each overrides
  scan  <domain> <https://website> [--pages 3] [--render off]
                                             candidates into assets/_scan/ and _scan/scan.json
  build <domain> [--workspace <code>]        colors/colors.css, cobalt.css, palette.svg, fonts/fonts.css, brand.tokens.json,
                                             and the generated tables of brand-guidelines.md (your text outside the markers stays)
  report <domain> [--workspace <code>] [--pdf off]
                                             brand-guidelines.html and brand-guidelines.pdf (headless Chrome): cover with the
                                             logo, summary and completeness checklist, logos on their backgrounds, color
                                             swatches with contrast, type specimens, image thumbnails, the narrative and notes
  check <domain> [--workspace <code>]        what the kit has and lacks (exit 1 while something is missing)

With `--workspace <code>`, `scan`, `build` and `check` work on the effective brand of that
workspace (account brand + the workspace's sections) and write under its folder.
```

Output is JSON. Exit codes: 0 ok, 1 failed or incomplete, 2 usage error (nothing fetched or
written). The scan only reads public websites by name (never an IP, localhost or a private
network), downloads at most 40 MB, and writes only under `assets/_scan/`. It has two passes:
the static one reads the HTML and its stylesheets; the **rendered** one opens the page in
headless Chrome (found at the usual paths or `CHROME_PATH`) and reads the colors, fonts and
images the browser actually shows, which is the only way to see a site that paints with
JavaScript. `scan.json` says `rendered: true` when that pass ran; a warning tells you when
Chrome was not found or the pass failed.

## Ask the user first

1. **The website** of the brand (the client's, not the Prolibu account) and, if they have
   it, **the brand manual** (PDF) or any file with the official logo, colors and fonts. One of
   the two is enough to start; both is best. Ask them to put files in
   `accounts/<domain>/assets/guidelines/` or give you the path.
2. **The brand name** as it must be written.
3. **Workspaces.** Does any workspace of the account have its own logo, colors or fonts? If
   the user is not sure, list them (read-only, `GET /v2/workspace`, through the shared API
   helper) and ask per workspace. Use the platform's `workspaceCode` as the folder name.
4. If the kit already exists (`check` or `list` says so): what they want to change, and
   whether the existing choices were approved by the client. Never replace an approved logo
   or color because a scan found another one.

## Steps

1. **See what exists.** `list <domain>` then `check <domain>`. If `exists: false`, run
   `init <domain>`. If the kit is complete, show the user what it holds (`counts`, `name`,
   `website`, the workspaces and what each overrides) and stop unless they want a change.
2. **Collect candidates.**
   - Website: `scan <domain> <url>`. Read `scan.json`: `colors` (ordered by weight; `names`
     are the CSS variables they came from, the best hint for roles; `neutral: true` are grays,
     whites and blacks), `fonts.families` (by frequency), `fonts.faces` and `fonts.files`
     (downloaded font files), `logos` (icons, images named or placed like a logo, inline SVGs,
     the og:image) and `images`. Open the downloaded files: Read an SVG as text, Read a PNG
     or JPG to see it. A 1×1 or a social preview is not a logo.
   - Guidelines PDF: Read it (the Read tool shows PDF pages). Take the official names, hex
     values, font names, logo rules (minimum size, clear space, what not to do) and the voice.
     The PDF wins over the website when they disagree.
3. **Propose the kit, then wait for yes.** In plain words: the primary and secondary colors
   with their hex, the heading and body fonts, which file is the main logo and which are
   variants, and 3–6 images with their use. Say what you could not find (a dark logo, a font
   file, a license). Write nothing to `brand.json` before the user agrees.
4. **Write the kit.** Move the chosen files out of `_scan/files/` into `logos/`, `fonts/`,
   `images/` with the standard names (`logo.svg`, `logo-dark.svg`, `icon.svg`, `favicon.png`,
   `fonts/<Family>-<Weight>.woff2`, `images/hero-01.jpg` …), copy the manual into
   `guidelines/`, and fill `brand.json` following the reference: every color with a `role`,
   every font with files or a `webfont` URL and a `license` note, every image with its
   `source`. Keep `_scan/` as is (its `files/` are git-ignored).
5. **Generate, write the report, check.** `build <domain>` writes the CSS, the tokens, the
   palette strip and the generated part of `brand-guidelines.md`. Then fill its narrative
   sections, outside the markers, in the user's language: **Summary** (what the brand is, where
   each element came from, what is still missing and why), **Usage rules** (from the manual:
   minimum sizes, clear space, forbidden uses, pairings), **Voice**, **Where it is applied**.
   Then `report <domain>` writes `brand-guidelines.pdf`: open it with the Read tool and look at
   every page (logos visible on their backgrounds, swatches, specimens in their own font,
   thumbnails). `check <domain>` must answer `complete: true` and must not warn about a
   placeholder summary or a missing or stale PDF. Fix every problem it lists; read the warnings
   to the user.
6. **Workspaces that differ.** For each one: `init <domain> --workspace <code>`, put in its
   `brand.json` only the sections that change (a logo, a palette) with files under
   `assets/workspaces/<code>/…`, then `build --workspace <code>` and `check --workspace
   <code>`; `layers` in the answer shows what the workspace inherits from the account. A
   workspace with the same brand as the account gets no folder.
7. **Report.** Give the user `brand-guidelines.pdf` (the deliverable to review or send: what
   the kit has and what is missing) and say where the kit is and how it is used: a site loads
   `assets/colors/cobalt.css` after the Cobalt tokens (the brand color goes once, as a token
   override), `fonts/fonts.css` serves the font files, templates and campaigns take
   `logos/logo.svg`. Then offer to **configure the account to match** (primary color, logo,
   favicon, sign-in background, font, and per-workspace logo and color) with
   `prolibu-account-branding`, and to apply it to a site or template with its own skill.

## How it behaves and its traps

- **The scan is a hint, not an answer.** Color weights favour header, button and `--primary`
  style rules and, in the rendered pass, the screen area each color covers, but a site's most
  used color is often a gray or white (`neutral: true`). Pick roles yourself.
- **`rendered: false` with no colors, fonts or images** means the site paints with JavaScript
  and Chrome was not available: ask the user for the brand manual, or to set `CHROME_PATH`.
- **Fonts on the website are often not the brand fonts** (system fallbacks, Google Fonts
  loaded by a theme). The manual names the real ones. A font file found on a website is
  licensed to that website: note `license: "unknown, from website"` and tell the user before
  anyone reuses it in a proposal or e-mail.
- **Logos come in the wrong format**: a PNG with a white background, a raster favicon, an SVG
  with embedded images. Prefer SVG; if only raster exists, keep the largest and say so.
- **Images belong to the client's site.** Record `source` for each; without it the kit does
  not pass `check` cleanly, on purpose.
- **A scan never deletes or overwrites** curated files: it only writes `_scan/`. Running it
  again replaces `_scan/scan.json` and adds files.
- `build` refuses to run without at least one color with a 6-digit hex; `check` refuses to be
  complete without a logo and a `primary` color.

## Verify

- `check <domain>` answers `complete: true`, `counts` match what the user approved, and
  `generated` lists both CSS files.
- `assets/colors/cobalt.css` holds `--co-color-primary-azul` with the primary hex, and
  `assets/brand.tokens.json` has `color.primary.$value` equal to it.
- `assets/brand-guidelines.md` has a written Summary (no placeholder) and its tables match
  `brand.json`; the logos render in it (relative paths).
- `assets/brand-guidelines.pdf` exists, is newer than brand.json, and every page looks right
  when you open it (`check` → `report.pdf: true, stale: false`).
- `list <domain>` shows every workspace folder with the sections it overrides, and `check
  --workspace <code>` is complete for each.
- Every file named in `brand.json` exists, and `_scan/files/` is not referenced by it.

## Don't

- Scrape with your own commands (curl, wget, fetch in a script): use `scan`, which refuses
  private networks, caps sizes and keeps the raw files apart.
- Invent a color, a font or a logo variant that is in neither the website nor the manual.
  Say it is missing.
- Put the Prolibu account's API key or anything from `profile.json` in the kit: the brand is
  the client's, the key is not.
- Upload fonts or logos to the account from here: `prolibu-account-branding` sets the account's
  appearance from this kit, `prolibu-document-design` uploads fonts, `prolibu-sites` publishes
  pages; this skill only prepares the folder they read.

## Writing to an account

This skill writes **only local files** under `accounts/<domain>/assets/`; it never calls the
Prolibu API. Applying the brand to the account's appearance is `prolibu-account-branding`; to a
site, a template or a campaign, their skills,
which follow [`../_shared/WRITE-FLOW.md`](../_shared/WRITE-FLOW.md).

To put a brand's colors, fonts and logo into the AI designer of the design editor, turn them into
a `Marca · <brand>` skill's design-tokens block with `prolibu-designer-agent`.
