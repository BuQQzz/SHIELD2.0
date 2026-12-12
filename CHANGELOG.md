# Changelog

All notable changes to SHIELD will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.5.2] - 2026-12-12

Fixes for bugs found while recording the 0.5.1 videos.

### Fixed

- **Blank window at start-up.** SHIELD opened the Tailscale tray app when a status check failed or timed out, even with Tailscale connecting, and the network change blanked the window as it loaded. It now opens the tray only when Tailscale says it's idle and the tray isn't running, and the window loads again if a network change interrupts it.
- **Phone: a reply from the notification showed no answer.** After the connection had dropped in the background, the chat reread on reconnecting could replace the reply under way, so the answer went onto the previous one or never showed. The ongoing notification also moves on from "Sending…".
- **Phone: new chat did nothing while a reply was running**, so the next message went into the old chat. It now says why it waits.
- **New session in Code** starts at once in the open session's folder, with Team still on if it was, instead of opening a folder picker that was easy to miss.

## [0.5.1] - 2026-12-11

The hosted-model and agent work since 0.4.1, which 0.5.0 left out.

### Added

- **Parallel agents on hosted models.** A Team on a hosted model runs up to 4 agents at once (local models keep one at a time). Agents can leave notes for each other, the first agent to change a file holds it until its run ends, and permission prompts queue instead of failing.
- **Thinking menu** beside the model picker: Default, Instant, Low, Medium, High, Extra high and Max, kept per model. Local models go up to High.
- **Cost per reply and per chat** for hosted models, from the provider's prices.
- **Background commands for cloud models**, with a **Tasks running** list above the composer to see and stop what a command left running. The shell keeps its folder and variables between commands in a chat (Linux and macOS), and cloud models get a `bash` tool.
- **Pick a task back up.** After a turn that failed, came back empty or was cut off, "continue" carries on from the plan's next open step. After SHIELD closes mid-task, the chat offers **Continue on** the model it was using.
- **Ternary Bonsai 2.5 27B**, now the default Bonsai (same 6 GB footprint as Bonsai 2 27B, retrained for agent work).
- `npm run ci` runs the CI checks locally (lint, type check, tests, Prettier, build).

### Changed

- **Ask and Auto modes.** In Ask, SHIELD's own file tools and commands run without asking; deleting and connected services' actions still ask. Auto also runs connected services and asks only before deleting. On the phone, approvals now come for those same cases.
- **Long cloud runs** pause and ask (a repeated call, 60 calls with no file change, or an optional spend limit) instead of ending the turn. Cloud models get higher Team limits.
- **Hosted models get room to think:** at least 32,768 tokens per reply, capped by the provider's limit. The status line says what a hosted model is doing ("Sending to…", "Thinking · N tokens") instead of a false "frozen" warning.
- **Hosted models get native tool calls**, unless the provider lists what the model takes without tools.
- Memory goes only to hosted models held to zero retention, or that you share it with ("Share with this model").
- The model picker hides speech, image, video and embedding models.

### Fixed

