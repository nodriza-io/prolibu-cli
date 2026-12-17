# Prolibu CLI

**Official CLI for Prolibu v2** - Build, test and deploy Scripts, Sites and Plugins with automation, modularity, and seamless API integration.

## What you can do with Prolibu CLI

Prolibu CLI is a modern, developer-focused framework for building and deploying:

- **Scripts**: Lifecycle hooks, integrations, and automation workflows
- **Sites**: Static sites and Single Page Applications (SPAs)
- **Virtual Tours (VT)**: Bulk upload virtual tours from folder structure
- **Plugins**: UI extensions (coming soon)

Key features:

- 🎯 Interactive scaffolding for scripts and sites
- 🔄 Git repository integration and cloning (optional)
- 🔥 Real-time file watching with hot reload
- 📦 Automatic bundling and minification (scripts)
- 🗜️ Automatic zipping and deployment (sites)
- 🧪 Comprehensive testing framework
- 🌐 Local development server with live reload
- 📱 QR code generation for mobile access
- 🔐 Built-in authentication system for sites
- 📝 Automatic README sync to API
- 🔧 Modular code via shared lib/ folder
- ⌨️ Interactive watch mode (press 'p' to publish, 'x' to exit)
- 🎨 Pre-configured site templates with Prolibu branding

---

## Building against the platform

This README covers the **CLI**. How the platform itself behaves — the REST API, objects, authentication, scripts, endpoints, forms and hosted sites — is in the skills under [`.claude/skills/`](.claude/skills), each verified against the platform's code and a live account. They are plain Markdown and read fine without Claude Code: start at [`prolibu-platform-map`](.claude/skills/prolibu-platform-map/SKILL.md). A third-party integrator without the CLI starts at [`prolibu-integrations`](.claude/skills/prolibu-integrations/SKILL.md).

### Working with Claude Code skills

Open Claude Code inside this repo; the skills in `.claude/skills/` load automatically (the list
and what each one is for is in [`AGENTS.md`](AGENTS.md)). Add an account first with
`./prolibu account import` (or `accounts/<domain>/profile.json` with `{"apiKey": "…"}`; the
`accounts/` folder is never committed).

The skills work directly in that account: they publish sites and scripts, create forms,
webhooks and custom fields, link external ids, edit deal quotes and move records through
stages. Before every write they show you what will change and wait for your yes, then read the
result back. Fragile writes go through each skill's own script (`.claude/skills/<skill>/scripts/`),
which validates first and refuses to write without `--confirmed`.

What actually protects the account is Claude Code's permission prompt: every call to the
helper (`.claude/skills/_shared/prolibu-api.js`) or to a skill's script asks you first, so read
the command before approving it. `--confirmed` only guards against accidental writes; it is
not proof that you agreed.

- Never add a wildcard allow rule for the helper or the skill scripts.
- Do not use auto mode on any account with real data, not only production.
- For fewer prompts, allow only reads: a rule that matches the helper with `GET` for one
  domain, such as `Bash(node .claude/skills/_shared/prolibu-api.js example.prolibu.com GET:*)`
  (check the rule syntax in the Claude Code permissions docs for your version).

Skill tests: `npm run test:skills`.

---

## Requirements

- Node.js (v18 or higher recommended)
- npm (to install dependencies)
- A valid Prolibu API key for your domain
- Git (for cloning repositories)

---

## Installation

### Quick Start

```bash
git clone https://github.com/nodriza-io/prolibu-cli.git
cd prolibu-cli
npm install
chmod +x prolibu script site  # Make executables
```

---

## Usage

### Main Command Structure

```bash
./prolibu <object> <command> [options]
```

**Objects:**

- `ui` - Interactive interface: browse accounts and their resources, add accounts
- `account` - Manage accounts (import, pull, push, list)
- `script` - Manage Prolibu scripts
- `site` - Manage static sites and SPAs
- `vt` - Manage virtual tours (bulk upload)
- `plugin` - Manage UI plugins (coming soon)

**Commands:**

- `create` - Create a new object
- `deploy` - Build the object and deploy it to the platform
- `import` - Import from git repository
- `test` - Run tests (scripts only)
- `bulk` - Upload virtual tours in bulk (vt only)

---

## Interactive interface

```bash
npm run ui                                # local web page, opens your browser
npm run ui:terminal                       # the same as a menu in the terminal
./prolibu ui --web --port 5050 --no-open  # choose the port, do not open the browser
./prolibu ui --domain dev10.prolibu.com   # terminal menu, straight into one account
./prolibu ui --web --no-checks            # start without the version and packages check
```

Every start first checks this copy of the CLI, so nobody has to remember `git pull` and
`npm install`:

- **Version.** It fetches the remote branch. When this copy is behind and nothing local is in
  the way (no uncommitted change to a tracked file, no local commit), it is fast-forwarded and
  the command starts again on the new code. With local work it only says how many commits
  behind it is. Without a connection the check is skipped.
- **Packages.** It compares `node_modules` with `package-lock.json` and runs `npm install` when
  a package is missing or at another version (a page that looks wrong after an update is
  usually an older Cobalt in `node_modules`).

`--no-checks` or `PROLIBU_SKIP_CHECKS=1` skips both.

