# Rabbit Hole

A Chrome extension that records how you move through the web and keeps each browsing session as a tree.

Starting fresh (typing a URL, opening a bookmark, searching from the address bar) creates the **root** of a new tree. Each link you follow becomes a **child** of the page you followed it from, whether it opens in the same tab or a new one. Later you can retrace exactly how you got somewhere.

Features: a recorder that follows the linking rules below, a toolbar popup showing how you reached the current page, a map that draws each session as an interactive tree, a history sidebar with search across every session, PNG and Markdown export, and privacy settings (excluded sites, auto-delete, delete everything).

## Using it

Click the toolbar icon to see the **path** from the start of the session to the page in the current tab, with the current page highlighted.

- **Click a step** to go to it. If a tab is already on that page, Rabbit Hole switches to that tab. Otherwise it opens the page in a new tab next to the current one. Ctrl-, Shift- or middle-click opens it in the background. Revisiting a step does not add a duplicate node: links you follow from it branch off the existing node.
- **Recording toggle:** pauses or resumes recording. While paused, nothing is recorded (not even time spent) and the toolbar icon shows an **off** badge.
- **Open full map** opens the tree view for this session, centred on the page you were on.
- **Settings** opens the options page. **Debug** shows all recorded data as plain text.

## Install (unpacked)

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select this folder (the one containing `manifest.json`).
4. Pin the extension from the puzzle-piece menu so the icon stays in the toolbar.

After changing any file, click the **reload** icon on the extension's card in `chrome://extensions`.

There is no build step, there are no dependencies, and nothing to install.

## The map

The map draws one session as a tree, from left (where you started) to right (where you went), with siblings in the order you opened them.

- The page you were on when you opened the map is highlighted, and the path that led to it is drawn in the accent colour.
- **Click** a page to open it (Ctrl-, Shift- or middle-click for a background tab). As in the popup, a page already open in a tab is switched to, and revisiting adds no duplicate.
- **Hover** for the full title, URL, when you visited it and how long you spent there.
- **Star** a page with the star in its top-right corner.
- **Collapse or expand** a branch with the round button on the right edge of a page. A collapsed page shows how many pages are hidden (+N). Collapsed state is saved.
- **Pan** by dragging, **zoom** with the scroll wheel or trackpad pinch, or use the toolbar: zoom buttons, **Fit** (whole tree) and **Current page**.
- Keyboard: Tab moves between pages; on a focused page, Enter opens it, S stars it and Space collapses it. Anywhere: + and − zoom, 0 fits, C goes to the current page, and the arrow keys pan.
- The map updates live while you browse.

### History and search

The sidebar on the left of the map lists every trail, newest first, grouped by the day it started (Today, Yesterday, Dec 15, ...). Each trail is named after the page it started from until you rename it.

- **Click** a trail to show it on the map.
- **Star** a trail to keep it handy; the **Starred** button filters the list to starred trails.
- **Rename** with the pencil. Enter saves, Escape cancels, and clearing the name goes back to the starting page's title.
- **Delete** with the bin, then confirm. The trail and all its pages are removed. A tab still showing one of those pages simply starts a new trail with its next link.
- **Search** (press / to jump there) looks through every page of every trail by title or URL. Every word you type must match. Repeat visits to the same page in one trail show once, with a visit count. Pick a result to switch to its trail and jump to that page. It is outlined and focused, and if it sits inside a collapsed branch it is shown without expanding the branch for good.
- Press \ (or the button at the top left) to hide or show the sidebar; the choice is remembered.

### Export

**Export** in the map's toolbar offers:

- **Download image (PNG):** the tree as it appears on the map (collapsed branches stay collapsed), with the trail's name, start time and page count, in the current light or dark theme. Images are drawn at 2x for sharpness. Very large trees are scaled down to stay within the browser's image size limits.
- **Download links (Markdown):** the whole trail as a nested list of links, collapsed branches included, with stars and time spent.
- **Copy links as Markdown:** the same list on the clipboard.

Files go to your normal downloads folder. Exporting needs no extra permission and makes no network requests.

## Settings

Open them from the popup (**Settings**), the map (gear icon), or **Details → Extension options** in `chrome://extensions`.

- **Recording:** pause or resume (same as the popup switch).
- **Excluded sites:** sites that are never recorded, such as your bank or email. Type a domain (`mybank.com`) or paste any address from the site. Subdomains are excluded too, so `google.com` also covers `mail.google.com`. A trail stops at an excluded page, and the page after it starts a new trail, so nothing links across it. Excluded pages are not kept even in a tab's back/forward memory.
  - If pages from that site were recorded before you excluded it, the list says how many and offers **Hide N recorded pages**. This erases their titles, addresses and icons; they remain in their trails as *Hidden page* so the shape of each trail (and the pages after them) survives. Hidden pages can't be opened or found by search.
- **Auto-delete** (off by default): delete trails you haven't touched in N days. Starred trails are kept unless you untick that option. If turning it on would delete trails right away, you are asked first. It runs when the browser starts and about once an hour while you browse.
- **Your data:** how many trails and pages are stored and how much disk space they use, plus **Delete all data** (with confirmation). This removes every trail and page but keeps your settings.

## Performance

