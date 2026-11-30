# Reliability: idempotency, 429, reconcile, observability, test accounts

An integration fails in production for the same handful of reasons: a retry creates a
duplicate, a burst hits the rate limit, a webhook is lost, a heavy query slows the server,
nobody can tell what happened. This page covers each one with what the platform actually
offers.

## Idempotent writes

The REST API has no idempotency-key header. A create that timed out may have been saved, and
retrying it blindly makes a duplicate. Make every write safe to repeat:

1. **Correlate on `refId`.** Store your system's id in the record's `refId`. Before a create,
   look it up; update if found, create if not. Always send `refId` as **text** (`"900001"`,
   not `900001`): a number is stored as a number and a text lookup misses it.
   `prolibu-external-refs` covers `refId`, uniqueness, and the objects a built-in sync
   already owns.

   ```js
   async function upsertContact(api, externalIdIn, fields) {
     const externalId = String(externalIdIn);
     const q = new URLSearchParams({
       xquery: JSON.stringify({ refId: externalId }), select: '_id', limit: '2',
     });
     const found = await api(`/v2/contact?${q}`);
     if (found.data.length > 1) throw new Error(`refId ${externalId} is on several contacts`);
     if (found.data.length === 1) {
       return api(`/v2/contact/${found.data[0]._id}`, { method: 'PATCH', body: fields });
     }
     return api('/v2/contact', { method: 'POST', body: { ...fields, refId: externalId } });
   }
   ```

2. **After a timeout on a create, look up before you retry.** If the `refId` lookup finds
   the record, the first try was saved.
3. **Updates are naturally repeatable** when they send the full value of each field. A
   relative change ("add 1", "append to the array") is not; read, compute, write.
4. **Receivers dedupe too.** A webhook or endpoint receiver keeps the ids it has processed
   (record `_id` + `updatedAt`, or the sender's event id) and skips repeats.

## Rate limit and backoff

- Each key may make about 2,500 requests; the counter resets after a full minute without
  requests from that key. Past it: `429` "Too many requests.".
- There is **no `Retry-After` header and no rate-limit headers**. On a `429`, stop all calls
  with that key for at least 60 seconds (that is what resets the counter), then resume at a
  lower pace.
- **One call at a time per object.** Never `Promise.all` over pages or records.
- Retry only what is safe: `429`, `5xx`, timeouts and network errors; writes only when they
  are idempotent (above). Never retry `400`, `401`, `403` or a JSON `404`.

```js
async function call(url, init, attempt = 0) {
  const res = await fetch(url, init);
  if (res.status === 429 && attempt < 3) {
    await new Promise((r) => setTimeout(r, 61_000 * (attempt + 1)));
    return call(url, init, attempt + 1);
  }
  if (res.status >= 500 && attempt < 3) {
    await new Promise((r) => setTimeout(r, 2 ** attempt * 1000 + Math.random() * 500));
    return call(url, init, attempt + 1);
  }
  return res;
}
```

## Reading many records without hurting the server

Every account on a server shares one database. The rate limit does not protect it: a few
calls that sort or filter on a field without an index each read the whole collection.

- `_id` is the only field you may assume is indexed. `createdAt`, `updatedAt`, `stage`,
  `assignee` and amounts are **not**, on deals at least.
- To walk every record: `sort=_id`, `limit=500`, `select` only the fields you use, and each
  next call adds `{"_id":{"$gt":"<last _id>"}}` inside `$and` with your other filters. One
  call at a time. Never `sort=-updatedAt` with `page=N`.
- For totals and figures use a Prolibu report, not pages of records.
- The full rules, with the report stream for large reads, are in
  [`../../_shared/HEAVY-READS.md`](../../_shared/HEAVY-READS.md).

## Reconcile: the safety net

Webhooks are best effort (one attempt, no retry, no delivery log), and receivers go down.
Every sync that relies on events also runs a reconcile on a schedule (hourly or nightly):

```js
// Walk the object by _id, compare with your side, fix differences. Resumable.
async function reconcile(api, object, onRecord, startAfterId) {
  let lastId = startAfterId || null;
  for (;;) {
    const and = [{ updatedAt: { $gt: process.env.SINCE } }];    // optional extra filter
    if (lastId) and.push({ _id: { $gt: lastId } });
    const q = new URLSearchParams({
      xquery: JSON.stringify({ $and: and }), sort: '_id', limit: '500',
      select: '_id refId updatedAt',
    });
    const { data } = await api(`/v2/${object}?${q}`);
    for (const rec of data) await onRecord(rec);                  // idempotent
    if (data.length < 500) return lastId;
    lastId = data[data.length - 1]._id;                            // persist as checkpoint
  }
}
```

The `updatedAt` condition narrows what you process, not what the database reads: it still
scans the collection, so keep the reconcile infrequent and serial. Compare
`pagination.count` on your query with what you wrote downstream; a gap is the first sign of a
lost event.

## Observability

Prolibu shows you only what the API answers and what your scripts log. Plan for that:

| Signal | Where | Use |
| --- | --- | --- |
| Status + `{statusCode, error}` | Every response | Log both, with the method, path (no key, no query `apiKey`) and your own correlation id |
| `pagination.count` | Lists | Check the number of records you expected |
| "Created by" / "updated by" the integration user | Every record | Which records the integration touched (a reason for a dedicated user) |
| Script run result and logs | `prolibu-scripts` | Your Prolibu-side automation; logs are kept for a limited time, so export what you must keep |
| Webhook receipts | Your receiver's own logs | Prolibu keeps no delivery log |
| Count of `429`, retries, latency | Your client | Zero `429` means the pacing works |

Never log the API key, OAuth tokens, a client secret, or full personal data. Log record
`_id`s and `refId`s instead of names and e-mails.

## Test accounts

There is no "test mode" switch; isolation is a separate account (its own host and keys).

1. Build and test against a test account with a key that has the **same scopes** as
   production. A test with an admin key hides the `403`s production will hit.
2. Put the host and key in configuration (`PROLIBU_BASE`, `PROLIBU_KEY`), never in code, so
   promotion is a configuration change.
3. Mark fixtures you create (a `refId` prefix such as `TEST-`) and delete them by that
   marker, with a guard that refuses to run unless the host is the test host.
4. Test the refusals, not only the happy path: no key → `401`, a scope the key lacks → `403`,
   a record of another user the key may not see → `403`, an id that does not exist → `404`,
   a repeated create with the same `refId` → no duplicate.
5. Before switching to production: fetch the production account's OpenAPI for each object
   you use and compare it with the test account's (custom fields differ per account); run a
   `limit=1` read per object with the production key before turning on writes.
