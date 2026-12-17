// The one browser API the editor's store touches while it loads (a shared font sheet). Nothing in
// Node draws, so a sheet that keeps no rules is enough.
globalThis.CSSStyleSheet ??= class { replaceSync() {} insertRule() { return 0; } get cssRules() { return []; } };
