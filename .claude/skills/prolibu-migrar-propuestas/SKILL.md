---
name: prolibu-migrar-propuestas
description: Migrate an account's own code to the new proposal model, where a Proposal is its own record and a deal has several — find every site, iframe, plugin, endpoint, hooked or scheduled script, report and integration that reads or writes the old proposal inside the deal (deal.proposal), and change each one the way the model works (separate deal and proposal writes, a proposal picker, the principal vs. the alternatives, closed stages read only, per-proposal data through a public endpoint, links with ?proposal=), then deploy and verify. Also explains how the new model behaves for code that builds on it. Use it whenever someone moves an account to "varias propuestas por negocio", writes a site or script that creates or edits proposals, or reports that deal.proposal no longer has the quote, an iframe shows another proposal's data, every proposal shows the first one's data, "Ver en Prolibu" gives 404, or the second proposal is hidden from the client. Spanish triggers: "migrar propuestas", "migrar al nuevo modelo de propuestas", "varias propuestas por negocio", "pasar el site a proposal", "deal.proposal ya no existe", "el iframe muestra la propuesta equivocada", "todas las propuestas muestran el plan de la primera".
---

# Prolibu: migrate to the new proposal model

## Central idea

In the **new model** ("records") a Proposal is its own record: `deal` (fixed at create),
`title`, `status`, `visibleToClient`, `isPrincipal`, `quote`, `template.layout`,
`customFields`, `refId`. A deal has several, in `deal.proposals`, and one principal
(`deal.principalProposal`) whose amount is the deal's. The rule that breaks migrated code:
**`deal.proposal` is now a summary of the principal that the server writes.** Code that reads
the quote or custom fields from it sees only the principal; code that writes it changes
nothing that matters.

This skill is about the account's **own code** (sites, iframes, plugins, endpoints, scripts)
and how to move it. The proposal records themselves (status, versions, preview, contracts) are
handled by `prolibu-proposals` and its `scripts/proposal-records.js`; read its
`references/proposal-records.md` for the model's rules. Quote lines come from
`/v2/quote/formatlineitem` (see `prolibu-quotes`).

Detailed recipes, per-piece changes and the symptom table are in
[`references/migration.md`](references/migration.md).

## Ask the user first

1. **Which account** (if `accounts/` has several) and whether it already runs the new model.
2. **Data per proposal:** does each proposal need its own data (a payment plan, a unit, a
   reference)? If yes it becomes a Proposal custom field, copied to the deal for the principal.
3. **Assignment:** who owns a deal created from a site (the advisor who creates it, or a rule).
4. **Closed stages:** confirm that deals in an end-of-flow stage open read only.
5. **External CRM:** is there a two-way sync (HubSpot…)? Creating or deleting a proposal pushes
   the deal there, so test records also arrive there.

## Steps

1. **Detect the model.** `node .claude/skills/prolibu-proposals/scripts/proposal.js model <domain>`
   (`"records"` = new model). On the old model nothing here applies.
2. **Inventory**, active and inactive code alike:

   ```
   grep -rnE "deal\.proposal|proposal\.quote|proposal\.enabled|/proposalversion|createRestorationPoint|deals/edit/|proposal:\s*\{" accounts/<domain>/
   ```

3. **Compare production with the repo** before touching anything (`prolibu-sites`,
   `prolibu-scripts`): production may carry changes the repo does not have. Bring them in first.
4. **Agree the plan** with the user: one line per file found, what changes, and the decisions
   above. Wait for a yes.
5. **Custom fields per proposal**, if decided: `prolibu-custom-fields` with
   `objectAssigned: "Proposal"`. The account restarts its schema for about 30 s (503).
6. **Change each piece** as `references/migration.md` says: internal sites, iframes and plugins
   inside the proposal, endpoints, hooked scripts, scheduled scripts, reports, links.
7. **Deploy to a test clone first** — a folder named `<name>-dev`, which is a site or script of
   its own — with the version in the file names of a site's assets (`app-v24.js`), then test. The
   real one only with the user's explicit order, following `prolibu-sites` / `prolibu-scripts`.
8. **Verify** with the checklist below and delete the test data.

## How the model behaves (what migrated code relies on)

- **Writes are separate:** `POST/PATCH /v2/deal` for the deal's data; `POST/PATCH /v2/proposal`
  for each proposal. The platform computes the totals; read them from the response.
- **The first proposal is the principal.** The principal cannot be deleted directly (400); it
  goes with the deal.
- **The second and later proposals are born hidden** (`visibleToClient: false`) even when the
  create sends `true`: patch it after the create when the client must see it.
- **Status:** `Draft` and `Ready` are the advisor's; `Approved` and `Denied` follow the deal's
  stage (writing them answers 400 "Document key protected"). Approving goes through the deal:
  `PUT /v2/deal/approveProposal {dealId, proposalId, approved: true}` approves that proposal,
  denies and hides the others and moves the deal; `approved: false` denies the whole deal.
- **Closed stages** (`stage.endFlowStage: true`): any edit of the deal or its proposals answers
  400, unless the preference `stageRules.allowEditInEndFlowStages` is on.
- **The client's link** is `/ui/spa/view/deal/<deal>/<contact|none>`; it opens the principal,
  and `?proposal=<id>` opens another. The client's JSON view does **not** carry a proposal's
  quote or custom fields (only id, code, title, status, visibility, template, attachments).
- **The deal's page** in the app is `/ui/spa/suite/deals/<dealId>`; the old
  `/ui/spa/suite/deals/edit/<id>` answers 404. There is no URL for one proposal.
- **Creating is not idempotent.** Give deals and proposals your own `refId` and read by it
  before retrying a failed create.

## Verify

- [ ] New deal from the site: deal + principal proposal with its own data, also copied to the deal.
- [ ] Second proposal on the same deal: visible to the client, its own data, the deal unchanged.
- [ ] The client's view shows the right data on each proposal (`?proposal=`).
- [ ] The app's preview panel shows the right data on each proposal.
- [ ] An older proposal without its own data shows the deal's.
- [ ] A deal in a closed stage opens read only.
- [ ] Links in success messages, e-mails and WhatsApp open the deal's page (no 404).
- [ ] The endpoint answers `ok: true` and the expected data for each proposal, and its script's
      key answers 200.
- [ ] No hook or script reads or writes `deal.proposal` expecting the real proposal.
- [ ] Test data deleted: non-principal proposals, the deal, the contact and the short URLs the
      platform created for them.

## Don't

- Write `deal.proposal`, or read another proposal's quote or custom fields from it.
- Write `Approved` / `Denied`, or approve by changing the stage: use `approveProposal`.
- Show the deal's data when the per-proposal endpoint **fails** on a non-principal proposal: that
  is another proposal's data. Show "not available".
- Run bulk reads over every deal with the admin key (one account hit 429 and the CRM stopped
  loading for its users): use `pagination.count` and few calls (`_shared/HEAVY-READS.md`).
- Backfill per-proposal data on old proposals; read the deal as the fallback instead.
- Deploy to production without the user's explicit order, or print a script's key.
