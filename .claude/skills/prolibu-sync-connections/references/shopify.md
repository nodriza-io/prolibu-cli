# Shopify

Verified in code, plus live reads of the connector's features and one connection's setup.
Outbound writes were not tested live.

## Connect

There are three ways. Keys go in `accounts/<domain>/.prolibu-secrets/shopify.json` (git-ignored),
never in the chat; the OAuth ways need the store owner's approval in a browser, from the app.

| Way | How changes arrive |
| --- | --- |
| Authorize the store (OAuth) | Store notices |
| Client id and secret of the store's own app | Notices sent straight to the account, signed with the secret |
| Fixed access token (older apps) | **No notices:** only catch-up or manual imports |

With client id and secret, **Test** may create product webhooks in the store.

## What it syncs

Products only, in both directions. The suggested row is **inbound and off**. Keep it inbound
when the store owns the catalog.

- **One Shopify variant is one Prolibu product.** Fields of the parent product start with
  `product.`.
- Outbound products are created as drafts.
- With deletions on, **deleting a Shopify product deletes all its variants in Prolibu**.
- With outbound deletions on, removing a product in Prolibu archives the Shopify product when
  it has no other variants. Otherwise it deletes that variant in Shopify.

## Fields

| Prolibu | Shopify | Direction |
| --- | --- | --- |
| `productName` | `displayName` | inbound (read-only in Shopify) |
| `productCode` | `sku` | both |
| `description` | `product.descriptionHtml` | both |
| `displayImageUrl` | `image` | inbound |
| `files.galleryUrls` | `product.images` | inbound |
| `active` | `isActive` | inbound, as boolean |

- **Do not suggest mapping `product.title` outbound.** All variants share it, so one variant
  would rename the whole product.
- `fields <id> Product --custom` lists the metafields that can become custom fields.

## Prices

The base price is `price` and the cost is the inventory item's unit cost. Other price sources
from the store need their own row and price list.

## Permissions

Outbound needs `write_products`. Inventory and cost need `read_inventory`. After changing the
app's permissions in Shopify, an administrator must apply them to the store and check the
connection again.
