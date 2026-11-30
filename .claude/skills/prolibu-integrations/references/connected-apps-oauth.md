# Connected Apps (OAuth into Prolibu)

A Connected App lets another application act **as each person who approves it**, with that
person's permissions narrowed to the app's scopes, without anyone pasting an API key into it.
Prolibu is the authorization server: OAuth 2.1 authorization code with PKCE, plus refresh
tokens. Use it for a partner app many users connect, or an AI client that signs in with OAuth.
For one machine identity, an API key is simpler: [`api-keys-and-scopes.md`](api-keys-and-scopes.md).

Verified against a test account: registering apps, the code flow driven with an API key,
PKCE checks, code exchange, refresh, `userinfo` and deletion. The browser sign-in and consent
page was checked in the platform's code only.

## Before you start (admin)

1. **Turn on the OAuth server**: Preferences › Security › **OAuth server** (Spanish:
   **Servidor OAuth**). It is off by default; while it is off every `/v2/oauthgrant/*` and
   `/v2/oauthapp/register` call answers `403` "OAuth 2.1 server is disabled". In the same
   section: whether public clients are allowed, whether PKCE is required for everyone, and
   the lifetimes of the authorization code (default 10 minutes) and the refresh token
   (default 30 days).
2. **Register the app**: Configuration › **OAuth Apps** (Spanish: **Apps OAuth**), or the
   API below. Only admins can register or list apps.

## Discovery

Both answer without a credential:

```bash
curl -sS "https://<domain>/.well-known/oauth-authorization-server"
curl -sS "https://<domain>/v2/oauthgrant/metadata"
```

They list the authorize, token, revoke and userinfo URLs, response type `code`, PKCE method
`S256` and token-endpoint authentication `client_secret_post` or `none`. The well-known
document uses the standard snake_case names (`authorization_endpoint`…); the `/v2` one uses
camelCase (`authorizationEndpoint`…). Clients that read discovery metadata (most AI clients)
need only the account URL and the client id.

## Register

```bash
curl -sS -X POST "https://<domain>/v2/oauthapp/register" \
  -H "Authorization: Bearer <admin-key>" -H "Content-Type: application/json" \
  -d '{
    "clientName": "Partner portal",
    "redirectUris": ["https://partner.example.com/oauth/callback"],
    "clientType": "confidential",
    "scopes": ["Resource@Contact.find", "Resource@Contact.findOne", "Resource@Deal.find"],
    "tokenExpirationDays": 1
  }'
```

| Field | Rule |
| --- | --- |
| `clientName` | Shown to the person on the consent page, and as the name of every token the app gets |
| `redirectUris` | Exact match at authorize time. `https://` only; `http://` is accepted only for `localhost` and `127.0.0.1` (development). Anything else answers `400` |
| `clientType` | `public` (default: a browser, desktop or mobile app that cannot keep a secret; PKCE required) or `confidential` (a server; must send `client_secret` when it exchanges a code) |
| `scopes` | The most the app may do, in the API-key scope format. **Always set them**: an app without scopes gets each person's full permissions |
| `tokenExpirationDays` | Lifetime of each access token, in days. Default 7 when registered here. Use 1 unless there is a reason |

The answer (`201`) has `clientId` (a UUID) and `clientSecret` (64 hex characters). The secret
is returned **once** and stored hashed; give it to the app's server through its secret store.
A public client does not use it.

## The flow

```text
1. The app sends the person to /v2/oauthgrant/authorize with a PKCE challenge
2. The person signs in to Prolibu and approves
3. Prolibu redirects to redirect_uri?code=…&state=…
4. The app's server exchanges the code (+ verifier, + secret if confidential) for tokens
5. The app calls the API with Authorization: Bearer <access token>
6. Before it expires, the app refreshes
```

### 1. Authorize

```text
GET https://<domain>/v2/oauthgrant/authorize
    ?response_type=code
    &client_id=<clientId>
    &redirect_uri=<one of the registered URIs, URL-encoded>
    &code_challenge=<BASE64URL(SHA256(code_verifier))>
    &code_challenge_method=S256
    &state=<random value the app checks on return>
```

- Without a credential (a browser), Prolibu shows its sign-in and consent page with the app
  name and its scopes, then redirects with `code` and `state`.
