# Course Compass

A Chrome side-panel extension that searches your Coursera lecture transcripts locally.

## Code

| Path | Role |
|---|---|
| `manifest.json` | Extension manifest (MV3): permissions, side panel, background worker |
| `src/coursera_search_app/panel.html` / `panel.css` / `panel.js` | Side panel UI: follows the active tab, loads transcripts, renders results |
| `src/coursera_search_app/coursera.js` | The only file that talks to Coursera: course outline and transcript APIs, VTT parsing, video seek |
| `src/coursera_search_app/context.js` | Pure logic: URL → course/module, search scope, missing lectures |
| `src/coursera_search_app/library.js` | Storage records → searchable passages |
| `src/coursera_search_app/search.js` | MiniSearch index, phrase-first ranking, snippets |
| `src/coursera_search_app/background.js` | Opens the panel on toolbar click |
| `src/vendor/` | Bundled MiniSearch 7.2.0 (MIT) |
| `scripts/build.mjs` | Optional: copies runtime files to `dist/course-compass/` |

## Add to Chrome

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the `web_app/` folder (the one with `manifest.json`).
3. Pin Course Compass from the Extensions menu.

After pulling new code, click **Reload** on the extension card and reopen the panel.

## Build (optional)

No build step is required: `web_app/` itself is the extension. To produce a clean copy without docs and scripts (Node 16.7+):

```bash
node scripts/build.mjs
```

Then load `dist/course-compass/` instead.

## Usage

1. Sign in to Coursera in Chrome.
2. Open any page of a course and click the toolbar icon.
3. The panel downloads that course's transcripts automatically (a few seconds per course), current module first.
4. Search within **Current chapter** or **Entire course**; click **Open at m:ss** to jump into the video.

Only courses you open are loaded. On the Coursera home page you can search across courses loaded before.

## Data

Everything stays on your machine in `chrome.storage.local`, nothing is uploaded:

- `course:<slug>`: course outline
- `lecture:<slug>/<lectureId>`: transcript passages

Inspect: right-click the panel → **Inspect** → Console → `await chrome.storage.local.get(null)`.

On disk (Windows): `%LOCALAPPDATA%\Google\Chrome\User Data\Default\Local Extension Settings\<extension-id>\`. The ID of an unpacked extension depends on its folder path, so loading from a different folder starts with empty storage. Removing the extension deletes the data.
