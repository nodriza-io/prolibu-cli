# The options form

Each component in `src/index.tsx` may carry a `formSchema` (JSON Schema). `plugin deploy`
extracts the **first component's** `formSchema` and saves it as the record's `optionsSchema`.
The proposal editor builds the form the seller fills in from `optionsSchema`, not from the
bundle.

## What the editor shows

Only top-level `properties` are converted:

| Schema | Editor control |
| --- | --- |
| `type: "string"` | Text input |
| `type: "string", format: "textarea"` | Text area |
| `type: "string", format: "color"` | Colour picker (hex) |
| `enum` (+ `enumNames` for labels) | Select |
| `type: "boolean"` | Switch |
| `type: "number"` / `"integer"` (`minimum`, `maximum`) | Number input |
| `format: "sections-editor"` / `format: "footer-table-editor"` | `SectionsEditor` / `FooterTableEditor` from `formily-antd-complete` |
| `required: [...]` | Required marks |

Ignored by the editor (shown as a plain text input or not at all): `x-component` and
`x-component-props` written in the schema, `format` `date`, `date-time`, `time`, `password`, `rich-text`, arrays and nested
objects. The local Plugin Studio renders all of these, so **the Studio and the editor do not
show the same form**: design for the table above.

## Example

```tsx
formSchema: {
  type: "object",
  required: ["title"],
  properties: {
    title: { type: "string", title: "Title", default: "Our offer" },
    accent: { type: "string", format: "color", title: "Accent colour", default: "#1d4fd0" },
    layout: { type: "string", title: "Layout", enum: ["cards", "list"], enumNames: ["Cards", "List"] },
    showPrices: { type: "boolean", title: "Show prices", default: true },
    columns: { type: "integer", title: "Columns", minimum: 1, maximum: 4, default: 2 },
  },
},
```

## Reading the values

```tsx
export const MyPlugin = ({ ctx }: { ctx: any }) => {
  // Proposals and the editor: ctx.comCompConfig.model. The local Studio: ctx.formSchemaModel.model.
  const model = ctx?.comCompConfig?.model ?? ctx?.formSchemaModel?.model ?? {};
  const columns = Number(model.columns ?? 2); // values may arrive as strings
  return <div>{model.title}</div>;
};
```

Use the template's `createRenderFn` in `src/index.tsx`; it passes the payload as `ctx`.
