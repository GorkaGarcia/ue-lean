# ue-lean

**Unreal Engine for Claude Code, without burning the context window.**

Same answers from the Unreal editor for less: on typical tasks, **25% fewer tokens, 54% fewer tool calls and 22% less time**, with the same answers. Individual responses shrink by 80–99%. `ue-lean` is a [Claude Code](https://claude.com/claude-code) skill with a tiny, dependency-free CLI that stands between the agent and Unreal. It calls the editor's MCP server, reads the Output Log, compiles C++ and outlines classes, and hands back only what the agent needs to make its next move.

![Node.js](https://img.shields.io/badge/node-%3E%3D18-339933?logo=node.js&logoColor=white)
![Unreal Engine](https://img.shields.io/badge/Unreal%20Engine-5.x-0E1128?logo=unrealengine&logoColor=white)
![Platform](https://img.shields.io/badge/platform-Windows-0078D6)
![Dependencies](https://img.shields.io/badge/dependencies-none-brightgreen)
![License](https://img.shields.io/badge/license-MIT-blue)

---

## One Blueprint node, before and after

What the Unreal MCP returns for a single `AddActorWorldOffset` node:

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

129 lines, about 2,400 characters. What the agent gets from `ue-lean`:

```
CallFunction_10 AddActorWorldOffset  DeltaLocation←CallFunction_8  bSweep=false  bTeleport=false  →VariableSet_2
```

One line, the same information. Multiply that by every node, every graph and every turn of a session.

## Why it matters

Every tool response stays in the agent's context for the rest of the conversation. Unreal's raw output is heavy: nested JSON for each Blueprint pin, toolset schemas fetched again every session, an Output Log full of engine start-up noise, build logs that bury one real error under hundreds of lines. The context fills up, sessions get expensive and the agent forgets what it did an hour ago.

`ue-lean` keeps the signal and drops the overhead, so sessions last longer, cost less and stay focused on your game.

## Measured savings

### Whole tasks

Each task done several times with the editor's native MCP tools and with `ue-lean`. Figures are everything the agent spends on the task, in tokens (mean ± spread).

| Task | Without ue-lean | With ue-lean | Tokens | Tool calls | Time |
|---|---:|---:|---:|---:|---:|
| Explain how a Blueprint feature works | 103.0K ± 5.0K | 69.3K ± 0.3K | **−33%** | 46 → 14 | −32% |
| Trace a C++ code path | 110.3K ± 5.7K | 88.9K ± 6.3K | **−20%** | 40 → 20 | −23% |
| Diagnose a Play session from the log | 84.2K ± 13.4K | 62.9K ± 3.0K | **−25%** | 10 → 10 | −8% |
| Create and wire a Blueprint function | 96.1K ± 2.6K | 74.3K ± 4.1K | **−23%** | 36 → 17 | −12% |
| **All four** | **393.5K** | **295.3K** | **−25%** | **132 → 61 (−54%)** | **−22%** |

- **Same quality:** every answer was correct, and every Blueprint written compiled and passed the graph check.
- **Steadier:** in every task, the most expensive run with `ue-lean` cost less than the cheapest run without it.
- **Bigger in long sessions:** about 55K tokens of each total is fixed session context, paid either way. The work itself costs 55–60% less, so a long session with many tasks gets closer to that figure.

### Per response

| Operation | Raw | With ue-lean | Saved |
|---|---:|---:|---:|
| `get_connected_subgraph` on a 31-node function | 38,766 chars | 1,431 chars | **96%** |
| Blueprint toolset reference (`describe_toolset`) | ~80 KB, every session | ~8 KB, cached on disk | **90%** |
| Editor Output Log, one session | ~340 KB (2,500 lines) | ~1.3 KB (15 grouped entries) | **99%** |
| Reading a 690-line C++ file to find one function | 22,922 chars | 2,413 chars (`outline` + `fn`) | **89%** |
| A C++ function read through a guessed line range | 1,711 chars | 686 chars (`fn`) | **60%** |
| C++ search (`grep`), with the enclosing function added | 830–2,714 chars | 540–1,801 chars | **9–34%** |
| Blueprint overview | 5–6 tool calls | 1 call, ~800 chars | — |
| Re-reading an unchanged graph | full response | one line | **~100%** |

Per-response savings are larger than end-to-end ones because an agent also spends tokens on its own reasoning, on reading files and on its fixed starting context. `ue stats` keeps a running tally for your own sessions.

## What you get

**Read less**
- **One line per Blueprint node.** Each connection printed once, obvious pins implied, reroutes collapsed.
- **Short asset paths, both ways.** `BP_Player:Tick.CallFunction_3` instead of `/Game/Characters/Player/BP_Player.BP_Player:Tick.K2Node_CallFunction_3`.
- **Diffs on re-read.** Reading something again prints only what changed, or "unchanged".
- **A clean Output Log.** Errors, warnings, PrintString and your own log categories, repeats grouped. `--new` shows only what happened since you last looked.
- **C++ without reading whole files.** `outline` gives a class's API and the line range of every definition; `fn Class::Func` prints just that function's body (no comments, blank or brace-only lines); `grep` searches the project's C++ and labels every hit with the function it sits in, grouped by file.

**Call less**
- **A tool reference that is fetched once.** Every MCP toolset is cached on disk and searchable, so the agent never pays for `describe_toolset` again.
- **A whole Blueprint in one call** with `ue bp`, and many queries in one invocation with `ue batch`.
- **Graph reads that finish the job.** `read_graph_dsl` appends the event bodies the DSL omits (such as Enhanced Input events) and, when the DSL cannot express a graph, returns its nodes instead of an error.
- **Several references in one call.** `graph=BP_Foo:A,BP_Foo:B` runs the tool once per item.
- **Scripts that run inside the editor.** `ue script` chains dozens of tool calls server-side and returns only the result.

**Build and debug faster**
- **Builds that show only what broke.** Distinct errors with `file(line)`, cascades collapsed, the full log kept on disk.
- **Live Coding without leaving the editor.** `ue build --live` compiles in seconds and answers in one line.
- **Epic's own guidance on demand.** `ue skills` reads the Agent Skills that ship with the engine and its plugins.

**Edit safely**
- Warns when the editor on the MCP port belongs to another project.
- Warns before writes while Play-In-Editor is running.
- Flags write tools that fail silently by returning `false`.
- Checks every Blueprint graph it writes: unlinked nodes, leftover islands no execution path reaches and exec paths that end before the Return node, in one line. MCP graph edits are additive, so these are the bugs they leave behind.

**Zero setup**
- Finds the `.uproject`, the engine install and the MCP endpoint by itself. No `npm install`, no build step, no config file.

## Requirements

- **Node.js 18 or newer** (uses the built-in `fetch`).
- **Unreal Engine 5.x** with the editor's **MCP server** enabled (the HTTP MCP that ships with recent engine versions, by default at `http://127.0.0.1:8000/mcp`). Only `ref --refresh`, `call`, `bp`, `batch`, `script`, `skills` and `build --live` need the editor running; `log`, `build`, `outline`, `fn` and `grep` work without it.
- For `ue build --live`: the engine's **`LiveCodingToolset`** plugin enabled in the `.uproject` (it is not part of `AllToolsets`) and Live Coding turned on in Editor Preferences.
- **Windows** for `ue build` (it drives `Build.bat`). Everything else is cross-platform JavaScript.
- **Claude Code**, to use it as a skill. The CLI also works on its own from any terminal.

## Installation

Clone the repository into your Claude Code skills folder:

```bash
git clone https://github.com/GorkaGarcia/ue-lean ~/.claude/skills/ue-lean
```

Claude Code picks the skill up automatically the next time it starts. There is nothing to install: no `npm install`, no build step.

To update:

```bash
git -C ~/.claude/skills/ue-lean pull
```

## Quick start

Run the CLI from your Unreal project folder (or any folder below it):

```bash
alias ue='node ~/.claude/skills/ue-lean/scripts/ue.js'

ue info                         # what was detected: project, engine, MCP URL
ue ref                          # list every MCP toolset (first run dumps the reference, ~20 s)
ue ref blueprint                # compact signatures of the Blueprint toolset
ue bp BP_Player                 # one-call overview of a Blueprint
ue read_graph_dsl graph=BP_Player:Tick
ue log --new                    # only the log lines written since the last check
ue outline UHealthComponent     # API of a C++ class + definition line ranges
ue fn HealthComponent::ApplyDamage  # just that function's body
ue grep "ApplyDamage("          # every use, grouped by file, with the enclosing function
ue build                        # compile <Project>Editor, errors only
ue stats                        # how much has been saved so far
```

When used as a skill you don't need to type any of this: Claude reads `SKILL.md` and uses the CLI on its own.

## Commands

| Command | Purpose |
|---|---|
| `ue ref [toolset [tool]]` | Tool reference from the local cache. `--find <regex>` searches every toolset; `--refresh` re-dumps after an engine or plugin update. |
| `ue [call] [toolset] <tool> key=value …` | Calls an MCP tool and compacts the response. The toolset is optional when the tool name is unique. |
| `ue bp <Blueprint> [--dsl]` | Parent class, variables, dispatchers, components and graphs (with DSL line counts) in one call. `--dsl` includes every graph's DSL. |
| `ue script <file.py>` | Runs a Python script inside the editor; many tool calls, one round-trip, only `run()`'s result comes back. |
| `ue check <BP:Graph>` | The structural check that Blueprint writes run on their own: `OK`, or what is left dangling. |
| `ue skills [name]` | Lists the editor's Agent Skills, or prints the instructions of the matching ones. |
| `ue batch` | Runs one command per line from stdin over a single MCP session. |
| `ue log [--new] [--since-play] [--grep RE] [--all]` | Filtered Output Log of the current editor session. |
| `ue build [Target] [Config] [--all]` | UnrealBuildTool build with summarized output; the full log goes to `Saved/ue-lean/last-build.log`. |
| `ue build --live` | Live Coding compile from the running editor, same summarized output. |
| `ue outline <Class\|File> [--h\|--cpp] [--full]` | Outline of a C++ class from the project's `Source/` or `Plugins/`. |
| `ue fn <Func\|Class::Func>[,…] [--raw] [--max N]` | Body of each matching definition, numbered, without comments, blank or brace-only lines. |
| `ue grep <regex> [-i] [--in <path>] [--h\|--cpp] [--max N]` | Search the project's C++ (comments ignored), hits grouped by file and labelled with their enclosing function. |
| `ue stats [--reset]` | Accumulated savings, raw vs printed. |
| `ue help [command]` | Per-command details. |

### Passing arguments to `call`

```bash
ue call blueprint list_variables blueprint=BP_Player          # short asset path
ue get_node_infos nodes=BP_Player:Tick.Branch_0,BP_Player:Tick.CallFunction_3
ue write_graph_dsl graph=BP_Player:MyFunction code=@my_function.dsl   # value read from a file
ue SomeTool '{"nested": {"values": [1, 2, 3]}}'               # raw JSON argument object
```

- Values that look like JSON (`12`, `true`, `null`, `{…}`, `[…]`) are parsed; everything else is a string.
- Where the tool's schema expects an object reference, a plain path is wrapped into `{"refPath": …}` automatically, and a comma-separated list where it expects an array of references.
- Short asset paths accept `BP_Foo`, `BP_Foo:Graph`, `BP_Foo:Graph.Node_3`, `BP_Foo_C` and `Default__BP_Foo_C`.

Useful options: `--full` (skip the re-read diff), `--types` (pin types), `--pos` (node positions), `--knots` (show reroutes), `--raw` (untouched MCP response), `--max N` (output cap, default 15,000 chars).

## Output format

A function graph from `get_connected_subgraph`:

```
[BP_Player:UpdateMovement · 31 nodes · ref = <graph>.<id>]
FunctionEntry_0 UpdateMovement  →IfThenElse_0
IfThenElse_0 Branch  Condition←CallFunction_0  else→CallFunction_10
CallFunction_10 AddActorWorldOffset  DeltaLocation←CallFunction_8  bSweep=false  bTeleport=false  →VariableSet_2
CallFunction_8 MakeVector  X←CallFunction_7.X  Y←CallFunction_7.Y  Z=0.0
CallFunction_34 FInterpTo  Current←VariableGet_8  Target←VariableGet_0  DeltaTime←CallFunction_3
```

- `Pin←Source` is a data input and `→Target` is an exec output; each connection is printed once.
- `Pin=value` is a literal on an unconnected input. Empty, unconnected pins are left out.
- `ReturnValue`, `then`/`execute` and single data outputs are implied rather than written out.
- Any node id can be passed back as `BP_Player:UpdateMovement.CallFunction_10`.

A C++ outline:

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

Everything is auto-detected. Override any value with environment variables:

| Variable | Meaning | Default |
|---|---|---|
| `UE_PROJECT` | Path to the `.uproject` | searched upwards from the current folder, and one level down |
| `UE_ROOT` | Engine root (the folder containing `Engine/`) | from `EngineAssociation` + the Windows registry |
| `UE_MCP_URL` | Unreal MCP endpoint | from `.mcp.json`, else `http://127.0.0.1:8000/mcp` |
| `UE_LEAN_DIR` | Cache and state folder | `<Project>/Saved/ue-lean` |

All caches (toolset reference, asset index, re-read cache, MCP session, stats, saved images and outputs) live in `Saved/ue-lean/`, which Unreal projects already exclude from version control.

## How it works

```
Claude Code ──► ue.js ──► Unreal editor MCP (HTTP, JSON-RPC)
                  │  ├──► Saved/Logs/<Project>.log
                  │  ├──► Engine/Build/BatchFiles/Build.bat
                  │  └──► Source/**/*.h, *.cpp
                  └── compact output ──► Claude Code
```

| File | Responsibility |
|---|---|
| `SKILL.md` | What Claude reads: when to use the skill and the rules that save the most. Kept short on purpose. |
| `scripts/ue.js` | CLI entry point and commands. |
| `scripts/lib/mcp.js` | MCP client over HTTP with session reuse and automatic re-initialization. |
| `scripts/lib/ref.js` | Toolset dump, cache and compact signatures. |
| `scripts/lib/compact.js` | Response compaction: node rendering, tables, empty-field removal, images. |
| `scripts/lib/assets.js` | `Content/` index and short ⇄ full asset path conversion. |
| `scripts/lib/cache.js` | Re-read cache and line diff. |
| `scripts/lib/logfilter.js` | Output Log filtering and grouping. |
| `scripts/lib/build.js` | UnrealBuildTool runner and error summary. |
| `scripts/lib/outline.js` | C++ header/source outliner. |
| `scripts/lib/cppnav.js` | `fn` (function bodies by name) and `grep` (search with enclosing function). |
| `scripts/lib/script.js` | `ue script` prelude: short tool names and short asset paths inside editor scripts. |
| `scripts/lib/stats.js` | Savings log. |
| `scripts/lib/help.js` | Per-command help text. |

## Limitations

- `ue build` only supports Windows (`Build.bat`). With the editor open and Live Coding active, UnrealBuildTool refuses to build: use `ue build --live`, or close the editor first.
- Live Coding handles `.cpp` changes well; header changes that UHT must process (new `UPROPERTY`, `UFUNCTION` or classes) still need a full build with the editor closed.
- The "different project" check asks the editor whether one of your `Content/` assets exists. It runs once per MCP session and needs at least one uniquely named asset.
- Short asset paths only work for names that are unique in `Content/`. For duplicates the CLI asks for the full path.
- Re-read diffs assume the agent still has the previous output in context. Use `--full` after the context has been compacted.
- The C++ outliner (also used by `fn` and `grep`) is a lightweight parser, not a compiler front end. Unusual macro-heavy code may be outlined imperfectly; read the file directly in that case.
- Tool coverage depends on the toolsets your engine version's MCP exposes. Run `ue ref --refresh` after upgrading.

## Contributing

Issues and pull requests are welcome. Run the CLI from an Unreal project with the editor open to exercise the MCP commands. Keep `SKILL.md` short: it is loaded every time the skill triggers, so every line there costs tokens.

## License

[MIT](LICENSE). Use it, change it and ship it, in personal or commercial projects; just keep the copyright notice.
