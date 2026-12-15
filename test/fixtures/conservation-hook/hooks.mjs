// Module hook (see register.mjs): dist/ai/conservation.js counts one load too many as created.
export async function load(url, context, next) {
  const r = await next(url, context);
  if (!url.endsWith('/dist/ai/conservation.js')) return r;
  const source = String(r.source);
  const lost = source.replace('const created = sim.loadsCreated;', 'const created = sim.loadsCreated + 1;');
  if (lost === source) throw new Error('conservation-hook: dist/ai/conservation.js no longer has "const created = sim.loadsCreated;"');
  return { ...r, source: lost };
}
