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
  if (schema.type === 'string' && typeof value !== 'string') return String(value);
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
    fail(`"${toolName}" exists in several toolsets: ${sets.map(ref.short).join(', ')} — say which one`);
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
    const re = new RegExp(flags.find, 'i');
    const hits = [];
    for (const t of idx) {
      for (const tool of ref.loadToolset(refDir(), t.name).tools || []) {
        if (re.test(ref.short(tool.name)) || re.test(tool.description || '')) hits.push(`${ref.short(t.name)}.${ref.signature(tool)} — ${ref.firstLine(tool.description)}`);
      }
    }
    return { text: hits.length ? hits.slice(0, 40).join('\n') + (hits.length > 40 ? `\n… +${hits.length - 40} more, narrow the search` : '') : 'no results' };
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

const CALL_FLAGS = { raw: 'bool', max: 'value', 'all-logs': 'bool', timeout: 'value', full: 'bool', types: 'bool', pos: 'bool', knots: 'bool', 'no-check': 'bool' };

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
    else if (!flags['no-check'] && /^BlueprintTools/.test(ref.short(toolset))) {
      const graph = graphOfArgs(args);
      if (graph) { const c = await graphCheck(idx, graph); raw += c.raw; if (c.text) text = `${text.trim() ? text.trim() + '\n' : ''}${c.text}`; }
    }
  }
  return { text: note + capOutput(text, flags.max === undefined ? 15000 : Number(flags.max), ctx), raw, what: toolName };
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

async function cmdCheck(argv) {
  const { pos } = parseFlags(argv, {});
  if (!pos[0]) fail(help('check'));
  const idx = await ensureIndex();
  const parts = []; let raw = 0;
  let graphs = [];
  for (const g of pos.join(',').split(',').filter(Boolean)) {
    if (g.includes(':')) { graphs.push(g); continue; }
    // A whole Blueprint: check each of its graphs.
    try {
      const r = await invoke(toolsetFor(idx, 'list_graphs'), 'list_graphs', { blueprint: { refPath: expandRef(g) } });
      raw += r.raw;
      const v = valueOf(r.result);
      if (!Array.isArray(v)) { parts.push(`${g}: ERROR ${shorten(String(v)).slice(0, 160)}`); continue; }
      graphs.push(...v.map(x => shorten(String((x && x.refPath) || x))));
    } catch (e) { parts.push(`${g}: ERROR ${String(e.message).slice(0, 160)}`); }
  }
  graphs = [...new Set(graphs)];
  for (const g of graphs) {
    const c = await graphCheck(idx, { refPath: expandRef(g) });
    raw += c.raw; parts.push(graphs.length > 1 ? `${g}: ${c.text.replace(/^graph check: /, '')}` : c.text);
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
  const { flags } = parseFlags(argv, { new: 'bool', 'since-play': 'bool', grep: 'value', all: 'bool', tail: 'value', cats: 'value', file: 'value', max: 'value' });
  const { filterLines, projectCategories, DEFAULT_CATS } = require('./lib/logfilter');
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
  const cats = new Set([...DEFAULT_CATS, ...projectCategories(cfg.projectDir), ...(flags.cats ? flags.cats.split(',') : [])]);
  const r = filterLines(part.split('\n'), { all: !!flags.all, grep: flags.grep, cats, sincePlay: !!flags['since-play'], tail: flags.tail === undefined ? 80 : Number(flags.tail) });
  const since = flags.new ? (from ? ', since the last ue log' : ', first read: everything') : flags['since-play'] ? (r.playFound ? ', since the last Play' : ', no Play in this session: everything') : '';
  const scope = flags.all ? 'all categories' : 'errors, warnings, PrintString, LogTemp and project categories; other lines hidden, search them with --grep';
  const head = `[${path.basename(file)}: ${r.kept} entries from ${r.total} lines${since} · ${scope}]`;
  let body = r.text || '';
  const max = flags.max === undefined ? 6000 : Number(flags.max);
  if (max && body.length > max) {
    const cut = body.slice(-max);
    body = `… ${body.length - max} earlier chars cut (narrow with --grep RE, --new or --since-play; --max 0 = no cap)\n` + cut.slice(cut.indexOf('\n') + 1);
  }
  return { text: shorten(body ? `${head}\n${body}` : head), raw: buf.length - from, what: flags.new ? '--new' : '' };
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
  const { flags, pos } = parseFlags(argv, { h: 'bool', cpp: 'bool', full: 'bool' });
  if (!pos[0]) fail(help('outline'));
  if (!cfg.projectDir) fail('project not found (set UE_PROJECT)');
  const { outline } = require('./lib/outline');
  const both = !flags.h && !flags.cpp;
  const texts = []; let raw = 0;
  for (const a of pos) {
    const r = outline(cfg.projectDir, a, { h: both || !!flags.h, cpp: both || !!flags.cpp, full: !!flags.full });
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

async function cmdBatch() {
  const input = fs.readFileSync(0, 'utf8');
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

const COMMANDS = { info: cmdInfo, ref: cmdRef, call: cmdCall, bp: cmdBp, skills: cmdSkills, script: cmdScript, check: cmdCheck, log: cmdLog, build: cmdBuild, outline: cmdOutline, fn: cmdFn, grep: cmdGrep, stats: cmdStats, help: cmdHelp, batch: cmdBatch };

async function run(cmd, argv, nested = false) {
  let fn = COMMANDS[cmd];
  if (!fn) { fn = cmdCall; argv = [cmd, ...argv]; cmd = 'call'; }  // "ue read_graph_dsl …" = "ue call read_graph_dsl …"
  if (nested && fn === cmdBatch) fail('batch cannot be nested');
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
