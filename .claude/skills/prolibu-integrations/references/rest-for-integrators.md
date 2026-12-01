# The REST API for an outside developer

Everything an integrator needs to call Prolibu from their own code, with no CLI. The full
rules of lists, filters, `populate` and writes are in
[`../../prolibu-platform-map/references/api-conventions.md`](../../prolibu-platform-map/references/api-conventions.md)
(in this repository); this page is the part to hand to someone outside it.

## The account and its data

- Each customer account has its own host: `https://<domain>` (usually
  `https://<account>.prolibu.com`, or the account's own domain). Test accounts are separate hosts with separate keys. The API
  is under `/v2/`.
- Data is in **objects** (Contact, Company, Deal, Quote, Task, Ticket, Product…), plus the
  account's own **custom objects**. An object's URL name is its name in lowercase:
  `/v2/contact`, `/v2/pricebookentry`.
- Every record has `_id` (24 hex characters), `createdAt`, `updatedAt`, `createdBy`,
  `updatedBy`, usually `workspace` (the business unit it belongs to), and `refId` / `refUrl`
  for the record's id and link in **your** system (see `prolibu-external-refs`).
- References between records are `_id` strings (a deal's `contact`). Send them as strings;
  ask for the full record with `populate`.
- Accounts differ: modules are switched on per account, and each account adds its own fields
  (`customFields`) and objects. Read the account's schema; never assume another account's.

## Calls

```bash
BASE="https://<domain>/v2"
AUTH="Authorization: Bearer $PROLIBU_KEY"

curl -sS -G "$BASE/contact" -H "$AUTH" \
  --data-urlencode 'xquery={"email":"ana@example.com"}' \
  --data-urlencode 'select=firstName lastName email refId' \
  --data-urlencode 'sort=_id' --data-urlencode 'limit=50'       # list
curl -sS "$BASE/contact/<id>" -H "$AUTH"                          # one record
curl -sS -G "$BASE/contact/search" -H "$AUTH" --data-urlencode 'term=ana'   # text search
curl -sS -X POST "$BASE/contact" -H "$AUTH" -H "Content-Type: application/json" \
  -d '{"firstName":"Ana","email":"ana@example.com","refId":"ERP-123"}'        # create → 201
curl -sS -X PATCH "$BASE/contact/<id>" -H "$AUTH" -H "Content-Type: application/json" \
  -d '{"jobTitle":"CFO"}'                                         # update → 200
curl -sS -X DELETE "$BASE/contact/<id>" -H "$AUTH"                # delete → 204
```

The five rules that catch integrators most:

1. A list answers `{ pagination: { count, page, limit, lastPage, startIndex }, data: [...] }`.
   `limit` defaults to 20 and is cut to 500.
2. Page with a cursor on `_id` (`sort=_id` and `{"_id":{"$gt":"<last _id>"}}`), never by
   sorting on another field: see [`reliability.md`](reliability.md).
3. **Unknown fields are dropped silently**: a misspelled filter field returns every record,
   a misspelled field in a write is not saved. Check `pagination.count`, read the record back.
4. One operator per field in `xquery`: `{"a":{"$gte":x,"$lte":y}}` keeps only `$lte`. Use
   `{"$and":[{"a":{"$gte":x}},{"a":{"$lte":y}}]}`.
5. `PATCH` merges objects but replaces arrays whole.

## Status codes and what to do

Errors come as `{ "statusCode": <n>, "error": "<message>" }`, the message translated to the
`Accept-Language` language or the account's. Branch on the status, never on the text.

| Status | Means | Do |
| --- | --- | --- |
| `200` / `201` / `204` | Done (`204` on delete, empty body) | Read back when it matters |
| `400` | Validation or a rule of the object; also `limit=0` ("Invalid pagination parameters") and a body that is not JSON | Fix the request; do not retry as is |
| `401` | No key, wrong key, expired key, or its user is deactivated | Stop and alert; do not retry in a loop |
| `403` | The key may not do this: the message names the missing scope, or the record exists but this user may not see or change it | Do not retry; grant the scope or the record access if it really belongs to the integration |
| `404` | No such record (JSON body); or no such route or object (an HTML "Cannot GET" page, not JSON) | Treat a JSON 404 as "gone"; an HTML 404 means a wrong URL |
| `429` | Too many requests for this key | Back off: [`reliability.md`](reliability.md) |
| `5xx`, timeouts, network errors | Server or network trouble | Retry with backoff; writes only if idempotent |

**`403` versus `404` on a record.** A record the key's user may not see answers `403`; a
record that does not exist answers `404`. A sync that treats `403` as "deleted" deletes
records on its side that still exist in Prolibu.

Handle the HTML 404 too: `JSON.parse` on it throws. Read `content-type` before parsing.

## Discover the schema: OpenAPI

```bash
curl -sS "https://<domain>/v2/openapi/specification/contact" > contact.openapi.json
```

- One object's OpenAPI 3 document, with its paths and the fields a create accepts (under
  `paths["/v2/contact/"].post.requestBody`). It includes that account's custom fields; for a
  custom object use its name. An unknown object answers an HTML `404`.
- The full document (`/v2/openapi/specification` without an object) is about 10 MB; fetch
  one object at a time.
- The document's security schemes are Bearer header, `apiKey` query and OAuth2.
- Where it disagrees with the API, the API wins: errors are `{statusCode, error}`.
- Generate a typed client from it if you like, per object, and regenerate when the account
  adds fields.

`GET /v2/user/me` with the integration's key answers who the key acts as (`profile`:
`_id`, `email`, `isAdmin`, workspaces). Run it first: it proves the key, the host and the
user in one call — unless the key is scoped and lacks that route, in which case use a
`limit=1` list of an object it may read.
