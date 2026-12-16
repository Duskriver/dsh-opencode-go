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

**OpenCode Go provider, live quota visibility, relative model pricing, and multi-account failover** for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness). Built on Cordis, this plugin delivers full protocol conversion alongside an **in-conversation quota pill, pre-output account failover, session-level prompt-cache affinity, an official workspace history dashboard**, and an **all-in-one sidebar console**.

> Supports Chinese and English, following DSH's interface language. The screenshots below show the default **DSH Native (Dark)** theme in Chinese (real redacted DSH Desktop captures alongside real plugin component views with sample data); you can switch to **OpenCode Go Classic** at any time under **Appearance**, and both themes follow the Host's light/dark scheme.

![DSH Desktop overview: sidebar OpenCode Go entry, bottom-left sidebar quota card, and concentric dual-ring composer usage pill](assets/readme/dsh-desktop-overview.png)

---

## ✨ Highlights

- 🧭 **Sidebar Console (7 Sub-pages, opt-in)**: Enable **Sidebar entry** to add a hand-drawn `go` stone entry right after the plugin market in DSH's sidebar, opening a full-page console (**Overview / Usage / Accounts / Models / Appearance / Advanced / About**) with 0-account onboarding, per-account quota previews, and today’s usage totals, sharing one state controller with Settings. Off by default; older hosts automatically stay on Settings + the in-place history dialog.
- 🧮 **Relative model prices** use the same token weights for every account. Model details show unit prices, context tiers, and peak and off-peak rates.
- 📊 **5 Input Quota Pill Styles + Standalone Live Preview + Bento Theme Previews**: Keep subscription usage beside the chat composer in **Badge (default), Concentric rings, Level fill, Dual mini-bars, or Minimal rings** with an independent **Show border** toggle, rich Native / Classic Bento previews, a standalone live preview strip above the 5 style cards, viewport collision clamping, and lazy per-account quota previews in the switcher.
- 🛡️ **Account pool**. Enable or disable up to 20 accounts individually. New sessions and agents share the load while existing sessions keep their account whenever possible.
- 💰 **Official workspace history** shows requests, tokens, cache hit rate and spend for today or the last 7, 30 or 90 UTC days. Select an account and sort the table by model usage.
- **Go model directory** with live capabilities, pricing, multipliers, batch visibility controls and published limits and reasoning levels. Zero-price models retain the Free badge.
- ⚡ **Connection Probe, Prompt-Cache Affinity & Single Save Gesture**: Test draft gateway and proxy latency directly from **Advanced** via keyless `/models` discovery, read human-friendly unit conversions (`≈ 5 min`, `≈ 20.0 MB`, `≈ 4.2 MP`), reset individual fields, copy credential-free Markdown diagnostics from **About**, and keep every non-advanced edit applied immediately.

---

## 🚀 Quick Start

Supports DSH `>=0.3.0-rc.1 <0.4.0-0` (`0.3.0-rc.1`, `0.3.0-rc.2`, `0.3.0`, and future `0.3.x` releases). Before upgrading, replace `usagePillStyle: plain` with `usagePillStyle: badge` and `usagePillBorder: false`.

### 1. Install the plugin

> **0.7.1** restores blank lines between system prompt sections in DSH 0.3.x, including Markdown headings and instructions updated during a conversation.
>
> **0.7.0** prefers WebSocket incremental transport with automatic HTTP SSE fallback (stopping retries when delivery is uncertain to avoid duplicate charges), adds an equal-tier account pool for multi-agent load sharing, and ships the redesigned usage dashboard (daily activity trend, token composition strip, and expandable model breakdown drawer), fixed-height sidebar quota card & composer usage popover, footer-anchored Settings → Models entry, and DSH Go native mobile panels.

#### Install the local tarball

