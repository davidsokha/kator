# Kator

<img src="assets/brand/logo.svg" alt="Kator icon" width="80" />

**កាត់ត · Cut. Join. Create.**

Kator is a local-first video editor for Windows. Trim clips, generate Khmer subtitles and dubbing, and export MP4s. Ask Codex, Claude, OpenCode or Antigravity for a rough cut and review each change before accepting it.

## Get started

Download the [Windows x64 alpha installer](https://github.com/davidsokha/kator/releases/tag/v0.1.0-alpha.16). Check for updates in **Settings → About → Updates**.

1. Describe a video on the home page (with or without attached media) and click **Create video**, or drop videos, photos or audio — or click **Add videos or photos** — to start a project without changing your original files. You can also start directly with **Add subtitles** or **Add a voiceover**, or pick a blank shape under **Start empty**. Rename, duplicate or remove a project from the list by right-clicking it; no files are deleted. **Delete project** there permanently deletes what Kator made for it, and keeps your original media and any other files in its folder.
2. In **Settings → Local AI**, install Krama for Khmer transcription or VoxPocket or VoxCPM2 for speech synthesis.
3. Above the preview, use **Transcript** for captions (for Khmer speech, choose **Khmer** as the language), or **Voice** to **Speak** Khmer or English narration or **Dub** a Khmer audio track. Listen to, add and delete your own voices in **Assets → Voices**.
4. Choose **Export** to save an MP4. **Split into parts** saves a long video as numbered files of 1, 5 or 10 minutes, or a length you choose.

Double-click media to preview it. Videos are added with linked picture and sound; right-click media to add only one of them. Press **Shift+L** to link or unlink clips and **Shift+Delete** to delete and close the gap. Set when a clip starts, which part of the source it plays, and its speed and length under **Timing** in the Inspector.

Press **I** and **O** in the source preview to mark the part to add, then **Shift+I** to add it. Select several clips to move them together. **Ctrl+C**, **Ctrl+X**, **Ctrl+V** and **Ctrl+D** copy, cut, paste and duplicate clips. Turn on **Ripple trim** in the timeline toolbar, or press **Shift+Q** or **Shift+W**, to trim and close the gap. Under **Position and size** in the Inspector, align videos and pictures to the frame, set their place and size in pixels, and turn them to any angle. **Crop and fill** hides edges or crops to common proportions. In the preview, drag a corner to zoom, a side to crop, or the round handle to turn.

Drag just outside a corner of the selected picture in the preview to rotate it; hold **Shift** for 15° steps. In the Inspector, you can also rotate or flip a picture and change its opacity, brightness, contrast and saturation. **Blend** under **Appearance** mixes a video, photo, title, shape or whole group with what lies below it: **Screen** drops the black around light leaks and sparks, **Multiply** drops the white around a logo or drawing, and **Overlay**, **Lighten** and **Darken** suit textures. Agents can set it too, and are warned when nothing lies below the clip. To fade a picture or sound, drag the dots at the top of a selected clip or use **Fades**. **Transition from the clip before** puts a dissolve, fade through black, slide, push, wipe, circle or zoom between two clips that meet, as long as you like up to half of the shorter clip. You can also pick one under **Assets → Transitions**. All but the fade through black use footage that was trimmed off at the cut; where there is not enough, the clips overlap and the film gets shorter, and Kator tells you by how much first. The sound of the two clips blends over the same time. Volume goes up to 200%; select several clips to set it for all of them. **Ctrl+Alt+V** gives the selected clips the settings of the copied clip, and the **Up** and **Down** keys jump between cuts. Press **?** or open **Settings → Shortcuts** for every shortcut.

To make a picture or sound change over time, move the playhead and press **Add keyframe** under **Position and size**, **Mask**, **Opacity** or **Volume** in the Inspector. Move the playhead again and change the setting: Kator adds the next keyframe there. Diamonds on the clip mark the keyframes. Those of the selected clip are also on the timeline ruler, where a click goes to one, and the arrows jump between them. Choose how each change runs, such as **Smooth**, **Steady** or **Jump**.

**L** plays, **K** stops and **J** plays backwards without sound; press **L** or **J** again for 2× and 4×. **M** marks the playhead's position; press it again to name the marker, and use **Shift+Up** and **Shift+Down** to jump between markers. Under **Assets → Sounds**, listen to the built-in sound effects and insert one at the playhead. Right-click a music clip and choose **Add markers on beats** to mark every beat, or every 2nd or 4th, so that clips snap to the music. **Shift+F** holds the frame at the playhead for two seconds as a picture clip.

To show a clip only through a shape, choose **Box**, **Circle** or **Text** under **Mask** in the Inspector. Drag the round handle in the preview to move the mask and a corner to resize it, soften its edge, or hide the inside instead. With keyframes, a mask can open, close or follow something in the picture. **Show the rest** lets the hidden part through: a little of it leaves the surroundings dim, and keyframes up to 100 % let a word filled with footage grow until the footage fills the screen.

Titles have the same **Position and size**, **Mask** and **Opacity** controls. Drag a title in the preview to move it, pull a corner to resize it, or drag just outside a corner to turn it, and use keyframes to move it over time. To cut a word in two, copy the title to another track, give both the same box mask, and choose **Hide the inside instead** on one of them.

Add a title, lower third or callout with the **T** button in the timeline toolbar. Under **Entrance**, choose **Fade in** or a direction to slide in from, with a soft whoosh if you like. Full-screen titles slide up or down only. For a design of your own, or for Khmer, choose **Free text**: set the font, weight, size, position, color and spacing (**Display** and **Editorial** are headline fonts with one weight), and let it come in word by word, line by line or like a typewriter. For ready-made bilingual Khmer and English compositions, choose **Broadsheet news**, **Broadsheet correspondent**, **Sela opener**, **Sela verse**, **Sela artist credit**, **Still Water opening**, **Still Water location**, **Still Water interview** or **Quiet speaker**: each is inserted as one editable group of native text and shape clips, keeps either language when the other is left blank, collapses unused ornament cleanly, and undoes in one step.

For a bar or card behind words, an underline, a frame or an arrow, open **Assets → Shapes** and click **Box**, **Circle**, **Line** or **Arrow**. The shape appears at the playhead on an overlay track; drag it in the preview, and set its size, colors, outline, corners and shadow in the Inspector. Shapes move, turn, fade and take masks and keyframes like titles. Under **Entrance**, a line, an arrow or an outline can also draw itself, and a box or circle can open from its middle; a box also from one side.

To treat several pieces as one, such as a card with words and a button on it, select them and press **Ctrl+G**. They become one clip that moves, resizes, turns, fades and takes a mask and keyframes as a whole. Double-click it, on the timeline or in the preview, to open it: the timeline then shows only its pieces, while the preview keeps showing the whole film. **Esc** or **Back to film** closes it. **Ctrl+Shift+G** puts the pieces back on the timeline; if the group itself was moved, resized, masked, faded, blended or animated, Kator asks first, because that is lost. **Transition from the clip before** works between groups too, and between a group and a video or photo. Footage below two groups stays where it is. Sound inside a group is not blended. A group cannot hold another group or subtitles, and cannot be split or change its speed. Agents can make, name and take apart groups too, and can change one piece without opening the group. Older versions of Kator cannot open a project that contains a group.

Import an SVG logo like any other picture. Kator leaves the file alone and draws it once as a sharp, see-through PNG in the project, so an animated SVG stands still, and a logo you change later has to be imported again. It does not import an SVG that contains a script or needs other files, and says why. If a logo has words that are still text, turn them into outlines first, or check how they look: they are drawn with this computer's fonts.

Ask an agent for footage you do not have, such as an animated background or chart. It writes the picture as a page, and Kator draws it into a clip on your computer. Download the browser this needs once under **Settings → Local AI → Generated clips** (Windows and Linux; see [Generated clips](docs/generated-clips.md)). An empty project shows the first available scene still while the agent works. Finished clips appear in a temporary timeline lane in render order. Click one to play it while the agent works. The preview and timeline show the draft once an edit is staged.

Ask an agent for a mannequin combo or form guide, such as "jab, cross, slip, cross, with a 0.5× cross and red HUD highlight". Kator builds the sequence from Kator's own mannequin moves, bakes the picture, and stages editable progress titles and sound effects as one reviewable edit. Or open the cube button in the timeline toolbar to add a sequence at the playhead, and select its picture clip to reorder moves or change their type, speed and pause in the Inspector. The sequence is saved on its picture clip in `film.html`; changing the order, speed or pause later replaces the picture, HUD and sounds together without changing the originals. This uses the same sandboxed clip browser as generated clips.

Ask an agent for Khmer or English narration, and it writes the lines, speaks them with one of Kator's own voices on your computer and fits them to the pictures in the same edit. This needs a voice model for that language from **Settings → Local AI** (Windows); the English one is Kokoro-82M, which comes with the voice Heart; **Kokoro English voices** adds the other 27 American and British ones. The British voices keep their own sound but use American pronunciation. Listen before you accept it. In a Codex chat with a model that can hear, such as GPT-6.3-Astra, the agent can listen to its edit too and correct what sounds wrong. Kator asks you once in each chat before it sends sound. Voices you saved are only for you to choose.

Ask an agent to dub a clip into Khmer. It translates what is said, gives each speaker one of Kator's own voices, and Kator speaks the lines at their times with the original sound quiet underneath. To listen to the dub or change a line, select the clip and open **Dub** under **Voice**. Only the lines you change are spoken again. Lines you lock there stay as they are when the agent changes the dub. The voices do not follow the lips. If the clip has music, ask the agent to keep it: Kator takes the original voices out on your computer and leaves the music and effects. Singing goes with the voices, and a trace of them can stay. This needs the separation model from **Settings → Local AI**.

Switch between **Original** and **Translated** subtitles offline. Dub a selected clip from subtitles or a transcript, or add speech at the playhead. Speech you add goes straight onto the timeline, and **Ctrl+Z** takes it off again. Approve a dub in **Version history** (the clock button in the title bar).

**Export** saves an MP4 in `Kator Projects/Exports` in your home folder unless you choose another folder. Kator remembers your choice and tells you when the finished sound is too loud. You can also ask the agent in Kator's chat to export: it saves the whole project to the same folder, and the chat shows the progress and the finished file. Outside Full access, Kator asks you first. You can ask for a complete video and MP4 in one message, starting with an empty project or imported footage. If the edit needs review, export waits for you to apply it. An outside MCP agent can request export only with Full access in the active editor and no edit of its own awaiting review.

In **Agent**, choose **Accept** or **Reject** directly on a proposed edit. **Review** opens the detailed comparison and Before/After preview. **Propose edits** is the default. Choose an edit mode in the model menu of the message box or **Settings → Agents → Edit mode**. Kator saves the choice locally for all projects in this app profile. It applies to new requests and the one in progress, and stays in effect after you restart. Existing proposals still need your decision.

- **Propose edits** waits for your approval.
- **Auto edit** applies a single clean edit from a completed request.
- **Full access** also approves staging requests for edits and rough cuts, applies edits with repairs or warnings, and starts exports you ask for. The chat lists the warnings. It grants no extra shell, filesystem or media access.

Conflicts and errors always wait for you, and so do warnings outside Full access. Undo restores the preceding revision. A project can have several chats: **Chats** opens, renames or deletes one, and **New chat** starts another. While the agent works in one chat, the others can only be read. The agent keeps working when you open another project. The project list shows **Working**, **Needs approval** or **Done**, and its edit waits until you return. Chats are kept on this computer, not in the project folder. Expand a work summary for tool activity or an accepted edit for its revision. **Jump to latest** resumes following replies.

Speech processing and rendering run locally. Translation sends subtitle text to your provider. Agents can receive approved project context, and sound only when you allow it. Kator shares basic usage totals unless you turn them off. See [Privacy](PRIVACY.md).

For a missing engine, use **Repair Whisper** in Transcript or **Repair voice engine** in Speak. If repair fails, update or reinstall Kator.

Dub supports Fast, Balanced, Quality and Studio settings depending on installed models. The optional Drama voice pack stays local. Its recordings are excluded from the installer.

Basic usage stats are on by default after disclosure on the welcome screen. You can change the level under **Settings → Maintenance → Privacy and diagnostics**.

## Run from source

Requires Node.js 22.18+ (22.x), pnpm 11.20.0, Git, FFmpeg with libass (and librsvg for SVG logos), and ffprobe.

```sh
pnpm install
pnpm start
```

Open the printed address.

## Commands

Use a project from a terminal or a script without opening the editor. On the last page of the Windows installer, leave **Add the kator command to terminals** selected, then open a new terminal. The installed `kator` without a command opens the app. From source, after `pnpm build`, `kator` below stands for `node apps/server/dist/kator.js`.

| Command | What it does |
| --- | --- |
| `kator create <project-folder> [--media <media-folder>] [--name <name>] [--width <px> --height <px>] [--json]` | Creates a new or empty folder project and adds it to Recents. Empty projects start at 1920 × 1080 and 30 fps. Media projects link originals and infer the stage. Supply both even dimensions (16–7680) to override it. |
| `kator export <project-folder>` | Exports an MP4 to `Kator Projects/Exports` and prints its path. `--output <file.mp4>` chooses the file, `--overwrite` replaces it if it exists, and `--range 0:05-0:20` exports one part. |
| `kator import <project-folder> <file>...` | Adds media to the project. Files are linked, never copied or changed. |
| `kator info <project-folder>` | Shows the revision, length, size, tracks, missing media and edits waiting for review. |
| `kator list` | Shows recent projects. |
| `kator mcp [<project-folder>]` | Connects an AI agent. The agent runs this, not you: see [Connect an AI agent](#connect-an-ai-agent). |
| `kator --version` | Shows the version. |

- **Open projects:** a command uses the Kator that has the project open. Only one Kator can have a project open at a time.
- **Proposed edits:** an export leaves out edits you haven't accepted, and says so. No command accepts them.
- **Scripts:** add `--json` (not for `mcp`) to print one JSON object to stdout. Messages go to stderr. The exit code is 0 for success, 1 for failure (also when a file could not be imported), 2 for wrong usage and 130 when interrupted.
- **Installed app and source:** they keep separate settings and recent projects, and don't notice when the other has a project open.
- **Folder names:** `kator export` is always the command. For a project folder with that name, use `kator ./export`.

## Connect an AI agent

Use Kator from an agent you already have, such as a coding agent in a terminal. Open **Settings → Connect an agent**, copy the command and add it to the agent's MCP settings. That is the only step: there is no setting to turn on and no approval per project.

- **What the agent gets:** the same tools as Kator's own agent. It can read the project, look at pictures from the video, transcribe, translate captions and propose edits. It gets no shell or file access from Kator, and originals are never changed.
- **What it sees:** project and file names, titles, captions, transcripts and pictures from your video. The agent may send these to its own provider. Captions it translates go to the translation provider signed in to Kator.
- **Its edits** follow your edit mode. With **Propose edits**, they wait for your review in **Version history**. With **Auto edit** or **Full access**, Kator applies clean edits, and you can undo them. Conflicts wait for you, warnings do too unless you chose **Full access**, and so does every edit made while no window of the project is open. The agent is told whether its edit was applied. The history names the agent that made each edit.
- **Which project:** the open one. `kator mcp <project-folder>` works on that project only. The installed app starts when an agent first needs it. From source, start Kator yourself.
- **Disconnect:** the connected agent is named above the chat, with a **Disconnect** button. It stays away until it is restarted. To remove it for good, delete the command from its MCP settings.

**Supported agent:** Claude Code on Windows, tested with version 2.1.358 ([evidence](docs/evidence/mcp-claude-code-windows.md)). Other agents that use MCP may work but are untested. To connect Claude Code to the installed app, run this in PowerShell:

```powershell
claude mcp add --scope user kator -- "$env:LOCALAPPDATA\Kator\runtime\bin\kator.cmd" mcp
```

## Development checks

Run focused tests and the affected package’s typecheck. See [Contributing](CONTRIBUTING.md), [browser checks](apps/web/e2e/README.md), [desktop builds](apps/desktop/README.md) and [launch status](docs/launch-checklist.md).

PR checks select app suites from the changed paths. Run `pnpm test` for the full workspace or `pnpm --filter @kator/server test --shard=1/4` for one server shard. See [CI selection and timing](docs/07-testing-evaluation.md#ci-selection-and-timing).

[MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [Trademark policy](TRADEMARK.md) · [Security](SECURITY.md)
