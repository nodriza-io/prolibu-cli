---
name: prolibu-sync-connections
description: Set up, change and review the built-in sync connections of a Prolibu account with HubSpot, Shopify, WooCommerce and VTEX. Creates the connection and its credential from keys kept in a git-ignored file (never in chat), turns objects and directions on, sets price lists, field and stage mappings, tests it, creates custom fields from the store's specifications and runs imports — each after a preview and an explicit yes; lists the connections and what the account's version supports; finds setup problems; looks up the external system's fields, custom fields and stages; summarizes recent sync errors and imports. Use it whenever someone wants to connect VTEX, WooCommerce, Shopify or HubSpot, change or fix a connection, import products, or asks why a product, contact or deal did not sync, why products arrived without a price or image, which fields can be mapped, or how an import went. Spanish triggers: "conexión de sync", "no sincroniza", "no llegó el producto", "llegó sin precio", "mapear campos", "campos custom de VTEX", "conectar Shopify", "conectar WooCommerce", "conectar HubSpot", "crea la conexión", "configura la conexión con VTEX", "importa los productos", "cómo va la importación".
---

# Prolibu Sync Connections

## Central idea

A **sync connection** (`SyncConnection`) links the account with one external system. Nothing
moves just because it exists. A record syncs only when every gate is open: the account's sync
switch, the connection, the object's row and direction, the credential's permission, and the
field mappings. **Products also need a price list, or they arrive without prices.**

`scripts/sync.js` reads those gates and reports the closed ones. It sends only `GET` and
rebuilds each answer from a fixed list of fields: no credentials, mapping constants or record
values. Changes (create, configure, test, custom fields, import) go through the shared API
helper with a preview and the user's explicit yes: see **Set up or change a connection** below.
Your job is to find the cause, explain it, and fix it with the user's yes.

```
node .claude/skills/prolibu-sync-connections/scripts/sync.js <command> <domain> …
  connectors                                  account switch and available connectors
  list                                        the connections (up to 100)
  show     <connectionId>                     one connection's setup
  review   <connectionId> [--live]            setup problems, warnings and notes
  fields   <connectionId> <Object> [--search <text>] [--custom]   external fields (live)
  stages   <connectionId> [Deal|Contact]      external pipelines and stages (live)
  activity [--connection <id>] [--limit <1-100>]   recent errors and imports
```

Every command accepts `--profile <name>`. Output is JSON. Exit codes: 0 ok, 1 API error,
2 usage error (nothing sent).

**Live** commands (`fields`, `stages`, `review --live`) make the account read the customer's
external system. Field answers may be cached for about 10 minutes. Say so before the first one,
and run them only when the question needs them.

## Ask the user first

1. **Which account**, if `accounts/` has several domains. An administrator's key is needed.
2. **Which connection**, if `list` returns more than one that fits.
3. **What they expected:** which object, in which direction, and about when.

Keys go in a git-ignored file, not in the chat: ask the user to create
`accounts/<domain>/.prolibu-secrets/<connector>.json` with the keys named in the connector's guide
(for VTEX `{ "appKey": "…", "appToken": "…" }`). Never print, repeat or copy a key. If the user
pastes one in the chat anyway, you may write it into that file yourself; say once that the
conversation keeps it (the AI panel's transcript goes to the account's git repo) and suggest
replacing the key in the external system when the connection works.

## Steps

1. **Check support.** Run `connectors`. Versions differ between accounts: if the connector is
   not listed, say this account's version does not offer it, and stop. Do not guess.
2. **Find the connection** with `list`. If there is none and the user wants one, set it up
   (next section).
3. **Read the guide** for its `connector` before explaining anything specific to it:
   - `hubspot`: [`references/hubspot.md`](references/hubspot.md)
   - `shopify`: [`references/shopify.md`](references/shopify.md)
   - `woocommerce`: [`references/woocommerce.md`](references/woocommerce.md)
   - `vtex`: [`references/vtex.md`](references/vtex.md)

   For any other connector, report only what the script shows.
4. **Review.** Run `review <id>`. Explain each `problem` first, then each `warning`. A `note`
   is information, not an error. Use `show` for details, and add `--live` when the question is
   about field names.
5. **Check activity** with `activity --connection <id>` when records are missing. Group the
   errors by cause and give their counts.
