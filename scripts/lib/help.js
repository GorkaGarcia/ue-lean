// Per-command help: read only when needed (ue help <command>), so SKILL.md stays short.
'use strict';

const H = {
  general: `ue <command> … · ue help <command> for details
  ref       MCP tool reference (local cache, no MCP calls)
  call      call an MCP tool with compact output (the word "call" is optional)
  bp        Blueprint overview in one go (parent, variables, components, graphs)
  script    run a Python script inside the editor; only its result comes back (bulk work)
  check     structural check of Blueprint graphs (unlinked nodes, islands, paths that miss Return)
  skills    list/read the Agent Skills registered in Unreal (official guidance from Epic and plugins)
  batch     several commands in one invocation (one per line, from stdin)
  log       filtered Output Log (--new = only what is new since the last ue log)
  build     UBT build, errors/warnings only (--live = Live Coding from the running editor)
  outline   C++ class outline (.h without bodies + .cpp definitions with line ranges)
  stats     accumulated savings (raw tokens vs printed)
  info      detected project, engine and MCP`,

  ref: `ue ref                      index: toolset (n tools) — description
ue ref <toolset>            compact signatures (short or partial name: blueprint, umg, logs…)
ue ref <toolset> <tool>     full docstring of one tool
ue ref --find <regex>       search names/descriptions across every toolset
ue ref --refresh            re-dump (engine/plugins updated, or a tool is missing)
Signatures: ? = optional, =x = default, ref<T> = object reference, "A"|"B" = enum.
Do not use describe_toolset/list_toolsets: this is the same information at ~1/10 of the size.`,

  call: `ue [call] [toolset] <tool> key=value … [options]
  Toolset is optional when the tool name is unique (otherwise the editor_toolset one is preferred).
  Values: numbers/true/false/null/{…}/[…] are JSON; anything else is a string. key=@file = the file's content.
  '{json}' or @args.json = the whole argument object.
  References: short path "BP_Foo", "BP_Foo:Graph", "BP_Foo:Graph.CallFunction_3", "BP_Foo_C",
  "Default__BP_Foo_C" (expanded with the Content/ index), or the full /Game/… path; lists are comma-separated.
  Output: short refs, no empty fields, homogeneous lists as tab-separated tables,
  nodes on one line: "<id> <Title>  Pin←Source  Pin=value  →Next  branch→Target".
    · each connection appears once: exec on the source node (→), data on the target node (←)
    · the pin is omitted when obvious (ReturnValue, then/execute, single data output)
    · internal Reroute nodes are collapsed (the connection points at the real source)
  Blueprint writes (write_graph_dsl, create_node, delete_node, connect_pins…) end with a graph check line:
  unlinked nodes, nodes no execution path reaches, exec paths that end before Return. --no-check skips it.
  Re-reads: reading the same thing again within 30 min prints "unchanged" or only the diff; any write clears the cache.
  Options: --full (no diff) · --types (pin types) · --pos (positions) · --knots (show reroutes)
           --raw (untouched MCP response) · --max N (cut; 0 = no limit; default 15000)
           --all-logs · --timeout S · --no-check
  Images -> Saved/lean-unreal-mcp/img/*.png (the path is printed). Cut outputs -> Saved/lean-unreal-mcp/out/.`,

  check: `ue check <BP:Graph | BP>[,…]   (a bare Blueprint checks all its graphs)
  The same check Blueprint writes run on their own: OK, or the unlinked nodes, unreachable islands and
  exec outputs left open in a function that has a Return node. Exit code 1 when it finds something.`,

  bp: `ue bp <BP> [--dsl]
  One-call overview: parent, variables, dispatchers, components and graphs with their DSL line counts.
  --dsl adds the DSL of every graph (replaces list_graphs + N × read_graph_dsl).`,

  batch: `ue batch  (commands from stdin, one per line; # = comment)
  Each line is a ue command without "ue"; a line starting with a tool name means "call".
  Example (Git Bash):
    node …/ue.js batch <<'EOF'
    read_graph_dsl graph=BP_Foo:Tick
    read_graph_dsl graph=BP_Foo:BeginPlay
    log --new
    EOF
  One MCP session for everything; each output is preceded by "## <line>".`,

  log: `ue log [--new] [--since-play] [--grep RE] [--all] [--tail N] [--cats A,B] [--file PATH]
  Default: errors, warnings, PrintString, LogTemp and the project's own categories (found in Source/), no timestamps,
  repeats grouped (×N) and variants that only differ in ids/numbers grouped.
  --new: only what was written since the last "ue log" (ideal after a Play). --tail 0 = every entry.`,

  build: `ue build [Target] [Config] [--platform P] [--all] [-- extra UBT args]
ue build --live [--all]
  --live compiles through Live Coding in the running editor (LiveCodingToolset plugin + Live Coding enabled).
  Good for .cpp changes; header/UHT changes (new UPROPERTY/UFUNCTION/classes) still need a full build with the editor closed.
  Default <Project>Editor Win64 Development. Distinct errors with file(line) (5 per file + a count),
  at most 15 warnings, Result. Full log in Saved/lean-unreal-mcp/last-build.log (grep or line ranges, never whole).
  With the editor open and Live Coding active UBT refuses to build: close the editor or press Ctrl+Alt+F11 in it.`,

  outline: `ue outline <Class|File> [--h|--cpp] [--full]
  .h: classes/structs/enums, UP(…)=UPROPERTY and UF(…)=UFUNCTION without Category/meta, methods, no bodies or comments.
  .cpp: "start-end Signature" per definition -> then ue fn Class::Func for just that body.
  Accepts UMyClass, MyClass, MyClass.h or a path. --full keeps Category/meta.`,

  fn: `ue fn <Func | Class::Func>[,…] [--raw] [--max N] [--h|--cpp]
  The body of each matching function definition (.cpp, and inline bodies in .h), with line numbers,
  dedented; comments, blank lines and brace-only lines dropped (indentation keeps the structure; --raw keeps all). Class may omit its U/A/F prefix. Overloads all shown;
  more than 8 matches -> just the list, qualify with Class::. --max caps lines per function (default 200, 0 = all).`,

  grep: `ue grep <regex> [-i] [--in <path part>] [--h|--cpp] [--comments] [--max N]
  Searches the project's C++ (Source/ and Plugins/), comments ignored. One header line, then per file
  "line Func: code", where Func is the enclosing function (class shown only when it differs from the file).
  Paths are printed relative to their common folder. --max caps hits (default 80, 0 = all).`,

  skills: `ue skills [name]
  No name: every Agent Skill registered in the editor (engine, plugins, project) with a one-line description.
  With a name (any part, case and separators ignored): the full instructions of up to 3 matching skills.
  Check them before unfamiliar work (e.g. ue skills blueprint_basics before editing graphs): they encode Epic's own rules.`,

  script: `ue script <file.py> [--max N] [--timeout S]
  Runs the script inside the editor (ProgrammaticToolset). Many tool calls, one round-trip; only run()'s dict comes back.
  Helpers injected for you:
    T("tool_name", key=value, …)   call any tool by short name; returns the unwrapped returnValue
    ref("BP_Foo:Graph.Node_3")      short asset path -> {"refPath": full path}
  Allowed modules: json, math, re, datetime, copy, time (no "import unreal": reach the editor through T()).
  Tool failures raise RuntimeError (catch them per item).
  Example:
    def run():
        out = {}
        for g in T("list_graphs", blueprint=ref("BP_Foo")):
            out[g["refPath"].split(":")[-1]] = len(T("read_graph_dsl", graph=g))
        return out`,

  stats: `ue stats [--reset]
  Accumulated savings per use: tokens it would have cost without the skill vs tokens printed.`,
};

function help(cmd) { return H[cmd] || H.general; }
module.exports = { help };
