# HubSpot

Verified in code only, except the list of supported objects and features, which was read from
a live account.

## Connect

An administrator authorizes the HubSpot portal from the Prolibu app (OAuth). No key is pasted.

## What it syncs

| Object | Directions | Suggested row (off until turned on) |
| --- | --- | --- |
| Contact | both | both |
| Company | both | both |
| Deal | both | both, with relations |
| Product | inbound only | inbound |

Deals can also sync line items, notes and relations. Where the account's version supports it,
HubSpot line items can build the deal's main proposal (`proposalFromLines`).

## Fields

- `fields` reads the portal's properties live, without the hidden ones.
- Suggested contact fields: `firstname`, `lastname`, `email`, `jobtitle`, `phone`, `website`.
  The contact's company name is inbound only, because Prolibu clears it when the contact has a
  related company. Sending it back would erase the HubSpot value.
- **The deal amount is outbound only** (`proposal.quote.total` to `amount`). Prolibu's quote is
  the source of the amount. Do not suggest mapping it inbound.
- Owners (`hubspot_owner_id`, `ownerRef`) match Prolibu users **by e-mail**. Without a match,
  the assignee does not sync.
- Product prices come from `price` and costs from `hs_cost_of_goods_sold`. Choose a price list.

## Stages

- A deal needs a pipeline and stage pair for each Prolibu stage. Use `stages <id> Deal`.
- Contacts have no pipeline. They use `lifecyclestage` or `hs_lead_status`.
- **A deal stage that arrives from HubSpot runs the same automations as a change in Prolibu**:
  work orders, surveys and calendar changes. Warn the administrator before they turn it on.
- A row can be limited to certain external pipelines. Deals in other pipelines are skipped.

## Permissions

Each object needs its HubSpot read permission for inbound and write permission for outbound. If
one is missing, an administrator must authorize the portal again with it.
