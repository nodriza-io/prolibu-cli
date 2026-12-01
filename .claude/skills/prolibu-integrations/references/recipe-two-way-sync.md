# Recipe: two-way sync with another system

Keep a Prolibu object (deals, contacts, companies…) and the matching object in another system
(an ERP, another CRM, a billing tool) in step, both ways, without duplicates and without
echo loops. Five pieces; build them in this order.

```text
 other system ──(1) REST + API key ──────────────▶ Prolibu        inbound
 other system ◀─(2) webhook, or queue + script ─── Prolibu        outbound
 both sides   ── (3) refId on each record ───────── correlation
 Prolibu      ── (4) scheduled reconcile ───────── safety net
 everyone     ── (5) loop guard ────────────────── no echo
```

Before building: if the other system is HubSpot or Salesforce, check whether the account
already has a built-in sync for that object (`prolibu-external-refs` detects it). A built-in
sync owns `refId` on that object; a second sync on top of it fights it.

## 0. Identities and credentials

| Who | Credential | Scopes / limits |
| --- | --- | --- |
| The other system calling Prolibu | API key of a dedicated non-admin user "Integration – <system>" | Only the routes it calls, e.g. `Resource@Deal.find`, `Resource@Deal.findOne`, `Resource@Deal.create`, `Resource@Deal.update` ([`api-keys-and-scopes.md`](api-keys-and-scopes.md)) |
| Prolibu calling the other system (from a script) | The other system's own least-privilege token, in the script's `variables` | Set at the other system; never a Service Credential (scripts cannot decrypt those) |
| A Prolibu script writing back to Prolibu | A second key of the integration user, in the script's `variables` | Only what the script writes |
| A receiver of Prolibu webhooks | A shared secret the webhook sends as a header | Checked by the receiver on every call |

## 1. Inbound: the other system writes to Prolibu

The other system calls the REST API directly with its key, and upserts by `refId`: look up
`{"refId":"<its id>"}`, `PATCH` if found, `POST` with `refId` if not. The code is in
[`reliability.md`](reliability.md) ("Idempotent writes"); the rules of `refId` are in
`prolibu-external-refs`.

If the other system cannot hold a Prolibu key or sends its own payload shape (a webhook from
a SaaS tool), put an **Endpoint** in front: a public URL that runs a Script, checks a shared
secret or HMAC signature, maps the payload, and upserts with the script's key. Build it with
`prolibu-endpoints`.

## 2. Outbound: Prolibu tells the other system

Pick one:

- **A webhook** (`prolibu-webhooks`): Prolibu POSTs the record on create, update or delete to
  your receiver. Nothing to run inside Prolibu; the receiver does the mapping and calls the
  other system. Best effort: one attempt, no retry, no delivery log. The reconcile (4) covers
  the losses. The receiver answers `2xx` fast and works afterwards.
- **A record-event script plus a queue** (`prolibu-scripts`): when the other system has no
  receiver you control. The hook only records "this record needs pushing" (fast, inside the
  save); a scheduled script reads the pending items one page at a time, calls the other
  system with the token in its `variables`, writes the other system's id back to `refId`,
  and marks each item done. Do not call the other system from inside the hook itself: its
  time adds to every save, and a slow answer slows every user.

## 3. Correlation: `refId` on both sides

- Prolibu side: the other system's id in `refId` (as text), and a link to the record there in
  `refUrl`.
- Other side: the Prolibu `_id` in its external-id field. Store `_id`, never a code or an
  e-mail, which can change.
- A Prolibu create from the outbound path writes `refId` back as soon as the other system
  answers with its id.

## 4. Reconcile on a schedule

Hourly or nightly, walk the object with a cursor on `_id` (`sort=_id`, `limit=500`, one call
at a time), compare with the other side by `refId`, and fix differences. The loop is in
[`reliability.md`](reliability.md) ("Reconcile"). Decide up front who wins a conflict (the
last `updatedAt`, or one system always), and write that rule down.

Deletions: a record deleted in Prolibu sends a delete webhook; if that event was lost, the
reconcile finds a `refId` on the other side whose Prolibu record answers `404`. A `403` is
**not** a deletion (the key's user lost access to it): log it, never delete.

## 5. Loop guard

Every write through the API runs every hook and webhook of that object again, the sync's own
writes included, and there is no flag that skips them. So each side must recognize its own
writes:

- **Prolibu side:** the inbound path writes as the integration user, so its writes carry
  `updatedBy` = that user's `_id`. A record-event script skips when
  `eventData.payload.updatedBy` is the integration user; a webhook receiver skips an update
  whose `payload.updatedBy` is (if the webhook trims fields, keep `updatedBy` in them). Keep
  the integration user's `_id` in the script's `variables` or the receiver's configuration.
- **Also skip no-op changes:** if the values you would write equal the ones already there,
  do not write. That alone stops most loops.
- **Other side:** the same, with the identity the outbound path uses there.

## Test before production

On a test account, with keys that have the production scopes:

1. Create on each side → one record on the other, with `refId` set; repeat the same create
   → still one.
2. Update on each side → arrives once; no echo (check `updatedAt` stops changing).
3. Stop the receiver, change a record, start it → the reconcile fixes it.
4. Remove a scope from the integration key's user → the call answers `403` and the sync logs
   it and does not delete anything.
5. Delete the test records by their `TEST-` `refId` prefix.
