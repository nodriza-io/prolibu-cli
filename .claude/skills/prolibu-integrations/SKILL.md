---
name: prolibu-integrations
description: Design how another system connects to a Prolibu account and set up its access safely — choose the mechanism for each flow (REST API with an API key, a Connected App with OAuth, an Endpoint, a webhook, a record-event or scheduled script, a Service Credential), have an admin issue a least-privilege credential (dedicated user, explicit scopes, expiry), test that it can do exactly what it needs and nothing more, and make the integration idempotent, rate-limit safe, reconciled and observable. Gives an outside developer curl and fetch references that work without this CLI. Use it whenever someone wants to integrate or sync Prolibu with an ERP, CRM, billing tool, website or AI client, asks which API key, scopes or OAuth app to use, wants SSO sign-in, or reports an integration getting 401, 403 or 429, duplicates, lost updates or echo loops. Spanish triggers: "integrar con", "integración", "sincronizar con el ERP", "API key para un tercero", "app conectada", "OAuth", "credencial de servicio", "SSO", "da 429".
---

# Prolibu Integrations

## Central idea

An integration is a few flows (who calls whom, when, as whom), each with its own mechanism and
its own credential. The one rule that breaks things when ignored: **a credential acts as its
user**. An admin's key, or a key without scopes, gives the other system everything that user
can do; a lost or leaked key then exposes the whole account. Every integration gets a
dedicated non-admin user, and every key or app gets explicit scopes.

Credentials hold secrets. API keys and Connected Apps are issued by an admin in the app and go
straight into the other system's secret store (or into a git-ignored profile file to test them
here). **Service Credentials** (keys Prolibu uses to call other services) can be created here
with an admin key: their secret goes from a git-ignored file through `_shared/secret-body.js`,
never through the chat (see [`references/service-credentials.md`](references/service-credentials.md)).
Your job: agree on the flows, say which mechanism and which scopes, create or guide the
credential, test it with reads, and hand the developer the references below.

```
node .claude/skills/prolibu-account-setup/scripts/account-setup.js init  <domain> --profile <name>
node .claude/skills/prolibu-account-setup/scripts/account-setup.js check <domain> --profile <name>
node .claude/skills/_shared/prolibu-api.js <domain> GET '<path>' [--profile <name>]
```

Output is JSON. Exit codes: 0 ok, 1 API error, 2 usage error (nothing sent).

## Ask the user first

In plain business terms:

1. **What must happen?** Each flow in one line: "when a deal is won, the ERP gets an order",
   "every night the ERP sends stock levels", "partners see their own deals".
2. **Who starts each flow, and as whom?** One machine identity, or each person.
3. **Which account?** A test account first; production only after the test passes. If
   `accounts/` has several domains, ask which one.
4. **Who builds the other side?** If it is an outside developer, they get the references,
   not this conversation.

## Steps

1. **Choose the mechanism per flow** with [`references/choose-mechanism.md`](references/choose-mechanism.md).
   Write the plan as a short table: flow · mechanism · credential · scopes · skill that builds
   it. Endpoints, webhooks, scripts, forms and sites are built by their own skills
   (`prolibu-endpoints`, `prolibu-webhooks`, `prolibu-scripts`, `prolibu-forms`,
   `prolibu-sites`); this skill decides and secures the connection.
2. **List the scopes.** One `Resource@<Object>.<action>` per call the integration makes
   (`find`, `findOne` and `search` are separate). Show the list and why each one is there.
   Details: [`references/api-keys-and-scopes.md`](references/api-keys-and-scopes.md).
3. **Have the admin issue the credential** in the app, and stop until they say it is done:
   - **API key:** a dedicated non-admin user ("Integration – <system>") with a role that has
     the scopes; signed in as that user, avatar menu › Security › API Keys › New, with the
     scopes and an expiry. The key goes straight to the other system's secret store.
   - **Connected App:** Preferences › Security › OAuth server on; Configuration › OAuth Apps
     › new, with the redirect URIs, explicit scopes and a 1-day token lifetime
     ([`references/connected-apps-oauth.md`](references/connected-apps-oauth.md)).
   - **Service Credential:** create it with the admin key (preview, yes, `--confirmed`,
     read-back), inactive until the feature is ready, or in Configuration › Service Credentials
     ([`references/service-credentials.md`](references/service-credentials.md)). For a built-in
     sync connection (VTEX, WooCommerce, Shopify) follow `prolibu-sync-connections`.
4. **Test it here, without the key passing through the chat.** For an API key, the user
   puts a copy in a named profile: `init <domain> --profile <name>` creates the empty file;
   the user pastes the key into it in their editor. Then `check <domain> --profile <name>`
   shows the user it acts as, admin or not, and what it may do. With
   `prolibu-api.js <domain> GET '<path>' --profile <name>` run one read per allowed route
   (expect `200`) and one the integration must not have (expect `403`). Report both.
5. **Hand over the build references** to whoever builds the other side:
   [`references/rest-for-integrators.md`](references/rest-for-integrators.md) and
   [`references/reliability.md`](references/reliability.md), plus
   [`references/recipe-two-way-sync.md`](references/recipe-two-way-sync.md) or
   [`references/recipes.md`](references/recipes.md) for the matching recipe.
