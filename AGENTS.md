# Working on SHIELD

Instructions for coding agents: Codex, Claude Code, Copilot and others. The full guide is [.github/copilot-instructions.md](.github/copilot-instructions.md). Start a session from [docs/HANDOFF.md](docs/HANDOFF.md).

## The 300-line limit

No code file may be longer than 300 lines.

- **What counts:** every `.ts` and `.tsx` file under `src/` and `electron/`, tests included. Blank lines don't count; comments do. `grep -c . path/to/file.ts` gives the count the CI uses.
- **Exempt:** type declarations (`*.d.ts`) and the model catalog (`models.ts`).
- **Before you add to a file, check its length.** If your change would take it past 300 lines, split the file first, in the same pull request.
- **Never make a file that is already over the limit longer.** Move code out of it instead. The CI's File Size Analysis check fails a pull request that adds a file over the limit or makes one longer, and lists every file over the limit in a comment.
- **How to split:**
  - Move related functions into a folder named for what they do, next to the file. For example, `src/handlers/send/` holds the parts of `messageHandler.ts`.
  - Keep the original file as the entry point. It re-exports what other files import from it, so their imports don't change.
  - Keep each comment with its code.
  - When one function is over the limit by itself, split it into steps that each do one thing. Don't just move the whole function to another file.
- **After a split, check it:** run `npx vitest run`, `npx tsc --noEmit` and `npm run lint`.
