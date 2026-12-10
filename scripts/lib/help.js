// Per-command help: read only when needed (ue help <command>), so SKILL.md stays short.
'use strict';

const H = {
  general: `ue <command> … · ue help <command>
  ref       tool reference (cached; --find <regex> searches names)
  call      any MCP tool, compact output ("call" optional: ue <tool> key=value)
  bp        Blueprint overview      defaults  class + component defaults that matter
  refs      who uses an asset / what it uses
  check     graph check of Blueprint graphs (--compile)
  script    Python in the editor, only the result returns   batch  several commands, one session
  log       filtered Output Log (--summary, --around RE, --cat C, --new)
  build     UBT build, errors only (--live = Live Coding)
  outline   C++ class API (--brief = public)   fn  one C++ function   grep  C++ search
  skills    Epic's Agent Skills      stats  savings   bench  measure a command list   info  what was detected`,

  ref: `ue ref [toolset [tool]] · ue ref <tool> · ue ref --find <regex> [--desc] · ue ref --refresh
  --find matches tool names (--desc: descriptions too); few hits = signatures, many = names per toolset.
  Signatures: ? optional, =x default, ref<T> object reference, "A"|"B" enum.`,

  call: `ue [call] [Toolset[.]]<tool> key=value … [options]
  Toolset only when the tool name is in several (the error lists them). Values: JSON if it parses, else string;
  key=@file = file content; '{json}' = whole argument object. References: BP_Foo, BP_Foo:Graph,
  BP_Foo:Graph.CallFunction_3, BP_Foo_C, Default__BP_Foo_C or full paths; comma lists fan out one call per item.
  Nodes: "<id> <Title>  Pin←Source  Pin=value  →Next  branch→Target" (each link once, obvious pins implied).
  Blueprint writes end with "graph check: …"; --compile also compiles (use it on the last write).
  Re-reading within 30 min prints only what changed. Options: --full --types --pos --knots --raw
  --max N (default 6000; the rest goes to a file) --timeout S --no-check --compile`,

  bp: `ue bp <BP> [--dsl]   parent, variables, dispatchers, components, graphs (DSL line counts). --dsl: every graph.`,

  defaults: `ue defaults <BP> [prop,…]
  No props: variables declared in the BP, inherited properties it overrides, and per component only what differs
  from the component class. With props: those values from the class defaults.`,

  refs: `ue refs <Asset>[,…] [--all]   used by / uses, as asset names (engine and script packages counted; --all lists them).`,

  check: `ue check <BP:Graph | BP>[,…] [--compile]
  OK, or unlinked nodes, unreachable islands and exec paths that miss Return. A bare BP checks all its graphs.`,

  batch: `ue batch "cmd 1" "cmd 2" …   (or one command per line on stdin). Commands without "ue"; one MCP session.`,

  log: `ue log [--new] [--since-play] [--summary] [--around RE [-C N]] [--cat A,B] [--grep RE] [--mcp] [--all] [--tail N]
  Default: errors, warnings, PrintString, LogTemp and project categories; repeats grouped; "*" = about the project.
  Warnings the editor raises while serving MCP tool calls (e.g. "No execute pin found" on graph reads) are hidden
  and counted (--mcp shows them). --summary: errors/warnings per category, project-related and MCP-caused counts.
  --around RE: the lines around each match. --cat: every line of those categories. Never read the log file itself.`,

  build: `ue build [Target] [Config] [--all] [-- UBT args] · ue build --live
  --live: Live Coding in the running editor (.cpp changes). Header/UHT changes need a full build, editor closed.
  Output: distinct errors with file(line), cascades folded, Result. Full log: Saved/lean-unreal-mcp/last-build.log.`,

  outline: `ue outline <Class|File> [--brief] [--h|--cpp] [--full]
  .h API without bodies/comments (UP=UPROPERTY, UF=UFUNCTION); .cpp "start-end Signature" per definition.
  --brief: public members of the .h only. --full keeps Category/meta.`,

  fn: `ue fn <Func | Class::Func>[,…] [--raw] [--max N]
  The function body, numbered, without comments, blank or brace-only lines. Class may drop its U/A/F prefix.`,

  grep: `ue grep <regex> [-i] [--in <path part>] [--h|--cpp] [--comments] [--max N]
  C++ search (comments ignored), grouped by file, each hit under its enclosing function.`,

  skills: `ue skills [name]   Agent Skills registered in the editor; with a name, the matching instructions.`,

  script: `ue script <file.py> [--timeout S]
  Runs in the editor; only the result comes back. Helpers: T("tool", key=value) calls a tool, ref("BP_Foo:Graph")
  makes a reference. Define run() or set a variable named result; any value can be returned.
  No "import unreal" (sandbox): reach the editor through T(). Tool failures raise RuntimeError.`,

  stats: `ue stats [--reset]   savings per command: raw size vs printed.`,

  bench: `ue bench <file>   runs each command of the file (one per line) on a cold cache: raw size vs printed, per command.`,
};

function help(cmd) { return H[cmd] || H.general; }
module.exports = { help };
