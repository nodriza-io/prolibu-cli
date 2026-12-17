// What the CLI's Design tab takes from the design editor (design-studio): the ✦ designer's tools,
// the editor's own store and operations, its knowledge and its HTML renderer. build.js bundles
// this file inside a checkout of design-studio, so every import resolves to the editor's code.
export { DESIGN_TOOLS } from '@/components/devtools/designAssistant/designTools';
export { runDesignTool } from '@/components/devtools/designAssistant/runDesignTool';
export { defaultEditorOps } from '@/components/devtools/designAssistant/editorOps';
export { createBaseGate } from '@/components/devtools/designAssistant/baseGate';
export { buildHostContext } from '@/components/devtools/designAssistant/hostContext';
export { parseCatalogAssets } from '@/components/devtools/designAssistant/designerCatalog';
export { publishedText, publishedBaseTokens } from '@/components/devtools/designAssistant/publishedSources';
export { NEUTRAL_TOKENS, tokenFonts } from '@/components/devtools/designAssistant/hostDeps';
export { useEditorStore } from '@/stores/editorStore';
export { mergeAgentTokens } from '@/lib/designChat/agentTokens';
export { bundledVariants } from '@/lib/designChat/bundledCatalog';
export { renderDocumentToFullHTML } from '@/lib/htmlRenderer';
export { parseDesignTokens } from '@/compose';
export { createDocument } from '@design-studio/schema';
// The live preview: pages composed from the designer's reply while it is still arriving.
export { compilePartialReply } from '@/lib/designChat/compilePartialReply';
export { partialArgsToReplyText } from '@/components/devtools/designAssistant/partialArgs';
// The sample deal the editor previews components with.
export { mockProposalData, mockPreferenceData, mockAgentData, mockQuoteData, mockPaymentPlanData } from '@/stores/mockData';
