# Rabbit Hole tests

Two kinds of tests, both plain Node with no `npm install` in this project.

| Folder | What it covers | Needs |
| --- | --- | --- |
| `unit/` | The recorder's linking rules (with a fake `chrome` API and an in-memory database), the tidy tree layout, search and day grouping | Node 22+ |
| `e2e/` | The real extension loaded unpacked into Chromium, browsing a small local test site, with checks read straight from the extension's IndexedDB | Node 22+, Playwright and a Chromium build |

## Run

```sh
node tests/run-all.mjs            # everything (about 3 minutes)
node tests/run-all.mjs --unit     # unit tests only, a few seconds, no browser
node tests/run-all.mjs history    # only files whose name contains "history"
node tests/e2e/map.e2e.cjs        # one suite directly
```

`HEADED=1` shows the browser window while the end-to-end suites run.

## Playwright and Chromium

The end-to-end harness finds them by itself, in this order:

1. `PW_CORE` (path to a `playwright-core` folder) and `CHROMIUM_PATH` (browser executable), if set
2. a normally installed `playwright-core` / `playwright`
3. the newest copy in the npx cache, and the newest Chromium in the Playwright browser cache

If none is found, run this once:

```sh
npx playwright install chromium
```

Branded Google Chrome no longer loads unpacked extensions from the command line, so the tests use Playwright's Chromium.

## Output

Screenshots (map, popup, sidebar, options in light and dark) and exported files (`export.md`, `export.png`) are written to `<temp>/rabbit-hole-tests`, outside the extension folder, so they never end up in what Chrome loads. Set `RH_TEST_OUT` to change it.

## Suites

- `e2e/recorder.e2e.cjs`: links, new tabs, back/forward, reload, address-bar search, single-page apps, same URL twice, redirects, URL cleanup, `chrome://` pages, time spent, service worker restart, popup path and revisits, pause/resume, browser restart with session restore.
- `e2e/map.e2e.cjs`: tree rendering, current page and its path, no overlaps, tooltip, star, collapse/expand, opening pages, live updates, zoom and pan, keyboard, a 1,000-page session (load time, Fit, culling, frame times).
- `e2e/history.e2e.cjs`: trails grouped by day, switching, rename, star and filter, search and jump (including into collapsed branches), delete with cleanup, sidebar toggle, 1,000+ trails.
- `e2e/settings-export.e2e.cjs`: excluded sites (subdomains, back/forward, popup message), hiding earlier pages, auto-delete with confirmation, delete all data, Markdown and PNG export (including a 1,000-page tree).

## Known limits

- Scripts can't open the real toolbar popup, so the popup page is opened as a normal tab with its "current tab" pointed at the test tab. The page and its logic are the same.
- The pan smoothness check uses the median frame time and long tasks. Headless Chromium draws without a GPU, so its slowest frames vary from run to run.
- Incognito is not tested: the extension declares `"incognito": "not_allowed"`, so it never runs there.
