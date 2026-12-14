# Model profiles

Every local model SHIELD offers, and how it runs, is data in [`profiles/models.json`](../profiles/models.json). Adding a model or retuning one is an edit to that file, not to code.

- **Checked:** `src/config/profileSchema.ts`
- **Turned into the app's catalog:** `src/config/models.ts`
- **Resolved for a load:** `src/config/modelProfile.ts`

## Adding or tuning a model

1. Edit `profiles/models.json`. Copy the nearest existing variant and change what differs.
2. **Raise `catalogVersion` by one** with every change. That is how a newer copy is told from an older one.
3. Put the reason for each value in `notes`, as a sentence that starts with the field names it explains: what was measured, on which GPU, the date. A note is never read by code; it keeps the evidence next to the value.
4. Run `npx vitest run src/config`. The file is checked against the schema there, and a broken file fails the build.
5. Load the model in the app, and run the short-task sweep before calling it tested (`docs/HANDOFF.md`).
6. Merge it. Users get it from **Settings › Runtime › Check for model updates**, with no app release (below).

## Updates without a release

The file on `main` is the update feed. **Check for model updates** fetches `https://raw.githubusercontent.com/BuQQzz/SHIELD2.0/main/profiles/models.json` when the user clicks it, and at no other time. Nothing is sent but the GET.

- **Used only if newer and valid.** The copy must pass the full check below and have a higher `catalogVersion` than the one the next start would use. The Settings section lists the models it adds, changes and removes. Notes alone do not count as a change.
- **Applied on the next start.** **Use it** writes the file to `<userData>/profiles/models.json`, keeping the one it replaces as `models.previous.json`. **Restart now** relaunches SHIELD. Main reads the stored file once at startup (`electron/setup/profileStartup.ts`, imported first in `main.ts`) and hands the same copy to the window through the preload. So both run one catalog, and nothing changes under a running chat.
- **Built-in wins when newer.** An app update that bundles a higher `catalogVersion` is used over an older download. A stored file that fails the check is ignored, with a note in Settings.
- **Undo.** **Back to …** steps back one update, or back to the built-in profiles, from the next start.
- **Older apps.** A field this build does not know fails the check, so an older app keeps its own catalog rather than half-reading a newer one. Raise `schemaVersion` only for a change that older apps must not read.

**Trying a change before it is merged:** serve the edited file (for example `python -m http.server` in its folder) and start SHIELD with `SHIELD_PROFILE_FEED=http://127.0.0.1:<port>/models.json`. Then Check, Use it, Restart now, and Back to the built-in profiles when done.

## The file

```text
{ schemaVersion, catalogVersion, defaultModelId, notes?, families: [
    { id, name, provider, description, notes?, variants: [            preferred first
        { id, name, displayName, description, provider, releaseDate?,
          runtime, chatTemplate, roles, capabilities, hardware,
          contextSize, serverPlacement?, reasoningEffort?, reasoningBudget?,
          presencePenalty?, speculative?, tiers?, toolTemperatureCap?,
          nativeToolCalls?, remindToRun?, sampling?, team?, requiresAuth?,
          notes?,
          files: [                                                    best quality first
            { name, hfRepo, sizeBytes, minVRAM, aliases?, contextSize?,
              serverPlacement?, reasoningEffort?, reasoningBudget?,
              speculative?, tiers?, caution?, notes? } ] } ] } ] }

tiers: [ { minVramGB, contextSize?, serverPlacement?, speculative?, notes? } ]
```

