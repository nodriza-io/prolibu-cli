---
name: prolibu-spec-documents
description: Write a Prolibu-branded PDF specification for an account through a guided interview — a CRM flow (lead intake, assignment, contact and deal stages, follow-up tasks, reports), a CRM setup, or an integration — the way the team writes them, then present it to the client. Asks in short rounds, reads meeting notes, checks how Prolibu really behaves with the other skills (read only), shows the outline, and after a yes writes the HTML, checks it and prints it with headless Chrome in the style of prolibu.com. Also working documents for a client (answers to comments, proposal, scope, minutes). Use it whenever someone wants to specify, document or "dejar por escrito" a flow, an integration or the CRM setup of an account, turn meeting notes into a document, or fix a PDF made with this skill. Spanish triggers: "armame el documento", "documento del flujo", "especificación", "flujo de CRM", "parametrización del CRM", "estados de contactos y negocios", "levantar requerimientos", "con lo que se habló en la reunión", "notas de Gemini", "documento para el cliente", "sácame un PDF", "pásalo a propuesto".
---

# Prolibu Spec Documents

## Central idea

A **specification** says what will be built or configured on an account so the team can do it
and the client can approve it: scope, the flow, the stages of each object, rules, tests and
open decisions. It is written as HTML from a template, printed to PDF with headless Chrome,
and lives with the account:

```
accounts/<domain>/docs/<slug>/
  <slug>.html     the document you edit
  assets/         fonts, logos, styles (copied by `new`; never edit them for one document)
  <slug>.pdf      what you deliver
  previews/       one PNG per page (needs pdftoppm), to look at before delivering
```

The one rule that breaks things when ignored: **the document describes the product, never
where you read it.** You check behavior in the platform (other skills, live reads, the
backend code when the user gave access), but the PDF says "Prolibu reparte por turnos" or
"requiere un Script", never "según el código", a branch or a commit. Where each fact came from
goes in your chat message.

`scripts/doc.js` does the mechanical parts: copies the template and assets, finds template
text left behind, code references, ids, keys and e-mails, broken "Sección NN" references,
a status that does not match its label, and prints and counts pages.

```
node .claude/skills/prolibu-spec-documents/scripts/doc.js <command> …
  templates                                    spec and client, with what each is for
  new    <spec|client> <domain> <slug>          creates the folder; never overwrites (exit 3)
  check  <domain> <slug>                        problems that must not reach the reader (exit 3 if any)
  render <domain> <slug> [--pages n]            PDF, page count, previews, and the same check
```

Output is JSON. Exit codes: 0 ok, 1 Chrome failed, 2 usage error (nothing written), 3 blocked
or check found problems. Writing the document **never** writes to the account.

## Ask the user first

Start asking, not writing. One round per message, 1 to 3 short questions, and wait. Skip what
you already know from the conversation or from a file. The rounds, the per-block questions
and how to handle "no sé" and "hazlo ya" are in `references/interview.md`. First round:

1. Which account and which client, and what problem the document solves.
2. What must happen, in their words (or the meeting notes); which systems take part.
3. Who reads it: the team only (stays **Borrador**, internal) or the client too.

If `accounts/` has several domains, ask which one. If the user gives meeting notes or a file,
read all of it first and ask only what is missing.

## Steps

1. **Interview** (`references/interview.md`). Keep a running list of agreed, proposed and
   pending items; do not repeat it every message.
2. **Check how Prolibu does each thing** before promising it. Use the skill that owns the
   topic, read only: stages and required fields → `prolibu-stages`; assignment by turns,
   follow-up protocols, lead conversion → `prolibu-leads`; Meta and ad leads → `prolibu-ads`;
   web forms → `prolibu-forms`; tasks and activity → `prolibu-activities`; reports and
   Excel exports → `prolibu-reports-dashboards`; new fields → `prolibu-custom-fields`;
   automations → `prolibu-scripts`; external systems → `prolibu-integrations` or
   `prolibu-sync-connections`; anything else → `prolibu-platform-map`. Mark what you could
   not confirm as «por validar». Never write to the account while making a document.
