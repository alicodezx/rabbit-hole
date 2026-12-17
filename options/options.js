// Options page: pause, excluded sites, auto-delete, delete all data.
// Reads from IndexedDB; every change goes through the service worker so it is
// serialised with the recorder.

import * as db from '../lib/db.js';
import { normalizeSite, isExcludedUrl } from '../lib/url.js';

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);

const DEFAULTS = { paused: false, excludedSites: [], autoDeleteDays: 0, autoDeleteKeepStarred: true };
let settings = { ...DEFAULTS };
let nodes = [];
let sessions = [];

function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('aria-') || k.startsWith('data-')) e.setAttribute(k, v);
    else e[k] = v;
  }
  for (const c of children) if (c != null) e.append(c);
  return e;
}

async function load() {
  settings = { ...DEFAULTS, ...(await db.getMeta('settings', {})) };
  [nodes, sessions] = await Promise.all([db.getAll('nodes'), db.getAll('sessions')]);
}

/* ------------------------------------------------------------ recording */

function renderRecording() {
  $('rec-toggle').checked = !settings.paused;
  $('rec-label').textContent = settings.paused ? 'Paused' : 'On';
}
$('rec-toggle').addEventListener('change', async () => {
  await send({ type: 'rh:setPaused', paused: !$('rec-toggle').checked });
  await refresh();
});

/* -------------------------------------------------------- excluded sites */

function recordedCount(domain) {
  return nodes.filter((n) => !n.redacted && isExcludedUrl(n.url, [domain])).length;
}

function renderExcluded() {
  const list = $('exclude-list');
  list.replaceChildren();
  if (!settings.excludedSites.length) {
    list.append(el('li', { class: 'empty', textContent: 'No sites excluded yet.' }));
    return;
  }
  for (const d of settings.excludedSites) {
    const count = recordedCount(d);
    const info = el('span', { class: 'site' }, d);
    if (count) info.append(el('small', { textContent: `${count} page${count === 1 ? ' was' : 's were'} recorded before you excluded it` }));
    const li = el('li', {}, info);
    if (count) {
      const hide = el('button', { type: 'button', class: 'btn small', textContent: `Hide ${count} recorded page${count === 1 ? '' : 's'}` });
      hide.title = 'Erase their titles and addresses. The trails keep their shape, with "Hidden page" in their place.';
      hide.addEventListener('click', async () => {
        hide.disabled = true;
        await send({ type: 'rh:redactSite', domain: d });
        await refresh();
      });
      li.append(hide);
    }
    const remove = el('button', { type: 'button', class: 'link-btn', textContent: 'Remove', 'aria-label': `Stop excluding ${d}` });
    remove.addEventListener('click', async () => {
      await send({ type: 'rh:setSettings', patch: { excludedSites: settings.excludedSites.filter((x) => x !== d) } });
      await refresh();
    });
    li.append(remove);
    list.append(li);
  }
}

$('exclude-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('exclude-input');
  const err = $('exclude-error');
  const domain = normalizeSite(input.value);
  if (!domain) {
    err.textContent = 'That doesn’t look like a website. Try something like mybank.com.';
    err.hidden = false;
    return;
  }
  err.hidden = true;
  if (!settings.excludedSites.includes(domain)) {
    await send({ type: 'rh:setSettings', patch: { excludedSites: [...settings.excludedSites, domain] } });
  }
  input.value = '';
  await refresh();
  input.focus();
});

/* ------------------------------------------------------------ auto-delete */

let autoPending = false; // an inline "delete N now?" is showing; live refreshes must not reset it

function renderAuto() {
  if (autoPending) return;
  const on = settings.autoDeleteDays > 0;
  $('auto-on').checked = on;
  if (on) $('auto-days').value = settings.autoDeleteDays;
  $('auto-keep-starred').checked = settings.autoDeleteKeepStarred;
  $('auto-status').replaceChildren();
  $('auto-status').textContent = on
    ? `On: trails untouched for ${settings.autoDeleteDays} day${settings.autoDeleteDays === 1 ? '' : 's'} are deleted${settings.autoDeleteKeepStarred ? ', except starred ones' : ''}.`
    : 'Off: trails are kept until you delete them.';
}

