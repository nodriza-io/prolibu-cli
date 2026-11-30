# __NAME__ adapter

Prolibu adapter for __NAME__, used from Prolibu scripts (outbound integrations). It follows the
adapter contract of `lib/vendors/` (`create`, `find`, `findOne`, `update`, `delete`,
`getRefData`, `getRefUrl`) described in the `prolibu-adapters` skill.

## Configuration

Read every value from the script's `variables`, never from code:

| Option | Variable (suggested) | Notes |
| --- | --- | --- |
| `baseUrl` | `__SLUG__-base-url` | TODO(vendor) |
| `apiKey` | `__SLUG__-api-key` | API key mode |
| `clientId`, `clientSecret`, `tokenUrl` | `__SLUG__-client-id`, `__SLUG__-client-secret`, `__SLUG__-token-url` | OAuth2 client credentials mode |
| `appUrl` | `__SLUG__-app-url` | Base of the vendor's web app, for `refUrl` |

In OAuth2 mode the access token is cached in the variable `__SLUG__-token-<env>`.

## Objects

| Prolibu object | __NAME__ object | Map |
| --- | --- | --- |
| Contact | TODO(vendor) | `maps/ContactMap.js` |

## Vendor facts

TODO(vendor): API version, rate limits, how ids look, what `find` supports, what a 404 means.

## Tests

`test/vendor-__SLUG__.test.js` runs the adapter against a local fake __NAME__ server
(`npx jest test/vendor-__SLUG__.test.js`). Real __NAME__ calls are not part of the tests.
