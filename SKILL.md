---
name: lean-unreal-mcp
description: Unreal Engine on a token budget. Replaces the Unreal MCP (Blueprint graphs, nodes, assets, widgets, PIE, captures), the Output Log, Build.bat and reading whole C++ headers. Use it whenever a task in a .uproject needs the editor, its logs, a build or a look at C++ classes.
---

# Lean Unreal MCP

A CLI that sits between you and Unreal and returns only what is useful (5–20× less text). Every raw response you avoid stops taking up context for the rest of the session.

```bash
U="node $HOME/.claude/skills/lean-unreal-mcp/scripts/ue.js"   # Git Bash (preferred: rtk applies there too)
$U help [command]                                     # per-command details, only when needed
```

It finds the project (`.uproject`), the engine and the MCP by itself. Run it from the project folder.

| To… | Use | Instead of |
|---|---|---|
| see which tools exist | `$U ref [toolset [tool]]`, `$U ref --find <regex>` | `describe_toolset`, `list_toolsets` |
| call a tool | `$U <tool> key=value …` | `mcp__unreal-mcp__call_tool` |
| understand a Blueprint | `$U bp BP_Foo [--dsl]` | list_graphs + N reads |
| do bulk work (many assets/nodes) | `$U script file.py` (runs in the editor, returns only the result; use the injected `T()`/`ref()` helpers, `import unreal` is not available) | dozens of calls |
| run several queries | `$U batch <<'EOF'` … one per line … `EOF` | one call per query |
| follow Epic's own guidance | `$U skills [name]` (e.g. `blueprint_basics` before editing graphs) | guessing |
| check the log after a Play | `$U log --new` | opening `Saved/Logs/*.log` |
| compile C++ | `$U build --live` (editor open) or `$U build` (editor closed) | Build.bat by hand |
| see a C++ class's API | `$U outline Class` | reading the whole `.h`/`.cpp` |
| read one C++ function | `$U fn Class::Func` (or `Func`; several with commas) | grep -n + sed ranges, Read with offsets |
| find where something is used in C++ | `$U grep <regex>` (hits grouped by file, labelled with their function) | raw grep / Grep tool |

The tools you need most often; call them directly, no `ref` lookup needed:
```
$U bp BP_Foo                                        # start here: vars, components, graphs and their size
$U read_graph_dsl graph=BP_Foo:Graph[,BP_Foo:Other] # read only the graphs you need; also adds event bodies the DSL omits,
                                                    # and returns the nodes instead when the DSL cannot express a graph
$U get_connected_subgraph node=BP_Foo:Graph.FunctionEntry_0   # every node with its pins and literal values
$U find_nodes graph=BP_Foo:Graph title=Branch       # locate nodes, then get_node_infos nodes=BP_Foo:Graph.IfThenElse_0,…
$U list_functions blueprint=BP_Foo                  # own + inherited functions
$U GetWidgets widgetBlueprint=WBP_Foo               # widget tree
$U find_assets folder_path=/Game/ name=Foo          # assets whose name contains Foo (note the trailing /)
$U get_referencers asset_path=BP_Foo                # who uses an asset (get_dependencies: what it uses); never grep .uasset files
$U get_properties instance=Default__BP_Foo_C properties='["Prop"]'   # class default values
$U log                                              # trust its filter; search everything else with --grep RE
```
Use `$U ref --find <regex>` only for something not listed here. For C++, `$U outline` → `$U grep` → `$U fn` beats reading whole files or guessing line ranges.

Rules that save the most:
- **Short references**, in and out: `BP_Foo`, `BP_Foo:Graph`, `BP_Foo:Graph.CallFunction_3`, also in `asset_path`-style parameters. The full `/Game/…` path works too.
- **Several references in one call**: a comma list on a parameter that takes one reference runs the tool once per item.
- **Long text** (DSL, JSON): write it to a scratch file and pass it as `code=@file`.
- **Re-reading something read less than 30 min ago** prints only the diff or "unchanged". Use `--full` only if the earlier version is no longer in your context.
- **Nodes**: one line per node. `Pin←Source` is data, `→Target` is exec, `Pin=value` is a literal. Reroutes are collapsed. `--types` and `--pos` add pin types and positions only when you need them.
- **Cut outputs** (over 15,000 chars): the last line says where the full text is. Read it in parts.

Safety (MCP edits are not always undoable):
- Ask the user to save before and after any change that touches several assets.
- Don't call tools while C++ or shaders are compiling; `build --live` waits for the compile to finish.
- Read every write result: `FAILED`, `ERROR` or a warning line means stop and look. That includes the Play-In-Editor warning and the "different project" warning.
- Blueprint writes end with a `graph check:` line. Anything but `OK` (unlinked nodes, islands no execution reaches, exec paths that end before Return) is a leftover of the additive MCP edit: fix it before moving on. `$U check BP:Graph` runs it on demand.
- In `write_graph_dsl`, `(return x)` needs the function to have that output parameter first (`add_function_param … input_param=false`); without it the return is dropped silently.

If `ue` fails or cannot express something, use the native MCP tool and tell the user so the CLI can be fixed. `$U stats` shows how much has been saved.
