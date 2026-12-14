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

## The file

```text
{ schemaVersion, catalogVersion, defaultModelId, notes?, families: [
    { id, name, provider, description, notes?, variants: [            preferred first
        { id, name, displayName, description, provider, releaseDate?,
          runtime, chatTemplate, roles, capabilities, hardware,
          contextSize, serverPlacement?, reasoningEffort?, reasoningBudget?,
          presencePenalty?, nativeToolCalls?, remindToRun?, sampling?,
          team?, requiresAuth?, notes?,
          files: [                                                    best quality first
            { name, hfRepo, sizeBytes, minVRAM, aliases?, contextSize?,
              serverPlacement?, reasoningEffort?, reasoningBudget?,
              caution?, notes? } ] } ] } ] }
```

| Field             | Meaning                                                                                                                                                                                                                |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`   | The file format. This build reads `1` and refuses anything else.                                                                                                                                                       |
| `catalogVersion`  | Raised by one with every change.                                                                                                                                                                                       |
| `defaultModelId`  | Loaded at startup when nothing else was chosen and it is installed; suggested for Code.                                                                                                                                |
| `runtime`         | `llama-server` (stock llama.cpp) or `prism-llama-server` (PrismML's fork, for Bonsai's low-bit formats). Hosted models never come from this file.                                                                      |
| `chatTemplate`    | The prompt family: `qwen`, `gemma`, `llama`, `mistral`, `phi`, `deepseek`, `generic`. Anything else (e.g. `auto`) is prompted as `generic`. The server always formats chats with the model's own template (`--jinja`). |
| `contextSize`     | The window loaded unless the user picks one. A file's own `contextSize` wins.                                                                                                                                          |
| `serverPlacement` | Every layer on the GPU instead of `--fit`: `ubatchSize`, `kvCacheType` (`q8_0`), `cudaGraphs` (`false`). For a model `--fit` misplaces. `hardware.minVRAM` must cover it, since it fails at load on a smaller GPU.     |
| `reasoningEffort` | Sent as `reasoning_effort` when a reply thinks; `none` turns thinking off.                                                                                                                                             |
| `reasoningBudget` | Most thinking tokens per reply (`--reasoning-budget`). Set on the variant for all its files, or on a file.                                                                                                             |
| `presencePenalty` | Sent with every request.                                                                                                                                                                                               |
| `sampling`        | `temperature`, `topK`, `topP`, `repeatPenalty`. Only for a model whose GGUF has no `general.sampling`; the file's own values come first.                                                                               |
| `nativeToolCalls` | Tools go to the server as definitions, and calls are held to their schema with a grammar.                                                                                                                              |
| `remindToRun`     | Before a Code turn ends, ask once to run code the model changed and never ran.                                                                                                                                         |
| `files[].minVRAM` | The smallest GPU (GB) this quantization is picked for. The first file whose `minVRAM` the GPU meets is used.                                                                                                           |
| `files[].aliases` | Other names the same weights are published under (e.g. LM Studio's).                                                                                                                                                   |
| `files[].caution` | Shown in the library when this file is the one picked for the user's GPU.                                                                                                                                              |
| `team`            | How it does as an agent team: `good`, `untested` or `poor`, with a note the user reads.                                                                                                                                |

## Resolution order

For a load, the first source that sets a value wins:

1. what the user picked (the context size in the library)
2. the file entry
3. the variant
4. the GGUF's own values (`general.sampling`, train context)
5. SHIELD's defaults

## What the check refuses

- An unknown field anywhere. A profile can only set the fields above, never raw server arguments.
- A wrong type, or a value out of range.
- A missing required field, or an empty `files` list.
- Duplicate ids, or a `defaultModelId` that is not a variant.
- A `schemaVersion` other than the one this build reads.

A file that fails any check is not used at all.