Both are a view over the accounts under `accounts/`. Every view of the page has its own
address, without `#`: `/<domain>/<tab>`, then what is open in it and, when the AI panel is open,
`?chat` or `?chat=<topic>`:

```
http://127.0.0.1:4848/compensar.prolibu.com/scripts/hello-world/index.js
http://127.0.0.1:4848/compensar.prolibu.com/sites/customer-portal/public/index.html
http://127.0.0.1:4848/compensar.prolibu.com/datamodel/Pet/age?chat=brand-kit
```

Reload, back and forward restore where you were; another tab or item is a step back can return
to, another file of the same item only changes the address. The server answers the page at
any such address (a browser navigation outside `/api`, `/vendor`, `/preview` and `/ui/static`),
and an old link with `#` still opens and is rewritten. With no account in the address it opens on a home: the accounts on the left,
and on the right a welcome band over what the page does (the title in the top bar goes back
to it). The moving backdrop of that band is drawn with WebGL by the page itself, with no
library and no network; it stops while it is off screen and is a still picture when the
system asks for reduced motion. The web page
runs on `http://127.0.0.1:4848` (or a free port), answers only this computer, and its API
needs the token in the link the terminal prints. The browser keeps that token after the first
visit and takes it out of the address, so the plain address works from then on. If the server
stops, a red bar across the top says so and the page reconnects by itself when it is back.
It is built with Cobalt, Prolibu's design
system, served from `node_modules` (`@prolibu-suite/cobalt-core`, `cobalt-tokens`, the Phosphor
icons and the Geist font come with `npm install`), so it works without an account and offline;
it follows the system's light or dark theme. The terminal menu needs a terminal (it refuses
to run from a pipe or a script; agents use the flag commands below).

- **Accounts list**: every folder, whether `profile.json` holds a key, whether it is a git
  repository, and what it holds. Only a folder whose name is not a domain is marked. Every
  account is treated alike: no screen calls one production or test, and each push, publish or
  run asks with what it will do and on which account. A copy to try things on is another script
  or site with its own name (`sync-contacts-dev`), not another kind of account. (The AI panel's
  agent still starts more carefully where the domain's first label is not dev, stg, staging, qa
  or test: see its permission modes below.)
- **Add a new account**: asks the domain, the git repository URL (clone; or an empty folder
  with `git init`) and the API key. The key is typed masked, stored in
  `accounts/<domain>/profile.json` with mode 0600, added to the repository's `.gitignore`
  and checked against the account (`GET /v2/user/me`): it shows who the key acts as and
  whether it is admin. The key is never printed or sent back to the page.
- **Inside an account**: one tab per object type. Scripts and Sites are a code editor: the
  sidebar lists every folder and every record on the platform (one folder, one record, matched
  by name; "local only" and "not pulled" mark the ones on one side), and **Pull** and **Push**
  work on the open one, or on all of them from the `…` menu, each after a confirmation that says
  what is overwritten. A log shows every step while the job runs. A site has a Code, Split and
  Preview view of its page. Plugins and virtual tours are compared only (their deploys stay with
  `plugin deploy` and `vt pull`); "Other" lists the endpoints, webhooks and forms on the
  platform. The header checks or replaces the key and runs `git pull` and `git push` (refused
  when `profile.json` is not git-ignored).
- **New** (the `+` in the sidebar of Scripts or Sites) asks for a name and turns it into the code
  (`Sync Contacts` → `sync-contacts`: the folder, the `scriptCode` or `siteCode`, and a site's
  address). A script starts from the `prolibu-scripts` template (`index.js` with an `ApiRun`
  handler, `config.json`, `settings.json`, `README.md`); a site, from one Cobalt page in
  `public/index.html` with `config.json` set to `Static`. It stays on this computer until Push. A
  name the account already has is refused, so that Push cannot overwrite a record nobody pulled.
- **Run** (scripts) runs the version on the account by its `_id`, as the `prolibu-scripts` skill
  does, with the query typed in the run panel (`name=Ana&limit=5`, read as `eventData.query`).
  First it builds the folder the way Push would, without writing `dist/`: a build that fails is
  shown with its file and line, and nothing is sent. A script the account does not have, or whose
  code differs from the folder's, asks whether to push it first ("Push and run") or to run the
  account's version; when the account already has the folder's code, Run runs. The panel shows the
  output, the error with its stack (a line of `dist/bundle.js` opens there), and the log lines of
  that run; **Logs** lists the script's latest stored lines (`console.info`, `warn`, `error` and
  failures, kept 7 days; `console.log` is never stored).

  | Tab | Pull writes | Push sends |
  |---|---|---|
  | Scripts | `config.json`, `README.md`, `dist/bundle.js`; `index.js` only when missing | bundled `index.js`, variables, lifecycle hooks, readme, git |
  | Sites | the published package into `public/` | `public/` zipped as the package, after `config.json` metadata |

