// Service worker entry point. Listeners are registered synchronously at the top
// level so Chrome can wake the worker for them; every handler runs through the
// recorder's serial queue and reads its state from IndexedDB.

import * as recorder from './recorder.js';

const { enqueue } = recorder;

/** Queue a task, then refresh time tracking and tell open pages that data changed. */
function run(label, fn, { retime = true } = {}) {
  return enqueue(label, async () => {
    await fn();
    if (retime) await recorder.retime();
    recorder.notifyChanged();
  });
}

// Rebuild per-tab state from storage whenever the worker starts.
run('init', recorder.init, { retime: false });

/* ---------------------------------------------------------- navigation */

chrome.webNavigation.onCommitted.addListener((d) => {
  run('onCommitted', () => recorder.onCommitted(d));
});

chrome.webNavigation.onHistoryStateUpdated.addListener((d) => {
  if (d.frameId !== 0) return;
  run('onHistoryStateUpdated', () => recorder.onHistoryStateUpdated(d));
});

chrome.webNavigation.onCreatedNavigationTarget.addListener((d) => {
  run('onCreatedNavigationTarget', () => recorder.onCreatedNavigationTarget(d), { retime: false });
});

/* ---------------------------------------------------------------- tabs */

chrome.tabs.onCreated.addListener((tab) => {
  run('tabs.onCreated', () => recorder.onTabCreated(tab), { retime: false });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  // tabs.onUpdated is chatty; only queue the changes we use.
  if (!('url' in changeInfo) && !('title' in changeInfo) && !('favIconUrl' in changeInfo)
      && changeInfo.status !== 'complete') return;
  run('tabs.onUpdated', () => recorder.onTabUpdated(tabId, changeInfo, tab), {
    retime: 'url' in changeInfo,
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  run('tabs.onRemoved', () => recorder.onTabRemoved(tabId));
});

chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  run('tabs.onReplaced', () => recorder.onTabReplaced(addedTabId, removedTabId));
});

chrome.tabs.onActivated.addListener(() => {
  run('tabs.onActivated', async () => {});
});

chrome.windows.onFocusChanged.addListener(() => {
  run('windows.onFocusChanged', async () => {});
});

/* ------------------------------------------------------------------ UI */

// Messages from extension pages. Writes go through the same queue as navigation
// events so they never interleave with the recorder.
const commands = {
  'rh:wipe': () => recorder.wipeAll(),
  'rh:setPaused': (msg) => recorder.setPaused(msg.paused),
  'rh:updateNode': (msg) => recorder.updateNode(msg.nodeId, msg.patch),
  'rh:updateSession': (msg) => recorder.updateSession(msg.sessionId, msg.patch),
  'rh:deleteSessions': (msg) => recorder.deleteSessions(msg.sessionIds || []),
  'rh:setSettings': (msg) => recorder.setSettings(msg.patch),
  'rh:redactSite': (msg) => recorder.redactSite(msg.domain),
  'rh:open': (msg) => recorder.openNode(msg.nodeId, { fromTabId: msg.fromTabId, active: msg.active !== false }),
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const command = commands[msg?.type];
  if (!command || sender.id !== chrome.runtime.id) return false;
  let result;
  run(msg.type, async () => { result = await command(msg); })
    .then(() => sendResponse(result ?? { ok: true }));
  return true; // async response
});
