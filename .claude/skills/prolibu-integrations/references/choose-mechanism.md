# Choose the mechanism

An integration is a set of flows. For each flow, answer four questions, then read the row
that matches. Most integrations need two or three rows (a sync is "they call us" plus "we tell
them" plus a reconcile).

1. **Who starts the call?** The other system, Prolibu, or a person in a browser.
2. **When?** On demand, when a record changes, or on a schedule.
3. **As whom?** A machine identity (one service user), or each person who uses the other
   system.
4. **How much?** A few calls a minute, or thousands of records.

## The table

| The flow | Use | Credential | Who builds it |
| --- | --- | --- | --- |
| The other system reads or writes Prolibu records, as one machine identity | The REST API (`/v2/<object>`) | An **API key** of a dedicated, non-admin user, with explicit scopes | The integrator, with [`rest-for-integrators.md`](rest-for-integrators.md) and [`api-keys-and-scopes.md`](api-keys-and-scopes.md) |
| The other system acts **as each person** who signs in to it (a partner app, an AI client that supports OAuth) | The REST API or the MCP server, with OAuth tokens | A **Connected App** (OAuth app); each person approves it | An admin registers the app; [`connected-apps-oauth.md`](connected-apps-oauth.md) |
| The other system **pushes** events to Prolibu and cannot send a Prolibu key (a payment provider's webhook, a form tool) | An **Endpoint**: a URL that runs a Script | A shared secret or signature checked in the script; or the endpoint requires a Prolibu key | `prolibu-endpoints` |
| Prolibu tells the other system that a record was created, changed or deleted | A **Webhook** (one POST per event, best effort: one attempt, no retry, no delivery log) | A shared-secret header the receiver checks | `prolibu-webhooks` |
| Prolibu must call the other system **as part of the save** (validate, enrich, or block the change) | A **Script on a record event** (lifecycle hook); an admin must enable that object for lifecycle hooks first | The other system's key in the script's `variables` | `prolibu-scripts` |
| Prolibu pulls from, or pushes to, the other system **on a schedule** | A **scheduled Script** (cron + time zone) | The other system's key in the script's `variables`; a scoped Prolibu key for the script's own API calls | `prolibu-scripts`; the sync pattern in [`recipe-two-way-sync.md`](recipe-two-way-sync.md) |
| A Prolibu feature calls a provider: AI agents and scoring (OpenAI, Anthropic, DeepSeek, Google), phone and SMS (Twilio), form captcha (Cloudflare Turnstile), Meta ad hubs, AI agent API actions (`http`) | A **Service Credential** the feature selects by id | The provider's key, stored encrypted | An admin, in the app; [`service-credentials.md`](service-credentials.md) |
| A browser page on the account reads data as the visitor | A **Site** with sign-in required; the page sends the visitor's own token | None to manage: the platform's sign-in page | `prolibu-sites` |
| A browser must use a paid third-party API without seeing its key | An authenticated **Endpoint** that proxies the call | The third-party key in the script's `variables` | `prolibu-endpoints` |
| An AI assistant works on the account | The account's **MCP server** | An API key header (Claude Code) or a Connected App (clients that do OAuth) | `prolibu-account-setup` for Claude Code; [`connected-apps-oauth.md`](connected-apps-oauth.md) for others |
| Remember which record is which in the other system | `refId` / `refUrl` on every record | — | `prolibu-external-refs` |
| Load a file of thousands of records once | The importer | — | `prolibu-imports` |
| Notify Prolibu users (not systems) | Notifications, filtered by each user's notification settings | — | See "Notify people, not systems" below |

## Rules that decide between two rows

- **Webhook or record-event script?** A webhook never slows the save and never blocks it, but
  a delivery that fails is lost. A record-event script runs inside the user's request: its
  time adds to the save, and an error in a `before…` event blocks the change. Use the script
  only when the change must not be saved without the call; otherwise a webhook plus a
  reconcile.
- **API key or Connected App?** One identity for the whole integration → API key. The other
  system must act as each person, with each person's permissions → Connected App. An API key
  with explicit scopes carries exactly those scopes; an OAuth token also carries the routes
  every signed-in user may call (see [`connected-apps-oauth.md`](connected-apps-oauth.md)).
- **Service Credential or script variables?** A Service Credential is read only by the
  platform feature that uses it; a script cannot read its secret (the API returns it
  encrypted, and scripts have no way to decrypt it). A secret your own script needs goes in
  that script's `variables`, which anyone who can read the script can read.
- **Endpoint or the REST API for inbound calls?** If the other system can send
  `Authorization: Bearer <key>` and map its data to Prolibu fields itself, it calls the REST
  API directly. If it sends its own payload shape, or cannot hold a Prolibu key, put an
  Endpoint in front.
- **Several records at once:** an integration writes one record per call, one call at a time
  (see [`reliability.md`](reliability.md)). A one-time load of a file goes through the importer.

## Notify people, not systems

Each user has one notification-settings record, created with the user. It says, per event (a
deal approved, a task due, a mention…), on which channels that user hears about it: the
notification center, e-mail, and the messaging channels the account has. Two calls work on
the caller's own settings only:

| Call | Does |
| --- | --- |
| `GET /v2/eventsubscription/getMine` | The caller's settings, merged with the platform defaults (it also saves that merge, so it is not a pure read) |
| `PUT /v2/eventsubscription/updateMine` | Body `{"events": {...}}`, a tree of category → event → channels; a leaf may also be written with a dotted key (`"deals.onApprove"`). Keys that are not in the platform's catalog are dropped |

These are per-person preferences, not a message bus: an external system never subscribes
through them. To reach a system, use a webhook. The CLI's API helper refuses both calls; read
or change these settings in the app.

## Per-person connections to Google, Microsoft and HubSpot

These go the other way: Prolibu holds a person's token for an outside service (send e-mail as
them, sync their calendar). `GET /v2/oauth/getproviders` answers `{ "providers": { "google":
{...}, "microsoft": {...}, "hubspot": {...}, "okta": {...} } }` with each provider's
`enabled` switch and, for a provider the caller has connected, `connected` and `scopes`. Each
person connects in the app. An integration that relies on a person's connection must check
`connected` for that person first.
