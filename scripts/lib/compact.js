// Compacts an MCP tool response before printing it:
//  - unwraps {"returnValue": X}; decodes JSON nested in strings; {"refPath": X} -> X
//  - drops empty fields (null, "", [], {})
//  - node lists (NodeInfo) -> one line per node, each connection once, reroutes collapsed
//  - lists of homogeneous objects -> table (header once, one row per object)
//  - base64 images -> file; log line arrays -> log filter; plain strings as they are
'use strict';
const fs = require('fs');
const path = require('path');
const { filterLines, looksLikeLogLines } = require('./logfilter');

function tryJson(s) {
  const t = s.trim();
  if (!(t.startsWith('{') && t.endsWith('}')) && !(t.startsWith('[') && t.endsWith(']'))) return undefined;
  try { return JSON.parse(t); } catch { return undefined; }
}

function saveImage(data, mime, ctx) {
  const ext = /jpe?g/.test(mime) ? 'jpg' : /webp/.test(mime) ? 'webp' : 'png';
  const dir = path.join(ctx.stateDir, 'img');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${ctx.label || 'image'}-${Date.now()}.${ext}`);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  return file;
}

// ---------- readable pin types ----------
const BASIC = {
  'Float (single-precision)': 'float', 'Float (double-precision)': 'double', 'Float': 'float', 'Real': 'double',
  'Integer': 'int', 'Integer64': 'int64', 'Boolean': 'bool', 'String': 'str', 'Name': 'name', 'Text': 'text',
  'Byte': 'byte', 'Vector': 'vec', 'Vector 2D': 'vec2', 'Rotator': 'rot', 'Transform': 'xform', 'Exec': '',
  'Linear Color': 'color', 'Wildcard': '*',
};
function simpleType(t) {
  if (!t || typeof t !== 'string') return t;
  if (BASIC[t] !== undefined) return BASIC[t];
  let m;
  if ((m = t.match(/^Array of (.+)$/i))) return simpleType(m[1]) + '[]';
  if ((m = t.match(/^Set of (.+)$/i))) return `set<${simpleType(m[1])}>`;
  if ((m = t.match(/^Map of (.+?) to (.+)$/i))) return `map<${simpleType(m[1])},${simpleType(m[2])}>`;
  const nm = s => s.replace(/\s+/g, '');
  if ((m = t.match(/^(.+) Soft Object Reference$/))) return `soft<${nm(m[1])}>`;
  if ((m = t.match(/^(.+) Soft Class Reference$/))) return `softclass<${nm(m[1])}>`;
  if ((m = t.match(/^(.+) Object Reference$/))) return nm(m[1]) + '*';
  if ((m = t.match(/^(.+) Class Reference$/))) return `class<${nm(m[1])}>`;
  if ((m = t.match(/^(.+) Interface Reference$/))) return `iface<${nm(m[1])}>`;
  if ((m = t.match(/^(.+) Structure$/))) return nm(m[1]);
  if ((m = t.match(/^(.+) Enum$/))) return nm(m[1]);
  return t;
}

// ---------- NodeInfo[] -> one line per node ----------
const refOf = r => (r && typeof r === 'object' ? r.refPath : r) || '';
const isNodeInfoList = v => Array.isArray(v) && v.length > 0 &&
  v.every(x => x && typeof x === 'object' && x.node && x.type_id !== undefined && (x.input_pins || x.output_pins));

function renderNodeInfos(list, ctx) {
  const graphOf = p => { const i = p.lastIndexOf('.'); return i > 0 ? p.slice(0, i) : ''; };
  const graphs = new Set(list.map(n => graphOf(refOf(n.node))));
  const one = graphs.size === 1 ? [...graphs][0] : null;
  const id = p => (one && p.startsWith(one + '.') ? p.slice(one.length + 1) : p).replace(/^K2Node_/, '').replace(/\.K2Node_/, '.');
  const byRef = new Map(list.map(n => [refOf(n.node), n]));
  const pinOf = new Map(); // "ref|dir|idx" -> pin
  for (const n of list) for (const p of [...(n.input_pins || []), ...(n.output_pins || [])]) {
    const pid = p.pin_id || {};
    pinOf.set(`${refOf(pid.node)}|${pid.direction}|${pid.index_id}`, p);
  }
  const isExec = p => p && p.type_id === 'Exec';
  const isKnot = n => n && /RerouteNode|\|Knot$|^Knot/.test(n.type_id);
  const dataOuts = n => (n.output_pins || []).filter(p => !isExec(p));
  // Walk back through reroutes to the real source (when it is in the list).
  const resolve = c => {
    let cur = c; let guard = 0;
    while (!ctx.knots && guard++ < 50) {
      const n = byRef.get(refOf(cur.node));
      if (!isKnot(n)) break;
      const inp = (n.input_pins || [])[0];
      const src = inp && (inp.connected_pins || [])[0];
      if (!src) break;
      cur = src;
    }
    return cur;
  };
  // Exec flows forward: follow reroutes to the real targets (a reroute may fan out).
  const forward = (c, depth = 0) => {
    const n = byRef.get(refOf(c.node));
    if (ctx.knots || !isKnot(n) || depth > 50) return [c];
    const next = (n.output_pins || []).flatMap(p => p.connected_pins || []);
    return next.length ? next.flatMap(x => forward(x, depth + 1)) : [c];
  };
  const pinLabel = (c, omitNames) => {
    const n = byRef.get(refOf(c.node));
    const p = pinOf.get(`${refOf(c.node)}|${c.direction}|${c.index_id}`);
    const nodeId = id(refOf(c.node));
    if (!p) return `${nodeId}.#${c.index_id}`;
    if (omitNames.includes(p.name)) return nodeId;
    if (n && c.direction === 'EGPD_Output' && !isExec(p) && dataOuts(n).length === 1) return nodeId;
    return `${nodeId}.${p.name}`;
  };
  const val = v => (typeof v === 'string' ? v : JSON.stringify(v)).replace(/,\s+/g, ',');
  const ty = p => (ctx.types && simpleType(p.type_id) ? `:${simpleType(p.type_id)}` : '');
  const nodeTitle = t => { const s = String(t).split('|').filter(Boolean).pop() || String(t); return s === 'RerouteNode' ? 'Reroute' : s; };

  const out = [];
  if (one) out.push(`[${one} · ${list.length} nodes · ref = <graph>.<id>]`);
  for (const n of list) {
    if (!ctx.knots && isKnot(n)) {
      const src = ((n.input_pins || [])[0] || {}).connected_pins || [];
      if (src.length && byRef.has(refOf(src[0].node))) continue; // internal reroute: collapsed
    }
    const parts = [`${id(refOf(n.node))} ${nodeTitle(n.type_id)}`];
    if (ctx.pos && n.position) parts[0] += ` @${Math.round(n.position.x)},${Math.round(n.position.y)}`;
    for (const p of n.input_pins || []) {
      const conns = p.connected_pins || [];
      if (isExec(p)) {
        // exec connections are printed on the output side; here only those coming from outside the list
        const ext = conns.filter(c => !byRef.has(refOf(c.node)));
        if (ext.length) parts.push(`${p.name}←${ext.map(c => pinLabel(c, ['then'])).join(',')}`);
        continue;
      }
      if (conns.length) parts.push(`${p.name}${ty(p)}←${conns.map(c => pinLabel(resolve(c), ['ReturnValue'])).join(',')}`);
      else if (p.value !== undefined && p.value !== '' && p.name !== 'self') parts.push(`${p.name}${ty(p)}=${val(p.value)}`);
    }
    const execOuts = (n.output_pins || []).filter(isExec);
    for (const p of n.output_pins || []) {
      const conns = p.connected_pins || [];
      if (!conns.length) continue;
      if (isExec(p)) {
        const name = execOuts.length === 1 && p.name === 'then' ? '' : p.name;
        parts.push(`${name}→${conns.flatMap(forward).map(c => pinLabel(c, ['execute'])).join(',')}`);
      } else {
        // data: printed on the input side unless the target is outside the list
        const ext = conns.filter(c => !byRef.has(refOf(c.node)));
        if (ext.length) parts.push(`${p.name}${ty(p)}→${ext.map(c => pinLabel(c, [])).join(',')}`);
      }
    }
    out.push(parts.join('  '));
  }
  return out.join('\n');
}

