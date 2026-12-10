// Compact reference of the MCP toolsets: dumped to disk once, then queried without any MCP calls.
'use strict';
const fs = require('fs');
const path = require('path');

const short = full => String(full).split('.').pop();

// ---------- JSON Schema types -> short notation ----------
function typeOf(s) {
  if (!s || typeof s !== 'object') return 'any';
  if (s.enum) return s.enum.map(v => JSON.stringify(v)).join('|');
  if (s.anyOf || s.oneOf) {
    const opts = (s.anyOf || s.oneOf).filter(x => x && x.type !== 'null').map(typeOf);
    const nullable = (s.anyOf || s.oneOf).some(x => x && x.type === 'null');
    return opts.join('|') + (nullable ? '|null' : '');
  }
  if (s.type === 'array') return typeOf(s.items) + '[]';
  if (s.type === 'object' || s.properties) {
    const props = s.properties || {};
    const keys = Object.keys(props);
    if (keys.length === 1 && keys[0] === 'refPath') return `ref<${short(s.title || 'Object')}>`;
    if (s.title && keys.length) return `${short(s.title)}{${keys.join(',')}}`;
    if (keys.length) return `{${keys.map(k => `${k}:${typeOf(props[k])}`).join(',')}}`;
    return s.title ? short(s.title) : 'object';
  }
  if (Array.isArray(s.type)) return s.type.filter(t => t !== 'null').join('|');
  return s.type || 'any';
}

function firstLine(desc) {
  const t = String(desc || '').trim();
  const line = t.split(/\n\s*\n|\n\s*(Args|Returns|Raises|Example)s?:/)[0].replace(/\s+/g, ' ').trim();
  const m = line.match(/^(.{20,}?[.!?])(\s|$)/);
  return (m ? m[1] : line).slice(0, 160);
}

function signature(tool) {
  const sch = tool.inputSchema || {};
  const props = sch.properties || {};
  const req = new Set(sch.required || []);
  const params = Object.entries(props).map(([k, v]) => {
    let p = `${k}${req.has(k) ? '' : '?'}:${typeOf(v)}`;
    if (v && v.default !== undefined) p += `=${JSON.stringify(v.default)}`;
    return p;
  });
  let ret = '';
  const out = tool.outputSchema && tool.outputSchema.properties;
  if (out && out.returnValue) ret = ' -> ' + typeOf(out.returnValue);
  return `${short(tool.name)}(${params.join(', ')})${ret}`;
}

function detail(tool) {
  const lines = [signature(tool), ''];
  const desc = String(tool.description || '').replace(/\r/g, '');
  // Remove the common indentation (Python docstrings come indented).
  const ls = desc.split('\n');
  const ind = Math.min(...ls.slice(1).filter(l => l.trim()).map(l => l.match(/^\s*/)[0].length), 99);
  lines.push([ls[0], ...ls.slice(1).map(l => l.slice(Math.min(ind, l.match(/^\s*/)[0].length)))].join('\n').trim());
  const props = (tool.inputSchema || {}).properties || {};
  const withDesc = Object.entries(props).filter(([, v]) => v && v.description && !/^Represents a reference to a UObject/.test(v.description));
  if (withDesc.length && !/Args:/.test(desc)) {
    lines.push('', 'Params:');
    for (const [k, v] of withDesc) lines.push(`  ${k}: ${v.description.replace(/\s+/g, ' ')}`);
  }
  return lines.join('\n');
}

// ---------- Dump and cache ----------
function parseToolsetList(text) {
  const out = [];
  const re = /^- ([A-Za-z_][\w]*(?:\.[\w]+)+): ?(.*)$/gm;
  let m;
  while ((m = re.exec(text))) out.push({ name: m[1], desc: m[2].trim() });
  return out;
}

async function refresh(client, dir, log = () => {}) {
  fs.mkdirSync(dir, { recursive: true });
  const listRes = await client.tool('list_toolsets', {});
  const listText = (listRes.content || []).map(c => c.text || '').join('\n');
  const sets = parseToolsetList(listText);
  const index = [];
  for (const s of sets) {
    let res;
    try { res = await client.tool('describe_toolset', { toolset_name: s.name }); }
    catch (e) { log(`  ! ${s.name}: ${e.message}`); continue; }
    const txt = (res.content || []).map(c => c.text || '').join('');
    let j; try { j = JSON.parse(txt); } catch { log(`  ! ${s.name}: response is not JSON`); continue; }
    fs.writeFileSync(path.join(dir, `${s.name}.json`), JSON.stringify(j));
    index.push({ name: s.name, desc: firstLine(j.description || s.desc), tools: (j.tools || []).map(t => short(t.name)) });
  }
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ created: new Date().toISOString(), toolsets: index }));
  return index;
}

function loadIndex(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')).toolsets; } catch { return null; }
}

function loadToolset(dir, full) {
  return JSON.parse(fs.readFileSync(path.join(dir, `${full}.json`), 'utf8'));
}

// Resolves "blueprint", "BlueprintTools" or the full name to the full toolset name.
function resolveToolset(index, q) {
  if (!q) return null;
  const lq = q.toLowerCase();
  const exact = index.find(t => t.name.toLowerCase() === lq || short(t.name).toLowerCase() === lq);
  if (exact) return exact.name;
  // In order of preference: an exact segment ("blueprint" -> ...blueprint.BlueprintTools),
  // the short name starts with the query, or contains it.
  for (const test of [
    t => t.name.toLowerCase().split('.').includes(lq),
    t => short(t.name).toLowerCase().startsWith(lq),
  ]) {
    const c = index.filter(test);
    if (c.length === 1) return c[0].name;
  }
  const cands = index.filter(t => t.name.toLowerCase().includes(lq));
  if (cands.length === 1) return cands[0].name;
  if (cands.length > 1) {
    const err = new Error(`ambiguous toolset "${q}": ${cands.map(c => short(c.name)).join(', ')}`);
    err.code = 'AMBIGUOUS'; throw err;
  }
  return null;
}

// When only the tool is given, find which toolset has it.
function findToolsetForTool(index, toolName) {
  const hits = index.filter(t => t.tools.includes(toolName));
  return hits.map(h => h.name);
}

function findTool(dir, full, toolName) {
  const j = loadToolset(dir, full);
  return (j.tools || []).find(t => short(t.name) === toolName) || null;
}

module.exports = { refresh, loadIndex, loadToolset, resolveToolset, findToolsetForTool, findTool, signature, detail, firstLine, typeOf, short };
