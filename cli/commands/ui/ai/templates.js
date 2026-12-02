// Predefined topics offered when a topic is created. Each one names the skill the agent must
// follow and gives the first message, which the page sends as soon as the topic exists.
// `<domain>` is replaced by the account.
module.exports = [
  {
    id: 'brand-assets', icon: 'palette', title: 'Brand assets from the website',
    description: 'Give the website (and the brand manual if you have it): the agent scans it, curates logos, colors, fonts and images into accounts/<domain>/assets/, and writes the brand guidelines report as a PDF.',
    firstMessage: 'Build the brand kit of this account with the prolibu-brand-assets skill. Ask me for the website URL (and whether I have a brand guidelines PDF or workspaces with their own identity), then do the whole process: init, scan, open the candidates, propose the kit, and after my yes write brand.json, move the files, build (CSS, tokens and the brand-guidelines.md report), write the narrative of the report, run report to produce brand-guidelines.pdf, open it to check every page, and run check. End by telling me where the PDF is and what it shows: what you collected, from where, and what is still missing.',
  },
  {
    id: 'brand-apply', icon: 'paint-brush-broad', title: 'Apply the brand to the account',
    description: 'With the kit in accounts/<domain>/assets/, parametrize the account: sites, proposal templates and fonts, e-mail templates, forms.',
    firstMessage: 'Apply the brand kit in accounts/<domain>/assets/ (read brand.json and brand-guidelines.md first) across this account. Make a plan first and show it to me: which sites get colors/cobalt.css and the logo (prolibu-sites), which fonts to upload and which proposal templates to adjust (prolibu-document-design), which e-mail templates (prolibu-messaging) and forms (prolibu-forms). Then go step by step, each one with its own preview and my yes, following each skill. If the kit is missing or incomplete, say so and offer the "Brand assets" topic instead.',
  },
  {
    id: 'account-check', icon: 'shield-check', title: 'Account check',
    description: 'Does the key work, who does it act as, which switches are off, which skills are ready.',
    firstMessage: 'Check this account with the prolibu-account-setup skill: does the key work, who does it act as, which account switches are off and which skills are ready? Report in plain words.',
  },
  {
    id: 'site', icon: 'globe', title: 'New site',
    description: 'Plan and build a page or app hosted on this account, with Cobalt and the brand kit.',
    firstMessage: 'I want a new site on this account. Ask me what it is for and who will use it, then plan it with the prolibu-sites skill (use the brand kit in accounts/<domain>/assets/ if it exists) and show me the plan before writing anything.',
  },
  {
    id: 'automation', icon: 'code', title: 'Automation script',
    description: 'A script that runs when records change or on a schedule.',
    firstMessage: 'I need an automation on this account. Ask me which object and event (or schedule) and what it should do, then follow the prolibu-scripts skill.',
  },
  {
    id: 'data-cleanup', icon: 'users', title: 'Duplicate contacts',
    description: 'Find duplicate contacts or companies and merge them safely.',
    firstMessage: 'Find duplicate contacts and companies on this account with the prolibu-data-cleanup skill. Show me the groups before merging anything.',
  },
  {
    id: 'promotion', icon: 'rocket-launch', title: 'Promote to production',
    description: 'Compare configuration with another account and promote it without secrets.',
    firstMessage: 'I want to promote configuration from this account to another one. Ask me the target account, then compare with the prolibu-config-promotion skill and show me the differences before applying anything.',
  },
  {
    id: 'spec-document', icon: 'file-text', title: 'Documento de especificación',
    description: 'A branded PDF that specifies a CRM flow, the CRM setup or an integration of this account, from an interview or meeting notes. Writes nothing on the account.',
    firstMessage: 'Help me write a specification document for this account with the prolibu-spec-documents skill. Start by asking, one short round at a time: what the document is for, what must happen (I may paste or attach meeting notes; read all of them first) and who will read it. Check how Prolibu really does each thing with the other skills, read only, and never change the account. Show me the outline and wait for my yes before writing; then create it with doc.js new, write it, run check and render, open every page, and give me the PDF path, what stayed pending and where each key fact came from. Never put keys, ids or personal data in the document. Answer in my language; if you do not know it yet, use Spanish.',
  },
  {
    id: 'sync-connections', icon: 'arrows-clockwise', title: 'Conexiones de sync',
    description: 'Set up, change or review a HubSpot, Shopify, WooCommerce or VTEX connection: credential, objects, prices, fields, test, import and errors.',
    firstMessage: 'Work on a sync connection of this account with the prolibu-sync-connections skill. First show me which connectors this account offers and which connections it has, then ask me what I want: set up a new one (HubSpot, Shopify, WooCommerce or VTEX), change one, or find out why something does not sync. For a new connection, tell me exactly which keys to put in accounts/<domain>/.prolibu-secrets/<connector>.json and which permissions they need, and wait until I say they are there; do not ask me to paste keys in this chat because it is saved. Before each change (credential, connection, objects and price list, account switch, test, custom fields, import) show me what will change and wait for my yes, then read it back. Tell me before you read anything live from the external system. Answer in my language; if you do not know it yet, use Spanish.',
  },
];
