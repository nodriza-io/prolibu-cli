# Layout: components and traps

Both templates load `assets/prolibu-doc.css`, `assets/prolibu-cliente.css` and on top
`assets/prolibu-web.css` (the `body` has the class `web`). The look follows prolibu.com: cream
page `#F7F6F0`, a full-page cover with a black-to-blue gradient and shards
(`assets/fragmentos.svg`), Geist 400 headings with tight tracking, mono eyebrows with a blue ▶,
and tables as white rounded cards. Use the components below; do not invent styles when one fits.

## Components

| Component | HTML | Use |
| --- | --- | --- |
| Cover | `header.portada` > `.portada-in` > `.portada-top` (light logo + `.eyebrow` label), `.portada-centro` (`.eyebrow`, `h1`, `.sub`), `.ficha` | Whole first page. In the `h1` the key idea goes in `<b>` and ends with a period |
| Facts card | `.ficha` > `div` > `span` + `strong` | 3 or 4 facts: project, date, version, status |
| Section | `h2.seccion` > `span.num` (01, 02…) + title | One per topic; numbers drive the «Sección NN» check |
| Sub-heading | `h3` | One per object in «Estados» (`Contacto · <code>Contact.stage</code>`) |
| Table | `table` with `thead` and `tbody`, widths on `th` | The header repeats when a table crosses pages |
| Id cell | `td.id` | R-01, E-01, P-01, D-01 in blue |
| Step line | `.ruta` > `div` > `.etiqueta` + text | Up to 4 numbered steps; the detail goes in the steps table |
| Stage board | `.ventana` > `.ventana-barra` + `.tablero` > `.col` > `.col-titulo` (`<i>` dot) + `.tarjeta` (`b` + text) | After the `h3` of each object, up to 5 columns. Dot: none = blue, `amarillo` in progress, `gris` paused, `verde` won, `rojo` lost, `rosa` other |
| Source pill | `span.tag` (`.tag.azul`, `.tag.verde`) | Lead sources: Meta, Web, WhatsApp |
| Label | `.etiqueta` | Small mono text before a block («Nuestra respuesta») |
| Panel | `.panel` > `.etiqueta` + `p` | What the client said, or a note (client template) |
| Page break | class `.salto` | Only when the previews ask for it |

Header, footer and page numbers come from `@page` margin boxes. In the page's `<style>` set the
short name (`@top-right`) and, for the status label, `@bottom-center`. Keep the
`@page :first` rule that hides them on the cover.

## Fitting

- Tables have fixed column widths in the templates: when you add or remove a column, share the
  widths again. More than 6 columns does not read well: split the table.
- A long `code` name in a narrow column breaks letter by letter: widen the column or use the
  visible name.
- Do not shrink the font to save pages; cut text instead. Check that no heading is left alone at
  the bottom of a page and that the last page is not almost empty.
- Break the `h1` with `<br>` before the `<b>` if the bold part splits across two lines.
- For one document, override in a `<style>` in that HTML. Never edit `assets/`.

## Traps

- The PDF is printed from `file://`: fonts, logos and the cover image load by relative path, so
  the HTML must stay next to its `assets/` folder.
- Chrome needs `print-color-adjust: exact` (already in the CSS) to print backgrounds.
- The cream in the page margins comes from `@page { background }`; the `html` background does
  not reach the margins.
- `render` uses a new Chrome profile every time; with a shared profile Chrome reused cached CSS
  and SVG and edits to the assets did not show.
- `@page` margin boxes need Chrome 131 or newer. The small logo in the running header is a data
  URI inside `prolibu-cliente.css`: a link to an SVG file did not print. Look at page 2, where
  it first appears.
- Escape `<`, `>` and `&` inside `code` and `pre`.
