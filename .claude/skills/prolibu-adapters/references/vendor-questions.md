# What to find out about the vendor before coding

Answer these from the vendor's own API documentation (the user gives the link or the pages),
and write the answers in `lib/vendors/<vendor>/README.md` under "Vendor facts". Each answer
fills one `TODO(vendor)` in the scaffold. Never guess an endpoint, a field name or an id field:
ask, or leave the TODO and say so.

## Access

1. **Authentication:** API key or private-app token (which header, which scheme: `Bearer`,
   `X-Api-Key`, query parameter), OAuth2 client credentials (token URL, body as form or JSON,
   Basic auth or `client_id`/`client_secret` in the body, `expires_in`), or something else
   (authorization code with a refresh token, JWT, Basic). Client credentials and API keys fit
   the scaffold; a flow that needs a person to log in does not fit a script without more work.
2. **Base URL:** one fixed host, or per customer (subdomain, region, instance URL returned with
   the token). API version in the path or in a header.
3. **Sandbox:** does the vendor offer a test account? Real calls are tested only there, by the
   user, never with production credentials in the repo or in a command.
4. **Limits:** requests per second or per day, what a 429 looks like, page size maximum.

## Each object you sync

5. **Paths and methods:** create (`POST`), read one, list or search, update (`PATCH` or `PUT`;
   does `PUT` replace the whole record?), delete. One row per Prolibu object
   (Contact, Company, Deal…) and its vendor object.
6. **Create answer:** the whole record, or only an id? Where is the id (`id`, `Id`, `data.id`)?
   If partial, the adapter reads the record back.
7. **Not found:** does read or delete of a missing id answer 404, or 200 with an empty body, or
   400? The adapter must turn it into `null` / `false`.
8. **List or search:** filter syntax (query parameters, a JSON filter body, a query language),
   which operators exist, how to select fields, how to sort, how paging works (page/size,
   offset/limit, cursor) and where the total count is (if any).
9. **Fields:** exact names, required fields, read-only fields, unique fields, formats (dates,
   phone, country codes, enums or picklists), custom field naming. These become the map and
   its transforms.
10. **Relations:** how a contact points to its company, a deal to its contact (an id field, a
    separate associations call). The Prolibu side holds the vendor's id in `refId`.
11. **Ids:** format and case sensitivity (they go in URLs; the adapter encodes them).
12. **Link to the app:** the URL pattern that opens a record in the vendor's web app
    (`getRefUrl`).

## Errors

13. **Error body:** where the message is (`message`, `error`, `errors[0].message`, an array),
    so the adapter's error message is readable.
14. **Expired or invalid token:** 401 only, or also a 403 or a vendor error code? That decides
    when the adapter fetches a new token and retries once.
