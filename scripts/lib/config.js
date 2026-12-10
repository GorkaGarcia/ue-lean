// Finds the project, the engine, the MCP URL and the state folder. Everything can be overridden with env vars:
//   UE_PROJECT  path to the .uproject      UE_ROOT  engine root (the folder that contains Engine/)
//   UE_MCP_URL  Unreal MCP URL              LEAN_UNREAL_MCP_DIR  cache/state folder (UE_LEAN_DIR also accepted)
'use strict';
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

function findUp(start, test) {
  let dir = path.resolve(start);
  for (;;) {
    const hit = test(dir);
    if (hit) return hit;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function uprojectIn(dir) {
  try {
    const f = fs.readdirSync(dir).find(n => n.toLowerCase().endsWith('.uproject'));
    return f ? path.join(dir, f) : null;
  } catch { return null; }
}

function findProject() {
  if (process.env.UE_PROJECT) return path.resolve(process.env.UE_PROJECT);
  const cwd = process.cwd();
  // Upwards from the cwd, plus one level down (repo with the project in a subfolder).
  const up = findUp(cwd, uprojectIn);
  if (up) return up;
  try {
    for (const d of fs.readdirSync(cwd, { withFileTypes: true })) {
      if (d.isDirectory()) { const p = uprojectIn(path.join(cwd, d.name)); if (p) return p; }
    }
  } catch { /* nothing */ }
  return null;
}

function regQuery(key, value) {
  try {
    return execSync(`reg query "${key}" ${value ? `/v "${value}"` : ''}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  } catch { return null; }
}

function findEngine(uproject) {
  if (process.env.UE_ROOT) return path.resolve(process.env.UE_ROOT);
  let assoc = null;
  try { assoc = JSON.parse(fs.readFileSync(uproject, 'utf8')).EngineAssociation; } catch { /* nothing */ }
  if (assoc && process.platform === 'win32') {
    // Engine installed from the Epic launcher.
    const inst = regQuery(`HKLM\\SOFTWARE\\EpicGames\\Unreal Engine\\${assoc}`, 'InstalledDirectory');
    const m = inst && inst.match(/InstalledDirectory\s+REG_SZ\s+(.+)/);
    if (m) return m[1].trim();
    // Source-built or manually registered engine: HKCU\...\Builds  {GUID or name} = path.
    const builds = regQuery('HKCU\\Software\\Epic Games\\Unreal Engine\\Builds');
    if (builds) {
      for (const line of builds.split(/\r?\n/)) {
        const mm = line.match(/^\s*(\S+)\s+REG_SZ\s+(.+)$/);
        if (mm && mm[1].replace(/[{}]/g, '') === String(assoc).replace(/[{}]/g, '')) return mm[2].trim();
      }
    }
  }
  // Common locations.
  for (const c of [`D:/UnrealEngine/UE_${assoc}`, `C:/Program Files/Epic Games/UE_${assoc}`, `D:/Epic Games/UE_${assoc}`]) {
    if (fs.existsSync(path.join(c, 'Engine/Build/BatchFiles'))) return c;
  }
  return null;
}

function findMcpUrl(uproject) {
  if (process.env.UE_MCP_URL) return process.env.UE_MCP_URL;
  const starts = [process.cwd()];
  if (uproject) starts.push(path.dirname(uproject));
  for (const s of starts) {
    const f = findUp(s, d => { const p = path.join(d, '.mcp.json'); return fs.existsSync(p) ? p : null; });
    if (!f) continue;
    try {
      const servers = JSON.parse(fs.readFileSync(f, 'utf8')).mcpServers || {};
      const entries = Object.entries(servers).filter(([, v]) => v && v.url);
      const pick = entries.find(([k]) => /unreal|ue/i.test(k)) || entries[0];
      if (pick) return pick[1].url;
    } catch { /* nothing */ }
  }
  return 'http://127.0.0.1:8000/mcp';
}

function load() {
  const uproject = findProject();
  const projectDir = uproject ? path.dirname(uproject) : null;
  const projectName = uproject ? path.basename(uproject, '.uproject') : null;
  const stateDir = process.env.LEAN_UNREAL_MCP_DIR || process.env.UE_LEAN_DIR || (projectDir ? path.join(projectDir, 'Saved', 'lean-unreal-mcp')
    : path.join(require('os').homedir(), '.cache', 'lean-unreal-mcp'));
  fs.mkdirSync(stateDir, { recursive: true });
  return {
    uproject, projectDir, projectName, stateDir,
    mcpUrl: findMcpUrl(uproject),
    engineRoot: () => (uproject ? findEngine(uproject) : (process.env.UE_ROOT || null)),
  };
}

module.exports = { load };
