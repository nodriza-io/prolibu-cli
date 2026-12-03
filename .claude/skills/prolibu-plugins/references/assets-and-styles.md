# Assets and styles

## Everything is public

The bundle, each file under `src/assets/` and the package zip are served to anyone with the
URL, without a session. Never put keys, tokens, customer data or internal documents there.
Deactivating or deleting the plugin does not reliably remove the files; to revoke them, delete
the folder `public/plugins/<code>/` in the app's Files too.

## Icon

`src/assets/icon.svg` (or `.png`, `.jpg`, `.jpeg`, `.gif`). The file must be named `icon.*`;
`plugin deploy` uploads it to the record's `icon`. It is also included in the zip when there are
other assets.

## Other assets

Files in `src/assets/` (images, fonts…) go into the zip under `assets/` and are served from
`/plugins/<owner>/public/plugins/<code>/assets/<path>`.

The template's `src/utils/assets.ts` (`getAssetUrl(code, path)`) finds the base URL from a
`<script id="<code>-js">`. The editors add that id; **the proposal viewer and PDF do not**, so
there `getAssetUrl` falls back to `/src/assets/…` and the image breaks (read in code, not
reproduced). Until that is fixed, prefer:

- images imported from the component (`import logo from "./assets/logo.svg"`): the template
  builds in Vite library mode, which inlines imported assets into the bundle as data URIs, so
  they need no URL at all (keep them small: they grow the bundle), or
- SVG written in the component, or
- an absolute URL to a public file the user controls.

Test assets in a proposal preview, not only in the Studio.

## Styles

Component styles (`.scss` / `.css` imported from a component) are bundled into the JS by the
template's `cssInjectedByJsPlugin` and injected at runtime. If the bundle exposes
`window[<code>].styles`, the viewer adopts it as a stylesheet, including inside shadow roots.
Inline React styles (`style={{ … }}`) do not depend on any stylesheet being injected, which makes
them a simple choice; check the PDF either way (how injected styles behave there was not
verified). Scope class names with the plugin code to avoid clashing with the
proposal's own CSS.
