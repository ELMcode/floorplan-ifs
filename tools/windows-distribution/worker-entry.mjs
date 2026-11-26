import { registerHooks } from 'node:module';
import { getAsset } from 'node:sea';

// Workers run in a separate isolate. Resolve the parser's relative imports
// against the same embedded modules the main thread reads from its SEA mount.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('floorplan:/')) return { url: specifier, shortCircuit: true };
    if (context.parentURL?.startsWith('floorplan:/') && specifier.startsWith('./')) {
      return { url: new URL(specifier, context.parentURL).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (!url.startsWith('floorplan:/')) return nextLoad(url, context);
    return { format: 'module', source: getAsset(new URL(url).pathname.slice(1), 'utf8'), shortCircuit: true };
  },
});
await import('floorplan:/ifs/lib/parser-worker.mjs');
