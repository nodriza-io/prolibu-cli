---
name: prolibu-plugins
description: Create, develop and publish a Prolibu plugin (a React component that people drop into proposal documents from the editor's "Custom plugins" library) with `./prolibu plugin`, safely. Covers naming the plugin code, scaffolding it, the options form the editor shows, assets and styles, testing in the local Plugin Studio, and publishing without taking the live plugin down. Use it whenever someone wants a custom block, widget or component inside proposals, asks to create, build, update or publish a plugin, or reports a plugin that "shows in the editor but is blank in the proposal", "says published but nothing changed", or an options form that looks different in the editor. Spanish triggers: "crea un plugin", "publica el plugin", "un componente para las propuestas", "el plugin sale en blanco", "plugin personalizado".
---

# Prolibu Plugins

## Central idea

A plugin is a JavaScript bundle (React, UMD) that the account serves at
`/plugins/<owner>/public/plugins/<code>/<code>.js`. A person inserts it in a proposal from the
editor's **Custom plugins** library, fills its options form, and the proposal viewer and PDF
run it. The record lives at `/v2/plugin/<code>`. The one rule that breaks things: **the
server deletes the published bundle before it checks a new package**, so a package without
`<code>.js` at its root takes the live plugin down.

`scripts/plugin.js` does the fragile parts in code: it checks the code, the folder and the
bundle before anything runs, drives `./prolibu plugin create|prod` without a terminal (the CLI
hangs an agent when it asks a question), and reads the record back, because the CLI prints
`[DONE]` even when an upload failed. Your job is the conversation: agree on the code, what the
plugin shows and which options it takes, show the preview, and write only after a clear yes.

```
node .claude/skills/prolibu-plugins/scripts/plugin.js <command> <domain> <prefix> …
  status          <domain> <prefix>                         local folder + both records
  preview-create  <domain> <prefix> '{"description": "..."}'  writes nothing; returns a version
  create          <domain> <prefix> '<json>' --version <v> --confirmed
  preview-publish <domain> <prefix>                         builds dist/ locally; returns a version
  publish         <domain> <prefix> --version <v> --confirmed [--go-live]
```

Output is JSON. Exit codes: 0 ok, 1 API or CLI error, 2 usage error (nothing sent), 3 blocked
(nothing written). The plugin's source lives in `accounts/<domain>/plugins/<prefix>/`.

## Ask the user first

In plain business terms:

1. **What the block shows** in the proposal, and what the seller fills in for each use (those
   become the options form).
2. **The plugin code** (`<prefix>`): 2–50 lowercase letters, digits and hyphens. It is the
   record's id, the bundle's global name and part of every URL; it cannot change later.
3. **Who publishes.** Only an admin or a user with the Developer profile can create or update
   plugins. Re-upload with the key of the user who created the plugin.
4. **Publish now, or only develop locally?** Publishing a new or inactive plugin turns it on
   for everyone in the account (needs `--go-live`).

If `accounts/` has several domains, ask which one.

## Steps

1. **Read.** `status <domain> <prefix>` — is there a local folder, a bundle, and records
   `<prefix>` and `<prefix>-dev` on the server?
2. **Create (new plugins only).** `preview-create` with a one-line description; it blocks when
   the folder is not empty, either code exists, or the account folder has no git repo (the CLI
   would stop to ask for one). After a yes, `create … --version <v> --confirmed`. The CLI copies
   the template, runs `npm install` and creates `<prefix>-dev` and `<prefix>`; the script then
   turns both off, so nothing empty shows in the editor library. Only `<prefix>` ever gets a
   bundle.
3. **Build the plugin** in `src/`: one component, the options form, styles and assets as in
   `references/plugin-model.md`, `references/form-schema.md` and
   `references/assets-and-styles.md`. Keep `containerId` as the template sets it
   (`${__PLUGIN_CODE__}-plugin`) and keep a single `export default`.
4. **Try it locally.** Tell the user to run, in their own terminal,
   `./prolibu plugin dev --domain <domain> --prefix <prefix>` and open
   `http://localhost:<port>` (port from `settings.json`, 4500 by default; `--port` is ignored).
   That is the Plugin Studio; nothing reaches the account. Never start it yourself: it runs
   until stopped. Its "publish" button publishes to production; do not use it.
5. **Preview the publish.** `preview-publish` builds `dist/` and blocks when `dist/<prefix>.js`
   is missing or no `containerId` is `<prefix>-plugin` / `<prefix>`. Tell the user the version
   change, whether it goes live, and that the bundle is public.
6. **Wait for an explicit yes**, and a separate yes for `--go-live` when `goesLive` is true.
7. **Publish.** `publish … --version <v> --confirmed [--go-live]`; it refuses a stale version
   and exits 1 if the package, version or active state did not land.
8. **Report** the version, and ask the user to check it in a proposal **preview or the
   published proposal**, not only in the editor canvas.

## How the platform behaves

Details and evidence are in `references/plugin-model.md`. Read it when a case falls outside
the steps.

- **Bundle contract.** A UMD whose global is exactly `<code>` and returns
  `{ components: [{ containerId, label, render(node, payload), formSchema }] }`. The viewer finds
  the component by `containerId` `<code>-plugin` (or `<code>`); the editor canvas falls back to
  the first component, so a wrong id looks fine there and is blank in proposals.
- **Options reach the plugin** as `payload.comCompConfig.model` in proposals and in the editor.
  `ctx.formSchemaModel.model` exists only in the local Studio.
- **The editor's form is built from `optionsSchema`**, which `plugin prod` extracts from the
  first component's `formSchema`. It shows fewer field types than the Studio
  (`references/form-schema.md`).
- **Publishing order.** The CLI patches description, name, version, `active: true`, the
  options schema, readme and icon, then uploads the package last. A failed package leaves the
  metadata new and the bundle gone.
- **`config.json` `variables` never reach the server** (the record has no such field), even
  though `--watch` prints `[SYNC]`.
- **Everything published is public**: the bundle, every file in `src/assets` and the package
  zip are served without a session. Deactivating or deleting the record does not reliably stop
  that; the files stay under Files › `public/plugins/<code>/`.
- **Inactive plugins still run** in proposals that already use them; only the editor library
  hides them.

## Symptoms

| Symptom | Cause | Fix |
| --- | --- | --- |
| Shows in the editor, blank in the proposal | `containerId` is not `<code>-plugin` (old template had `example-plugin`) | Set `` containerId: `${__PLUGIN_CODE__}-plugin` `` and publish again |
| CLI said `[DONE]` but nothing changed | An upload failed and the CLI hid it | Use `publish`: it reads back, checks the served bundle and lists the CLI's `Failed to update …` lines |
| Plugin disappeared after a publish | Package without `<code>.js`; the server deleted the old bundle first | Fix the build so `dist/<code>.js` exists, then publish |
| Options look different in the editor than in the Studio | The editor ignores `x-component`, dates, passwords, arrays | Use the field types in `references/form-schema.md` |
| Images missing in the published proposal | `getAssetUrl` finds the base URL by script id, which the viewer does not set | See `references/assets-and-styles.md` |
| `<prefix>-dev` shows in the library and does nothing | The CLI creates it active and never uploads a bundle to it | Ignore it, or deactivate it in the app |
| 403 on create or publish | User is neither admin nor Developer, or cannot edit that record | Use an admin key or the creator's key |

## Verify

- `publish` reads the record back (the `package.json` version, active) and downloads the public
  bundle without a session to check it is the one just built. The server may keep the package's
  file id on a re-upload, so the id proves nothing.
- `status` shows both records with only the safe fields.
- The user opens a proposal preview with the plugin; the canvas alone proves nothing.

## Don't

- Run `./prolibu plugin create|import` with `--apikey`: it writes that key into
  `accounts/<d>/profile.json` (`create` rewrites that file on every run). `--profile` is refused
  for `create` and `publish`, because the CLI always writes with `profile.json`.
- Run any `./prolibu plugin` command by hand from an agent, or the Studio's publish button.
- Trust `[DONE]` or `[SYNC]` from the CLI.
- Rename `containerId`, add a named export, or ship more than one component expecting the
  editor to show the others' options.
- Put keys, tokens, customer data or anything private in the bundle or `src/assets`.
- Re-upload a plugin with a different user than its creator.

## Writing to an account

Reads and writes follow [`../_shared/WRITE-FLOW.md`](../_shared/WRITE-FLOW.md): domain, reads
only, plain summary, explicit yes, write, read back. `preview-create` / `preview-publish` are
the summary step and `create` / `publish` the writes. For how objects relate, see
`prolibu-platform-map`.
