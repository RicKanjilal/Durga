#!/usr/bin/env node
// Transparent UCI proxy: spy.mjs <label> <binary> — logs both directions with timestamps to logs/spy-<label>.log
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const [label, binary] = process.argv.slice(2);
mkdirSync(join(here, 'logs', process.env.QA_RUN ?? 'run2'), { recursive: true });
const LOG = join(here, 'logs', process.env.QA_RUN ?? 'run2', `spy-${label}.log`);
const t0 = Date.now();
const log = (dir, chunk) => {
  const ts = String(Date.now() - t0).padStart(7);
  for (const l of String(chunk).split('\n')) if (l) appendFileSync(LOG, `${process.pid} ${ts} ${dir} ${l}\n`);
};
log('#', `start ${binary}`);
const child = spawn(binary, [], { cwd: dirname(binary), stdio: ['pipe', 'pipe', 'inherit'] });
process.stdin.on('data', (d) => { log('>', d); child.stdin.write(d); });
process.stdin.on('end', () => { log('#', 'stdin EOF'); child.stdin.end(); });
child.stdout.on('data', (d) => { log('<', d); process.stdout.write(d); });
child.on('exit', (code, sig) => { log('#', `child exit ${code} ${sig}`); process.exit(code ?? 1); });
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { child.kill('SIGKILL'); process.exit(1); });