async function saveAuto(force = false) {
  const on = $('auto-on').checked;
  const days = Math.max(1, Math.min(3650, Math.floor(Number($('auto-days').value) || 30)));
  if (on) {
    const cutoff = Date.now() - days * 86400000;
    const keepStarred = $('auto-keep-starred').checked;
    const doomed = sessions.filter((s) => s.updatedAt < cutoff && !(keepStarred && s.starred)).length;
    if (doomed && !force) {
      // Turning this on would delete trails right away: confirm inline first.
      const yes = el('button', { type: 'button', class: 'btn btn-danger small', textContent: `Delete ${doomed} now` });
      const no = el('button', { type: 'button', class: 'btn small', textContent: 'Cancel' });
      yes.addEventListener('click', () => { autoPending = false; saveAuto(true); });
      no.addEventListener('click', () => { autoPending = false; renderAuto(); });
      autoPending = true;
      $('auto-status').replaceChildren(el('span', { class: 'confirm-box inline' },
        `${doomed} trail${doomed === 1 ? ' is' : 's are'} older than that and will be deleted right away. `, yes, ' ', no));
      return;
    }
  }
  await send({
    type: 'rh:setSettings',
    patch: { autoDeleteDays: on ? days : 0, autoDeleteKeepStarred: $('auto-keep-starred').checked },
  });
  await refresh();
}
for (const id of ['auto-on', 'auto-days', 'auto-keep-starred']) {
  $(id).addEventListener('change', () => {
    // Changing the number while auto-delete is off just prepares it.
    if (id !== 'auto-on' && !$('auto-on').checked) return;
    saveAuto();
  });
}

/* --------------------------------------------------------------- data */

function fmtBytes(b) {
  if (!b) return '0 KB';
  if (b < 1024 * 1024) return `${Math.max(1, Math.round(b / 1024))} KB`;
  return `${(b / 1024 / 1024).toFixed(1)} MB`;
}

async function renderData() {
  let usage = '';
  try {
    const est = await navigator.storage.estimate();
    usage = ` Using about ${fmtBytes(est.usage)} of disk space.`;
  } catch { /* estimate not available */ }
  $('data-stats').textContent = `${sessions.length} trail${sessions.length === 1 ? '' : 's'} and ${nodes.length} page${nodes.length === 1 ? '' : 's'} recorded.${usage}`;
}

function showWipeButton() {
  const btn = el('button', { type: 'button', id: 'wipe', class: 'btn danger-outline', textContent: 'Delete all data…' });
  btn.addEventListener('click', showWipeConfirm);
  $('wipe-area').replaceChildren(btn);
}

function showWipeConfirm() {
  const yes = el('button', { type: 'button', class: 'btn btn-danger', textContent: 'Delete everything' });
  const no = el('button', { type: 'button', class: 'btn', textContent: 'Cancel' });
  yes.addEventListener('click', async () => {
    yes.disabled = true;
    await send({ type: 'rh:wipe' });
    await refresh();
    showWipeButton();
    $('data-stats').textContent = 'All trails deleted. ' + $('data-stats').textContent;
  });
  no.addEventListener('click', () => { showWipeButton(); $('wipe').focus(); });
  $('wipe-area').replaceChildren(el('div', { class: 'confirm-box', role: 'alertdialog', 'aria-label': 'Confirm deleting all data' },
    el('p', {}, 'Delete all ', el('b', { textContent: `${sessions.length} trails and ${nodes.length} pages` }), '? This can’t be undone. Your settings are kept.'),
    el('div', { class: 'confirm-actions' }, yes, no)
  ));
  no.focus();
}
$('wipe').addEventListener('click', showWipeConfirm);

/* ---------------------------------------------------------------- run */

async function refresh() {
  await load();
  renderRecording();
  renderExcluded();
  renderAuto();
  await renderData();
}

let timer = null;
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== 'rh:changed') return;
  clearTimeout(timer);
  timer = setTimeout(refresh, 400);
});

refresh();