| Field                | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`      | The file format. This build reads `1` and refuses anything else.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `catalogVersion`     | Raised by one with every change.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `defaultModelId`     | Loaded at startup when nothing else was chosen and it is installed; suggested for Code.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `runtime`            | `llama-server` (stock llama.cpp) or `prism-llama-server` (PrismML's fork, for Bonsai's low-bit formats). Hosted models never come from this file.                                                                                                                                                                                                                                                                                                                                                                                                          |
| `chatTemplate`       | The prompt family: `qwen`, `gemma`, `llama`, `mistral`, `phi`, `deepseek`, `generic`. Anything else (e.g. `auto`) is prompted as `generic`. The server always formats chats with the model's own template (`--jinja`).                                                                                                                                                                                                                                                                                                                                     |
| `contextSize`        | The window loaded unless the user picks one. A file's own `contextSize` wins.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `serverPlacement`    | Every layer on the GPU instead of `--fit`: `ubatchSize`, `kvCacheType` (`q8_0`), `cudaGraphs` (`false`). For a model `--fit` misplaces. `hardware.minVRAM` must cover it, since it fails at load on a smaller GPU.                                                                                                                                                                                                                                                                                                                                         |
| `reasoningEffort`    | Sent as `reasoning_effort` when a reply thinks; `none` turns thinking off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `reasoningBudget`    | Most thinking tokens per reply (`--reasoning-budget`). Set on the variant for all its files, or on a file.                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `presencePenalty`    | Sent with every request.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `sampling`           | `temperature`, `topK`, `topP`, `repeatPenalty`: only for a model whose GGUF has no `general.sampling`; the file's own values come first. `minP` is passed to the server as `--min-p` (llama.cpp's own default is 0.05) and applies either way.                                                                                                                                                                                                                                                                                                             |
| `speculative`        | How the server drafts tokens ahead (speed only; output is unchanged). `{ "type": "ngram-mod" }` is the default, drafting from text already in the context. `{ "type": "draft-mtp", "draftMin"?, "draftMax"?, "pMin"? }` drafts with the model's own multi-token-prediction head, for a GGUF that has one (PrismML's `-mtp` files); defaults 0, 3, 0 as in PrismML's preset. A runtime without `draft-mtp` in its `--help` falls back to `ngram-mod` and logs why. `{ "type": "none" }` turns it off. `SHIELD_SPEC_TYPE=none` turns it off for every model. |
| `tiers`              | Settings for larger GPUs, on a variant or a file: `contextSize`, `serverPlacement`, `speculative` for a GPU with at least `minVramGB` (memory as sold: an 8 GB card that reports 7.6 GiB counts as 8). Of an entry's tiers, the highest one the GPU meets applies. The entry's own values are what smaller and unknown GPUs get.                                                                                                                                                                                                                           |
| `toolTemperatureCap` | The highest temperature the model's recommended sampling gets while tools are available. 0.5 when unset. The user's own temperature is never capped.                                                                                                                                                                                                                                                                                                                                                                                                       |
| `nativeToolCalls`    | Tools go to the server as definitions, and calls are held to their schema with a grammar.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `remindToRun`        | Before a Code turn ends, ask once to run code the model changed and never ran.                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `files[].minVRAM`    | The smallest GPU (GB) this quantization is picked for. The first file whose `minVRAM` the GPU meets is used.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `files[].aliases`    | Other names the same weights are published under (e.g. LM Studio's).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `files[].caution`    | Shown in the library when this file is the one picked for the user's GPU.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `team`               | How it does as an agent team: `good`, `untested` or `poor`, with a note the user reads.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

## Resolution order

For a load, the first source that sets a value wins:

1. what the user picked in the Library's context menu: the context size, and **Draft ahead (MTP)** off for a model whose profile uses `draft-mtp` (`draftingOff` in the model settings)
2. the file's tier for this GPU
3. the file entry
4. the variant's tier for this GPU
5. the variant
6. the GGUF's own values (`general.sampling`, train context)
7. SHIELD's defaults

Reasoning effort and budget and the presence penalty are not set per tier.

## What the check refuses

- An unknown field anywhere. A profile can only set the fields above, never raw server arguments.
- A wrong type, or a value out of range.
- A missing required field, or an empty `files` list.
- Duplicate ids, or a `defaultModelId` that is not a variant.
- A `schemaVersion` other than the one this build reads.

A file that fails any check is not used at all.
