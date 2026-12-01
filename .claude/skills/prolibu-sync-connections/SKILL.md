---
name: prolibu-sync-connections
description: Review the built-in sync connections of a Prolibu account with HubSpot, Shopify, WooCommerce and VTEX, read only. Lists the connections and what the account's version supports; explains objects, directions, field and stage mappings, price lists and permissions; finds setup problems; looks up the external system's fields, custom fields and stages; summarizes recent sync errors and imports. Use it whenever someone asks why a product, contact or deal did not sync, why products arrived without a price or image, which fields can be mapped, how to set up one of these four connections, or how an import went. Spanish triggers: "conexión de sync", "no sincroniza", "no llegó el producto", "llegó sin precio", "mapear campos", "campos custom de VTEX", "conectar Shopify", "conectar WooCommerce", "conectar HubSpot", "cómo va la importación".
---

# Prolibu Sync Connections

## Central idea

A **sync connection** (`SyncConnection`) links the account with one external system. Nothing
moves just because it exists. A record syncs only when every gate is open: the account's sync
switch, the connection, the object's row and direction, the credential's permission, and the
field mappings. **Products also need a price list, or they arrive without prices.**

`scripts/sync.js` reads those gates and reports the closed ones. It sends only `GET` and
rebuilds each answer from a fixed list of fields: no credentials, mapping constants or record
values. It never changes a connection. Your job is to find the cause, explain it, and tell an
administrator what to change in the Prolibu app.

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

Never ask for a key, token or password. If one is pasted in the chat, do not use or repeat it;
tell the user to replace it in the external system.

## Steps

1. **Check support.** Run `connectors`. Versions differ between accounts: if the connector is
   not listed, say this account's version does not offer it, and stop. Do not guess.
2. **Find the connection** with `list`. If there is none, use the guide below to explain the
   setup; an administrator creates it in the app.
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
7. **Report** what is wrong, what it affects, the exact change for the administrator, and what
   you could not check. Do not make the change through any other route.

## How it behaves

- **Direction.** `inbound` is into Prolibu, `outbound` is to the external system. A row with no
  direction moves nothing. A mapping with no direction works both ways.
- **Two levels.** The object's row and the field mapping must both allow the direction.
- **Permissions** come from the last check. Missing permissions mean unknown, not denied.
- **Prices.** A price is stored in a price list, not on the product, so a field mapping alone
  never creates one. Each extra price source needs its own price list. If the external currency
  cannot be read, existing prices keep theirs and new prices wait.
- **Custom fields.** Importing never creates them. An administrator uses **Campos custom**
  ("Custom fields"), which **restarts the account**, and then maps each field separately. Check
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

| Symptom | Likely cause | What to tell the administrator |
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
- After the administrator changes something, run `review` again and compare.
- A clean review only means the checked settings have no known problem. It does not prove that
  records sync.

## Don't

- Create, edit, turn on, test or delete a connection, or start a sync, an import or a custom
  field creation. **Test** can also change things: it may refresh permissions and create
  webhooks in the store.
- Read credentials, tokens or users, or call the sync routes by hand to get more detail.
- Read "no jobs", "no findings" or "not in the sample" as proof.
- Write `refId` on an object a connection syncs: it is how the sync matches records.
- Use this skill for a custom integration. Use `prolibu-integrations` for another system,
  `prolibu-external-refs` for ids and `prolibu-webhooks` for outgoing notices.

## Reading an account

Reads follow [`../_shared/WRITE-FLOW.md`](../_shared/WRITE-FLOW.md). This skill has no write
step. `SyncConnection` and credentials are on the never-write list of `prolibu-platform-map`.
