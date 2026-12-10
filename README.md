# Lean Unreal MCP

**Let Claude work in Unreal Engine for a fraction of the tokens.**

Claude Code can already drive the Unreal editor through its built-in MCP server. The catch is how much that server says. Each Blueprint node comes back as a page of JSON, the tool list is downloaded again every session, and the Output Log buries the one line you care about under thousands of others. All of it stays in Claude's memory, so the session fills up, gets expensive and starts to forget.

**Lean Unreal MCP** sits between Claude and the editor and passes on only what matters. Claude gets the same answers and you pay for far fewer tokens.

| **−34%** tokens per task | **−67%** tool calls | **−23%** time | **Same answers** |
|:---:|:---:|:---:|:---:|

![Node.js](https://img.shields.io/badge/node-%3E%3D18-339933?logo=node.js&logoColor=white)
![Unreal Engine](https://img.shields.io/badge/Unreal%20Engine-5.x-0E1128?logo=unrealengine&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-compatible-6E56CF)
![Platform](https://img.shields.io/badge/platform-Windows-0078D6)
![Dependencies](https://img.shields.io/badge/dependencies-none-brightgreen)
![License](https://img.shields.io/badge/license-MIT-blue)

---

## See the difference

This is what the Unreal MCP returns for **one** Blueprint node, an `AddActorWorldOffset` call:

```json
{
  "output_pins": [
    {
      "value": "",
      "connected_pins": [
        {
          "direction": "EGPD_Input",
          "index_id": 0,
          "node": {
            "refPath": "/Game/Characters/BP_Player.BP_Player:UpdateMovement.K2Node_VariableSet_2"
          }
        }
      ],
      "pin_id": {
        "direction": "EGPD_Output",
        "index_id": 0,
        "node": {
          "refPath": "/Game/Characters/BP_Player.BP_Player:UpdateMovement.K2Node_CallFunction_10"
        }
      },
      "type_id": "Exec",
      "name": "then"
    },
    … about 100 more lines …
```

129 lines and about 2,400 characters. This is what Claude gets with Lean Unreal MCP:

```
CallFunction_10 AddActorWorldOffset  DeltaLocation←CallFunction_8  bSweep=false  bTeleport=false  →VariableSet_2
```

One line with the same information. Now multiply that by every node, every graph and every step of a session.

## Why you'll want it

- **Longer sessions.** Claude's memory fills up far more slowly, so it keeps track of what it did an hour ago.
- **A smaller bill.** A quarter fewer tokens on a typical task, and much more over a long session.
- **Faster answers.** Half as many tool calls means less waiting between steps.
- **Safer edits.** Every Blueprint Claude writes is checked for the mistakes MCP edits tend to leave behind.

## Results

### Whole tasks

Everyday Unreal work, each task done several times with the editor's own MCP tools and with Lean Unreal MCP. The figures count everything Claude spends on the task, in tokens (average ± spread).

| Task | Without | With Lean Unreal MCP | Tokens | Tool calls | Time |
|---|---:|---:|---:|---:|---:|
| Explain how a Blueprint feature works | 103.0K ± 5.0K | 65.4K ± 1.5K | **−36%** | 46 → 10 | −27% |
| Trace a C++ code path | 110.3K ± 5.7K | 77.0K ± 3.0K | **−30%** | 40 → 15 | −29% |
| Diagnose a Play session from the log | 84.2K ± 13.4K | 64.2K ± 3.6K | **−24%** | 10 → 8 | −30% |
| Create and wire a Blueprint function | 96.1K ± 2.6K | 53.6K ± 1.4K | **−44%** | 36 → 10 | −8% |
| **All four** | **393.5K** | **260.2K** | **−34%** | **132 → 44 (−67%)** | **−23%** |

- **Same quality.** Every answer was correct, and every Blueprint Claude wrote compiled and passed the graph check.
- **More predictable.** In every task, the most expensive run with Lean Unreal MCP cost less than the cheapest run without it.
- **Even better in long sessions.** About 55K tokens of each total is the fixed cost of starting a session, paid either way. The work itself costs about 75% less, so the more Claude does in one session, the closer you get to that figure.

### Single responses

| What Claude asks for | Raw | With Lean Unreal MCP | Saved |
|---|---:|---:|---:|
| A 31-node Blueprint function | 38,766 chars | 1,431 chars | **96%** |
| The Blueprint tool reference | ~80 KB, every session | ~8 KB, once, cached on disk | **90%** |
| The editor's Output Log for one session | ~340 KB (2,500 lines) | ~1.3 KB (15 grouped entries) | **99%** |
| One function out of a 690-line C++ file | 22,922 chars | 2,413 chars | **89%** |
| A C++ function from a guessed line range | 1,711 chars | 686 chars | **60%** |
| A C++ search, with the containing function added | 830–2,714 chars | 540–1,801 chars | **9–34%** |
| A Blueprint overview | 5–6 tool calls | 1 call, ~800 chars | — |
| Re-reading a graph that hasn't changed | the whole graph again | one line | **~100%** |

Single responses shrink more than whole tasks because Claude also spends tokens thinking, reading files and starting the session. `ue stats` keeps a running tally of what you save.

## What it does

**Reads Blueprints the way you would**
- One line per node: each connection shown once, obvious pins implied, reroute nodes skipped.
- Short names both ways: `BP_Player:Tick.CallFunction_3` instead of `/Game/Characters/Player/BP_Player.BP_Player:Tick.K2Node_CallFunction_3`.
- A whole Blueprint in one call with `ue bp`: parent class, variables, components and graphs.
- `ue defaults` shows only the default values that matter: variables declared in the Blueprint, inherited values it overrides, and per component only what differs from its class.
- `ue refs` tells you who uses an asset and what it uses, without searching binary files.
- Graph reads that finish the job. Event bodies the engine's DSL leaves out, such as Enhanced Input events, are added. When the DSL can't describe a graph, you get its nodes instead of an error.

**Remembers instead of asking again**
- The editor's tool reference is downloaded once, kept on disk and searchable, instead of being fetched every session.
- Reading something again shows only what changed, or just "unchanged".
- `ue log --new` shows only what happened since the last look.

**Shows only what broke**
- Builds list each real error once, with its `file(line)`, and fold cascades of follow-on errors. The full log stays on disk.
- `ue build --live` compiles through Live Coding without closing the editor and answers in one line.
- The Output Log is cut down to errors, warnings, PrintString and your own log categories, with repeats grouped. `ue log --summary` gives a count per category first, and `--around` shows just the lines around a message.
- Warnings the editor raises only because a tool was reading a graph are kept out of the way, so they don't send you chasing bugs that aren't there.

**Finds its way around C++ without reading whole files**
- `ue outline` gives a class's API and where each function lives.
- `ue fn Class::Func` shows just that function, without comments or filler lines.
- `ue grep` searches your C++ and tells you which function each match is in.

**Catches the mistakes MCP edits leave behind**
- After every Blueprint node edit it checks for nodes left unconnected, groups of nodes nothing runs, and paths that never reach the Return node, and reports it all in one line. Add `--compile` and it compiles too.
- It warns when the editor on the port belongs to another project, when Play-In-Editor is running, and when a tool fails silently by returning `false`.

**Works out of the box**
- It finds your `.uproject`, your engine install and the MCP address by itself.
- No `npm install`, no build step, no config file.

## Get started

### What you need

- **Node.js 18 or newer.**
- **Unreal Engine 5.x** with the editor's **MCP server** enabled (it ships with recent engine versions and listens on `http://127.0.0.1:8000/mcp` by default). Logs, builds and C++ commands also work with the editor closed.
- **Windows** for `ue build`, which drives `Build.bat`. Everything else runs anywhere.
- **Claude Code**, to use it as a skill. The `ue` command also works on its own from any terminal.
- Optional, for `ue build --live`: the engine's **`LiveCodingToolset`** plugin enabled in your `.uproject` (it is not part of `AllToolsets`) and Live Coding turned on in Editor Preferences.

### Install

Clone it into your Claude Code skills folder:

```bash
git clone https://github.com/GorkaGarcia/lean-unreal-mcp ~/.claude/skills/lean-unreal-mcp
```

That's it. Claude Code picks it up the next time it starts and uses it on its own whenever you work on an Unreal project.

Optional: if you hand Unreal work to sub-agents, install the `unreal` agent type too. It loads only the tools it needs and goes straight to the CLI:

```bash
mkdir -p ~/.claude/agents && cp ~/.claude/skills/lean-unreal-mcp/agents/unreal.md ~/.claude/agents/
```

To update:

```bash
git -C ~/.claude/skills/lean-unreal-mcp pull
```

### Try it yourself

You don't need to type any of this, because Claude does it for you. If you want to see what Claude sees, run these from your project folder:

```bash
alias ue='node ~/.claude/skills/lean-unreal-mcp/scripts/ue.js'

ue info                         # what was detected: project, engine, MCP address
ue ref                          # every MCP toolset (the first run builds the reference, ~20 s)
ue ref blueprint                # compact signatures of the Blueprint tools
ue bp BP_Player                 # a whole Blueprint at a glance
ue read_graph_dsl graph=BP_Player:Tick
ue log --summary                # errors and warnings per category, at a glance
ue log --new                    # only the log lines written since the last check
ue defaults BP_Player           # the default values that matter
ue outline UHealthComponent     # the API of a C++ class
ue fn HealthComponent::ApplyDamage  # just that function
ue grep "ApplyDamage("          # every use, grouped by file, with the containing function
ue build                        # compile the editor target, errors only
ue stats                        # how much you've saved so far
```

## Commands

| Command | What it does |
|---|---|
| `ue ref [toolset [tool]]` | Tool reference from the local cache. `--find <regex>` searches every toolset; `--refresh` rebuilds it after an engine or plugin update. |
| `ue [call] [toolset] <tool> key=value …` | Calls any MCP tool and compacts the answer. The toolset can be left out when the tool name is unique. |
| `ue bp <Blueprint> [--dsl]` | Parent class, variables, dispatchers, components and graphs in one call. `--dsl` adds every graph's DSL. |
| `ue script <file.py>` | Runs a Python script inside the editor: many tool calls in one round trip, only the result comes back. |
| `ue defaults <Blueprint> [props]` | Default values that matter: declared variables, overrides and component changes. |
| `ue refs <Asset>[,…]` | Who uses an asset and what it uses. |
| `ue check <BP[:Graph]> [--compile]` | The structural check that Blueprint writes run on their own: `OK`, or what was left dangling. |
| `ue skills [name]` | Lists the Agent Skills that ship with the engine and its plugins, or prints the matching ones. |
| `ue batch "cmd" "cmd" …` | Several commands over a single MCP session (or one per line from standard input). |
| `ue log [--summary] [--around RE] [--new] [--cat C]` | Filtered Output Log of the running editor. |
| `ue build [Target] [Config] [--all]` | UnrealBuildTool build with a summarized result; the full log goes to `Saved/lean-unreal-mcp/last-build.log`. |
| `ue build --live` | Live Coding compile from the running editor, same summarized result. |
| `ue outline <Class\|File> [--brief] [--h\|--cpp] [--full]` | Outline of a C++ class from the project's `Source/` or `Plugins/`; `--brief` keeps only the public API. |
| `ue fn <Func\|Class::Func>[,…] [--raw] [--max N]` | The body of each matching function, numbered, without comments, blank or brace-only lines. |
| `ue grep <regex> [-i] [--in <path>] [--h\|--cpp] [--max N]` | Searches the project's C++ (comments ignored), grouped by file, each match labelled with its function. |
| `ue stats [--reset]` | What you've saved, per command: raw size against what was printed. |
| `ue bench <file>` | Runs a list of commands and shows the raw and printed size of each, to measure it on your own project. |
| `ue help [command]` | Details for each command. |

### Passing arguments

```bash
ue call blueprint list_variables blueprint=BP_Player          # short asset name
ue get_node_infos nodes=BP_Player:Tick.Branch_0,BP_Player:Tick.CallFunction_3
ue write_graph_dsl graph=BP_Player:MyFunction code=@my_function.dsl   # value read from a file
ue SomeTool '{"nested": {"values": [1, 2, 3]}}'               # raw JSON arguments
```

- Values that look like JSON (`12`, `true`, `null`, `{…}`, `[…]`) are parsed; anything else is a string.
- Where a tool expects an object reference, a plain path is wrapped into `{"refPath": …}` for you, and a comma-separated list where it expects several.
- Short asset names accept `BP_Foo`, `BP_Foo:Graph`, `BP_Foo:Graph.Node_3`, `BP_Foo_C` and `Default__BP_Foo_C`.

Useful options: `--full` (skip the "only what changed" view), `--types` (pin types), `--pos` (node positions), `--knots` (show reroute nodes), `--raw` (the untouched MCP answer), `--max N` (output cap, 15,000 characters by default).

## How to read the output

A Blueprint function:

```
[BP_Player:UpdateMovement · 31 nodes · ref = <graph>.<id>]
FunctionEntry_0 UpdateMovement  →IfThenElse_0
IfThenElse_0 Branch  Condition←CallFunction_0  else→CallFunction_10
CallFunction_10 AddActorWorldOffset  DeltaLocation←CallFunction_8  bSweep=false  bTeleport=false  →VariableSet_2
CallFunction_8 MakeVector  X←CallFunction_7.X  Y←CallFunction_7.Y  Z=0.0
CallFunction_34 FInterpTo  Current←VariableGet_8  Target←VariableGet_0  DeltaTime←CallFunction_3
```

- `Pin←Source` is a data input and `→Target` is the next node to run. Each connection appears once.
- `Pin=value` is a value typed into an unconnected pin. Empty pins are left out.
- Obvious pins (`ReturnValue`, `then`/`execute`, single outputs) are implied rather than written out.
- Any node can be referred to again as `BP_Player:UpdateMovement.CallFunction_10`.

A C++ class:

```
== Source/MyGame/Combat/HealthComponent.h (84 lines · UP=UPROPERTY UF=UFUNCTION)
UCLASS(Blueprintable) class UHealthComponent : public UActorComponent {
  public:
  UP(EditAnywhere, BlueprintReadWrite) float MaxHealth = 100.f;
  UF(BlueprintCallable) float ApplyDamage(float Amount);
  …
};
== Source/MyGame/Combat/HealthComponent.cpp (212 lines · definitions with line ranges)
[UHealthComponent:: omitted · "::" = free function]
48-71 ApplyDamage(float Amount)
90-104 Heal(float Amount)
```

## Configuration

Everything is detected automatically. To override something, set an environment variable:

| Variable | Meaning | Default |
|---|---|---|
| `UE_PROJECT` | Path to the `.uproject` | searched upwards from the current folder, and one level down |
| `UE_ROOT` | Engine folder (the one containing `Engine/`) | from `EngineAssociation` and the Windows registry |
| `UE_MCP_URL` | Address of the editor's MCP server | from `.mcp.json`, else `http://127.0.0.1:8000/mcp` |
| `LEAN_UNREAL_MCP_DIR` | Cache and state folder | `<Project>/Saved/lean-unreal-mcp` |

Everything it stores (tool reference, asset index, re-read cache, MCP session, stats, saved images and long outputs) lives in `Saved/lean-unreal-mcp/`, which Unreal projects already keep out of version control.

## How it works

```
Claude Code ──► ue.js ──► Unreal editor MCP server (HTTP, JSON-RPC)
                  │  ├──► Saved/Logs/<Project>.log
                  │  ├──► Engine/Build/BatchFiles/Build.bat
                  │  └──► Source/**/*.h, *.cpp
                  └── compact answer ──► Claude Code
```

| File | Role |
|---|---|
| `SKILL.md` | What Claude reads: when to use the skill and the habits that save the most. Kept short on purpose. |
| `scripts/ue.js` | The `ue` command and its subcommands. |
| `scripts/lib/mcp.js` | MCP client over HTTP, with session reuse and automatic reconnection. |
| `scripts/lib/ref.js` | Tool reference: download, cache and compact signatures. |
| `scripts/lib/compact.js` | Answer compaction: nodes, tables, empty fields, images. |
| `scripts/lib/assets.js` | `Content/` index and short ⇄ full asset names. |
| `scripts/lib/cache.js` | Re-read cache and "only what changed" view. |
| `scripts/lib/graphcheck.js` | The structural check run after Blueprint writes. |
| `scripts/lib/logfilter.js` | Output Log filtering and grouping. |
| `scripts/lib/build.js` | UnrealBuildTool runner and error summary. |
| `scripts/lib/outline.js` | C++ class outlines. |
| `scripts/lib/cppnav.js` | `fn` (one function by name) and `grep` (search with the containing function). |
| `scripts/lib/script.js` | Helpers for `ue script`: short tool and asset names inside editor scripts. |
| `scripts/lib/stats.js` | Savings log. |
| `scripts/lib/help.js` | Help text for each command. |

## Good to know

- `ue build` only works on Windows (`Build.bat`). With the editor open and Live Coding on, UnrealBuildTool refuses to build: use `ue build --live`, or close the editor first.
- Live Coding handles `.cpp` changes well. Header changes that need UHT (a new `UPROPERTY`, `UFUNCTION` or class) still need a full build with the editor closed.
- Short asset names only work for names that are unique in `Content/`. For duplicates it asks for the full path.
- The "only what changed" view assumes Claude still remembers the previous answer. After Claude's context has been compacted, use `--full`.
- The C++ tools use a lightweight parser, not a compiler. Very macro-heavy code may come out imperfectly; read the file directly in that case.
- Which tools exist depends on what your engine version's MCP server offers. Run `ue ref --refresh` after upgrading.

## Contributing

Issues and pull requests are welcome. To try the MCP commands, run them from an Unreal project with the editor open. Keep `SKILL.md` short: Claude loads it every time the skill kicks in, so every line there costs tokens.

## License

[MIT](LICENSE). Use it, change it and ship it, in personal or commercial projects; just keep the copyright notice.
