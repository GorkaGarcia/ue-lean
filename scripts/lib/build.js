// UnrealBuildTool (Build.bat) build with filtered output: errors and warnings with file:line, cascades grouped,
// none of the "[n/m] Compile ..." noise. The full log stays on disk.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const DIAG = /(?:^|[\s:)])(fatal error|error|warning)(?: ([A-Z]+\d+))?\s*:/i;
const NOTE = /:\s*note\s*:/i;
const STATUS = /^(Result:|Total execution time)|Live Coding is active|Unable to build|Target is up to date|BUILD (SUCCESSFUL|FAILED)|exited with code|Another instance|Cannot open include file/i;

function makeRel(projectDir, engineDir) {
  const reps = [];
  const add = (dir, rep) => {
    if (!dir) return;
    const parts = path.resolve(dir).split(/[\\/]+/).filter(Boolean);
    const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    reps.push([new RegExp(parts.map(esc).join('[\\\\/]') + '[\\\\/]?', 'gi'), rep]);
  };
  add(projectDir, '');
  add(engineDir, '<Engine>/');
  return s => reps.reduce((acc, [re, rep]) => acc.replace(re, rep), s);
}

/** Summarizes raw UBT output. */
function summarize(raw, { projectDir, engineDir, all = false, maxPerFile = 5, maxWarnings = 15 }) {
  const rel = makeRel(projectDir, engineDir);
  const lines = raw.split(/\r?\n/);
  const errors = new Map();   // message -> {count, notes[]}
  const warnings = new Map();
  const status = [];
  let last = null;
  for (const l0 of lines) {
    const l = rel(l0.trimEnd());
    if (!l.trim()) continue;
    if (NOTE.test(l)) { if (last && last.notes.length < 2) last.notes.push(l.trim()); continue; }
    const m = l.match(DIAG);
    if (m && !/^\s*\[\d+\/\d+\]/.test(l)) {
      const map = /error/i.test(m[1]) ? errors : warnings;
      const key = l.trim();
      if (map.has(key)) { map.get(key).count++; last = null; }
      else { const e = { count: 1, notes: [] }; map.set(key, e); last = e; }
      continue;
    }
    last = null;
    if (STATUS.test(l) && !status.includes(l.trim())) status.push(l.trim());
  }

  const out = [];
  const fileOf = k => (k.match(/^(.+?)\(\d+/) || [, '(no file)'])[1];
  if (errors.size) {
    out.push(`ERRORS (${errors.size} distinct):`);
    const perFile = new Map();
    for (const [k, e] of errors) {
      const f = fileOf(k); const n = perFile.get(f) || 0; perFile.set(f, n + 1);
      if (!all && n >= maxPerFile) continue;
      out.push(`  ${k}${e.count > 1 ? `  ×${e.count}` : ''}`);
      for (const nt of e.notes) out.push(`      ${nt}`);
    }
    for (const [f, n] of perFile) if (!all && n > maxPerFile) out.push(`  … +${n - maxPerFile} more errors in ${f} (likely a cascade; fix the first one)`);
  }
  if (warnings.size) {
    const ws = [...warnings.entries()];
    out.push(`WARNINGS (${ws.length} distinct):`);
    for (const [k, e] of (all ? ws : ws.slice(0, maxWarnings))) out.push(`  ${k}${e.count > 1 ? `  ×${e.count}` : ''}`);
    if (!all && ws.length > maxWarnings) out.push(`  … +${ws.length - maxWarnings} more warnings (--all to see them)`);
  }
  out.push(...status);
  return out.join('\n');
}

function run({ engineRoot, uproject, target, config, platform, extra, logFile }) {
  const bat = path.join(engineRoot, 'Engine', 'Build', 'BatchFiles', 'Build.bat');
  if (!fs.existsSync(bat)) throw new Error(`Build.bat not found at ${bat} (set UE_ROOT)`);
  const q = s => `"${s}"`;
  const cmd = [q(bat), target, platform, config, q(`-Project=${uproject}`), '-WaitMutex', '-FromMsBuild', ...extra].join(' ');
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(cmd, { shell: true, windowsHide: true });
    let raw = '';
    child.stdout.on('data', d => { raw += d; });
    child.stderr.on('data', d => { raw += d; });
    child.on('close', code => {
      fs.writeFileSync(logFile, raw);
      resolve({ code, raw, seconds: ((Date.now() - t0) / 1000).toFixed(1) });
    });
  });
}

module.exports = { run, summarize };
