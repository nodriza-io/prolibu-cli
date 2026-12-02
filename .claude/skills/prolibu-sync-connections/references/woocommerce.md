# WooCommerce

Verified in code, plus live reads of the connector's features, its field list and one
connection's setup. Store notices, outbound writes and products with real variations were not
tested live.

## Connect

It needs a WooCommerce REST API **consumer key and secret**. The user puts them in
`accounts/<domain>/.prolibu-secrets/woocommerce.json` as `{ "consumerKey": "…", "consumerSecret": "…" }`
(git-ignored), never in the chat. The credential is `providerType: "http"` with `http.authType:
"basic"`, `username: "{{secret:consumerKey}}"` and `secret: "{{secret:consumerSecret}}"`
(SKILL.md, set-up step 1). The address can be the store's root or its `/wp-json/wc/v3` path.

A read-only key is enough for inbound. Outbound and automatic notices need read and write
access. With it, **Test** may create six product and customer webhooks in the store, signed
with the consumer secret.

## What it syncs

| Object | Directions | Suggested row (off until turned on) |
| --- | --- | --- |
| Product | both | inbound |
| Contact | both | inbound |

- Contacts are WordPress users with the `customer` role. Guest buyers are not included.
- The unit (`unit` in the output) can be:
  - `product` (default): one Prolibu product per store product.
  - `variation`: one per variation. Simple products still come as one. For variations, parent
    fields start with `product.`.
- Outbound products are drafts unless `status` is mapped.
- Prolibu never deletes a store customer. A deleted product goes to the store's trash, but a
  variation is deleted because WooCommerce cannot put it in the trash.

## Fields

Suggested product fields: `name`, `sku` and `description`. Suggested contact fields:
`first_name`, `last_name`, `email` and `billing.phone`. These suggested mappings work both ways,
but the suggested rows are inbound, so nothing goes out until a row is changed (set-up step 4).

- **Images:** map `image_urls.0` to `displayImageUrl` and `image_urls` to `files.galleryUrls`.
  They work in both units. **With `variation`, `images.0.src` exists only on simple products**,
  so real variations would get no main image; `review --live` reports it as
  `UNKNOWN_EXTERNAL_FIELD`.
- **Custom data** appears as `meta.<key>`, sampled from up to 20 records. A key that is not
  listed may still exist.
- An empty SKU counts as no SKU. **Two products with the same SKU cannot both be in Prolibu:**
  the second is rejected. Fix the code in the store.

## Prices

The base price is `regular_price`. `sale_price`, `price` and numeric `meta` fields can be extra
sources. Each needs its own row and price list.
