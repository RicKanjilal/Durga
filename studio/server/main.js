#!/usr/bin/env node
// Durga Studio launcher.
//   node server/main.js [--port 8321] [--engine "Name=/path/to/uci-engine"]...

import { parseArgs } from 'node:util';
import { createRegistry } from './registry.js';
import { createStudioServer } from './server.js';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '8321' },
    engine: { type: 'string', multiple: true, default: [] },
    help: { type: 'boolean', short: 'h' },
  },
});

if (values.help) {
  console.log('Usage: node server/main.js [--port N] [--engine "Name=/path/to/engine"]...');
  process.exit(0);
}

const extra = values.engine.map((spec) => {
  const eq = spec.indexOf('=');
  return eq > 0
    ? { name: spec.slice(0, eq), path: spec.slice(eq + 1) }
    : { name: spec.split('/').pop(), path: spec };
});

const registry = createRegistry({ extra });
for (const problem of registry.problems) console.warn(`warning: ${problem}`);
if (!registry.list().length) {
  console.warn('warning: no engine found. Build engine/ or pass --engine "Name=/path".');
}

const studio = createStudioServer(registry);
const port = await studio.listen(Number(values.port));
console.log(`Durga Studio: http://127.0.0.1:${port}`);
console.log(`Engines: ${registry.list().map((e) => e.name).join(', ') || 'none'}`);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await studio.close();
    process.exit(0);
  });
}
