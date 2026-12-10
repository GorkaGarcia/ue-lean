#!/usr/bin/env node
// Lean Unreal MCP — work with Unreal Engine while spending few tokens. `ue help` lists the commands.
'use strict';
const fs = require('fs');
const path = require('path');
const cfg = require('./lib/config').load();
const ref = require('./lib/ref');
const { help } = require('./lib/help');
const stats = require('./lib/stats');

class UsageError extends Error {}
const fail = msg => { throw new UsageError(msg); };

// ---------------------------------------------------------------- utilities
function parseFlags(argv, spec) {
  const flags = {}; const pos = []; let rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { rest = argv.slice(i + 1); break; }
    if (a.startsWith('--')) {
      const name = a.slice(2);
      if (spec[name] === 'bool') flags[name] = true;
      else if (spec[name] === 'value') flags[name] = argv[++i];
      else fail(`unknown option: ${a}`);
    } else pos.push(a);
  }
  return { flags, pos, rest };
}

// Splits a line like a simple shell would (single and double quotes).
function splitLine(line) {
  const out = []; let cur = ''; let q = null; let has = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === q) q = null; else if (c === '\\' && q === '"' && i + 1 < line.length) cur += line[++i]; else cur += c; continue; }
    if (c === '"' || c === "'") { q = c; has = true; continue; }
    if (/\s/.test(c)) { if (cur || has) { out.push(cur); cur = ''; has = false; } continue; }
    cur += c;
  }
  if (cur || has) out.push(cur);
  return out;
}

let _client = null;
function client(timeoutS) {
  if (!_client) {
    const { McpClient } = require('./lib/mcp');
    _client = new McpClient(cfg.mcpUrl, path.join(cfg.stateDir, 'session'), (timeoutS || 120) * 1000);
  }
  return _client;
}

let _assets = null;
function assets() {
  if (!_assets) { const { AssetIndex } = require('./lib/assets'); _assets = new AssetIndex(cfg.projectDir, cfg.stateDir); }
  return _assets;
}
const shorten = t => (cfg.projectDir ? assets().shortenText(t) : t);
// Log text: short asset paths and short MCP tool ids ("editor_toolset.toolsets.blueprint.BlueprintTools.x" -> "BlueprintTools.x").
const shortenLog = t => shorten(t).replace(/\b[\w]+_toolset\.toolsets\.\w+\./g, '');

const refDir = () => path.join(cfg.stateDir, 'ref');
async function ensureIndex() {
  let idx = ref.loadIndex(refDir());
  if (!idx) {
    process.stderr.write('(first run: dumping the MCP toolset reference…)\n');
    idx = await ref.refresh(client(), refDir(), m => process.stderr.write(m + '\n'));
  }
  return idx;
}

// Git Bash turns "/Game/..." into "C:/Program Files/Git/Game/..." in arguments: undo it.
const unMsys = s => (typeof s === 'string' ? s.replace(/^[A-Za-z]:[\\/](?:[^\\/]+[\\/])*?Git[\\/](Game|Script|Engine|Temp)[\\/]/, '/$1/') : s);
const expandRef = s => { const u = unMsys(s); return cfg.projectDir ? assets().expand(u) : u; };

// String parameters that hold an asset path (asset_path, asset_paths, path…) accept a short asset name too.
const isAssetPathKey = k => /(^|_)(asset_)?paths?$/i.test(k) && !/folder/i.test(k);
function expandAssetPath(s) {
  const u = unMsys(String(s));
  if (!cfg.projectDir || u.startsWith('/') || !/^\w+$/.test(u)) return u;
  const pkgs = assets().lookup(u);
  return pkgs.length === 1 ? pkgs[0] : u;
}

function coerce(value, schema, key = '') {
  if (!schema) return typeof value === 'string' ? unMsys(value) : value;
  if (isAssetPathKey(key)) {
    if (schema.type === 'string' && typeof value === 'string') return expandAssetPath(value);
    if (schema.type === 'array' && schema.items && schema.items.type === 'string') {
      const arr = Array.isArray(value) ? value : String(value).split(',').map(x => x.trim()).filter(Boolean);
      return arr.map(expandAssetPath);
    }
  }
  const isRef = s => s && s.properties && Object.keys(s.properties).length === 1 && s.properties.refPath;
  if (typeof value === 'string' && isRef(schema)) return { refPath: expandRef(value) };
  if (schema.type === 'array' && isRef(schema.items)) {
    const arr = Array.isArray(value) ? value : String(value).split(',').map(x => x.trim()).filter(Boolean);
    return arr.map(x => (typeof x === 'string' ? { refPath: expandRef(x) } : x));
  }
  if (schema.type === 'string' && typeof value !== 'string') return value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value);  // JSON-in-a-string parameters (e.g. set_properties values)
  return typeof value === 'string' ? unMsys(value) : value;
}

