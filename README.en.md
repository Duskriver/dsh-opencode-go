<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/logo-dark.png">
    <img src="assets/readme/logo-light.png" alt="DSH-OCGO" width="480">
  </picture>
</p>

<h1 align="center">dsh-opencode-go</h1>

<p align="center">
  <a href="README.md">简体中文</a> · <a href="#-highlights">Highlights</a> · <a href="#-quick-start">Quick Start</a> · <a href="#-sidebar-console-7-sub-pages">Console</a> · <a href="#️-architecture--verification">Architecture</a> · <a href="#-faq">FAQ</a>
</p>

**OpenCode Go provider, live quota visibility, smart request-budget estimation, and multi-account failover** for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness). Built on Cordis, this plugin delivers full protocol conversion alongside an **in-conversation quota pill, pre-output account failover, session-level prompt-cache affinity, an official workspace history dashboard**, and an **all-in-one sidebar console**.

> Supports Chinese and English, following DSH's interface language. The screenshots below show the default **DSH Native (Dark)** theme in Chinese (real redacted DSH Desktop captures alongside real plugin component views with sample data); you can switch to **OpenCode Go Classic** at any time under **Appearance**, and both themes follow the Host's light/dark scheme.

![DSH Desktop overview: sidebar OpenCode Go entry, bottom-left sidebar quota card, and concentric dual-ring composer usage pill](assets/readme/dsh-desktop-overview.png)

---

## ✨ Highlights

- 🧭 **Sidebar Console (7 Sub-pages, opt-in)**: Enable **Sidebar entry** to add a hand-drawn `go` stone entry right after the plugin market in DSH's sidebar, opening a full-page console (**Overview / Usage / Accounts / Models / Appearance / Advanced / About**) with 0-account onboarding, inline account switching, and an interactive 7-day bar chart, sharing one state controller with Settings. Off by default; older hosts automatically stay on Settings + the in-place history dialog.
- 🧮 **Smart Per-Model Call Estimation & Workload Profiles**: Assign each account's OpenCode Go tier (`Go ($10)` / `Go Plus ($40)` / `Go Teams ($20)`). Combining gateway `/models` rates, monthly tier caps, and the three quota windows, the plugin lets you compare **Light Q&A / Coding / Long Agent** workload profiles and subscription plans in the model detail card, surfaces bottleneck windows and `Peak` / `Off-peak` multipliers inside the composer popover, and shows a monthly alert badge when monthly usage reaches `≥ 80%` or hits a limit.
- 📊 **5 Input Quota Pill Styles + Standalone Live Preview + Bento Theme Previews**: Keep subscription usage beside the chat composer in **Badge (default), Concentric rings, Level fill, Dual mini-bars, or Minimal rings** with an independent **Show border** toggle, rich Native / Classic Bento previews, a standalone live preview strip above the 5 style cards, viewport collision clamping, and lazy per-account quota previews in the switcher.
- 🛡️ **Multi-Account Routing**. Manage up to 20 accounts and drag to reorder them. In Web settings, opt in to assigning accounts to new local subagents or to switching to an eligible backup after a rate limit, quota, or credential error.
- 💰 **Official Workspace History Dashboard**: Powered directly by OpenCode Console's daily CSV across all clients in the selected workspace (UTC calendar days), with today / 7 / 30 / 90-day ranges, **Token breakdown (interactive clickable legend filtering) / Request count / Usage amount** trend modes, a sticky-column detail table with **Cache hit rate**, distribution cross-highlighting, and CSV export.
- 🆓 **Dual Dynamic Model Catalogs (Free is opt-in, off by default)**: Go and platform Free routes discover models independently from their `/models` endpoints, preserve overlapping IDs, support enabled/disabled filters, sorting (default / quota rate / context / release), one-click **Enable all / Disable all** with affected counts and **Undo**, 3-state input modality indicators, quick thinking-budget chips, and a guided Free-channel enable card.
- ⚡ **Connection Probe, Prompt-Cache Affinity & Single Save Gesture**: Test draft gateway and proxy latency directly from **Advanced** via keyless `/models` discovery, read human-friendly unit conversions (`≈ 5 min`, `≈ 20.0 MB`, `≈ 4.2 MP`), reset individual fields, copy credential-free Markdown diagnostics from **About**, and keep every non-advanced edit applied immediately.

