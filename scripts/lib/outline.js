// Unreal C++ outline: from the .h, the API (classes, UPROPERTY/UFUNCTION, methods, enums) without bodies or
// comments; from the .cpp, the list of definitions with their line ranges (to read only the one you need).
'use strict';
const fs = require('fs');
const path = require('path');

function sourceFiles(projectDir) {
  const out = [];
  const walk = d => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!['Intermediate', 'Binaries', '.git'].includes(e.name)) walk(p); }
      else if (/\.(h|hpp|cpp|inl)$/i.test(e.name)) out.push(p);
    }
  };
  walk(path.join(projectDir, 'Source'));
  walk(path.join(projectDir, 'Plugins'));
  return out;
}

/** Finds the .h and .cpp from a class name, a file name or a path. */
function locate(projectDir, arg) {
  if (fs.existsSync(arg) && fs.statSync(arg).isFile()) {
    const base = arg.replace(/\.(h|hpp|cpp)$/i, '');
    return { h: /\.(h|hpp)$/i.test(arg) ? arg : (fs.existsSync(base + '.h') ? base + '.h' : null), cpp: /\.cpp$/i.test(arg) ? arg : (fs.existsSync(base + '.cpp') ? base + '.cpp' : null) };
  }
  const files = sourceFiles(projectDir);
  const stem = arg.replace(/\.(h|hpp|cpp)$/i, '');
  const cands = [stem];
  if (/^[UAFIES][A-Z]/.test(stem)) cands.push(stem.slice(1));
  for (const c of cands) {
    const h = files.find(f => path.basename(f).toLowerCase() === `${c}.h`.toLowerCase());
    const cpp = files.find(f => path.basename(f).toLowerCase() === `${c}.cpp`.toLowerCase());
    if (h || cpp) return { h: h || null, cpp: cpp || null };
  }
  // Class declared in a header with a different name.
  const re = new RegExp(`\\b(class|struct|enum class|enum)\\s+(\\w+_API\\s+)?(${cands.join('|')}|[UAFIES]${cands[cands.length - 1]})\\b(?!\\s*;)`);
  for (const f of files.filter(x => /\.(h|hpp)$/i.test(x))) {
    if (re.test(fs.readFileSync(f, 'utf8'))) return { h: f, cpp: null };
  }
  return { h: null, cpp: null };
}

function stripComments(src) {
  let out = ''; let i = 0; let inStr = null;
  while (i < src.length) {
    const c = src[i]; const n = src[i + 1];
    if (inStr) { out += c; if (c === '\\') { out += n || ''; i += 2; continue; } if (c === inStr) inStr = null; i++; continue; }
    if (c === '"' || c === "'") { inStr = c; out += c; i++; continue; }
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') out += '\n'; i++; } i += 2; continue; }
    out += c; i++;
  }
  return out;
}

/** Splits the code into statements {kind: stmt|open|close, text, line, depth}. */
function scan(src) {
  const text = stripComments(src)
    .replace(/^[ \t]*#.*(?:\\\r?\n.*)*$/gm, m => m.replace(/[^\n]/g, ''))   // preprocessor (with line continuations)
    .replace(/\bGENERATED_(?:\w+_)?BODY\s*\(\s*\)/g, '');
  const items = []; let buf = ''; let paren = 0; let depth = 0; let line = 1; let startLine = 1; let inStr = null;
  const push = (kind, t) => { items.push({ kind, text: t.replace(/\s+/g, ' ').trim(), line: startLine, depth }); };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\n') line++;
    if (inStr) { buf += c; if (c === '\\') { buf += text[++i]; continue; } if (c === inStr) inStr = null; continue; }
    if (!buf.trim() && /\S/.test(c)) startLine = line;
    if (c === '"' || c === "'") { inStr = c; buf += c; continue; }
    if (c === '(') paren++;
    if (c === ')') paren--;
    if (paren === 0 && c === '{') { push('open', buf); depth++; buf = ''; continue; }
    if (paren === 0 && c === '}') { if (buf.trim()) push('stmt', buf); depth--; buf = ''; push('close', ''); items[items.length - 1].line = line; continue; }
    if (paren === 0 && c === ';') { push('stmt', buf); buf = ''; continue; }
    buf += c;
    if (paren === 0 && /\b(public|private|protected)\s*:$/.test(buf) && text[i + 1] !== ':') { push('stmt', buf); buf = ''; }
  }
  return items;
}

function tidy(s, full) {
  let t = s.replace(/\b\w+_API\s+/g, '');
  if (!full) {
    t = t.replace(/\b(Category|DisplayName|ToolTip|ShortToolTip)\s*=\s*("[^"]*"|\w+)/g, '')
      .replace(/\b(meta|PrioritizeCategories|ClassGroup|HideCategories|ShowCategories|AutoExpandCategories)\s*=\s*\((?:[^()]|\([^()]*\))*\)/g, '')
      .replace(/\bUMETA\s*\((?:[^()]|\([^()]*\))*\)/g, '');
  }
  t = t.replace(/\b(UPROPERTY|UFUNCTION|UCLASS|USTRUCT|UENUM|UINTERFACE|UDELEGATE)\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g, (all, mac, args) => {
    const a = args.split(',').map(x => x.trim()).filter(Boolean).join(',');
    const short = { UPROPERTY: 'UP', UFUNCTION: 'UF' }[mac] || mac;
    return a ? `${short}(${a})` : (short === mac ? '' : '');
  });
  return t.replace(/\s+/g, ' ').replace(/\s*,\s*/g, ', ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').trim();
}

const TYPE_OPEN = /^(?:template\s*<[^>]*>\s*)?(?:UCLASS|USTRUCT|UENUM|UINTERFACE|UP|UF|\s)*(?:\w+\([^)]*\)\s*)*(class|struct|enum(?:\s+class)?|union|namespace)\b/;