- **Data model** tab: every custom object and every object with custom fields, one clean file
  per object in `accounts/<domain>/objects/<Object>.json`. The tab lists them (custom objects,
  then standard objects, with their load errors), and shows one object as a table of fields
  with the built-in ones as context, as the form people fill (conditions evaluated as you type),
  as a diagram of which object links to which, or as the JSON itself. Fields are edited in the
  panel beside the table, or by the AI panel, which edits the same files; a new field's key is
  written from its label as it is typed, the way the app makes it (`Color` → `color`,
  `Fecha de nacimiento` → `fechaDeNacimiento`), until the key is typed by hand. New, changed and
  removed fields show in green, amber and red against what the platform has, and the file is
  checked with the rules of the `prolibu-custom-fields` skill as it is saved. Nothing reaches
  the account until **Publish**: it shows every change with its risk (a new required rule counts
  the records left without a value and needs its own yes; a unique rule over repeated values,
  an error, or a change made in the app since the pull blocks that object), then sends the
  objects one at a time through the skill's engine, waits for each restart of the account and
  reads the result back. Each object published restarts the account once; a new custom object
  twice, and the dialog lists its steps as they happen: create the object, restart, send its
  fields, restart again, check that they are live. While the account restarts it does not
  answer (its gateway says 502, sometimes to the write itself): the dialog shows the wait and
  goes on when the account is back.

  ```json
  {
    "object": "Contact",
    "kind": "standard",
    "version": "2026-11-25T19:48:20.732Z",
    "fields":    { "birthday": { "label": "Cumpleaños", "type": "date" } },
    "overrides": { "lost.reason": { "type": "string", "enum": ["Price", "Timing"] } }
  }
  ```

  `kind` is `custom` for a custom object (its fields all go in `fields`) or `standard`.
  `fields` are the custom fields (`customFields.<key>` on each record of a standard object);
  `overrides` are fields at the record's root, or the rules of a built-in field. Nested keys are
  dotted, lists are written `["string"]`, and `version` (the platform's `updatedAt` when the
  file was pulled or published) is how Publish notices a change made in the app meanwhile.

- **AI panel** (the "AI" button in the top bar, which shows the e-mail of the Claude login in
  use): chat with Claude about the selected account,
  with the same engine, tools, skills and permission prompts as Claude Code in a terminal or
  VS Code. It runs on this machine's Claude Code login (`claude` → `/login`, a Pro/Max/Team
  subscription): no API key, and the browser never holds credentials. Conversations are
  organised by **topic** and saved in the account folder, so they travel with git and anyone
  with their own Claude login can pick them up. A new topic can start from a template
  (brand assets, account check, new site, automation, duplicate contacts, promotion): it names
  the skill to follow and puts the first message in the composer for you to send.

  ```
  accounts/<domain>/ai/
    index.json                 topics: slug, title, status, participants, resources
    <slug>/subject.md          goal and decisions (ask "Update summary" to refresh it)
    <slug>/summary.md          context used to resume the topic on another machine
    <slug>/sessions/*.json     one file per session and person (no git conflicts)
    <slug>/transcript.md       generated from the sessions, readable in pull requests
  ```

  Each topic keeps one live session while the page is open; reopening a topic (or opening it
  on another machine) seeds a new session with `subject.md`, `summary.md` and the last turns.
  The agent is told which account it is on, follows `AGENTS.md` and the `prolibu-*` skills, and
  may only edit files under `accounts/<domain>/`.
  The message box is laid out like the Claude Code box in VS Code: the text with a microphone
  button, and under it one toolbar with **+** (attach images, dictation language), the model and
  effort menu, the permissions menu and Send (Enter sends, Shift+Enter breaks the line; Up on the
  first line and Down on the last go through the messages sent in the topic, like a terminal,
  and past the newest give back what was being typed). The
  microphone dictates into the box through the browser's own speech recognition (Chrome, Edge
  and Safari; hidden where the browser has none): Chrome and Edge send the audio to their
  vendor's speech service, so it needs the internet. Every choice is saved with its topic, so
  each chat keeps its own model, effort and permissions.
  When the agent asks a question, its options are buttons: one question with one choice is
  answered by its click; several questions, or one that takes several choices, are sent together
  with **Send answers**. Text sent from the box while a question waits is the answer (to every
  question without a choice), since the agent is stopped on the question. Each tool call shows
  how long it has been running; past a minute the clock turns amber (Stop ends the turn). A call
  that took 10 seconds or more keeps its duration, and a command that passed its time limit, which
  Claude Code moves to the background instead of ending, is marked with an hourglass.
  Permission mode per topic: **auto** (Claude Code's classifier decides and
  asks only when unsure; the default on test accounts), "edit files freely, ask for commands",
  "ask before every tool" (the default on production), "plan only", or "never ask". Tool calls
  that Claude Code auto-approves (read-only commands such as `ls`) run without a prompt, as in
  the terminal. Per topic you also pick the **model** (the catalog the runtime reports) and the
  **effort** level; a model change applies to the live session, an effort change restarts it with
  the topic context. Under the title, one line shows how much of the Claude plan is used: a meter
  per window the plan has (5-hour, 7-day, per model), read from the plan itself every 20 seconds
  while a reply runs, when it ends, and every 90 seconds while the panel is open. Reading it
  sends no message and spends no tokens; it uses a call the Agent SDK marks as experimental, so
  if a future SDK drops it the line falls back to the limits reported during the turns. The
  Claude login of this machine (e-mail, plan, organisation) is in the tooltip of that line. The
  toolbar shows the topic's cost estimate at API prices (informative only on a subscription),
  with its token totals in the tooltip; the list of topics shows the totals of the account.
  The account's API key is redacted from everything that is saved.
