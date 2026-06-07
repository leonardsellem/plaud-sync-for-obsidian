# Plaud Sync for Obsidian

Sync your [Plaud](https://plaud.ai/) voice recordings into Markdown notes inside your Obsidian vault — transcripts, AI summaries, highlights, and metadata included.

> **Unofficial plugin.** This plugin is not affiliated with or endorsed by Plaud. It uses the same Plaud Developer API surface used by the official [`@plaud-ai/cli`](https://www.npmjs.com/package/@plaud-ai/cli).

## Features

- **Incremental sync** — only fetches recordings newer than your last sync checkpoint; never creates duplicates
- **Rich Markdown notes** — renders title, date, duration, AI summary, key highlights, and full transcript with speaker labels
- **Idempotent updates** — uses a stable `file_id` in frontmatter to update existing notes in place
- **Secure token storage** — stores your Plaud API authorization via Obsidian's Secret Storage API (local fallback if unavailable)
- **Plaud CLI token support** — accepts either an `access_token` or the full `~/.plaud/tokens.json` payload, including refresh support
- **Retry with backoff** — transient failures (network, rate-limit, 5xx) are retried automatically; permanent failures (auth, bad response) are surfaced immediately
- **Trash filtering** — recordings you deleted in Plaud are automatically skipped
- **Content hydration** — fetches full transcript and AI summary content from Plaud's signed URLs

## Requirements

- Obsidian **0.15.0** or later
- A Plaud account with recordings
- A Plaud API authorization from the official Plaud CLI (see [Obtaining Plaud authorization](#obtaining-plaud-authorization))

## Installation

### Manual install

```bash
git clone https://github.com/leonardsellem/plaud-sync-for-obsidian.git
cd plaud-sync-for-obsidian
npm ci
npm run build
```

Copy these three files into your vault's plugin directory
(e.g. `<vault>/.obsidian/plugins/plaud-sync/`):

- `main.js`
- `manifest.json`
- `styles.css`

Restart Obsidian and enable **Plaud Sync** under **Settings → Community plugins**.

## Obtaining Plaud authorization

Install and log in with the official Plaud CLI:

```bash
npm install -g @plaud-ai/cli
plaud login
```

The CLI stores authorization in `~/.plaud/tokens.json`. In Obsidian, open **Settings → Plaud Sync** and paste either:

- The full contents of `~/.plaud/tokens.json` (recommended, enables automatic refresh)
- The `access_token` value only (works until that access token expires)

Treat this authorization like a password. Anyone with it can access your Plaud recordings through the API.

## Configuration

Open **Settings → Community plugins → Plaud Sync**:

| Setting | Default | Description |
|---------|---------|-------------|
| Plaud authorization token | — | Your Plaud CLI `access_token` or full `tokens.json` payload (stored securely, not in plugin settings) |
| API domain | `https://platform.plaud.ai/developer/api` | Plaud Developer API endpoint |
| Sync folder | `Plaud` | Vault folder where notes are created |
| Filename pattern | `plaud-{date}-{title}` | Pattern for new note filenames (`{date}` and `{title}` are replaced) |
| Sync on startup | `true` | Automatically sync when Obsidian starts |
| Update existing notes | `true` | Overwrite notes that already exist (matched by `file_id`) |

## Usage

### Commands

Open the command palette (`Ctrl/Cmd+P`) and search for:

| Command | Description |
|---------|-------------|
| **Plaud: sync now** | Run an incremental sync immediately; shows a summary notice with created/updated/skipped/failed counts |
| **Plaud: validate token** | Test your Plaud authorization against the API and show your active recording count |

### How sync works

1. Fetches the full recording list from Plaud
2. Filters out trashed recordings
3. Selects candidates where `start_time > lastSyncAtMs`
4. For each candidate, fetches detail + content (transcript, AI summary)
5. Creates or updates the Markdown note in your sync folder
6. Advances the `lastSyncAtMs` checkpoint only after the full batch succeeds

If sync is already running (startup or manual), additional attempts are blocked until the current run finishes.

## Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| "Plaud authorization missing…" | Authorization not set or cleared | Paste your CLI `access_token` or `tokens.json` in settings, then run **Plaud: validate token** |
| "authentication failed…" | Expired or invalid authorization | Run `plaud login` again and paste the fresh `tokens.json` payload |
| "rate limited by Plaud API…" | Too many requests | Wait a few minutes and retry; avoid rapid manual syncs |
| "network error…" | Connectivity / DNS / VPN issue | Check your connection and retry |
| "Plaud API is temporarily unavailable…" | Plaud servers down (5xx) | Retry later |
| "unexpected API response format…" | Plaud changed their API | Check for a plugin update; open an issue if none exists |
| "Unable to create Plaud sync folder…" | Invalid path or vault permissions | Use a simple folder name; check vault write access |

## Development

```bash
npm ci                # install dependencies
npm run dev           # watch mode with hot reload
npm run build         # typecheck + production build
npm run test          # run test suite (Node.js native test runner)
npm run lint          # eslint
```

### Project structure

```
src/
├── main.ts                 # Plugin lifecycle, command dispatch, error handling
├── commands.ts             # Command registration
├── settings.ts             # Settings UI tab
├── settings-schema.ts      # Settings interface and defaults
├── secret-store.ts         # Authorization storage (Obsidian secrets + fallback)
├── plaud-api.ts            # API client, error categorization
├── plaud-api-obsidian.ts   # Obsidian requestUrl transport adapter
├── plaud-normalizer.ts     # Payload normalization across API variants
├── plaud-renderer.ts       # Markdown rendering
├── plaud-content-hydrator.ts # Content inflation from signed URLs
├── plaud-vault.ts          # Vault note identity and upsert logic
├── plaud-sync.ts           # Incremental sync orchestration
├── plaud-retry.ts          # Retry/backoff with telemetry sanitization
└── sync-runtime.ts         # Single-flight sync guard
test/
└── *.test.mjs              # Matching test suite for each module
```

## Legal Basis

This is an **unofficial** community plugin, not affiliated with or endorsed by PLAUD, Inc.

### Interoperability under EU law

This project is developed and distributed under the interoperability provisions of **EU Directive 2009/24/EC** (the Software Directive):

- **Article 5(3)** permits users to observe, study, and test software to determine underlying ideas and principles
- **Article 6** permits decompilation and reverse engineering when necessary to achieve interoperability with independently created software
- **Article 9** renders contractual clauses restricting these rights null and void

The Court of Justice of the European Union has consistently upheld these protections, notably in *SAS Institute v. World Programming* (C-406/10) and *Top System v. Belgian State* (C-13/20).

### Interoperability intent

This plugin enables PLAUD users to connect their recording data with [Obsidian](https://obsidian.md/), an independently created knowledge management application. PLAUD already supports third-party automation through their official Zapier integration, demonstrating acceptance of interoperability use cases. This project extends similar functionality to the Obsidian ecosystem.

### Disclaimer

This software is provided as-is for interoperability purposes. Users are responsible for compliance with PLAUD's Terms of Service and applicable laws in their jurisdiction. The maintainers make no warranty regarding account standing or service availability.

## Contributing

Contributions are welcome. Please see [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

## License

[MIT](LICENSE) — Leonard Sellem
