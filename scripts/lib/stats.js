// Savings log: for every command, the raw size (what it would have cost without the skill) versus what was printed.
'use strict';
const fs = require('fs');
const path = require('path');

const file = stateDir => path.join(stateDir, 'stats.jsonl');

function record(stateDir, cmd, what, raw, out) {
  if (!raw && !out) return;
  try { fs.appendFileSync(file(stateDir), JSON.stringify({ t: Date.now(), cmd, what, raw, out }) + '\n'); } catch { /* not critical */ }
}

function report(stateDir, { reset = false, top = 15 } = {}) {
  const f = file(stateDir);
  if (reset) { try { fs.unlinkSync(f); } catch { /* nothing */ } return 'stats cleared'; }
  let lines = [];
  try { lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { /* empty */ }
  if (!lines.length) return 'no data yet';
  const tok = c => Math.round(c / 3.5); // rough chars -> tokens estimate
  const fmt = n => n.toLocaleString('en-US');
  const groups = new Map();
  let raw = 0; let out = 0;
  for (const e of lines) {
    const k = `${e.cmd}${e.what && e.what !== e.cmd ? ' ' + e.what : ''}`;
    const g = groups.get(k) || { n: 0, raw: 0, out: 0 };
    g.n++; g.raw += e.raw; g.out += e.out; groups.set(k, g);
    raw += e.raw; out += e.out;
  }
  const pct = (r, o) => (r ? `${Math.round(100 * (1 - o / r))}%` : '—');
  const since = new Date(lines[0].t).toISOString().slice(0, 16).replace('T', ' ');
  const rows = [...groups.entries()].sort((a, b) => (b[1].raw - b[1].out) - (a[1].raw - a[1].out)).slice(0, top);
  return [
    `since ${since}: ${lines.length} uses · ~${fmt(tok(raw))} raw tokens -> ~${fmt(tok(out))} printed (saved ${pct(raw, out)}, ~${fmt(tok(raw - out))} tokens)`,
    `[${rows.length} rows] use\tn\t~raw tok\t~printed tok\tsaved`,
    ...rows.map(([k, g]) => `${k}\t${g.n}\t${fmt(tok(g.raw))}\t${fmt(tok(g.out))}\t${pct(g.raw, g.out)}`),
  ].join('\n');
}

module.exports = { record, report };
