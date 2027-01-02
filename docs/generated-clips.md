# Generated clips

An agent can make animated footage that a project does not have: it writes one web page, and Kator draws it into a video clip. The decision and its limits are in [ADR-GC-01](08-roadmap-decisions.md#adr-gc-01--generated-clips-drawn-by-a-sandboxed-browser-owner-approved-2026-12-26).

## Using it

1. Open **Settings → Local AI → Generated clips** and download the browser: about 115 MB from Google, 240 MB installed. Kator never downloads it on its own.
2. Ask the agent, for example "make a slow dark silk background for the first five seconds".
3. Review the edit as usual. The clip joins the project when you approve it.

To change a clip later, ask for the change. The agent reads the page the clip was made from, makes a new clip and puts it in the old one's place.

## Background and subject as two clips

A page can mark its subject with `data-layer="subject"` (or `layer: 'subject'` in `kit.ink` and `kit.sculpt`), and agents are told to do so by default. Kator then makes two clips of the scene: the background, and the subject alone with transparency. They lie on two tracks, so either can be moved, changed or replaced without the other. Put over each other they give the picture of the whole page, including its light, grain and shadows.

- The subject is a VP9 `.webm`, as H.264 has no transparency. Its preview plays the original, not a proxy, so it takes more work from the processor than other footage. Export reads it with FFmpeg's `libvpx-vp9`, as FFmpeg's own VP9 decoder drops the transparency.
- Imported VP8 and VP9 files that state transparency (`alpha_mode`) are treated the same way.
- Film grain, vignette and tint over the subject stay in its clip. Over a much lighter or darker background they can look different from what is around them.
- When a proposed edit has titles and such subjects, Kator compares them on this computer, in small pictures four times a second. If the edge of a subject runs through a title for half a second or more, in a clearly different colour, the agent gets the warning `TITLE_OVER_SUBJECT` with a height that is free, if there is one. Like other warnings it does not block the edit. Titles and subjects that move by keyframes are not compared. `TITLES_IN_ONE_PLACE` names the headlines of three or more shots that sit in the same spot; two headlines are enough when every label of the film is in their corner too. Labels alone, and words that follow each other over one shot, may keep their place. `NARRATION_WITHOUT_CAPTIONS` names a film with three or more lines spoken by Kator and no visible captions.
- For a preview or clip of 3 seconds or more Kator compares small pictures about two seconds apart, on this computer. If all that changes can be explained by a camera that moves or zooms, or is faint, `notes` tells the agent that nothing happens in the shot. It never blocks a clip. The limits were set on the six shots of three films each and the three example scenes of the guide, so they can be wrong for other styles.
- `notes` also tells the agent of a large see-through circle or ellipse in one colour whose blur is under a quarter of its radius: it shows as a disc, not as light. Like the other notes it never stops a clip.
- While an agent makes a film from an empty timeline, `time` in a result tells it when to stop previewing or to stage its edit. If the turn fails before there is an edit, Kator stages the finished shots and the narration itself, for the user to accept.
- Kator draws clips in the background while the agent writes the next shot, two at once on a computer with 8 or more threads and about 16 GB of memory. Four short clips took 39 seconds that way, and 69 one after another. Stopping the agent stops them.
- Two layers are drawn by three browsers at once. One second of a 1080 × 1920 illustrated scene took 20 seconds, and 14 as one clip, on a 12-thread desktop computer.

## What a page can do

- One self-contained HTML document of at most 24 KB, drawn at the size of the stage and the frame rate of the project, for 0.1 to 30 seconds. The clip is silent, and opaque unless the page marks a subject. Stages above 1920 × 1080 pixels are drawn with that many pixels and enlarged.
- Time follows the video. CSS and SVG animations, `requestAnimationFrame`, timers, `Date` and `performance.now` all move by one frame at a time, `window.seek(seconds)` is called for each frame if the page defines it, and `Math.random` repeats. The same page gives the same file on the same computer.
- Pictures of the project (PNG, JPEG or WebP, 8 MB each, 24 MB together) are shown with `kator-media:ASSET_ID`. Kator puts them into the page; they are not sent to the AI provider.
- The fonts of titles are there by name, in these weights: Inter (400, 600, 800), Noto Serif, Noto Sans Khmer and Noto Serif Khmer (400, 700), Anton (400) and Playfair Display (400 to 900, also italic). Kator gives a page only the ones it names, before its scripts run, so a canvas can use them at once. Any other font is whatever the computer has, and can look different elsewhere. Agents are told to use words here only where they belong to the footage, such as the labels of a chart.
- A page that calls `kit.` gets Kator's scene kit ([scene-kit.ts](../apps/server/src/clips/scene-kit.ts)): a camera that moves layers by depth, easing, text reveals, dust, layers painted once (`kit.bake`) and a film finish. Kator adds it when drawing; the page that is kept does not hold it, so a clip made again with a newer Kator can look slightly different. The agent reads how to use it with `get_production_guide`, topic `svg_scene`.
- `kit.ink` ([ink-kit.ts](../apps/server/src/clips/ink-kit.ts)) is the default style for scenes and characters: smooth flat shapes and tapering limbs, shaded with sprayed dots. It is added only to pages that call it.
- `kit.sculpt` ([sculpt-kit.ts](../apps/server/src/clips/sculpt-kit.ts)) is for films where the user asks for 3D, and is added only to pages that call it. It draws bodies of limbs and balls with light, shadow, skin, fur and eyes, in plain JavaScript without a graphics card. A 1080×1920 frame took 0.8 to 1.1 seconds on the development computer.
- A 1080 × 1920 scene with three textured layers and the finish took about 0.4 seconds a frame on a 12-thread desktop computer, and a plain page 0.07. Turning the camera (`roll`) added about 0.2.
- WebGL runs on the processor. In a test, a 1080p shader took about 30 seconds for four seconds of video.

## Files

`media/kator/generated-clips` in the project folder holds, under the SHA-256 of the video, the clip (`.mp4`, or `.webm` for a subject), its page (`.html`) and its name (`.txt`). A scene of two clips also has a small video of the whole (`.whole.mp4`), which the editor shows while the agent works. They move with the project. A clip the user rejects stays there; Kator does not clean the project folder on its own.

## Isolation

- Chrome's sandbox is always on. Kator has no setting that turns it off.
- Each clip gets a new browser with an empty profile, or three for a clip in two layers, all removed afterwards. It gets no Kator address, key or environment variable, and is driven over pipes, so no port is opened.
- Every request except the page itself is refused. In addition, names do not resolve, the proxy does not exist, WebRTC may not use UDP directly, and a content security policy allows only what the page carries.
- One clip is drawn at a time. A page may take 20 seconds to load and 20 seconds for a frame, and a clip 15 minutes. Stopping the turn or closing Kator stops it. Opening another project does not, while the agent works.

Tests check this with a real browser when `KATOR_CLIP_BROWSER` names a `chrome-headless-shell` that the system allows to use its sandbox. CI installs Kator's own package on Windows and runs them there; elsewhere they are skipped. The same variable makes a development server use that browser.

## Linux: allowing the sandbox

Ubuntu 23.10 and later stop a downloaded browser from using its sandbox. An administrator can allow it for Kator's copy once. Replace the path with the **Folder** shown in the details of the package in Settings:

```
sudo tee /etc/apparmor.d/kator-clip-browser <<'PROFILE'
abi <abi/4.0>,
include <tunables/global>

profile kator-clip-browser /home/YOU/PATH/TO/models/clip-browser/chrome-headless-shell flags=(unconfined) {
  userns,
}
PROFILE
sudo apparmor_parser -r /etc/apparmor.d/kator-clip-browser
```

These steps follow the profile Ubuntu ships for Chrome. They have not been tried with Kator's own copy yet.

## Updating the browser

The version, sizes and SHA-256 digests are pinned per file in `apps/server/src/clips/clip-browser.ts`. Download the new zips, run `node scripts/pin-clip-browser.mjs <platform> <zip>` and copy the result. Installed copies of the old version then ask to be removed and installed again. Follow Chrome's security releases: this browser runs code nobody has checked.
