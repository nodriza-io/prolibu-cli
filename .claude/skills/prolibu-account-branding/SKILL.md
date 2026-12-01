---
name: prolibu-account-branding
description: Configure a Prolibu account to match its brand — primary color, logo (trimmed and sized for retina screens), favicon, sign-in background and font, and a workspace's own logo and color — from the brand kit in accounts/<domain>/assets/ (built by prolibu-brand-assets). Prepares the files locally, shows what changes, keeps a backup, writes only the appearance settings after an explicit yes, reads every value back, and restores the previous look on request. Admin key only. Use it whenever someone wants the account (or one workspace) to look like the brand, after scraping a website for its logo and colors, or says the logo looks blurry, tiny or with a box, the favicon is the Prolibu one, or the sign-in page has the wrong background. Spanish triggers: "configura la cuenta con la marca", "configura la apariencia", "pon el logo de la marca en la cuenta", "cambia el color de la cuenta", "el favicon", "el fondo del login", "la fuente de la cuenta", "el logo se ve borroso", "logo del workspace", "deja la cuenta como estaba".
---

# Prolibu Account Branding

## Central idea

The account's look lives in **five account preferences** under `general.appearance`:
`primaryColor`, `logo`, `favicon`, `wallpaper` (the sign-in background) and `fontFamily`; a
workspace has its own `color`, `logo` and `wallpaper`. Images are Cloud Drive files that must
be **public** (the sign-in page and e-mails show them to people who are not signed in), and the
preference holds the file's `_id`. This skill reads them from the brand kit
(`accounts/<domain>/assets/brand.json`); it never invents a color or downloads anything.

`scripts/branding.js` does the fragile parts: it rasterizes and trims the logo to the size the
platform paints it, makes a square favicon, checks the background, validates the color and font,
writes a backup, uploads the files public, writes **only** those keys (account keys through the
shared preferences writer, [`../_shared/PREFERENCES.md`](../_shared/PREFERENCES.md)) and reads
every value back. Your job is the conversation: agree on the kit, show the plan, stop, write
only after a clear yes.

```
node .claude/skills/prolibu-account-branding/scripts/branding.js <command> --domain <domain> …
  show    [--workspace <code>]                        what the account (or workspace) has now
  plan    [--workspace <code>]                        prepares files, writes a backup; writes nothing on the account
  apply   [--workspace <code>] --version <v> --confirmed
  restore --backup <file>                             preview of putting the backup back
  restore --backup <file> --version <v> --confirmed
  every command: [--profile <name>]; exit 0 ok, 1 API error or read-back mismatch, 2 usage, 3 blocked
```

Prepared files go to `accounts/<domain>/assets/_applied/prepared/`; plans and backups to
`accounts/<domain>/.prolibu-backups/` (git-ignored by its own `.gitignore`). Headless Chrome
(the one `prolibu-brand-assets` uses, or `CHROME_PATH`) prepares the images.

## Ask the user first

1. **Which account**, and whether it is production (the first label of the domain is not `dev`,
   `stg`, `staging`, `qa` or `test`): on production every user and the sign-in page change at
   once, so it gets a production warning and its own yes.
2. **Is there a brand kit?** If `accounts/<domain>/assets/brand.json` is missing, stop and use
   `prolibu-brand-assets` first (scan the website or read the manual, agree on logo and colors).
   A scraped website is only candidates until the user approves the kit.
3. **The whole account or one workspace?** Workspaces with their own logo or color get
   `--workspace <workspaceCode>`, from the kit's `assets/workspaces/<code>/brand.json`.
4. **Anything to pin by hand** (the font if the brand font is not in the platform's list, a
   specific logo file): put it in an optional `"appearance"` section of `brand.json` (format in
   `references/appearance-model.md`).

## Steps

1. **See what is there.** `show --domain <d>`. A non-admin key stops here: say only an admin can
   change the appearance (in the app or with their key) and stop.
2. **Plan.** `plan --domain <d>`. It picks from the kit: the `primary` color; the `body` font
   (or the first); the logo with variant `primary` (then `wordmark`, `other`, `mono`); the
   favicon from variant `icon` (then `favicon`); the background from the image with
   `use: "background"`. Read `changes`, `prepared` (sizes, bytes), `warnings`, `notes` and
   `blockers`, and open the prepared PNGs with the Read tool before showing them.
3. **Show the preview** in the user's words: each value before → after, the prepared logo and
   favicon, every warning, where the backup is. Then **end your turn**.
4. **Wait for an explicit yes.** On production, say it again in the question.
5. **Apply** with the plan's version: `apply --domain <d> --version <v> --confirmed`. It refuses
   if the appearance changed since the plan, the plan is over an hour old or a prepared file
   changed. It uploads the files (public, under `branding/` in the admin's Cloud Drive, named by
   content so a re-run reuses them), writes the keys and reads them back.
6. **Report** what changed, `problems` if any, and the `undo` command. Ask the user to reload the
   app and open the sign-in page in a private window; browsers keep the old favicon for a while.
