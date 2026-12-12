#!/usr/bin/env node
// Scriptable UCI engine for bridge tests. argv[2] selects a misbehaviour.
import { createInterface } from 'node:readline';

const mode = process.argv[2];
// "node --test tests/" also runs this file; without a mode there is nothing to do.
if (!mode) process.exit(0);
const out = (line) => process.stdout.write(`${line}\n`);
let timer = null;
let lastPosition = '';
let startedAt = 0;

const finish = () => {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
  // A misbehaving engine that keeps talking after its bestmove.
  const late = mode === 'trailing' ? '\ninfo depth 99 score cp 9999 pv a2a3' : '';
  out(`bestmove e2e4 ponder e7e5${late}`);
};

createInterface({ input: process.stdin }).on('line', (line) => {
  const [command] = line.split(' ');
  if (command === 'uci') {
    if (mode === 'mute') return;
    if (mode === 'crash') process.stderr.write('fake: segmentation fault\n');
    out('id name Fake 1.0');
    out('id author Tests');
    out('option name Hash type spin default 16 min 1 max 128');
    out('option name Move Overhead type spin default 10 min 0 max 5000');
    out('option name Style type combo default Solid var Solid var Wild');
    out('uciok');
  } else if (command === 'isready') out('readyok');
  else if (command === 'setoption') out(`info string got ${line}`);
  else if (command === 'position') {
    if (timer) process.exit(3); // contract violation: position during a search
    lastPosition = line;
  } else if (command === 'go') {
    if (timer) process.exit(3);
    if (mode === 'crash') process.exit(1);
    startedAt = Date.now();
    let depth = 0;
    out(`info string ${lastPosition}`);
    timer = setInterval(() => {
      depth++;
      out(`info depth ${depth} score cp ${depth * 3} nodes ${depth * 100} pv e2e4 e7e5`);
      if (line.includes('depth 3') && depth === 3) finish();
    }, 5);
  } else if (command === 'stop') {
    // "racy" mimics engines that lose a stop sent while the search starts.
    if (mode === 'racy' && Date.now() - startedAt < 4) return;
    if (mode !== 'deaf') finish();
  } else if (command === 'quit') process.exit(0);
});