---

## 🚀 Quick Start

Requires DSH `0.2.1-rc.5` or later.

### 1. Install the plugin

> 💡 **Release note**: The repository carries **`0.6.3`**: it adds configurable sidebar quota layouts (Segmented board / Cycle gauge / Compact list) with 7- and 30-day account trends and monthly forecasts, plus a session and UTC-today usage summary below the composer; unifies three-tier quota bar styling and surface stratification across Native and Classic themes; and fixes client CSS failing to load on install/re-enable without restarting DSH. The package is the tracked [`dsh-opencode-go-0.6.3.tgz`](dsh-opencode-go-0.6.3.tgz) at the repository root.

#### Option A: Manual install from the tracked `.tgz` tarball (recommended for latest release / DS Bot & Desktop)

1. **Download the `.tgz` package**: Download [`dsh-opencode-go-0.6.3.tgz`](dsh-opencode-go-0.6.3.tgz) ([direct raw link](https://github.com/Duskriver/dsh-opencode-go/raw/main/dsh-opencode-go-0.6.3.tgz)) to a space-free local folder (e.g. `~/Downloads/dsh-opencode-go-0.6.3.tgz`). If you cloned this repo, the tarball is already in the root directory.
2. **Install via DSH / DS Bot UI**: Go to **Plugins → Add plugin** (remove any older `dsh-opencode-go` entry first — your saved keys and settings are preserved), paste the full local path to the `.tgz` file, click **Install → Enable now**, and **fully restart** the desktop app or `dsh web`.
3. To **install via CLI**, run the command for your Web or Headless profile with the local tarball path.
   ```sh
   dsh plugin --profile web add ./dsh-opencode-go-0.6.3.tgz

   dsh plugin --profile headless add ./dsh-opencode-go-0.6.3.tgz
   ```

#### Option B: Install from npm (when npm has synced the latest release)

1. Open **Plugins → Add plugin**, enter `dsh-opencode-go`, and click **Install → Enable now**.
2. Or run `dsh plugin --profile web add dsh-opencode-go` and restart `dsh web`.

![Install the plugin in DSH](assets/readme/install-via-dsh.gif)

### 2. First-time setup

1. After restarting, open **Settings → OpenCode Go** and verify the version reads `0.6.3`.
2. Under **Accounts**, click **Add account**, enter a name and your OpenCode Go API key, and select your **Subscription plan** (for display-only request-count estimates).
3. *(Optional)* Under **Overview**, enable **Sidebar entry** to add the hand-drawn `go` row to DSH's sidebar and unlock the full 7-tab console.
4. Select any model under **DSH OpenCode Go** in a conversation and check live usage right beside the composer.

## 📱 DSH Go app (0.6.3)

In the DSH Go **native** UI:

- A compact line **`account 5h xx% · W xx% · M xx%`** is kept above the composer (account name plus the three quota windows, on by default; separators tighten automatically when 100% values would exceed 24 characters); tap it to open the native console. The line uses the plugin's own transparent monochrome mark (native secondary-icon look).
- The **Go console** has four tabs — **Quota / Accounts / Pool / Models** — and follows the DSH Go accent (`accent: 'app'`).
  - **Quota**: account, plan and scope collapse into a tinted summary card; the three windows sit in a grouped surface card. Preview a backup account without switching, then use **Use in this session / Set as default**; the latest automatic fallback is shown. With no accounts the tab shows only an empty state instead of an empty dropdown and three 0% bars.
  - **Accounts**: a strategy card summarises count, scope, feedback and auto-failover; identity state becomes a row of `tag`s, while rename / replace key / remove collapse into an `accordion`. Switching accounts also patches the rename draft. The environment account stays read-only.
  - **Pool**: automatic subagent assignment, exclude the default account, multi-select participation and one-tap selection; enabling the switch with nothing checked auto-selects every eligible account (Web parity), and rolls the switch back with a clear notice when two distinct keys are not available.
  - **Models**: the Go / Free filter becomes `segmented`, search and multi-select sit in a surface card, and paging no longer raises a toast.
- A separate **Go usage** native panel adds today / 7 / 30 / 90-day ranges, a 2×2 KPI grid with sparkline trends for requests, tokens and spend, a daily trend and model ranking. Small CSVs can be copied directly; larger ones point back to the Web exporter.
- New native entries: **Accounts** and **Usage** in the composer's plus panel, **Go accounts** and **Go usage** in the conversation info sidebar, plus chat plugin sheet / conversation plugin tab / plugin detail placements. Older apps ignore unknown surfaces; the capsule, composer line and the `features` console keep working.
- The native settings form keeps **Keep the Go quota above the composer** (on by default). Turning it off hides only the composer line; the console capsule, plus-panel entries and the Web usage pill are unaffected.
- The native settings page still hides Web-only appearance/style fields and the account/pool/model-visibility fields now managed by the console, while connection, proxy, timeout and image limits remain editable.
- The API-key field is **plain text** (DSH Go views have no password input). The key is written to the host credential service on submit and immediately cleared; it is never echoed back or logged. The full DSH Go **Web mode** keeps the complete desktop-like UI. Requires the local engine + dsh-go bridge; SSH/relay hosts fall back to the Web entry.

Install 0.6.3: download [`dsh-opencode-go-0.6.3.tgz`](dsh-opencode-go-0.6.3.tgz) and use **Plugins → Add plugin → local path** in DSH Go.

> **Single Save gesture**: Only **Advanced settings** (gateway URLs, proxy, timeouts, and image budgets) require clicking **Save**; every other toggle and option applies immediately.

---

## 🧭 Sidebar Console (7 Sub-pages)

Enabling **Settings → OpenCode Go → Overview → Sidebar entry** (`sidebarEntry`, off by default) registers a hand-drawn `go` stone entry after the plugin market in DSH's sidebar (the Settings nav row uses the same mark). Clicking it opens a full-page console in the main area:

<p align="center">
  <img src="assets/readme/dsh-sidebar-entry.png" alt="OpenCode Go hand-drawn go entry in the DSH sidebar" width="240">
</p>

![OpenCode Go sidebar console Overview page with sample data](assets/readme/console-overview.png)

| Tab | What it covers |
| :--- | :--- |
| **Overview** | UTC today's 4 KPIs (requests, tokens, cache hit rate, spend), current account 3-window quotas & auto-failover switch, Go / Free service status, fallback chain summary, 7-day token sparkline, and quick-link cards |
| **Usage** | Full-page official workspace history dashboard with daily stacked token/request charts, model distribution rankings, detail table, and official CSV export |
| **Accounts** | Add/rename/replace key/remove accounts, drag-to-reorder priority, per-account subscription tier selector, expanded Bento 3-window quota tiles, and automatic fallback |
| **Models** | Independent Go / Free tabs, search & filters, one-click **Enable all / Disable all**, full-capacity request estimates, gateway pricing details, and context / max-output / thinking-budget overrides |
| **Appearance** | Live **DSH Native / OpenCode Go Classic** theme preview, usage display mode, 5 input pill styles + border toggle preview, and sidebar quota toggle |
| **Advanced** | Go / Free gateway URLs, HTTP(S)/SOCKS5 proxy, catalog refresh & timeout controls, and per-request image budgets (the only tab backed by the Save/Discard bar) |
| **About** | Version, package & host metadata, sidebar slot status, live runtime diagnostics (service, Free, history, account count, last refresh), and project links |

- **Graceful fallback**: When the entry is off, or on hosts without the `sidebar.panellist` slot, no sidebar row is registered — Settings keeps full controls and the composer pill's **Usage history** button opens the built-in history dialog. Disabling the switch cleanly leaves the page before unregistering the slot pair.

---

## 🧮 Smart Per-Model Call Estimation

OpenCode Go shares **percentage-based quotas across three windows** (5-hour, weekly, and monthly). Using gateway-published tariffs, tier caps, and live multiplier schedules, the plugin translates percentages into concrete request estimates across three views:

1. **Per-account subscription tier (display-only)**: Under **Accounts**, choose `Go ($10)`, `Go Plus ($40)`, or `Go Teams ($20)`. Strictly for UI conversion — never alters requests or upstream billing.
2. **Full-capacity request budgets in the Model card**: Selecting any Go model under **Models** shows estimated full-capacity calls across the 5-hour (`20%`), weekly (`50%`), and monthly (`100%`) caps using a **typical cached coding-agent request profile** (`1K input + 44K cache read + 450 output`), plus peak-hour multiplier notes when scheduled multipliers apply.
3. **Live remaining calls in the composer Usage Pill popover**: Computes `~N calls left` (or `0 calls left`) for the **active Go model** based on the tightest bottleneck window and any active UTC time-of-day multiplier (showing a `Peak` or `Off-peak` badge with multiplier details on hover).

<p align="center">
  <img src="assets/readme/usage-pill-popover.png" alt="Expanded composer usage pill popover showing three quota windows and live remaining call estimation for the active model" width="480">
</p>

![Models page: Go/Free channels, batch toggles, full-capacity request estimates, and gateway pricing details](assets/readme/model-settings.png)

> Actual call counts vary with conversation length and prompt-cache hit rates; treat estimates as practical planning guidance.

---

## 📊 Input Quota Pill & Appearance

Open **Appearance** (in the console or Settings — all changes apply immediately):

![Appearance settings: Native/Classic live theme previews, 5 input quota pill styles, and border toggle](assets/readme/appearance-settings.png)

- **5 input quota styles + independent border toggle**: Choose from **Badge (default)**, **Concentric rings**, **Level fill**, **Dual mini-bars**, and **Minimal rings** with live previews, and combine any style with **Show border** (framed pill fill vs. borderless transparent look).
- **Display modes & smart polling**: **Auto** (default) shows the pill only for **DSH OpenCode Go** models; **Always** keeps it visible with other providers; **Off** hides it and stops polling. Polls quietly every minute while visible, pauses when hidden, and refreshes immediately on return. Click the account chip in the popover to switch accounts in place.
- **Independent sidebar quota card (docked by default)**: The board is off by default. Pick a segmented, gauge or compact layout and switch between quota and 7- or 30-day trends. The monthly forecast requires an observed renewal boundary. The bottom-left corner shows the three-window card when expanded, or a compact icon when collapsed. Without a configured key, both the card and the icon offer **Configure account** and open **Settings → OpenCode Go** on Overview instead of drawing empty progress bars; the normal readings return automatically after a key is configured. The float button detaches the board inside the DSH window: drag directly by its header (arrow keys supported), resize horizontally from its left or right edge (260–480 px while height stays natural to content), or collapse it via the header button or double-click into a compact single-row floating pill. Press dock to return it to the sidebar; position, width, and collapsed state are remembered locally across reloads. The board docks automatically if the window cannot fit its chrome, and hosts without `shell.overlay` keep it docked and hide the float action. Toggle it in **Settings → OpenCode Go → Appearance → Show quota in the sidebar**.
- **Go usage below the composer** is on by default. Hover to preview or click to pin it. This session estimates each Go reply at current rates. An asterisk marks partial estimates. Today uses official account totals across sessions and devices, with days starting at midnight UTC. These figures overlap.
- **Two cohesive themes (`appearanceTheme`)**: **DSH Native (default)** follows DSH and third-party themes via public Host semantic tokens while keeping strong control borders and chart series on WCAG 1.4.11 (≥ 3:1) contrast values; **OpenCode Go Classic** keeps warm paper / charcoal surfaces and terracotta accents while following the Host's light/dark scheme.

---

## 🛡️ Multi-Account Management & Failover

Manage up to 20 accounts in **Settings → OpenCode Go → Overview → Accounts** on the web, or in the sidebar console's **Accounts** tab.

![Accounts page: drag reordering, subscription plans, expanded Bento quota tiles, and automatic fallback](assets/readme/accounts.png)

- **Assign accounts to new subagents.** Configure at least two accounts with different API keys, choose the participating accounts inside the **Assign accounts to subagents** card (turning the switch on with none selected auto-selects all eligible accounts, and a one-click select-eligible button is also available), and enable **Assign accounts to subagents** (off by default). Each new local subagent without an account gets an available participant on its first Go call, rotating in drag order. **Exclude the default account from subagent assignment** reserves the default for parent conversations and remembers its participation choice. Entries with the same API key count as one unit of capacity.
- **Keep the conversation's main account.** Parent conversations use the default or their manually selected account, and existing bindings take precedence. Sessions restored after a restart use ordinary routing. If the pool loses eligibility, assignment pauses and remembers the switch setting. Configure the feature from the web settings in this release.
- **Control failover separately.** With **Automatic fallback** enabled, an automatically assigned conversation can borrow only from its participant pool. Ordinary and manually bound conversations can also use dedicated backups outside that pool. A rate limit borrows a backup temporarily. After a quota or credential failure, a successful backup becomes the conversation's main account. Quota follows the main account, while sidebar previews only change the displayed account. Requests are never replayed after output, positive usage, or cancellation.
- **Cooldowns and credentials.** Go rechecks accounts before each send. When every authorized account is cooling down, Go returns a local failure so the host can back off. Transient rate limits honor `Retry-After`, and quota and credential rejections usually cool down for five minutes. Saved API keys stay in DSH's credential service.

---

## 💰 Official Workspace History Dashboard

Open the **Usage** tab in the sidebar console for the full-page view (or click **Usage history** in the composer pill to open the built-in dialog when the sidebar entry is off or unsupported):

![Full-page official workspace history dashboard with KPIs, daily stacked chart, and model breakdown (sample data)](assets/readme/console-usage.png)

- **Single official CSV source**: Requests, input/output/cache tokens, official usage amount (summed directly from `cost_micro_cents`, where `1 USD = 100,000,000` units — not an extra Go charge), daily charts, and model tables all come from OpenCode Console's daily UTC CSV across **Today / 7 / 30 / 90 days**, with one-click **Export CSV**.
- **Independent viewing & privacy-first**: Defaults to the active inference account and covers all clients in that key's workspace; switching the viewed account updates the three quota bars without changing your conversation account. Fetches on demand (30-second Host cache, no background polling); keys never leave the Host, and regular reports send only aggregate figures and `provider / model / day` to the browser.

---

## 🆓 Free Channel (opt-in, off by default)

`DSH OpenCode Free` is an explicit opt-in and defaults to **off** to avoid unintended usage or ToS exposure. Enable it under **Overview → Free channel** (applied immediately, or set `freeEnabled: true`). While off, the plugin neither registers `dsh-opencode-free`, fetches `freeBaseURL`'s catalog, nor exposes Free models; turning it off withdraws the route while allowing in-flight streams to finish.

When enabled:

- **Endpoint-bound key reuse**: Saved Go keys are reused (and follow Automatic fallback) only when `freeBaseURL` is the official HTTPS endpoint (`https://opencode.ai` on default port) or shares the exact origin of `baseURL` (e.g., a shared reverse proxy). Any other custom or plaintext HTTP `freeBaseURL` falls back to anonymous `Bearer public` without reading or sending saved keys.
- **Official CLI UA & isolated Bun runtime**: Requests use the official OpenCode CLI user agent (`opencode/latest/2.2.5/cli`) through a dedicated HTTP worker launched from version-pinned `@oven/bun-*@1.4.4` optional platform packages (native binaries directly, no `postinstall` build scripts).
- **Isolated rate-limit cooldown**: Honors upstream `Retry-After` and fails fast with `FREE_COOLDOWN`; shared Free quota or IP limits never rotate Go accounts.

> ⚠️ **Risk**: The Free channel relies on the upstream public Free entry point with an official CLI user agent. It may violate upstream terms of service or trigger rate limits / account restrictions. Use at your own discretion and avoid production or large-scale automation.

---

## ⚙️ Model Overrides & Advanced Settings

### Model Catalog & Capacity Overrides

Under **Models**, manage **OpenCode Go** and **Free** catalogs separately:

- **Visibility & batch toggles**: Non-deprecated models are enabled by default and deprecated ones default to disabled. Search by name/ID, filter by **New in 7 days / Customized / Deprecated**, and use **Enable all / Disable all** for atomic single-click updates across the current view (skipping `configurationMissing` models).
- **Pricing & capacity edits**: Inspect `/models` input / output / cache-read / cache-write rates, context-tier pricing, and multiplier notes in the detail card (Free models display **Free**). Override context window, max output, and custom thinking budgets live with no restart.
- **Default output safety cap**: Any model advertising an output capacity above `65,536` defaults to **`65,536 tokens`** unless overridden by caller or settings (reported to DSH for compaction budgeting); smaller models keep their SDK defaults.

### Grouped Advanced Settings (the only Save-gated tab)

Open **Advanced** to tune connection, timeout, and image parameters (click **Save** in the bottom bar to apply):

![Advanced settings: connection and proxy, cache and timeouts, image handling, and reset](assets/readme/advanced-settings.png)

- **Connection & Proxy**: Configure `baseURL`, `freeBaseURL`, and **HTTP / HTTPS / SOCKS5** proxies (`socks5://127.0.0.1:7890`), applied to conversations, usage polling, history analytics, and catalog discovery.
- **Cache & Timeouts**: Tune catalog refresh interval, `streamIdleTimeoutMs`, `requestPreparationTimeoutMs`, and `requestTimeoutMs`.
- **Request Retry**: Configures the Go route's host-executed retry policy (defaults to `normal` mode with a **`30,000 ms`** max delay / `Retry-After` cap to absorb common gateway rate limits); adjust retry mode, max retries, and max delay live under **Advanced** without restarting (Free keeps its passive cooldown behavior).
- **Image Handling**: Configure per-request `maxImages`, encoded payload limit, pixel budget, and target image bytes (up to 4 images prepared in parallel).
- **Reset to defaults**: Clears Advanced overrides without affecting saved accounts or credentials.

---

## 🛠️ Architecture & Verification

<p align="center">
  <img src="./assets/readme/en/architecture.svg" width="100%" alt="dsh-opencode-go dual-route protocol and pre-output failover architecture">
</p>

The host and browser communicate through DSH Typert RPC using the interfaces in `src/shared/`.

| Source path | Responsibility |
| :--- | :--- |
| `src/index.ts` | Host plugin entry, service registration and configuration updates |
| `src/host/accounts/` | Credentials, live quota, cooldowns and subagent routing |
| `src/host/llm/` | Model discovery, request dispatch, message and stream conversion |
| `src/host/free/` | Free channel, backoff, Bun HTTP worker and SOCKS relay |
| `src/host/dsh-go/` | Native DSH Go console and usage panels |
| `src/host/config.ts`, `analytics.ts`, `transport.ts` | Settings, historical usage and network transport |
| `src/shared/` | RPC contracts, shared types, pricing, quota estimates and model badges |
| `src/client/index.ts`, `presentation.ts` | Browser registration, localized copy, themes and formatting |
| `src/client/pages/` | Console navigation, overview, usage and about pages |
| `src/client/settings/` | Account, model, appearance and advanced settings shared by the console and settings UI |
| `src/client/models/`, `usage/` | Model catalog and labels, quota pill, sidebar and dashboard |

The `x-opencode-session` header carries a stable form of the conversation ID for gateway prompt-cache affinity (printable ASCII IDs pass through verbatim; non-printable or reserved-prefix IDs are hashed with `sha256 + base64url`, containing no message content).

### Session title output budget

DSH dispatches auxiliary calls such as session titles and compaction through the same route. A rolling title gets a 64-token allowance and length-truncated responses are discarded, while thinking spends from that same allowance. The adapter therefore treats `purpose: 'session-title'` specially: an unspecified effort selects the lowest supported level (Off when available); without an output budget it defaults to 1024 tokens, reserves at least 1024 tokens beside a numeric thinking budget, and stays within both the model and the configured output caps. The official Go gateway accepts disabled thinking for DeepSeek V4.1 Flash even when the catalog omits the toggle, so the plugin adds Off on the official endpoint and lets titles use DSH's 64-token default. After changing a protocol or its reasoning controls, inspect the payloads for chat, compaction and titles, and verify the initial title, an unchanged title on a follow-up, and a new title after a clear topic change. [Issue #151](https://github.com/Duskriver/dsh-opencode-go/issues/151)

Development requires Node.js `^22.19.0 || >=24.0.0`. The development environment pins DSH `0.2.1-rc.5` and Cordis `4.0.5` (runtime Cordis `^4.0.5`).

```sh
npm ci --strict-peer-deps
npm run verify
```

`npm ci` generates `lib/` automatically. Git ignores this directory. Run `npm run compile` to rebuild it manually. The `verify` command checks types and source formatting, rebuilds the plugin, runs the full test suite and loads the plugin in a smoke test.

The repository root tracks one offline installer for the current version. After changing source code or other packaged files, run both commands below and commit the updated `.tgz` alongside your changes.

```sh
npm run pack:release
npm run check:pack
```

`check:pack` rebuilds the plugin, checks the archive's file list and compares each file byte for byte.

---

## ❓ FAQ

<details>
<summary><strong>Q: Why does installing by package name still give an older version (e.g. 0.4.0) or a collapsed settings panel in DS Bot?</strong></summary>

The npm registry may lag behind the repository. Download [`dsh-opencode-go-0.6.3.tgz`](dsh-opencode-go-0.6.3.tgz) locally, remove the older `dsh-opencode-go` entry (saved keys and settings remain intact), install from the local `.tgz` path, and fully restart DS Bot / DSH.
</details>

<details>
<summary><strong>Q: Why don't I see estimated call counts on a model or in the composer popover?</strong></summary>

Estimates apply to **Go channel** models with published `/models` prices and monthly tier caps (Free or unpriced models omit estimates). The composer popover shows live remaining calls only when the active conversation model is a **DSH OpenCode Go** model and quota readings succeed. Verify each account's subscription plan under **Accounts**.
</details>

<details>
<summary><strong>Q: Why is there no OpenCode Go entry in the sidebar?</strong></summary>

The sidebar entry is opt-in and off by default. Enable **Settings → OpenCode Go → Overview → Sidebar entry** (applied immediately). On hosts that do not declare `sidebar.panellist`, the plugin keeps using Settings and the pill's built-in history dialog.
</details>

<details>
<summary><strong>Q: Why is the usage pill hidden next to the chat input?</strong></summary>

**Auto** mode displays the pill only while a **DSH OpenCode Go** model is selected. Switch **Appearance → Usage display** to **Always** (applied immediately) to keep it visible with other providers, and make sure a valid key is configured.
</details>

<details>
<summary><strong>Q: Where is DSH OpenCode Free, or why does Free report MISSING_BUN_RUNTIME?</strong></summary>

Free is opt-in and off by default — enable it under **Overview → Free channel**. Free uses `@oven/bun-<platform>@1.4.4` optional packages; if optional dependencies were skipped (`--omit=optional`), reinstall with optional dependencies enabled (Go is unaffected).
</details>

<details>
<summary><strong>Q: Why does a long conversation return HTTP 400?</strong></summary>

Context plus output allowance likely exceeded the model's context window. Run `/compact` in the conversation or lower **Max output** under **Models**. Explicit context overflow errors are handed back to DSH's native recovery flow.
</details>

<details>
<summary><strong>Q: What should I do about HTTP 429 rate limits when dispatching many parallel subagents on a single account?</strong></summary>

Running many subagents on one account can trigger upstream rate limits. In the web **Accounts** settings, check the accounts that should participate and turn on **Assign accounts to subagents** to spread new local subagents across them. **Automatic fallback** separately controls switching after a failure. DSH still governs how many subagents run concurrently. The host retry delay for Go is capped at **`30,000 ms`** by default and can be adjusted under **Advanced → Request retry**.
</details>

---

## 📦 Updates & Uninstall

### Manual update via `.tgz` (recommended when npm is behind)

```sh
dsh plugin --profile web remove dsh-opencode-go
dsh plugin --profile web add /path/to/dsh-opencode-go-0.6.3.tgz
```

*In DS Bot / DSH Desktop UI, remove the old plugin entry, add the local `.tgz` path, enable it, and fully quit and reopen the app.*

### Online update & uninstall

The first command updates the plugin and the second removes it. For the Headless profile, replace `web` with `headless`.

```sh
dsh plugin --profile web update dsh-opencode-go --latest

dsh plugin --profile web remove dsh-opencode-go
```

---

## 📚 Project links

- 📦 [Releases](https://github.com/Duskriver/dsh-opencode-go/releases)
- 🐛 [Issues and suggestions](https://github.com/Duskriver/dsh-opencode-go/issues)
- 📄 [MIT license](LICENSE)

The adapter, settings UI and message conversion code derive from DeepSeek Harness. The GitHub icon comes from Simple Icons (CC0 1.0). The package includes third-party licenses and attribution in `lib/vendor-licenses.txt`.

---

## ⭐ Star History

<a href="https://www.star-history.com/?repos=duskriver%2Fdsh-opencode-go&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=duskriver/dsh-opencode-go&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=duskriver/dsh-opencode-go&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=duskriver/dsh-opencode-go&type=date&legend=top-left" />
 </picture>
</a>
