// Small display helpers shared by the extension pages.

/** Favicon from Chrome's local favicon cache (needs the "favicon" permission). No network request. */
export function faviconSrc(pageUrl, size = 32) {
  const u = new URL(chrome.runtime.getURL('/_favicon/'));
  u.searchParams.set('pageUrl', pageUrl);
  u.searchParams.set('size', String(size));
  return u.toString();
}

export function hostOf(url) {
  if (!url) return '';
  try {
    const u = new URL(url);
    if (u.protocol === 'file:') return 'local file';
    return u.hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export const HIDDEN_TITLE = 'Hidden page';

export function displayTitle(node) {
  if (node.redacted) return HIDDEN_TITLE;
  return node.title || hostOf(node.url) || node.url || 'Untitled page';
}

export function fmtDuration(ms) {
  if (!ms || ms < 1000) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function fmtWhen(ms) {
  const d = new Date(ms);
  const today = new Date();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `today, ${time}`;
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `yesterday, ${time}`;
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

export const sessionName = (s) => s.customName || s.title || 'Untitled trail';

/** Safe file name from a session name, e.g. "how-do-octopuses-think-2026-12-17". */
export function fileBaseName(session) {
  const slug = sessionName(session).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'trail';
  const d = new Date(session.createdAt);
  const pad = (n) => String(n).padStart(2, '0');
  return `${slug}-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
