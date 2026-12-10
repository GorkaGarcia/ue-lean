// Short asset paths: "BP_Foo:Graph.CallFunction_3" <-> "/Game/.../BP_Foo.BP_Foo:Graph.K2Node_CallFunction_3".
// The name -> package index is built from disk (Content/ and Plugins/*/Content/), without asking the editor.
'use strict';
const fs = require('fs');
const path = require('path');

function walk(dir, onFile) {
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!e.name.startsWith('.') && e.name !== '__ExternalActors__' && e.name !== '__ExternalObjects__') walk(p, onFile); }
    else onFile(p, e.name);
  }
}

function contentRoots(projectDir) {
  const roots = [{ dir: path.join(projectDir, 'Content'), mount: '/Game' }];
  const findPlugins = (d, depth) => {
    if (depth > 3) return;
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    const up = ents.find(e => e.isFile() && e.name.endsWith('.uplugin'));
    if (up) {
      const c = path.join(d, 'Content');
      if (fs.existsSync(c)) roots.push({ dir: c, mount: '/' + path.basename(up.name, '.uplugin') });
      return;
    }
    for (const e of ents) if (e.isDirectory()) findPlugins(path.join(d, e.name), depth + 1);
  };
  findPlugins(path.join(projectDir, 'Plugins'), 0);
  return roots;
}

class AssetIndex {
  constructor(projectDir, stateDir) {
    this.projectDir = projectDir;
    this.file = path.join(stateDir, 'assets.json');
    this.map = null; this.mounts = ['/Game']; this.rebuilt = false;
  }

  load() {
    if (this.map) return;
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.map = new Map(Object.entries(j.map)); this.mounts = j.mounts;
    } catch { this.build(); }
  }

  build() {
    const map = new Map();
    const roots = this.projectDir ? contentRoots(this.projectDir) : [];
    for (const r of roots) {
      walk(r.dir, (p, name) => {
        const m = name.match(/^(.+)\.(uasset|umap)$/);
        if (!m) return;
        const rel = path.relative(r.dir, path.dirname(p)).split(path.sep).filter(Boolean).join('/');
        const pkg = `${r.mount}${rel ? '/' + rel : ''}/${m[1]}`;
        if (!map.has(m[1])) map.set(m[1], []);
        map.get(m[1]).push(pkg);
      });
    }
    this.map = map; this.mounts = roots.map(r => r.mount); this.rebuilt = true;
    try { fs.writeFileSync(this.file, JSON.stringify({ built: new Date().toISOString(), mounts: this.mounts, map: Object.fromEntries(map) })); } catch { /* not critical */ }
  }

  // Packages for a name; if missing, rescan once (new asset). Assets created in this project through ue but not
  // saved yet are not on disk: they come from the "remembered" list.
  lookup(name) {
    this.load();
    let hit = this.map.get(name);
    if (!hit && !this.rebuilt) { this.build(); hit = this.map.get(name); }
    const extra = this.loadExtra().get(name) || [];
    return [...new Set([...(hit || []), ...extra])];
  }

  loadExtra() {
    if (!this.extra) {
      this.extraFile = this.file.replace(/assets\.json$/, 'assets-new.json');
      try { this.extra = new Map(Object.entries(JSON.parse(fs.readFileSync(this.extraFile, 'utf8')))); } catch { this.extra = new Map(); }
    }
    return this.extra;
  }

  /** Forget remembered packages at or under a path (after a delete). */
  forget(prefix) {
    const extra = this.loadExtra();
    const p = String(prefix).replace(/\.[^/]*$/, '').replace(/\/$/, '');
    let changed = false;
    for (const [name, list] of extra) {
      const keep = list.filter(x => x !== p && !x.startsWith(p + '/'));
      if (keep.length !== list.length) { changed = true; if (keep.length) extra.set(name, keep); else extra.delete(name); }
    }
    if (changed) try { fs.writeFileSync(this.extraFile, JSON.stringify(Object.fromEntries(extra))); } catch { /* not critical */ }
  }

  /** Record a package an editor write returned (e.g. a newly created asset) so its short name works before it is saved. */
  remember(pkg) {
    const name = pkg.split('/').pop();
    this.load();
    if ((this.map.get(name) || []).includes(pkg)) return;
    const extra = this.loadExtra();
    const list = extra.get(name) || [];
    if (list.includes(pkg)) return;
    list.push(pkg); extra.set(name, list);
    try { fs.writeFileSync(this.extraFile, JSON.stringify(Object.fromEntries(extra))); } catch { /* not critical */ }
  }

  /** Short -> full. Paths that already start with "/" are returned unchanged. */
  expand(s) {
    if (typeof s !== 'string' || !s) return s;
    if (s.startsWith('/')) {
      // "/Game/Dir/BP_X" or "/Game/Dir/BP_X:Graph" → "/Game/Dir/BP_X.BP_X…" (package path without the object name).
      const p = s.match(/^(\/[^.:]*\/)(\w+)((?::.*)?)$/);
      return p ? `${p[1]}${p[2]}.${p[2]}${p[3]}` : s;
    }
    const m = s.match(/^(\w+)(.*)$/);
    if (!m) return s;
    const name = m[1];
    let rest = m[2];
    let base = name;
    if (!this.lookup(name).length) {
      const d = name.match(/^Default__(\w+)_C$/) || name.match(/^(\w+)_C$/);
      if (d && this.lookup(d[1]).length) base = d[1];
      else return s;
    }
    const pkgs = this.lookup(base);
    if (pkgs.length > 1) {
      const e = new Error(`ambiguous asset name "${base}": ${pkgs.join(', ')} — use the full path`);
      e.code = 'AMBIGUOUS'; throw e;
    }
    // Node without prefix: ":Graph.CallFunction_3" -> ":Graph.K2Node_CallFunction_3"
    rest = rest.replace(/^(:[^.]+)\.(\w+)$/, (all, g, node) => (/Node/.test(node) ? all : `${g}.K2Node_${node}`));
    return `${pkgs[0]}.${name}${rest}`;
  }

  /** Full -> short, inside any text, only when the name is unique (so it expands back to the same path). */
  shortenText(text) {
    if (!text || typeof text !== 'string' || !text.includes('/')) return text;
    this.load();
    const mounts = this.mounts.map(m => m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const re = new RegExp(`((?:${mounts})(?:/[\\w\\- ]+)*/(\\w+))\\.(Default__)?\\2(_C)?((?::\\w+)(?:\\.\\w+)?)?`, 'g');
    return text.replace(re, (all, pkg, name, def, c, rest) => {
      const pkgs = [...new Set([...(this.map.get(name) || []), ...(this.loadExtra().get(name) || [])])];
      if (!pkgs || pkgs.length !== 1 || pkgs[0] !== pkg) return all;
      return `${def || ''}${name}${c || ''}${(rest || '').replace(/\.K2Node_/, '.')}`;
    });
  }
}

module.exports = { AssetIndex };
