# SHIELD design

How SHIELD should look, move and read, on the desktop and on the phone. Use it when building or changing any screen. When this file and the code disagree, fix one of them in the same change.

## Shared principles

- **Quiet by default, detail on demand.** The answer stays in view. Tool calls, thinking and logs fold away behind one click, and the user decides what to open.
- **Show that work is happening.** Live labels, token counts and progress replace spinners and silence. A status line says what the model is doing ("Reading 3 files", "Thinking · 1.2k tokens"), never a vague "working…".
- **Depth from surfaces, not lines.** Cards, chips and the composer are lifted with tonal fills and soft shadows. Avoid border lines between regions.
- **One accent, used for meaning.** Colour marks state (connected, running, needs you), not decoration.
- **Plain words.** Labels and notices say what happened and what to do next, in everyday language. No jargon or error codes in the main UI.
- **Calm motion.** Things move the way physical objects do: springs, no linear slides, no jank. Fades never bounce.
- **Both themes are first-class.** Every colour comes from a token that has a light and a dark value.

## Desktop app

The chat is modelled on Claude and Codex: a clean conversation with the agent's work folded in, not printed around it.

### Layout

- **Sidebar** (left): New session or New chat, Chat and Code views, Model library, Plugins, then projects with their sessions. Settings at the bottom.
- **Conversation** (centre): messages, then the composer as a floating card.
- **Team panel** (right, Code view): one row per agent with its role, status and step count. Pick one to watch it work.

### The turn

- **Work groups** (`src/components/chat/WorkGroup.tsx`): all of a turn's tool calls sit under one collapsible. Its header is a live label that changes with what is happening. Closed by default.
- **Live counts**: token counts animate while the model reads, thinks and writes (`AnimatedCount`, `ThinkingIndicator`, `WritingIndicator`). The context ring (`ContextRing`) moves during a reply.
- **Plan** (`PlanPanel`): a compact "Plan · 2 of 5 done" bar above the composer that opens into the steps.
- **Bars that ask** (`ToolPermissionBar`, `TurnAskBar`, `StuckBar`, `InterruptedBar`) sit just above the composer, with the action buttons on them, instead of opening dialogs.
- **Reply footer**: where the reply came from, speed, tokens, time and, for hosted models, cost. Small and muted.
- **Scrolling** follows the reply while it streams, and stops following the moment the user scrolls up.

### Composer

One floating card: the text box, then the model picker (`ComposerModelPicker`, the only model picker in the app), the Thinking menu and Send. Under it sit the permission mode (Ask or Auto), the project folder and the Team toggle.

### Tokens

Defined in `src/index.css` (Tailwind 4, `@theme inline`).

- **Colours**: neutral `oklch` greys. The dark theme has a slight cool tint (hue 250). `--signal` is the one accent, a blue (`oklch(0.55 0.17 250)`), with `--signal-soft` for fills.
- **Elevation**: `--elev-card` for cards and the composer, `--elev-pop` for menus and popovers.
- **Radius**: `--radius` is 0.625rem. The sm, md, lg and xl steps are derived from it.
- **Type**: Inter (variable, bundled) for the UI. Cascadia Mono, which ships with Windows 11, for numbers and specs such as sizes, VRAM and speeds (`--font-instrument`).

## Android app

Native Kotlin with Jetpack Compose and Material 3 Expressive, in `android/`. The full plan and the decisions behind it are in the Android plan doc. This section is the part that guides UI work.

### Look

- **Gemini-style, following the system theme.** Light is the reference design. Dark uses the same tokens.
- **No border lines.** Chips, the composer, cards and settings groups are lifted with tonal surfaces, soft shadows and a faint top highlight (`Modifier.lifted` in `ui/theme/Elevation.kt`).
- **A soft glow from the wallpaper colour** along the bottom edge (dynamic colour).
- **Blur behind what's in front**, as in Android's Expressive shade. While the drawer, a card (models, PCs), a menu, a sheet or a dialog is open, the screen under it goes soft, with a scrim at half Material's strength (`ui/theme/Backdrop.kt`). The drawer's blur follows the finger. Anything new that opens in front calls `BlurBehind()`.
- **The model picker is the screen title.** The SHIELD mark is our own shield shape.
- **Home**: a centred greeting, a connection chip, three suggestions and a large floating composer. Chats live in a drawer, or beside the conversation on big screens.

