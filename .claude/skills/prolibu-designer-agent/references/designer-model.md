# The designer agent: how the platform behaves

Verified against the platform's code and a live non-production account (December 2026). Claims
marked *code only* could not be exercised live (they need another user's session or a chat
turn that spends AI credits).

## The pieces

| Piece | Where | What matters |
| --- | --- | --- |
| The agent | `AiAgentProfile` with `surfaces: ["designStudio"]` | One **active** agent per surface (a second answers `400 Surface "designStudio" is already served by agent "…"`). Picked by `_id` ascending among active ones, the first the user may access. |
| Its tools | The agent's `actions` | 17 `client` actions that run in the editor (`insert_pages`, `insert_preset`, `list_assets`, `use_brand`, `list_brands`, `use_deal`, `read_page`, `replace_texts`, `replace_node`, `calculate`…) and one `builtin` action wrapping `useDesignSkills` (the model calls it `use_design_skills`). Without that builtin action no skill is ever loaded. |
| Brand guides and rules | `Skill` records (`skillType: "agent"`) in the agent's `skills` | Context, never router modes: the agent gets no `enter_skill_*` tools. |
| Photos and videos | `Skill.resources` | CloudDrive file or folder ids. |
| The menu | `GET /v2/aichat/designer/catalog?dealId=|templateId=|workspaceId=` | What the editor's window shows: `workspace`, `locked`, `choices`, `brand` (`name`, `tokens`, `warning`), `skills` (no content), `assets`, `assetsTruncated`. `no-store`. |
| Models | `GET /v2/aichat/designer/models` | The agent credential's models with tier and list price, and the default. Never the credential. |

The agent's setup (surface, actions, instructions, `allowEveryone.view: true`) is done by the
editor repository's setup script, run by a developer with a dry-run first. The agent and its LLM
credential are created by hand.

## Which workspace a turn uses

| Document | Workspace |
| --- | --- |
| A deal | The deal's (read with the user's record access; not visible → `404 Negocio no encontrado`). Fixed. |
| A template | The template's; else the user's primary. `workspaceId` may pick another, only among the user's active primary, shared and selectable workspaces (`403` otherwise). |
| A new template without id | The user's primary. |
| No designer context at all | None: only general skills, and the model is told to ask for the message again. |

- Ids must be 24-hex strings; anything else (an object such as `{"$ne":1}`) answers `400`.
- The workspace choices are capped at 50, sorted by name. An admin may pick any active workspace,
  but only the first 50 are listed and selectable; past that the menu answers `403`.
