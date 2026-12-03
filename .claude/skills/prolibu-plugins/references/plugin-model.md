# Plugin model

Verified against the platform's code and live reads (November 2026). Ask the platform team
before relying on anything marked "not verified".

## The record: `/v2/plugin/<pluginCode>`

| Field | Notes |
| --- | --- |
| `pluginCode` | Primary key in the URL, unique. The skill's script accepts `^[a-z0-9][a-z0-9-]{1,49}$`. Generated as `PLG-…` when missing. |
| `pluginName` | Required. `plugin deploy` sets it to the PascalCase of the prefix. |
| `description`, `readme` | HTML and Markdown. |
| `active` | Defaults to `true`. Only the proposal editor's library (current editor) filters on it; the legacy editor and the viewer ignore it. |
| `version` | Required string, default `1.0.0`, no semver check. `plugin deploy` copies `package.json` `version`. |
| `icon` | File, public. Uploaded from `src/assets/icon.(svg|png|jpg|jpeg|gif)`. |
| `package` | File (zip), public. Uploading it unzips into `public/plugins/<code>/`. |
| `optionsSchema` | Free JSON, hidden. The editor builds the options form from it. |
| `assignee`, `collaborators` | Usual record access. |

There is **no `variables` field**. A POST drops it silently; a PATCH carrying only `variables`
fails with "Cannot be empty".

Routes: `GET /v2/plugin` (any signed-in user, filtered to the plugins they can see),
`GET /v2/plugin/search`, `POST /v2/plugin`, `GET|PATCH|DELETE /v2/plugin/<pluginCode>`.

## Permissions

- Creating, updating and deleting need `Resource@Plugin.*`: admins and the system **Developer**
  profile.
- Record access is the generic one: without `Record@Plugin.*` a user only sees and edits the
  plugins they created, are assigned to or collaborate on.
- Re-upload a package with the key of the user who created the plugin.

## Package upload

1. `PATCH /v2/plugin/<code>` multipart, field `package` (a zip).
2. The server **deletes** `public/plugins/<code>/` first, unzips the new package there, then
   checks that `<code>.js` sits at the zip's root. If not, it deletes the folder again and
   answers an error. The previous bundle is already gone.
3. On a re-upload the server may keep the package's file id and replace its content, so a
   new id is not proof of a new package; the served bundle is.
4. The upload size limit is the account's file-upload limit.

`plugin deploy` zips `dist/` at the root plus `src/assets/` under `assets/` (only when there is
an asset other than the icon).

## How proposals load a plugin

- The editor's **Custom plugins** library lists active plugins and inserts a node that the
  server turns into
  `<div id="<code>-plugin" data-plugin="true" data-plugin-library="<code>" data-comcompconfig='{"model":{…}}'>`.
- The proposal viewer and PDF look for `[data-plugin-library]`, load each referenced plugin's
  bundle from `/plugins/<createdBy>/public/plugins/<code>/<code>.js` (**without checking
  `active`**), then call `window[<code>].components[i].render(node, payload)` for the component
  whose `containerId` is `<code>-plugin`, or `<code>`. They retry for about five seconds.
- `payload.comCompConfig.model` holds the options the seller filled in. Values may arrive as
  strings.
- React 18 and ReactDOM are provided as globals (`window.React`, `window.ReactDOM`); the
  template marks them external.
- A named export changes the UMD's shape (`{ default, … }`), so `window[<code>].components` is
  undefined and the plugin renders nowhere. Keep a single `export default`.
- If the bundle exposes `styles`, the viewer adopts them as a stylesheet.

## The record and local development

`plugin create` makes one record, `<prefix>`, named after the folder. Nothing in the platform
ever loads a plugin from the developer's machine. Local development is the **Plugin Studio**
that `plugin dev` serves with Vite (`index.html` with `context.json` as sample data). It is
local only: it needs no API key and neither reads nor writes the record. The description and
`README.md` reach the record on `plugin deploy`.

The Studio listens on the local network (`--host`) and exposes a publish endpoint that runs
`plugin deploy` with the local key and no authentication. Run it only on a trusted network and
stop it when done.

## Local files

`accounts/<domain>/plugins/<prefix>/`: the template, `package.json` (`name` = the code, which
`vite.config.js` uses for the bundle's global, file name and `__PLUGIN_CODE__`), `config.json`
(description and git URL; its `variables` are not used by the server), `settings.json` (`port`,
which wins over `--port`), `README.md` (synced as `readme`), `src/index.tsx` (the components),
`src/assets/` (icon and assets), `dist/` (build output).

## CLI behaviour the script works around

| Command | Problem | What the script does |
| --- | --- | --- |
| `create` | Asks when the plugin folder exists, with no flag to skip it | `preview-create` blocks on a non-empty folder |
| `create`, `import` | `--apikey` overwrites `profile.json` | Never passes it |
| `create` | Asks to initialise git without `--no-git`, and asks for a repository URL whenever the account folder has no `.git`, even with `--no-git` | Passes `--no-git`; `preview-create` blocks when `.git` is missing |
| `create` | Creates the record active and empty, so it shows in the editor library and renders nothing | Turns it off right after and reads it back |
| `create` | `--description` is not a declared string flag; a description starting with `-` becomes other flags (`--repo` reaches a shell) | Passes `--description=<text>` as one argument |
| `deploy` | Hides failed PATCHes and prints `[DONE]` | Reads the record back and compares the public bundle with the build |
| `deploy` | Only warns when `dist/<prefix>.js` is missing, then uploads | `preview-publish` blocks |
| `deploy` | Sets `active: true`, re-enabling a plugin an admin turned off | Needs `--go-live` when the record is off or has never had a package |
| `dev` | `--port` is ignored | The skill reads `settings.json` |
