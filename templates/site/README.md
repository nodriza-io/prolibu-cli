# Site

A Prolibu site: a static bundle or SPA that the platform hosts on your account's own domain.

## Where it gets published

```
https://<domain>/site/<siteCode>/
```

That is the `publicUrl` the API returns and the only URL you should share. The platform also
keeps a long canonical form (`/sites/<ownerId>/public/<siteCode>/…`) that the short one
reverse-proxies, but it leaks the owner record id — do not hand it out.

> Sites no longer reserve a `/r/<siteCode>` short link, and the `shortUrl` field is gone. If
> your code reads `site.shortUrl` it now reads `undefined` — use `site.publicUrl`.

## Development

```bash
./prolibu site deploy --domain <domain> --prefix <prefix> --watch --port 3000
```

Serves `public/` locally with live reload. Press `p` to publish, `x` to exit. The CLI also
writes `_prolibu_config.js` next to your files and removes it on exit; the page does not need
it (it calls `/v2` on its own origin) — do not commit it or load it from `index.html`.

There is no Prolibu session on `localhost`: the page shows a notice instead of data. Test
signed-in behavior on a published URL.

## Publishing

```bash
./prolibu site deploy --domain <domain> --prefix <prefix>
```

The folder name is the `siteCode`: one folder, one Site. For a copy to test against, clone the
folder under another name (say `<prefix>-dev`) and deploy that one.

## Structure

- `public/` — what gets zipped and shipped (HTML, CSS, JS, images). Its **root must hold
  `index.html`**; an upload without one is rejected. `public/prolibu-session.js` reads the
  app's session and calls the API (see below); keep it.
- For React or Vue (`--template react|vue`) the build output (`settings.json` `outputDir`,
  default `dist/`) is shipped instead, and `public/` holds files copied into it as is.
- `config.json` — model data pushed to the platform (`siteType`, `readme`, `git.repositoryUrl`).
- `settings.json` — local-only settings (dev server port).
- `README.md` — this file; its contents are synced into the site's `readme` field.

## Static vs SPA

`siteType` in `config.json` decides how the platform answers a path that matches no file:

| Request | `Static` | `SPA` |
|---|---|---|
| `/site/<code>/` | `index.html` | `index.html` |
| `/site/<code>/about` | `about/index.html` | `index.html` (history-API fallback) |
| `/site/<code>/a/b/c` | `a/b/c/index.html` | `index.html` (history-API fallback) |
| `/site/<code>/app.js` | the file, served from storage | the file, served from storage |

**If your site has client-side routes, it must be `SPA`.** Registered as `Static`, every route
below the root answers with a raw storage `AccessDenied` error page. Switching the type means
re-uploading the package — the archive is unzipped to a different path per type.

## Building an SPA that survives the mount path

Your bundle is served from `/site/<siteCode>/`, never from `/`. A default build assumes the
domain root and breaks. Two requirements:

**1. Relative asset paths.** Vite's default `base: '/'` emits absolute `/assets/…` URLs that
resolve against the domain root and 404:

```ts
// vite.config.ts
export default defineConfig({
  base: './',
  build: { outDir: 'dist' },
})
```

**2. A router that knows its mount point.** For SPA sites the platform injects a `<base>` tag
into the shell it serves:

```html
<head><base href="/site/my-site/">
```

That is what makes relative assets resolve from the site root at any depth, and it hands your
code the mount point through `document.baseURI`. Read it rather than hardcoding:

```js
const basename = new URL(document.baseURI).pathname

// React Router
createBrowserRouter(routes, { basename })

// Vue Router
createRouter({ history: createWebHistory(basename), routes })
```

The same bundle then works at the published URL, at the long canonical URL, and on localhost.

**Hash routing (`#/route`) needs none of this** — it ignores the path entirely. Use it when you
do not need clean URLs.

If your `index.html` already declares its own `<base>`, the platform leaves it untouched.

## Requiring a signed-in visitor

