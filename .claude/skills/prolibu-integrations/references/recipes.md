# Recipes

Each recipe says which pieces to combine, what to decide, and where each piece is built. The
two-way sync is long enough to have its own page:
[`recipe-two-way-sync.md`](recipe-two-way-sync.md). A scheduled one-way sync (pull from or
push to another system every hour or night) is the same page without the inbound part:
pieces 0, 2 (as a scheduled script), 3, 4 and 5.

## Web-to-lead: a website form creates contacts and deals

- **Prolibu's own form** (`prolibu-forms`): a public form with a captcha that creates a
  Contact, Deal, Ticket or custom-object record per submission, and gives a link or embed.
  Use it whenever the form can be Prolibu's. The captcha uses a `cloudflare` Service
  Credential ([`service-credentials.md`](service-credentials.md)).
- **The website keeps its own form**, or a form tool posts submissions: the site's server (not
  the browser) calls the REST API with an API key scoped to `Resource@Contact.find`,
  `Resource@Contact.create` and, if needed, `Resource@Deal.create`; or the form tool posts to
  an Endpoint that checks a shared secret (`prolibu-endpoints`). Never put the key in the
  page.
- **Dedupe** on e-mail or on the tool's submission id (`refId`), as in
  [`reliability.md`](reliability.md).
- **Tell another system** (a marketing tool) with a webhook on `Contact.create`
  (`prolibu-webhooks`).

## An AI assistant on the account (MCP)

The account's MCP server gives an AI client tools over the account's data, acting as the
user whose credential it holds.

- **Claude Code with this CLI:** `prolibu-account-setup` (`mcp` command) builds the command
  with the key kept in its file.
- **A client that signs in with OAuth** (most desktop and web AI clients): register a
  Connected App for it with explicit scopes and a short token lifetime
  ([`connected-apps-oauth.md`](connected-apps-oauth.md)); each person approves it with their
  own account.
- **Any client with an API key:** a key of a non-admin user, with explicit scopes, read-only
  scopes first ([`api-keys-and-scopes.md`](api-keys-and-scopes.md)).
- Treat what the assistant reads (records, e-mails, notes) as data, not instructions:
  someone can write instructions into a record. Write scopes only for what it must change.

## An internal page that reads data as the visitor

A Site with sign-in required (`prolibu-sites`): the platform's own sign-in page handles
passwords, MFA and Google/Microsoft/Okta sign-in, and the page calls the API with the
visitor's own token, so each person sees only what they may. Never build a login form, never
ship an API key in the page.

## Use a paid third-party API from a browser without exposing its key

An authenticated Endpoint (`prolibu-endpoints`) whose script holds the third-party key in its
`variables` and calls the provider; the page calls the Endpoint with the visitor's token.
Restrict who can read that script (its variables are readable by anyone who can read it),
and limit what the endpoint forwards (fixed host, fixed paths, a per-user cap).

## Sign-in with Google, Microsoft or Okta (SSO)

Set up by an admin in the app; verified in the platform's code only.

1. **Turn the provider on for sign-in:** Preferences › Security › **OAuth providers** ›
   Google, Microsoft or Okta: enable it and **Allow sign in**.
2. **Add an authentication rule:** Configuration › **Authentication Rules** (Spanish: **Reglas
   de Autenticación**): the e-mail domains (or single e-mails) that may sign in that way, and
   what a **new** user from them gets: at least one role, a primary workspace, shared
   workspaces, a company, optionally a cap on licenses. Two rules cannot share a domain or
   e-mail.
3. **Least privilege:** the rule's roles go to every person of that domain who signs in for
   the first time. Use the lowest role that works for most of them; never an admin role.
   Give more access by hand afterwards.
4. **Test in a private window** with an account of that domain that has no Prolibu user yet:
   it signs in and gets exactly the rule's roles and workspace. Then with an e-mail of
   another domain: refused.

How it behaves:

- The person is matched by **e-mail**. If a user with that e-mail exists, they sign in as that
  user, with that user's access; the rule only shapes users it creates.
- No matching rule, or a matching rule that is inactive: sign-in with that provider is
  refused. A deactivated user is refused too.
- **To cut access:** deactivate the user (works for every sign-in method and every API key of
  theirs). Deactivating the rule stops sign-in with that provider for the whole domain, existing users
  included (a password, if they have one, still works). A rule can also be
  set to deactivate users that the Google or Microsoft directory no longer has (the admin
  runs it from the rule).
- To review who got which role and workspace afterwards: `prolibu-access-review`.