- **Brand kit**: the `prolibu-brand-assets` skill builds `accounts/<domain>/assets/` (brand.json,
  logos/, colors/, fonts/, images/, guidelines/) from the client's website and brand manual, and
  generates what other skills load: `colors/cobalt.css` for Cobalt sites, `fonts/fonts.css`, and
  `brand.tokens.json` in the W3C Design Tokens format. Workspaces with their own identity get
  `assets/workspaces/<workspaceCode>/`, which overrides sections (logos, colors, fonts…) of the
  account brand and inherits the rest. The scan has a static pass and a rendered pass in headless
  Chrome (for sites that paint with JavaScript); it reads only public websites and writes raw
  candidates to `_scan/`; the agent curates them with you.
---

## Working with Scripts

### Create a script

```bash
# Interactive mode (prompts for all values)
./prolibu script create

# One-liner mode
./prolibu script create \
  --domain dev10.prolibu.com \
  --apikey <your-api-key> \
  --prefix hook-sample \
  --repo https://github.com/nodriza-io/hook-sample.git \
  --lifecycleHooks "Invoice,Contact"
```

### Deploying

The folder name is the `scriptCode`: `scripts/hook-sample/` is the Script `hook-sample`. To
keep a copy to test against, clone the folder under another name and deploy that.

```bash
# Interactive
./prolibu script deploy

# With flags
./prolibu script deploy \
  --domain dev10.prolibu.com \
  --prefix hook-sample \
  --watch

# Use a different entry file
./prolibu script deploy \
  --domain dev10.prolibu.com \
  --prefix hook-sample \
  --file other-index \
  --watch
```

### Import existing script

```bash
./prolibu script import \
  --domain dev10.prolibu.com \
  --prefix hook-sample \
  --repo https://github.com/nodriza-io/hook-sample.git
```

### Run tests

```bash
# Run default test file
./prolibu script test \
  --domain dev10.prolibu.com \
  --prefix hook-sample

# Run specific test file with watch mode
./prolibu script test \
  --domain dev10.prolibu.com \
  --prefix hook-sample \
  --file integration-test \
  --watch
```

---

## Working with Sites

### Create a site

```bash
# Interactive mode
./prolibu site create

# One-liner mode (git repo optional)
./prolibu site create \
  --domain dev10.prolibu.com \
  --apikey <your-api-key> \
  --prefix my-landing-page \
  --siteType Static

# With git repository
./prolibu site create \
  --domain dev10.prolibu.com \
  --apikey <your-api-key> \
  --prefix my-landing-page \
  --siteType Static \
  --repo https://github.com/user/my-site.git
```

**Site Types:**

- `Static` - Static HTML/CSS/JS sites (case-insensitive)
- `SPA` - Single Page Applications (case-insensitive)

**Note:** Git repository is now optional. You can create sites from templates without a repo.

### Local server with hot reload

```bash
./prolibu site deploy \
  --domain dev10.prolibu.com \
  --prefix my-landing-page \
  --watch \
  --port 3000 \
  --ext html,css,js
```

This will:

1. Create `_prolibu_config.js` with domain configuration
2. Start local server at `http://localhost:3000`
3. Display QR code for mobile access (uses local IP)
4. Watch for file changes and auto-reload browser
5. Press `p` to publish the site
6. Press `x` to exit and cleanup

**Interactive Commands:**

- `p` or `P` - Publish site to Prolibu (creates zip, uploads, shows QR)
- `x` or `X` - Exit watch mode and cleanup
- `Ctrl+C` - Also exits and cleanup

**Auto-generated Files:**

- `_prolibu_config.js` - Contains domain configuration for API calls (auto-removed on exit)
- `dist.zip` - Site package (created when publishing)

### Publishing

The folder name is the `siteCode`: `sites/my-landing-page/` is the Site
`my-landing-page`. For a copy to try things on, clone the folder under another name.

```bash
./prolibu site deploy \
  --domain dev10.prolibu.com \
  --prefix my-landing-page
```

### Import existing site

```bash
./prolibu site import \
  --domain dev10.prolibu.com \
  --prefix my-landing-page \
  --repo https://github.com/user/my-site.git
```

---

## Working with Virtual Tours

### Create a virtual tour workspace

```bash
# Interactive mode
./prolibu vt create

# One-liner mode
./prolibu vt create \
  --domain dev11.prolibu.com \
  --apikey <your-api-key> \
  --prefix my-vt-project
```

This will create a workspace with:

- Main script (`index.js`)
- Configuration files (`config.json`, `settings.json`)
- Utilities library (`lib/utils.js`)
- Virtual tours folder (`virtualTours/`)
- Example tour structure

### Folder Structure

Virtual tours must follow this structure:

```
virtualTours/
└── TOUR_NAME/
    ├── _config.json          # Optional: tour metadata
    ├── _colors/
    │   ├── external/         # External color textures
    │   └── internal/         # Internal color textures
    ├── external/             # or 'exterior'
    │   └── {color-slug}/
    │       └── seq_*.png     # Sequences (multiple files = 1 scene)
    └── internal/             # or 'interior'
        └── {color-slug}/
            ├── 2d_*.jpeg     # 2D (each file = 1 scene)
            ├── 360_*.webp    # 360 (each file = 1 scene)
            └── seq_*.png     # Sequences
```