// ---------- tables for lists of homogeneous objects ----------
const isScalar = x => x === null || ['string', 'number', 'boolean'].includes(typeof x);
function asTable(arr) {
  if (arr.length < 2 || !arr.every(x => x && typeof x === 'object' && !Array.isArray(x))) return null;
  const keys = [];
  for (const o of arr) for (const k of Object.keys(o)) if (!keys.includes(k)) keys.push(k);
  if (keys.length < 2 || keys.length > 14) return null;
  const avg = arr.reduce((a, o) => a + Object.keys(o).length, 0) / arr.length;
  if (keys.length > avg * 1.5) return null; // not homogeneous
  const cell = v => (v === undefined ? '' : isScalar(v) ? String(v) : JSON.stringify(v)).replace(/[\t\n]+/g, ' ');
  return [`[${arr.length} rows] ${keys.join('\t')}`, ...arr.map(o => keys.map(k => cell(o[k])).join('\t'))].join('\n');
}

const isEmpty = v => v === null || v === undefined || v === '' ||
  (Array.isArray(v) && v.length === 0) || (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);

function transform(v, ctx, depth = 0) {
  if (depth > 30) return v;
  if (typeof v === 'string') {
    const j = tryJson(v);
    return j === undefined ? v : transform(j, ctx, depth + 1);
  }
  if (Array.isArray(v)) {
    if (isNodeInfoList(v)) return renderNodeInfos(v, ctx);
    if (!ctx.allLogs && looksLikeLogLines(v)) {
      const r = filterLines(v, { tail: ctx.logTail });
      return `[log filtered: ${r.kept} of ${r.total} lines; --all-logs for everything]\n${r.text}`;
    }
    const items = v.map(x => transform(x, ctx, depth + 1));
    return asTable(items) || items;
  }
  if (v && typeof v === 'object') {
    const keys = Object.keys(v);
    if (typeof v.data === 'string' && v.data.length > 200 && /^image\//.test(v.mimeType || v.mime_type || '')) {
      return `[image saved: ${saveImage(v.data, v.mimeType || v.mime_type, ctx)}]`;
    }
    if (keys.length === 1 && keys[0] === 'returnValue') return transform(v.returnValue, ctx, depth + 1);
    if (keys.length === 1 && keys[0] === 'refPath' && typeof v.refPath === 'string') return v.refPath;
    const o = {};
    for (const k of keys) {
      const t = transform(v[k], ctx, depth + 1);
      if (!isEmpty(t)) o[k] = t;
    }
    return o;
  }
  return v;
}

