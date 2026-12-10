// Re-reads: when the same thing is read again shortly after, print only what changed.
// Any write call clears the cache (the diff is always computed against the real new response anyway).
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TTL_MS = 30 * 60 * 1000;
const READ_RE = /^(read|get|list|find|describe|search|is|has|query|inspect|count|exists)(_|[A-Z]|$)/i;
const isRead = tool => READ_RE.test(tool);

function dir(stateDir) { const d = path.join(stateDir, 'cache'); fs.mkdirSync(d, { recursive: true }); return d; }
const keyOf = (toolset, tool, args) => crypto.createHash('sha1').update(`${toolset}|${tool}|${JSON.stringify(args)}`).digest('hex').slice(0, 16);

function invalidate(stateDir) {
  const d = dir(stateDir);
  for (const f of fs.readdirSync(d)) { try { fs.unlinkSync(path.join(d, f)); } catch { /* nothing */ } }
}

// Line diff (LCS). Returns null when the inputs are too large to be worth it.
function lineDiff(a, b) {
  const A = a.split('\n'); const B = b.split('\n');
  if (A.length * B.length > 6e6) return null;
  const n = A.length; const m = B.length;
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = []; let i = 0; let j = 0; let hunk = null;
  const flush = () => { if (hunk) { out.push(`@@ line ${hunk.line}`, ...hunk.lines); hunk = null; } };
  while (i < n || j < m) {
    if (i < n && j < m && A[i] === B[j]) { flush(); i++; j++; continue; }
    if (!hunk) hunk = { line: j + 1, lines: [] };
    if (i < n && (j >= m || L[i + 1][j] >= L[i][j + 1])) hunk.lines.push(`- ${A[i++]}`);
    else hunk.lines.push(`+ ${B[j++]}`);
  }
  flush();
  return out.join('\n');
}

/** Returns the text to print for a read, taking the previous read into account. */
function present(stateDir, toolset, tool, args, text, full) {
  const file = path.join(dir(stateDir), keyOf(toolset, tool, args) + '.json');
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first read */ }
  try { fs.writeFileSync(file, JSON.stringify({ t: Date.now(), text })); } catch { /* not critical */ }
  if (full || !prev || Date.now() - prev.t > TTL_MS || text.length < 300) return text;
  const ago = Math.round((Date.now() - prev.t) / 1000);
  if (prev.text === text) return `(unchanged since the read ${ago}s ago; --full to print it)`;
  const d = lineDiff(prev.text, text);
  if (!d || d.length > text.length * 0.6) return text;
  return `(changes since the read ${ago}s ago; --full to print it all)\n${d}`;
}

module.exports = { isRead, invalidate, present, lineDiff };
