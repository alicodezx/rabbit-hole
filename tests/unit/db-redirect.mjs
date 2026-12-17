// Node module hook: when background/recorder.js imports '../lib/db.js', give it the
// in-memory fake instead of the real IndexedDB layer. Everything else loads normally.
export async function resolve(specifier, context, next) {
  if (specifier === '../lib/db.js' && context.parentURL?.endsWith('/background/recorder.js')) {
    return { url: new URL('./fake-db.mjs', import.meta.url).href, shortCircuit: true };
  }
  return next(specifier, context);
}
