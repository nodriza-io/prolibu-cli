# Account appearance: fields, where they show, render boxes

Verified against the platform's preference and workspace schemas, its server-rendered pages
(sign-in, internal portal, help center), the contract e-mail branding, the two suite front-ends,
and a live apply + restore on a test account.

## Fields

| Field | Type | Notes |
| --- | --- | --- |
| `general.appearance.primaryColor` | text | Default `#3e82f7`. Not validated by the server: this skill accepts only `#rrggbb` |
| `general.appearance.logo` | File `_id` | Public file. Populated with its `url` when read |
| `general.appearance.wallpaper` | File `_id` | Sign-in background. Public file |
| `general.appearance.favicon` | File `_id` | PNG, JPG, WebP or GIF, at least 48×48, at most 2 MB. Saving it generates the sizes |
| `general.appearance.faviconVersion`, `faviconBaseUrl` | text, hidden | Set by the platform when it generates the favicon sizes (the version is the source file's sha256) |
| `general.appearance.fontFamily` | text, required | Default `Roboto`. Any string; see "Font" below |
| `general.appearance.openSuiteV2` | boolean | Not appearance: where users land after sign-in. Not written by this skill |
| Workspace `color` | text | Free text (some accounts have a trailing space) |
| Workspace `logo`, `wallpaper` | File `_id` | Public |

Writes: `PATCH /v2/preference/write` (admin only) with dotted keys, through
`_shared/preferences.js`; workspaces: `PATCH /v2/workspace/<id>` with only `color`, `logo`,
`wallpaper`. Files: `POST /v2/file?filePath=branding/<name>&isPublic=true` (multipart, field
`file`); the folder is created on the way.

## Where each value is painted

| Place | Logo box | Color | Other |
| --- | --- | --- | --- |
| Contract e-mails | PNG generated at 2× a 48 px box (max 240 px wide), shown by shape: 28 px tall for wide wordmarks, 34, 44 (square), 56 (vertical); never wider than 160 px, never enlarged. Workspace logo first, then the account's; above 5 MB source or on any error, the Prolibu logo | Buttons and accents (`primaryColor`, default if not a hex) | — |
| Internal portal (`/portal/`) top bar | `height: 30px; max-width: 150px; object-fit: contain`. Workspace logo first | `--primary`; the workspace color replaces it | Account name if no logo |
| Academy certificate | `height: 48px; max-width: 200px; object-fit: contain` (white plate in dark theme) | — | — |
| Proposal and document previews | `pref.logoUrl` (the document template decides the box) | — | — |
| Sign-in page | The **Prolibu** logo (fixed) | `--primary` from `/resources/custom.css` | `--wallpaper` fills the right half (`center / cover`); favicon links |
| Help-center article and section pages | — | — | `--wallpaper` header, `center / cover` |
| Installed app (web manifest) | — | `theme_color` | 192 and 512 px icons from the favicon |
| Public info (`/info`), link previews of the portal | `logoUrl` | `primaryColor` | `wallpaperUrl`, `faviconUrl` |
| Suite sidebar, top bar, login screen of the app | The Prolibu logo (fixed) | Fixed design-system colors | Fixed fonts; the tab icon is fixed |

## The rule the script applies

1. Trim transparent padding (alpha ≤ 8 of 255 counts as empty).
2. Logo: PNG at 96 px tall (2 × 48), at most 480 px wide (2 × 240), aspect kept; an SVG is
   rendered at 8× first so edges stay sharp; a raster is never enlarged. Under 1 MB.
3. Favicon: 512 × 512 PNG, transparent, symbol centered with `contain`.
4. Background: kept as it is when it is a JPEG/PNG/WebP under 2 MB and at most 2560 px wide;
   otherwise re-encoded as JPEG (quality 0.85) at most 2560 px wide. Warns under 1280 px or portrait.

## Font

`fontFamily` is saved but no screen of either suite applies it today; the server-rendered pages
use their own fixed font. The platform keeps a list of 19 Google Fonts it knows how to load
(listed in SKILL.md). There is no font-size setting at account, workspace or user level; the
new suite has only a per-browser accessibility text scale (90, 100, 115, 130 %).

## Optional `appearance` section in brand.json

Pins values the kit's roles would not pick. Only these keys; anything else blocks the plan.

```json
{
  "appearance": {
    "primaryColor": "#1b4f9c",
    "fontFamily": "Montserrat",
    "logo": "assets/logos/logo-horizontal.svg",
    "favicon": "assets/logos/icon.svg",
    "wallpaper": "assets/images/background-01.jpg"
  }
}
```

In a workspace's `brand.json` the keys are `primaryColor` (written as the workspace `color`),
`logo` and `wallpaper`. Paths are files of the kit (`assets/…`, never `_scan/`, never a URL).

## Backup format

`accounts/<domain>/.prolibu-backups/appearance-<account|workspace-<code>>-<time>.json`:
`{kind, domain, target, takenAt, values: {primaryColor, fontFamily, logo, favicon, wallpaper},
files: {<key>: {_id, filePath, isPublic, mimeType, size, sha256}}, faviconVersion}`. `restore`
accepts only these keys, file ids that still exist, and hex colors.