1. Save [`dsh-opencode-go-0.7.1.tgz`](dsh-opencode-go-0.7.1.tgz) from this repository to a local folder.
2. **Install via DSH / DS Bot UI**: Go to **Plugins → Add plugin** (remove any older `dsh-opencode-go` entry first — your saved keys and settings are preserved), paste the full local path to the `.tgz` file, click **Install → Enable now**, and **fully restart** the desktop app or `dsh web`.
3. To **install via CLI**, run the command for your Web or Headless profile with the local tarball path.
   ```sh
   dsh plugin --profile web add ./dsh-opencode-go-0.7.1.tgz

   dsh plugin --profile headless add ./dsh-opencode-go-0.7.1.tgz
   ```

![Install the plugin in DSH](assets/readme/install-via-dsh.gif)

### 2. First-time setup

1. After restarting, open **Settings → OpenCode Go** and verify the version reads `0.7.1`.
2. Under **Accounts**, click **Add account**, enter a name and your OpenCode Go API key.
3. *(Optional)* Under **Overview**, enable **Sidebar entry** to add the hand-drawn `go` row to DSH's sidebar and unlock the full 7-tab console.
4. Select any model under **DSH OpenCode Go** in a conversation and check live usage right beside the composer.

**Headless and existing profiles**

Declare each account in the `accounts` array. If the profile only sets a top-level `apiKeyEnv`, add a row as shown in the [Headless example](examples/headless.patch.yml). All accounts share one pool. Accounts with no `enabled` field are enabled by default. Set `enabled: false` to disable an account. Removing an external account preserves the shared credential.

## 📱 DSH Go app (0.7.1)

The native panels require the latest DSH Go app with the full v2 component set.

- A compact line **`account 5h xx% · W xx% · M xx%`** is kept above the composer (account name plus the three quota windows, on by default; separators tighten automatically when 100% values would exceed 24 characters); tap it to open the native console. The line uses the plugin's own transparent monochrome mark (native secondary-icon look).
- **Go console** shows **Quota / Account pool / Models**.
  - **Quota** previews usage windows and lets you select an account for the current session.
  - **Account pool** lets you add, enable, disable, rename and remove accounts and rotate keys.
  - Use **Models** to toggle one model at a time or enable and disable all filtered models.
- The native **Go usage** panel lets you switch accounts and date ranges, refresh the report, and review four totals and a per-model table.
- New native entries: **Accounts** and **Usage** in the composer's plus panel, **Go accounts** and **Go usage** in the conversation info sidebar, plus chat plugin sheet / conversation plugin tab / plugin detail placements.
- The native settings form keeps **Keep the Go quota above the composer** (on by default). Turning it off hides only the composer line; the console capsule, plus-panel entries and the Web usage pill are unaffected.
- The native settings page still hides Web-only appearance/style fields and the account/pool/model-visibility fields now managed by the console, while connection, proxy and timeout settings remain editable.
- The API-key field is **plain text** (DSH Go views have no password input). The key is written to the host credential service on submit and immediately cleared; it is never echoed back or logged. The full DSH Go **Web mode** keeps the complete desktop-like UI. Requires the local engine + dsh-go bridge; SSH/relay hosts fall back to the Web entry.

Install 0.7.1: download [`dsh-opencode-go-0.7.1.tgz`](dsh-opencode-go-0.7.1.tgz) and use **Plugins → Add plugin → local path** in DSH Go.

> **Single Save gesture**: Only **Advanced settings** (gateway URLs, proxy, timeouts, and retry policy) require clicking **Save**; every other toggle and option applies immediately.

---

## 🧭 Sidebar Console (7 Sub-pages)

Enabling **Settings → OpenCode Go → Overview → Sidebar entry** (`sidebarEntry`, off by default) registers a hand-drawn `go` stone entry after the plugin market in DSH's sidebar (the Settings nav row uses the same mark). Clicking it opens a full-page console in the main area:

<p align="center">
  <img src="assets/readme/dsh-sidebar-entry.png" alt="OpenCode Go hand-drawn go entry in the DSH sidebar" width="240">
</p>

