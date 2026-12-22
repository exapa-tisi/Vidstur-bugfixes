# Vidstur-bugfixes

Chromium extension that works around client-side bugs on https://vidstur.com, and an explanation of each bug and how it is fixed.

This is an unofficial project. It was built and tested on Brave; other Chromium browsers (version 111 or later) should work but are untested.

## Install

1. Download or clone this repository and keep it somewhere permanent. The browser runs the extension from that folder.
2. Open `brave://extensions` (or `chrome://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and choose the `vidstur-fixer` folder.
4. Reload any open Vidstur tabs.

Click the extension's icon to turn fixes on or off, change the sidebar length, and see what it has fixed on the current page. Reload the page after changing a setting.

## Bugs and fixes

Bugs were found by reading the site's JavaScript and by running the live site in Brave in December 2026. All fixes are in [`vidstur-fixer/page.js`](vidstur-fixer/page.js).

### Playback

**Clicking a loading video stops it**
- Cause: a video that is still loading already counts as "playing", so the click pauses it. The site then treats the interrupted `play()` as blocked autoplay and can restart the video muted.
- Fix: the first click before the first frame is ignored as a pause. Click again to really pause. A `play()` interrupted by a source change is retried with sound, and the site can't restart a video you paused.

**A decode error kills the video**
- Cause: the normal video player only handles fatal *network* errors from hls.js. Fatal media errors are ignored.
- Fix: calls `recoverMediaError()`, up to three times in a row, and resumes playback.

**A failed playlist download kills the video**
- Cause: the site responds with `startLoad()`, which does nothing when the playlist itself never loaded.
- Fix: loads the playlist again, waiting longer between attempts (up to six), and waits if you are offline.

**A stalled video stays stalled**
- Cause: the normal player has no watchdog. The live player does.
- Fix: if the picture, buffer and download all stop for 8 seconds, loading is restarted. If that doesn't help, the player is rebuilt.

**A working video says "Video Deleted"**
- Cause: any failed `/videodata` request, even one dropped connection, shows that message.
- Fix: failed requests are retried twice before the site sees the error.

### Performance

**Watch pages lag and stutter**
- Cause: `/getvideos` returns every video on the site (3,428 videos, 3.4 MB when tested). The page puts them all in the sidebar and redraws them several times a second during playback.
- Fix: the response is cut off after 60 videos. The popup offers 30, 60, 120 or 250.

Two runs each on the same video, with ads skipped:

| | Without | With |
|---|---|---|
| Main thread busy | 106% | 37–56% |
| DOM nodes | about 68,000 | about 5,900 |
| Video played in 7 seconds | 5.8–6.0 s | 7.0 s |

**Background tabs keep refreshing the live list**
- Cause: the home page requests it every 12 seconds, even when hidden.
- Fix: those requests wait until the tab is visible. Identical requests made at the same time share one download.

### Navigation

**Middle-click and Ctrl+click don't open videos in a new tab**
- Cause: video cards are not links.
- Fix: the extension finds the card's video and opens it in a background tab.

## Known limits

- Not tested while signed in, or for resuming after the internet connection drops.
- It can't fix slow Vidstur servers. Ads are left alone.
- The fixes depend on how the site works today, so a redesign could break some of them.

## Files

| File | Purpose |
|---|---|
| `vidstur-fixer/page.js` | The fixes, run inside the Vidstur page |
| `vidstur-fixer/bridge.js` | Passes settings and the fix log between the page and the popup |
| `vidstur-fixer/popup.html`, `popup.js` | Settings popup |
| `vidstur-fixer/manifest.json` | Extension definition. The only permission is `storage` |

The extension runs only on `https://vidstur.com` and sends no data anywhere else.