Large trees stay smooth. Only the pages on or near the screen are drawn, and when zoomed far out pages are drawn as simple outlines without text. Tested with 1,000-page sessions, layout takes about 15 ms and panning holds 60 frames per second.

## How recording works

| What you do | What gets recorded |
| --- | --- |
| Click a link in the same tab | New child of the tab's current page |
| Open a link in a new tab or window (middle-click, Ctrl+click, `target=_blank`) | New child of the **source** tab's current page |
| Type a URL, use a bookmark, search from the address bar, click a new-tab-page tile | New session (new root) |
| Back / forward | No new node: the tab's pointer moves to the existing node |
| Reload | Nothing |
| Single-page-app navigation (YouTube, etc.) | New child, but the same URL twice in a row is recorded only once |
| Visit the same URL twice in one session | Two separate nodes, because the path matters |
| Subframes, `chrome://`, `chrome-extension://`, `about:` pages | Never recorded |
| Incognito tabs | Never recorded (the extension also refuses to run in incognito) |

Also handled:

- **JavaScript and meta-refresh redirects** soon after a page loads update that page's node instead of adding a step.
- **Time spent** is counted only while the tab is the active tab of the focused Chrome window. A single uninterrupted span is capped at one hour, so a computer left asleep does not add hours of time.
- **Service worker restarts.** Chrome can stop the background worker at any time. All state (each tab's current node, its back/forward trail, the running timer) is stored in IndexedDB and reread on every event.
- **Closed tabs, Reopen closed tab, browser restart, extension reload.** When a tab closes, its position is remembered (for 30 days, up to 200 entries). A restored tab showing the same URL is reconnected to its old node, so links you follow from it continue the same tree.

## Permissions and why

| Permission | Why it is needed |
| --- | --- |
| `webNavigation` | To see when a page commits, how you got there (link, typed, bookmark, back/forward, reload) and when a link opens a new tab. This is the core of the recorder. |
| `tabs` | To read each tab's title, URL and favicon so nodes have names, and to know which tab is active for time tracking. |
| `storage` | Only `chrome.storage.session`, an in-memory flag that tells the extension whether the browser has restarted (tab ids are reused after a restart). |
| `unlimitedStorage` | So large browsing histories in IndexedDB are not cut off by the default storage quota. |
| `favicon` | To show site icons from Chrome's own local favicon cache (`_favicon/`). This is how icons appear without the extension ever fetching them from websites. |

Not requested: `downloads` (exports use an ordinary download link), `history`, `bookmarks`, `idle`, `alarms`, any host permissions or content scripts.

No host permissions are requested. The extension never reads or changes page content.

## Privacy

- Everything is stored **locally** in your browser's IndexedDB for this extension.
- **Nothing is ever sent over the network.** There are no analytics, no telemetry, no remote code and no external libraries.
- Incognito browsing is never recorded.
- Site icons come from Chrome's local favicon cache, so viewing your trails makes no requests to the sites you visited.
- Exclude sensitive sites so they are never recorded, hide pages recorded before you excluded a site, turn on auto-delete, or delete everything at any time from Settings.
- Exports are created inside the extension and saved through the browser's normal download, nowhere else.

## Project layout

```
manifest.json
background/
  service-worker.js   registers listeners and runs every handler through one serial queue
  recorder.js         the linking rules: sessions, nodes, tab pointers, time tracking
lib/
  db.js               IndexedDB wrapper (sessions, nodes, tabs, meta stores)
  url.js              URL helpers (what is recordable, hash stripping)
  format.js           display helpers (favicons, durations, dates)
ui/theme.css          shared colours and controls, automatic light/dark
popup/                toolbar popup: path to the current page, pause toggle
options/              settings: pause, excluded sites, auto-delete, delete all data
map/
  map.js              map page controller (data, interactions, tooltip, live updates)
  sidebar.js          trail list (grouped by day, rename, star, delete) and search results
  search.js           search and grouping (pure, no DOM)
  layout.js           tidy tree layout (pure, no DOM)
  render.js           SVG drawing with viewport culling
  export.js           PNG and Markdown export
  viewport.js         pan and zoom
debug/                plain-text view of all recorded data
icons/                placeholder icons (16, 48, 128 px)
tests/                unit and end-to-end tests (not used by the extension itself)
```

## Testing

```sh
node tests/run-all.mjs          # unit tests, then the extension in a real Chromium
node tests/run-all.mjs --unit   # just the unit tests, no browser
```

No `npm install` is needed. The end-to-end tests find Playwright and Chromium on their own (or run `npx playwright install chromium` once). See [tests/README.md](tests/README.md) for details.

## Data model

- **Session**: `id, rootNodeId, title, customName, createdAt, updatedAt, starred, nodeCount`
- **Node**: `id, sessionId, parentId, url, title, faviconUrl, tabId, visitedAt, timeSpentMs, starred, collapsed, transition` (plus `redacted` for hidden pages)
- **Settings** (in the `meta` store): `paused, excludedSites, autoDeleteDays, autoDeleteKeepStarred`
- **Tab pointer**: `tabId, nodeId, sessionId, pendingParentId, trail, trailIndex`. `trail` mirrors the tab's back/forward list so back/forward can find the right node even when the same URL appears more than once.
