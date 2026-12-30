# Generated clips

An agent can make animated footage that a project does not have: it writes one web page, and Kator draws it into a video clip. The decision and its limits are in [ADR-GC-01](08-roadmap-decisions.md#adr-gc-01--generated-clips-drawn-by-a-sandboxed-browser-owner-approved-2026-12-26).

## Using it

1. Open **Settings → Local AI → Generated clips** and download the browser: about 115 MB from Google, 240 MB installed. Kator never downloads it on its own.
2. Ask the agent, for example "make a slow dark silk background for the first five seconds".
3. Review the edit as usual. The clip joins the project when you approve it.

To change a clip later, ask for the change. The agent reads the page the clip was made from, makes a new clip and puts it in the old one's place.

## What a page can do

- One self-contained HTML document of at most 24 KB, drawn at the size of the stage and the frame rate of the project, for 0.1 to 30 seconds. The clip is silent and opaque. Stages above 1920 × 1080 pixels are drawn with that many pixels and enlarged.
- Time follows the video. CSS and SVG animations, `requestAnimationFrame`, timers, `Date` and `performance.now` all move by one frame at a time, `window.seek(seconds)` is called for each frame if the page defines it, and `Math.random` repeats. The same page gives the same file on the same computer.
- Pictures of the project (PNG, JPEG or WebP, 8 MB each, 24 MB together) are shown with `kator-media:ASSET_ID`. Kator puts them into the page; they are not sent to the AI provider.
- The fonts of titles are there by name, in these weights: Inter (400, 600, 800), Noto Serif, Noto Sans Khmer and Noto Serif Khmer (400, 700). Kator gives a page only the ones it names, before its scripts run, so a canvas can use them at once. Any other font is whatever the computer has, and can look different elsewhere. Agents are told to use words here only where they belong to the footage, such as the labels of a chart.
- WebGL runs on the processor. In a test, a 1080p shader took about 30 seconds for four seconds of video.

## Files

`media/kator/generated-clips` in the project folder holds, under the SHA-256 of the video, the clip (`.mp4`), its page (`.html`) and its name (`.txt`). They move with the project. A clip the user rejects stays there; Kator does not clean the project folder on its own.

## Isolation

- Chrome's sandbox is always on. Kator has no setting that turns it off.
- Each clip gets a new browser with an empty profile, both removed afterwards. It gets no Kator address, key or environment variable, and is driven over pipes, so no port is opened.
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