**File Naming Conventions:**

- `2d_*` → Creates 2D scene
- `360_*` → Creates 360° panoramic scene
- `seq_*` → Creates sequence scene (animation/slideshow)

**Supported Image Extensions:**
`.jpg`, `.jpeg`, `.png`, `.webp`, `.gif`, `.avif`

### Upload all tours in bulk

```bash
./prolibu vt bulk \
  --domain dev11.prolibu.com \
  --prefix my-vt-project
```

This will:

1. Read all tours from `virtualTours/` folder
2. Upload color textures from `_colors/`
3. Create VirtualTour entities
4. Create scenes with media files
5. Associate scenes with tours

### Upload specific tour

```bash
./prolibu vt bulk \
  --domain dev11.prolibu.com \
  --prefix my-vt-project \
  --tour BMW_81AP
```

### Watch mode (auto-upload on changes)

```bash
./prolibu vt bulk \
  --domain dev11.prolibu.com \
  --prefix my-vt-project \
  --watch
```

In watch mode:

- Monitors changes in `virtualTours/` folder
- Auto-uploads when files are added/changed/removed
- Re-runs bulk upload after 2 seconds of inactivity

### Custom virtualTours folder

```bash
./prolibu vt bulk \
  --domain dev11.prolibu.com \
  --prefix my-vt-project \
  --folder /path/to/tours
```

### Tour Configuration (\_config.json)

Each tour can have optional metadata in `_config.json`:

```json
{
  "virtualTourName": "BMW 3 Series 2024",
  "description": "Virtual tour of BMW 3 Series",
  "eventType": "Automotive",
  "config": {
    "theme": "flow",
    "ui": {
      "fullscreen": true,
      "enableRibbon": true
    },
    "sequence": {
      "drag": { "enabled": true, "swipeable": true, "speed": 100 }
    },
    "panorama": {
      "autoRotate": true,
      "autoRotateSpeed": 1
    }
  }
}
```

---

## Backward Compatibility

For users migrating from Script Builder CLI, `./script` and `./site` still work as wrappers,
but the `dev` and `prod` verbs are gone: both are now the single verb `deploy`.

```bash
# Old command (no longer accepted: 'dev' is not a command)
./script dev --domain dev10.prolibu.com --scriptPrefix my-hook --watch

# New command
./prolibu script deploy --domain dev10.prolibu.com --prefix my-hook --watch
```

Both `./script` and `./site` are wrappers that redirect to `./prolibu script` and `./prolibu site`,
passing the arguments through unchanged, so they need `deploy` too.

**Flag Compatibility:**

- `--prefix` - New unified flag (recommended)
- `--scriptPrefix` - Still works for backward compatibility
- `--sitePrefix` - Still works for backward compatibility

---

## Project Structure

