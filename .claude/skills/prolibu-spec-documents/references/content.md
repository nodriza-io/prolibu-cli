# What goes in the document

## Sections of a specification (`spec` template)

Remove the blocks that do not apply and renumber 01, 02… Number items so tasks and tests can
cite them: rules **R-01**, errors **E-01**, tests **P-01**, pending items **D-01**.

| Section | CRM flow / setup | Integration | Notes |
| --- | --- | --- | --- |
| Alcance | yes | yes | One sentence + a list of what the document defines. Nothing else |
| Solución propuesta | yes | yes | One row per need: route, why and what it does not cover, Estado |
| Flujo | yes | yes | Step line (`.ruta`, up to 4 steps) + a table of steps |
| Identidad y mapeo de datos | if records may repeat | yes | How the same record is recognised; duplicates |
| Estados | yes | if stages sync | One block per object: board, table, changes of stage |
| Campos | only if asked | in the mapping | |
| Permisos y asignación | yes | if it applies | Profiles, what each sees and does, how records reach them |
| Reglas | yes | yes | When / what must happen / exception |
| Reportes | if asked | if asked | What each counts, period, Estado |
| Errores y operación | if there is automation | yes | What fails, what the system does, who finds out |
| Datos existentes | only for migrations | if there is an initial load | |
| Pruebas de aceptación | yes | yes | Data and action → result anyone can check |
| Salida a producción | yes | yes | Steps, owner, how to check and roll back |
| Pendientes y decisiones | yes | yes | Question, recommendation, who answers, what it blocks |

The **Estado** column of «Solución propuesta» uses product words only: «Lo hace Prolibu»,
«Se configura», «Requiere Script», «Requiere desarrollo», «Por validar».

## How to write it

- **Language:** the user's (usually Spanish). Impersonal in a specification; "ustedes" in a
  `client` document. Full sentences, one idea per paragraph, real dates and numbers.
- **No AI tone:** no emojis, no "es importante destacar", no three adjectives in a row, no list
  where a paragraph fits.
- **The product, not the code.** Never "según el código", a backend name, a branch, a commit,
  a file path or an internal function name. Object and field names that people configure
  (`Contact.stage`, `Deal.customFields.motivo`) do go, in `code`, next to the visible name.
- **Stages: only the agreed ones,** in the order the user gave them. No «Base» column against the
  account's default stages and no paragraph about default stages; which existing stages are
  reused or switched off is a go-live step («Confirmar la cuenta y revisar sus etapas»).
- **Scope is short:** no summary block after the cover, no «Incluye / No incluye» table, no
  background or current numbers of the client. Something left out that matters becomes a
  pending item.
- **Tasks:** every task or automation states its trigger and the record it lives on, and the
  same wording appears in scope, solution, flow, boards, rules, tests and pending items.
- **Unverified is labelled:** what you could not confirm is «por validar»; what the user stated
  goes as stated and you tell them at delivery that it rests on their word.
- **Nothing invented:** dates, durations, costs, names, owners. Missing → «por definir».
- **Never in a document:** keys, tokens, passwords, record ids, real e-mails or phone numbers.
  People by role («coordinación comercial»). Examples are made up and marked as examples.

## Meeting notes and transcripts

Automatic notes (Gemini, Meet, Otter…) are a good base and often wrong in two ways:

- **Proper names written by ear.** A system, company or person you do not know goes to the
  outline as "to confirm". Example: a transcript wrote the client's previous CRM phonetically;
  the user gave the right name and the document had to be fixed in three places.
- **Mechanics attached to the wrong record.** Example: the notes placed an eight-attempt task
  on the deal; the user explained it is created on the lead when it arrives and is assigned,
  and a successful attempt then creates the deal or postpones the contact. Ask, for each task,
  what triggers it and on which record it lives.

When the user corrects the notes, the user wins. Change every section where it appears and
say in one line that the document departs from the notes on that point.

## Status and labels

| Status | When | Label on cover and footer |
| --- | --- | --- |
| Borrador | First version, open decisions, "hazlo ya" | Documento interno |
| Propuesto | Approved by the user to present to the client | Documento confidencial |
| Aprobado | The user says the client approved it | Documento confidencial |

The status is in the `.ficha`; the label in `.portada-top .eyebrow` and in the `@bottom-center`
rule of the page's `<style>`. `check` reports a mismatch.

## Removing or renumbering a section

Renumber the following sections, then fix each «Sección NN» (mostly in the «Qué bloquea» column
of pending items and in the scope). If the removed section was the only thing a pending item
blocked, write «No bloquea». `check` reports references to sections that do not exist.

## `client` documents

For answers to a client's comments, a proposal, scope or minutes. All blocks are optional:
introduction, summary table, one numbered section per topic (their comment, our answer,
decision with recommendation), scope (here «Incluye / No incluye» is useful), next steps and
a meeting agenda. "Ustedes", no internal names, servers or other clients.