6. **Look up fields or stages** only when needed. Use `--search` or `--custom` to keep it short.
7. **Report** what is wrong, what it affects, the change that fixes it, and what you could not
   check. Make the change with the user's yes (next section).

## Set up or change a connection

Needs an **administrator's key** (`403` otherwise: say so and stop). Every write follows
[`../_shared/WRITE-FLOW.md`](../_shared/WRITE-FLOW.md): show what will change in plain words,
stop until the user answers yes, send with `--confirmed`, read back. On a production account,
say so in the preview. Bodies go in a temp file and through the helper:

```
node .claude/skills/_shared/prolibu-api.js <domain> POST|PATCH|DELETE <path> --data-file <tmp>.json --confirmed
node .claude/skills/_shared/secret-body.js <domain> <tmp-template>.json <secrets-name> <tmp-body>.json
```

OAuth connectors (`authType: "oauth"` in `connectors`: HubSpot, MercadoLibre, Shopify's public
app) need the store owner to approve access in a browser: give the user the steps in the app
(Configuration › Sync connections › connect) and continue from step 4 once the connection exists.

1. **Credential** (`apiKey` connectors: VTEX, WooCommerce, a Shopify custom app). Write a template
   with placeholders, fill it with `secret-body.js` and `POST /v2/servicecredential`. The
   connector's `credential` in `connectors` gives the auth type and header names. VTEX:

   ```json
   { "serviceCredentialName": "VTEX <account>", "providerType": "http", "active": true,
     "http": { "baseUrl": "https://<account>.vtexcommercestable.com.br", "authType": "header",
               "headerName": "X-VTEX-API-AppToken", "secret": "{{secret:appToken}}",
               "header2Name": "X-VTEX-API-AppKey", "secret2": "{{secret:appKey}}" } }
   ```

   WooCommerce and a Shopify custom app use `"authType": "basic"`, `"username"` (consumer key
   or client id) and `"secret"`; see their guides. Delete both temp files right after. Read
   back with `select=serviceCredentialName providerType active`; the secret comes back encrypted
   (`g1:…`, masked by the helper). Never send a `g1:` value back.
2. **Connection.** `POST /v2/syncconnection` with `connectionName`, `connector`, `scope:
   "account"`, `instanceId` (the store's account or address), `credential` (the credential's
   `_id`), `active: true`, `autoReconcile: false`, and `objects`, `fieldMappings` and
   `stageMappings` copied from the connector's `defaultMappings` in `connectors` (its rows start
   `active: false`). Read back with `show`.
3. **Account switch.** If `connectors` shows `sync.enabled: false`, turn it on with
   `_shared/preferences.js` (`integrations.sync.enabled: true`); its preview says it starts every
   sync of the account.
4. **Objects, prices and mappings.** `PATCH /v2/syncconnection/<_id>` sends whole arrays: read
   the current `objects` / `fieldMappings` / `stageMappings` with `show`, change them, and send
   the full array (a partial array replaces the rest). Turn a row on with `active: true` and its
   direction; choose the unit (`externalObjectType`); for products set
   `pricebooks: [{ "source": "base", "pricebook": "<pricebook _id>" }]` (one entry per price
   source). Map a field as `{ objectType, prolibuField, externalField, direction, transform:
   "none" }` with names `fields` returns.
5. **Review** with `review <id> --live` and fix every `problem` before going on.
6. **Test** with `POST /v2/syncconnection/test` `{ "connectionId": "<_id>" }`. Say first that it
   refreshes the recorded permissions and may create webhooks in the store.
7. **Custom fields from the store** (VTEX specifications, Shopify metafields…):
   `POST /v2/syncconnection/customfields/<_id>/<Object>` with `{ "dryRun": true }` lists what
   would be created; show it with the keys (`keyWarning`), and only after the yes send
   `{ "dryRun": false }`. It **restarts the account**; then map each field (step 4).
8. **Import.** `POST /v2/syncconnection/reconcile` with `{ "connectionId": "<_id>", "objectType":
   "<Object>", "direction": "inbound" }`. **Always** send `connectionId`: without it every active
   connection of the account runs. Say how many records the store has (from `fields` or the
   user) and that it can create or update all of them. Follow it with `activity --connection
   <id>` and report created, updated, skipped and failed.
9. **Credentials later.** Rotate with a new secrets file and `PATCH /v2/servicecredential/<_id>`
   with only the changed `http` fields (a field left out keeps its value). Turn a connection off
   with `PATCH { "active": false }`; delete it with `DELETE /v2/syncconnection/<_id>` only after
   the user's yes, and delete its credential separately if nothing else uses it.