| Tab | What it covers |
| :--- | :--- |
| **Overview** | Today's UTC requests, tokens, cache hit rate and spend, per-account quota preview, pool load, and Go service status |
| **Usage** | Unified overview band with live allowance, token composition strip, interactive daily activity chart, and sortable model table with share strip and inline breakdown drawer |
| **Accounts** | Manage the pool, enable or disable accounts, check all three quota windows and routing status, and rotate keys |
| **Models** | Go model search & filters, one-click **Enable all / Disable all**, relative price multipliers, gateway pricing details, and published context and output limits |
| **Appearance** | Live **DSH Native / OpenCode Go Classic** theme preview, usage display mode, 5 input pill styles + border toggle preview, composer usage and sidebar quota layouts |
| **Advanced** | Go gateway URL and transport, HTTP(S)/SOCKS5 proxy, catalog refresh, timeouts, and retry policy (the only tab backed by the Save/Discard bar) |
| **About** | Version, package & host metadata, sidebar slot status, live runtime diagnostics (service, history, account count, last refresh), and project links |

- **Graceful fallback**: When the entry is off, or on hosts without the `sidebar.panellist` slot, no sidebar row is registered — Settings keeps full controls and the composer pill's **Usage history** button opens the built-in history dialog. Disabling the switch cleanly leaves the page before unregistering the slot pair.

---

## 🧮 Relative model prices

The plugin weights 1,000 input, 44,000 cache-read and 450 output tokens for every model. It uses the price tier for a 45,000-token input context and falls back to the input rate when the cache-read rate is missing or zero.

A weighted cost of 1/50,000 of the Go monthly allowance (`go.monthly_usage.go`) corresponds to `1.00×`. The plugin then applies the current `cost.multipliers` from the gateway. For example, a model priced at `0.30×` shows a warning badge of `0.60×` during a double-rate peak. Switching accounts leaves this comparison unchanged.

The composer popover shows official usage percentages and reset times for the five-hour, weekly and monthly windows.

---

## 📊 Input Quota Pill & Appearance

Open **Appearance** (in the console or Settings — all changes apply immediately):

![Appearance settings: Native/Classic live theme previews, 5 input quota pill styles, and border toggle](assets/readme/appearance-settings.png)

- **5 input quota styles + independent border toggle**: Choose from **Badge (default)**, **Concentric rings**, **Level fill**, **Dual mini-bars**, and **Minimal rings** with live previews, and combine any style with **Show border** (framed pill fill vs. borderless transparent look).
- **Quota display modes.** Auto shows the pill only for DSH OpenCode Go models. Always keeps it visible across providers. Off hides it and stops its quota requests. While visible, the pill refreshes every minute and pauses in the background. The sidebar and pill share readings for the same account.
- **Conversation account updates.** The Host pushes manual switches, temporary fallback notices and new session bindings after failover. The sidebar can follow the conversation even with the pill hidden. After reconnecting, the client starts from a fresh snapshot.
- **Independent sidebar quota card (docked by default)**: The board is off by default. Pick a segmented, gauge or compact layout and switch between quota and 7- or 30-day trends. The monthly forecast requires an observed renewal boundary. The bottom-left corner shows the three-window card when expanded, or a compact icon when collapsed. Without a configured key, both the card and the icon offer **Configure account** and open **Settings → OpenCode Go** on Overview instead of drawing empty progress bars; the normal readings return automatically after a key is configured. The float button detaches the board inside the DSH window: drag directly by its header (arrow keys supported), resize horizontally from its left or right edge (260–480 px while height stays natural to content), or collapse it via the header button or double-click into a compact single-row floating pill. Press dock to return it to the sidebar; position, width, and collapsed state are remembered locally across reloads. The board docks automatically if the window cannot fit its chrome, and hosts without `shell.overlay` keep it docked and hide the float action. Toggle it in **Settings → OpenCode Go → Appearance → Show quota in the sidebar**.
- **Go usage below the composer** is on by default. Hover to preview or click to pin it. This session estimates each Go reply at current rates. An asterisk marks partial estimates. Session usage refreshes when Go replies arrive or the model catalog updates. Hidden pages pause the subscription. If it is unavailable, the visible page checks once a minute. Manual refresh remains available. Today uses official account totals across sessions and devices, with days starting at midnight UTC. These figures overlap.
- **Two cohesive themes (`appearanceTheme`)**: **DSH Native (default)** follows DSH and third-party themes via public Host semantic tokens while keeping strong control borders on WCAG 1.4.11 (≥ 3:1) contrast values; **OpenCode Go Classic** keeps warm paper / charcoal surfaces and terracotta accents while following the Host's light/dark scheme.