Set `authenticationRequired: true` on the site (via the API or the platform UI) and an anonymous
visitor is redirected to `/v2/auth/signin` and returned to the page after signing in.

**Do not build a login form.** No email/password fields, no `POST /v2/auth/signin`, no MFA, no
password reset — the platform's sign-in page already does all of it (password, Google, Microsoft
and Okta sign-in, MFA), and the flag routes visitors there for you. Write your bundle as if the
visitor is already signed in.

### Getting a token for API calls

The template already does this in `prolibu-session.js` (`ProlibuSession.api(path)`,
`ProlibuSession.me()`); this section explains what it does.

The gate and your JavaScript use two different copies of the same session:

- **Page access** is checked server-side against the `apiKey` cookie, which is `httpOnly` — your
  code can never read it.
- **API calls** must send `Authorization: Bearer <apiKey>`. The `/v2/` API **does not accept the
  cookie**: `GET /v2/user/me` with only the cookie returns `401 Unauthorized. Missing apiKey.`

The bridge is `localStorage`: the platform's sign-in page stores the key as
`localStorage['apiKey']` on your account's origin — the same origin your site is served from.
The current app stores it JSON-quoted (`"abc…"`) and the older one plain, so read it with
`JSON.parse` and fall back to the raw value; a key sent with its quotes answers `401`.

```js
const SIGNIN = () => '/v2/auth/signin?redirect=' +
  encodeURIComponent(location.pathname + location.search + location.hash)

function readApiKey() {                                // JSON-quoted or plain: accept both
  const raw = localStorage.getItem('apiKey')
  try { const v = JSON.parse(raw); return typeof v === 'string' && v ? v : raw } catch { return raw }
}

async function api(path, options = {}) {
  const apiKey = readApiKey()
  if (!apiKey) { location.href = SIGNIN(); return }   // gate passed, no token on this browser

  const res = await fetch(`/v2${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers, Authorization: `Bearer ${apiKey}` },
  })
  if (res.status === 401) {                            // expired or revoked: sign-in cleans up itself
    location.href = SIGNIN()
    return
  }
  return res.status === 204 ? null : res.json()
}

const me = await api('/user/me')
```

**Never call `localStorage.removeItem('apiKey')`** — not on a `401`, not to sign out. It is the
app's session on this same origin, so removing it signs the user out of the app. To sign out,
call `DELETE /v2/auth/signout` with the Bearer token and send the visitor to `/v2/auth/signin`;
that ends the session in the app too, since the site shares it.

Keep both redirect branches. The cookie and the `localStorage` copy can fall out of step — a
visitor who cleared site data passes the page gate with no token — and bouncing through
`/v2/auth/signin?redirect=…` re-seeds both and returns them where they were. Requests are
same-origin, so there is no CORS to configure.

### What it does not do

This gates **pages, not files**: assets are served straight from object storage to anyone with
the URL while the site is active. **Never ship secrets or API keys in a bundle** — if a page needs
privileged data, put it behind a custom Endpoint whose script holds the credential.

Expect up to ~60s for a change to the flag to take effect. Full walkthrough:
[`prolibu-integrations` recipes](https://github.com/nodriza-io/prolibu-cli/blob/main/.claude/skills/prolibu-integrations/references/recipes.md) and the [`prolibu-sites`](https://github.com/nodriza-io/prolibu-cli/blob/main/.claude/skills/prolibu-sites/SKILL.md) skill.

## Deploy notes

- The zip must fit the account's upload limit (20 MB by default; an admin can raise it). Above it
  the server answers `413`.
- **`400 Malicious content detected in file`?** The account has the cloud-drive content scanner
  on (`modules.tools.cloudDrive.advancedSecurity.scanMaliciousContent`), which rejects any
  `<script>…</script>` tag — so no JavaScript site can deploy. It defaults to off; an
  administrator has to turn it off for that account. Your archive is fine.
- A deploy **replaces** the site — the previous folder is deleted first, so files you stop
  shipping disappear.
- Setting the site inactive takes it offline immediately; all URLs return `403`.
