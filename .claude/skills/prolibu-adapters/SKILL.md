---
name: prolibu-adapters
description: Contribute a new API adapter to this CLI (lib/vendors/<vendor>/, like the Salesforce and HubSpot ones) and wire it as an outbound integration that sends Prolibu records to that system. Covers the facts to get from the vendor's docs, scaffolding the adapter, its map and a jest test, the shared contract (create, find, findOne, update, delete, getRefData), token caching in script variables, checking it against a local fake vendor, and the lifecycle-hook script with OutboundIntegration and DataMapper. Use it whenever someone wants Prolibu to push contacts, companies or deals to another CRM or ERP through a reusable client, asks to add or fix a vendor adapter, or reports an integration script that fails on every save with "Unexpected end of JSON input", asks for a new token on every run, sends "[object Object]" in a query, or creates duplicates in the other system, or wants to test an adapter with real vendor keys. Spanish triggers: "crea un adaptador", "nuevo conector", "integrar con otro CRM", "sincronizar contactos con", "adaptador de API", "outbound integration".
---

# Prolibu Adapters

## Central idea

An adapter is a class in `lib/vendors/<vendor>/<Name>Api.js` that talks to one outside system
with the same methods as `ProlibuApi`. The CLI never runs it: Prolibu scripts require it,
`./prolibu script` bundles it, and the platform runs the bundle in a sandbox that has the global
`axios`, `variables` and `setVariable`, and no `require`, `Buffer`, `URL`, `fetch` or `process`.
The one rule that breaks things: **an instance lives one run**; whatever must survive (the
OAuth token) goes to `setVariable` and must be read back defensively, or one failed login
breaks every later run.

`scripts/adapter.js` does the fragile parts in code: it scaffolds an adapter that already meets
the contract, checks any adapter against a local fake vendor (nothing reaches the real one),
and writes the hook script that wires it. Your job is the conversation: get the vendor's facts,
fill the vendor-specific parts, show each preview, and write only after a clear yes.

```
node .claude/skills/prolibu-adapters/scripts/adapter.js <command> …
  scaffold <vendor> [--name <Pascal>]                 preview; with --confirmed creates 4 files
  check    <vendor> --config '<fake json>' [--object <type>] [--token-path <regex>]
                    [--unauthorized-body '<json>']    contract checks against a fake vendor
  outbound <vendor> --domain <d> --prefix <p>         preview; with --confirmed writes the hook script
```

Output is JSON. Exit codes: 0 ok, 1 unexpected error, 2 usage error (nothing written or run),
3 blocked (the file exists, or a contract check failed).

## Ask the user first

1. **Which system and which objects** go out (Contact, Company, Deal), in which direction
   (adapters here send Prolibu → vendor), and on which events (created, updated, deleted).
2. **The vendor's API documentation** (link or pages) and whether it has a sandbox account. Do
   not ask for credentials: the checks use fake ones, and real keys go in the app's script
   variables, typed by the user.
3. **Is a full adapter needed?** One or two calls fit in the script itself with `axios`; an
   adapter is for a system several scripts or objects will use.