---

## 🛡️ Account pool and session routing

Manage up to 20 accounts in **Settings → OpenCode Go → Overview** or the **Accounts** tab in the sidebar console. This section describes the current source build. Older tarballs retain their original routing rules.

![Pool preview with sample requests, cooldown and three quota windows](assets/readme/account-pool.png)

- **Account availability**. After an upgrade, all accounts can serve everyday requests unless explicitly disabled. This includes former backups. Disabling an account keeps its key. Disabling all accounts pauses routing. Duplicate keys count once.
- **New sessions**. Conversations and agents share the same pool. The host prefers fewer in-flight requests, then fewer sessions active in the last five minutes. With fresh readings for all candidates it compares the highest usage percentage across the three windows. Ties rotate.
- **Cache affinity**. Sessions keep their account when possible, with a manual override. The host caches up to 4,096 hashed bindings locally for restart recovery. Sidebar previews leave routing unchanged. Average remaining quota weights each distinct enabled and configured key equally. Actual capacity varies by account.
- **Failover**. A transient rate limit permits a temporary switch. A successful replacement after a quota or credential failure becomes the session binding. No replay after output, positive usage, cancellation or uncertain delivery. The host handles retries if all accounts are unavailable.

---

## 💰 Official Workspace History Dashboard

Open the **Usage** tab in the sidebar console for the full-page view (or click **Usage history** in the composer pill to open the built-in dialog when the sidebar entry is off or unsupported).

- **Official data source** The host reads the daily CSV from OpenCode Console and filters by UTC date. It sums `cost_micro_cents` exactly, with 100,000,000 units per USD. Refer to your bill for actual charges.
- **Account and privacy** The report covers all clients in the selected workspace. Switching the viewed account leaves the conversation account unchanged. The host caches data for 30 seconds. The browser receives totals, model rows and optional daily aggregates without member details or API keys.

---

## Inference and incremental WebSocket transport

Set `DSH_GO_TIMING=1` before starting DSH to enable `llm-opencode-go timing` host logs. Each account attempt reports the model, transport, connection reuse, outcome and millisecond offsets. Use `open - connect` for handshake time, `frame - wsSend` for the first frame, `headers - httpSend` for HTTP headers and `text` for time to first text. Unreached stages are omitted. Logging is off by default and excludes payloads, session IDs and credentials. Explicit inference overload does not trigger plugin account rotation or HTTP replay.

This preview pins `@opencode/ai@0.0.0-dev-1450`. Go's live `/models` directory supplies protocol declarations, capabilities, prices, multipliers and context limits. The plugin supports Chat Completions, Responses, Anthropic Messages, Google Generate Content and Google Interactions. Older conversations keep readable history and recoverable signatures. Unsupported private state is discarded. Conversations from the retired provider never switch automatically to paid Go requests.

Choose **Advanced → Transport** and select **Save** to apply the change or **Discard** to cancel it. The native DSH Go setting uses the same `transport` field. New installations and existing profiles without a transport setting default to `websocket`. An explicit `http` selection is preserved.

| Value | Behavior |
| --- | --- |
| `websocket` (default) | Prefer WebSocket for stable sessions with Responses or Chat Completions models on the official Go OpenAI endpoint, including eligible DeepSeek, GLM and Kimi models. Messages, Gemini, custom gateways and calls without stable sessions go directly to HTTP. |
| `http` | Always send the full context over HTTP SSE using the model's declared protocol. |

