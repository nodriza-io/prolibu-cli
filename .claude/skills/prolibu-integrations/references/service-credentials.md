# Service Credentials (outbound keys the platform uses)

A Service Credential is a third-party key that a **Prolibu feature** uses when it calls that
provider: an AI agent calling OpenAI, a phone channel calling Twilio, a form checking a
Cloudflare Turnstile captcha. It lives at `/v2/servicecredential`, the admin manages it in
Configuration › **Service Credentials** (Spanish: **Credenciales de Servicio**), and each
feature picks one by id.

## What it is not

- **Not a way to give your own Script a secret.** A script reading a Service Credential gets
  the secret encrypted, and scripts have no way to decrypt it. A secret your script needs
  goes in that script's `variables` (see `prolibu-scripts`).
- **Not a key that lets anyone into Prolibu.** That is an API key or a Connected App
  ([`api-keys-and-scopes.md`](api-keys-and-scopes.md),
  [`connected-apps-oauth.md`](connected-apps-oauth.md)).
- **Not a store for keys of systems no feature calls.** If no feature selects the provider
  type, the record does nothing.

## Provider types and the features that use them

`providerType` is one of the values below; any other answers `400` with the list.

| `providerType` | Secret fields (stored encrypted) | Selected by |
| --- | --- | --- |
| `openai`, `anthropic`, `deepseek`, `google` | `<type>.apiKey` (+ `openai.organizationId`, `google.projectId`) | AI agent profiles, scoring, AI channels; among several, the lowest `priority` goes first |
| `twilio` | `twilio.accountSid`, `authToken`, `apiKey`, `apiSecret` | Phone and SMS channel providers |
| `cloudflare` | `cloudflare.turnstileSecretKey` (`turnstileSiteKey` is public, kept in clear) | Forms with a captcha; a form's own credential, else one of its workspace, else the lowest `priority` |
| `meta` | `meta.accessToken` (`pixelId`, `testEventCode` in clear) | Ad hubs (Meta lead ads and conversions) |
| `whatsappCloud` | `whatsappCloud.accessToken`, `registrationPin` | WhatsApp Cloud channels; created by the WhatsApp connection flow in the app |
| `http` | `http.secret` | AI agent API actions: `baseUrl` fixes the only host the action may call |
| `sendgrid`, `apollo`, `localAgent`, `other` | provider-specific; `other` has `otherProvider.privateKey` | Check in the app that a feature selects the record before relying on it |

For `http`: `baseUrl` must be a public `https` URL on port 443; `authType` is `none`,
`bearer`, `basic` (with `username`, no `:`) or `header` (with `headerName`). Moving `baseUrl`
to another host requires sending `secret` again, so a stored secret cannot be redirected to a
new host.

## Create one (in the app, or here with an admin key)

1. Configuration › Service Credentials › new.
2. Name it after its use ("OpenAI – sales agents"), pick the provider, paste the key from the
   provider's console, leave it **inactive** until the feature is ready to use it.
3. Decide who can see it: its owner (assignee), collaborators, or everyone. For AI
   providers this is also who can **use** it: a person's AI features only pick credentials
   that person can see. Everyone with read access sees the record, never the secret in
   clear.
4. In the feature (agent profile, form, channel, ad hub…), select the credential.
5. Activate it and test the feature itself (one agent answer, one form submission with the
   captcha, one test SMS).

The same through the API, with an admin key. From this repo, the agent writes the body with
placeholders (`"apiKey": "{{secret:apiKey}}"`) in a temp file, the user puts the value in
`accounts/<domain>/.prolibu-secrets/<name>.json`, and
`node .claude/skills/_shared/secret-body.js <domain> <template> <name> <out>` fills it without
printing it; then `prolibu-api.js <domain> POST /v2/servicecredential --data-file <out> --confirmed`
after the user's yes, and delete both temp files. Raw form:

```bash
curl -sS -X POST "https://<domain>/v2/servicecredential" \
  -H "Authorization: Bearer <admin-key>" -H "Content-Type: application/json" \
  -d '{
    "serviceCredentialName": "OpenAI – sales agents",
    "providerType": "openai",
    "openai": { "apiKey": "<provider key>" },
    "active": false
  }'
```

- `201`. The answer and every later read show the secret encrypted (a value starting with
  `g1:`), never the plain key; the record gets a `serviceCredentialCode` like `SVC-…`.
- Users without `Resource@ServiceCredential.create` get `403`.
- Never send a value that starts with `g1:` back as a secret: for `http` it answers `400`; for
  other providers it would be saved as if it were a new key, and the feature would fail. To keep a secret unchanged, leave the
  field out of the `PATCH`.

## Least privilege for the provider key

The key in a Service Credential is the **provider's** key, so least privilege is set at the
provider:

- One key per account and per use (production agents, test agents), each with its own
  spending limit or quota at the provider.
- The narrowest key type the provider offers (a restricted key, a project key, a sub-account).
- Name it at the provider so it is traceable back to this record ("Prolibu <account> – sales
  agents").

## Rotate and revoke

| Need | Do |
| --- | --- |
| Rotate | Create the new key at the provider; `PATCH` the record's secret field (or edit it in the app); test the feature; revoke the old key at the provider |
| Stop the feature using it | Set `active: false`. AI features and form captchas select active credentials only; check other features in the app |
| A key leaked | Revoke it **at the provider** first (Prolibu cannot), then rotate here |
| Remove | Delete the record after unselecting it in every feature that names it |