function parseValue(v) {
  const t = v.trim();
  if (/^(-?\d+(\.\d+)?|true|false|null)$/.test(t) || /^[[{"]/.test(t)) { try { return JSON.parse(t); } catch { /* string */ } }
  return v;
}

function buildArgs(items, tool) {
  const props = (tool && tool.inputSchema && tool.inputSchema.properties) || {};
  const args = {};
  for (const it of items) {
    if (it.startsWith('@')) Object.assign(args, JSON.parse(fs.readFileSync(it.slice(1), 'utf8')));
    else if (it.trim().startsWith('{')) Object.assign(args, JSON.parse(it));
    else {
      const eq = it.indexOf('=');
      if (eq < 1) fail(`invalid argument "${it}": use key=value, '{json}' or @file.json`);
      const v = it.slice(eq + 1);
      args[it.slice(0, eq)] = v.startsWith('@') && fs.existsSync(v.slice(1)) ? fs.readFileSync(v.slice(1), 'utf8') : parseValue(v);
    }
  }
  const out = {};
  for (const [k, v] of Object.entries(args)) out[k] = coerce(v, props[k], k);
  return out;
}

const isRefSchema = s => s && s.properties && Object.keys(s.properties).length === 1 && s.properties.refPath;

// "graph=BP:A,BP:B" on a parameter that takes ONE reference: returns the argv for each item, or null.
function fanOut(rest, tool) {
  const props = (tool && tool.inputSchema && tool.inputSchema.properties) || {};
  for (let i = 0; i < rest.length; i++) {
    const it = rest[i]; const eq = it.indexOf('=');
    if (eq < 1 || it.startsWith('{') || it.startsWith('@')) continue;
    const k = it.slice(0, eq); const v = it.slice(eq + 1);
    if (!isRefSchema(props[k]) || !v.includes(',') || /^[[{"]/.test(v.trim())) continue;
    const items = v.split(',').map(x => x.trim()).filter(Boolean);
    if (items.length < 2) continue;
    return items.map(x => ({ label: x, argv: [...rest.slice(0, i), `${k}=${x}`, ...rest.slice(i + 1)] }));
  }
  return null;
}

// Picks the toolset for a tool; if it is in several, prefers the single editor_toolset one.
function toolsetFor(idx, toolName) {
  const sets = ref.findToolsetForTool(idx, toolName);
  if (sets.length === 1) return sets[0];
  if (sets.length > 1) {
    const ed = sets.filter(s => s.startsWith('editor_toolset.'));
    if (ed.length === 1) return ed[0];
    const opts = sets.map(s => { const t = ref.findTool(refDir(), s, toolName); return `  ${ref.short(s)}.${toolName} — ${t ? ref.firstLine(t.description).slice(0, 90) : ''}`; });
    fail(`"${toolName}" exists in several toolsets; call it as Toolset.${toolName}:\n${opts.join('\n')}`);
  }
  fail(`tool not found: ${toolName} (ue ref --find ${toolName}; if it should exist: run ModelContextProtocol.RefreshTools in the editor console or enable its plugin in the .uproject, then ue ref --refresh)`);
}

/** Raw call: returns { result, raw (characters the MCP would have returned) }. */
async function invoke(toolset, toolName, args, timeoutS) {
  const result = await client(timeoutS).tool('call_tool', { toolset_name: toolset, tool_name: toolName, arguments: args });
  const raw = ((result && result.content) || []).reduce((a, c) => a + (c.text ? c.text.length : c.data ? c.data.length : 0), 0);
  await checkEditor();
  return { result, raw };
}

// Is the editor answering on the MCP port really this project? Once per MCP session, ask it whether an asset
// that exists in our Content/ exists there too. A mismatch means another editor owns the port.
let editorWarning = null; let editorChecked = false;
async function checkEditor() {
  if (editorChecked || !cfg.projectDir) return;
  editorChecked = true;
  const c = client();
  const file = path.join(cfg.stateDir, 'editor-check.json');
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first check */ }
  if (saved && saved.session === c.session) { editorWarning = saved.warning || null; return; }
  try {
    const a = assets(); a.load();
    const probe = [...a.map.entries()].filter(([, p]) => p.length === 1).map(([, p]) => p[0]).sort()[0];
    if (!probe) return;
    const idx = ref.loadIndex(refDir());
    const ts = idx && ref.findToolsetForTool(idx, 'exists').find(s => s.startsWith('editor_toolset.'));
    if (!ts) return;
    const r = await c.tool('call_tool', { toolset_name: ts, tool_name: 'exists', arguments: { path: probe } });
    editorWarning = valueOf(r) === false
      ? `(warning: the editor at ${cfg.mcpUrl} has no ${probe}; it is probably a different project than ${cfg.projectName}. Check which editor owns the port.)`
      : null;
    fs.writeFileSync(file, JSON.stringify({ session: c.session, warning: editorWarning }));
  } catch { /* the check must never break a call */ }
}

// Write tools often report failure as a plain false (or a success flag) instead of an error.
function silentFailure(v) {
  if (v === false) return true;
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    return Object.keys(v).some(k => /^b?(success|succeeded|ok)$/i.test(k) && v[k] === false);
  }
  return false;
}

const valueOf = result => {
  const t = ((result && result.content) || []).map(c => c.text || '').join('');
  try { const j = JSON.parse(t); return j && typeof j === 'object' && 'returnValue' in j ? j.returnValue : j; } catch { return t; }
};

// ---------------------------------------------------------------- commands
async function cmdInfo() {
  const idx = ref.loadIndex(refDir());
  return { text: [
    `project : ${cfg.uproject || '(not found; set UE_PROJECT)'}`,
    `engine  : ${cfg.engineRoot() || '(not found; set UE_ROOT)'}`,
    `MCP     : ${cfg.mcpUrl}`,
    `state   : ${cfg.stateDir}`,
    `ref     : ${idx ? `${idx.length} toolsets cached` : 'not dumped yet (ue ref --refresh)'}`,
  ].join('\n') };
}

async function cmdRef(argv) {
  const { flags, pos } = parseFlags(argv, { refresh: 'bool', find: 'value', desc: 'bool' });
  if (flags.refresh) {
    const idx = await ref.refresh(client(), refDir(), m => process.stderr.write(m + '\n'));
    const msg = `reference updated: ${idx.length} toolsets, ${idx.reduce((a, t) => a + t.tools.length, 0)} tools`;
    if (!pos.length && !flags.find) return { text: msg };
  }
  const idx = await ensureIndex();
  if (flags.find) {
    // Names only by default (descriptions match far too much); --desc also searches descriptions.
    // Few hits: full signatures. Many: just names, grouped by toolset, so the agent can pick and ask for one.
    const re = new RegExp(flags.find, 'i');
    const hits = [];
    for (const t of idx) {
      for (const tool of ref.loadToolset(refDir(), t.name).tools || []) {
        const nameHit = re.test(ref.short(tool.name)) || re.test(`${ref.short(t.name)}.${ref.short(tool.name)}`);
        if (nameHit || (flags.desc && re.test(tool.description || ''))) hits.push({ ts: ref.short(t.name), tool });
      }
    }
    if (!hits.length) return { text: `no tool name matches /${flags.find}/${flags.desc ? '' : ' (--desc also searches descriptions)'}` };
    if (hits.length <= 6) return { text: hits.map(h => `${h.ts}.${ref.signature(h.tool)} — ${ref.firstLine(h.tool.description)}`).join('\n') };
    const by = new Map();
    for (const h of hits) { if (!by.has(h.ts)) by.set(h.ts, []); by.get(h.ts).push(ref.short(h.tool.name)); }
    const rows = [...by.entries()].map(([ts, names]) => `${ts}: ${names.join(', ')}`);
    let text = `[${hits.length} tools match · ue ref <Toolset> <tool> for one signature]\n` + rows.join('\n');
    if (text.length > 2500) text = text.slice(0, 2500).replace(/[^\n]*$/, '') + `… narrow the regex`;
    return { text };
  }
  if (!pos.length) {
    const text = flags.desc ? idx.map(t => `${ref.short(t.name)} (${t.tools.length}) — ${t.desc}`).join('\n')
      : `[${idx.length} toolsets · ue ref <toolset> for signatures · ue ref --find <regex> to search · --desc for descriptions]\n` + idx.map(t => `${ref.short(t.name)}(${t.tools.length})`).join(' ');
    return { text, raw: fs.statSync(path.join(refDir(), 'index.json')).size, what: 'index' };
  }
  let full = null;
  try { full = ref.resolveToolset(idx, pos[0]); } catch { /* maybe a tool name */ }
  if (!full && !pos[1]) {  // "ue ref find_nodes": a tool name alone shows that tool's detail
    let ts = null;
    try { ts = toolsetFor(idx, pos[0]); } catch (e) { if (e.message && /several toolsets/.test(e.message)) throw e; }
    if (ts) { const tool = ref.findTool(refDir(), ts, pos[0]); if (tool) return { text: `${ref.short(ts)}.${ref.detail(tool)}`, raw: fs.statSync(path.join(refDir(), `${ts}.json`)).size, what: pos[0] }; }
  }
  if (!full) fail(`toolset or tool not found: ${pos[0]} (ue ref lists toolsets · ue ref --find <regex> searches tools)`);
  const raw = fs.statSync(path.join(refDir(), `${full}.json`)).size;
  const j = ref.loadToolset(refDir(), full);
  if (pos[1]) {
    const tool = ref.findTool(refDir(), full, pos[1]);
    if (!tool) fail(`"${pos[1]}" is not in ${ref.short(full)}. It has: ${(j.tools || []).map(t => ref.short(t.name)).join(', ')}`);
    return { text: ref.detail(tool), raw, what: ref.short(full) };
  }
  const lines = [`# ${ref.short(full)}  [${full}] — ${ref.firstLine(j.description)}`];
  for (const tool of j.tools || []) lines.push(`${ref.signature(tool)} — ${ref.firstLine(tool.description)}`);
  return { text: lines.join('\n'), raw, what: ref.short(full) };
}

const CALL_FLAGS = { raw: 'bool', max: 'value', 'all-logs': 'bool', timeout: 'value', full: 'bool', types: 'bool', pos: 'bool', knots: 'bool', 'no-check': 'bool', compile: 'bool' };

async function cmdCall(argv) {
  const { flags, pos } = parseFlags(argv, CALL_FLAGS);
  if (!pos.length) fail(help('call'));
  const idx = await ensureIndex();
  const isArg = s => s.includes('=') || /^[{@]/.test(s.trim());
  // "BlueprintTools.create" = "BlueprintTools create" (the toolset.tool form the reference prints)
  const dotted = !isArg(pos[0]) && pos[0].match(/^(\w+(?:\.\w+)*)\.(\w+)$/);
  if (dotted) pos.splice(0, 1, dotted[1], dotted[2]);
  let toolset; let toolName; let rest;
  let maybeSet = null;
  try { maybeSet = ref.resolveToolset(idx, pos[0]); } catch (e) { if (!(pos[1] && !isArg(pos[1]))) throw e; }
  if (pos[1] && !isArg(pos[1]) && maybeSet) { toolset = maybeSet; toolName = pos[1]; rest = pos.slice(2); }
  else { toolName = pos[0]; rest = pos.slice(1); toolset = toolsetFor(idx, toolName); }
  const tool = ref.findTool(refDir(), toolset, toolName);
  if (!tool) fail(`"${toolName}" is not in ${ref.short(toolset)} (ue ref ${ref.short(toolset)})`);
  const fan = fanOut(rest, tool);
  if (fan) {  // one call per item, one combined output
    const keep = argv.filter(a => a.startsWith('--') || (argv.indexOf(a) > 0 && /^\d+$/.test(a) && argv[argv.indexOf(a) - 1].startsWith('--')));
    const parts = []; let raw = 0;
    for (const f of fan) {
      const r = await cmdCall([`${ref.short(toolset)}`, toolName, ...f.argv, ...keep]);
      parts.push(`== ${f.label}\n${r.text}`); raw += r.raw || 0;
    }
    return { text: parts.join('\n'), raw, what: toolName };
  }
  const args = buildArgs(rest, tool);
  const cache = require('./lib/cache');
  const isRead = cache.isRead(toolName);
  // Before a write: warn when Play-In-Editor is running (asset edits behave differently during PIE).
  let note = '';
  if (!isRead) {
    try {
      const ts = ref.findToolsetForTool(idx, 'IsPIERunning')[0];
      if (ts && valueOf(await client().tool('call_tool', { toolset_name: ts, tool_name: 'IsPIERunning', arguments: {} })) === true) {
        note = '(warning: Play-In-Editor is running; editor-only operations such as asset creation may misbehave)\n';
      }
    } catch { /* never block the call */ }
  }
  let { result, raw } = await invoke(toolset, toolName, args, Number(flags.timeout));
  if (flags.raw) return { text: JSON.stringify(result), raw, what: toolName };
  const { compactResult, capOutput } = require('./lib/compact');
  const ctx = { stateDir: cfg.stateDir, label: toolName, allLogs: !!flags['all-logs'], logTail: 80, types: !!flags.types, pos: !!flags.pos, knots: !!flags.knots, isRead };
  let text = shorten(compactResult(result, ctx));
  if (toolName === 'read_graph_dsl' && args.graph) {
    const extra = await augmentDsl(idx, args.graph, result, ctx);
    raw += extra.raw;
    if (extra.text) {
      if (result && result.isError) { text = `(the DSL cannot express this graph: ${text.trim()} — showing its nodes instead)\n${extra.text}`; result = null; }
      else text += `\n${extra.text}`;
    }
  }
  if (result && result.isError) { text = `ERROR: ${paramError(text)}`; process.exitCode = 1; }
  else if (isRead) text = cache.present(cfg.stateDir, toolset, toolName, args, text, !!flags.full);
  else {
    cache.invalidate(cfg.stateDir);
    rememberAssets(result);
    if (toolName === 'delete' && typeof args.path === 'string' && cfg.projectDir) { try { assets().forget(args.path); } catch { /* not critical */ } }
    if (silentFailure(valueOf(result))) { text = `FAILED (the tool reported failure without raising an error): ${text}`; process.exitCode = 1; }
    // Only tools that edit nodes or links get the graph check; setup steps (add_function_param, add_variable…) leave
    // a graph half-built on purpose and would only produce noise.
    else if (!flags['no-check'] && /^BlueprintTools/.test(ref.short(toolset)) && /node|pin|connect|link|dsl|wire/i.test(toolName)) {
      const graph = graphOfArgs(args);
      if (graph) { const c = await graphCheck(idx, graph); raw += c.raw; if (c.text) text = `${text.trim() ? text.trim() + '\n' : ''}${c.text}`; }
    }
    if (flags.compile) {
      const bp = blueprintOfArgs(args);
      if (bp) { const c = await compileBp(idx, bp); raw += c.raw; text = `${text.trim() ? text.trim() + '\n' : ''}${c.text}`; }
    }
  }
  return { text: note + capOutput(text, flags.max === undefined ? 6000 : Number(flags.max), ctx), raw, what: toolName };
}

// Parameter errors from the MCP embed the whole JSON schema (~1.5 KB): keep the missing name and the required list.
function paramError(text) {
  const m = String(text).match(/input param "([^"]+)" is required[\s\S]*?Function schema Json -\s*(\{[\s\S]*\})\s*Function input params Json/);
  if (!m) return text;
  let req = '';
  try { req = (JSON.parse(m[2]).required || []).join(', '); } catch { /* keep it short anyway */ }
  return `missing required parameter "${m[1]}"${req ? ` (required: ${req})` : ''}`;
}

// After a write: remember asset packages it returned (e.g. "create") so their short names work before they are saved.
function rememberAssets(result) {
  if (!cfg.projectDir || !result) return;
  const s = JSON.stringify(result.content || result);
  for (const m of s.matchAll(/(\/[A-Z]\w*(?:\/[\w-]+)*\/(\w+))\.\2(?![\w])/g)) {
    try { assets().remember(m[1]); } catch { /* not critical */ }
  }
}

// After a Blueprint write: which graph did it touch? Its graph argument, or the graph of any node it names.
function graphOfArgs(args) {
  if (args.graph) return typeof args.graph === 'string' ? { refPath: args.graph } : args.graph;
  let found = null;
  const walk = v => {
    if (found || !v || typeof v !== 'object') return;
    if (typeof v.refPath === 'string' && /:[^.:/]+\.[^.:/]+$/.test(v.refPath)) { found = { refPath: v.refPath.replace(/\.[^.]+$/, '') }; return; }
    Object.values(v).forEach(walk);
  };
  walk(args);
  return found;
}

// The Blueprint a write touched: its blueprint argument, or the asset part of the graph/node it names.
function blueprintOfArgs(args) {
  if (args.blueprint) return typeof args.blueprint === 'string' ? args.blueprint : args.blueprint.refPath;
  const g = graphOfArgs(args);
  return g && g.refPath ? g.refPath.split(':')[0] : null;
}

// --compile: compile the Blueprint after the write and report it in one line (errors come back as tool errors).
async function compileBp(idx, bpPath) {
  try {
    const r = await invoke(toolsetFor(idx, 'compile_blueprint'), 'compile_blueprint', { blueprint: { refPath: bpPath } });
    if (r.result && r.result.isError) { process.exitCode = 1; return { text: `compile: ERROR ${shorten(String(valueOf(r.result))).slice(0, 600)}`, raw: r.raw }; }
    return { text: 'compile: OK', raw: r.raw };
  } catch (e) { process.exitCode = 1; return { text: `compile: ERROR ${String(e.message).slice(0, 300)}`, raw: 0 }; }
}

// Structural check of one graph (see lib/graphcheck.js): two reads, one line of output.
async function graphCheck(idx, graph) {
  const out = { text: '', raw: 0 };
  try {
    const f = await invoke(toolsetFor(idx, 'find_nodes'), 'find_nodes', { graph, title: '' });
    out.raw += f.raw;
    const found = valueOf(f.result);
    if (!Array.isArray(found)) { out.text = `graph check: ERROR ${shorten(String(found)).slice(0, 160)}`; return out; }
    const refs = found.map(x => (x && x.refPath) ? { refPath: x.refPath } : null).filter(Boolean);
    if (!refs.length) return out;
    const i = await invoke(toolsetFor(idx, 'get_node_infos'), 'get_node_infos', { nodes: refs });
    out.raw += i.raw;
    const infos = valueOf(i.result);
    if (!Array.isArray(infos)) return out;
    const c = require('./lib/graphcheck').check(infos);
    out.text = shorten(c.text); out.ok = c.ok;
    if (!c.ok) process.exitCode = 1;
  } catch (e) { out.text = `graph check skipped: ${String(e.message).slice(0, 120)}`; }
  return out;
}

// Who uses an asset and what it uses, in one call; engine and script packages are counted, not listed.
async function cmdRefs(argv) {
  const { flags, pos } = parseFlags(argv, { all: 'bool' });
  if (!pos[0]) fail(help('refs'));
  const idx = await ensureIndex();
  const ts = toolsetFor(idx, 'get_referencers');
  const out = []; let raw = 0;
  const names = list => {
    const mine = []; let other = 0;
    for (const p of list || []) { if (!flags.all && /^\/(Script|Engine)\//.test(p)) other++; else mine.push(String(p).split('/').pop().replace(/\..*$/, '')); }
    return (mine.length ? mine.sort().join(', ') : '—') + (other ? ` (+${other} engine/script)` : '');
  };
  for (const a of pos.join(',').split(',').filter(Boolean).map(unMsys)) {
    const pkg = expandRef(a).replace(/\.[^/]*$/, '');
    try {
      const r1 = await invoke(ts, 'get_referencers', { asset_path: pkg }); raw += r1.raw;
      const r2 = await invoke(ts, 'get_dependencies', { asset_path: pkg }); raw += r2.raw;
      out.push(`${pkg.split('/').pop()}\n  used by: ${names(valueOf(r1.result))}\n  uses: ${names(valueOf(r2.result))}`);
    } catch (e) { out.push(`${a}: ERROR ${String(e.message).slice(0, 200)}`); }
  }
  return { text: out.join('\n'), raw, what: 'refs' };
}

async function cmdCheck(argv) {
  const { flags, pos } = parseFlags(argv, { compile: 'bool' });
  if (!pos[0]) fail(help('check'));
  const idx = await ensureIndex();
  const parts = []; let raw = 0;
  let graphs = [];
  for (const g of pos.join(',').split(',').filter(Boolean).map(unMsys)) {
    if (g.includes(':')) { graphs.push(g); continue; }
    // A whole Blueprint: check each of its graphs.
    try {
      const r = await invoke(toolsetFor(idx, 'list_graphs'), 'list_graphs', { blueprint: { refPath: expandRef(g) } });
      raw += r.raw;
      const v = valueOf(r.result);
      if (!Array.isArray(v)) { parts.push(`${g}: ERROR ${shorten(String(v)).slice(0, 160)}`); continue; }
      graphs.push(...v.map(x => String((x && x.refPath) || x)));  // full paths: the asset may be new and not on disk yet
    } catch (e) { parts.push(`${g}: ERROR ${String(e.message).slice(0, 160)}`); }
  }
  graphs = [...new Set(graphs)];
  for (const g of graphs) {
    const c = await graphCheck(idx, { refPath: g.startsWith("/") ? g : expandRef(g) });
    raw += c.raw; parts.push(graphs.length > 1 ? `${shorten(g)}: ${(c.text || 'empty').replace(/^graph check: /, '')}` : (c.text || 'graph check: empty graph'));
  }
  if (flags.compile) {
    for (const bp of new Set(graphs.map(g => (g.startsWith("/") ? g : expandRef(g)).split(":")[0]))) { const c = await compileBp(idx, bp); raw += c.raw; parts.push(c.text); }
  }
  return { text: parts.join('\n') || '(no nodes found)', raw, what: 'check' };
}

// Events the DSL prints with no body, e.g. Enhanced Input events wired from Triggered instead of "then".
const EMPTY_EVENT = /^\(event (\S+)(?: \([^)]*\))?\)\s*$/gm;

// read_graph_dsl helpers, done server-side so the agent needs one call instead of three:
//  - when the DSL fails, return the graph's nodes (entry points + connected subgraphs) instead of an error;
//  - when it prints events with an empty body, look those events up and append their real body.
async function augmentDsl(idx, graph, result, ctx) {
  const { compactResult } = require('./lib/compact');
  const out = { text: '', raw: 0 };
  const call = async (name, a) => {
    try {
      const r = await invoke(toolsetFor(idx, name), name, a);
      out.raw += r.raw;
      return r.result && r.result.isError ? null : r.result;
    } catch { return null; }
  };
  const refsOf = r => { const v = valueOf(r); return Array.isArray(v) ? v.map(x => (x && x.refPath) || x).filter(x => typeof x === 'string') : []; };
  const subgraphs = async nodes => {
    const parts = []; const seen = new Set();
    for (const n of nodes) {
      if (seen.has(n)) continue;
      const r = await call('get_connected_subgraph', { node: { refPath: n } });
      const v = valueOf(r);
      if (!Array.isArray(v) || v.length < 2) continue;  // isolated node: nothing to add
      v.forEach(x => x && x.node && seen.add(x.node.refPath));
      parts.push(shorten(compactResult(r, { ...ctx, label: 'get_connected_subgraph', isRead: true })));
    }
    return parts;
  };
  if (result && result.isError) {
    let entries = refsOf(await call('find_nodes', { graph, title: '', entry_points_only: true }));
    if (!entries.length) entries = refsOf(await call('find_nodes', { graph, title: '' })).slice(0, 1);
    out.text = (await subgraphs(entries)).join('\n');
    return out;
  }
  const dsl = String(valueOf(result) || '');
  const names = [...dsl.matchAll(EMPTY_EVENT)].map(m => m[1]);
  if (!names.length) return out;
  const found = [];
  for (const name of names) {
    const title = name.replace(/^(EnhancedInputAction|InputAction|InputAxis|InputKey)/, '') || name;
    const hit = refsOf(await call('find_nodes', { graph, title }))[0];
    if (hit) found.push(hit);
  }
  const parts = await subgraphs(found);
  const body = parts.map(p => p.split('\n').filter(l => !l.startsWith('[')).join('\n'));  // the per-subgraph header repeats the graph name
  if (parts.length) out.text = `== event bodies the DSL omits (${parts.length})\n${body.join('\n')}`;
  return out;
}

// Class defaults of a Blueprint in one call: variables declared in it, inherited properties it overrides, and for each
// component only what differs from the component class. With property names, just those values from the CDO.
async function cmdDefaults(argv) {
  const { pos } = parseFlags(argv, {});
  if (!pos[0]) fail(help('defaults'));
  const idx = await ensureIndex();
  const objTs = ref.resolveToolset(idx, 'ObjectTools');
  const bpTs = ref.resolveToolset(idx, 'BlueprintTools');
  const actorTs = ref.resolveToolset(idx, 'ActorTools');
  const bpPath = expandRef(pos[0]);
  const name = bpPath.split('.').pop();
  const cdo = bpPath.replace(/\.(\w+)$/, '.Default__$1_C');
  let raw = 0;
  const call = async (ts, tool, args) => {
    const r = await invoke(ts, tool, args); raw += r.raw;
    if (r.result && r.result.isError) throw new Error(String(valueOf(r.result)));
    return valueOf(r.result);
  };
  const parseObj = v => (typeof v === 'string' ? JSON.parse(v) : v || {});
  const cdoOf = cls => { const p = String(cls && cls.refPath ? cls.refPath : cls); return /_C$/.test(p) ? p.replace(/\.(\w+)$/, '.Default__$1') : /^\/Script\//.test(p) ? p.replace(/\.(\w+)$/, '.Default__$1') : p.replace(/\.(\w+)$/, '.Default__$1_C'); };
  // get_properties fails as a whole when one property cannot be read: drop the unreadable ones and retry once.
  const getProps = async (inst, names) => {
    if (!names.length) return {};
    try { return parseObj(await call(objTs, 'get_properties', { instance: { refPath: inst }, properties: names })); } catch (e) {
      const m = String(e.message).match(/could not be read:\s*(.+)$/);
      if (!m) throw e;
      const bad = new Set(m[1].split(',').map(s => s.trim()));
      return parseObj(await call(objTs, 'get_properties', { instance: { refPath: inst }, properties: names.filter(n => !bad.has(n)) }));
    }
  };
  const listProps = async inst => Object.keys(parseObj(await call(objTs, 'list_properties', { instance: { refPath: inst } })));
  const show = n => (/^b[A-Z]/.test(n) ? n : n.charAt(0).toUpperCase() + n.slice(1));
  // Floats as the editor would show them: 0.05000000074505806 -> 0.05, 1.3e-13 -> 0, 89.9999999999997 -> 90.
  const round = x => (typeof x === 'number' && !Number.isInteger(x) ? (Math.abs(x) < 1e-6 ? 0 : Number(x.toPrecision(6))) : x);
  const tidyNum = v => JSON.parse(JSON.stringify(v, (k, x) => round(x)));
  const val = v => { const t = tidyNum(v); let s = typeof t === 'string' ? t : JSON.stringify(t).replace(/"(\w+)":/g, '$1:'); s = shorten(s); return s.length > 140 ? s.slice(0, 137) + '…' : s; };
  const same = (a, b) => JSON.stringify(tidyNum(a)) === JSON.stringify(tidyNum(b));
  // A reference to one of the Blueprint's own components or subobjects is wiring, not a value someone set.
  const ownRef = v => { const p = v && typeof v === 'object' && !Array.isArray(v) && v.refPath; return !!p && (p.includes(`Default__${name}_C:`) || p.includes(`${name}_C:`) || p.includes('_GEN_VARIABLE.')); };
  // For structs, only the fields that differ: BodyInstance={objectType:"X"} instead of the whole struct.
  const isObj = x => x && typeof x === 'object' && !Array.isArray(x) && !x.refPath;
  const delta = (a, b) => { if (!isObj(a) || !isObj(b)) return a; const o = {}; for (const k of Object.keys(a)) if (!same(a[k], b[k])) o[k] = delta(a[k], b[k]); return o; };

  if (pos.length > 1) {
    const names = pos.slice(1).join(',').split(',').filter(Boolean);
    const v = await getProps(cdo, names);
    return { text: `[${name} class defaults]\n` + Object.entries(v).map(([k, x]) => `${show(k)}=${val(x)}`).join('\n'), raw, what: 'defaults' };
  }
  const out = [];
  try {
    const parent = await call(bpTs, 'get_parent', { blueprint: { refPath: bpPath } });
    const parentCdo = cdoOf(parent);
    const mine = await listProps(cdo);
    let inherited = [];
    try { inherited = await listProps(parentCdo); } catch { /* parent not readable: everything counts as declared here */ }
    const inh = new Set(inherited);
    let comps = [];
    try { if (actorTs) comps = (await call(actorTs, 'get_components', { actor: { refPath: cdo } })) || []; } catch { /* not an actor */ }
    const compNames = new Set(comps.map(c => String(c.refPath || c).split(':').pop().replace(/_GEN_VARIABLE$/, '').toLowerCase()));
    const declared = mine.filter(n => !inh.has(n) && !compNames.has(n.toLowerCase()));
    const common = mine.filter(n => inh.has(n));
    const vMine = await getProps(cdo, [...declared, ...common]);
    const vParent = common.length ? await getProps(parentCdo, common) : {};
    out.push(`[${name} defaults · parent ${String(parent.refPath || parent).split('.').pop()} · only what is declared here or differs from the parent / component class]`);
    if (declared.length) out.push('declared here: ' + declared.filter(n => n in vMine).map(n => `${show(n)}=${val(vMine[n])}`).join('  '));
    const over = common.filter(n => n in vMine && n in vParent && !same(vMine[n], vParent[n]) && !ownRef(vMine[n]));
    if (over.length) out.push('overrides: ' + over.map(n => `${show(n)}=${val(delta(vMine[n], vParent[n]))}`).join('  '));
    for (const c of comps) {
      const ref0 = c.refPath || c;
      const cname = String(ref0).split(':').pop().replace(/_GEN_VARIABLE$/, '');
      try {
        const cls = await call(objTs, 'get_class', { instance: { refPath: ref0 } });
        const names = await listProps(ref0);
        const a = await getProps(ref0, names); const b = await getProps(cdoOf(cls), names.filter(n => n in a));
        const diff = Object.keys(a).filter(n => n in b && !same(a[n], b[n]) && !ownRef(a[n]));
        out.push(`${cname} (${String(cls.refPath || cls).split('.').pop()}): ${diff.length ? diff.map(n => `${show(n)}=${val(delta(a[n], b[n]))}`).join('  ') : 'class defaults'}`);
      } catch (e) { out.push(`${cname}: (could not read: ${String(e.message).slice(0, 100)})`); }
    }
  } catch (e) { return { text: shorten(`ERROR: ${String(e.message).slice(0, 300)}`), raw, what: 'defaults' }; }
  return { text: out.join('\n'), raw, what: 'defaults' };
}

async function cmdBp(argv) {
  const { flags, pos } = parseFlags(argv, { dsl: 'bool', full: 'bool' });
  if (!pos[0]) fail(help('bp'));
  const idx = await ensureIndex();
  const bpTs = ref.resolveToolset(idx, 'BlueprintTools');
  const actorTs = ref.resolveToolset(idx, 'ActorTools');
  const bpPath = expandRef(pos[0]);
  const name = bpPath.split('.').pop();
  let raw = 0;
  const call = async (ts, tool, args) => {
    try {
      const r = await invoke(ts, tool, args); raw += r.raw;
      if (r.result && r.result.isError) return { err: valueOf(r.result) };
      return { v: valueOf(r.result) };
    } catch (e) { return { err: e.message }; }
  };
  const tail = s => String(s && s.refPath ? s.refPath : s).split(/[.:]/).pop().replace(/_GEN_VARIABLE$/, '');
  const list = r => (r.err ? `(error: ${String(r.err).slice(0, 120)})` : (Array.isArray(r.v) && r.v.length ? r.v.map(tail).join(', ') : '—'));
  const parent = await call(bpTs, 'get_parent', { blueprint: { refPath: bpPath } });
  if (parent.err) return { text: shorten(`ERROR: ${parent.err}`), raw };
  const vars = await call(bpTs, 'list_variables', { blueprint: { refPath: bpPath } });
  const disp = await call(bpTs, 'list_event_dispatchers', { blueprint: { refPath: bpPath } });
  // Only actors have components; asking a widget logs a warning in the editor, so skip widget Blueprints.
  const isWidget = /Widget/i.test(tail(parent.v)) || /^WBP_/i.test(name);
  const comps = actorTs && !isWidget ? await call(actorTs, 'get_components', { actor: { refPath: bpPath.replace(/\.(\w+)$/, '.Default__$1_C') } }) : { err: 'n/a' };
  const graphs = await call(bpTs, 'list_graphs', { blueprint: { refPath: bpPath } });
  const lines = [`${name} : ${tail(parent.v)}`,
    `vars(${(vars.v || []).length}): ${list(vars)}`,
    `dispatchers: ${list(disp)}`];
  if (!comps.err) lines.push(`components: ${list(comps)}`); // widgets have no actor components
  const gl = []; const dsl = [];
  for (const g of graphs.v || []) {
    const gp = g.refPath || g;
    const r = await call(bpTs, 'read_graph_dsl', { graph: { refPath: gp } });
    const code = r.err ? `(error: ${r.err})` : String(r.v || '');
    const hidden = r.err ? 0 : (code.match(EMPTY_EVENT) || []).length;
    gl.push(r.err ? `${tail(gp)} (DSL fails; ue read_graph_dsl shows its nodes instead)`
      : `${tail(gp)} ${code.trim() ? code.split('\n').length : 0}${hidden ? ` (+${hidden} events without DSL body; ue read_graph_dsl adds them)` : ''}`);
    if (flags.dsl && code.trim()) dsl.push(`== ${tail(gp)}\n${code}`);
  }
  lines.push(`graphs(${gl.length}, DSL lines): ${gl.join(', ') || '—'}`);
  if (!flags.dsl && gl.length) lines.push(`next: ue read_graph_dsl graph=${name}:<Graph> for just the graphs you need (--dsl dumps all of them)`);
  return { text: shorten([...lines, ...dsl].join('\n')), raw };
}

// The log the running editor writes: <Project>.log normally, <Project>_2.log (…_N) when a second instance or a
// restart found the first one locked. Pick the most recently written one; backups (-backup-) are old sessions.
function currentLog() {
  if (!cfg.projectDir) return null;
  const dir = path.join(cfg.projectDir, 'Saved', 'Logs');
  const re = new RegExp(`^${cfg.projectName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(_\\d+)?\\.log$`, 'i');
  let best = null;
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!re.test(f)) continue;
      const t = fs.statSync(path.join(dir, f)).mtimeMs;
      if (!best || t > best.t) best = { f: path.join(dir, f), t };
    }
  } catch { /* no Logs folder */ }
  return best ? best.f : path.join(dir, `${cfg.projectName}.log`);
}

async function cmdLog(argv) {
  const { flags } = parseFlags(argv.map(a => (a === '-C' ? '--context' : a)), { new: 'bool', 'since-play': 'bool', grep: 'value', all: 'bool', tail: 'value', cats: 'value', cat: 'value', file: 'value', max: 'value', summary: 'bool', around: 'value', context: 'value', mcp: 'bool' });
  const { filterLines, projectCategories, DEFAULT_CATS, projectRelated, sessionInfo, summary, around } = require('./lib/logfilter');
  const file = flags.file || currentLog();
  if (!file || !fs.existsSync(file)) fail(`log not found: ${file} (use --file)`);
  const buf = fs.readFileSync(file);
  const curFile = path.join(cfg.stateDir, 'log-cursor.json');
  let from = 0;
  if (flags.new) {
    try { const c = JSON.parse(fs.readFileSync(curFile, 'utf8')); if (c.file === file && c.offset <= buf.length) from = c.offset; } catch { /* no cursor */ }
  }
  try { fs.writeFileSync(curFile, JSON.stringify({ file, offset: buf.length })); } catch { /* not critical */ }
  const part = buf.subarray(from).toString('utf8');
  const lines = part.split('\n');
  const projCats = projectCategories(cfg.projectDir);
  const modules = (() => { try { return fs.readdirSync(path.join(cfg.projectDir, 'Source'), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); } catch { return []; } })();
  const isProject = raw => projectRelated(raw, projCats, modules);
  const info = sessionInfo(buf.toString('utf8', 0, Math.min(buf.length, 8192)).split('\n'));
  const pie = sessionInfo(lines).pie;
  const facts = `${path.basename(file)}${info.opened ? `, opened ${info.opened}` : ''}, ${pie} Play session(s)`;
  if (flags.summary) {
    return { text: `[${facts} · errors and warnings per category; "about-the-project" = mentions its assets, source or log categories]\n${summary(lines, { cats: projCats, modules })}`, raw: buf.length - from, what: '--summary' };
  }
  if (flags.around) {
    const a = around(lines, flags.around, { context: flags.context === undefined ? 3 : Number(flags.context) });
    return { text: a.hits ? `[${facts} · ${a.hits} line(s) match /${flags.around}/, ">" marks them, numbers are log lines]\n${shortenLog(a.text)}` : `[${facts}] no line matches /${flags.around}/`, raw: buf.length - from, what: '--around' };
  }
  const cats = new Set([...DEFAULT_CATS, ...projCats, ...(flags.cats ? flags.cats.split(',') : [])]);
  const grep = flags.cat ? `^(${flags.cat.split(',').join('|')}):` : flags.grep;
  const r = filterLines(lines, { all: !!flags.all, grep, cats, isProject, showMcp: !!flags.mcp, sincePlay: !!flags['since-play'], tail: flags.tail === undefined ? 80 : Number(flags.tail) });
  const since = flags.new ? (from ? ', since the last ue log' : ', first read: everything') : flags['since-play'] ? (r.playFound ? ', since the last Play' : ', no Play in this session: everything') : '';
  const scope = flags.cat ? `every line of ${flags.cat}` : flags.all ? 'all categories' : 'errors, warnings, PrintString, LogTemp and project categories; other lines: --grep, --cat, --around';
  const hidden = r.mcpHidden ? ` · ${r.mcpHidden} warning(s) raised while serving MCP tool calls hidden (--mcp)` : '';
  const head = `[${facts}: ${r.kept} entries from ${r.total} lines${since} · ${scope} · "*" = about the project${hidden}]`;
  let body = r.text || '';
  const max = flags.max === undefined ? 6000 : Number(flags.max);
  if (max && body.length > max) {
    const cut = body.slice(-max);
    body = `… ${body.length - max} earlier chars cut (narrow with --grep RE, --new or --since-play; --max 0 = no cap)\n` + cut.slice(cut.indexOf('\n') + 1);
  }
  return { text: shortenLog(body ? `${head}\n${body}` : head), raw: buf.length - from, what: flags.new ? '--new' : '' };
}

// Live Coding compile from the running editor (LiveCodingToolset): no need to close the editor.
async function liveBuild(flags, engineRoot, logFile) {
  const build = require('./lib/build');
  let idx = await ensureIndex();
  let sets = ref.findToolsetForTool(idx, 'CompileLiveCoding');
  if (!sets.length) { idx = await ref.refresh(client(), refDir(), () => {}); sets = ref.findToolsetForTool(idx, 'CompileLiveCoding'); }
  if (!sets.length) fail('Live Coding toolset not available: enable the "LiveCodingToolset" plugin in the .uproject, restart the editor and turn on Live Coding in Editor Preferences');
  const t0 = Date.now();
  const { result, raw } = await invoke(sets[0], 'CompileLiveCoding', {}, 900);
  const out = String(valueOf(result) == null ? '' : valueOf(result));
  fs.writeFileSync(logFile, out);
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  if (result && result.isError) { process.exitCode = 1; return { text: `[live coding: ERROR in ${secs}s] ${shorten(out).slice(0, 2000)}`, raw, what: '--live' }; }
  const first = (out.split('\n').find(l => l.trim()) || '').trim();
  const summary = build.summarize(out, { projectDir: cfg.projectDir, engineDir: engineRoot, all: !!flags.all }).split('\n').filter(l => l.trim() !== first).join('\n').trim();
  const failed = /fail|error/i.test(first) || /^ERRORS/m.test(summary);
  process.exitCode = failed ? 1 : 0;
  return { text: `[live coding: ${first.slice(0, 160) || 'no status'} · ${secs}s · log: Saved/lean-unreal-mcp/last-build.log]${summary ? '\n' + summary : ''}`, raw, what: '--live' };
}

async function cmdBuild(argv) {
  const { flags, pos, rest } = parseFlags(argv, { platform: 'value', all: 'bool', live: 'bool' });
  if (!cfg.uproject) fail('.uproject not found (set UE_PROJECT)');
  const engineRoot = cfg.engineRoot();
  const logFile = path.join(cfg.stateDir, 'last-build.log');
  if (flags.live) return liveBuild(flags, engineRoot, logFile);
  if (!engineRoot) fail('engine not found (set UE_ROOT)');
  const build = require('./lib/build');
  const target = pos[0] || `${cfg.projectName}Editor`;
  const r = await build.run({ engineRoot, uproject: cfg.uproject, target, config: pos[1] || 'Development', platform: flags.platform || 'Win64', extra: rest, logFile });
  const summary = build.summarize(r.raw, { projectDir: cfg.projectDir, engineDir: engineRoot, all: !!flags.all });
  process.exitCode = r.code || 0;
  return { text: `[build ${target}: ${r.code === 0 ? 'OK' : `FAILED (exit code ${r.code})`} in ${r.seconds}s · log: Saved/lean-unreal-mcp/last-build.log]${summary ? '\n' + summary : ''}`, raw: r.raw.length };
}

async function cmdOutline(argv) {
  const { flags, pos } = parseFlags(argv, { h: 'bool', cpp: 'bool', full: 'bool', brief: 'bool' });
  if (!pos[0]) fail(help('outline'));
  if (!cfg.projectDir) fail('project not found (set UE_PROJECT)');
  const { outline } = require('./lib/outline');
  const both = !flags.h && !flags.cpp;
  const texts = []; let raw = 0;
  for (const a of pos) {
    const r = outline(cfg.projectDir, a, { h: both || !!flags.h, cpp: flags.brief ? !!flags.cpp : (both || !!flags.cpp), full: !!flags.full, brief: !!flags.brief });
    texts.push(r.text); raw += r.raw;
  }
  return { text: texts.join('\n'), raw };
}

// C++: one function's body by name, without reading the file.
async function cmdFn(argv) {
  const { flags, pos } = parseFlags(argv, { raw: 'bool', h: 'bool', cpp: 'bool', max: 'value' });
  if (!pos.length) fail(help('fn'));
  if (!cfg.projectDir) fail('project not found (set UE_PROJECT)');
  const both = !flags.h && !flags.cpp;
  const r = require('./lib/cppnav').fn(cfg.projectDir, pos.join(',').split(',').filter(Boolean), {
    raw: !!flags.raw, max: flags.max !== undefined ? Number(flags.max) : 200, h: both || !!flags.h, cpp: both || !!flags.cpp });
  return { text: r.text, raw: r.raw, what: 'fn' };
}

// C++: grep over Source/ and Plugins/, grouped by file, each hit with its enclosing function.
async function cmdGrep(argv) {
  // "-i" is accepted as shorthand for --ignore-case.
  const { flags, pos } = parseFlags(argv.map(a => (a === '-i' ? '--ignore-case' : a)), { 'ignore-case': 'bool', comments: 'bool', h: 'bool', cpp: 'bool', in: 'value', max: 'value' });
  if (!pos.length) fail(help('grep'));
  if (!cfg.projectDir) fail('project not found (set UE_PROJECT)');
  const both = !flags.h && !flags.cpp;
  const r = require('./lib/cppnav').grep(cfg.projectDir, pos.join(' '), {
    ignoreCase: !!flags['ignore-case'], comments: !!flags.comments, inPath: flags.in || '',
    max: flags.max !== undefined ? Number(flags.max) : 80, h: both || !!flags.h, cpp: both || !!flags.cpp });
  return { text: r.text, raw: r.raw, what: 'grep' };
}

// Agent Skills registered in the project/engine (guidance from Epic and plugins), listed and read compactly.
async function cmdSkills(argv) {
  const { pos } = parseFlags(argv, {});
  const idx = await ensureIndex();
  const ts = toolsetFor(idx, 'ListSkills');
  const l = await invoke(ts, 'ListSkills', {});
  let raw = l.raw;
  const all = valueOf(l.result) || {};
  const nameOf = p => p.split('.').pop().replace(/_C$/, '');
  if (!pos.length) {
    const lines = Object.entries(all).map(([p, d]) => `${nameOf(p)} — ${ref.firstLine(d)}`);
    return { text: `[${lines.length} skills · ue skills <name> to read one]\n${lines.join('\n')}`, raw, what: 'list' };
  }
  // "blueprint_basics", "BlueprintBasics" and "blueprint basics" all match BlueprintBasicsSkill.
  const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const q = pos.join(' ');
  const matches = Object.keys(all).filter(p => norm(nameOf(p)).includes(norm(q)));
  if (!matches.length) fail(`no skill matches "${q}" (ue skills lists them)`);
  if (matches.length > 3) fail(`"${q}" matches ${matches.length} skills: ${matches.map(nameOf).join(', ')} — be more specific`);
  const g = await invoke(ts, 'GetSkills', { skillPaths: matches });
  raw += g.raw;
  const v = valueOf(g.result) || {};
  const text = Object.entries(v).map(([p, d]) => `== ${nameOf(p)}\n${(d && d.instructions) || JSON.stringify(d)}`).join('\n');
  return { text, raw, what: 'read' };
}

// Runs a Python script inside the editor; only run()'s return value comes back (see lib/script.js).
async function cmdScript(argv) {
  const { flags, pos } = parseFlags(argv, { max: 'value', raw: 'bool', timeout: 'value' });
  if (!pos[0]) fail(help('script'));
  const body = fs.readFileSync(pos[0], 'utf8');
  const idx = await ensureIndex();
  const { buildScript } = require('./lib/script');
  const script = buildScript(body, t => `${toolsetFor(idx, t)}.${t}`, n => (cfg.projectDir ? assets().lookup(n) : []));
  const { result, raw } = await invoke(toolsetFor(idx, 'execute_tool_script'), 'execute_tool_script', { script }, Number(flags.timeout) || 300);
  if (flags.raw) return { text: JSON.stringify(result), raw };
  require('./lib/cache').invalidate(cfg.stateDir); // a script may write anything
  const { compactResult, capOutput } = require('./lib/compact');
  const ctx = { stateDir: cfg.stateDir, label: 'script', logTail: 80, isRead: false };
  let text = shorten(compactResult(result, ctx));
  if (result && result.isError) { text = `ERROR: ${paramError(text)}`; process.exitCode = 1; }
  return { text: capOutput(text, flags.max === undefined ? 15000 : Number(flags.max), ctx), raw };
}

async function cmdStats(argv) {
  const { flags } = parseFlags(argv, { reset: 'bool' });
  return { text: stats.report(cfg.stateDir, { reset: !!flags.reset }), nostats: true };
}

async function cmdHelp(argv) { return { text: help(argv[0]), nostats: true }; }

// ue bench <file>: run each command of the file (one per line, # = comment) on a cold re-read cache and print what it
// would have cost raw versus what was printed. Use it on your own project to see where the savings come from.
async function cmdBench(argv) {
  const { pos } = parseFlags(argv, {});
  if (!pos[0]) fail(help('bench'));
  const lines = fs.readFileSync(pos[0], 'utf8').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  const tok = c => Math.round(c / 3.5);
  const rows = []; let R = 0; let O = 0;
  for (const l of lines) {
    require('./lib/cache').invalidate(cfg.stateDir);
    const toks = splitLine(l);
    let r;
    try { r = await run(toks[0], toks.slice(1), true); } catch (e) { r = { text: `ERROR: ${e.message}`, raw: 0 }; }
    const raw = r.raw || 0; const out = (r.text || '').length;
    R += raw; O += out;
    rows.push(`${l.length > 60 ? l.slice(0, 57) + '…' : l}\t${tok(raw).toLocaleString('en-US')}\t${tok(out).toLocaleString('en-US')}\t${raw ? Math.round(100 * (1 - out / raw)) + '%' : '—'}`);
  }
  return { text: [`[${rows.length} commands · ~tokens: raw MCP/file size vs printed]`, 'command\traw\tprinted\tsaved', ...rows,
    `TOTAL\t${tok(R).toLocaleString('en-US')}\t${tok(O).toLocaleString('en-US')}\t${R ? Math.round(100 * (1 - O / R)) + '%' : '—'}`].join('\n'), nostats: true };
}

async function cmdBatch(argv = []) {
  // Commands as arguments (ue batch "bp BP_X" "log --new") or one per line on stdin.
  const input = argv.length ? argv.join('\n') : fs.readFileSync(0, 'utf8');
  const out = [];
  for (const line of input.split(/\r?\n/)) {
    const l = line.trim();
    if (!l || l.startsWith('#')) continue;
    const toks = splitLine(l);
    let r;
    try { r = await run(toks[0], toks.slice(1), true); }
    catch (e) { r = { text: `ERROR: ${e.message}` }; }
    out.push(`## ${l.length > 120 ? l.slice(0, 117) + '…' : l}\n${r.text}`);
  }
  return { text: (editorWarning ? editorWarning + '\n' : '') + out.join('\n'), nostats: true };
}

const COMMANDS = { info: cmdInfo, ref: cmdRef, call: cmdCall, bp: cmdBp, skills: cmdSkills, script: cmdScript, check: cmdCheck, log: cmdLog, build: cmdBuild, outline: cmdOutline, defaults: cmdDefaults, refs: cmdRefs, fn: cmdFn, grep: cmdGrep, stats: cmdStats, help: cmdHelp, batch: cmdBatch, bench: cmdBench };

async function run(cmd, argv, nested = false) {
  let fn = COMMANDS[cmd];
  if (!fn) { fn = cmdCall; argv = [cmd, ...argv]; cmd = 'call'; }  // "ue read_graph_dsl …" = "ue call read_graph_dsl …"
  if (nested && (fn === cmdBatch || fn === cmdBench)) fail("batch and bench cannot be nested");
  const r = await fn(argv);
  // Wrong-editor warning: once per invocation (batch prints it once at the top, not per line).
  if (editorWarning && !nested && fn !== cmdBatch) r.text = `${editorWarning}\n${r.text || ''}`;
  if (!r.nostats) stats.record(cfg.stateDir, cmd, r.what || '', r.raw || 0, (r.text || '').length);
  return r;
}

(async () => {
  const [cmd, ...argv] = process.argv.slice(2);
  if (!cmd || cmd === '--help' || cmd === '-h') { console.log(help()); return; }
  const r = await run(cmd, argv);
  if (r.text) console.log(r.text);
})().catch(e => {
  process.stderr.write(`ue: ${e instanceof UsageError ? e.message : e.message}\n`);
  process.exit(1);
});