```
prolibu-cli/
├── prolibu                  # Main executable
├── script                   # Backward compatibility wrapper
├── site                     # Backward compatibility wrapper
├── vt                       # Virtual tours wrapper
├── cli/
│   ├── core/               # Core CLI utilities
│   │   ├── flags.js        # Flag parsing
│   │   ├── prompts.js      # Interactive prompts
│   │   └── cookieUtil.js   # Cookie utilities
│   ├── commands/           # Command handlers by object type
│   │   ├── script/
│   │   │   ├── index.js    # Script command router
│   │   │   ├── create.js   # Create script
│   │   │   ├── run.js      # Deploy (and watch)
│   │   │   ├── import.js   # Import from git
│   │   │   ├── sync.js     # Deploy several scripts (interactive)
│   │   │   └── test.js     # Run tests
│   │   ├── site/
│   │   │   ├── index.js    # Site command router
│   │   │   ├── create.js   # Create site
│   │   │   ├── run.js      # Deploy (and watch)
│   │   │   └── import.js   # Import from git
│   │   └── vt/
│   │       ├── index.js    # VT command router
│   │       ├── create.js   # Create VT workspace
│   │       └── bulk.js     # Bulk upload
│   ├── builders/           # Build logic per object type
│   │   ├── scriptBuilder.js # Not used by the script commands (see api/scriptClient.js)
│   │   └── siteBuilder.js   # Zip creation for sites
│   └── socketLog.js        # Real-time log streaming
├── api/
│   ├── client.js           # Base API client (legacy)
│   ├── scriptClient.js     # Script API calls and esbuild bundling
│   └── siteClient.js       # Site-specific API calls
├── config/
│   └── config.js           # Configuration management
├── templates/
│   ├── script/             # Script templates (config.json and settings.json are
│   │   │                   #   created with defaults by the CLI, not copied)
│   │   ├── index.js
│   │   ├── .gitignore
│   │   └── lib/
│   ├── site/               # Site templates
│   │   ├── config.json     # Model data (uploaded to API)
│   │   ├── settings.json   # Build settings (local only)
│   │   ├── README.md
│   │   ├── .gitignore
│   │   └── public/
│   │       └── index.html
│   └── vt/                 # Virtual tour templates
│       ├── index.js        # Bulk upload script
│       ├── config.json     # Configuration
│       ├── settings.json   # Settings
│       ├── README.md
│       ├── .gitignore
│       └── lib/
│           └── utils.js    # VT utilities
├── lib/                    # Shared libraries
│   ├── utils/
│   └── vendors/
│       ├── sendgrid/
│       ├── salesforce/
│       ├── hubspot/
│       ├── ultramsg/
│       ├── prolibu/
│       └── ai/
├── accounts/               # Your workspaces
│   └── <domain>/
│       ├── profile.json    # Domain config (API key)
│       ├── scripts/        # Script & hook projects
│       │   └── <scriptPrefix>/
│       │       ├── index.js
│       │       ├── config.json     # Model data (variables, hooks, git)
│       │       ├── settings.json   # Build settings (minify, comments)
│       │       ├── lib/
│       │       ├── test/
│       │       ├── dist/bundle.js  # What the last deploy uploaded as code
│       │       └── README.md       # Synced to config.json.readme
│       ├── sites/          # Site projects
│       │   └── <siteName>/
│       │       ├── config.json     # Model data (siteType, git)
│       │       ├── settings.json   # Build settings (port)
│       │       ├── README.md       # Synced to config.json.readme
│       │       ├── dist.zip        # Generated package
│       │       └── public/         # Source files
│       │           ├── index.html
│       │           ├── styles.css
│       │           └── app.js
│       ├── objects/        # Data model: one <Object>.json per object (web page, Data model tab)
│       │   ├── Cob/            # raw records written by ./prolibu object pull
│       │   └── CustomField/
│       └── <vtName>/       # Virtual tour project
│           ├── index.js        # Bulk upload script
│           ├── config.json     # Configuration
│           ├── settings.json   # Settings
│           ├── README.md
│           ├── lib/
│           │   └── utils.js
│           └── virtualTours/   # Your tours
│               ├── README.md
│               └── TOUR_1/
│                   ├── _config.json
│                   ├── _colors/
│                   ├── external/
│                   └── internal/
├── test/                   # CLI framework tests
│   ├── script.test.js      # Script tests (19 tests)
│   ├── site.test.js        # Site tests (7 tests)
│   └── config.json         # Test configuration (gitignored)
├── package.json
└── README.md
```

## Features Deep Dive

### Scripts

**Entry File Configuration**

By default, scripts use `index.js` as the main entry point. You can specify an alternative entry file:

```bash
# Default: uses index.js
./prolibu script deploy --domain dev10.prolibu.com --prefix my-script --watch

# Custom: uses custom-entry.js
./prolibu script deploy --domain dev10.prolibu.com --prefix my-script --file custom-entry --watch
```

**Watch Mode**

- With `--watch`, the CLI watches for file changes and automatically syncs
- Real-time console logs via socket.io
- Press `R` to manually trigger script execution
- Watches: entry file, lib/ folder, config.json, settings.json, README.md

**Real-time Log Streaming**

When in watch mode, Prolibu CLI establishes a socket.io connection to stream console logs:

- Live output directly in your terminal
- Automatic reconnection if connection drops
- Filtered logs (only your script)
- Color-coded disconnect/reconnect messages
- Error reporting and stack traces

**Dual Configuration System**

Prolibu CLI uses two configuration files to separate concerns:

**1. `config.json` - Model Data (uploaded to API)**

This file contains data that defines your script/site and is synced to Prolibu:

```json
{
  "variables": [
    { "key": "API_KEY", "value": "secret123" },
    { "key": "ENDPOINT", "value": "https://api.example.com" }
  ],
  "lifecycleHooks": ["Contact", "Account"],
  "readme": "# My Script\n\nDetailed documentation...",
  "git": {
    "repositoryUrl": "https://github.com/user/repo.git"
  }
}
```

**2. `settings.json` - Build Settings (local only, NOT uploaded)**

This file contains local build configuration that affects how your code is bundled:

```json
{
  "minify": false, // Minify the bundle on every deploy
  "removeComments": true // Strip comments from bundle
}
```

**Why two files?**

- ✅ Clear separation: Model data vs build configuration
- ✅ Security: Build settings stay local, not exposed in API
- ✅ Flexibility: Change build settings without touching model data
- ✅ Version control: Easier to track changes to business logic vs build config

**README.md ↔ config.json.readme Sync**

- `README.md` is automatically synced to `config.json.readme`
- Edit `README.md` in VS Code (easier for markdown)
- Changes are detected and synced to config.json
- Both files are watched and uploaded in real-time
- `config.json.readme` is sent to the API on every change

### Sites

**Site Structure**

All site files must be in the `public/` folder:

```
my-site/
├── config.json
├── settings.json
├── README.md
├── dist.zip          # Generated automatically
└── public/           # Your site files
    ├── index.html
    ├── styles.css
    ├── script.js
    ├── _prolibu_config.js  # Auto-generated while deploy --watch serves locally
    └── assets/
        └── logo.png
```

**Built-in Authentication System**

New sites come with a pre-configured authentication system:

