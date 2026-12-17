// In-memory stand-in for lib/db.js with the same API, so the recorder can be
// tested in Node without a browser. db-redirect.mjs swaps it in.
const data = { sessions: new Map(), nodes: new Map(), tabs: new Map(), meta: new Map() };
const keyPath = { sessions: 'id', nodes: 'id', tabs: 'tabId', meta: 'key' };
const clone = (v) => (v === undefined ? undefined : structuredClone(v));

function store(name) {
  const m = data[name];
  return {
    get: (k) => clone(m.get(k)),
    getAll: () => [...m.values()].map(clone),
    put: (v) => { m.set(v[keyPath[name]], clone(v)); },
    delete: (k) => { m.delete(k); },
    clear: () => m.clear(),
    index: (idx) => ({ getAll: (k) => [...m.values()].filter((v) => v[idx] === k).map(clone) }),
  };
}
export const ALL_STORES = Object.keys(data);
export const req = (x) => Promise.resolve(x);
export async function tx(names, _mode, fn) {
  const s = {};
  for (const n of [].concat(names)) s[n] = store(n);
  return fn(s);
}
export const get = async (st, k) => store(st).get(k);
export const getAll = async (st) => store(st).getAll();
export const put = async (st, v) => store(st).put(v);
export const del = async (st, k) => store(st).delete(k);
export const getAllByIndex = async (st, i, k) => store(st).index(i).getAll(k);
export async function getMeta(k, fb = null) { const r = data.meta.get(k); return r === undefined ? fb : clone(r.value); }
export const setMeta = async (k, value) => data.meta.set(k, { key: k, value: clone(value) });
export async function clearAll() { for (const m of Object.values(data)) m.clear(); }
export const _data = data;
