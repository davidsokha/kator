# Kator privacy commitments

Status: policy for the experimental Phase 0 prototype. No supported packaged application is released. These are design requirements; complete privacy/security acceptance remains pending. See [gate status](docs/launch-checklist.md).

## Local by default

Kator is intended to edit and render local projects without a Kator account or hosted backend. Original media, projects, derived media and session history stay on the user's machine unless the user explicitly authorizes a specific transfer. Users retain their rights in their own content; using Kator does not grant the project maintainers rights to that content.

Local operational diagnostics and available performance/agent usage statistics are enabled by default, bounded and inspectable; optional metrics may be disabled. Required recovery journals are separate from optional diagnostics. Kator sends basic usage totals unless you turn them off, as described under [telemetry](#optional-usage-and-reliability-telemetry), and no automatic crash reports. Advertising trackers, session recording and device fingerprinting are out of scope permanently under this policy.

**Settings → Hardware** reads this computer's processor, memory, graphics cards and drivers, storage size and operating system when it is opened. Kator shows them there and does not store, log or send them. It reads no serial number, computer name or user name.

## External services

Local provider authentication does not mean local model inference. When a user chooses a remote AI provider, approved prompts and limited project context may be transmitted to that provider under its own terms and privacy practices. Kator must disclose destination, purpose and categories of context before enabling the transfer, enforce limits and offer a local/manual workflow when consent is declined. When you change provider or model in a chat, its earlier messages are sent to the new one too, within a limit, and the chat says so; **New chat** starts without them. No full original media transfer by default. A provider's own diagnostic or telemetry behavior must be audited and disclosed; unsupported isolation or unexpected outbound behavior is a blocker for integration, not a promise of control over another company's systems.

Antigravity can also search the web by itself, without asking first. A search can contain words from your request or project.

Update checks, downloads and optional telemetry are separate purposes. Disclose their network behavior independently; using an AI provider does not change the telemetry choice, and checking for updates is not consent to upload project data.

## Diagnostics and sharing

Diagnostic logs use a closed allowlist (`kator.diagnostics.v1`) and exclude raw prompts, responses, media, thumbnails, transcripts, paths, credentials, raw exception messages, tool arguments, project names, asset fingerprints, and stable user/device identifiers. Support bundles are generated locally (`GET /api/diagnostics` or **Settings → Maintenance → Privacy and diagnostics**), sanitized, inspectable, and shared only by a separate deliberate action. Local diagnostic retention is bounded to 30 days and 50 MiB (`POST /api/diagnostics/clear`, `POST /api/diagnostics/settings`). Clearing or disabling diagnostics does not delete projects, creative history, or required recovery records.

## Optional usage and reliability telemetry

Telemetry is set to **Basic by default**. Kator shows a notice the first time it opens, with **Turn off**, and sends nothing until that notice has been on screen for about a minute. If you do not answer, Basic stays on and the notice returns the next time; it hides itself after a few seconds unless you are hovering, focusing or choosing. You control telemetry in **Settings → Maintenance → Privacy and diagnostics** (`Off`, `Basic`, `Full`), or disabled globally with `KATOR_TELEMETRY_ENABLED=false` or `DO_NOT_TRACK=1`.

- **Off:** Kator sends nothing—not even an opt-out ping. Switching to `Off` cancels any in-flight request immediately and deletes the daily ID. If you turn telemetry on again the same day, sending resumes the next UTC day when that day was already sent.
- **Basic (default):** Sends one aggregate per UTC day (`kator.telemetry.v1`) to Kator's first-party endpoint (`https://telemetry.kator.app/v1/ingest`) with a random 16-byte `dailyId` that is new every UTC day. Kator sends it about a minute after it starts, first shows the notice or you turn telemetry on, then at most once an hour when the totals changed, and once more when it closes, except within a minute of a new choice or an unanswered notice; each send replaces that day's earlier totals. The day's final totals may be sent when Kator next runs, up to two days later. The ID is saved on your computer (`diagnostics/telemetry.json`) only while telemetry is on and only until those final totals are sent, for two days at most; it never links one day to another. Includes coarse environment buckets (`appVersion`, `channel`, `os`, `arch`, `locale`, `ramBucket`, `gpuVendor`, `vramBucket`, `cudaInstalled`), daily feature/export/model-download/agent counts, local AI task counts by kind/backend and closed task error codes, export encoder/resolution/aspect/split/caption/loudness counts, and closed error codes. Never includes prompts, responses, media, transcripts, file paths, project names, custom model or voice names, connected MCP agent names, or provider credentials.
- **Full (opt-in):** Adds coarse duration buckets (`<1s` to `2m+`) and closed crash exit codes—never raw stack traces or memory dumps. Also adds hardware details: processor model and thread count; up to four graphics cards with model, kind, memory rounded to a usual size and main driver version (`621`, not `621.01`); memory and storage rounded to usual sizes (`16`, `512` GB); a free-space range; and the Windows edition. Names that are not products of a known maker are sent as `other`. Rare hardware may still make a computer stand out within these rows, so choose **Basic** if that matters to you. Kator never sends exact sizes, serial numbers, or computer or user names.

You can inspect the exact live JSON batch under **Preview sent data** at any time, whichever level is chosen. The collector runs on Cloudflare Workers (`telemetry.kator.app`); Cloudflare's edge receives your IP address and request headers in transit, but the collector discards IP addresses and headers before storage. Daily aggregates have no automatic deletion date: they are kept until Kator's maintainer deletes them. Because IP addresses are present in transit, this data is described as pseudonymous/minimized rather than strictly anonymous. Turning telemetry off stops all future sends; already transmitted daily aggregates are kept. Because the daily ID changes and is deleted from your computer, Kator normally cannot find the rows that came from you.

## Contact and changes

Use the official repository for general policy questions without posting private data. For sensitive matters follow [SECURITY.md](SECURITY.md) and request a private contact channel. Review this policy before distributing any application; update it when the actual data flows change and obtain fresh permission for material expansions. See the [technical telemetry specification](docs/10-telemetry-diagnostics.md) for implementation and testing requirements.

## Local engine repair

Selecting **Repair voice engine** or **Repair Whisper** contacts GitHub and its download hosts for the update feed and matching engine archive. They receive your IP address and request headers. Kator sends no project data, text or voice samples.

## App updates

The installed Windows app contacts GitHub about updates only when the user selects **Check for updates**, or at startup if the user turns on **Download updates automatically**, which is off by default. With that setting on, Kator also downloads a new version by itself; it never installs one until the user selects **Restart to update**. With it off, nothing is downloaded until the user selects **Download** or **Download update**. Checks and downloads go to github.com and its download hosts, which receive your IP address and request headers. Kator sends no project data, installation ID or analytics. Builds run from source cannot update themselves.

## Provider accounts

**Settings → Providers** shows the version, account email and plan that each installed provider CLI reports. Kator reads them when that page opens or you select **Check again**, shows them only there and does not store or log them. A status check may make the CLI contact its own provider.

**Sign in**, **Change account** and **Sign out** run the provider's own CLI and affect that CLI on the whole computer. You sign in on the provider's page in your browser. If the page shows a one-time code, Kator passes the code you paste straight to the CLI. Kator does not read, store or send the resulting credentials for sign-in.

**Install** runs the vendor's official installer, shown to you first, on your computer. It downloads from that vendor (OpenAI, Anthropic, OpenCode or Google; OpenCode uses npm on Windows), which receives your IP address and request headers. Kator adds no project data, API keys or analytics. Nothing is installed until you confirm.

## Translation

Translating captions or a dub sends the subtitle text to the provider you chose: Codex, Claude or OpenCode. OpenCode passes it to the service its selected model belongs to, which Kator names before you send. OpenCode says some of its free models may use the text for training. Audio and video are not sent.

## Agents you connect

You can connect an AI agent you already use by adding `kator mcp` to its settings. Adding it is your consent: Kator does not ask again for each project or tool. While connected, the agent can read project and file names, titles, captions, transcripts and still pictures from the video of the open project. It may send them to its own provider, under that provider's terms. Kator does not know which provider that is. Kator sends the agent no sound, no original media files and no full file paths.

If the agent translates captions, Kator sends their text to the translation provider signed in to Kator, as described under [Translation](#translation).

Kator shows the name of each connected agent, with **Disconnect**, and keeps the name with the edits it proposed in the project's local history. Diagnostics count the agent's tool calls but never include its name. An agent with its own shell runs under your account and can read your files without Kator; Kator does not contain it.

## Generated clips

An agent can write a page that Kator draws into a video clip on your computer. The page is drawn in a sandboxed browser without internet or access to your files. Pictures of the project that the page shows are added by Kator and are not sent to the AI provider. The provider sees the finished clip only if the agent asks for frames of the edit. See [Generated clips](docs/generated-clips.md).

## Speech made by agents

An agent can have Kator speak Khmer or English text it wrote. The speech is made on your computer. If transcription for that language is installed, Kator also turns the speech back into text there, and the agent gets that text to compare. The sound goes to the AI provider only if you let the agent [listen](#agents-that-listen). An agent can use only the synthetic voices that come with Kator, not voices you saved.

## Agents that listen

Some AI models can hear. In a chat with one, the agent can ask to listen to the edit, to check speech, music and volume. Kator asks you first, once in each chat and in every edit mode. If you allow it, Kator sends the sound of each part the agent checks, at most 60 seconds at a time, to the provider of that chat. That sound is the finished mix, so it includes voices and other sound in your footage. Your original files are not sent. If you decline, no sound is sent and the agent works without it.

Today only Codex (OpenAI) receives sound, and only with a model that it lists as able to hear. Kator does not offer listening in chats with other models or to agents connected through `kator mcp`.

## Optional model downloads

Local AI names the hosts before a download starts. Starting it requests only the selected package and its required files from huggingface.co and its delivery hosts under huggingface.co or hf.co. Krama Khmer transcription also fetches its pinned Silero VAD file from raw.githubusercontent.com. The NVIDIA acceleration package also requests NVIDIA's cuBLAS files from developer.download.nvidia.com. The browser for generated clips comes only from storage.googleapis.com. These hosts receive your IP address, request headers, model filename and any resume offset. Kator sends no project media, text, provider credentials or analytics. Interrupted bytes remain in the local model cache until retry. Folder installation works offline.

## Agent export and project creation (2026-12-30)

Chat can request export after you apply the final edit. Replacing it cancels that request. An outside MCP agent needs Full access in the active editor and must resolve its waiting edit first. The editor saves a new local MP4. The tool takes no path, returns no destination and sends no video to a provider. Creating a project with `kator create` records its location in local Recents and links any selected media in place.