3. **Show the outline** in the chat: title, reader, sections with one line each, what you
   propose, and what is pending. Ask «¿Lo creo así o cambio algo?». "Hazlo ya" counts as a yes;
   then the document stays **Borrador** with the open points as pending items.
4. **Create** with `new spec <domain> <slug>` (or `client`). Slug: short, lowercase, dashes.
5. **Write** the HTML: keep only the blocks the outline needs, renumber 01, 02…, and follow
   `references/content.md` (sections, wording, statuses) and `references/layout.md`
   (components, fitting tables, traps).
6. **Run `check`** and fix every finding.
7. **Run `render`**, then open the cover and **every** preview with your image reader: cut
   text, a heading alone at the bottom of a page, a missing header or footer, a table column
   too narrow. Fix and render again. Without previews, say so and ask the user to look.
8. **Deliver:** the absolute path of the PDF, what it says in three lines, what you proposed on
   your own, what is pending or «por validar», and where each key fact came from (skill, live
   read, the user's word). Offer to copy the PDF where the user wants it.

## Rules for the content

Full list in `references/content.md`. The ones users correct most:

- **No summary block.** A specification starts at «01 Alcance»: one sentence and a list of
  what the document defines. No «Incluye / No incluye» table and no client background there.
- **Stages: only the agreed ones**, in the order they were given, with meaning and type. No
  column comparing them with the account's default stages.
- **No «Campos» or «Datos existentes» section** in flows and CRM setup unless asked; the data a
  stage asks for goes in the stages table and in the rule that requires it.
- **Each task or automation says what triggers it and on which record it lives**, the same in
  every section (scope, solution, flow, boards, rules, tests, pending items).
- **Meeting notes can be wrong.** Confirm proper names you do not know (a transcript wrote a
  CRM's name phonetically) and the trigger of each task. When the user corrects the notes,
  the user wins, everywhere, and you say in one line that you departed from the notes.
- **Removing a section** means renumbering the rest and fixing every «Sección NN».

## Status of the document

| Status in the facts card | When | Cover label and footer |
| --- | --- | --- |
| Borrador | First version, open decisions, or "hazlo ya" | Documento interno |
| Propuesto | The user approves it to present to the client | Documento confidencial |
| Aprobado | The user says the client approved it | Documento confidencial |

Changing to Propuesto means three edits: the `.ficha` status, the `.portada-top` label and
`@bottom-center` in the page's `<style>`. Then tell the user what may read as internal to the
client (technical names, owners «por definir», error handling) and offer to simplify it; do
not remove it unasked.

## Symptoms

| Symptom | Cause | Fix |
| --- | --- | --- |
| Fonts look like Times or Arial | The HTML was moved away from its `assets/` | Keep it in the folder `new` made |
| An edit to the HTML does not show | Previews are from the previous render | Render again before looking |
| A word in a table breaks letter by letter | A long `code` name in a narrow column | Widen that column or shorten the name |
| «▶ 05» alone at the bottom of a page | Heading split from its content | See `references/layout.md` (break rules) |
| check: placeholder | Template text left in a block you kept | Write it or remove the block |
| check: code-reference | The text says where you read it | Say what Prolibu does instead |

## Verify

- `check` reports nothing and `render` gives the expected pages with no warnings.
- You looked at every page.
- Numbers, dates and names match what the user said; nothing was invented («por definir»).

## Don't

- Write the PDF before the outline is approved (unless "hazlo ya").
- Promise "ya existe", "es configuración" or "automático" without checking it with the
  owning skill; otherwise write «por validar».
- Put keys, tokens, passwords, record ids or real personal data in a document; name people
  by role.
- Configure, create or change anything on the account because the document describes it.
  Building it is a separate request, with its own skill and its own yes.
- Edit `assets/` or the skill's CSS for one document; use a `<style>` in that HTML.
