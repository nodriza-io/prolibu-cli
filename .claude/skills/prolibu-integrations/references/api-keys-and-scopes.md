# API keys and scopes

An API key is how a machine calls the Prolibu REST API as one user. This page is for the
person who issues the key (an admin of the account) and the developer who uses it; it needs
neither this CLI nor Claude.

## Who the key acts as

A key belongs to the user who created it and acts as that user. Every call it makes is
checked against two things: the key's own scopes, and that user's current permissions. So:

- **Give the integration its own user.** A user such as "Integration – ERP", non-admin, with
  a role that has only what the integration needs. People leave and change roles; the
  integration must not stop, or gain access, when they do. A dedicated user also makes every
  record the integration touches show up as "created by" / "updated by" that user.
- **Never an admin's key.** An admin's key without scopes can do everything the admin can.
- **Narrow the key itself with scopes.** A key with scopes can do only what its scopes name,
  even when its user could do more. A key without scopes gets everything its user could do
  when the key was created.
- **The user's permissions still cap the key.** Remove a permission from the user (or its
  role) and the key loses it on the next call; give the user a new permission and existing
  keys do not get it (issue a new key). Deactivate the user and every key of that
  user answers `401` at once.

## Issue the key

In the app: sign in **as the integration user**, open the avatar menu › **Security › API Keys**
(Spanish: **Seguridad › Claves API**), create a key with a name that says what uses it ("ERP sync –
production") and only the scopes it needs. The app shows the key **once**; copy it straight
into the other system's secret store.

The same through the API, signed in as that user (`<session-key>` is any valid key of the
same user, for example one created in the app):

```bash
curl -sS -X POST "https://<domain>/v2/token" \
  -H "Authorization: Bearer <session-key>" \
  -H "Content-Type: application/json" \
  -d '{
    "appName": "ERP sync – production",
    "scopes": ["Resource@Contact.find", "Resource@Contact.findOne", "Resource@Contact.update"],
    "expiresAt": "2027-06-30T00:00:00.000Z"
  }'
```

- Answers `201` with the record and `apiKey`: 64 hexadecimal characters. That is the only
  time the platform returns it; later reads show only `apiKeyLastDigits` (the last 4).
  The key is stored hashed: nobody can read it again, so a lost key is replaced, never
  recovered.
- `appName` is required (`400` without it).
- Send **either** `scopes` **or** `roles`, never both (`400`). `roles` gives the key the
  permissions of roles the user already has.
- You can only grant what the user has: a scope or role the user lacks answers `400` and the
  error lists the scopes the user may grant.
- A scope that does not exist answers `400` ("the permissions do not exist").
- `expiresAt` is optional. Without it the key does not expire. After it, calls answer `401`
  ("token expired"). Set one for keys given to third parties and rotate before it.
- A key cannot be edited (there is no `PATCH`); to change its scopes, create a new key,
  switch the integration to it, and delete the old one.

## Scopes

A scope has the form `<Kind>@<Object>.<action>`:

| Kind | Example | Means |
| --- | --- | --- |
| `Resource` | `Resource@Deal.find` | May call that route on that object |
| `Record` | `Record@Deal.view.*` | Which records of that object it may see or edit (all, own, same workspace…) |
| `ProtectedField` | `ProtectedField@Deal.update.<field>` | The opposite of a grant: a call that sends that field on that action answers `403` "Protected Field violation" |
| `Special` | `Special@CommercialException.allow.decide` | A named capability outside the CRUD routes |

The routes are separate scopes. Reading a list, reading one record and searching are three:

| Call | Scope it needs |
| --- | --- |
| `GET /v2/contact` (list with `xquery`) | `Resource@Contact.find` |
| `GET /v2/contact/<id>` | `Resource@Contact.findOne` |
| `GET /v2/contact/search?term=…` | `Resource@Contact.search` |
| `POST /v2/contact` | `Resource@Contact.create` |
| `PATCH /v2/contact/<id>` | `Resource@Contact.update` |
| `DELETE /v2/contact/<id>` | `Resource@Contact.delete` |
| any route on the object | `Resource@Contact.*` |

When a scope is missing the API answers `403` and names the scope it wanted:

```json
{ "statusCode": 403, "error": "Forbidden. User has no permission to perform \"search\" on \"Contact\". Required scope: Resource@Contact.* or Resource@Contact.search." }
```

So the practical way to build the list: start with the calls the integration makes, add one
scope per call, run the integration against a test account, and add the scope named by each
`403` only if that call really belongs to the integration.

The scopes a role may hold, per object, are in the app under the role's permissions, and
the error of a refused grant lists the ones the user may grant.

## Use the key

Three forms are accepted; use the first.

```bash
# 1. Header (recommended)
curl -sS "https://<domain>/v2/contact?limit=1&select=_id" -H "Authorization: Bearer $PROLIBU_KEY"

# 2. Basic auth with the literal user name "apiKey"
curl -sS "https://<domain>/v2/contact?limit=1&select=_id" -u "apiKey:$PROLIBU_KEY"
```

```js
// Node 18+ / browsers on a server: fetch
const res = await fetch(`https://${domain}/v2/contact?limit=1&select=_id`, {
  headers: { Authorization: `Bearer ${process.env.PROLIBU_KEY}` },
});
```

The third form, `?apiKey=<key>` in the URL, also works, but URLs end up in proxy logs,
browser history and referrers. Do not use it.

Wrong or missing key: `401`, with no `WWW-Authenticate` header. `"Unauthorized. Missing
apiKey."` when nothing was sent; "token does not exist" when the value is wrong (check that
the secret store did not keep quotes or a trailing newline).

## Rate limit

Each key may make about 2,500 requests; the counter goes back to zero after a minute
without requests from that key. Over the limit the API answers `429` with
`"Too many requests."`. There is no `Retry-After` header and no rate-limit headers, so the
client decides its own wait: see [`reliability.md`](reliability.md). A busy integration that
never pauses for a full minute keeps its counter growing, so pace it, and give separate
integrations separate keys.

## Rotate and revoke

| Need | Do |
| --- | --- |
| Rotate | Create the new key, deploy it, confirm calls succeed with it, then delete the old one |
| Revoke one key | Its owner deletes it: avatar menu › Security › API Keys, or `DELETE /v2/token/<id>` with a key of the same user. The next call with it answers `401` |
| Revoke everything of the integration at once | Deactivate the integration user. All its keys answer `401` |
| A key leaked | Revoke first, then look at what it could do (its scopes) and at the records "updated by" the integration user in that period |

Only the owner of a key can delete it through the API (another user, admins included, gets
`403`); that is why the integration has its own user, whose deactivation is the admin's
switch.

## What a key never does

- It does not bypass record access. A key whose user may not see a record gets `403` on it;
  a record that does not exist gives `404` (see
  [`rest-for-integrators.md`](rest-for-integrators.md)).
- It does not belong in a browser, a mobile app, a repository, a ticket, a chat or a log.
  For browsers, see the "Site" and "Endpoint proxy" rows of
  [`choose-mechanism.md`](choose-mechanism.md).
