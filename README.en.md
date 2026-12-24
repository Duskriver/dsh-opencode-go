<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/logo-dark.png">
    <img src="assets/readme/logo-light.png" alt="DSH-OCGO" width="480">
  </picture>
</p>

<h1 align="center">dsh-opencode-go</h1>

<p align="center">
  <a href="README.md">简体中文</a> · <a href="#installation">Installation</a> · <a href="#features">Features</a> · <a href="#whats-improved">What’s improved</a>
</p>

Use **OpenCode Go** models in [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness). Check your quota and switch accounts while chatting, or review usage and spending by model.

## Installation

You'll need **DSH 0.3.x** (starting with 0.3.0-rc.1) or **DSH 0.4.0-alpha.1**, plus an **OpenCode Go API key**.

1. Download [dsh-opencode-go-0.7.8-alpha.2.tgz](dsh-opencode-go-0.7.8-alpha.2.tgz). Leave it compressed.
2. In DSH Desktop, DSH Web or DS Bot, open **Plugins → Add plugin** and enter the full local path to the package. Select **Install → Enable now**, then fully restart the app or `dsh web`.
3. Go to **Settings → OpenCode Go → General**, select **Add account**, and enter an account name and your API key.
4. In a conversation, select a model under **DSH OpenCode Go**. The quota indicator should appear beside the composer.

**Upgrading?** Remove the old version from the plugin list before installing the new package. Your saved accounts and settings carry over. Check the account pool after upgrading and disable any accounts you want to keep out of everyday chats.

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
dsh plugin --profile web add ./dsh-opencode-go-0.7.8-alpha.2.tgz
dsh plugin --profile headless add ./dsh-opencode-go-0.7.8-alpha.2.tgz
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

## Model context and auto-compaction ratio

In **Settings → OpenCode Go → Models**, select a model to use **Custom model budget**:

- **Effective context** tightens the working context window used for DSH's local context meter and auto-compaction in `K` units (accepts shorthand like `200`, `200K`, `0.5M`, or quick presets) without capping the upstream model's real capacity. Leave it empty to use the catalog value.
- **Auto-compaction ratio** sets the trigger ratio for DSH built-in compaction for this model (with `50% / 60% / 70% / 80% / 90%` quick presets). Leave it empty to follow the DSH global value.

Select **Save budget** to apply changes. The card previews retained context, trigger point, and headroom with a segmented bar. When a target trigger exceeds DSH's default headroom cap, saving also adjusts that model's `headroomTokens` (while keeping the summary `maxTokens` budget intact and snapshotting any hand-authored headroom for lossless restore) so the chosen ratio takes effect as shown, and resetting restores everything cleanly. If no editable DSH auto-compaction configuration is available, the ratio field is disabled with an explanation. This release **does not include** max-output overrides or per-model proxy routing, and the DSH Go native panel does not yet expose these inputs.

The model list's **Filter & sort** menu lets **Customized** stack with **New (7d)** and **Deprecated**, and with **All / On / Off** and search. Counts update with the current search and other active conditions. When auto-compaction settings cannot be read, **Customized** only counts saved custom context windows and shows a note.

When the Models page opens, the detail pane starts on **Overview**, showing capabilities, pricing and a summary of the current budget. Switch to **Custom budget** to edit the budget. Model preferences live in the **Preferences** popover in the header, and unsaved budget drafts survive tab switches.

Enable **Sidebar entry** in **Settings → OpenCode Go → Appearance → Sidebar** to open the console from the sidebar.

![DSH Desktop with the sidebar quota card and chat composer](assets/readme/dsh-desktop-overview.png)

- **Check your quota**. Click the indicator beside the composer to see usage and reset times for your 5-hour, weekly and monthly limits.
- **Manage up to 20 accounts**. New chats and subagents share the load. Existing chats keep their account when possible. The plugin can switch accounts automatically when you hit a rate limit, or you can switch manually.
- **Track usage and spending**. The inline bar below the composer aggregates task-wide Go usage across the main session, subagents, Agent Teams, and context compaction, showing peak-multiplier surcharges, coverage gaps, and in-popover branch drill-down. In **Usage**, compare official requests, tokens, cache hit rate and spending for today or the last 7, 30 or 90 days without switching your chat’s account.
- **Compare Go plan multipliers**. Divide the $10 monthly fee by the model’s monthly allowance. A $100 allowance gives `0.10×`. Lower values mean more allowance for the same fee. Time-based pricing still affects usage costs.
- **Choose models**. Compare prices, context windows and output limits. Hide models you rarely use and adjust reasoning effort in chat where supported.
- **Remember reasoning effort**. By default, desktop and web clients remember your last choice per model locally. Switching models or reopening a main chat restores it and updates the DSH selection for new chats. Default restores the provider default. Off is a separate choice. Disable or clear these preferences under Models. Clearing leaves existing chats unchanged. A complete catalog refresh removes delisted models.
- **Customize the display**. Choose from two themes and five quota styles. You can also pop the sidebar quota card out and move it around the window.

## What's improved

- **Chats with more images**. Large images resize automatically. When a conversation has too many images, the plugin prioritizes recent ones and keeps your original attachments and chat history intact. Resend an older image if the model needs to see it again.
- **Less uploading in long chats**. Supported models can continue with just the new content. If a connection drops and the plugin can't tell whether the last request ran, it stops automatic retries to reduce the risk of duplicate charges.
- **Clearer system instructions**. Headings and instructions added during a conversation now keep their paragraph breaks.

## Further reading

- [Context budget and replay usage](docs/context-budget.en.md): how `max_tokens` is estimated and clamped from replayed usage, the post-pruning 400001 failure analysis, and long-session troubleshooting ([简体中文](docs/context-budget.zh.md)).
 - [Model budgets and per-model proxy: requirements and design assessment (简体中文)](docs/model-budgets-and-proxy.zh.md): background, full design options, risks and open questions for issues #195 and #194.

[Releases](https://github.com/Duskriver/dsh-opencode-go/releases) · [Report an issue](https://github.com/Duskriver/dsh-opencode-go/issues) · [MIT license](LICENSE)