4. **If the vendor fails during a save:** block the save in Prolibu, or save, log and retry on
   the next update (the hook script's `BLOCK_SAVE_ON_VENDOR_ERROR`).

If `lib/vendors/<vendor>/` already exists, extend that adapter instead of adding another.

## Steps

1. **Get the vendor's facts.** Go through `references/vendor-questions.md` with the docs: auth,
   base URL, paths, create answer, 404 behavior, list syntax and paging, error body, field names,
   app link. Write down what the docs do not say; never invent it.
2. **Scaffold.** `scaffold <vendor>` (lowercase letters and digits) lists the files. Show them
   and end your turn, even when the request said "build it"; only after an explicit yes in a
   later message run it with `--confirmed`. It creates `<Name>Api.js`, `maps/ContactMap.js`, `README.md`
   and `test/vendor-<vendor>.test.js`, and never overwrites.
3. **Fill every `TODO(vendor)`** from step 1 (auth header, token request, paths, id field, list
   params and answer, operators, app link) and remove each marker once settled: `outbound`
   refuses while any is left. Keep the contract in
   `references/adapter-contract.md` (null on 404, `false` on delete 404, `{ pagination, data }`,
   read back after create and update, errors with `statusCode`).
4. **Write the maps** (`references/outbound-wiring.md`, DataMapper): Prolibu paths on the left,
   vendor fields on the right, transforms keyed by the vendor field. Check Prolibu field names
   with `GET /v2/openapi/specification/<object>` (see `prolibu-platform-map`).
5. **Shape the jest test after the vendor's documented answers** (paths, status codes, bodies)
   and run `npx jest test/vendor-<vendor>.test.js`.
6. **Check the contract:** `check <vendor> --config '<fake values>'` (e.g.
   `{"baseUrl":"https://api.vendor.example.com","apiKey":"fake-key-123"}`). Every check must pass;
   a `warn` needs a reason in the README. Use `--token-path` when the token URL has neither
   "oauth" nor "token", and `--unauthorized-body` for the vendor's real 401 body.
7. **Wire it.** `outbound <vendor> --domain <d> --prefix <p>` previews the hook script; agree the
   failure policy, then `--confirmed`. It covers Contact; for Company or Deal add a config entry
   with its own map and target, and list the object in `lifecycleHooks`. Lay out `config.json` with `lifecycleHooks: ["Contact"]`
   and no `variables` key, and deploy it with the `prolibu-scripts` skill.
8. **Hand over what only the user can do:** an admin enables lifecycle hooks for the object; the
   user stores `<vendor>-base-url`, `<vendor>-api-key` (or client id/secret/token URL) as script
   variables in the app; they try one QA record against the vendor's sandbox.
9. **Finish the contribution:** `npx eslint lib/vendors/<vendor> test/vendor-<vendor>.test.js`,
   the README's vendor facts, and a pull request (the user decides when).

## How the platform behaves

Details and evidence are in `references/adapter-contract.md` and `references/outbound-wiring.md`.

- **Sandbox globals only.** `require('axios')`, Node built-ins, `Buffer`, `URL`, `fetch`,
  `process` fail at run time; `check` scans for them, following the adapter's own requires.
- **Variables are the only memory.** `setVariable` saves at once (empty string allowed, `null`
  refused); the next run reads `variables`. Every deploy replaces them with `config.json`'s.
- **`env` follows the script's name** (only codes ending in `-prod` get `"prod"`, server-side);
  the token key `<vendor>-token-<env>` stays separate anyway because variables belong to each
  script record.
- **OutboundIntegration** keeps only its known config keys, accepts five event names
  (`beforeCreate`, `beforeUpdate`, `afterCreate`, `afterUpdate`, `afterDelete`), and calls
  `handler(source, config, event)` with no record: read `eventData`.
- **`before…` events save `doc` changes** with the record, so `refId`/`refUrl` set there need no
  second write. `after…` events do not save them.
- **DataMapper swallows errors** in transforms and hooks (console only) and leaves the field out.
- **Every active script that lists the object runs.** A folder cloned to test against keeps
  the same `lifecycleHooks`, so its script fires too: keep the trigger on one of them.

## Symptoms

| Symptom | Cause | Fix |
| --- | --- | --- |
| Saves fail with `Unexpected end of JSON input - Lifecycle script […]` after one auth error | The adapter saved `''` as the token cache and runs `JSON.parse` on it in the constructor | Read the cache defensively (scaffold) and deploy; until then the user deletes the `<vendor>-token-<env>` variable in the app |
| A new token is requested on every run | The token is not saved with `setVariable`, or `variables` is read with the wrong key | `check` → `tokenCache` |
| The 401 retry never happens | The error helper throws before the retry | `check` → `tokenRetry` |
| The vendor gets `[object Object]` or ignores a filter | Operators not translated or dropped | Translate or refuse (`filterSafety`) |
| Hook does nothing; `--watch` shows `[WARN] Handler … ignored` | `source` not in the script's `lifecycleHooks` | Add the object to `config.json` |
| `OutboundIntegration validation failed: … must be one of` | Event name not in the five allowed | Use one of them |
| A field never reaches the vendor | Undefined source value, or a transform that threw | Test the mapped body |
| Duplicates in the vendor | Two active scripts on the same object (a clone you kept), or a hook that writes back and fires again | Keep one of them active; link in `before…` events |
| Save fails with a duplicate key on `refId` | Another contact already holds that vendor id | Find and fix the link (`prolibu-external-refs`) |

## Verify

- `check` passes, and the vendor jest test passes.
- After the user's sandbox test: the QA record has `refId`/`refUrl`, and the vendor shows it.
- State plainly that real vendor behavior was verified only on what the user tested; the fake
  server proves the contract, not the vendor.

## Don't

- Copy `SalesforceApi` or `HubSpotApi` as a template, or any `examples.js`: they carry the bugs in
  `references/adapter-contract.md`. Start from the scaffold.
- Put credentials, tokens or customer data in code, tests, commands, `config.json` or logs.
- Call the real vendor from tests or from `check`; never ask the user for production keys.
- Retry 429/5xx inside a hook, or add network calls to the constructor.
- Deploy on a production account, or leave a script and a clone of it both active, without the
  user's explicit yes.
- Edit another vendor's adapter in the same change without saying so.

## Writing to an account

This skill writes repo files, not account data. The hook script is deployed with
`prolibu-scripts`, which follows [`../_shared/WRITE-FLOW.md`](../_shared/WRITE-FLOW.md): reads
first, a plain summary, an explicit yes, then the write and a read-back. For how objects relate,
see `prolibu-platform-map`; for `refId`/`refUrl`, `prolibu-external-refs`.
