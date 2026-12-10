// C++ navigation without reading whole files:
//   fn   -> the body of a function by name (Class::Func or Func), comments and blank lines dropped, with line numbers;
//   grep -> source search grouped by file, each hit labelled with the function it sits in, comments ignored.
'use strict';
const fs = require('fs');
const path = require('path');
const { sourceFiles, scan, stripComments } = require('./outline');

const MACRO = /\b[A-Z][A-Z0-9_]+\s*\((?:[^()]|\([^()]*\))*\)/g;          // UFUNCTION(...), UE_DEPRECATED(...)
const TYPE = /^(?:template\s*<[^>]*>\s*)?(?:[A-Z][A-Z0-9_]+\s*\((?:[^()]|\([^()]*\))*\)\s*)*(class|struct|union|enum(?:\s+class)?)\s+(?:\w+_API\s+)?(\w+)/;
const CONTROL = /^(if|for|while|switch|catch|else|do|return|try)\b/;

/** Function definitions in a .h or .cpp: {name (qualified), sig, start, end}. Lambdas and local blocks are skipped. */
function definitions(src) {
  const defs = []; const stack = [];
  for (const it of scan(src)) {
    if (it.kind === 'open') {
      const t = it.text;
      const parent = stack[stack.length - 1];
      let kind = 'block'; let owner = null;
      const tm = t.match(TYPE);
      if (/^namespace\b/.test(t) || /^extern\s+"C"/.test(t)) kind = 'ns';
      else if (tm) { kind = 'type'; owner = tm[2]; }
      else if ((!parent || parent.kind === 'ns' || parent.kind === 'type') && /\(/.test(t) && !CONTROL.test(t) && !/=\s*$/.test(t)) kind = 'fn';
      stack.push({ kind, it, owner: owner || (parent && parent.owner) || null });
    } else if (it.kind === 'close') {
      const o = stack.pop();
      if (!o || o.kind !== 'fn') continue;
      const sig = signature(o.it.text);
      let name = (sig.match(/^((?:\w+::)*~?\w+)/) || [])[1] || sig;
      if (o.owner && !name.includes('::')) name = `${o.owner}::${name}`;
      defs.push({ name, sig, start: o.it.line, end: it.line });
    }
  }
  return defs;
}

// "UFUNCTION(...) virtual TArray<X> AFoo::Bar(int A) const override" -> "AFoo::Bar(int A) const"
function signature(text) {
  const s = text.replace(MACRO, ' ').replace(/\s+/g, ' ').trim();
  const m = s.match(/((?:\w+::)*~?\w+)\s*\(/);
  if (!m) return s;
  const i = s.indexOf('(', m.index); let p = 0; let j = i;
  for (; j < s.length; j++) { if (s[j] === '(') p++; else if (s[j] === ')') { p--; if (!p) break; } }
  const constQ = /^\s*const\b/.test(s.slice(j + 1));
  return `${m[1]}${s.slice(i, j + 1)}${constQ ? ' const' : ''}`;
}

const bare = c => c.replace(/^[UAFIES](?=[A-Z])/, '');

function matches(name, query) {
  if (!query.includes('::')) return name.split('::').pop() === query;
  const [qc, qf] = [query.slice(0, query.lastIndexOf('::')), query.split('::').pop()];
  const parts = name.split('::'); const fnName = parts.pop(); const cls = parts.pop() || '';
  return fnName === qf && (cls === qc || bare(cls) === bare(qc));
}

function relTo(projectDir) { return f => path.relative(projectDir, f).replace(/\\/g, '/'); }

// Common folder of the paths shown, to print once instead of on every line.
function commonDir(paths) {
  if (!paths.length) return '';
  let parts = path.posix.dirname(paths[0]).split('/');
  for (const p of paths.slice(1)) {
    const q = path.posix.dirname(p).split('/'); let k = 0;
    while (k < parts.length && parts[k] === q[k]) k++;
    parts = parts.slice(0, k);
  }
  return parts.filter(Boolean).join('/');
}

// Lines of a region without comments, blank lines and brace-only lines (unless raw), dedented, numbered.
function region(src, start, end, raw) {
  const orig = src.split('\n');
  const code = raw ? orig : stripComments(src).split('\n');
  const rows = [];
  for (let n = start; n <= end; n++) {
    const line = (code[n - 1] || '').replace(/\s+$/, '').replace(/\t/g, '  ');
    if (!line.trim() || (!raw && /^[{}];?$/.test(line.trim()))) continue;
    rows.push([n, line]);
  }
  const ind = Math.min(...rows.map(([, l]) => l.match(/^ */)[0].length));
  return rows.map(([n, l]) => `${n} ${l.slice(ind)}`);
}

/** ue fn: bodies of the named functions. */
function fn(projectDir, queries, { raw: keepAll = false, max = 200, h = true, cpp = true } = {}) {
  const rel = relTo(projectDir);
  const files = sourceFiles(projectDir).filter(f => (/\.cpp$/i.test(f) ? cpp : h));
  const hits = []; let raw = 0;
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    if (!queries.some(q => src.includes(q.split('::').pop()))) continue;
    for (const d of definitions(src)) {
      if (queries.some(q => matches(d.name, q))) hits.push({ f, src, d });
    }
  }
  if (!hits.length) return { text: `no definition of ${queries.join(', ')} in Source/ or Plugins/`, raw: 0 };
  if (hits.length > 8) {
    return { text: `[${hits.length} definitions match: qualify with Class::]\n` + hits.map(({ f, d }) => `${rel(f)}:${d.start}-${d.end} ${d.sig}`).join('\n'), raw: 0 };
  }
  const out = [];
  for (const { f, src, d } of hits) {
    const lines = region(src, d.start, d.end, keepAll);
    raw += src.split('\n').slice(d.start - 1, d.end).join('\n').length + 7 * (d.end - d.start + 1);
    const cut = max > 0 && lines.length > max;
    const sig = d.sig.includes('::') || !d.name.includes('::') ? d.sig : `${d.name.slice(0, d.name.lastIndexOf('::') + 2)}${d.sig}`;
    out.push(`== ${rel(f)}:${d.start}-${d.end} ${sig}`);
    out.push(...(cut ? lines.slice(0, max) : lines));
    if (cut) out.push(`… ${lines.length - max} more lines (--max 0 for all)`);
  }
  return { text: out.join('\n'), raw };
}

/** ue grep: hits grouped by file, labelled with the enclosing function. */
function grep(projectDir, pattern, { ignoreCase = false, comments = false, max = 80, h = true, cpp = true, inPath = '' } = {}) {
  let re;
  try { re = new RegExp(pattern, ignoreCase ? 'i' : ''); } catch (e) { return { text: `bad regex: ${e.message}`, raw: 0 }; }
  const rel = relTo(projectDir);
  const byFile = []; let total = 0; let raw = 0;
  for (const f of sourceFiles(projectDir)) {
    if (!(/\.cpp$/i.test(f) ? cpp : h)) continue;
    const r = rel(f);
    if (inPath && !r.toLowerCase().includes(inPath.toLowerCase())) continue;
    const src = fs.readFileSync(f, 'utf8');
    if (!re.test(src)) continue;
    const orig = src.split('\n');
    const code = comments ? orig : stripComments(src).split('\n');
    let defs = null; const rows = [];
    for (let i = 0; i < code.length; i++) {
      if (!re.test(code[i])) continue;
      raw += f.length + String(i + 1).length + orig[i].length + 3;
      defs = defs || definitions(src);
      const n = i + 1;
      const d = defs.filter(x => x.start <= n && n <= x.end).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
      let label = '';
      if (d) {
        const parts = d.name.split('::');
        const cls = parts.length > 1 ? parts[parts.length - 2] : '';
        const stem = path.basename(f).replace(/\.\w+$/, '');
        label = (cls && bare(cls) !== stem && cls !== stem ? `${cls}::` : '') + parts[parts.length - 1];
      }
      let t = code[i].trim().replace(/\s+/g, ' ');
      if (t.length > 160) t = t.slice(0, 157) + '…';
      rows.push({ n, label, t });
    }
    if (rows.length) { byFile.push({ r, rows: groupRows(rows) }); total += rows.length; }
  }
  if (!total) return { text: `no matches for /${pattern}/${comments ? '' : ' (comments ignored; --comments to include them)'}`, raw };
  const base = commonDir(byFile.map(x => x.r));
  const out = [`[${total} hit(s) in ${byFile.length} file(s)${base ? ` · paths under ${base}/` : ''} · "Func:" = enclosing function, its hits indented below]`];
  let shown = 0;
  for (const { r, rows } of byFile) {
    if (max > 0 && shown >= max) break;
    out.push(base ? r.slice(base.length + 1) : r);
    const take = max > 0 ? rows.slice(0, max - shown) : rows;
    out.push(...take); shown += take.length;
  }
  if (max > 0 && total > shown) out.push(`… ${total - shown} more hit(s) (narrow the regex, use --in <path part>, or --max 0)`);
  return { text: out.join('\n'), raw };
}

// Consecutive hits in the same function share one "Func:" line; a lone hit stays inline. Each entry is one hit
// line (the label line of a run is folded into its first hit's count by the caller's slicing).
function groupRows(rows) {
  const out = [];
  for (let i = 0; i < rows.length;) {
    let j = i; while (j + 1 < rows.length && rows[j + 1].label && rows[j + 1].label === rows[i].label) j++;
    if (!rows[i].label) { out.push(`  ${rows[i].n} ${rows[i].t}`); i++; continue; }
    if (j === i) { out.push(`  ${rows[i].n} ${rows[i].label}: ${rows[i].t}`); i++; continue; }
    for (let k = i; k <= j; k++) out.push((k === i ? `  ${rows[i].label}:
` : '') + `    ${rows[k].n} ${rows[k].t}`);
    i = j + 1;
  }
  return out;
}

module.exports = { fn, grep, definitions };