- Busy or dropped providers (429, 5xx, lost connection) are retried, with the wait shown in the status line; Stop ends it.
- Garbled hosted tool calls (DeepSeek's DSML markup), calls reported as cut off when they were complete, calls a provider lost, and empty replies that ended a turn silently.
- A stopped turn no longer carries on into the next message.
- `write_file` creates a new file's folders first.
- A call to the shell by its server name (`terminal`) runs as `bash`.

## [0.5.0] - 2026-12-11

### Added

- **SHIELD for Android (preview)** (`android/`): a native app (Jetpack Compose, Material 3 Expressive, Android 16+) to chat with the model on your PC from your phone. It connects straight to the PC over home Wi-Fi or Tailscale; the model, tools, chats and files stay on the PC.
  - Pair by scanning a one-time QR code (valid 10 minutes). A paired phone can show a code to pair another device.
  - Live replies with Markdown, code, tables and charts; token speed under each reply.
  - Switch the PC's model, pick a chat's mode, and answer tool approvals (Allow once / Deny) from the phone.
  - Replies keep going in the background, with a notification when they finish. The notification shows the conversation and takes a reply; approvals have Allow once and Deny buttons.
  - Chats are saved on the phone, open offline, and catch up after a dropped connection.
  - Release APKs are signed with SHIELD's own key, so later versions install as updates.
- **Phone gateway on the desktop** (`electron/gateway/`): a WebSocket server (protocol v0, `protocol/`) that the app pairs with. Off until turned on in **Settings › Phone**, which shows the pairing code, the paired phones (each can be unpaired), and whether Tailscale is running. Each phone has its own key, and the PC proves itself to the phone before any message.

## [0.4.1] - 2026-11-15

### Fixed

- **Web search keeps working when DuckDuckGo blocks.** DuckDuckGo had started answering repeat searches with a bot check, so searches after the first failed. SHIELD now asks Exa's free keyless search instead, and reads a page through Exa when a site won't load it. Addresses on your PC or local network are never sent to Exa, and Settings › Web Search says when Exa is used.
- **Services with many tools fit the context window.** Notion offers 77 tools, about 60K tokens, which overflowed a 32K window on the first message. On a service's first connect, SHIELD now switches on only the tools that fit, reading tools first, and says so on the Plugins page. A request whose tools still take more than half the window gets a clear message instead of llama-server's raw error.
- **SHIELD never picks up an untested llama-server build on its own.** It uses `SHIELD_LLAMA_SERVER` or the runtime installed in Settings › Runtime; otherwise it asks you to install the runtime.

## [0.4.0] - 2026-11-14

### Added

- **Memory notes** (`src/config/memoryNotes.ts`, `electron/services/memory/memoryNotesStore.ts`): SHIELD keeps short notes about the user and about each project folder, and a new chat or code session starts with them.
  - Kept in SHIELD's data folder, never in the project. In the prompt they're framed as information, not instructions, and the section is read once per session, so the prompt cache holds.
  - The `remember` tool saves what the user asks to be kept; `search_memory` finds notes too.
  - What the user says about themselves (their name, "I prefer short answers", "from now on…", "always/never…") is saved with no model call, with an **Undo** above the input.
  - A long session's summary adds its lasting facts and decisions as project notes. Line numbers, the session's own folder and cut-off items are left out.
  - A new note that repeats an old one confirms it; a newer version replaces it, and the old one goes to the memory trash.
  - **Memory check:** notes that name a missing file, or that a summary says changed, are flagged. A line above the input asks about at most two per session, with Remove, Keep and Edit, and says why. Only the user removes notes.
  - **Settings › Memory** to see, add, edit and remove notes, and to restore them from the memory trash.

### Changed

- **Fewer slow re-reads in long sessions:**
  - Between 60% and 70% of the window, clearing runs only when it frees at least 5% of it.
  - Thinking sent back within a request stays as it was sent until the history is cleared or summarised.
  - In the growing-project test, reading per request fell from 9.4–11.8 s to 6.9 s.
- **Settings › Runtime** names `prism-b12128` as the tested llama-server build.
- **Qwen3.5 9B removed from the model list.** With native calls it made no bad calls, but it failed the script and bug-fix tasks that Bonsai 2 27B passes.

### Fixed

- A tool call that ends right after its arguments, with no closing tags, is closed and run instead of read as cut off.
- `<function=NAME>{json}</function>` calls are read, and count as cut off when the JSON stops partway.
- The Settings dialog no longer scrolls sideways.

## [0.3.0] - 2026-11-12

### Added

- **Connectors** on the Plugins page (`src/config/connectors.ts`, `electron/services/connectors/`):
  - One-click services: Notion, Linear, Jira & Confluence, Asana, Sentry, Zapier, Hugging Face and Context7. SHIELD registers itself (dynamic client registration), and the user signs in in the browser. GitHub connects with a token.
  - Any MCP server by address (token or browser sign-in) or by a local command.
  - Tools reach the model as native calls named `<id>__<tool>`, in chats and Code sessions, with per-tool switches and the context cost per service.
  - Sign-ins and tokens are encrypted with the system key store, never written in plain text. Read-only hints are trusted only from listed services.
- **Linux AppImage**: `npm run build:linux`. The runtime installer already had Linux builds.
- **Explaining prompts**:
  - Permission prompts say when a call leaves the project, needs admin rights, or deletes a folder that isn't throwaway.
  - A denied call tells the model which warning the user saw.
- **SHIELD opens pages the model wrote** and reports their script errors. Work is checked with throwaway data, not the user's files.
- **Big code reads come as an outline plus a part.** Code sessions list the folder's files in the prompt.
- **Native tool calls for team agents**, and agents report with only their HANDOFF fields.
- **The model gets its own thinking back within a request.**
- **Bonsai 2 27B**: 32K context on 8 GB, with a run reminder and a larger thinking budget.
- **Qwen3.8 27B on 8 GB GPUs**, with a caution label.
- **LFM3 1.7B** as a small chat model.

### Changed

- **Lighter design**: depth from surfaces and shadows instead of lines.
- **The Plugins page leads with services.** The filesystem tool list is folded behind "Choose tools".
- **Summaries** keep the user's requests, offered ideas and project facts. The summary note is asked for without thinking.
- **Stale-read clearing** counts `sed`, `awk`, `cat` and `tail` reads, and clears first when the window fills.

### Fixed

- **Fewer slow full re-reads in long sessions:**
  - The summary note reuses the chat's prompt cache.
  - Results that were already cleared are not cleared again.
- **Edits match more reliably:**
  - across `""` for `"""` and inner space runs;
  - when they miss only on blank lines;
  - when an edit arrives in two halves.
- **Delete warnings:**
  - no warning for a folder made during the current request or one that does not exist;
  - no red warning for the model's own test folders.
- **Admin-rights warning** only where `sudo` runs, not where it is named.
- **Read-only shell checks:**
  - commands with backslashes are read as `sh` reads them;
  - files inside the project may be named by full path.
- **Head+tail reads** get an honest message, and thought sets keep the newest thoughts.

## [0.2.0] - 2026-11-04

### Added

- **Runtime installer**: Settings › Runtime installs PrismML's llama.cpp build (CUDA 13, CUDA 12.4, Vulkan or CPU, picked from the driver), checks its SHA-256, test-runs it before activating and keeps the previous build for a rollback
- **Agent harness** (since 0.1.5): a Code view for project folders, a terminal tool (`run_command`), Team mode with sub-agents, memory and projects with `AGENTS.md`, Plan mode, context summaries, a progress check instead of a fixed round cap, a thinking-loop guard and a stuck bar (Nudge, Skip step, Restart and retry)
- **Native tool calls** on llama-server for models that support them: calls are held to each tool's JSON schema
- **Edit safety**: an ambiguous `edit_file` is sent back unrun, and a missed edit shows the file's closest lines

- **Remote providers**: run the harness on a hosted model with your own API key (Settings > Providers), Experiential Labs first, any OpenAI-compatible API supported
  - Keys are encrypted with the system credential store and never leave the main process
  - Zero data retention is required by default for Experiential: each request asks for it and a reply the gateway does not confirm is thrown away
  - A Cloud section in the model picker; a provider's models are fetched only when the picker or Settings is opened, never at startup
  - Each hosted reply shows who served it and whether that route reported zero retention
  - A model's context window is read from the provider's catalog (its input limit) when it loads
- **DeepSeek tool-call markup**: a hosted DeepSeek model's native `<｜｜DSML｜｜ invoke ...>` calls are read as SHIELD's calls (`src/handlers/dsml.ts`)
- **Per-model zero-data-retention opt-out**: a hosted model the provider reports no zero-retention route for can be allowed on its own — an Allow switch on its row in the model picker, remembered per model, with its replies marked "keeps data". The rest of the provider's models still require zero retention.
- **Model-switch caution and handoff**: picking a different model in a chat that already has messages offers a fresh session opened with a short briefing the parting model writes (goal, what is done, what is decided, what is open, what to avoid); a mechanical briefing stands in if the model cannot. "Switch anyway" keeps the chat and its history.

### Changed

- **One engine**: every local model runs on `llama-server`; the in-process node-llama-cpp engine is removed (speculative drafting with ngram is always on)
- **Simpler UI**: the composer's picker is the only model picker; tags and templates are removed
- A hosted model's chat title falls back to the start of the message when a thinking model returns none, and its speed is timed over the whole reply
- Message text is no longer logged for hosted models
- The model list is one component shared by the sidebar picker and the new picker in the composer, next to the Team toggle

### Fixed

- **Hosted model tool calls**: the other shapes a hosted model writes are read instead of leaking into the chat as text — the DSML two-part form (server in `invoke`, tool in a value-less parameter), the tool as an attribute (`<tool_call name="write_file">`), `</arguments>` or `</tool_call>` written where `</tool>` belongs, and `<tool>` tags left out entirely (`src/handlers/toolCallParsing.ts`, `normaliseCallMarkup`). A stray trailing `</tool_call>` is no longer shown either (`ef4d086`).

## [0.1.5] - 2026-02-16

### Added

- **Hybrid MCP Tool Parsing**: Added dual parser support for OpenAI-style `tool_calls` and XML `tool_call` formats
  - New normalized parser module at `src/handlers/toolCallParsing.ts`
  - Added shorthand XML support for calls like `<write_file path="...">...</write_file>`
  - Added parser regression tests for XML, OpenAI, shorthand XML, and path normalization
- **MCP Refusal Retry Policy**: Added strict one-shot retry flow for tool-intent prompts
  - Detects common refusal language and retries with MCP-only output constraints
  - Added first-attempt MCP forcing for clear file-operation intents
- **MCP Tool Access Controls**: Added per-tool allowlist settings and runtime enforcement
  - New `allowedTools` settings field and validation
  - Settings UI now supports per-tool enable/disable and max tool calls per turn
- **Qwen3 Catalog Expansion**: Added Qwen3 and Qwen3.5 entries to model catalog for download flow

### Changed

- **MCP Behavior**: MCP now auto-initializes and is treated as always-on in runtime prompt composition
- **MCP Header Status**: Converted to read-only readiness indicator instead of toggle UX
- **MCP Execution Loop**: Improved batching and safety with configurable per-turn cap
- **Download Responsiveness**: Reduced download UI sluggishness with progress emit throttling and lower parallel download concurrency

### Fixed

- **Tool Calls Not Executing**: Fixed non-canonical XML tool calls being displayed but not executed
- **Desktop Path Failures**: Normalized `C:\Users\Public\Desktop` and `C:\Users\Public\Documents` paths to home-scoped allowed paths
- **Refusal-on-File-Intent**: Improved detection of "cannot access your computer" style responses so MCP retry path triggers correctly
- **Runtime Crash**: Fixed `ReferenceError: Cannot access 'settings' before initialization` in message handler

### Testing

- Added/updated targeted MCP parser and message-handler tests
- Hybrid user-flow smoke tests pass (model picker, download start/cancel, MCP init/list/call)

## [0.1.4] - 2026-01-31

### Added

- **Speculative Decoding**: New InputLookupTokenPredictor for faster inference
  - 20-50% speedup for code completion and summarization tasks
  - Uses pattern matching on input text (no additional model required)
  - Toggle in Settings → Model Settings → Advanced
  - Zero memory overhead compared to draft model approaches

- **Model-Specific System Prompts**: Intelligent prompt composition based on model capabilities
  - Automatic model family detection (Llama, Qwen, Mistral, Phi, Gemma, DeepSeek)
  - Capability-based prompt modules (tool calling, web search, reasoning, code generation)
  - ReAct-style prompts for better tool calling and reasoning
  - Chain-of-thought prompts for complex reasoning tasks
  - Optimized prompts for each model family's strengths

### Changed

- **node-llama-cpp**: Updated from 3.14.2 to 3.15.1
  - Includes llama.cpp b7836 with hundreds of optimizations
  - Better KV cache management and memory efficiency
  - Improved context handling and batch processing
- **Electron**: Updated from 39.0.0 to 40.1.0
  - Chromium 144 (latest stable)
  - Node.js 24.11.1 with performance improvements
  - V8 14.4 JavaScript engine
  - Enhanced security and stability
- **Vite**: Updated from 7.1.12 to 7.3.1
  - Faster dev server startup
  - Improved HMR performance
  - Better build optimization

### Performance

- Faster LLM inference through llama.cpp optimizations
- Speculative decoding provides additional speedup for appropriate tasks
- Improved dev experience with faster Vite builds

## [0.1.3] - 2025-12-13

### Added

- **Gated Model Detection**: Properly identified all 7 gated models requiring HuggingFace authentication
- **Smart Download Buttons**: Disabled state for gated models without authentication token
- **Download Protection**: Triple-layer protection prevents re-downloading installed models
- **Enhanced Progress Display**: Improved visibility with better contrast, borders, and spacing

### Fixed

- **401 Unauthorized Errors**: Gated models (Gemma 2 9B, Phi-3 14B, Mistral 7B, Mistral Large 2, DeepSeek Coder) now properly flagged
- **Download Progress Visibility**: Progress bars now clearly visible with enhanced styling
- **Re-download Prevention**: Downloaded models show "Downloaded" status and cannot be re-downloaded
- **Button States**: Download buttons disabled for gated models without HuggingFace token
- **Download Stuck at 0%**: Fixed IPC communication - mainWindow reference now properly set for progress events
- **Download Completion State**: UI now correctly updates to "Downloaded" when download finishes
- **Model Delete Errors**: Fixed "undefined" error when deleting models - proper error messages now shown
- **Model Detection**: Fixed filename pattern matching to correctly detect installed models (node-llama-cpp format)
- **Installed Models List**: IPC handler now returns model IDs instead of filenames for proper catalog matching
- **Model Loading ENOENT**: Fixed useInstalledModels hook to properly map model IDs to catalog entries with correct URIs

### Changed

- Added `requiresAuth: true` flag to 5 additional gated models
- ModelCard component now accepts `hasHfToken` prop for conditional button states
- DownloadProgressBar enhanced with background panel, better spacing, and bolder text
- Download percentage now shows 1 decimal place precision (e.g., 45.7%)
- useModelDownload hook validates model state before initiating download
- Simplified progress display to show only downloaded/total GB (removed speed/ETA for reliability)

## [0.1.2] - 2025-12-12

### Fixed

- **Critical**: Model selector now always visible even when no models installed
- Users can now access "Browse & Download Models" button in fresh installations
- Model selector shows helpful message when no models are installed

### Changed

- Model selector button text changes to "Download Models" when no models are installed
- Removed condition preventing model selector from displaying with empty model list

## [0.1.1] - 2025-12-12

### Fixed

- **Critical**: Fixed IPC handler registration timing - handlers now register before window creation
- **Critical**: Fixed LLM not responding in production builds - responses now display correctly
- **Critical**: Fixed streaming tokens not flowing in production - real-time streaming now works
- **UI**: Fixed logo paths for production builds - logos now display correctly
- **Web Search**: Increased page content limit from 1500 to 3000 characters for better context

### Changed

- IPC handlers now use getter function for mainWindow reference to enable proper token streaming
- Logo assets moved to extraResources and unpacked from ASAR for file:// protocol access
- Response handling uses returned content as fallback when streaming doesn't work

## [0.1.0] - 2025-12-12

### Changed

- **Rebranding** - Simplified name from "SHIELD 2.0" to "SHIELD"
  - Updated all UI references (splash screen, window title, help page)
  - Replaced icon placeholders with actual logo images (SHIELD.png)
  - Increased logo sizes for better visibility
  - Updated build configuration (productName, appId)
  - Removed redundant text labels (logo contains "SHIELD" text)

### Removed

- **Telemetry & Analytics** - Completely removed to reinforce privacy-first philosophy
  - Removed telemetry and analytics toggle switches from Privacy Settings
  - Removed associated handler functions and type definitions
  - Updated privacy messaging to explicitly state: "Zero telemetry, zero tracking, zero data collection"
  - Privacy is now built-in by design, not by configuration
  - No user data ever leaves the device

### Added

- **Comprehensive MCP Testing Suite** - Full validation of Model Context Protocol integration
  - Automated unit tests: 27/27 passing (100% pass rate)
  - MCP-specific tests: 8/8 passing (path validation, security restrictions)
  - Integration tests: All IPC handlers and frontend hooks verified
  - Security validation: Documents/Desktop allowed, system paths blocked
  - Playwright test scripts for UI automation (`scripts/full-suite-test.js`)
  - Manual testing guide for user verification
  - All tests documented in `docs/testing/` directory

### Changed

- **Security Updates** - Updated dependencies to fix vulnerabilities
  - Updated `micromatch` to 4.0.8 (from 4.0.7) - fixes CVE-2024-4067
  - Updated `path-to-regexp` to 8.2.0 (from 6.3.0) - fixes CVE-2024-45296
  - All dependencies now secure with zero vulnerabilities

### Added

- **Windows Build System** - Distributable Windows installers via electron-builder
  - NSIS installer with custom options (install location, shortcuts)
  - Portable executable option for no-install usage
  - Auto-update support via GitHub Releases (electron-updater)
  - Custom application icons integrated
  - Build commands: `npm run build:win:installer`, `npm run build:win:portable`
  - Output: ~310 MB installer (models downloaded separately via in-app manager)
  - Comprehensive documentation at `docs/WINDOWS_BUILD.md`
  - PR #38

- **Splash Screen** - Professional loading experience during app initialization
  - Dark monochromatic gradient (#0a0a0a to #1a1a1a) matching app design system
  - Dynamic status updates (Initializing, Loading settings, Setting up services, Loading AI model)
  - Smooth 200ms transition from splash to main window
  - 2s initialization delay hides startup clutter
  - Users see clean, ready-to-use UI instead of loading messages
  - PR #36

- **Thinking Animation UI** for chain-of-thought transparency
  - Collapsible indicator shows AI's reasoning process (like ChatGPT/Claude)
  - Animated brain icon with pulse effect during streaming
  - Three-dot loading animation while thinking
  - Expand/collapse functionality for viewing reasoning
  - Automatically detects and parses multiple XML thinking formats:
    - `<analysis>...</analysis>`
    - `<thinking>...</thinking>`
    - `<thought>...</thought>`
    - `<chain_of_thought>...</chain_of_thought>`
    - Complex nested format `<start><analysis>...<end>` (GPT OSS 20B)
  - Extracts thinking from response and displays separately
  - Cleans XML wrapper tags from visible output
  - Default collapsed state - users can expand to see reasoning
  - Persists thinking in conversation history
  - Works with models that output chain-of-thought analysis
  - Improves transparency into AI decision-making
  - See [Thinking Animation Guide](./docs/archive/features/THINKING_ANIMATION.md)

- **GPU Layer Offloading** for running large models on limited hardware
  - Enables 32B+ models on GPUs with 12GB VRAM or less
  - Automatic hybrid CPU+GPU inference using llama.cpp's layer splitting
  - `gpuLayers: "auto"` parameter intelligently distributes layers between VRAM and RAM
  - Warning system notifies users when offloading occurs
  - Performance trade-off: slower than full VRAM but enables model access
  - Comprehensive documentation at `docs/features/GPU_LAYER_OFFLOADING.md`
  - Technical details:
    - llama.cpp splits model into layers
    - Loads as many layers as possible into VRAM (fast)
    - Automatically offloads remaining layers to system RAM (slower)
    - No user configuration needed - works automatically
  - Example: Qwen 2.5 Coder 32B (18GB) on RTX 3060 (12GB VRAM)
    - ~25 layers in VRAM, ~8 layers in RAM
    - Achieves ~8-12 tokens/s (vs impossible without offloading)
  - Based on research from llama.cpp and node-llama-cpp documentation
  - See [GPU Layer Offloading Guide](./docs/archive/features/GPU_LAYER_OFFLOADING.md)

### Changed

- **Phase 5: UI Minimalism - Enhanced Density & Simplicity** (November 16, 2025)
  - **Settings Dialog Condensed**: Merged 4 tabs into 2 ("Configure" and "Help")
    - All settings organized in single scrollable view with clear sections
    - Reduced visual clutter while maintaining full functionality
    - Smaller spacing between sections (4px → 3px)
  - **Conversation List Simplified**: More compact, minimal metadata display
    - Reduced padding (12px → 8px) for tighter conversation list
    - Timestamps and message count now hidden by default, visible on hover
    - Shorter message count label ("messages" → "msg")
    - Tag spacing reduced (6px → 4px)
  - **Chat Message Density Increased**: More messages visible per screen
    - Message padding reduced (16px → 12px)
    - Avatar size reduced (32px → 28px) with smaller icons (16px → 14px)
    - Maintains readability while fitting 20% more content
  - **MCP Status Minimized**: Icon-only display for cleaner header
    - Removed text labels from all states (Off/Ready/Limited/Error)
    - Full information available in tooltips
    - Reduced horizontal padding for compact display
  - **Thinking Indicator Compacted**: Smaller, less intrusive reasoning display
    - Header padding reduced (12px/8px → 10px/6px)
    - Text size reduced (14px → 12px)
    - Icon size reduced (16px → 14px)
    - Label shortened ("AI Reasoning" → "Reasoning")
    - Smaller loading dots (6px → 4px)
    - Content text size reduced (14px → 12px)
  - **Result**: Cleaner, more spacious interface with 15-20% more content visible
  - **Maintained**: Full functionality, accessibility, and usability
  - All 27 tests passing, zero lint errors, successful build

- **Codebase Cleanup** - Removed verbose debug logging for production readiness
  - Cleaned `messageHandler.ts`: Removed query enhancement, prompt preview, truncation check logs
  - Cleaned `queryEnhancer.ts`: Removed verbose enhancement process logs
  - Cleaned `useLlama.ts`: Removed initialization, model loading, system prompt debug logs
  - Cleaned `LlamaService.ts`: Removed model path, context size fallback logs
  - Cleaned `useInstalledModels.ts`: Removed file matching and model discovery logs
  - Kept essential error logging (console.error, console.warn for issues)
  - All files pass linter with zero warnings
  - Production-ready logging that focuses on errors and important warnings only

- **Model Capabilities System** for dynamic feature management
  - Automatically enables/disables features based on model specifications
  - Capability detection: toolCalling, complexReasoning, webSearch, structuredOutput
  - Visual warnings when using features model doesn't support well
  - MCP shows "Limited" state for models without native tool calling
  - Yellow warning boxes in settings explaining limitations
  - Tooltips with helpful guidance on when to switch models
  - Smart feature recommendations based on model strengths
  - Files created:
    - `src/hooks/useModelCapabilities.ts` (93 lines) - Capability checking hook
    - `docs/features/MODEL_CAPABILITIES.md` - Complete documentation
  - Updated files:
    - `src/config/models.ts` - Added ModelCapabilities interface and metadata for all models
    - `src/components/chat/MCPStatus.tsx` - Shows warnings for incompatible models
    - `src/components/settings/MCPSettings.tsx` - Warning box for model limitations
    - `src/components/chat/ModelSelector.tsx` - Added capabilities field
    - `src/App.tsx` - Pass current model to settings dialog

- **MCP (Model Context Protocol) Integration** for secure filesystem operations
  - XML-based tool calling format for AI-to-system communication
  - Requires models trained on function calling (e.g., Llama 3.3 70B, Qwen 2.5 Coder 32B)
  - Model Capabilities System shows warnings for models without native tool calling
  - Supports filenames with spaces (e.g., "hello friend.txt")
  - Permission dialog for explicit user approval of all operations
  - Security-first approach with path restrictions
  - Only Desktop and Documents directories allowed by default
  - Tilde path expansion (~) for cross-platform compatibility
  - Official @modelcontextprotocol/server-filesystem v2025.8.21 integration
  - Operations supported: read_file, write_file, list_directory
  - XML tool call format:
    ```xml
    <tool_call>
    <server>filesystem</server>
    <tool>write_file</tool>
    <arguments>{"path": "C:\\Users\\...\\file.txt", "content": "..."}</arguments>
    </tool_call>
    ```
  - **Unified Toggle UX** - One-click enable/disable from main UI or settings
  - **Header Button** - Quick access MCP toggle in chat header (top-right)
  - **Settings Panel** - Full control in settings with helpful tips
  - **Auto-sync** - Both UI locations stay perfectly synchronized
  - **Auto-initialization** - Enabling automatically initializes MCP service
  - **Persistent settings** - All MCP settings save across app restarts
  - **Status indicators** - Clear visual feedback (Off/Initializing/Ready/Limited/Error)
  - **Enhanced System Prompt** - Strongly directive prompting with examples
  - **Critical Bug Fix** - setSystemPrompt() now applies immediately while preserving chat history
  - Comprehensive error handling with user-friendly messages
  - Audit logging for all file operations
  - Files created:
    - `src/components/chat/MCPStatus.tsx` - Clickable status toggle button
    - `src/components/settings/MCPSettings.tsx` - Settings panel with capability warnings
    - `electron/services/MCPService.ts` (284 lines) - MCP server lifecycle management
    - `electron/services/MCPServerConfig.ts` (105 lines) - Security configuration
    - `docs/features/MCP_INTEGRATION.md` - Integration documentation
    - `docs/features/MCP_TESTING_GUIDE.md` - Manual testing guide
- **Context-aware query enhancement for web search** to prevent hallucination on follow-up questions
  - Intelligent detection of vague queries that need context enrichment
  - Automatic extraction of topics from recent conversation (last 4 messages)
  - Enhanced queries include relevant entities and keywords
  - Example: "their positions" → "NYC mayoral election Mamdani Cuomo their positions"
  - Prevents irrelevant search results (e.g., football positions when asking about candidates)
  - Only enhances short (<100 chars) vague queries to preserve user intent
  - Transparent logging shows original vs enhanced queries
  - New utility: `src/utils/queryEnhancer.ts` (143 lines)
  - Updated: `src/handlers/messageHandler.ts` to integrate enhancement
- **Improved vague follow-up detection** for smarter web search filtering
  - More specific pattern matching to reduce false positives
  - "check/look" now requires "again/once more" to be considered vague
  - Vague references must be standalone (e.g., "what about that?" not "what about X?")
  - Conjunctions and yes/no responses must be standalone to be filtered
  - Fixes issue where legitimate queries were incorrectly skipped
  - Updated: `src/handlers/webSearchHelper.ts` with refined patterns
- **Code organization improvements** for maintainability
  - Extracted web search logic into `src/handlers/webSearchHelper.ts` (180 lines)
  - Created reusable UI components in `src/components/settings/HelpComponents.tsx` (91 lines)
  - Extracted title generation into `src/services/titleGenerator.ts` (60 lines)
  - Refactored App.tsx from 308 → 199 lines (extracted to custom hooks)
  - Refactored messageHandler.ts from 378 → 262 lines (extracted web search helper)
  - Refactored HelpSettings.tsx from 353 → 289 lines (extracted UI components)
  - Refactored LlamaService.ts from 308 → 247 lines (extracted title generator)
  - Created `useAppHandlers.ts` (210 lines) for message/conversation handlers
  - Created `useModelLoader.ts` (67 lines) for model initialization logic
  - All source files now comply with <300 line limit
- **Performance optimizations** for faster load times and better runtime performance
  - Lazy loading system for heavy components (react-markdown, syntax highlighting)
  - Code splitting with manual chunk configuration for vendor libraries
  - React.memo optimizations for ChatMessage, MessageContent, ConversationList
  - useCallback optimizations for event handlers in App.tsx
  - Bundle size reduced by 82% (1,327 KB → 244 KB main bundle)
  - Initial transfer reduced by 65% (440 KB → 155 KB gzipped)
  - Lazy-loaded components:
    - SettingsDialog (32.33 KB) - loaded only when settings opened
    - TemplateSelector (9.29 KB) - loaded when selecting templates
    - CodeBlock (13.36 KB) - loaded when code blocks appear
    - MessageContent (779.48 KB) - defers markdown rendering
  - Manual vendor chunk splitting:
    - react-vendor (11.79 KB) - React core
    - ui-vendor (202.31 KB) - Framer Motion + Radix UI
    - utils-vendor (33.94 KB) - Zustand, date-fns, utilities
    - markdown-vendor (779.48 KB) - react-markdown + syntax highlighting (lazy)
  - Bundle visualization with rollup-plugin-visualizer (dist/stats.html)
  - ESBuild minification for faster builds (replaced Terser)
  - Memoized components prevent unnecessary re-renders
  - Stable function references with useCallback
  - Performance documentation in docs/PERFORMANCE.md
- **CI/CD pipeline fixes and code organization improvements**
  - Added missing TypeScript type definitions for setSystemPrompt and getSystemPrompt in LlamaAPI interface
  - Fixed type errors in src/hooks/useLlama.ts (lines 237, 253)
  - Resolved code formatting violations in 7 files
  - Refactored App.tsx from 416 lines to 288 lines (under 300-line project limit)
  - Extracted message handlers into src/handlers/editMessageHandler.ts (145 lines)
  - Created src/handlers/templateHandler.ts for template selection logic (32 lines)
  - Moved keyboard shortcuts to src/config/shortcuts.ts (48 lines)
  - GitHub Actions CI/CD pipeline now passing all checks
  - Improved code maintainability and adherence to project guidelines
- **Chat templates system** for quick-start conversations with pre-configured settings
  - 8 predefined templates with optimized configurations
  - General Assistant - balanced AI for everyday questions
  - Code Reviewer - expert code analysis and suggestions
  - Creative Writer - imaginative storytelling and content
  - Technical Expert - in-depth technical explanations
  - Learning Tutor - patient teaching with clear examples
  - Brainstorm Partner - idea generation and exploration
  - Writing Editor - improve clarity, grammar, and style
  - Research Assistant - organized information gathering
  - Each template includes custom system prompt, model settings, and starter prompts
  - Visual template selector modal with grid layout
  - Sparkles button in sidebar for quick access
  - Templates automatically configure temperature, max tokens, and other parameters
  - Icon-based visual identification for each template
  - Example prompts shown for each template
- **Message regeneration for alternative responses** for exploring different AI outputs
  - Regenerate button appears on hover for assistant messages
  - Re-runs inference with same user prompt
  - Removes old response and everything after it
  - Generates fresh response with new UUID
  - Applies current model settings to regenerated response
  - Updates conversation history automatically
  - Useful for getting different perspectives or better answers
- **Message editing with automatic regeneration** for conversation refinement
  - Edit button appears on hover for user messages
  - Inline textarea editor with save/cancel buttons
  - Keyboard shortcuts: Enter to save, Escape to cancel, Shift+Enter for newlines
  - Automatic conversation trimming to edited point
  - Regenerates AI response from edited message
  - Updates chat history via setChatHistory
  - "Save & Regenerate" button makes action clear
  - Preserves message timestamps and IDs
  - Applies current model settings to regenerated response
- **System prompt customization** for AI personality control
  - Custom system prompt field in System settings tab
  - Apply button with loading and success states
  - Real-time updates to active LlamaChatSession
  - System prompt persists across conversations
  - Default: "You are a helpful AI assistant."
  - Enables custom AI personalities (technical expert, creative writer, etc.)
  - Backend infrastructure: LlamaService methods (setSystemPrompt, getSystemPrompt, applySystemPrompt)
  - IPC handlers for secure main ↔ renderer communication
  - Preload API exposure via contextBridge
  - React hooks integration (useLlama)
- **Settings persistence system** for data portability and backup
  - SettingsStorageService for file-based settings management
  - Settings stored in JSON format in userData directory
  - Export settings to user-selected location with metadata
  - Import settings from exported JSON files with validation
  - Reset to defaults with confirmation dialog
  - Settings automatically merge with new defaults on updates (future-proof)
  - Export/Import/Reset UI in Privacy settings tab
  - Settings persist across app restarts
  - Type-safe validation for imported settings
- **Conversation tagging system** for organization
  - Add custom tags to conversations via ChatHeader dropdown menu
  - Tag component with remove functionality and animations
  - Tags displayed in conversation list for quick visual identification
  - Compact variant for space-efficient display in sidebar
  - Tag management UI with sub-menu for adding/removing tags
  - Tags persist with conversation data
  - Prevents duplicate tags with validation
  - Future: Tag-based filtering in search
- **Built-in Help & About page** for self-contained documentation
  - Comprehensive HelpSettings component explaining all features
  - App overview highlighting privacy-first, offline-first approach
  - Core features guide (conversation management, tags, export/import, dark mode)
  - Keyboard shortcuts reference (Ctrl+N, Ctrl+K, Ctrl+,, Escape)
  - Model settings explanations (temperature, max tokens, top-p, top-k, repeat penalty)
  - Privacy & data information (local processing, no telemetry, complete control)
  - Getting started guide for new users
  - Version information display
  - Integrated as 4th tab in settings dialog (Model | System | Privacy | Help)
  - No external links - completely self-contained for offline use
- **Conversation export/import system** for data portability
  - Export conversations as JSON (full data with metadata)
  - Export conversations as Markdown (human-readable format with emojis)
  - Import conversations from JSON files with validation
  - Native Electron file dialogs for save/open operations
  - Automatic filename generation from conversation titles
  - Validation checks for imported data structure
  - Export includes metadata (exportedAt timestamp, version)
  - Markdown format includes formatted headers, timestamps, and user/assistant emojis
- **Per-conversation dropdown menu** for contextual actions
  - Import conversation option (always available)
  - Export as JSON (when conversation active)
  - Export as Markdown (when conversation active)
  - Clear History option (with destructive styling)
  - Moved from sidebar to 3-dot menu in ChatHeader for cleaner UI
- **Inter font integration** for professional typography
  - Variable font supporting weights 100-900
  - Single file for all font weights (InterVariable.ttf)
  - Italic variant included (InterVariable-Italic.ttf)
  - SIL Open Font License 1.1
  - Optimized for UI/screen readability
- **Dark mode support** with theme provider
  - Light, dark, and system theme options
  - Persistent theme selection
  - Smooth theme transitions
  - System preference detection
- **Keyboard shortcuts** for power users
  - Ctrl+N: New conversation
  - Ctrl+K: Focus search
  - Ctrl+,: Open settings
  - Escape: Clear search/close dialogs
- **Conversation management system** with complete persistence
  - File-based storage in Electron userData directory
  - Automatic conversation saving after each message exchange
  - Real-time search and filtering of conversations
  - Conversation metadata (title, preview, message count, timestamps)
  - Create, load, delete, and search operations via IPC
  - date-fns integration for friendly relative timestamps
- **Automatic conversation titling** using LLM
  - Generates concise, descriptive titles from first user message
  - Low temperature (0.3) for focused title generation
  - Maximum 6 words for clean UI presentation
  - Fallback to "New Chat" if generation fails
  - Similar to Claude and ChatGPT's automatic naming
- **Conversation context restoration** for LLM memory
  - Persists chat history across conversation switches
  - Converts ChatMessage format to llama.cpp ChatHistoryItem format
  - Automatically restores context when loading conversations
  - Clears history when creating new conversations
- **Inline delete confirmation** for conversations
  - Animated confirmation UI within conversation card
  - "Delete" and "Cancel" buttons with smooth transitions
  - Replaces intrusive browser confirm dialog
  - Keeps users in flow without window pop-ups
- **Auto-focus chat input** for improved UX
  - Automatically focuses input on component mount
  - Re-focuses after sending messages
  - Focuses when generation completes
  - Ensures cursor is always visible and ready
- **Markdown rendering** with GitHub Flavored Markdown support (react-markdown + remark-gfm)
  - Enhanced heading styles (H1-H6) with larger, bolder typography
  - Bold and italic text formatting
  - Code blocks with syntax highlighting (react-syntax-highlighter)
  - Inline code with styled backticks
  - Tables, lists, blockquotes, and links support
  - OneDark theme for code syntax highlighting
- **Copy message functionality** with visual feedback
  - Copy button appears on message hover
  - Check icon confirmation for 2 seconds after copy
  - Clipboard API integration
- **Model loading progress indicator**
  - Dynamic status messages showing model name
  - Loading spinner with clear feedback
- **Stop/cancel generation button**
  - AbortController integration for clean cancellation
  - Silent error handling for user-initiated stops
  - Partial response preservation on abort
- **Collapsible sidebar** with icon-only minimal view
  - Smooth 260px ↔ 64px width transitions
  - PanelLeft/PanelRight toggle icons
  - Icon-only mode with New Chat, Clear History, Settings buttons
- **Borderless design system** with shadow-based depth
  - Consistent `0 1px 3px rgba(0, 0, 0, 0.12)` shadow styling
  - Removed all borders throughout UI
  - Native button elements for consistency
- **Framer Motion animations** throughout application
  - Message fade-in and slide-up animations
  - Streaming cursor with pulsing animation
  - Sidebar slide transitions
  - Button hover and tap effects

### Fixed

- **Vague follow-up detection too aggressive** - blocking legitimate web search queries
  - Pattern `/^(check|look|verify|confirm)` matched "look" in "look at their positions"
  - Now requires explicit re-check keywords: "check/look **again**" to be considered vague
  - Prevents false positives where users ask substantive questions with common verbs
  - Example fixed: "lets look at their positions" now correctly triggers web search
- **Web search hallucination on follow-up questions** with pronouns/references
  - Queries like "their positions" sent without conversation context
  - AI received generic search results (e.g., football positions instead of political positions)
  - Now enriches queries automatically with conversation context
  - Example: Question about NYC mayoral candidates → "their positions" enhanced with "NYC mayoral election Mamdani Cuomo"
  - Result: Relevant search results instead of hallucinated responses
- **ESLint violations** - 22 TypeScript `@typescript-eslint/no-explicit-any` errors across 5 files
  - Changed `any` types to `unknown` with proper type guards
  - Added `eslint-disable` comments only where truly necessary
  - Files: preload.ts, MemoryService.ts, WebCacheService.ts, WebSearchService.ts, electron.d.ts
- **Prettier formatting violations** - 11 files with code style inconsistencies
  - Applied `prettier --write` across all TypeScript/TSX/CSS/Markdown files
  - Enforced consistent formatting before commits
- **File line count violations** - 3 files exceeding 300-line modularity limit
  - App.tsx: 308 → 199 lines (extracted to useAppHandlers, useModelLoader hooks)
  - messageHandler.ts: 378 → 250 lines (extracted to webSearchHelper)
  - HelpSettings.tsx: 353 → 289 lines (extracted to HelpComponents)
  - All source files now under 300-line limit
- **Duplicate IPC handler registration** causing app crashes
  - Removed legacy SettingsService handlers from main.ts
  - Now using only SettingsStorageService for all settings operations
  - Removed unused settingsService import
  - Resolves UnhandledPromiseRejectionWarning on startup
  - Dev server starts cleanly without handler conflicts
  - Model selector dropdown animations
- **Model selector UI** with 3 model options
  - Qwen 7B (4.4GB) - Excellent multilingual
  - Llama 3B (1.9GB) - Fast, smaller model
  - Mistral 7B (4.1GB) - Good general purpose

### Fixed

- **Linting errors in ExportService.ts** for code quality
  - Removed unused `path` import
  - Prefixed unused destructured variables with underscore (`_exportedAt`, `_version`)
  - Replaced `any` type with `unknown` for better type safety
  - Added proper type guards for validation
- **File line count violation** in App.tsx
  - Extracted `handleContinue` logic to separate `continuationHandler.ts`
  - Reduced App.tsx from 343 to 264 lines
  - Improved code organization and modularity
  - Maintains 300-line limit requirement
- Color rendering issues in Electron (hardware-accelerated rendering fix)
- Chat layout not expanding when sidebar collapses
- "This operation was aborted" error messages appearing to users
- Border persistence when sidebar collapsed

### Changed

- **Ultra minimal header design** for cleaner UI
  - Moved Settings from header to sidebar footer
  - Header now only contains: menu toggle, branding, model selector, options menu
  - Settings accessible in both expanded and collapsed sidebar states
- **Unified shadow-based design system**
  - ModelSelector uses shadow styling instead of border (matches other buttons)
  - Removed border above Settings button in sidebar
  - All UI elements use consistent `boxShadow: "0 1px 3px rgba(0, 0, 0, 0.12)"`
  - Cohesive, minimal aesthetic throughout app
- **Reorganized conversation actions** for better UX
  - Export/import moved from sidebar to per-conversation dropdown menu
  - Clear History moved to conversation dropdown menu
  - Actions are now contextual to active conversation
  - Cleaner, more minimal sidebar with just New Chat and search
- **MAJOR: Upgraded to React 19.2.0** from 18.3.1
  - Added support for Actions, `useActionState`, `useOptimistic` hooks
  - New `use()` API for reading resources in render
  - `ref` now available as a regular prop
  - Improved Suspense with sibling pre-warming
  - Enhanced server-side rendering capabilities
  - Breaking changes: Requires new JSX transform, removed `propTypes`/`defaultProps` for functions
- **MAJOR: Upgraded to Tailwind CSS 4.1.16** from 3.4.14
  - Migrated to new CSS-first configuration using `@theme` directive
  - Removed `tailwind.config.js` and `postcss.config.js` (no longer needed)
  - All configuration now in `src/index.css` using `@theme`, `@plugin`, `@keyframes`
  - Significant performance improvements with new CSS engine
  - Maintained all existing color themes and design tokens
- **MAJOR: Upgraded to Vite 7.1.12** from 5.4.10
  - Enhanced build performance and HMR speed
  - Better ES module handling
  - Improved development server capabilities
- **Upgraded TypeScript to 5.9.3** from 5.6.3
  - Enhanced type checking accuracy
  - Performance improvements in compilation
- **Upgraded ESLint to 9.39.0** from 9.13.0
  - Updated `eslint-plugin-react-hooks` to 6.1.0 with React 19 support
  - Maintained flat config format compatibility
- **Updated @types/react to 19.0.0** and **@types/react-dom to 19.0.0**
  - Type definitions aligned with React 19 API changes
- **Updated @vitejs/plugin-react to 5.0.0**
  - Full React 19 and Vite 7 compatibility

### Removed

- Removed `tailwind.config.js` (replaced by CSS-first configuration)
- Removed `postcss.config.js` (no longer required in Tailwind v4)

### Added

- Complete chat UI interface with minimalistic design
  - Responsive sidebar with chat history, search, and settings
  - Chat header with model selector and action buttons
  - Message list component with auto-scroll functionality
  - Auto-expanding chat input with send/stop controls
  - Welcome placeholder screen with suggested prompts
- Zustand state management for UI persistence
- ChatLayout component with responsive mobile/desktop behavior
- Seven modular chat components (all under 300 lines):
  - `ChatLayout.tsx` - Main responsive container
  - `Sidebar.tsx` - Collapsible navigation sidebar
  - `ChatHeader.tsx` - Top navigation bar
  - `ChatPlaceholder.tsx` - Welcome screen
  - `MessageList.tsx` - Scrollable message display
  - `ChatInput.tsx` - Auto-expanding input field
  - `chat-store.ts` - Zustand state management
- Initial project setup with React, TypeScript, and Vite
- GitHub Copilot instructions with comprehensive development guidelines
- CI/CD pipeline with GitHub Actions for automated testing
- Contributing guidelines with pre-merge requirements
- 300 line code limit enforcement
- Documentation standards and maintenance guidelines
- Web research requirements for latest updates
- shadcn/ui component library integration
- Lucide React icons support
- Basic project structure and configuration files

### Changed

- Refactored App.tsx to use complete chat UI system
- Added zustand dependency for state management

### Development Guidelines Established

- Feature branch workflow (no direct merges to main)
- Mandatory test suite execution before merge
- MCP-first automation approach
- Privacy-first architecture principles
- llama.cpp integration framework

## [0.1.0] - 2025-11-03

### Added

- Initial repository creation
- Project documentation (README, CONTRIBUTING, CHANGELOG)
- Development environment configuration
- Git workflow and branching strategy
- Automated CI/CD pipeline

---

## Legend

- `Added` - New features
- `Changed` - Changes in existing functionality
- `Deprecated` - Soon-to-be removed features
- `Removed` - Removed features
- `Fixed` - Bug fixes
- `Security` - Security improvements