WebSockets use Responses frames with `store: false`. The SDK checks the context prefix and continues with `previous_response_id` when possible. An edit or compaction that changes the prefix causes a full upload. Connections are isolated by session, account and credential version, model, endpoint and proxy. Handshakes time out after 15 seconds. Sockets rotate on the next call after 45 minutes and close after 10 idle minutes. Both transports respect the configured HTTP, HTTPS or SOCKS5 proxy. A proxy failure never triggers a direct connection.

If the handshake fails, the request was confirmed unsent, or the gateway explicitly rejects WebSocket, the model protocol or the continuation in its first frame, the plugin retries once over the model's native HTTP protocol with the full context. Account failover requires no output, tool call or positive usage. When delivery is uncertain, automatic replay stops. Check whether the turn ran before retrying. Cancelling a request closes its connection.

Run `npm test -- tests/host/websocket.spec.ts --reporter=verbose` for a local three-turn comparison. It counts JSON payload bytes at a mock gateway, excluding framing, TLS and compression. The test consumes no Go quota and does not measure production time to first token.

With a 16 KiB ASCII first message, the three HTTP SSE requests measured 16,618, 16,820 and 17,022 bytes. The WebSocket frames measured 16,629, 283 and 283 bytes. One handshake served all three turns, with two incremental uploads, no fallback and no duplicate requests.

---

## ⚙️ Model Overrides & Advanced Settings

### Model Catalog & Reasoning Levels

Manage the Go directory under **Models**.