These steps follow the platform's schema and connector catalog (checked on a production and a
staging account); the full create-and-import path has not been run end to end by this skill's
tests yet. Read back after each step and stop at the first answer that differs.

## How it behaves

- **Direction.** `inbound` is into Prolibu, `outbound` is to the external system. A row with no
  direction moves nothing. A mapping with no direction works both ways.
- **Two levels.** The object's row and the field mapping must both allow the direction.
- **Permissions** come from the last check. Missing permissions mean unknown, not denied.
- **Prices.** A price is stored in a price list, not on the product, so a field mapping alone
  never creates one. Each extra price source needs its own price list. If the external currency
  cannot be read, existing prices keep theirs and new prices wait.
- **Custom fields.** Importing never creates them. Create them first (set-up step 7, the same as
  **Campos custom** in the app), which **restarts the account**, then map each field. Check
  `suggestedKey` first: accents and ñ are dropped (`Garantía` becomes `garantA`).
- **Deletions** sync only when `syncDeletes` is on, in both directions the row allows.
- **Only active** skips *new* inactive records. Records already in Prolibu keep updating.
- **Stages.** If two Prolibu stages share one external stage, inbound uses the first pair.
- **Catch-up.** `autoReconcile` is off by default; when on, it runs about every 15 minutes. A
  manual import ignores that setting. **Never suggest one as a test:** it can change many
  records, and older versions may run it on every active connection.
- **Rejected records.** Prolibu's own rules can refuse a record, such as one with a duplicate
  code. The job ends as completed, so the script reports it as `rejected`. Imports count it
  under `failed`.

## Symptoms

| Symptom | Likely cause | Fix (with the user's yes) |
| --- | --- | --- |
| Nothing syncs | `SYNC_OFF`, `CONNECTION_OFF` or `NO_ACTIVE_OBJECTS` | Turn on the gate that is closed |
| One object does not sync | `NO_DIRECTION`, `OBJECT_NOT_ENABLED`, `DIRECTION_NOT_SUPPORTED` or `NO_FIELD_MAPPING` | Fix that row, or explain that the connector cannot do it |
| It worked, then stopped | `NO_PERMISSION`, or repeated errors in `activity` | Review the external permissions, then check the connection again |
| Products have no price | `NO_PRICEBOOK` or `PRICE_ROW_WITHOUT_PRICEBOOK` | Choose a price list for each source |
| A field stays empty | `UNKNOWN_EXTERNAL_FIELD`, or the mapping's direction | Map a field that `fields` returns |
| A specification or `meta` field is not listed | It was not in the sampled records | Confirm its exact name; it may still exist |
| Some records are missing | `rejected`, or a pipeline or inactive-record filter | Fix the stated reason in the record or the filter |
| `403` | The key is not an administrator's | Ask an administrator. Do not switch profiles |
| `404` on one command | Wrong id, or a feature this version lacks | Run `list`; if the id is right, report it as unavailable |
| No jobs in `activity` | It is only a recent sample, and a queue that cannot be read also looks empty | Say it is inconclusive |

## Verify

- Every cause you report comes from a finding, an activity error or the connector's guide. Say
  which one, and label anything else as a possibility.
- After every change, run `review` again and compare; after an import, check `activity`.
- A clean review only means the checked settings have no known problem. It does not prove that
  records sync.

## Don't

- Change, test, import or create custom fields without the preview and the user's yes for
  that step. A yes covers the step shown, not the next ones.
- Start a `reconcile` without `connectionId`, or suggest an import as a test.
- Put a key on a command line, in a printed body or in the output; read a credential's secret
  or a profile file. Keys go only through `secret-body.js`.
- Read "no jobs", "no findings" or "not in the sample" as proof.
- Write `refId` on an object a connection syncs: it is how the sync matches records.
- Use this skill for a custom integration. Use `prolibu-integrations` for another system,
  `prolibu-external-refs` for ids and `prolibu-webhooks` for outgoing notices.

## Writing to an account

Reads and writes follow [`../_shared/WRITE-FLOW.md`](../_shared/WRITE-FLOW.md): read first,
preview in plain words, explicit yes, `--confirmed`, read back. `SyncConnection` and its
`ServiceCredential` are written only this way, with an administrator's key.