- Login form with email/password
- Validates credentials against `/v2/auth/signin`
- Stores `apiKey` in localStorage (without Bearer prefix)
- Fetches user info from `/v2/user/me` and caches in localStorage
- Redirects to Prolibu signin if on `.prolibu.com` domain
- Shows user name and logout in header
- Auto-validates on page load

**API Configuration**

When the local server runs, `_prolibu_config.js` is automatically created with:

```javascript
window.__PROLIBU_CONFIG__ = {
  domain: "dev10.prolibu.com",
  apiBaseUrl: "https://dev10.prolibu.com/v2",
  isDev: true,
};
```

Your `script.js` uses this to make API calls to the correct domain:

- Local server (localhost:3000) → API calls go to `dev10.prolibu.com`
- Published site → API calls go to the current domain

**Workflow**

1. Run `./prolibu site deploy --watch`
2. Local server starts with QR code for mobile testing
3. Edit files in `public/`
4. Browser auto-reloads on file changes
5. Press `p` to publish to Prolibu
6. QR code shows for easy mobile access to published site
7. Press `x` to exit (auto-cleanup of `_prolibu_config.js`)

**Site Configuration Files**

**`config.json` - Model Data (uploaded to API)**

```json
{
  "variables": [], // ⚠️ not a Site field — the platform ignores this
  "lifecycleHooks": [], // ⚠️ not a Site field — the platform ignores this
  "siteType": "Static", // Static or SPA — see below, this one matters
  "readme": "# My Site\n\n...", // Site documentation (synced from README.md)
  "git": {
    "repositoryUrl": "https://github.com/user/site.git" // informational; never pulled
  }
}
```

> `variables` and `lifecycleHooks` are still written and PATCHed by the CLI, but the `Site`
> model has no such fields and the platform drops them silently. Configure a site through the
> files you ship in `public/`.

**`siteType` decides how unmatched paths are served.** A `Static` site treats
`/site/<code>/about` as the folder `about/index.html`; an `SPA` answers it with the bundle's
`index.html` (history-API fallback). **If your site has client-side routes it must be `SPA`** —
otherwise every route below the root returns a raw storage `AccessDenied` page. Changing the
type requires re-uploading the package.

For SPA bundles, build with `base: './'` and read the router basename from `document.baseURI`
(the platform injects `<base href="/site/<siteCode>/">` into the shell). See
[`prolibu-sites`](.claude/skills/prolibu-sites/references/serving-and-session.md).

**`settings.json` - Build Settings (local only)**

```json
{
  "port": 3000 // Local dev server port
}
```

**Default Site Template**

New sites come with:

- Responsive HTML structure
- Prolibu branding header with logo
- Separated CSS and JavaScript files
- Authentication system (signin/logout)
- API utility functions (`fetchAPI`, `getApiConfig`)
- User profile display with name truncation
- Mobile-friendly responsive design

---

## QR Code Features

### Local server

When you run `./prolibu site deploy --watch`, you'll see:

```
◯ || ▶ Prolibu CLI v2.0
✓ Server running on port 3030

Available on:
  http://localhost:3030
  http://127.0.0.1:3030
  http://192.168.0.23:3030

📱 Scan QR code for mobile access:
█████████████████████████████
█████████████████████████████
██ ▄▄▄▄▄ █▀█ █▄█▀█ ▄▄▄▄▄ ██
██ █   █ █▀▀▀▄ ▄▀█ █   █ ██
...
```

The QR code points to your local IP address for easy mobile testing.

### After publishing

When you publish with `p`, you'll see:

```
✓ Site 'my-site' published successfully

🌐 Site URLs:
  https://dev10.prolibu.com/site/my-site/
  https://dev10.prolibu.com/sites/.../public/my-site/ (canonical)

📱 Scan QR code for mobile access:
█████████████████████████████
...
```

The QR code points to `publicUrl` (`/site/<siteCode>/`) for quick mobile access. Sites no longer
register a `/r/<siteCode>` short link and the `shortUrl` field has been removed from the
platform — read `publicUrl` instead.

---

## Watch Mode Process Management

The CLI now includes robust process management for watch mode:

**Cleanup Features:**

- Kills all child processes (live-server, etc.)
- Removes auto-generated files (`_prolibu_config.js`)
- Frees up ports properly
- Unwatches all file watchers
- Resets terminal state

**Exit Methods:**

1. Press `x` or `X` - Clean exit
2. Press `Ctrl+C` - Signal interrupt exit
3. Terminal close - Automatic cleanup

**Process Handling:**

- Uses `SIGKILL` for force termination
- Kills entire process tree with `pkill -P`
- Cleans up ports with `lsof` (macOS/Linux)
- Removes stdin listeners
- Resets terminal raw mode

---

## Running Tests

Prolibu CLI includes comprehensive test coverage with Jest:

```bash
# Run all tests (scripts + sites)
npm test

# Run only script tests
npm run test:script

# Run only site tests
npm run test:site

# Run all tests explicitly
npm run test:all
```

---

# Test System

This project includes **two types of testing**:

## 1. CLI Framework Tests

Uses **Jest** for automated testing of CLI commands and generated script structure.

### What do the CLI tests cover?

- Script creation and template file generation
- Validation of `profile.json` and `config.json` configuration
- Execution of CLI commands (`create`, `deploy`, etc.) and error handling

### Where are the CLI tests?

