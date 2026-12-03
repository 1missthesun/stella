# Account, models and billing

The top bar's right Liquid Glass capsule (`shell/ShellTopBarFull.tsx`) holds two controls: the **AI** button, which picks both where Stella works and the model, and the account control (signed in: the ⚙ account menu; signed out: **Sign in** plus a **Settings** gear). On Windows and Linux the window controls follow the capsule; on macOS they sit at the far left. There is no separate "Where Stella works" or "Models" button any more.

## Sub-features

- `account-menu` (`shell/sidebar/ShellTopBarAccount.tsx`, items from `shell/topbar/use-settings-menu.tsx`): the trigger shows the gear and the account's nickname, else its name or email, else `Account`; while the session is paused its name adds "Signed out". Items: **Settings**, **Plan & usage** (not on a self-hosted server), **Theme**, **Stella on your phone** (where phone access exists; red hint dot after onboarding), **Connectors**, **What's new**, **Send feedback**, then **Sign in** (only while paused) and **Sign out** (opens the sign-out dialog). Signed out, the **Settings** gear (`shell/SettingsMenuButton.tsx`) has the same list without Plan & usage and Sign out.
- `ai-button` (`shell/GlobalModelsControl.tsx`): `work-models-button`, accessible name `AI, <model>, <place>` (for example `AI, Terra, Cloud`), showing a computer or cloud icon, the word AI and the model's brand badge; under 760 px wide it is icon-only. It opens the `models-popover` panel: **Where Stella works**, a divider, the model picker, and **Show in composer**.
- `execution-target` (`shell/GlobalExecutionTargetControl.tsx`, section `execution-target-section`): rows **This computer** (`execution-target-automatic`; "Automatic" on the website), **Cloud** (`execution-target-cloud`; "Sign in" note when signed out, which closes the panel and starts sign-in), other online computers and a selected offline computer (`execution-target-<deviceId>`, disabled with a note: Offline, Not enabled, Waiting for approval, Declined, Not ready), and **Enable a computer…** when one needs enabling (opens the connect dialog). The chosen row has a check. Choosing moves the conversation (its "brain") there and keeps the panel open; a failed move toasts "Stella couldn't move". While the chosen computer is away a note says where Stella works meanwhile. With cloud chat history off the section is hidden.
- `model-picker` (`settings/AgentModelPicker.tsx`, `settings/ProviderModelPanel.tsx`): tabs **Assistant**, **Image** and, when voice conversations are on, **Voice** (titles `Stella's main assistant`, `Image generation provider`, `Realtime voice provider`). Assistant lists collapsible provider groups in order Stella, Claude Code, ChatGPT, Gemini, xAI, Meta, OpenRouter, then the others (Anthropic, OpenAI, Google, Kimi, Z.AI, Cerebras, Vercel AI Gateway, OpenCode Zen, GitHub Copilot, Local). Each group offers **Sign in** / **Sign in with <provider>** or **Add key**; favourites pin to the top; **Search models…** and **Refresh model catalog**. The selected row carries **Reasoning effort** (Low to Max where supported). Starter accounts see a "Use your Claude, ChatGPT, or Gemini plan for $0 extra" lead. A pick that runs only here, or that the chosen place can't use, says so in a note.
- `show-in-composer`: the **Show in composer** switch (`work-models-pin-switch`) pins a `Model: <name>` chip in the composer.
- `live-model-lists`: each provider's own model list (OpenRouter, Vercel AI Gateway, OpenCode, Anthropic, OpenAI, Google, xAI, Cerebras) adds to the catalog snapshot, on this computer and for keys saved to the account. Every provider group accepts a typed model id ("Not listed? Type any … model id"); an uncatalogued model runs shaped like its nearest sibling. Account keys show **Account** and also work on the phone and in the cloud.
- `plan-usage` (`global/billing/PlanUsageDialog.tsx`): a dialog with tabs **Plan** (`BillingScreen.tsx`: plan, allowance bar, resets, upgrade or manage, which open Stripe checkout or the portal externally), **AI plans** (the same card as Settings › AI plans) and **Usage** (`ui/usage/`: spend by thread and call, timeline).
- `connectors-feedback`: **Connectors** is a popover of connected services; **Send feedback** and **What's new** are dialogs. Exact labels, gates and what each action changes (Connectors, Send feedback, Stella on your phone, sign out, delete, sessions, devices): [account actions](./account-actions.md).

## Driving it

Preconditions: an isolated test account (`session.ts start --account pro|plus|max`; `STELLA_VERIFY_METERED=1` for a metered paid plan, `STELLA_VERIFY_ALLOWANCE=spent|near` for budgets); never the developer's own credentials.

- **Account menu.** `$S elements --role button` to find the account trigger by its name, tap it, then `$S elements --role menuitem` (ids `settings-menu-<id>`).
- **Where.** `$S tap --key work-models-button`; tap `execution-target-cloud` (or a device row); reopen and require the check on that row and the button's name ending in `Cloud`. For placement claims also read the thread's `executor` and `runsOnDeviceId` ([cloud reference](../references/cloud.md)).
- **Model.** In the same panel, `$S tap --role tab --label Assistant`, pick a model row, reopen and require it selected and named in the button. `$S tap --role switch --label "Show in composer"`, then require the composer chip.
- **Plan.** Account menu › **Plan & usage**; tabs are `plan-usage-tab-plan|ai|usage`. With a spent allowance the limit state shows there and the plan items in the [bell](./notifications.md).
- **Live lists.** Save a provider key (Add key), require a model only that provider's list has, then type an uncatalogued id and send a turn with it.

## Gotchas

- Model lists are scoped by provider, plan and place; an absent model may be correctly filtered ("Not available on the <plan> plan", and "Model not available on your plan" in the bell).
- The button reads the Stella default as Terra on paid plans and DeepSeek otherwise; don't assert a fixed model name for "Stella".
- Billing and checkout are external side effects: never purchase, subscribe or submit payment without explicit authorization.
- BYOK cloud turns need dev; a Preview's gateway can't run them.
- A signed-out verifier proves menus and blocked states, not account mutations.
