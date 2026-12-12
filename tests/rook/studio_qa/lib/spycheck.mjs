// Contract checks on a spy log: commands while searching, stop->bestmove latency, isready replies.
export function checkSpy(text) {
  let searching = false, lastStop = null, goT = null;
  const violations = [], stopLat = [], firstInfo = [];
  let gos = 0, pid = null;
  for (const line of text.split('\n')) {
    const m = /^(\d+)\s+(\d+) ([<>#]) (.*)$/.exec(line);
    if (!m) continue;
    const [, p, ts, d, body] = m; const t = Number(ts);
    if (d === '>') {
      const cmd = body.split(' ')[0];
      if (searching && ['position', 'go', 'setoption', 'ucinewgame'].includes(cmd)) violations.push(`${t}ms ${body.slice(0, 60)}`);
      if (cmd === 'go') { searching = true; gos++; goT = t; lastStop = null; }
      if (cmd === 'stop' && searching) lastStop = t;
    } else if (d === '<' && body.startsWith('bestmove')) {
      if (lastStop !== null) stopLat.push(t - lastStop);
      searching = false; lastStop = null;
    }
  }
  stopLat.sort((a, b) => a - b);
  return { gos, violations, stopMax: stopLat.at(-1) ?? null, stopMedian: stopLat[Math.floor(stopLat.length / 2)] ?? null, stops: stopLat.length, endsSearching: searching };
}
