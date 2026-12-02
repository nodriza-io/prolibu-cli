# VTEX

Verified in code, plus live reads of the connector's features, its field list, one connection's
setup and one finished import. Store notices were not tested live.

## Connect

It needs a VTEX **AppKey and AppToken**. The user puts them in
`accounts/<domain>/.prolibu-secrets/vtex.json` as `{ "appKey": "…", "appToken": "…" }` (git-ignored),
never in the chat; the agent creates the credential from that file (SKILL.md, set-up step 1).
The address is `https://{account}.vtexcommercestable.com.br`.

Give the key only these License Manager permissions:

- **Catalog › Content:** *Product and SKU Management* (or *Product management* and *SKUs*).
- **Pricing › Price List:** *Read prices*, only if prices are needed.

## What it syncs

**Products, inbound only.** Prolibu never writes to VTEX. Stock and orders are not synced. The
suggested row is off.

- The unit (`unit` in the output) can be:
  - `sku` (default): one Prolibu product per SKU. Fields of the parent product start with
    `product.`.
  - `product`: one per VTEX product, using its first SKU.
- `onlyActive` starts on: new inactive SKUs are skipped. `active` is true only when both the SKU
  and its product are active. A product already in Prolibu that becomes inactive is updated, not
  deleted.

## Fields

| Prolibu | VTEX |
| --- | --- |
| `productName` | `NameComplete` |
| `productCode` | `code` |
| `active` | `active` |
| `description` | `product.Description` |
| `displayImageUrl` | `image_urls.0` |
| `files.galleryUrls` | `image_urls` |

### Specifications (custom fields)

- Each specification is `spec.<name>`, as named in VTEX. Dots in the name become `_`. Several
  values are joined with `, ` and saved as text.
- `fields <id> Product --custom` lists them with the key Prolibu would create. It samples one
  SKU from each of up to 5 products, so **a missing specification may still exist**.
- **Importing does not create these fields.** Create the chosen ones first (SKILL.md, set-up
  step 7; the account restarts), map each `spec.<name>`, and only then import.
- Check `keyWarning` before creating them: `spec.Garantía` would become `garantA`. Instead,
  create a field with a clear key (see `prolibu-custom-fields`) and map the specification to it.

## Prices

The base price is `price.basePrice` and the cost is `price.costPrice`. `price.listPrice` and the
fixed price of each trade policy are extra sources. Each needs its own row and price list. A SKU
without a price in VTEX does not create one.

## Changes and imports

- VTEX has no "modified since" filter, so each catch-up reads the whole catalog. Unchanged
  records are counted as `skipped`. **A repeat import where almost everything is `skipped` is
  normal.**
- In import progress, `total` and `scanned` count VTEX products while `reviewed` counts records.
  With `sku`, `reviewed` is usually higher.
- For notices, the VTEX administrator enters the URL by hand in an affiliate. They are
  **unsigned**, never delete anything, and only make Prolibu read the item again from VTEX.
  Notices only about stock are ignored.
