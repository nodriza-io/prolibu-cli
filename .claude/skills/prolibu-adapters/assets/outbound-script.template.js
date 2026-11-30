/* global eventData */
'use strict';

// Outbound integration: Prolibu Contact -> __NAME__, as a lifecycle-hook script.
// Copy to accounts/<domain>/scripts/<prefix>/index.js and deploy with the prolibu-scripts skill.
// The script's config.json must list "Contact" in lifecycleHooks, and an admin must enable
// lifecycle hooks for Contact on the account.
//
// Both handlers run on before* events: the vendor call happens before the record is saved, and
// refId/refUrl set on eventData.doc are saved with the record. No second write, so no hook loop.

const OutboundIntegration = require('../../../../lib/vendors/prolibu/OutboundIntegration');
const DataMapper = require('../../../../lib/vendors/prolibu/DataMapper');
const { getRequiredVars } = require('../../../../lib/utils/variables');
const __NAME__Api = require('../../../../lib/vendors/__SLUG__/__NAME__Api');
const ContactMap = require('../../../../lib/vendors/__SLUG__/maps/ContactMap');

// The user's decision: true = a vendor failure blocks the save in Prolibu (the user sees the
// error); false = the save goes on unlinked, the error goes to the account log, and the next
// update of the record tries again.
const BLOCK_SAVE_ON_VENDOR_ERROR = false;
const TARGET = 'contacts'; // TODO(vendor): the vendor's object type

let vendor;
function vendorApi() {
  if (!vendor) {
    // Read inside the handler: a missing variable at load time would fail every save.
    // TODO(vendor): for OAuth2 read __SLUG__-client-id, __SLUG__-client-secret and __SLUG__-token-url instead.
    const vars = getRequiredVars({ baseUrl: '__SLUG__-base-url', credential: '__SLUG__-api-key' });
    vendor = new __NAME__Api({ baseUrl: vars.baseUrl, apiKey: vars.credential });
  }
  return vendor;
}

async function guarded(label, work) {
  try {
    await work();
  } catch (err) {
    if (BLOCK_SAVE_ON_VENDOR_ERROR) throw new Error(`__NAME__ sync failed: ${err.message}`);
    console.error(`[__SLUG__] ${label} failed for ${eventData.doc && eventData.doc._id}: ${err.message}`);
  }
}

async function upsert(source, config, event) {
  const doc = eventData.doc;
  await guarded(event.name, async () => {
    const api = vendorApi();
    const body = await DataMapper.mapWithConfig({ data: doc, config, event });
    if (doc.refId && eventData.beforeUpdateDoc) {
      // Skip the call when none of the mapped fields changed in this save.
      const before = await DataMapper.mapWithConfig({ data: eventData.beforeUpdateDoc, config, event });
      if (JSON.stringify(before) === JSON.stringify(body)) return;
    }
    if (doc.refId) {
      await api.update(TARGET, doc.refId, body);
      return;
    }
    const created = await api.create(TARGET, body);
    const ref = api.getRefData(TARGET, created.id); // TODO(vendor): the id field of the answer
    doc.refId = ref.refId;
    doc.refUrl = ref.refUrl;
  });
}

const integration = new OutboundIntegration([
  {
    source: 'Contact',
    target: TARGET,
    map: ContactMap,
    events: [
      { name: 'beforeCreate', handler: upsert },
      { name: 'beforeUpdate', handler: upsert },
    ],
  },
]);

(async function main() {
  await integration.initialize();
})();
