# Changing account preferences

Account preferences (the app's Settings › Preferences: appearance, locale, security, modules,
integrations) are one record per account. Only an **admin** reads them
(`GET /v2/preference/read`) or changes them (`PATCH /v2/preference/write`). A skill changes them
**only through `preferences.js`**, never with the generic helper (it refuses that route) or a
hand-made call:

```
node .claude/skills/_shared/preferences.js <command> --domain <domain> …
  show    --path <prefix>                     current values under a section, secrets masked, and why a field is read-only
  preview --set '<json>' [--secrets-file <f>] writes nothing; a backup, the impact, a version
  apply   --version <v> --confirmed [--i-understand-security]
  restore --backup <file>                     preview of putting the backup back
  restore --backup <file> --version <v> --confirmed [--i-understand-security]
  every command: [--profile <name>]; exit 0 ok, 1 API error or read-back mismatch, 2 usage, 3 blocked
```

`--set` takes dotted paths, the same shape the app sends:
`{"general.miscellaneous.birthdayNotifications.enabled": false}`. A skill script can use the same
functions (`preview`, `apply`, `restore`, `checkChanges`, `writeAndVerify`, `requireAdmin`).

## The flow

1. **Admin key or nothing.** The key's user must be an admin (`GET /v2/user/me` → `isAdmin`);
   otherwise every command stops before reading the preferences. Never switch profiles to get
   past it.
2. **Preview.** Each path is checked against the live schema (`modelSchemas.Preference` of
   `GET /v2/user/me`, the one the app's editor uses): it must exist and be a field (not a
   group), and the value must have its type, enum, limits and length. An object where text is
   expected is refused. The preview shows before/after, what else the change does, and writes a
   backup of the previous values to `accounts/<domain>/.prolibu-backups/preferences-<time>.json`
   (the folder carries its own `.gitignore`; files are readable only by you).
3. **Stop.** Show it in plain words and end the turn. On a production domain (first label not
   `dev`, `stg`, `staging`, `qa`, `test`) the preview says so; treat it as prolibu-account-setup
   does: a production warning in the summary and its own yes.
4. **Apply** with the preview's version, only after an explicit yes. It re-reads the account,
   refuses if anything changed since the preview or the preview is over an hour old, sends
   **only** the planned keys, and reads every one back. A mismatch is reported (exit 1).
5. **Undo** with `restore --backup <file>`: same checks, same read-back.

Writing preferences **does not restart the account**: the servers reload them in memory and
tell the other replicas; open apps pick the change up within about 30 seconds or on reload.

## What is refused, and why

| Paths | Treatment |
| --- | --- |
| Unknown paths, groups (`general.appearance`) | Refused: write the fields one by one |
| Fields the platform derives or hides (`general.appearance.faviconVersion`, `faviconBaseUrl`, `modules.system.scoring.defaultScoring`) | Refused: the platform sets them |
| Read-only fields (`avoid`, `disabled` in the schema) | Refused (server-protected) |
| `billing.subscription.*` | Refused: the subscription is managed by Prolibu billing |
| `general.account.accountOwner` | Refused: an ownership transfer, done by the owner in the app |
| `_id`, `createdAt`, `createdBy`… and free-form (`mixed`) fields | Refused |
| Secrets: text fields shown as passwords in the app or named like a key, secret or token (`integrations.thirdParty.*.apiKey`, `integrations.paymentProviders.stripe.secretKey`, `security.oauthProviders.okta.clientSecret`, `…webhookVerificationKey`) | Only from a secrets file; always printed as `***` |
| `security.*` | Allowed with `--i-understand-security`; the preview says who is affected and whether someone can be locked out |
| Everything else (`general.*`, `locale.*`, `modules.*`, `integrations.*` switches) | Allowed with preview, yes and read-back |

## Secrets

A secret value never goes on the command line or in the chat. The user writes it in a JSON file
in `accounts/<domain>/.prolibu-secrets/` (the script gives the folder a `.gitignore` and refuses
a file git tracks), the same way the API key lives in `profile.json`:

```json
{ "integrations.paymentProviders.stripe.secretKey": "<the user types it here>" }
```

Then `preview --secrets-file accounts/<domain>/.prolibu-secrets/stripe.json`. The preview and
the output show `***`; the backup keeps the previous value so a restore can put it back, so
treat `.prolibu-backups/` as secret too. Never read the file aloud, never copy it elsewhere.

## Security changes

Every `security.*` change needs `--i-understand-security` next to `--confirmed`, given only after
the user read the preview's `security` list. What the preview says:

| Section | Who is affected | Lock-out risk |
| --- | --- | --- |
| `security.mfa.*` | Every user, or every admin: a code by e-mail at the next sign-in | Yes: someone without that e-mail, you included |
| `security.httpAccess.allowedIps` / `bannedIps` | Every user and integration by network address | Yes: you, if your IP is not listed |
| `security.passwordPolicy.*` | Users may have to change their password at the next sign-in | Yes |
| `security.permissionsMode.*` | What every non-admin user can see or edit | Yes (records disappear for people) |
| `security.oauthProviders.*` | People who sign in with Google, Microsoft or Okta; mail and calendar sync | Yes |
| `security.oauthServer.*` | Apps and AI assistants connected by OAuth, MCP included | Yes (they disconnect) |
| `security.embeddingPolicy.*`, `securityHeaders.*` | Pages that embed the account (sites, iframes, quote pickers) | No, but they can stop loading |
| `security.newUsers.*`, `security.auditLog.*` | New users; what the audit log keeps | No |

## Other side effects the preview names

- `locale.language` renames the standard pipeline stages that still have their default name.
- `locale.timeZone` moves server-side dates; `locale.currency…` changes how amounts show (no conversion).
- `modules.sales.deals.proposalHeatThresholds.*` re-rates the heat of every deal at once.
- `general.appearance.favicon` makes the platform generate the icon sizes (use `prolibu-account-branding`).
- `integrations.webhooks|lifecycleHooks|sync.enabled` off stops every webhook, hook or sync.
- Lists (`[string]`, `[objectid]`) are replaced whole: send the full list.
