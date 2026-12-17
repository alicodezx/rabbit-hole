// Sidebar: past sessions grouped by day (rename, star, delete) and search results.
// Owns its DOM; reports user intent through callbacks.

import { faviconSrc, hostOf, displayTitle, sessionName, fmtWhen } from '../lib/format.js';
import { groupByDay, highlightParts, parseQuery } from './search.js';

const ICONS = {
  star: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.8l1.85 3.9 4.25.5-3.15 2.9.85 4.2L8 11.2l-3.8 2.1.85-4.2L1.9 6.2l4.25-.5z"/></svg>',
  rename: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 2.5l3 3L6 13H3v-3z"/></svg>',
  trash: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4"/></svg>',
};

const PAGE = 300; // sessions rendered before "Show older trails"

function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v; // only used with the static ICONS above
    else if (k.startsWith('aria-') || k.startsWith('data-') || k === 'role') e.setAttribute(k, v);
    else e[k] = v;
  }
  for (const c of children) if (c != null) e.append(c);
  return e;
}

function marked(text, terms) {
  const frag = document.createDocumentFragment();
  for (const p of highlightParts(text, terms)) frag.append(p.match ? el('mark', { textContent: p.text }) : p.text);
  return frag;
}

/**
 * @param {object} dom       { list, results, search, starredFilter, count }
 * @param {object} on        { openSession(id), jump(node), rename(id, name), star(id, bool), remove(id), search(query) }
 */
