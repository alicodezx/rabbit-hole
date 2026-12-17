// URL helpers shared by the recorder and the UI pages.

const RECORDABLE_PROTOCOLS = new Set(['http:', 'https:', 'file:']);

/** Only ordinary web pages (and local files) are recorded. chrome://, chrome-extension://, about:, data:, etc. are not. */
export function isRecordableUrl(url) {
  if (!url) return false;
  try {
    return RECORDABLE_PROTOCOLS.has(new URL(url).protocol);
  } catch {
    return false;
  }
}

export function stripHash(url) {
  if (!url) return '';
  const i = url.indexOf('#');
  return i < 0 ? url : url.slice(0, i);
}

export function sameOrigin(a, b) {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/** Same origin and path; only the query string or hash differ. */
export function samePath(a, b) {
  try {
    const x = new URL(a), y = new URL(b);
    return x.origin === y.origin && x.pathname === y.pathname;
  } catch {
    return false;
  }
}

/**
 * Turn user input ("https://www.Chase.com/login", "*.bank.com", "mail.google.com")
 * into a bare domain ("chase.com", "bank.com", "mail.google.com"), or '' if invalid.
 */
export function normalizeSite(input) {
  let s = String(input || '').trim().toLowerCase();
  if (!s) return '';
  s = s.replace(/^\*\./, '');
  try {
    const host = new URL(s.includes('://') ? s : `http://${s}`).hostname;
    const bare = host.replace(/^www\./, '').replace(/\.$/, '');
    return /^[a-z0-9.-]+$/.test(bare) && !bare.startsWith('.') && !bare.includes('..') ? bare : '';
  } catch {
    return '';
  }
}

/** True if url is on one of the excluded domains or any of their subdomains. */
export function isExcludedUrl(url, sites) {
  if (!sites || !sites.length) return false;
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (!host) return false;
  return sites.some((d) => host === d || host.endsWith(`.${d}`));
}
