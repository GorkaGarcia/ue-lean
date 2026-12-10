// Minimal client for the Unreal editor MCP over HTTP (JSON-RPC 2.0, "streamable HTTP" transport).
// The Mcp-Session-Id is stored on disk so the session is reused across processes; it re-initializes when it expires.
'use strict';
const fs = require('fs');

let nextId = 1;

function parseBody(text, contentType) {
  // The response can be plain JSON or an SSE stream ("data: {...}").
  if (contentType && contentType.includes('text/event-stream')) {
    let last = null;
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith('data:')) {
        const payload = line.slice(5).trim();
        if (!payload) continue;
        try { const o = JSON.parse(payload); if (o.id !== undefined || o.error || o.result) last = o; } catch { /* ignore */ }
      }
    }
    return last;
  }
  if (!text.trim()) return null;
  return JSON.parse(text);
}

async function post(url, body, sessionId, timeoutMs) {
  const headers = { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
    const text = await res.text();
    return { status: res.status, session: res.headers.get('mcp-session-id'), body: parseBody(text, res.headers.get('content-type')), text };
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`timed out after ${timeoutMs} ms waiting for the MCP at ${url}`);
    throw new Error(`cannot reach the MCP at ${url} (${e.cause ? e.cause.code || e.cause.message : e.message}). Is the editor open? Start the server from its console with ModelContextProtocol.StartServer, or set bAutoStartServer=True in EditorPerProjectUserSettings.ini`);
  } finally { clearTimeout(timer); }
}

class McpClient {
  constructor(url, sessionFile, timeoutMs = 120000) {
    this.url = url; this.sessionFile = sessionFile; this.timeoutMs = timeoutMs; this.session = null;
    try { this.session = fs.readFileSync(sessionFile, 'utf8').trim() || null; } catch { /* no previous session */ }
  }

  async init() {
    const r = await post(this.url, {
      jsonrpc: '2.0', id: nextId++, method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'lean-unreal-mcp', version: '2.0' } },
    }, null, this.timeoutMs);
    if (r.status >= 400 || !r.body || r.body.error) throw new Error(`initialize failed (${r.status}): ${r.text.slice(0, 300)}`);
    this.session = r.session;
    await post(this.url, { jsonrpc: '2.0', method: 'notifications/initialized' }, this.session, this.timeoutMs);
    try { fs.writeFileSync(this.sessionFile, this.session || ''); } catch { /* not critical */ }
  }

  async rpc(method, params) {
    if (!this.session) await this.init();
    let r = await post(this.url, { jsonrpc: '2.0', id: nextId++, method, params }, this.session, this.timeoutMs);
    // Expired session (editor restarted): re-initialize once.
    if (r.status === 404 || r.status === 400 || (r.body && r.body.error && /session/i.test(JSON.stringify(r.body.error)))) {
      await this.init();
      r = await post(this.url, { jsonrpc: '2.0', id: nextId++, method, params }, this.session, this.timeoutMs);
    }
    if (!r.body) throw new Error(`empty response from the MCP (${r.status}): ${r.text.slice(0, 300)}`);
    if (r.body.error) throw new Error(`MCP error: ${JSON.stringify(r.body.error)}`);
    return r.body.result;
  }

  // Calls one of the server's top-level tools (list_toolsets, describe_toolset, call_tool).
  async tool(name, args) {
    return this.rpc('tools/call', { name, arguments: args || {} });
  }
}

module.exports = { McpClient };
