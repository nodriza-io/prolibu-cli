---
name: prolibu-designer-agent
description: Set up and troubleshoot Prolibu's brand designer agent (the AI "Diseñador" that designs proposal pages inside the design editor, opened with the ✦ button) the way the platform does it — check the agent, its model and who can open it; write a brand guide skill ("Marca · <brand>") per workspace with its design-tokens block validated, and general rule skills; link the brand's photos and videos from /designer-assets/<brand>/ to a skill; link or unlink skills from the designer; and explain what each user gets. Use it whenever someone wants to add a brand to the designer, change its palette, fonts or logo, give it photos, add a rule ("event proposals carry the cancellation page"), or reports that the ✦ button does not show, the designer ignores the brand, uses the wrong photos or the base palette, text overflows, or the model is too expensive. Spanish triggers: "diseñador IA", "agente diseñador", "botón ✦", "no me sale el diseñador", "guía de marca", "Marca ·", "paleta de la marca", "fotos de la marca", "designer-assets", "el diseñador no usa la marca", "el diseñador usa otras fotos".
---

# Prolibu designer agent

## Central idea

The designer is **one AI agent that claims the `designStudio` surface** (usually named
"Diseñador"). The editor's ✦ button opens it in a window (`/ai?variant=compact`). It does not
route through skills like other agents: its skills are **context it loads**, chosen per document.

- **The document decides the brand.** On a deal, the brand is the deal's workspace (fixed). On a
  template, it is the template's workspace or the user's primary one; the user may switch only
  among their own workspaces. Nothing the browser or the model sends is trusted.
- **Skills** are normal `agent` skills in the designer's `skills` list. A skill's **workspace is
  its brand**; no workspace = a **general** skill for every brand. A skill named exactly
  `Marca · <brand>` **with a workspace** always loads for that workspace and may end with a
  ```` ```json design-tokens ```` block (colors, fonts, logos). The agent picks the other skills by
  their `classification` with its `use_design_skills` tool.
- **Photos and videos** are the skill's `resources`: CloudDrive files or folders, by convention
  under `/designer-assets/<brand>/`. Only **public** images and videos are offered.
- **Functional pages** (quote, payments, signature, approval…) are inserted as presets, never
  designed. Model size matters: small models break layouts.

The rule that breaks things: **the platform never says when a brand is wrong.** A misspelled
`Marca ·`, a skill without workspace, an invalid tokens block, a private photo or a skill missing
from the agent's list all save fine and are silently skipped. The script checks each of them.

```
node .claude/skills/prolibu-designer-agent/scripts/designer.js <command> <domain> …
  status  <domain>                          agent, model, actions, skills per brand, who can open it
  skill   <domain> <skill _id | SKL-code>   one skill: brand or general, tokens, text, photos
  catalog <domain> [--workspace <id>] [--deal <id>] [--template <id>]   the live menu, as the profile user
  user    <domain> <e-mail | user _id>      why the ✦ shows or not for someone, and which brands they get
  preview <domain> '<plan json>'            writes nothing; returns a version
  apply   <domain> '<plan json>' --version <v> --confirmed
  brands  <domain>                          the brands the ✦ offers: one per workspace with a brand guide
  context <domain> --workspace <id> --out <folder>   writes what the ✦ loads for that brand into a
                                            folder of accounts/<domain>/ (for a local design draft)