6. **Report.** The plan table, the credential's name, user, scopes and expiry (never the
   key), the test results, and how to revoke it.

## How the platform behaves

- **Scopes narrow; the user's permissions cap.** A key with scopes does only what they name,
  even for an admin. A key without scopes gets all its user could do when it was created.
  Removing a permission from the user removes it from the key on the next call; adding one
  does not reach existing keys.
- **Granting is capped by the grantor.** A user can only put on a key the scopes or roles it
  has: anything else answers `400` and lists what it may grant.
- **The key is shown once** and stored hashed. Lost means replaced. Keys cannot be edited:
  new key, switch, delete the old one.
- **Only the owner deletes a key.** To cut off everything an integration holds at once,
  deactivate its user: every key of it answers `401`.
- **OAuth tokens show their scopes.** The token response's `scope` is the app's scopes the
  person has, plus routes every signed-in user may call. If `scope` is empty or lacks
  what the integration needs, do not use that token.
- **Service Credentials are for platform features only.** Scripts get their secrets
  encrypted; a script's own secrets go in its `variables`.
- **Rate limit:** about 2,500 requests per key, reset after a full minute without requests;
  `429` without `Retry-After`. Pace one call at a time.
- **`403` is not `404`.** A record the user may not see answers `403`; one that does not
  exist answers `404`. A sync must not delete on `403`.

## Symptoms

| Symptom | Cause | Fix |
| --- | --- | --- |
| `401` on every call | Wrong or expired key, quotes or a newline kept with it, or the user was deactivated | `check --profile`; re-issue the key if it expired |
| `403 … Required scope: Resource@X.y` | The key lacks that scope | Add it only if the call belongs to the integration: new key with it |
| `400` creating a key: "Invalid scope… your current scopes are…" | The user lacks that permission | Give the integration user's role the permission first |
| `403` on one record only | The user may not see that record (owner, workspace) | Review with `prolibu-access-review`; do not widen the user to admin |
| `429` in bursts | Calls in parallel, or no pause for a minute | One call at a time; on `429` wait 60 s ([`references/reliability.md`](references/reliability.md)) |
| Duplicates after retries | Create retried without a lookup | Upsert by `refId` (`prolibu-external-refs`) |
| The same change bounces back and forth | No loop guard | Skip writes made by the integration user ([`references/recipe-two-way-sync.md`](references/recipe-two-way-sync.md)) |
| A change in Prolibu never reached the other system | A webhook delivery failed (no retry) | Scheduled reconcile on an `_id` cursor |
| OAuth `403` "OAuth 2.1 server is disabled" | The admin has not turned on the OAuth server | Preferences › Security › OAuth server |
| A script cannot use the Service Credential's key | By design: encrypted for scripts | Put the secret in the script's `variables` |

## Verify

- `check --profile <name>` shows the dedicated user, `isAdmin: false`, and the expected
  permissions; one allowed read answers `200` and one forbidden call answers `403`.
- Credential inventory, names only (never secrets):
  - your own keys: `GET /v2/token?xquery={"tokenType":"API"}&select=appName apiKeyLastDigits scopes expiresAt&sort=_id&limit=50`;
  - Connected Apps (admin): `GET /v2/oauthapp?select=clientName clientType scopes redirectUris tokenExpirationDays active&sort=_id&limit=50`;
  - Service Credentials: `GET /v2/servicecredential?select=serviceCredentialName providerType active&sort=_id&limit=50`.
  Encode spaces as `%20` and JSON with `encodeURIComponent` in the helper's path.
- After a revocation, a call with the old credential answers `401`.

## Don't

- Create, change or delete API keys, Connected Apps, authentication rules, users or roles from
  this conversation, or read any secret: the admin does it in the app. Service Credentials are
  the exception, written only as `references/service-credentials.md` says.
- Ask for a key, token or client secret in the chat, put one on a command line, print one, or
  read a `profile*.json` file. If the user pastes one anyway, do not repeat it; suggest
  replacing it.
- Use an admin's key, or a key without scopes, for an integration.
- Put a key in a browser page, a site bundle, a URL (`?apiKey=`), a repository or a log.
- Store a secret your own script needs in a Service Credential.
- Treat `403` as "deleted", or retry `400`, `401` or `403`.
- Page with `sort` on any field other than `_id`, or call in parallel
  ([`../_shared/HEAVY-READS.md`](../_shared/HEAVY-READS.md)).

## Writing to an account

This skill only reads, through [`../_shared/prolibu-api.js`](../_shared/prolibu-api.js) and
`prolibu-account-setup`. The pieces an integration needs on the account (endpoints, webhooks,
scripts, forms, `refId`) are written by their own skills, which follow
[`../_shared/WRITE-FLOW.md`](../_shared/WRITE-FLOW.md). For how objects relate and the
general rules of the API, see `prolibu-platform-map` and its
[`api-conventions.md`](../prolibu-platform-map/references/api-conventions.md).
