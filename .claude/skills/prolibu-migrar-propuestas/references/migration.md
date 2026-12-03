# Migration details

Claims marked **(unverified)** were not tested live: check them on the account before relying
on them. The rest was tested live on two accounts that moved to the new model (Nov 2026).

## Old model vs. new model

| Topic | Old model | New model |
| --- | --- | --- |
| Where it lives | `deal.proposal` (inside the deal) | `Proposal` record with `deal` |
| How many | One per deal | Several; one principal |
| Create / edit | `PATCH /deal {proposal: {…}}` | `POST` / `PATCH /proposal` |
| Turn on | `proposal.enabled: true` (moves the stage) | It exists or it does not |
| Read the quote | `deal.proposal.quote` | `GET /proposal/?deal=<id>` → `.quote` of each |
| `deal.proposal` | The real proposal | Summary of the principal; never write it |
| Status | None | Draft / Ready (advisor), Approved / Denied (stage) |
| Approve | The deal's stage | `PUT /deal/approveProposal` |
| Versions | `deal.proposalVersions`, by hand | Automatic per proposal; never by hand |
| Own data | Deal custom fields | Deal **or** Proposal custom fields |
| Client link | `/view/deal/<deal>/<contact>` | Same + `?proposal=<id>` for non-principals |
| Deal page in the app | `/ui/spa/suite/deals/edit/<id>` | `/ui/spa/suite/deals/<id>` |

## API recipes

### Create a deal with a proposal

1. **Contact:** `GET /contact/?email=<lowercase>` → `PATCH` only what changed, or `POST` with
   `assignee` and `workspace`. Do not silently move an existing contact's owner or workspace.
2. **Lines:** for each product, `GET /quote/formatlineitem?pricebookEntryId=<id>` returns the
   whole line (name, price, family, snippets). Use it as is and put yours on top:
   `{ ...line, quantity, discountAmount, discountRate: 0 }`.
   - `discountAmount` is **per unit**, in currency; `discountRate` is a **decimal** (0.05 = 5 %).
   - A line with only `{productCode}` fails ("requires a product name").
   - Notes the client sees under the line: `specialNotes: ["text"]`; `internalNotes` the same,
     private.
   - A formatted line can weigh ~160 KB: from a terminal send the body from a file.
3. **Deal:** `POST /deal {dealName, contact, assignee, stage, workspace, customFields}`. Without
   `assignee` the deal stays unassigned. `deal.contact` points to a **Contact**, not a Lead.
4. **Proposal:** `POST /proposal {deal, title, status: 'Ready', visibleToClient: true,
   template: {layout}, quote: {quoteCurrency, lineItems}, customFields}`.
5. **Second or later proposal:** check `visibleToClient` in the response and, if it came back
   `false`, `PATCH /proposal/<id> {visibleToClient: true}`.

### Edit

- `PATCH /proposal/<id> {title, quote: {...current.quote, quoteCurrency, lineItems}}`: totals
  are recomputed. Keep the existing lines (they may carry edits made in the app) and change only
  quantities and discounts.
- `customFields`: send the object **merged** with the proposal's current one.
- `template: {layout}`: send it **only if it changed**; sending it again replaces the proposal's.
- Status: only `Draft → Ready`. Never touch an `Approved` or `Denied` one.
- Deal data (name, owner, deal custom fields): `PATCH /deal/<id>`. Reassign with
  `{assignee, workspace: <owner's primaryWorkspace>}`.
- 409 `staleQuote` (accounts with commercial exceptions): read the proposal again, re-apply your
  change and retry.

### List and search

- A deal's proposals: `GET /proposal/?deal=<dealId>&sort=createdAt&limit=50`.
- Deals: `dealName[$regex]=(?i)<text>`, `assignee[$in][]=<userId>`, one `contact[$in][]=` per id;
  `populatePath=contact assignee stage` brings names and `stage.endFlowStage` in one call.

### Clean test data

Delete the non-principal proposals, then the deal, then the contact. The platform creates short
URLs by itself (contact page, deal page, client view): find them with
`GET /shorturl/?limit=50&sort=-createdAt&select=url` and delete the ones with your ids. On
accounts with a sync to an external CRM, what you create also reaches it: ask first.

## Piece by piece

### Internal sites (quoters, simulators, panels)

- Write the deal and each proposal **separately** (recipes above).
- **A proposal picker** when editing a deal, plus "new proposal". Default selection: approved →
  principal → most recent. Labels: Principal, the status, "Hidden from the client".
- **Principal vs. alternatives:** what lives on the deal (name, deal custom fields) changes only
  from the principal. A practical rule: it is the principal if `isPrincipal`, or if the deal has
  a single proposal.
- **Closed stage:** load with `populatePath=stage`; if `endFlowStage`, open read only, with the
  save button off and a notice.
- **Links** in the success message, e-mails and WhatsApp: the deal's page
  `/ui/spa/suite/deals/<id>`, and `?proposal=<id>` on the client link for non-principals.
- **Owner:** a gated site writes with the advisor's own session, so `createdBy` is the advisor;
  decide whether `assignee` is the advisor too.

### Iframes and plugins drawn inside the proposal

- **Data of that proposal** (quote, custom fields) is not in the client's view: serve it with a
  **public endpoint + script** (below).