export function createSidebar(dom, on) {
  let sessions = [];
  let activeId = null;
  let limit = PAGE;
  let starredOnly = false;
  let confirmingId = null;
  let editingId = null;

  /* ------------------------------------------------------- session list */

  function sessionItem(s) {
    const pages = s.nodeCount || 0;
    const item = el('div', {
      class: `session-item${s.id === activeId ? ' active' : ''}${s.starred ? ' starred' : ''}`,
      role: 'listitem',
      'data-id': s.id,
    });

    if (confirmingId === s.id) {
      item.classList.add('confirming');
      const yes = el('button', { type: 'button', class: 'btn btn-danger small', textContent: 'Delete' });
      const no = el('button', { type: 'button', class: 'btn small', textContent: 'Cancel' });
      yes.addEventListener('click', () => { confirmingId = null; on.remove(s.id); });
      no.addEventListener('click', () => { confirmingId = null; render(); });
      item.append(
        el('p', { class: 'confirm-text' }, 'Delete ', el('strong', { textContent: `“${sessionName(s)}”` }), ` and its ${pages} page${pages === 1 ? '' : 's'}? This can’t be undone.`),
        el('div', { class: 'confirm-actions' }, yes, no)
      );
      queueMicrotask(() => no.focus());
      return item;
    }

    if (editingId === s.id) {
      const input = el('input', { type: 'text', class: 'rename-input', value: sessionName(s), maxLength: 200, 'aria-label': 'Trail name' });
      let done = false;
      const finish = (save) => {
        if (done) return;
        done = true;
        editingId = null;
        const value = input.value.trim();
        // Saving the default title (or nothing) clears the custom name.
        if (save) on.rename(s.id, value === s.title ? '' : value);
        render();
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') finish(true);
        else if (e.key === 'Escape') finish(false);
      });
      input.addEventListener('blur', () => finish(true));
      item.append(input);
      queueMicrotask(() => { input.focus(); input.select(); });
      return item;
    }

    const time = new Date(s.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const main = el('button', { type: 'button', class: 'si-main', title: sessionName(s) },
      el('span', { class: 'si-title', textContent: sessionName(s) }),
      el('span', { class: 'si-meta', textContent: `${time} · ${pages} page${pages === 1 ? '' : 's'}` })
    );
    if (s.id === activeId) main.setAttribute('aria-current', 'true');
    main.addEventListener('click', () => on.openSession(s.id));

    const star = el('button', { type: 'button', class: 'icon star-btn', html: ICONS.star, title: s.starred ? 'Unstar' : 'Star', 'aria-label': `Star “${sessionName(s)}”`, 'aria-pressed': String(!!s.starred) });
    star.addEventListener('click', () => on.star(s.id, !s.starred));
    const rename = el('button', { type: 'button', class: 'icon', html: ICONS.rename, title: 'Rename', 'aria-label': `Rename “${sessionName(s)}”` });
    rename.addEventListener('click', () => { editingId = s.id; confirmingId = null; render(); });
    const del = el('button', { type: 'button', class: 'icon danger', html: ICONS.trash, title: 'Delete', 'aria-label': `Delete “${sessionName(s)}”` });
    del.addEventListener('click', () => { confirmingId = s.id; editingId = null; render(); });

    item.append(main, el('div', { class: 'si-actions' }, star, rename, del));
    return item;
  }

  function render() {
    const visible = starredOnly ? sessions.filter((s) => s.starred) : sessions;
    const shown = visible.slice(0, limit);
    const frag = document.createDocumentFragment();
    for (const g of groupByDay(shown)) {
      frag.append(el('h3', { class: 'group' }, g.relative ? `${g.relative} · ` : '', g.label));
      const list = el('div', { role: 'list' });
      for (const s of g.sessions) list.append(sessionItem(s));
      frag.append(list);
    }
    if (!visible.length) {
      frag.append(el('p', { class: 'list-empty', textContent: starredOnly ? 'No starred trails yet. Star a trail to keep it handy.' : 'No trails yet. Browse the web and they’ll appear here.' }));
    }
    if (visible.length > limit) {
      const more = el('button', { type: 'button', class: 'btn more', textContent: `Show older trails (${visible.length - limit} more)` });
      more.addEventListener('click', () => { limit += PAGE; render(); });
      frag.append(more);
    }
    dom.list.replaceChildren(frag);
    dom.count.textContent = `${sessions.length} trail${sessions.length === 1 ? '' : 's'}`;
  }

  dom.starredFilter.addEventListener('click', () => {
    starredOnly = !starredOnly;
    dom.starredFilter.setAttribute('aria-pressed', String(starredOnly));
    render();
  });

  /* ---------------------------------------------------- search results */

  function showResults(query, { total, results }, sessionsById) {
    const terms = parseQuery(query);
    const frag = document.createDocumentFragment();
    frag.append(el('p', { class: 'results-count', textContent: total ? `${total} page${total === 1 ? '' : 's'} match${total === 1 ? 'es' : ''}${total > results.length ? `, showing the best ${results.length}` : ''}` : `No pages match “${query.trim()}”.` }));
    const list = el('div', { role: 'list' });
    for (const { node, visits } of results) {
      const s = sessionsById.get(node.sessionId);
      const meta = `${hostOf(node.url)} · ${s ? sessionName(s) : 'trail'} · ${fmtWhen(node.visitedAt)}${visits > 1 ? ` · ${visits} visits` : ''}`;
      const btn = el('button', { type: 'button', class: 'result', title: `${displayTitle(node)}\n${node.url}` },
        el('img', { src: faviconSrc(node.url, 32), alt: '', width: 16, height: 16 }),
        el('span', { class: 'r-text' },
          el('span', { class: 'r-title' }, marked(displayTitle(node), terms)),
          el('span', { class: 'r-url' }, marked(node.url, terms)),
          el('span', { class: 'r-meta', textContent: meta })
        )
      );
      btn.addEventListener('click', () => on.jump(node));
      list.append(el('div', { role: 'listitem' }, btn));
    }
    frag.append(list);
    dom.results.replaceChildren(frag);
  }

  let searchTimer = null;
  function setSearching(active) {
    dom.results.hidden = !active;
    dom.list.hidden = active;
    dom.listHeader.hidden = active;
  }
  dom.search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const q = dom.search.value;
    if (q.trim().length < 2) {
      setSearching(false);
      return;
    }
    searchTimer = setTimeout(() => { setSearching(true); on.search(q); }, 150);
  });
  dom.search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      dom.search.value = '';
      setSearching(false);
    } else if (e.key === 'Enter') {
      dom.results.querySelector('.result')?.click();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      (dom.results.hidden ? dom.list.querySelector('.si-main') : dom.results.querySelector('.result'))?.focus();
    }
  });

  // Arrow keys move between rows in the list and the results.
  for (const container of [dom.list, dom.results]) {
    container.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const rows = [...container.querySelectorAll('.si-main, .result')];
      const i = rows.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault();
      if (e.key === 'ArrowUp' && i === 0) dom.search.focus();
      else rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
    });
  }

  return {
    setSessions(list, active) {
      sessions = list;
      activeId = active;
      if (confirmingId && !list.some((s) => s.id === confirmingId)) confirmingId = null;
      // Don't yank an open rename box away when live data arrives.
      if (editingId) return;
      render();
    },
    setActive(id) {
      activeId = id;
      if (!editingId) render();
      dom.list.querySelector('.session-item.active')?.scrollIntoView({ block: 'nearest' });
    },
    showResults,
    isSearching: () => !dom.results.hidden,
    currentQuery: () => dom.search.value,
    focusSearch() { dom.search.focus(); dom.search.select(); },
  };
}
