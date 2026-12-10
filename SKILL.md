---
name: lean-unreal-mcp
description: Unreal Engine on a token budget. Replaces the Unreal MCP (Blueprint graphs, nodes, assets, widgets, PIE, captures), the Output Log, Build.bat and reading whole C++ headers. Use it whenever a task in a .uproject needs the editor, its logs, a build or a look at C++ classes.
---

# Lean Unreal MCP

`U="node $HOME/.claude/skills/lean-unreal-mcp/scripts/ue.js"` (Git Bash), run from the project folder. It finds the project, engine and MCP itself. Use it instead of the native MCP tools, the log file, Build.bat, `sed`/Read on C++ files and `.uasset` greps. `$U help <cmd>` only if a recipe below doesn't cover it.

**Read a Blueprint**
```
$U bp BP_X                                   # parent, variables, components, graphs + sizes: start here
$U read_graph_dsl graph=BP_X:G1,BP_X:G2      # only the graphs you need (event bodies included)
$U get_connected_subgraph node=BP_X:G.FunctionEntry_0   # nodes with pins and literals
$U defaults BP_X                             # default values that matter (vars, overrides, components)
$U refs BP_X                                 # used by / uses
$U find_assets folder_path=/Game/ name=Foo   # names work as short paths afterwards
```

**Write a Blueprint** (long text goes in a scratch file: `code=@file`)
```
$U BlueprintTools.create folder_path=/Game/Dir asset_name=BP_X asset_type=/Script/Engine.Actor
$U add_variable blueprint=BP_X name=MaxHealth type_name=float
$U set_properties instance=Default__BP_X_C values='{"MaxHealth":100}'
$U add_function_graph blueprint=BP_X graph_name=ApplyDamage
$U add_function_param graph=BP_X:ApplyDamage param_name=Amount param_type=float input_param=true
$U add_function_param graph=BP_X:ApplyDamage param_name=NewHealth param_type=float input_param=false
$U write_graph_dsl graph=BP_X:ApplyDamage code=@fn.dsl --compile
$U delete_node node=BP_X:EventGraph.Event_0,BP_X:EventGraph.Event_1,BP_X:EventGraph.Event_2   # unused default events
```
DSL: `(fn ApplyDamage (Amount) (bind h (Math|Float|Clamp(Float) (- (Variables|Default|GetMaxHealth) Amount) 0.0 (Variables|Default|GetMaxHealth))) (if (== h 0.0) (Development|PrintString "Dead")) (return h))`. Node names: `$U find_node_types graph=BP_X:G type_id_filter=Clamp context_pins=[]`. `(return x)` needs that output param first, or it is dropped silently.
Node edits print `graph check:`; anything but OK is a leftover of the additive edit, fix it. Add `--compile` on the last write.

**C++**: `$U outline Class --brief` (public API) → `$U grep <regex>` (hits under their function) → `$U fn Class::Func`. Never `sed`/Read ranges or whole files. Build: `$U build --live` (editor open, .cpp only) or `$U build` (editor closed).

**Log**: `$U log --summary` (errors/warnings per category, project vs engine vs MCP-caused) → `$U log` or `$U log --around "<text>" -C 3` → `$U log --new` after a Play. Never read the log file.

**Other**: `$U ref --find <regex>` for an unlisted tool; `$U script f.py` for bulk work (T("tool", k=v), ref("BP_X"); no `import unreal`); `$U batch "cmd" "cmd"`; `$U skills <name>` for Epic's guidance.

Rules: short refs everywhere (`BP_X`, `BP_X:Graph`, `BP_X:Graph.Node_3`); a comma list runs one call per item; a re-read within 30 min prints only what changed (`--full` if you no longer have the earlier output); a cut output names the file with the rest. Read every result: `FAILED`, `ERROR` or a warning line means stop. Ask the user to save before changes across several assets. If `ue` can't do something, use the native MCP tool and say so.
