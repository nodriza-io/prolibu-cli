# Wiring an adapter as an outbound integration

Read this when you write or debug the script that sends Prolibu records to the vendor:
`lib/vendors/prolibu/OutboundIntegration.js`, `ConfigValidator.js` and `DataMapper.js`, and how
the platform runs record hooks (`../../prolibu-scripts/references/runtime.md`).

## The pieces

```
record saved in Prolibu
  -> platform runs every active script whose lifecycleHooks list the object
     (eventName "Contact.beforeCreate", eventData { doc } / { doc, payload, beforeUpdateDoc })
  -> OutboundIntegration: one handler per "<source>.<event>" (EventManager)
  -> your handler: DataMapper.mapWithConfig(...) -> adapter.create/update -> refId/refUrl on doc
```

`adapter.js outbound <vendor> --domain <d> --prefix <p>` writes this script
(`assets/outbound-script.template.js`) to `accounts/<d>/scripts/<p>/index.js`. The test
`test/prolibu-adapters.test.js` bundles it with the CLI's esbuild options and runs it in a VM
with only the sandbox's globals against a fake vendor.

## OutboundIntegration and its config

`new OutboundIntegration([config, …])` validates the array at once and throws
`OutboundIntegration validation failed: …` on the first problem. `await integration.initialize()`
registers the handlers and runs the one for the current `eventName`; it must be awaited by the
script's last statement.

| Key | Rule |
| --- | --- |
| `source` | Required string: the Prolibu object (`Contact`, `Company`, `Deal`…). The handler is registered as `<source>.<event>`. It must also be in the script's `lifecycleHooks`, or EventManager drops it with a `[WARN] Handler … ignored` line. |
| `target` | Required string. OutboundIntegration does not use it; keep the vendor's object type there for readers. |
| `active` | Boolean, default `true`. `false` registers nothing. |
| `map` | Required object: the DataMapper map. |
| `globalTransforms`, `globalAfterTransforms` | Objects, default `{}`. |
| `globalPreMapping`, `globalPostMapping` | Functions, default none. |
| `events` | Required, non-empty array; no name twice. |
| `events[].name` | One of `beforeCreate`, `beforeUpdate`, `afterCreate`, `afterUpdate`, `afterDelete`. (`beforeDelete` exists on the platform but is refused here.) |
| `events[].handler` | Required function, called as `handler(source, config, event)`. It gets no record: read the global `eventData`. |
| `events[].transforms`, `afterTransforms`, `preMapping`, `postMapping` | Optional. |

The validator keeps only these keys: anything else you add to a config or event (an id field,
an adapter instance) is missing from the `config` your handler receives. Keep such values in
module scope. Several configs (one per object) can share one script.

A handler that throws makes the whole run fail. In a `before…` event that blocks the save and
the user sees `<message> - Lifecycle script [<script name>]`; in an `after…` event the record is
already saved and only the response is an error.

## Which event to use

| Event | Use | Watch out |
| --- | --- | --- |
| `beforeCreate` / `beforeUpdate` | Create or update in the vendor, then set `eventData.doc.refId` / `refUrl`: the platform saves top-level changes of `doc` with the record. No second write, no loop. | The vendor call adds to the user's save time. If the save fails afterwards, the vendor keeps a record Prolibu does not link. |
| `afterCreate` / `afterUpdate` | Only to push data once it is saved. | Changes to `doc` are not saved here (the API answer to that save may still show them, which hides the problem). Linking needs a `PATCH` through the API (a key in `variables`), which fires `beforeUpdate`/`afterUpdate` again on the same object: guard against the loop. |
| `afterDelete` | Delete or archive in the vendor by `doc.refId`. | `delete` answers `false` when the vendor already lost it. |

`beforeUpdate` gives the record after the change in `doc` and before it in `beforeUpdateDoc`; the
template maps both and skips the vendor call when the mapped body did not change.

The template's `BLOCK_SAVE_ON_VENDOR_ERROR` is the user's decision: `true` rethrows (the save is
blocked and the user sees why); `false` logs with `console.error` (stored in the account log)
and lets the save go on unlinked, and the next update of the record tries to link it again.
Read the adapter's settings from `variables` inside the handler, not at load time: a missing
variable at load fails every save of the object.

## DataMapper

`DataMapper.mapWithConfig({ data, config, event, reverse })` needs `config` and `event` (it
throws without them) and returns the mapped object.

- **Map:** `{ '<prolibu path>': '<vendor field>', …, transforms: { … } }`. Paths use dots on both
  sides (`'address.city': 'city'`, `'proposal.quote.total': 'Amount'`).
- **Direction:** forward maps Prolibu to the vendor. `reverse: true` reads the vendor field and
  writes the Prolibu path.
- **Transforms** get `(value, wholeSourceRecord)`. They are keyed by the **vendor field** going
  forward and by the **Prolibu path** in reverse. They may be async.
- **Which transforms apply:** the map's own `transforms`, overridden key by key by the event's
  `transforms`; when an event has no `transforms`, `globalTransforms` is used instead. Event
  transforms replace the global ones, they are not merged with them. Same rule for
  `afterTransforms` / `globalAfterTransforms`.
- **afterTransforms** run on the mapped result, keyed by result path, with
  `(currentValue, mappedResult, sourceRecord)`. Use them to add or fix fields after mapping.
- **Hooks:** `globalPreMapping` then `preMapping` get `(data, config, event)` before mapping;
  `postMapping` then `globalPostMapping` get `(data, config, event, mappedData)` and may change
  `mappedData`. `data` is the record itself: in a `before…` event, a change made there is saved
  in Prolibu.
- **Values:** a source value that is `undefined` is skipped; `null` is sent as `null`. A
  transform that returns `undefined` leaves the field out of the JSON.
- **Silent failures:** a transform or hook that throws is only logged with `console.error`; the
  field is left out (or the hook skipped) and mapping goes on. Check the mapped body in tests.

## Ids and links

Store the vendor's id in `refId` and the link in `refUrl` (`getRefData`). On `Contact`, `refId`
is unique among non-empty values: a second contact with the same `refId` fails to save. More in
`../../prolibu-external-refs/SKILL.md`.

## Before turning it on

- An admin enables lifecycle hooks for the object (Preferences › Integrations › Lifecycle hooks);
  the script lists the object in `lifecycleHooks` (`prolibu-scripts`).
- The user stores the vendor's settings as script variables in the app (`<vendor>-base-url`,
  `<vendor>-api-key`, …). Leave `variables` out of `config.json` so a deploy does not wipe them.
- Every active script that lists the object runs. A clone you kept to test against carries the
  same `config.json`, so both run on each save and create two vendor records. Keep only one of
  them active against a given vendor account.
- Try it on a QA record against the vendor's sandbox before production.