- **Visibility & batch toggles**: Non-deprecated models are enabled by default and deprecated ones default to disabled. Search by name/ID, filter by **New in 7 days / Deprecated**, and use **Enable all / Disable all** for atomic single-click updates across the current view (skipping `configurationMissing` models).
- **Pricing and limits** come from the gateway. Model details show the context window, maximum output, rates and multipliers. Upgrades ignore retired `modelLimits` overrides and remove them from writable profiles.
- **Reasoning levels** follow the original IDs and order of Go's `reasoning.effort` list, including `none`. In regular conversations, leaving the choice unset uses the gateway default. Messages models that advertise a thinking toggle also offer Off, which sends the native disable instruction. Models with only a numeric budget keep the gateway default. For older conversations with an obsolete selection or a custom budget, select the default or a current level in the model picker.
- **Session titles** can have as few as 64 output tokens. The adapter respects explicit effort and output limits. Otherwise it selects the lowest available effort and reserves 1,024 tokens plus any mandatory thinking budget, within model and context limits. The official Go gateway supports turning thinking off for DeepSeek V4.1 Flash, so the picker also offers Off for that route. See [#151](https://github.com/Duskriver/dsh-opencode-go/issues/151).
- **Output allowance** has no default reservation in DSH for regular conversations. The plugin subtracts estimated input and a 4,096-token safety margin from the context window, then takes the smallest of the remaining space, the Go `/models` output limit and any caller-specified limit. Session titles use a separate budget.

### Grouped Advanced Settings (the only Save-gated tab)

Open **Advanced** to tune connection, timeout, and retry settings (click **Save** in the bottom bar to apply):

- **Connection & Proxy**: Configure `baseURL`, `transport`, and **HTTP / HTTPS / SOCKS5** proxies (`socks5://127.0.0.1:7890`), applied to conversations, usage polling, history analytics, and catalog discovery.
- **Cache & Timeouts**: Tune catalog refresh interval, `streamIdleTimeoutMs`, `requestPreparationTimeoutMs`, and `requestTimeoutMs`.
- **Request Retry**: Configures the Go route's host-executed retry policy (defaults to `normal` mode with a **`30,000 ms`** max delay / `Retry-After` cap to absorb common gateway rate limits); adjust retry mode, max retries, and max delay live under **Advanced** without restarting.
- **Reset to defaults**: Clears Advanced overrides without affecting saved accounts or credentials.

Vision models still accept images. The plugin uses DSH’s default image sizing and encoding policy and applies no additional limit on image count or total image size per request.

---

## 🛠️ Architecture & Verification

<p align="center">
  <img src="./assets/readme/en/architecture.svg" width="100%" alt="dsh-opencode-go inference transport and pre-output failover architecture">
</p>

The Web UI subscribes to session accounts and switch notices through the DSH Typert `followSession` stream. DSH Go listens to the same state on the host. Web views share one model catalog and one live quota cache. See the [state synchronization notes in Chinese](docs/state-sync.md).

**Direct adapter integrations** can move the previous account callbacks into `OpencodeGoAdapterOptions.accountRouter`. Share one `GoAccountHealth` instance and read the account and optional `event.notice` in `settle(event)`. Omit `accountRouter` to use the default routing behavior. Model catalog status and gateway probe results now use top-level fields.

| Source path | Responsibility |
| :--- | :--- |
| `src/index.ts` | Host entry point, service and adapter registration |
| `src/host/accounts/` | Account commands, session binding, credential health and load balancing |
| `src/host/llm/` | Model discovery, reasoning, images, failover, transport, conversion and replay |
| `src/host/dsh-go/` | Native DSH Go console and usage panels |
| `src/host/config.ts`, `migrations.ts`, `route-sync.ts` | Validation, settings migration, credential checks and live route updates |
| `src/host/usage.ts`, `analytics.ts` | Live quota, historical usage aggregation |
| `src/host/transport.ts`, `redaction.ts` | Proxies, bounded response reads, diagnostics and redaction |
| `src/shared/` | RPC contracts, setting limits, relative prices, badges and formatting |
| `src/client/index.ts`, `remotes.ts` | Browser registration, RPC response validation and session subscriptions |
| `src/client/i18n/`, `theme/`, `format.ts` | Localized copy, host theme and display formatting |
| `src/client/pages/` | Console navigation, overview, usage and about pages |
| `src/client/settings/` | Account, model, appearance and advanced settings shared by the console and settings UI |
| `src/client/models/`, `usage/` | Shared model and quota caches, quota pill, sidebar and dashboard |

The `x-opencode-session` header carries a stable form of the conversation ID for gateway prompt-cache affinity (printable ASCII IDs pass through verbatim; non-printable or reserved-prefix IDs are hashed with `sha256 + base64url`, containing no message content).

Development pins DSH `0.3.0-rc.2` and Cordis `4.2.0`. CI installs and tests the tarball on DSH `0.3.0-rc.1` and `0.3.0-rc.2`. Both DSH CLI versions require Node.js `^24.22.3 || >=26.13.1`.

```sh
npm ci --strict-peer-deps
npm run verify
```

`npm ci` generates `lib/` automatically. Git ignores this directory. Run `npm run compile` to rebuild it manually. The `verify` command checks types, module boundaries and translation keys, rebuilds the plugin, runs the full test suite and loads the plugin in a smoke test.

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

The npm registry may lag behind the repository. Download [`dsh-opencode-go-0.7.1.tgz`](dsh-opencode-go-0.7.1.tgz) locally, remove the older `dsh-opencode-go` entry (saved keys and settings remain intact), install from the local `.tgz` path, and fully restart DS Bot / DSH.
</details>

<details>
<summary><strong>Why do some models lack a price multiplier?</strong></summary>

Paid models require valid unit prices and a positive Go monthly allowance. Models with zero prices across all tiers show a Free badge. If the picker has no badges, check the multiplier switch under Appearance.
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
<summary><strong>Q: Why does a long conversation return HTTP 400?</strong></summary>

Context plus output allowance likely exceeded the model's context window. Run `/compact` in the conversation. Explicit context overflow errors are handed back to DSH's native recovery flow.
</details>

<details>
<summary><strong>Q: What should I do about HTTP 429 rate limits when dispatching many parallel subagents on a single account?</strong></summary>

Enable several accounts with independent capacity in **Account pool**. New agents share the load automatically. DSH still controls agent concurrency and the gateway may share limits across keys. The default maximum host retry delay for Go is `30,000 ms`. Adjust it under **Advanced → Request retry**.
</details>

---

## 📦 Updates & Uninstall

### Manual update via `.tgz` (recommended when npm is behind)

```sh
dsh plugin --profile web remove dsh-opencode-go
dsh plugin --profile web add /path/to/dsh-opencode-go-0.7.1.tgz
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