- When the model switches brand with `use_brand` and it succeeds, the same turn moves to that
  workspace (re-resolved with the user's access on every skill load).

## The catalog of a document

Skills kept, in the agent's order: in the agent's `skills`, `skillType: "agent"`, `active` not
false, and `workspace` equal to the document's or empty (general). A skill whose workspace cannot
be read is dropped. It is **not** filtered by the user's own access to the skill record.

- `alwaysOn`: a skill **with a workspace** whose `skillName` starts with `Marca ·` (exact text:
  capital M, a space, U+00B7 middle dot). The first of them gives `brand` (palette, fonts, logos).
- At most 100 skills (brand guides are never cut); `truncated: true` beyond.
- `use_design_skills` without ids returns the catalog and the texts of the always-on and pinned
  skills (the user pins up to 10 per workspace in the window, kept in the browser); with `ids`
  (≤ 10) their texts; ids outside the catalog come back in `rejected`. It only runs in a chat turn
  started by a person, for the designer agent; free mode ("libre") returns nothing.
- Each text, without the tokens block, is cut at 24,000 characters, and a turn's loaded texts at
  48,000 (`(…recortado)` at the end). Texts are removed from earlier turns' history: the agent
  loads them again every turn.
- After a turn the window shows "Usó: …" with the names of the skills loaded.

## The design-tokens block

At the end of the brand guide's `content`:

````
```json design-tokens
{"tokens": {"color": {…}, "font": {…}, "logo": {…}, "type": {…}, "space": {…}, "radius": {…}},
 "photos": ["https://…"], "assets": {"folder": "/designer-assets/<brand>/"}}
```
````

Every block is removed from the text the model reads; only the first is validated, whole, up to
400 KB. Invalid → `brand.tokens: null` and `brand.warning: "The brand has no valid palette; the
base one is used."` The editor checks the same rules.

| Group | Rule |
| --- | --- |
| keys | 1–40 of `A-Z a-z 0-9 _ -`, not `__proto__`/`constructor`…; at most 100 per object; `tokens` needs one group |
| `color` | `#rrggbb` |
| `font` | `{family, weight, style?, transform?}`: family letters, digits, spaces, `-` (1–80); weight 1–1000; style `normal|italic|oblique`; transform `none|uppercase|lowercase|capitalize` |
| `logo` | `{src, width, height, alt?}`: src an https URL or `data:image/(png|jpeg|svg+xml|webp);base64,…` up to 200 KB; width and height > 0 and ≤ 10,000 |
| `type` | a number ≥ 0, or `{size ≥ 0, lineHeight?, letterSpacing?}` |
| `space`, `radius` | numbers ≥ 0 |
| any other group | numbers, or text of letters, digits, spaces and `_ . % # / , + -`, one level deep |
| `photos` | up to 100 https URLs (no user or password, ASCII host, no quotes or parentheses) |
| `assets.folder` | `/…` with letters, digits, `_ - . /`, no `..` or `//` |

## Resources

At save time (any skill type), when `resources` changes:

- Not a list of ObjectIds → `400` (`El campo 'resources.0' requiere un [objectid]…`). More than 20 →
  `400 Máximo 20 recursos por skill.`
- The **last writer** must be able to read every file: admins skip the role check; others need
  `Resource@File.*`, `Resource@File.findOne` or `Resource@*.*` (or no roles outside Strict) plus
  record access to each file. Otherwise `403 No tienes acceso a uno de los recursos.` (it never
  says which, nor whether it exists). *Non-admin path: code only.*
- A record attachment (`apiFile`, paths under `.api/`) → `400 Un archivo adjunto a otro registro…`.

At design time the files are read **without** the user's access: whoever can use the skill uses
its files.

- A file counts when it is an image or video, public (`isPublic` not false), not hidden, not a
  preview (`.thumb-…`), not trashed, not an attachment, and has a URL.
- A folder lists its **owner's** files under its path (both `path/` and `/path/`), public media
  only, up to 500 in total for the menu (`assetsTruncated`). The drive root lists nothing.
- Missing ids (deleted, or trashed: the trash gives a new id) are skipped silently.
- The menu only lists assets when a workspace was resolved.
- Each entry's `description` is what the model reads to choose a photo; describe the files.

## Who can open the designer

`GET /v2/aichat/designer/catalog` answers `404` (no active agent, or the document is not visible)
or `403` (no access): the editor then hides the ✦. The gates, in order:

1. **Role (action gate):** non-admins with roles need `Resource@AiChat.*`, `Resource@AiChat.designerCatalog`
   or `Resource@*.*` (the system role "Access Permissions - AI Chat" grants it). Without roles:
   allowed unless the account is in Strict mode. Revocation roles subtract.
2. **Agent access:** admin, `allowEveryone.view`, the agent's user (`assignee`), its creator, or a
   collaborator.
3. **The document:** the deal or template opened with the user's record access.

The agent's own user must be Active with "AI agent" on, and the agent needs an LLM credential,
or every turn fails (`agent user missing or inactive`, `agent has no providerCredential`).

## Models

- Tiers: small, medium, large (list prices per million tokens). The designer needs at least
  medium when nobody picked one: no model on the agent = the cheapest medium model of its
  credential. A model set on the agent is used as is, even a small one.
- The window offers every model of the credential; a user's pick of a valid model wins for that
  turn. A local developer credential is never offered there.
- Turns spend the account's AI credits; up to 80 tool rounds per designer turn.

## Revoking

| To stop… | Do |
| --- | --- |
| a brand's guide or a rule | `link` remove, or `set.active: false` |
| one photo or folder | `resources.remove`; or make the file private / trash it (prolibu-files) |
| the designer for everyone | deactivate the agent (prolibu-ai-agents); the ✦ disappears |
| one user | take the AI chat role away, or close the agent to everyone (prolibu-access-review / an admin) |
| a public photo link already shared | make the file private (prolibu-files); a moved file may leave an old public copy |