Tests are located in the `/test` folder, mainly in `commands.test.js`.

### How to run CLI tests?

```bash
npm test
```

## 2. Individual Script Testing

Each script can have its own test suite for integration testing with external APIs and business logic validation.

### Script Test Structure

Tests are located in each script's folder:

```
accounts/<domain>/scripts/<scriptPrefix>/test/
├── index.test.js           # Default test file
├── <custom-name>.test.js   # Custom test files
└── ...
```

### Running Script Tests

**Basic usage:**

```bash
./prolibu script test \
  --domain <domain> \
  --scriptPrefix <scriptPrefix>
```

**With custom test file:**

```bash
./prolibu script test \
  --domain <domain> \
  --scriptPrefix <scriptPrefix> \
  --file <testFileName>
```

**With watch mode (auto-rerun on changes):**

```bash
./prolibu script test \
  --domain <domain> \
  --scriptPrefix <scriptPrefix> \
  --file <testFileName> \
  --watch
```

### Interactive Testing Features

- **Watch Mode**: Automatically re-runs tests when files change
- **Manual Re-run**: Press `R` to re-run tests manually
- **Environment Variables**: Automatically injects `DOMAIN` and `SCRIPT_PREFIX`
- **Live Feedback**: Real-time test results and error reporting

## Test Environment Setup

- **Jest** (included in devDependencies)
- **Environment Variables**: `DOMAIN` and `SCRIPT_PREFIX` automatically available
- **Global Utilities**: Access to shared test utilities and API clients
- **Faker Support**: Generate realistic test data with `@faker-js/faker`

## Cleanup Notes

- CLI tests: Generated files are automatically cleaned before each test
- Script tests: Manual cleanup may be required for external API resources
- Important: Scripts created during tests are not deleted from the Prolibu platform automatically

---

## Importing Libraries

### For Scripts

You can import libraries from:

**Local script lib folder:**

```js
const utils = require("./lib/utils/helper");
const myVendor = require("./lib/vendors/custom");
```

**Global project lib folder** (four levels up from `accounts/<domain>/scripts/<scriptPrefix>/index.js`; a bare `require("lib/…")` does not resolve):

```js
const sleep = require("../../../../lib/utils/sleep");
const { hmacSha256Hex, timingSafeEqual } = require("../../../../lib/utils/hmacSha256");
const ProlibuApi = require("../../../../lib/vendors/prolibu/ProlibuApi");
const SendGridApi = require("../../../../lib/vendors/sendgrid/SendGridApi");
const SalesforceApi = require("../../../../lib/vendors/salesforce/SalesforceApi");
const HubSpotApi = require("../../../../lib/vendors/hubspot/HubSpotApi");
const UltraMsg = require("../../../../lib/vendors/ultramsg/UltraMsg");
const DeviceApi = require("../../../../lib/vendors/prolibu/DeviceApi");
```

Each deploy bundles these `require`s with esbuild, so they work in the script sandbox (which has no `require` at run time). Pure-JS npm packages are bundled the same way. Do not `require` a Node built-in (`crypto`, `fs`, `http`…) or `axios`: they stay as runtime `require`s and fail with `require is not a function`. Use the global `axios`, and `lib/utils/hmacSha256` for hashing.

### Available Vendor Integrations

- **SendGrid** - Email sending
- **Salesforce** - CRM integration
- **HubSpot** - Marketing & CRM
- **UltraMsg** - WhatsApp messaging
- **Prolibu DeviceApi** - IoT device control (ESP32)
- **AI Providers** - DeepSeek, OpenAI, Anthropic

---

## API Endpoints

### Scripts

- `POST /v2/script` - Create script
- `GET /v2/script/{scriptCode}` - Get script
- `PATCH /v2/script/{scriptCode}` - Update (code, variables, hooks, readme, git)
- `GET /v2/script/run?scriptId={scriptCode}` - Run script

### Sites

- `POST /v2/site` - Create site
- `GET /v2/site/{siteCode}` - Get site
- `PATCH /v2/site/{siteCode}` - Update site fields
  - `package` field: Upload ZIP directly with multipart/form-data
  - Other fields: `readme`, `git.repositoryUrl`, `siteType`, etc.

**Authentication:** `Authorization: Bearer <API_KEY>`

---

## Migration from Script Builder CLI

If you're upgrading from the old Script Builder CLI:

1. **Update your local repo:**

   ```bash
   git pull origin main
   npm install
   chmod +x prolibu script site
   ```

2. **The verb changed:**

   - Old: `./script dev --domain ... --scriptPrefix ...`
   - New: `./prolibu script deploy --domain ... --prefix ...`
   - `./script` still redirects to `./prolibu script`, but `dev` and `prod` are now `deploy`

3. **Use the new `--prefix` flag:**

   - Replaces `--scriptPrefix` and `--sitePrefix`
   - More consistent across all commands
   - Old flags still work for compatibility

4. **No code changes needed:**
   - Your existing scripts work as-is
   - Same folder structure
   - Same config files

---

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## License

MIT

## Support

For issues, questions, or feature requests, please visit:

- GitHub: https://github.com/nodriza-io/prolibu-cli
- Documentation: https://docs.prolibu.com

---

**Built with ❤️ by the Prolibu team**
