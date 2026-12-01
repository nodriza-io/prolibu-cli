# The adapter contract

Read this when you write or review an adapter's methods, or when `adapter.js check` fails.
It is the contract the repo's adapters share in practice (`lib/vendors/prolibu/ProlibuApi.js`,
`lib/vendors/salesforce/SalesforceApi.js`, `lib/vendors/hubspot/HubSpotApi.js`), and what
`check` tests against a local fake vendor.

## Where it runs

An adapter is a class in `lib/vendors/<vendor>/<Name>Api.js`. It is not used by the CLI itself:
Prolibu scripts `require` it, `./prolibu script dev|prod` bundles it with esbuild into the
script (format `cjs`, platform `node`), and the platform runs that bundle in a sandbox. So the
adapter must work with only what the sandbox gives (details in
`../../prolibu-scripts/references/runtime.md`):

| Available | Not available (the bundle fails at run time) |
| --- | --- |
| global `axios` (a real axios: `create`, `get`, `post`, interceptors) | `require('axios')`, any Node built-in (`crypto`, `fs`, `http`…) |
| `variables` (`[{ key, value }]` at the start of the run), `setVariable(key, value)` | `process`, `Buffer`, `URL`, `fetch`, `atob`, `btoa`, `TextEncoder` |
| `env` (`"prod"` only when the script code ends in `-prod`; the CLI's copies get `"dev"`) | `module`, `global` |
| `URLSearchParams`, timers, ECMAScript built-ins, `console` | |

For base64 (a Basic auth header) write it by hand; for SHA-256/HMAC use `lib/utils/hmacSha256`.
`check` scans the adapter and every file it requires for the missing globals.

Each run is a fresh context: an instance lives for one run only. Anything that must survive
between runs (a token, a cursor) goes to `setVariable`, which saves on the script record at once
(`null`/`undefined` are rejected, an empty string is accepted) and is read back from `variables`
on the next run. Every deploy replaces the script's variables with `config.json`'s, so a cached
token is lost on deploy; that is fine, the adapter asks for a new one.

## Methods

| Method | Contract | Notes from the existing adapters |
| --- | --- | --- |
| `constructor(config)` | Validates options and throws a clear error when one is missing. Makes no request. Never throws because of what is in `variables`. | All three validate. The OAuth adapters read the cached token here. |
| `authenticate()` | Returns a usable credential; fetches and caches a token only when needed. | API key adapters can return the key. |
| `create(objectType, data)` | Returns the complete record as the vendor stores it: read it back after the write when the create answer is partial. | Salesforce reads the record back (all fields). HubSpot reads back only the properties it sent, flattened as `{ id, ...properties }`, and takes an `associations` key out of `data`. |
| `find(objectType, options)` | Returns `{ pagination: { count, page, limit, lastPage, startIndex }, data }`, like Prolibu's list envelope. `options`: `select`, `limit`, `page`, `sort`; any other key is a filter. | Salesforce accepts a raw SOQL string too, and turns `$exists`, `$ne`, `$gt`, `$lt`, `$in` into SOQL; sort is `"Field DESC"`. HubSpot accepts only an object (a string is ignored and the search runs unfiltered) and adds `$gte`, `$lte`; sort is `"-field"`. Default limit 100 in both. |
| `findOne(objectType, id, options)` | Returns the record, or `null` when the vendor answers 404. Other errors reject. `options.select` limits the fields. | Salesforce without `select` returns only `Id`. HubSpot without `select` returns all properties. |
| `update(objectType, id, data, options)` | Returns the complete record after the change (read back). | Both read back after a PATCH. |
| `delete(objectType, id)` | Resolves `true`, or `false` when the vendor answers 404. Other errors reject. | Same in ProlibuApi, Salesforce and HubSpot. |
| `getRefData(objectType, id)` | Returns `{ refId, refUrl }` to store on the Prolibu record. | `refUrl` is a link to the record in the vendor's web app. |
| `getRefUrl(objectType, id)` | The `https://` link alone. | |

Errors: reject with an `Error` whose `statusCode` is the HTTP status (`null` when the vendor
never answered), and a message that names the operation and the vendor's message. Never put a
credential, token or full request body in the message: it reaches the account log.

## Filters

Translate each supported operator to the vendor's syntax, escaping values, and refuse the rest
with an error. A filter that is dropped widens the query silently; one that is turned into text
sends `"[object Object]"`. `check` probes both with `$gte` and an unknown operator. Prolibu-style
operators people will try: `$exists`, `$ne`, `$gt`, `$gte`, `$lt`, `$lte`, `$in`.

## Authentication

- **API key or private-app token:** send it on each call; nothing to cache. A 401 means a bad
  key: do not retry.
- **OAuth2 client credentials:** fetch a token, cache it with
  `setVariable('<vendor>-token-<env>', JSON.stringify(token))`, reuse it while it has more than
  5 minutes left, and on a 401 fetch a new one and retry once. The cache key is per script
  record, so the dev and production copies never share it.
- **Read the cache defensively.** A value that is missing, empty or not JSON is "no token". An
  adapter that runs `JSON.parse` on whatever it finds breaks every later run after one failed
  authentication that left `''` behind; `check` reproduces this (`cacheAfterFailure`).
- Keep credentials out of logs: `check` fails when a `--config` value that looks like a
  credential appears in console output, errors or `refUrl`. The scaffold keeps them in a
  non-enumerable property so logging the adapter prints none.

No retry on 429 or 5xx in the adapter: a hook runs inside the user's save and the script has a
time limit. Report the error (with `statusCode`) and let the integration decide.

## Patterns not to copy from the existing adapters

`check` shows these on the current files; build new adapters from the scaffold instead.

- `SalesforceApi`: its error helper throws instead of returning, so the token retry after a 401
  never runs; it saves `''` when it clears the cache and the next run's constructor throws
  `Unexpected end of JSON input`; `$gte`, `$lte` and unknown operators become `"[object Object]"`;
  `getRefUrl` adds `https://` again when `instanceUrl` already has it.
- `HubSpotApi`: unknown operators are dropped with a console warning; a string query is ignored.
- `examples.js` in both folders: `DataMapper.mapWithConfig` is called without `event` (it throws),
  a `where:` key is nested (both adapters treat it as a field), `-Field` sort is passed to SOQL,
  `./maps/AccountMap` does not exist, `process.env` does not exist in scripts, and `delete`
  returns a boolean, not `{ success }`. Do not add an `examples.js`; the jest test is the example.

## Files of a new adapter

```
lib/vendors/<vendor>/<Name>Api.js     the class (module.exports = the class)
lib/vendors/<vendor>/maps/<Object>Map.js   one DataMapper map per Prolibu object
lib/vendors/<vendor>/README.md        options, variables, objects, vendor facts
test/vendor-<vendor>.test.js          jest test against a local fake vendor server
```

`<vendor>` is lowercase letters and digits, like the existing folders. `adapter.js scaffold`
creates all four from `assets/`.
