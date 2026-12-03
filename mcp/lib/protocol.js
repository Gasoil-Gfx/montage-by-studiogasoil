// Minimal Model Context Protocol server over stdio (newline-delimited JSON-RPC 2.0). No dependencies.
//
// "Dual-era" as described by the 2026-07-28 spec:
//   * modern clients (2026-07-28+) send the protocol version in every request's _meta and may probe
//     with server/discover — served statelessly, results carry resultType + serverInfo;
//   * legacy clients (2025-11-25 and earlier) open with the initialize handshake.
// Tools-only: tools/list, tools/call, progress notifications for long calls, cancellation bookkeeping.
'use strict';

const MODERN_VERSIONS = ['2026-07-28'];
const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const SUPPORTED_VERSIONS = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];
const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
const META_CAPS = 'io.modelcontextprotocol/clientCapabilities';
const META_SERVER = 'io.modelcontextprotocol/serverInfo';
const LIST_TTL_MS = 3600000;

const ERR = {
  PARSE: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL: -32603,
  UNSUPPORTED_PROTOCOL_VERSION: -32022,
};

class RpcError extends Error {
  constructor(code, message, data) { super(message); this.code = code; this.data = data; }
}

class McpServer {
  /**
   * @param {object} opts
   * @param {{name:string, version:string, title?:string}} opts.info
   * @param {string} [opts.instructions]
   * @param {Array} opts.tools  [{ name, title, description, inputSchema, annotations, handler(args, ctx) }]
   * @param {(msg:string)=>void} [opts.log]
   */
  constructor({ info, instructions, tools, log }) {
    this.info = info;
    this.instructions = instructions;
    this.tools = new Map(tools.map(t => [t.name, t]));
    this.log = log || (m => process.stderr.write(`[montage-mcp] ${m}\n`));
    this.inflight = new Map(); // request id -> { cancelled }
    this.buffer = '';
  }

  start(input = process.stdin, output = process.stdout) {
    this.out = output;
    input.setEncoding('utf8');
    input.on('data', chunk => {
      this.buffer += chunk;
      let nl;
      while ((nl = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, nl).replace(/\r$/, '');
        this.buffer = this.buffer.slice(nl + 1);
        if (line.trim()) this.onLine(line);
      }
    });
    input.on('end', () => process.exit(0));
  }

  send(msg) {
    this.out.write(JSON.stringify(msg) + '\n');
  }

  notify(method, params) { this.send({ jsonrpc: '2.0', method, params }); }

  onLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch {
      this.send({ jsonrpc: '2.0', id: null, error: { code: ERR.PARSE, message: 'Parse error' } });
      return;
    }
    if (Array.isArray(msg)) { // JSON-RPC batch (older protocol revisions)
      Promise.all(msg.map(m => this.handle(m))).then(rs => {
        const out = rs.filter(Boolean);
        if (out.length) this.send(out);
      });
      return;
    }
    this.handle(msg).then(r => { if (r) this.send(r); });
  }

  async handle(msg) {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg !== 'object') {
      return { jsonrpc: '2.0', id: (msg && msg.id) ?? null, error: { code: ERR.INVALID_REQUEST, message: 'Invalid request' } };
    }
    const isRequest = msg.id !== undefined && msg.id !== null && typeof msg.method === 'string';
    if (!isRequest) {
      if (msg.method) this.onNotification(msg);
      return null; // notifications and stray responses get no reply
    }
    try {
      const meta = (msg.params && msg.params._meta) || {};
      const modern = typeof meta[META_VERSION] === 'string';
      if (modern && msg.method !== 'server/discover') this.checkModern(meta);
      let result = await this.dispatch(msg, modern);
      if (modern || msg.method === 'server/discover') {
        result = { resultType: 'complete', ...result, _meta: { ...(result._meta || {}), [META_SERVER]: this.serverInfo() } };
      }
      return { jsonrpc: '2.0', id: msg.id, result };
    } catch (err) {
      const code = err instanceof RpcError ? err.code : ERR.INTERNAL;
      if (!(err instanceof RpcError)) this.log(`internal error in ${msg.method}: ${err && err.stack || err}`);
      return { jsonrpc: '2.0', id: msg.id, error: { code, message: err.message || String(err), ...(err.data ? { data: err.data } : {}) } };
    } finally {
      this.inflight.delete(msg.id);
    }
  }

  onNotification(msg) {
    if (msg.method === 'notifications/cancelled') {
      const id = msg.params && msg.params.requestId;
      const f = this.inflight.get(id);
      if (f) f.cancelled = true;
    }
    // notifications/initialized and others need no action
  }

  serverInfo() { return { name: this.info.name, version: this.info.version }; }

  checkModern(meta) {
    const v = meta[META_VERSION];
    if (!MODERN_VERSIONS.includes(v)) {
      throw new RpcError(ERR.UNSUPPORTED_PROTOCOL_VERSION, 'Unsupported protocol version', { supported: SUPPORTED_VERSIONS, requested: v });
    }
    if (!meta[META_CAPS] || typeof meta[META_CAPS] !== 'object') {
      throw new RpcError(ERR.INVALID_PARAMS, `Missing required _meta field ${META_CAPS}`);
    }
  }

  async dispatch(msg, modern = false) {
    const p = msg.params || {};
    switch (msg.method) {
      case 'server/discover':
        return {
          supportedVersions: SUPPORTED_VERSIONS,
          capabilities: { tools: {} },
          ...(this.instructions ? { instructions: this.instructions } : {}),
          ttlMs: LIST_TTL_MS,
          cacheScope: 'public',
        };
      case 'initialize': {
        const requested = p.protocolVersion;
        const protocolVersion = LEGACY_VERSIONS.includes(requested) ? requested : LEGACY_VERSIONS[0];
        if (p.clientInfo) this.log(`client: ${p.clientInfo.name} ${p.clientInfo.version || ''} (protocol ${requested})`);
        return {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: this.info,
          ...(this.instructions ? { instructions: this.instructions } : {}),
        };
      }
      case 'ping':
        return {};
      case 'tools/list':
        return {
          ...(modern ? { ttlMs: LIST_TTL_MS, cacheScope: 'public' } : {}),
          tools: [...this.tools.values()].map(t => ({
            name: t.name,
            ...(t.title ? { title: t.title } : {}),
            description: t.description,
            inputSchema: t.inputSchema,
            ...(t.annotations ? { annotations: { ...(t.title ? { title: t.title } : {}), ...t.annotations } } : {}),
          })),
        };
      case 'tools/call':
        return this.callTool(msg.id, p);
      default:
        throw new RpcError(ERR.METHOD_NOT_FOUND, `Method not found: ${msg.method}`);
    }
  }

  async callTool(id, p) {
    const tool = this.tools.get(p.name);
    if (!tool) throw new RpcError(ERR.INVALID_PARAMS, `Unknown tool: ${p.name}`);
    const args = p.arguments && typeof p.arguments === 'object' ? p.arguments : {};
    const flight = { cancelled: false };
    this.inflight.set(id, flight);

    // Keep long calls alive in clients that reset their timeout on progress.
    const token = p._meta && p._meta.progressToken;
    let ticks = 0;
    const timer = token !== undefined
      ? setInterval(() => this.notify('notifications/progress', { progressToken: token, progress: ++ticks, message: 'Working…' }), 5000)
      : null;
    const progress = (value, total, message) => {
      if (token === undefined) return;
      this.notify('notifications/progress', { progressToken: token, progress: value, ...(total ? { total } : {}), ...(message ? { message } : {}) });
    };

    try {
      const out = await tool.handler(args, { progress, isCancelled: () => flight.cancelled });
      return normalizeResult(out);
    } catch (err) {
      // Tool failures are reported to the model as results, not protocol errors.
      return { content: [{ type: 'text', text: `Error: ${err && err.message || err}` }], isError: true };
    } finally {
      if (timer) clearInterval(timer);
    }
  }
}

function normalizeResult(out) {
  if (out && Array.isArray(out.content)) return out;
  if (typeof out === 'string') return { content: [{ type: 'text', text: out }] };
  return { content: [{ type: 'text', text: JSON.stringify(out === undefined ? null : out) }] };
}

module.exports = { McpServer, RpcError, ERR, SUPPORTED_VERSIONS, MODERN_VERSIONS, LEGACY_VERSIONS };