- **Which proposal is on screen:**
  - Client's view: `?proposal=<id>` in the page URL (the principal may come without it). A
    same-origin iframe reads it from `window.parent.location` / `window.top.location`.
  - The app's preview panel: the host URL carries neither the deal nor the proposal. Find it in
    the host's requests:

    ```js
    const hits = [];
    for (const w of [window.parent, window.top]) {
      try {
        if (w === window) continue;
        w.performance.getEntriesByType('resource')
          .filter((e) => /\/view\/deal\/[a-f0-9]{24}\/([a-f0-9]{24}|none)/i.test(e.name))
          .forEach((e) => hits.push(e));
      } catch (e) { /* cross-origin */ }
    }
    hits.sort((a, b) => b.startTime - a.startTime); // the latest request is the open proposal
    ```

- **Fallback:** the proposal's own data first and, if it has none, the deal's (older proposals).
  If the endpoint **fails** on a non-principal proposal, show "not available", never the deal's.

### Endpoints

- **Public read** (`authentication.enabled: false`, see `prolibu-endpoints`):
  `GET /v2/endpoint/get/<route>?deal=&proposal=`. The script reads the proposal with its own key
  and returns **only** the data. Check that the ids are ObjectIds, that the proposal **belongs to
  that deal** and is `visibleToClient`; give the same answer for "does not exist" and "not of
  this deal"; return failures as data (`{ok: false, reason}`), never throw.
- **Create from another system:** an authenticated endpoint that receives the payload, upserts
  the contact, one deal per external reference (`refId`) and one proposal per quote (its own
  `refId`), with the recipes above.
- **The script's key expires.** Account tokens expire (about 30 days by default). Classic
  symptom: *every proposal shows the first one's data* → the endpoint answers `reason: 'error'`
  and the iframe falls back to the deal. Test the script's key first (401 "token expired"). Use a
  key that does not expire and can only read proposals; when you change it, change it in **every
  copy you keep** (the real one and any test clone), without printing it.

### Scripts with lifecycle hooks

- A hook on `Deal` that read `deal.proposal.quote` now sees only the principal's summary: changes
  on an alternative do not show there. Read the proposals with `GET /proposal/?deal=<doc._id>`.
- Editing a proposal's lines is a `PATCH /proposal`, not a `PATCH /deal`: a `Deal.afterUpdate`
  hook that expected to hear about quote changes may not fire **(unverified)**. Creating or
  deleting a proposal does update the deal (seen through the external CRM sync).
- To react to proposal changes, `Proposal` would have to be in
  `preference.integrations.lifecycleHooks.enabledEntities` and in the script's `lifecycleHooks`
  **(unverified)**: check the account's preferences first; a script that names an entity the
  account does not enable fails on every run.
- A hook that **wrote** `deal.proposal` must move to `POST/PATCH /proposal`.
- A hook that approved by changing the stage must use `approveProposal`, which also denies the
  sibling proposals.
- Review **inactive** scripts too: one still read `deal.proposal` after the migration.

### Scheduled scripts, reports and integrations

- Totals over `deal.proposal.quote.total`: the deal's amount is still the principal's; read
  `/proposal` only when you need every alternative. Never sweep thousands of deals with the admin
  key (it hit 429 on one account and the app stopped loading): `pagination.count` and few calls.
- Columns or reports on `proposal.quote` show the principal.
- Two-way sync (HubSpot): creating or deleting proposals pushes the deal, even a deal that was
  never synced; deals without an owner arrive created by the system user and unassigned.

## Per-proposal data (custom fields)

- A CustomField with `objectAssigned: "Proposal"` (`prolibu-custom-fields`); the account answers
  503 for about 30 s while it reloads its schema.
- Save it on create and on every update of each proposal. For the principal, **copy it to the
  deal too**, so older code that reads the deal keeps working.
- Do not backfill old proposals: read the proposal's value and fall back to the deal's. A backfill
  was tried once and reverted.
- Proposals of deals in a closed stage will never get their own value (they cannot be edited).

## Deploying sites without stale cache

- A site's assets redirect (302) to storage, which drops `?v=` and sends no Cache-Control: the
  browser keeps the old JS (a hard reload does not fix it inside an iframe). **Put the version in
  the file name** (`app-v23.js`, `styles-v23.css`) and update `index.html`, which is served fresh.
- Tests that load the JS read the file name from `index.html` instead of a fixed `app.js`.
- A test clone first; keep a backup of the published archive; the real one only on explicit order.

## Symptoms

| Symptom | Cause | Fix |
| --- | --- | --- |
| Every proposal shows the first one's data | The endpoint script's key expired → `reason: 'error'` → fallback to the deal | A non-expiring, read-only key in every copy that runs |
| The app's preview says "not found" but another tab loads | The host URL has no deal | Read it from the host's requests (above) |
| Deployed and the old JS still runs | The redirect drops `?v=` | Version in the file name |
| "Ver en Prolibu" gives 404 | Link to `/deals/edit/<id>` | `/ui/spa/suite/deals/<id>` |
| The client does not see the second proposal | It is born hidden | `PATCH visibleToClient: true` |
| 400 on save | Deal in a closed stage | Read only |
| 400 "Document key protected" | Writing `Approved` / `Denied` | Approve with `approveProposal` |
| 400 "requires a product name" | A line not built by formatlineitem | Use `/quote/formatlineitem` |
| 429 and the app stops loading | Bulk reads with one key | Few calls, `pagination.count` |
| Unassigned deals | The site sends no `assignee`, or the deal came from the external CRM without an owner | Send `assignee`; check the owner on the other side |
