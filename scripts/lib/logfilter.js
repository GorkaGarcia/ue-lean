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
  let total = 0; let mcpHidden = 0; let inMcp = false;
  for (let i = start; i < lines.length; i++) {
    const raw = stripPrefix(String(lines[i]).replace(/\r$/, ''));
    if (!raw.trim()) continue;
    total++;
    const m = raw.match(LINE_RE);
    const cat = m ? m[1] : '';
    const verb = m ? m[2] || '' : '';
    const msg = m ? m[3] : raw.trim();
    if (!msg.trim()) continue;
    // Warnings the editor prints while serving an MCP tool call (e.g. "No execute pin found" when a graph is read)
    // come from the agent's own requests, not from the project: hidden unless asked for.
    const mcpCaused = mcpLine(cat, verb, msg, inMcp);
    inMcp = mcpCaused.state;
    if (mcpCaused.caused && !grep) {
      if (!o.showMcp) { mcpHidden++; continue; }
    }
    let keep;
    if (grep) keep = grep.test(raw);
    else if (o.all) keep = true;
    else keep = verb === 'Error' || verb === 'Fatal' || verb === 'Warning' || cats.has(cat);
    if (!keep) continue;
    const tag = (verb === 'Error' || verb === 'Fatal' ? '[E] ' : verb === 'Warning' ? '[W] ' : '') + (mcpCaused.caused ? '[mcp] ' : '') + (o.isProject && o.isProject(raw) ? '* ' : '');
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
  return { text, total, kept: out.length, shown: shown.length, playFound, mcpHidden };
}

// Tracks whether we are inside the editor's handling of an MCP tool call. Returns the new state and whether this
// line is a warning/error produced by that call (MCP's own errors are not counted: those are real failures).
function mcpLine(cat, verb, msg, inMcp) {
  if (cat === 'LogModelContextProtocol') {
    if (/Running tool|Dispatching toolset tool/.test(msg)) return { state: true, caused: false };
    return { state: inMcp, caused: false };
  }
  const bad = verb === 'Warning' || verb === 'Error';
  if (inMcp && bad && /^(LogBlueprint|LogScript|LogUObjectGlobals|LogEditorAssetSubsystem|LogProperty|LogClass)$/.test(cat)) return { state: true, caused: true };
  return { state: inMcp && bad, caused: false };
}

// Does a log message point at the project (its assets, its source or its own categories) rather than the engine?
function projectRelated(raw, projectCats, moduleNames) {
  if (/\/Game\/|\bBP_\w+|\bWBP_\w+|Default__\w+_C\b/.test(raw)) return true;
  const m = raw.match(LINE_RE);
  if (m && projectCats && projectCats.has(m[1])) return true;
  return !!(moduleNames && moduleNames.some(n => raw.includes(`Source/${n}/`) || raw.includes(`Source\\${n}\\`)));
}

// Session facts from the log header: when it opened and how many Play-In-Editor sessions it contains.
function sessionInfo(lines) {
  let opened = '';
  for (let i = 0; i < Math.min(lines.length, 40); i++) {
    const m = String(lines[i]).match(/Log file open,\s*(.+?)\s*$/);
    if (m) { opened = m[1]; break; }
  }
  let pie = 0;
  for (const l of lines) if (PIE_START.test(l)) pie++;
  return { opened, pie };
}

// Errors and warnings counted per category, with how many of them point at the project.
function summary(lines, o = {}) {
  const rows = new Map(); let total = 0; let inMcp = false;
  for (const l of lines) {
    const raw = stripPrefix(String(l).replace(/\r$/, ''));
    const m = raw.match(LINE_RE);
    if (!m) continue;
    const mc = mcpLine(m[1], m[2] || '', m[3], inMcp); inMcp = mc.state;
    if (!/^(Error|Fatal|Warning)$/.test(m[2] || '')) continue;
    total++;
    const r = rows.get(m[1]) || { e: 0, w: 0, p: 0, mcp: 0 };
    if (m[2] === 'Warning') r.w++; else r.e++;
    if (projectRelated(raw, o.cats, o.modules)) r.p++;
    if (mc.caused) r.mcp++;
    rows.set(m[1], r);
  }
  if (!total) return 'no errors or warnings';
  const list = [...rows.entries()].sort((a, b) => (b[1].e - a[1].e) || (b[1].w - a[1].w));
  return ['category  errors  warnings  about-the-project  during-MCP-calls', ...list.map(([c, r]) => `${c}  ${r.e}  ${r.w}  ${r.p}  ${r.mcp}`)].join('\n');
}

// Lines around each match, merged when they overlap; timestamps stripped, lines numbered, matches marked ">".
function around(lines, pattern, o = {}) {
  const re = new RegExp(pattern, 'i');
  const C = o.context === undefined ? 3 : o.context;
  const maxBlocks = o.maxBlocks || 8;
  const hits = [];
  for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) hits.push(i);
  if (!hits.length) return { text: '', hits: 0 };
  const blocks = [];
  for (const h of hits) {
    const a = Math.max(0, h - C); const b = Math.min(lines.length - 1, h + C);
    const last = blocks[blocks.length - 1];
    if (last && a <= last.b + 1) last.b = Math.max(last.b, b); else blocks.push({ a, b });
  }
  const seen = new Set(); const out = []; let shown = 0; let dup = 0;
  for (const bl of blocks) {
    const body = [];
    for (let i = bl.a; i <= bl.b; i++) {
      const t = stripPrefix(String(lines[i]).replace(/\r$/, ''));
      if (t.trim()) body.push([i + 1, t.length > 220 ? t.slice(0, 217) + '…' : t]);
    }
    const key = body.map(([, t]) => t.replace(/(?<![A-Za-z])\d+/g, '#')).join('\n');
    if (seen.has(key)) { dup++; continue; }
    seen.add(key);
    if (shown >= maxBlocks) continue;
    out.push('--', ...body.map(([n, t]) => `${n}${re.test(t) ? '>' : ' '} ${t}`));
    shown++;
  }
  const more = blocks.length - shown - dup;
  if (dup) out.push(`(${dup} identical block(s) skipped)`);
  if (more > 0) out.push(`… ${more} more block(s) (narrow the pattern)`);
  return { text: out.join('\n'), hits: hits.length };
}

module.exports = { filterLines, looksLikeLogLines, projectCategories, DEFAULT_CATS, stripPrefix, projectRelated, sessionInfo, summary, around };
