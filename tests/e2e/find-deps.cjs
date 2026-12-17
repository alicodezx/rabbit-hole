// Locate Playwright and a Chromium build without requiring an npm install in
// this project (the extension itself has no package.json and no build step).
const path = require('path');
const fs = require('fs');
const os = require('os');

function versionOf(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version || '0';
  } catch {
    return null;
  }
}

function compareVersions(a, b) {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

/** PW_CORE, then a normal require, then the newest copy in the npx cache. */
function findPlaywrightDir() {
  if (process.env.PW_CORE) return process.env.PW_CORE;
  for (const name of ['playwright-core', 'playwright']) {
    try {
      return path.dirname(require.resolve(`${name}/package.json`));
    } catch { /* not installed here */ }
  }
  const caches = [
    process.env.npm_config_cache && path.join(process.env.npm_config_cache, '_npx'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'npm-cache', '_npx'),
    path.join(os.homedir(), '.npm', '_npx'),
  ].filter(Boolean);
  const found = [];
  for (const cache of caches) {
    let entries = [];
    try { entries = fs.readdirSync(cache); } catch { continue; }
    for (const e of entries) {
      for (const name of ['playwright-core', 'playwright']) {
        const dir = path.join(cache, e, 'node_modules', name);
        const v = versionOf(dir);
        if (v && !v.includes('alpha') && !v.includes('beta')) found.push({ dir, v });
      }
    }
  }
  found.sort((a, b) => compareVersions(b.v, a.v));
  return found[0]?.dir || null;
}

function findPlaywright() {
  const dir = findPlaywrightDir();
  if (!dir) {
    throw new Error(
      'Playwright not found. Run `npx playwright install chromium` once (it caches Playwright and a Chromium build), ' +
      'or set PW_CORE to a playwright-core folder.'
    );
  }
  return require(dir);
}

/** CHROMIUM_PATH, then the build this Playwright expects, then the newest cached Chromium. */
function findChromium(chromium) {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  try {
    const p = chromium.executablePath();
    if (p && fs.existsSync(p)) return p;
  } catch { /* fall through */ }
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'ms-playwright'),
    path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'),
    path.join(os.homedir(), '.cache', 'ms-playwright'),
  ].filter(Boolean);
  const bins = [
    ['chrome-win64', 'chrome.exe'], ['chrome-win', 'chrome.exe'], ['chrome-linux64', 'chrome'], ['chrome-linux', 'chrome'],
    ['chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'],
    ['chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'],
  ];
  for (const root of roots) {
    let dirs = [];
    try { dirs = fs.readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)); } catch { continue; }
    dirs.sort((a, b) => parseInt(b.split('-')[1], 10) - parseInt(a.split('-')[1], 10));
    for (const d of dirs) {
      for (const parts of bins) {
        const p = path.join(root, d, ...parts);
        if (fs.existsSync(p)) return p;
      }
    }
  }
  throw new Error('No Chromium build found. Run `npx playwright install chromium`, or set CHROMIUM_PATH.');
}

module.exports = { findPlaywright, findPlaywrightDir, findChromium };
