'use strict';
// Structural check of a Blueprint graph after a write. MCP graph edits are additive, so the usual failures are
// leftover islands (nodes no execution path reaches), nodes with no links at all, and, in functions, execution
// paths that stop before the Return node. Input: get_node_infos' returnValue. Output: one line, or a few.

const tail = p => String(p || '').split(/[.:]/).pop().replace(/^K2Node_/, '');
const isExec = pin => pin.type_id === 'Exec';
const isComment = n => /comment/i.test(n.type_id || '') || /EdGraphNode_Comment/.test(n.node.refPath);
const isKnot = n => /RerouteNode/.test(n.type_id || '') || /Knot_/.test(n.node.refPath);
const isReturn = n => /ReturnNode/.test(n.type_id || '') || /FunctionResult_/.test(n.node.refPath);

function check(infos) {
  const nodes = (infos || []).filter(n => n && n.node && !isComment(n));
  const byRef = new Map(nodes.map(n => [n.node.refPath, n]));
  const pins = n => [...(n.input_pins || []), ...(n.output_pins || [])];
  const links = n => pins(n).reduce((a, p) => a + ((p.connected_pins || []).length), 0);
  const execIn = n => (n.input_pins || []).filter(isExec);
  const execOut = n => (n.output_pins || []).filter(isExec);
  // Entry points: nodes that start execution (function entry, events): exec outputs but no exec input.
  const entries = nodes.filter(n => execOut(n).length && !execIn(n).length);

  // Exec reachability from the entries, following exec output links (reroutes pass through).
  const reached = new Set();
  const stack = entries.map(n => n.node.refPath);
  while (stack.length) {
    const r = stack.pop();
    if (reached.has(r)) continue;
    reached.add(r);
    const n = byRef.get(r);
    if (!n) continue;
    for (const p of [...execOut(n), ...(isKnot(n) ? n.output_pins || [] : [])]) {
      for (const c of p.connected_pins || []) stack.push(c.node.refPath);
    }
  }
  // Pure nodes are alive when they feed, directly or through other pure nodes, something that runs.
  const alive = new Set(reached);
  let grew = true;
  while (grew) {
    grew = false;
    for (const n of nodes) {
      if (alive.has(n.node.refPath) || execIn(n).length) continue;
      const feeds = (n.output_pins || []).some(p => (p.connected_pins || []).some(c => alive.has(c.node.refPath)));
      if (feeds) { alive.add(n.node.refPath); grew = true; }
    }
  }

  const orphans = nodes.filter(n => !links(n) && !entries.includes(n));
  const islands = nodes.filter(n => !alive.has(n.node.refPath) && links(n) && !entries.includes(n));
  const problems = [];
  if (orphans.length) problems.push(`${orphans.length} unlinked node(s): ${orphans.map(n => tail(n.node.refPath)).slice(0, 8).join(', ')}`);
  if (islands.length) problems.push(`${islands.length} node(s) no execution path reaches: ${islands.map(n => tail(n.node.refPath)).slice(0, 8).join(', ')}`);

  // Functions with a Return node: every exec output left open on a running node ends the path without Return.
  const hasReturn = nodes.some(isReturn);
  if (hasReturn) {
    const open = [];
    for (const n of nodes) {
      if (!reached.has(n.node.refPath) || isReturn(n) || isKnot(n)) continue;
      for (const p of execOut(n)) if (!(p.connected_pins || []).length) open.push(`${tail(n.node.refPath)}.${p.name}`);
    }
    if (open.length) problems.push(`${open.length} exec path(s) end before Return: ${open.slice(0, 8).join(', ')}`);
  }
  const summary = `${nodes.length} nodes, ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}`;
  return { ok: !problems.length, text: problems.length ? `graph check: ${summary} — ${problems.join('; ')}` : `graph check: OK (${summary})` };
}

module.exports = { check };
