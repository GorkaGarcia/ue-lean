// Unreal Output Log filter: keeps errors/warnings and the categories that matter, drops timestamps and
// groups repeated lines (×N), including variants that only differ in ids/numbers.
'use strict';
const fs = require('fs');
const path = require('path');

// Categories worth showing even below warning level: PrintString (LogBlueprintUserMessages), LogTemp and the
// project's own. LogBlueprint/LogScript only pass with error/warning (otherwise it is "Compiling Blueprint" spam).
const DEFAULT_CATS = ['LogBlueprintUserMessages', 'LogTemp', 'LogBlueprintDebug'];
const PIE_START = /New page: PIE session|Creating play world package|PIE: Play in editor start/;
const LINE_RE = /^([A-Za-z][\w]*):\s+(?:(Fatal|Error|Warning|Display|Log|Verbose|VeryVerbose):\s+)?(.*)$/;

function stripPrefix(line) {
  return line.replace(/^\[\d{4}\.\d\d\.\d\d-\d\d\.\d\d\.\d\d:\d+\]\[\s*\d+\]/, '');
}

// Categories declared in the project's Source/ (DECLARE_LOG_CATEGORY_EXTERN / DEFINE_LOG_CATEGORY_STATIC).
function projectCategories(projectDir) {
  const cats = new Set();
  if (!projectDir) return cats;
  const walk = d => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(h|hpp|cpp)$/i.test(e.name)) {
        const t = fs.readFileSync(p, 'utf8');
        for (const m of t.matchAll(/(?:DECLARE_LOG_CATEGORY_EXTERN|DEFINE_LOG_CATEGORY_STATIC|DECLARE_LOG_CATEGORY_CLASS)\s*\(\s*(\w+)/g)) cats.add(m[1]);
      }
    }
  };
  walk(path.join(projectDir, 'Source'));
  return cats;
}

function looksLikeLogLines(arr) {
  if (!Array.isArray(arr) || arr.length < 5) return false;
  const strs = arr.filter(x => typeof x === 'string');
  if (strs.length < arr.length * 0.9) return false;
  const hits = strs.filter(s => LINE_RE.test(stripPrefix(s))).length;
  return hits >= strs.length * 0.6;
}

/**
 * @param {string[]} lines
 * @param {{all?:boolean, grep?:string, cats?:Set<string>, sincePlay?:boolean, tail?:number}} o
 */
function filterLines(lines, o = {}) {
  let start = 0; let playFound = false;
  if (o.sincePlay) {
    for (let i = lines.length - 1; i >= 0; i--) if (PIE_START.test(lines[i])) { start = i; playFound = true; break; }
  }
  const grep = o.grep ? new RegExp(o.grep, 'i') : null;
  const cats = o.cats || new Set(DEFAULT_CATS);
  const order = [];
  const seen = new Map();
  let total = 0;
  for (let i = start; i < lines.length; i++) {
    const raw = stripPrefix(String(lines[i]).replace(/\r$/, ''));
    if (!raw.trim()) continue;
    total++;
    const m = raw.match(LINE_RE);
    const cat = m ? m[1] : '';
    const verb = m ? m[2] || '' : '';
    const msg = m ? m[3] : raw.trim();
    if (!msg.trim()) continue;
    let keep;
    if (grep) keep = grep.test(raw);
    else if (o.all) keep = true;
    else keep = verb === 'Error' || verb === 'Fatal' || verb === 'Warning' || cats.has(cat);
    if (!keep) continue;
    const tag = verb === 'Error' || verb === 'Fatal' ? '[E] ' : verb === 'Warning' ? '[W] ' : '';
    const exact = `${tag}${cat ? cat + ': ' : ''}${msg}`;
    // Also group variants that only differ in ids/numbers (K2Node_CallFunction_3 vs _7, etc.).
    const key = exact.replace(/\b(K2Node|EdGraphNode|UMGNode|Node)_\w+/g, '$1_*').replace(/0x[0-9a-f]+/gi, '0x*').replace(/(?<![A-Za-z])\d+/g, '#');
    const g = seen.get(key);
    if (g) { g.n++; if (g.text !== exact) g.variant = true; }
    else { seen.set(key, { n: 1, text: exact, key }); order.push(key); }
  }
  const out = order.map(k => {
    const g = seen.get(k);
    if (g.n === 1) return g.text;
    return g.variant ? `${g.key}  ×${g.n} (variants; e.g. ${g.text.slice(g.text.indexOf(': ') + 2, 200)})` : `${g.text}  ×${g.n}`;
  });
  const tail = o.tail === undefined ? 80 : o.tail;
  const shown = tail > 0 ? out.slice(-tail) : out;
  let text = shown.join('\n');
  if (shown.length < out.length) text = `… ${out.length - shown.length} earlier entries omitted (--tail 0 for all)\n` + text;
  return { text, total, kept: out.length, shown: shown.length, playFound };
}

module.exports = { filterLines, looksLikeLogLines, projectCategories, DEFAULT_CATS, stripPrefix };