function render(v) {
  if (typeof v === 'string') return v;
  if (v === undefined || v === null) return '';
  if (Array.isArray(v) && v.length >= 4 && v.every(x => typeof x === 'string' && /^\/[A-Za-z]\w*(\/[\w\- ]+)+(\.\w+)?$/.test(x))) return groupPaths(v);
  if (Array.isArray(v) && v.every(x => typeof x === 'string' && !x.includes('\n'))) return v.join('\n');
  return JSON.stringify(v);
}

// A list of asset paths -> one line per folder ("Folder/: A, B, C"), common prefix printed once. Asset names
// alone are enough to refer to them again (short asset paths).
function groupPaths(list) {
  const pkgs = list.map(p => p.replace(/\.\w+$/, ''));
  const dirs = pkgs.map(p => p.slice(0, p.lastIndexOf('/')));
  let base = dirs[0].split('/');
  for (const d of dirs.slice(1)) { const q = d.split('/'); let k = 0; while (k < base.length && base[k] === q[k]) k++; base = base.slice(0, k); }
  const prefix = base.join('/');
  const by = new Map();
  pkgs.forEach((p, i) => { const d = dirs[i].slice(prefix.length).replace(/^\//, ''); if (!by.has(d)) by.set(d, []); by.get(d).push(p.slice(p.lastIndexOf('/') + 1)); });
  const rows = [...by.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([d, names]) => `${d ? d + '/' : './'}: ${names.sort().join(', ')}`);
  return [`[${list.length} assets under ${prefix || '/'}/ · grouped by folder · names work as short paths]`, ...rows].join('\n');
}

/** Turns a tools/call result into compact text. */
function compactResult(result, ctx) {
  const parts = [];
  for (const c of (result && result.content) || []) {
    if (c.type === 'text') parts.push(render(transform(c.text, ctx)));
    else if (c.type === 'image') parts.push(`[image saved: ${saveImage(c.data, c.mimeType || 'image/png', ctx)}]`);
    else if (c.type === 'resource' && c.resource) parts.push(render(transform(c.resource.text || c.resource, ctx)));
    else parts.push(render(c));
  }
  if (!parts.length && result && result.structuredContent) parts.push(render(transform(result.structuredContent, ctx)));
  const text = parts.filter(p => p !== '').join('\n');
  if (text === '' || text === 'null') return ctx.isRead ? '(empty)' : 'OK';
  return text === 'true' && !ctx.isRead ? 'OK' : text;
}

/** Cuts huge output and saves the full version to disk. */
function capOutput(text, max, ctx) {
  if (!max || text.length <= max) return text;
  const dir = path.join(ctx.stateDir, 'out');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${ctx.label || 'out'}-${Date.now()}.txt`);
  fs.writeFileSync(file, text);
  return `${text.slice(0, max)}\n… [cut: ${text.length} chars in total; full text in ${file} — read it in parts or use --max 0]`;
}

module.exports = { compactResult, capOutput, transform, simpleType };