```

Output is JSON. Exit codes: 0 ok, 1 API error, 2 usage error (nothing sent), 3 blocked
(nothing written).

## Ask the user first

1. **Which brand, and which workspace is it?** One brand = one workspace. A rule for every brand
   is a general skill (`"workspace": null`).
2. **The guide's text** (tone, layouts, what to avoid) and, for a brand, its **colors (#rrggbb),
   fonts (family + weight) and logo** (https URL or a small embedded image, with width and height).
3. **Photos and videos:** which folder of `/designer-assets/<brand>/`. Say that they must be
   public (proposals are opened by people outside the account), so anyone with a link opens them.
4. **Domain**, if `accounts/` has several.

## Steps

1. **Read.** `status`. Read `problems` first (they break the designer for everyone or for a
   brand), then `warnings`. For one brand: `skill <id>` and `catalog --workspace <id>` (what the
   editor's menu really returns: brand, palette, skills, photo counts).
2. **Plan** one change. Kinds:

   ```json
   {"kind":"skill","set":{"skillName":"Marca · Acme","classification":"Acme brand guide: always for Acme documents.",
    "content":"# Acme\n…","workspace":"<workspace _id or code>"},
    "tokens":{"tokens":{"color":{"primary":"#0a3d62"},"font":{"heading":{"family":"Inter","weight":700}},
              "logo":{"main":{"src":"https://…/logo.svg","width":160,"height":40}}},
              "assets":{"folder":"/designer-assets/acme/"}}}
   {"kind":"skill","id":"SKL-…","set":{"classification":"…"}}
   {"kind":"skill","set":{"skillName":"Event cancellation page","classification":"Use it when …","content":"…","workspace":null}}
   {"kind":"resources","skill":"SKL-…","add":["designer-assets/acme/","<file _id>"],"remove":["<file _id>"]}
   {"kind":"link","skill":"SKL-…","action":"add"}
   ```

   - `set`: `skillName`, `classification` (≤ 300, required), `content`, `description`,
     `workspace` (required on create; `null` = general), `active`. Skills are created as `agent`.
   - `tokens` replaces the block at the end of `content`; `null` removes it.
   - `resources`: file or folder `_id`s, or paths of the profile user's own drive. At most 20.
   - `link` adds the skill to the end of the designer's list (`position` to choose) or removes it.
3. **Preview.** Tell the user: create or update, the brand (workspace) or "general", whether it
   always loads, the token groups or why the block is invalid, each `warning`, and for resources
   how many usable photos and who will get them (`whoGetsThem`).
4. **Wait for an explicit yes.** A `link` (it changes the designer for every user of that brand
   at once) needs its own yes, after the skill exists.
5. **Write.** `apply` with the same plan, `--version` and `--confirmed`. It refuses when anything
   changed since the preview, or on blockers.
6. **Report** the skill code, its brand, what is still missing (`nextSteps`, e.g. the link), and
   run `catalog --workspace <id>` after a link to show what the menu now returns.

## A local design draft with a brand

The CLI page's Design tab (`npm run ui`) designs the way the editor's ✦ does. A draft in
`accounts/<domain>/design/<name>/` is a design editor document (`document.json`, pages and
nodes); its topic in the AI panel has the ✦'s own tools (`mcp__designer__insert_pages`,
`read_page`, `replace_node`…), its production instructions and, with each message, the editor's
context (page in view, pages, brand). The page draws each page with the editor's renderer, and
the proposal viewer's (doc-render) fills its variables and components (quote, approval, agent
card…) with the editor's sample deal. While the designer writes an `insert_pages` call, its
pages appear after the document's as «being designed…», compiled as the editor's live preview
does, until the real insert replaces them. With «Comment», a click on a piece of a page pins a
numbered comment on that node (`comments.json` in the draft); «Send to the designer» sends the
open ones as one message, each with its node id, and they show as sent.

The tools, the knowledge and the renderer come from the private design-studio repo, so this
public repo never holds them: `npm run design:sync` downloads them into
`cli/commands/ui/design/engine/` (git-ignored) from a release of design-studio, with the GitHub
CLI of someone who has access to it. Without it, the tab says so instead of designing. To update
that release from the editor's code: `npm run design:sync -- --design-studio <checkout>
--doc-render <clone> --publish`.

A draft created with a brand has `"brand": { "workspace", "name" }` in `design.json` and a
`brand/` folder written by `context`, read from the same menu the editor reads:

- `brand.json`: the workspace, the guide, the skills (`id`, `alwaysOn`, `classification`, `file`)
  and the brand's own `tokens`, unmerged (the engine merges them over the editor's base).
- `skills/NN-<name>.md`: each text as the model gets it (no tokens block, cut at 24,000);
  `use_design_skills` reads them.
- `assets.json`: the brand's photos and videos as the menu lists them; `list_assets` reads it.

`context` reads only; it replaces its own folder (one with `brand.json`) and refuses any other.
The designer's `use_brand` runs it again for the draft.

## How the platform behaves

Details and evidence: `references/designer-model.md`.

- **One active agent per surface.** The server refuses a second. With none active, the ✦ is
  hidden for everyone. Its setup (surface, the 17 editor tools plus the builtin
  `use_design_skills`, instructions, open to everyone) is done by a developer with the editor
  repo's setup script; this skill does not change the agent except its skill list.
- **Who sees the ✦.** Admins; others when the agent is open to everyone (or they are its user,
  creator or collaborator) **and** their roles allow the AI chat (`Resource@AiChat.*`); in Strict
  mode a user without roles gets nothing. On a deal they cannot open, the menu answers 404.
- **Skills are not filtered by the user's access.** Whoever opens the designer on a document of a
  workspace gets every skill of that workspace, the general ones, and their linked files.
- **Brand guide:** exactly `Marca · ` (capital M, middle dot) and a workspace. Several in one
  workspace all load; the first in the agent's list gives the palette. Text after removing the
  block is cut at 24,000 characters per skill and 48,000 per turn. A bad block = base palette.
- **A create without workspace** lands in the creator's primary workspace; the script clears it
  for a general skill.
- **Resources:** whoever saves must be able to read every file (else 403 for the whole save);
  record attachments are refused (400); at most 20. A folder offers its owner's public images and
  videos under it (up to 500); private, hidden, trashed and non-media files are skipped silently.
  Trashing a file gives it a new id, so the link dies.
- **Model:** with no model on the agent, the cheapest medium one of its credential is used. Users
  may pick any model of the credential in the window, small ones too.

## Symptoms

| Symptom | Cause | Fix |
| --- | --- | --- |
| No ✦ for anyone | No active `designStudio` agent | `status`; a developer runs the editor's setup |
| No ✦ for one user | Agent not open to them, no AI chat role, Strict with no role, or a deal they cannot open | `user <email>`; an admin gives the role (prolibu-access-review) |
| The designer ignores the brand | Skill not linked, no workspace, name not exactly `Marca · `, prompt or inactive skill, deal in another workspace | `skill <id>`, then `catalog --deal <id>` |
| Base colors instead of the brand's | Invalid or missing tokens block (the menu warns) | `skill <id>` → `tokens.error`; fix with a `tokens` plan |
| No photos, or another brand's photos | Folder not linked, files private, or the document is in another workspace | `skill <id>` → `resources`; `catalog --workspace <id>` |
| The end of a long guide is ignored | Text over 24,000 characters | Shorten it or split it into rule skills |
| Text overflows, sizes and fonts lost | A small model was used | `status` → `model`; leave the agent's model empty or medium+ |
| `{{{contact.firstName}}}` in the editor | Deal variables: they fill in when the proposal is viewed with its deal | Expected; only real deal fields are accepted |
| An expensive model by default | The agent's model, or the user's pick | `status` → `model.offered` with list prices; change it with prolibu-ai-agents |

## Verify

- `apply` reads the skill back, checks each field and re-validates the saved tokens block.
- After a `link`: `catalog --workspace <id>` shows the brand, `palette: valid`, the skills and the
  photo count; `user <email>` shows what a given person gets.

## Don't

- Change the designer's instructions, actions, model, surface or credential here (prolibu-ai-agents
  or the editor's setup), or create a second designer agent.
- Name a general rule `Marca · …`, or put a brand guide without a workspace.
- Link private, personal or confidential files: everyone who designs for that brand gets them,
  and they must be public to show.
- Send chat turns to "test" the designer: each one spends the account's AI credits. Ask the user
  to try it in the editor.
- Read or print skill contents beyond what the user asked; never the agent's credential.

## Security

- **Who:** reads need an admin profile for the full picture (access mode, roles); writes need
  rights on skills, and on the agent for `link`. The script never reads the agent's credential.
- **Data:** brand guides, photo URLs and, in a turn, the open deal's data and the user's request go
  to the LLM provider of the agent's credential. Linked photos must be public: anyone with a link
  opens them, so never link personal or confidential files.
- **Entry points:** the editor's ✦ window (`/ai`), the menu and models endpoints, and the
  agent-only `use_design_skills` tool (refused outside a person's chat turn and for other agents).
- **Changed ids:** the document and workspace are re-read with the user's access on every call;
  a skill id outside the document's catalog is rejected; non-hex ids answer 400.
- **Revoke:** unlink or deactivate the skill, remove the resource or make the file private,
  deactivate the agent (prolibu-ai-agents), or take the AI chat role away. Details:
  `references/designer-model.md` → Revoking.

## Writing to an account

Follow [`../_shared/WRITE-FLOW.md`](../_shared/WRITE-FLOW.md): domain, reads only, plain summary,
explicit yes, write, read back. `preview` is the summary and `apply` the write. Uploading photos
and making them public is `prolibu-files`; brand colors and fonts from a website,
`prolibu-brand-assets`; the agent itself, `prolibu-ai-agents`; who has which role,
`prolibu-access-review`.
