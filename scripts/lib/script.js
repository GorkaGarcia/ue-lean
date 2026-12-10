// `ue script`: runs a Python script inside the editor (ProgrammaticToolset.execute_tool_script) so that many tool
// calls happen server-side and only run()'s return value comes back. A prelude adds two helpers:
//   T("tool_name", key=value, ...)  call a tool by its short name; returns the unwrapped returnValue
//   ref("BP_Foo:Graph.Node_3")      short asset path -> {"refPath": full path}
// Only the tools and assets the script actually mentions are injected, so the prelude stays small.
'use strict';

const PRELUDE = (tools, assets) => `import json, re
_UE_TOOLS = ${JSON.stringify(tools)}
_UE_ASSETS = ${JSON.stringify(assets)}

def _ue_expand(s):
    if not isinstance(s, str) or s.startswith('/'):
        return s
    m = re.match(r'^(\\w+)(.*)$', s)
    if not m:
        return s
    name, rest = m.group(1), m.group(2)
    base = name
    if name not in _UE_ASSETS:
        d = re.match(r'^Default__(\\w+)_C$', name) or re.match(r'^(\\w+)_C$', name)
        if d and d.group(1) in _UE_ASSETS:
            base = d.group(1)
        else:
            return s
    g = re.match(r'^(:[^.]+)\\.(\\w+)$', rest)
    if g and 'Node' not in g.group(2):
        rest = g.group(1) + '.K2Node_' + g.group(2)
    return _UE_ASSETS[base] + '.' + name + rest

def ref(s):
    return {"refPath": _ue_expand(s)}

def _ue_plain(o):
    if hasattr(o, 'keys'):
        return {k: o[k] for k in o.keys()}
    return list(o)

def T(tool, **args):
    r = execute_tool(_UE_TOOLS.get(tool, tool), json.dumps(args, default=_ue_plain))
    try:
        return r["returnValue"]
    except Exception:
        return r

`;

/**
 * Builds the full script.
 * @param {string} body user script (must define run())
 * @param {(tool:string)=>string} fullToolName resolves a short tool name to "<toolset>.<tool>"
 * @param {(name:string)=>string[]} assetPackages asset name -> package paths
 */
function buildScript(body, fullToolName, assetPackages) {
  const tools = {};
  for (const m of body.matchAll(/\bT\(\s*["'](\w+)["']/g)) tools[m[1]] = fullToolName(m[1]);
  const assets = {};
  for (const m of body.matchAll(/\bref\(\s*["'](\w+)/g)) {
    let name = m[1];
    let pkgs = assetPackages(name);
    if (!pkgs.length) { const d = name.match(/^Default__(\w+)_C$/) || name.match(/^(\w+)_C$/); if (d) { name = d[1]; pkgs = assetPackages(name); } }
    if (pkgs.length > 1) throw new Error(`ambiguous asset name "${name}" in ref(): ${pkgs.join(', ')} — use the full path`);
    if (pkgs.length === 1) assets[name] = pkgs[0];
  }
  // Forgiving about the usual slips: "import unreal" (not available in this sandbox: the editor is reached through
  // T()) is dropped; a script without run() is wrapped into one, returning a variable named "result" if it sets one;
  // and run() may return any value, not only a dict.
  let code = body.replace(/^[ \t]*(import unreal\b.*|from unreal import .*)$/gm, '# (removed: $1 — use T() to reach the editor)');
  if (!/\bdef\s+run\s*\(/.test(code)) {
    code = 'def run():\n' + code.split('\n').map(l => '    ' + l).join('\n') + "\n    return locals().get('result')\n";
  }
  code += '\n\n_ue_user_run = run\ndef run():\n    r = _ue_user_run()\n    return r if isinstance(r, dict) else {"result": r}\n';
  return PRELUDE(tools, assets) + code;
}

module.exports = { buildScript };