- With `Authorization: Bearer <key of the person>` (a server-side test, or an app that
  already holds a Prolibu session), it answers JSON `{ "redirectUri", "code", "state" }`
  instead of the page.
- Only `S256` is accepted (`plain` answers `400`). Without `code_challenge` the answer is
  `400` for public clients, and for every client when the admin requires PKCE.
- A `redirect_uri` that is not registered, an unknown or inactive `client_id`: `400`.
- The code lives 10 minutes by default and works once.

PKCE pair in Node:

```js
const crypto = require('crypto');
const verifier = crypto.randomBytes(32).toString('base64url');
const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
```

### 2. Exchange the code

```bash
curl -sS -X POST "https://<domain>/v2/oauthgrant/token" \
  -H "Content-Type: application/json" \
  -d '{
    "grant_type": "authorization_code",
    "code": "<code>",
    "redirect_uri": "<same redirect URI>",
    "client_id": "<clientId>",
    "client_secret": "<clientSecret, confidential clients only>",
    "code_verifier": "<verifier>"
  }'
```

The body is JSON. Field names may be snake_case (OAuth standard, above) or camelCase
(`grantType: "authorizationCode"`, `redirectUri`, `clientId`, `clientSecret`,
`codeVerifier`). The answer carries both spellings:

```json
{
  "access_token": "…", "token_type": "Bearer", "expires_in": 86400,
  "refresh_token": "…", "scope": "Resource@Contact.find Resource@Contact.findOne",
  "accessToken": "…", "tokenType": "Bearer", "expiresIn": 86400,
  "refreshToken": "…", "scopes": ["Resource@Contact.find", "Resource@Contact.findOne"]
}
```

A wrong verifier, a used or expired code, or a different `redirect_uri`: `400`. A wrong
`client_secret` for a confidential client: `401`.

**Check `scope` before you use the token.** It lists the app's scopes that the person has,
plus the routes every signed-in user may call (their own notifications, profile and
settings). If one of the app's scopes the integration needs is missing, the person's role
does not have it. If `scope` is empty, do not
use the token; delete it (see "Ending access") and ask the admin to fix the app's scopes or the
person's role.

### 3. Call the API

`Authorization: Bearer <access_token>`, exactly like an API key, with the same scope checks,
record access and rate limit. A call outside the token's scopes answers `403` naming the
scope. `GET /v2/oauthgrant/userinfo` answers `sub` (the user id), `name`, `email` and `picture`.

### 4. Refresh

```bash
curl -sS -X POST "https://<domain>/v2/oauthgrant/token" \
  -H "Content-Type: application/json" \
  -d '{ "grant_type": "refresh_token", "refresh_token": "<refresh token>", "client_id": "<clientId>" }'
```

The answer has the same shape, with a **new** access token and a **new** refresh token. Store
both at once: the old refresh token stops working (a second use answers `400`). The old
access token is not cut off by the refresh; it lives until its own expiry.

## Ending access

| Need | Do | Check |
| --- | --- | --- |
| One person disconnects the app | The person deletes the token named after the app in avatar menu › **Security › API Keys** (or `DELETE /v2/token/<id>` as that person) | A call with that access token answers `401` |
| The app stops getting new tokens | Deactivate or delete the app in Configuration › OAuth Apps | `authorize` and `refresh` with its client id answer `400` |
| Everything the app holds, now | Deactivate the app **and** have the tokens named after it deleted (each person's API keys), or deactivate the affected users | A call with each known access token answers `401` |
| A token leaked | Delete that token record as above; then look at what its `scope` allowed | `401` with it |

End access by deleting the token record or deactivating the user, as above. Whatever you
use, prove it: call the API with the token and expect `401`. Tokens are short-lived on purpose; keep `tokenExpirationDays` low.

## Client checklist

- [ ] `state` is random per request and checked on return.
- [ ] The verifier is random per request, kept server-side, never in a URL.
- [ ] The token exchange happens on a server; the client secret never reaches a browser.
- [ ] Access and refresh tokens are stored encrypted; never logged, never in URLs.
- [ ] `scope` in the token response is checked before first use.
- [ ] A `401` triggers one refresh; a second `401` sends the person through authorize again.
- [ ] A `403` is not retried: it names the scope or record the person lacks.
