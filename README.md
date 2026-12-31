<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/logo-dark.png">
    <img src="assets/readme/logo-light.png" alt="DSH-OCGO" width="480">
  </picture>
</p>

<h1 align="center">dsh-opencode-go</h1>

<p align="center">
  <strong>English</strong> &#124; <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="#installation">Installation</a> · <a href="#features">Features</a> · <a href="#whats-improved">What’s improved</a>
</p>

Use **OpenCode Go** models in [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness). Check your quota and switch accounts while chatting, or review usage and spending by model.

## Installation

You'll need **DSH 0.3.x** (starting with 0.3.0-rc.1) or **DSH 0.4.x** (starting with 0.4.0-alpha.1), and an **OpenCode Console API key**.

1. Download [dsh-opencode-go-0.7.17-preview.251.1.tgz](dsh-opencode-go-0.7.17-preview.251.1.tgz). Leave it compressed.
2. In DSH Desktop, DSH Web or DS Bot, open **Plugins → Add plugin** and enter the full local path to the package. Select **Install → Enable now**, then fully restart the app or `dsh web`.
3. Go to **Settings → OpenCode Go → General**, select **Add account**, and enter an account name and your API key. Without a Go subscription, [switch to Console balance](#use-console-credit-without-a-go-subscription).
4. In a conversation, select a model under **DSH OpenCode Go**. The quota indicator should appear beside the composer.

**Upgrading?** Remove the old version from the plugin list before installing the new package. Your saved accounts and settings carry over. Existing profiles with accounts keep smart routing. Uncheck any accounts you want to exclude.

<details>
<summary>Watch the installation walkthrough</summary>

![Installing the local package in DSH](assets/readme/install-via-dsh.gif)

</details>

<details>
<summary>Install on mobile with DSH Go</summary>

Open **Plugins → Add plugin → Local path**, select the downloaded package, install and enable it, then restart the engine when prompted. Tap the quota bar above the composer to manage accounts and models.

The native panels require a recent DSH Go app and a local engine. For SSH or relay hosts, use the web interface. The native mobile panel shows your API key as you type, so enter it in private.

</details>

<details>
<summary>Install from the command line for Web or Headless</summary>

For DSH installed via npm, use Node.js 24.22.3 or later in the 24.x series, or 26.13.1 or later. DSH Desktop includes its own runtime.

From the download directory, run the command for your profile.

```sh
dsh plugin --profile web add ./dsh-opencode-go-0.7.17-preview.251.1.tgz
dsh plugin --profile headless add ./dsh-opencode-go-0.7.17-preview.251.1.tgz
```

For Headless, follow the [account and default model example](examples/headless.patch.yml). If your old profile only sets `apiKeyEnv`, add an `accounts` entry as shown.

</details>

<details>
<summary>Control whether new models are enabled automatically</summary>

**Settings → OpenCode Go → Models → Automatically enable new models** is on by default. Turn it off to review future additions before enabling them. Before each change, the plugin refreshes the catalog and preserves the settings of all models currently listed, including those hidden by a search or filter. If the refresh fails, the switch stays in its previous position.

Suppose model B appears while automatic enablement is off. If B is still listed when you turn it back on, B stays disabled. If B has been removed by then, it counts as a new model when it returns. Any manual choice you made for B still applies.

The plugin records existing model IDs separately. Only manual choices go into `modelVisibility`. If the provider later deprecates a model, it disappears from the picker unless you explicitly enabled it.

**Show only selected models in a new deployment**

For a new profile, turn off automatic enablement in `cordis.patch.yml` and list the models to show. Replace the example ID with the model IDs you want to enable.

```yaml
- id: opencode-go
  config:
    autoEnableNewModels: false
    knownModelIds: []
    modelVisibility:
      deepseek-v4.1-flash: true
```

An empty `knownModelIds` list keeps no models enabled by default. To preserve an existing selection, turn off the switch in the UI instead. These settings control the conversation picker only. They do not block direct requests by model ID.

</details>

## Features

### Use Console credit without a Go subscription

Select **Settings → OpenCode Go → Advanced → Gateway mode → Console balance** and save. Add or select your account, then pick a paid model from the new list. In DSH Go, switch gateways in the plugin console’s Settings tab.

**The gateway applies to all accounts and sessions. Console supports single-account mode only.** All sessions draw from the selected account’s balance and bypass any Go plan. If no account is selected, choose one in **General → Accounts**. A failed request or insufficient credit never triggers an account switch.

Console hides free models and plan limits. Official spending history remains available in **Usage**. Switching back to **Go plan** restores the Go catalog, routing mode and pool selections. Both gateways share the same single-account selection. Accounts added in Console stay out of smart routing until you enable them in the pool. The plugin never switches billing gateways automatically.

### Configure a custom gateway in a file

Existing custom URLs continue to work. To change the address, set `config.baseURL` under `opencode-go` in your [DSH configuration file](examples/headless.patch.yml). Only use a trusted URL because requests include your API keys.

The interface offers **Go plan** and **Console balance**. Switching to either replaces the configured address. Editing the proxy or resetting other advanced settings leaves the custom URL intact.

Custom gateways share the Go routing mode and pool. Model listing, inference and quota requests use HTTP. Quota display requires a compatible `/usage` endpoint. Official spending history is unavailable on third-party gateways.

## Model context and default reasoning effort

In **Settings → OpenCode Go → Models**, select a model to configure per-model preferences:

- **Default reasoning effort** (**Overview** tab) sets a persistent default level for models that support reasoning effort, exposed natively through DSH's model metadata (`defaultEffort`). Leave it on **Provider default** to follow upstream behavior; you can still override effort per conversation in chat.
- **Effective context** (**Custom budget** tab) tightens the working context window reported to DSH for its local context meter and auto-compaction baseline in `K` units (accepts shorthand like `200`, `200K`, `0.5M`, or quick presets) without capping the upstream model's real capacity. Leave it empty to use the catalog value. Auto-compaction trigger ratios and headroom remain managed by DSH's own compaction settings rather than edited cross-plugin. This release **does not include** max-output overrides or per-model proxy routing, and the DSH Go native panel does not yet expose these inputs.

The model list's **Filter & sort** menu lets **Customized** (custom effective context or default reasoning effort) stack with **New (7d)** and **Deprecated**, and with **All / On / Off** and search. Counts update with the current search and other active conditions.

When the Models page opens, the detail pane starts on **Overview**, showing capabilities (including default reasoning effort), pricing, and a summary of the current budget. Switch to **Custom budget** to edit the effective context window. Model preferences live in the **Preferences** popover in the header, and unsaved budget drafts survive tab switches.

Enable **Sidebar entry** in **Settings → OpenCode Go → Appearance → Sidebar** to open the console from the sidebar.

![DSH Desktop with the sidebar quota card and chat composer](assets/readme/dsh-desktop-overview.png)

- **Check your quota**. Click the indicator beside the composer to see usage and reset times for your 5-hour, weekly and monthly limits.
- **Manage up to 20 accounts** in **Settings → OpenCode Go → General → Account management**. Both modes remember their selections. Changing modes leaves requests already sent running.
  - **Single account** is the default when adding your first account. All chats and subagents use only the selected account. Switching in the composer affects all chats. After removing the selected account, choose another to resume.
  - **Smart routing** distributes new chats and agents across checked accounts. Existing chats keep their account when possible. Paid models prefer accounts with plan allowance left. At equal load, new free-model chats favor accounts that have reached a plan limit, then those with the least monthly allowance left. The plugin can try another account on rate limits, exhausted quota or key failures when safe to retry. Switching in the composer affects only that chat.
  - **After reaching the Go plan limit**, both modes still send requests to the gateway by default. A locked session rejects paid requests locally when the plugin knows the plan is exhausted. With [Use balance](https://opencode.ai/docs/console/go/#usage-beyond-limits) enabled in Console and enough credit, paid requests draw from your balance. Otherwise, the gateway may decline them. Paid quota rejections no longer put free requests on cooldown. Rate limits and credential failures still apply to both.
- **Inspect routing** in the sidebar under **OpenCode Go → Routing**. In smart mode, the desktop dashboard shows account load, live and recent conversations, subagents and the last 50 account switches. The serving account can differ from the preferred account during a temporary failover. Select a preference or choose **Restore automatic routing** for the next request. The list includes idle sessions with rules and supports search across pages of up to 50 sessions.
  - Click the lock icon beside the preferred account and choose **Lock account** to prevent failover. Rate limits, invalid credentials and missing accounts cause requests to fail. Free models can still use the account after paid quota runs out. Choose **Automatic → Unlock** to resume smart routing.
  - Subagents route independently by default. Select **Lock subagents to this account too** to include existing and future descendants. Clearing that option restores their individual settings.
  - To keep failover available, choose **Follow parent** on a subagent or **Have subagents follow this session** under **Automatic** on the parent. Followers track changes to the parent’s preferred account even after a temporary failover.
- **Track usage and spending**. The inline bar below the composer aggregates task-wide Go usage across the main session, subagents, Agent Teams, and context compaction, showing peak-multiplier surcharges, coverage gaps, and in-popover branch drill-down. In **Usage**, compare official requests, tokens, cache hit rate and spending for today or the last 7, 30 or 90 days without switching your chat’s account.
- **Choose models and default reasoning effort**. Compare prices, context windows and output limits. Hide models you rarely use, set a persistent per-model default reasoning effort in model details (handled natively by DSH), and adjust effort in chat whenever needed.
- **Customize the display**. The interface follows your DSH theme. Choose from five composer quota styles. In **Appearance → Customize**, drag sidebar modules to reorder them, switch between three quota layouts, or keep just the quota bars. You can also float the card and move it around the window.

## What's improved

- **Chats with more images**. Large images resize automatically. When a conversation has too many images, the plugin prioritizes recent ones and keeps your original attachments and chat history intact. Resend an older image if the model needs to see it again.
- **Less uploading in long chats**. Supported models can continue over WebSocket with just the new content.
- **Clearer system instructions**. Headings and instructions added during a conversation now keep their paragraph breaks.

## Troubleshooting connection timeouts

For `UND_ERR_CONNECT_TIMEOUT`, check connectivity to the gateway or proxy first. This error alone does not establish model overload. Chat Completions models use HTTP even when WebSocket is preferred.

The plugin does not read Windows proxy settings automatically. A blank proxy address uses the host network settings. If a proxy is required, enter its HTTP(S) or SOCKS5 address under **Settings → OpenCode Go → Advanced**, test the connection and save. The test only checks the model catalog. Verify with a chat request too.

Set `DSH_GO_TIMING=1` before starting DSH to log request phases.

## Building from source

For development, use the Node.js version in `.nvmrc` and run `npm ci` in the repository root. It installs the versions recorded in `package-lock.json` and compiles the plugin automatically. Run `npm run check:dist` to verify the build.

## Further reading

- [Context budget and replay usage](docs/context-budget.en.md): how `max_tokens` is estimated and clamped from replayed usage, the post-pruning 400001 failure analysis, and long-session troubleshooting ([简体中文](docs/context-budget.zh.md)).
 - [Model budgets and per-model proxy: requirements and design assessment (简体中文)](docs/model-budgets-and-proxy.zh.md): background, full design options, risks and open questions for issues #195 and #194.

[Releases](https://github.com/Duskriver/dsh-opencode-go/releases) · [Report an issue](https://github.com/Duskriver/dsh-opencode-go/issues) · [MIT license](LICENSE)