### Patterns

The designed patterns. Some are not built yet: the plan doc's tracker says which.

- **Model picker**: tapping the title opens a floating menu with the loaded model and the models on disk, each marked as fitting in the GPU or spilling to RAM, plus a Thinking setting. Switching loads the model on the PC and asks first.
- **"+" sheet**: large tonal tiles (Photos, Camera, Files), then a list: files on your PC, web search, tools and connectors.
- **Drawer**: full screen, with search and close at the top, recent chats, a round settings button at the bottom left and New chat at the bottom right.
- **Round buttons** (`RoundIconButton`): Settings in the drawer and Back in Settings are lifted circles in the card colour. Settings uses the home glow, a centred title and tonal icon badges.
- **Composer icons** are outlined and in `onSurfaceVariant`, so the approval mode sits as quietly as "+".
- **Notifications** carry the ongoing turn ("Sending…", "Writing a reply…"), the finished reply with a Reply action, and approvals with Allow and Deny.

### Big screens

A tablet or an open foldable is not a stretched phone (`ui/theme/Layout.kt` has the sizes).

- **From 840 dp wide** (Material's expanded width), the chat list stays out beside the conversation: the drawer's contents in a lifted panel in the drawer's tone, with no divider (`ui/home/SideRail.kt`). Its top button folds it to a strip on the `slide` spring, and Settings stays at the bottom left. New chat stays beside the message box, so there is only one. Below 840 dp the drawer works as on a phone.
- **A reading width.** The conversation, its cards and the composer grow to 720 dp at most and stay centred (`Modifier.reading()`). Anything new in the conversation column uses it.
- **Suggestions become tiles** when there is room: three lifted tiles in a row, each with a tonal icon badge.
- **Planned:** a context pane beside Code turns (the plan, each tool step, approvals) and a "Your PC" card (the model, whether it fits in VRAM, speed). The plan doc's tracker has them.

### Motion

Motion is a hard requirement: fluid, physical, and with no dropped frames at 120 Hz. Every movement is a damped spring, defined in `ui/theme/Motion.kt` (the model comes from Liquid Glass UI, MIT):

| Spring   | Use                                                            |
| -------- | -------------------------------------------------------------- |
| `press`  | a button swelling under the finger                             |
| `slide`  | something moving to a new place                                |
| `unfold` | a surface opening out of the control that opened it            |
| `rise`   | a pane coming into view, a little past its size, then settling |
| `part`   | a pill opening into a card while the rest makes room           |
| `meltIn` | quick return, no bounce                                        |
| `fade`   | opacity only, never bounces                                    |

The app's `MotionScheme` maps Material's default, fast and slow specs onto these, so stock M3 Expressive components move the same way as custom ones. Use shape morphs, predictive back and shared elements where Material offers them.

### Code on the phone

Code mode runs SHIELD Code sessions on the PC from the phone. The phone stays a thin client: the session, its folder, file tools, approvals and plan all live on the desktop.

- **Chat / Code switch**: a borderless lifted pill at the top of the drawer, its thumb sliding on the `slide` spring, shown only when the PC says it supports Code (`welcome.pc.code`). The choice is kept per PC.
- **Code drawer**: New session at the top, then sessions grouped by project, newest first, each with its folder name. With Share chats off on the PC, only sessions started from the phone are listed, and an empty list says so.
- **New session sheet**: your projects, recent session folders, then "Browse the PC…". The folder browser shows folder names only (never files), with the path, Up and "Use this folder". A folder outside every project becomes a new project on the desktop.
- **In a session**: a folder chip under the model title, a "What should SHIELD build?" greeting with the full path, the composer hint "Ask SHIELD to work here", and a collapsible read-only Plan card above the approval card. Tool steps, approvals and Stop are the same as in Chat. Editing the plan and Team stay on the desktop.

## Checking a change

- Look at it in both themes.
- On the desktop, check a long turn: the work group, the live label and scrolling while it streams.
- On the phone, check it on a 120 Hz device or emulator, and check the notification for anything that changes a turn.
- Screenshots for the README go in `docs/media/`, without personal chats, projects or memory in view.