// brief: only what other code can use (public members); private/protected sections are counted, not listed.
function outlineHeader(src, full, brief = false) {
  const items = scan(src);
  const out = []; let skip = -1; const stack = []; let hidden = 0;
  const access = () => { for (let i = stack.length - 1; i >= 0; i--) if (stack[i] !== 'namespace') return stack[i].access; return 'public'; };
  const typeDepth = () => stack.filter(k => k !== 'namespace').length;
  for (const it of items) {
    if (skip >= 0) { if (it.kind === 'close' && it.depth === skip) skip = -1; continue; }
    const logical = typeDepth();
    const hide = brief && logical > 0 && access() !== 'public';
    const ind = '  '.repeat(logical);
    if (it.kind === 'open') {
      const t = tidy(it.text, full);
      const m = t.match(TYPE_OPEN);
      if (m && m[1] === 'namespace') { stack.push('namespace'); continue; }
      if (m && hide) { hidden++; skip = it.depth; continue; }
      if (m) { out.push(`${ind}${t} {`); stack.push({ access: m[1] === 'class' ? 'private' : 'public' }); continue; }
      if (t && hide) hidden++;
      else if (t) out.push(`${ind}${t} {…}`); // inline function or initializer: no body
      skip = it.depth;
      continue;
    }
    if (it.kind === 'close') { const k = stack.pop(); if (k && k !== 'namespace') out.push(`${'  '.repeat(stack.filter(x => x !== 'namespace').length)}};`); continue; }
    const t = tidy(it.text, full);
    if (!t) continue;
    const acc = t.match(/^(public|private|protected)\s*:$/);
    if (acc && logical > 0) { const top = [...stack].reverse().find(k => k !== 'namespace'); if (top) top.access = acc[1]; if (brief) continue; }
    if (hide) { hidden++; continue; }
    if (logical === 0 && /^(class|struct|enum(\s+class)?)\s+\w+$/.test(t)) continue; // forward declaration
    if (/^(DECLARE_|UE_DECLARE|DEFINE_LOG)/.test(t) && logical === 0) { out.push(t.replace(/\s+/g, ' ')); continue; }
    out.push(`${ind}${t}${/:$/.test(t) ? '' : ';'}`);
  }
  const text = out.join('\n').replace(/\n{2,}/g, '\n');
  return brief && hidden ? `${text}\n(${hidden} private/protected member(s) hidden; drop --brief to see them)` : text;
}

function outlineCpp(src) {
  const items = scan(src);
  const defs = []; const nsDepth = new Set();
  const opens = [];
  for (const it of items) {
    if (it.kind === 'open') {
      const t = it.text;
      const isNs = /^namespace\b/.test(t);
      if (isNs) nsDepth.add(it.depth + 1);
      const top = it.depth === 0 || nsDepth.has(it.depth);
      opens.push({ it, top: top && !isNs && /\(/.test(t) && !/^(if|for|while|switch|catch)\b/.test(t) });
      continue;
    }
    if (it.kind === 'close') {
      const o = opens.pop();
      if (o && o.top) defs.push({ sig: o.it.text, start: o.it.line, end: it.line });
    }
  }
  if (!defs.length) return '(no function definitions)';
  // signature: Class::Function(params) const, without return type or initializer list
  const sigOf = s => {
    const m = s.match(/((?:\w+::)*~?\w+)\s*\(/);
    if (!m) return s;
    let i = s.indexOf('(', m.index); let p = 0; let j = i;
    for (; j < s.length; j++) { if (s[j] === '(') p++; else if (s[j] === ')') { p--; if (!p) break; } }
    const after = s.slice(j + 1).match(/^\s*(const)?/);
    return `${m[1]}${s.slice(i, j + 1)}${after && after[1] ? ' const' : ''}`;
  };
  const sigs = defs.map(d => ({ ...d, sig: sigOf(d.sig) }));
  const classes = new Set(sigs.map(d => (d.sig.match(/^(\w+)::/) || [])[1]).filter(Boolean));
  const cls = classes.size === 1 ? [...classes][0] : null;
  // With a single class its prefix is omitted; free functions are marked with a leading "::".
  const lines = sigs.map(d => `${d.start}-${d.end} ${cls ? (d.sig.startsWith(`${cls}::`) ? d.sig.slice(cls.length + 2) : `::${d.sig}`) : d.sig}`);
  return (cls ? `[${cls}:: omitted · "::" = free function]\n` : '') + lines.join('\n');
}

function outline(projectDir, arg, { h = true, cpp = true, full = false, brief = false } = {}) {
  const loc = locate(projectDir, arg);
  if (!loc.h && !loc.cpp) return { text: `"${arg}" not found in Source/ or Plugins/`, raw: 0 };
  const parts = []; let raw = 0;
  const rel = f => path.relative(projectDir, f).replace(/\\/g, '/');
  if (h && loc.h) {
    const src = fs.readFileSync(loc.h, 'utf8'); raw += src.length;
    parts.push(`== ${rel(loc.h)} (${src.split('\n').length} lines · ${brief ? 'public API · ' : ''}UP=UPROPERTY UF=UFUNCTION)\n${outlineHeader(src, full, brief)}`);
  }
  if (cpp && loc.cpp) {
    const src = fs.readFileSync(loc.cpp, 'utf8'); raw += src.length;
    parts.push(`== ${rel(loc.cpp)} (${src.split('\n').length} lines · definitions with line ranges)\n${outlineCpp(src)}`);
  }
  return { text: parts.join('\n'), raw };
}

module.exports = { outline, outlineHeader, outlineCpp, locate, sourceFiles, scan, stripComments };
