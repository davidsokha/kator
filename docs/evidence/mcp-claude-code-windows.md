# `kator mcp` with Claude Code on Windows

Step 5 of [ADR-P1-MCP](../adr-p1-mcp-cli.md). Run on 2026-12-25 on the owner's computer, with the owner's approval and budget.

**Result: passed.** Claude Code connected through the installed app, read the project, and its edits followed the edit mode.

## Setup

| Item | Value |
| --- | --- |
| Kator | Installer built from `main` at `0454bb7` ([run 51786000806](https://github.com/davidsokha/kator/actions/runs/51786000806)). It still reports `0.1.0-alpha.8`. SHA-256 `70B9B817B8277CED2DE7FBB4F83713573802AC6A0E9D8D95619362F5C4106E6F` |
| Client | Claude Code 2.1.358, print mode, model `claude-sonnet-5-6`, only `mcp__kator` pre-approved |
| System | Windows 11 Home, 10.0.26300 |
| Footage | Three synthetic clips with a tone and one word each: INTERVIEW (10 s), ENDING (6 s), INTRO (6 s), placed in that order |
| Connected with | `claude mcp add --scope user kator -- "$env:LOCALAPPDATA\Kator\runtime\bin\kator.cmd" mcp` |

Another Claude Code session drove the Kator window through its WebView2 debugging port and sent the prompts below. It was not a person at the keyboard. Results were checked in the window, with `kator info` and in `film.html`.

## Runs

| Run | Edit mode | Prompt, in short | Result | Turns | Estimated cost |
| --- | --- | --- | --- | --- | --- |
| 1 | Propose edits | Describe the clips; change nothing | Kator was closed and opened by itself. All words and lengths were right. No edit | 7 | $0.12 |
| 2 | Propose edits | Put the clips in a sensible order, no gaps | Waited in Version history "From Claude Code"; timeline unchanged. After approval: INTRO, INTERVIEW, ENDING, no gaps | 8 | $0.16 |
| 3 | Auto edit | Shorten the interview and close the gap; then set the ending to 50% volume | Both applied, and both named Claude Code in the history. Undoing both restored `film.html` byte for byte | 11 | $0.17 |
| 4 | Auto edit, V1 and A1 locked | Mute the intro | Refused with `LOCKED_PROPERTY`. The agent explained the lock and stopped. `film.html` unchanged | 4 | $0.12 |

Total estimated cost: $0.57. No tool call was denied by Claude Code. The original clips had the same SHA-256 before and after. While connected, the agent was named above the chat with a **Disconnect** button.

## Installer checkbox

**Add the kator command to terminals** appears on the last page and starts selected. Selected, it added one entry to the user's `PATH`, and a new environment found `kator`. Cleared, it removed only that entry. The buttons were pressed by window messages, not by hand.

## Not covered

- **Disconnect** and two agents at once with a real client. Both have automated tests with a scripted client.
- **Full access**, captions, transcription and translation through a real client.
- Real footage, long projects, other models and other agents.
- Opening a project from the home screen took under 30 seconds here because it was scripted. A slower user gets an error, and the agent has to try again.