7. **Undo** when asked: `restore --backup <file>` (preview, stop, yes), then with `--version` and
   `--confirmed`. It puts the same values and file ids back and reads them.

## The logo-size rule

Where the account logo is painted (details in `references/appearance-model.md`): contract
e-mails (a PNG made at twice a 48 px box, shown 28–56 px tall and at most 160 px wide), the
internal portal's top bar (30 px tall, at most 150 px wide) and the academy certificate (48 px
tall, at most 200 px wide); proposal previews take it too. So the script:

- **trims transparent padding** (padding makes the logo look tiny in a fixed-height box);
- exports a **PNG 96 px tall** (2× the tallest 48 px box, for retina screens), at most 480 px
  wide; an SVG is rasterized sharp at that size, a raster is never enlarged;
- warns when the logo has an **opaque background** (a box on colored bars), is under 96 px tall
  (blurry on retina), or is square/vertical (small in a horizontal bar: prefer a horizontal
  version);
- keeps it under 1 MB (e-mails fall back to the Prolibu logo above 5 MB).

A PNG is used everywhere because e-mail clients do not show SVG and a trimmed raster has the
same look in every place. The **favicon** is a 512×512 transparent PNG with the symbol centered
(the platform makes the 16–512 px sizes and the `.ico` from it). The **background** fills half
of the sign-in page with `cover`: landscape, 1280 px wide or more; over 2 MB or 2560 px it is
re-encoded as a JPEG.

## Font and font size

- `fontFamily` accepts any family name, but the platform's own font list has 19 Google Fonts
  (Roboto, Open Sans, Montserrat, Lato, Noto Sans, PT Sans, Source Sans Pro, Ubuntu, Raleway,
  Poppins, Playfair Display, Merriweather, Oswald, Nunito, Inter, Montserrat Alternates, Dosis,
  Lora, Arimo); the plan warns outside it. Today **no screen of the suite applies it** (the app
  uses its own fixed fonts): the value is saved for consistency. Say so; do not promise a change.
- **There is no font-size setting** for the account, a workspace or a user. The new suite has a
  per-browser accessibility text size (90–130 %) in the profile menu; each person sets it.

## How the platform behaves

- **Where each setting shows.** Primary color: the sign-in page, the internal portal, contract
  e-mails and the installed-app color; the suite's own screens keep the Prolibu colors. Logo:
  e-mails, portal, certificate, document previews (the sign-in page and the suite's sidebar show
  the Prolibu logo). Background: the sign-in page and help-center pages. Favicon: the sign-in
  page, portal and installed app (the suite tab keeps its own). Workspace logo and color: the
  portal (logo first, then the account's; color replaces the primary) and contract e-mails (logo).
- **No restart.** The servers reload preferences in memory; others see it within ~30 seconds.
- **The favicon can be blocked** by the account's Cloud Drive "advanced security" when its list
  of allowed types lacks `image/vnd.microsoft.icon`: the platform cannot store the `.ico` and
  refuses the whole save. The plan then leaves the favicon out and says why.
- **Replaced files stay.** Files uploaded by this skill are drive files, so replacing the logo
  does not delete the old one and `restore` can point back to it. The plan backs up the ids.
- **Primary color is a 6-digit hex** (`#rrggbb`), checked for contrast with white text (buttons).

## Symptoms

| Symptom | Cause | Fix |
| --- | --- | --- |
| Logo tiny in the e-mail or portal | Transparent padding, or a square logo | `plan` trims it; use a horizontal variant |
| Logo blurry | Raster under 96 px tall | Ask for the SVG or a larger PNG |
| Logo shows as a white box | Opaque background | Ask for a transparent PNG or SVG |
| E-mails show the Prolibu logo | Logo file over 5 MB or not public | Re-run `plan`/`apply` (PNG, public, small) |
| `400 File type not allowed` on apply | Cloud Drive allowed types lack icons | The current plan skips the favicon; re-plan |
| Favicon still Prolibu's | Browser cache, or skipped (above) | Private window; read the plan's warnings |
| Font did not change on screen | No screen applies `fontFamily` | Expected today; say so |
| `BLOCKED … not an admin` | The key's user is not an admin | An admin runs it or does it in the app |

## Verify

- `apply` answers `saved: true` and `problems: []`; `readBack` matches the plan.
- With a favicon: `faviconGenerated: true`.
- After a restore: `show` returns the same values and file ids as the backup.

## Don't

- Write any other preference here, or hand-made `PATCH /v2/preference/write` calls: the shared
  writer handles other settings (with its own preview and backup).
- Take a logo, background or font from a URL, a `_scan/` file or anything outside the kit.
- Apply without a plan shown in this conversation and an explicit yes after it.
- Upload a logo private, or delete the previous logo file: the restore needs it.
- Promise that the font or the suite's own colors change: they do not today.

## Writing to an account

Reads and writes follow [`../_shared/WRITE-FLOW.md`](../_shared/WRITE-FLOW.md) and
[`../_shared/PREFERENCES.md`](../_shared/PREFERENCES.md): domain, reads only, plain summary,
explicit yes, write, read back. `plan` is the summary step and `apply` the write.
