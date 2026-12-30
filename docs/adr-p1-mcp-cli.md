# ADR-P1-MCP — Public MCP server and `kator` commands

- **Status:** Accepted by the owner (2026-12-25). Parts A and B are implemented. Claude Code on Windows is tested. See [Delivery sequence](#delivery-sequence).
- **Scope:** Post-Phase 0 / parallel experimental track. Does **not** alter Gate 6 acceptance criteria or the four-package workspace boundary; `@kator/mcp` stays a future extraction.
- **Related:** D07, D08, D10, D15, D16, D20 and D32 in [08 — Roadmap and decisions](08-roadmap-decisions.md), [05 — Security and reliability](05-security-reliability.md), [ADR-D01](adr-d01-native-desktop.md), [ADR-P1-ACP](adr-p1-acp-providers.md), [PRIVACY.md](../PRIVACY.md).

## Summary

**An outside agent gets what Kator's own agent gets.** The same tools, the same edit mode and no extra prompts.

1. **`kator mcp`** connects an agent the user already runs, such as Claude Code, to Kator. Adding it to the agent's settings is the permission.
2. **`kator export`, `import`, `info` and `list`** let a person or a script use a project without the editor.

Both are approved and can be built separately.

## Context

### What existed at the decision

This describes Kator before the work below started.

- **MCP is internal.** Kator starts an MCP socket for each provider turn and closes it afterwards (`apps/server/src/agent/claude-mcp-socket.ts`). Only the CLI that Kator launched receives its address. An outside agent cannot connect.
- **The tools are reusable.** `KATOR_NATIVE_TOOLS` has 26 tools. `ScopedProjectToolRouter` allows only listed tools and refuses shell and filesystem names. Each call is bound to a session, a project and a base revision. A turn is limited to 200 calls (32 until 2026-12-26) and three proposals, each replacing the one before, and text results to 32 KiB.
- **Kator's own local agent is not prompted per tool.** Local signed-in runs pass `autoApprovePermissions`. The user's edit mode decides what happens to a proposal: **Propose edits** (default) waits, and **Auto edit** applies a single clean edit. That logic runs in the editor window (`apps/web/src/editor/auto-edit.ts`), not the server.
- **The loopback API has one token.** It authorizes everything, including human edits, `/proposals/:id/approve`, folder browsing and export. An agent given this token can approve its own proposal.
- **The `kator` command only starts the app.** It opens or creates a project. There are no subcommands and no `--version`. `kator export` is read as a folder name.
- **`kator` is not installed as a command.** The package has no `bin` entry, and the Windows installer puts nothing on `PATH`. From source it runs as `pnpm kator`.
- **A running app is hard to find.** Browser mode writes `connection.json` with the full token, and a forced stop leaves the file behind. Desktop mode does not write it.
- **No project lock was found in the code.** Two servers on different ports may be able to open the same project. This was not tested.

### What was tried

On 2026-12-25 the internal MCP path was run with synthetic footage. The scripts were not kept, so this is a trial note and not gate evidence.

- A scripted client called 16 of the 26 tools over the real relay. Project reads, the contact sheet and the rough cut worked. `ui_seek` was refused because no editor window was connected.
- The project did not change until the proposal was approved.
- One live Claude turn (Sonnet 5.5, Low) took 8.8 s, with 3 tool calls, 50,779 input tokens (32,522 cached) and 680 output tokens. One run is not a benchmark.
- Reading a project and exporting it through the loopback API, without the editor, also worked.

No outside agent has been connected to Kator.

## Decision

### Part A — `kator mcp`

1. **Adding it is the permission.** The user adds `kator mcp` to their agent's MCP settings, and it works. There is no setting to turn on first, no approval per project and no prompt before captions, transcripts or pictures. Setting it up is already a deliberate act by the person who owns the computer and the project.

2. **Tell, do not ask.** Settings has a **Connect an agent** section with the command to copy. Next to it, one short text says what the agent can read (project and file names, titles, captions, transcripts and pictures from the video) and that the agent may send it to its own provider. The README says the same. While an agent is connected, Kator shows its name and a **Disconnect** button, without interrupting the user.

3. **Same tools.** All 26 tools in `KATOR_NATIVE_TOOLS` are offered through the existing router, including transcription, OCR, the `ui_*` tools and `translate_captions`. The router still has no shell or filesystem tools. `translate_captions` uses a provider signed in to Kator, so the text in item 2 names that too; its provider rules stay as they are.

4. **Same edit mode.** The user's existing choice applies. With **Propose edits**, the edit waits in Kator. With **Auto edit** or **Full access**, a clean edit is applied and can be undone. Conflicts still wait for the user, and so do warnings outside Full access ([amended 2026-12-29](08-roadmap-decisions.md#full-access-applies-warnings-2026-12-29)). Auto edit currently follows a completed Kator request, so it needs work to accept an edit that arrives from outside. The history shows which agent made each edit.

   **Clarified 2026-12-25:** the server tells the project window that was active last when an agent stages an edit. That window applies the edit mode and accepts through the same checked route as **Accept**. The agent is told whether the edit was applied, waits, or came too late because the project changed first. Edits that already wait are never applied later by a mode change or a new window. An edit of the user's own that is being saved comes first.

5. **It opens Kator when needed.** If Kator is not running, `kator mcp` starts it. The agent works on the open project, or on the folder given as `kator mcp <folder>`.

   **Clarified 2026-12-25:** Kator starts when the agent first uses a tool, not when the agent itself starts, because agents start all their MCP servers at once. If another project is open, Kator does not switch; the agent is told to ask the user. A copy run from source has no window to open, so there the agent is told the same.

6. **Few limits.** Several agents can connect, with no cap on calls or waiting proposals. The existing 32 KiB text result and 1 MiB message limits stay, because they protect the agent's context and Kator's memory. Media work uses the existing job queue.

7. **Local only.** The command uses stdio. No network listener, remote access or tunnel is added (D15).

### Part B — `kator` commands

8. **Four commands.**

   | Command | Result |
   | --- | --- |
   | `kator export <folder> [--output <file>] [--range <start>-<end>]` | Exports the accepted revision through the existing FFmpeg path (ADR-G6-01) |
   | `kator import <folder> <file>...` | Adds media through the same path as **Import media**; originals are not changed |
   | `kator info <folder>` | Shows name, revision, duration, size, tracks, missing media and waiting proposals |
   | `kator list` | Shows recent projects |

   `--version` is also added. `kator` and `kator <folder>` keep working as they do now. There is no `kator approve`: a user who does not want to review chooses Auto edit.

   **Amended 2026-12-25:** the installed `kator` opens the app when it has no command, and refuses `kator <folder>`. Starting a second full server on the app's state folder would clear the app's running local AI tasks. Both still work from source.

9. **Output for people and scripts.** Progress and warnings go to stderr. `--json` prints one versioned JSON object to stdout. Exit codes are 0 for success, 1 for failure, 2 for wrong usage and 130 when interrupted. Git's line-ending warnings, which currently appear in the Windows output, are kept out.

10. **Safe export.** The command says when proposals are waiting, because they are not in the export. An existing file is replaced only with `--overwrite`. Interrupting the command removes only its own temporary files.

11. **Command names win over folder names.** `kator export` is always the command. A folder with that name opens with `kator ./export`. This changes current behavior and goes in the README.

### Shared groundwork

12. **One server per project.** A server takes a lock before it opens a project. A command that finds the project open uses that server. Otherwise it opens the project itself, without a browser, and closes it when done. The operating system drops the lock when a process ends, also after a crash, so none is left behind.

13. **Finding a running app.** Browser and desktop mode both record the open project, process and local address in Kator's user-only runtime folder. Clients use the record only while the lock is held, and only for a loopback address.

14. **An access key of its own.** `kator mcp` gets a key that works only for the MCP tools. The user never sees it. It makes **Disconnect** possible, and keeps the edit mode meaningful: with the main token, an agent could approve its own proposal by accident.

15. **No new package or dependency by default.** The code stays in `apps/server`, and the existing JSON-RPC handler is extended first. An MCP SDK needs its own provenance and license check if it proves necessary.

16. **Installed command.** The Windows installer adds `kator` to the user's `PATH`, with a checkbox to leave it out. Silent installs and updates do not change `PATH`.

## What still protects the project

These rules already apply to every edit and do not add prompts:

- Stale revisions and changes to locked properties are refused.
- Originals are never changed.
- Every applied edit is a revision that can be undone.

## Accepted risks

- **Kator does not know where the data goes.** The user chose the agent, and its provider's terms apply. Kator informs the user but does not ask again.
- **An agent with its own shell is not contained.** It runs under the user's account and could read the main token or edit `film.html` directly. More prompts in Kator would not prevent this. Kator must not describe outside agents as sandboxed.
- **Text in media can mislead an agent.** A caption can contain instructions. With Auto edit on, a misled agent can change the project without review. The change is visible in the history and can be undone.

## What this changes in existing policy

[PRIVACY.md](../PRIVACY.md) requires Kator to disclose destination, purpose and categories before it enables a transfer. For outside agents, it would say that connecting the agent is the consent, that Kator lists the categories, and that the destination is the provider of the agent the user chose. Consent for Kator's own providers does not change. D10 stays as it is: edits are still staged and checked, and the user's edit mode decides whether they wait.

## Alternatives considered

| Alternative | Why not |
| --- | --- |
| Off by default, with approval per project and a second prompt for content (first draft of this record) | Asks again for what the user just set up, and does not stop an agent that has a shell |
| Always hold outside edits for review | Treats the user's chosen agent as less trusted than Kator's own, and ignores their Auto edit choice |
| Give agents the main loopback token | Propose edits would stop meaning anything, and one agent could not be disconnected |
| MCP over local HTTP | Adds a route that web pages can try to reach. Stdio covers the intended local agents |

## Delivery sequence

Each step is a separate pull request.

1. **Groundwork** (done, #210)**:** project lock, discovery record and the subcommand rule. Tests: a second server is refused; a stale lock is recovered; a live lock is never taken.
2. **Commands** (done, #209; the installer option in #212)**:** `--version`, `info`, `list`, `export` and `import`. Tests: app open and closed; missing media; existing file; full disk; interruption; a folder named `export`; `--json` output free of other text.
3. **`kator mcp`** (done)**:** access key, all tools, **Connect an agent** and **Disconnect**. Tests with a fake client: the key is refused outside the MCP tools; a disconnected agent is refused; stale and locked edits are refused; originals keep their fingerprints; no full path appears in a result.
4. **Edit mode for outside edits** (done)**.** Tests: each mode, warnings and conflicts, undo, two agents at once, and no editor window open, when the edit waits.
5. **One real client** (done; [evidence](evidence/mcp-claude-code-windows.md))**:** connect Claude Code on Windows with synthetic footage and the owner's budget. Record the exact version and result. Name no client as supported before this.

PRIVACY.md, the README and [05 — Security and reliability](05-security-reliability.md) change in the same pull request as the behavior they describe. The settings follow the [UX/UI guidelines](09-ux-ui-guidelines.md). Diagnostics record only allowlisted counts and outcomes, never client names, tool arguments or results.

## Revisit when

- Users ask for remote agents.
- A real agent causes harm that a prompt or limit would have prevented.

## Amendment 2026-12-30 — Creating and exporting a video in one turn

A complete edit can exceed the earlier command budget. Allow 500 commands per edit, 12 successful stages and 400 regular tool calls per turn. Chat can append to its current proposal by validating the combined commands against the same base. This keeps one review decision and one canonical composition.

Chat may defer an approved export until the matching final edit is applied. A subsequent stage clears that intent. MCP has no shared turn and uses complete proposals. Its argument-free export request goes to the active editor under Full access only after the agent has no waiting proposal. The editor retains the export token and destination.

`kator create` initializes a locked new or empty project folder, optionally links a media folder and records the project in Recents. The library reports available providers and the model catalog before a project opens so a user can begin from an empty workspace.
