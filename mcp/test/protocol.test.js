// Protocol-level tests for the MCP server (no Electron needed): `node --test mcp/test/`
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

const SERVER = path.join(__dirname, '..', 'server.js');

function startServer() {
  const proc = spawn(process.execPath, [SERVER], {
    stdio: ['pipe', 'pipe', 'ignore'],
    // Point discovery at a file that never exists so no real Montage is touched.
    env: {
      ...process.env,
      MONTAGE_NO_LAUNCH: '1',
      MONTAGE_AUTOMATION_FILE: path.join(os.tmpdir(), `montage-test-${process.pid}-none.json`),
    },
  });
  const pending = new Map();
  let buf = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      const p = pending.get(msg.id);
      if (p) { pending.delete(msg.id); p(msg); }
    }
  });
  let seq = 0;
  return {
    send(method, params) {
      const id = ++seq;
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      return new Promise(resolve => pending.set(id, resolve));
    },
    raw(line) { proc.stdin.write(line + '\n'); },
    close() { proc.stdin.end(); proc.kill(); },
  };
}

const modernMeta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };

test('legacy handshake, tool list and schemas', async () => {
  const s = startServer();
  try {
    const init = await s.send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    assert.equal(init.result.protocolVersion, '2025-06-18');
    assert.equal(init.result.serverInfo.name, 'montage');
    assert.ok(init.result.instructions.length > 100);
    s.raw(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));

    const { result } = await s.send('tools/list', {});
    const names = result.tools.map(t => t.name);
    assert.equal(new Set(names).size, names.length, 'tool names are unique');
    for (const t of result.tools) {
      assert.match(t.name, /^[a-z][a-z0-9_]{1,63}$/, `tool name ${t.name}`);
      assert.ok(t.description && t.description.length > 20, `${t.name} has a description`);
      assert.equal(t.inputSchema.type, 'object', `${t.name} schema is an object`);
      for (const req of t.inputSchema.required || []) assert.ok(t.inputSchema.properties[req], `${t.name}.${req} is defined`);
      assert.ok(t.annotations, `${t.name} has annotations`);
    }
    for (const n of ['status', 'import_media', 'delete_range', 'capture_frames', 'export_video']) assert.ok(names.includes(n), n);
  } finally { s.close(); }
});

test('modern (stateless) requests and server/discover', async () => {
  const s = startServer();
  try {
    const d = await s.send('server/discover', { _meta: modernMeta });
    assert.equal(d.result.resultType, 'complete');
    assert.ok(d.result.supportedVersions.includes('2026-07-28'));
    assert.equal(d.result._meta['io.modelcontextprotocol/serverInfo'].name, 'montage');

    const list = await s.send('tools/list', { _meta: modernMeta });
    assert.equal(list.result.resultType, 'complete');
    assert.ok(list.result.ttlMs > 0 && list.result.cacheScope);

    const bad = await s.send('tools/list', { _meta: { ...modernMeta, 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } });
    assert.equal(bad.error.code, -32022);
    assert.ok(bad.error.data.supported.includes('2026-07-28'));

    const missing = await s.send('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } });
    assert.equal(missing.error.code, -32602);
  } finally { s.close(); }
});

test('errors: unknown method, unknown tool, failing tool, parse error', async () => {
  const s = startServer();
  try {
    await s.send('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    assert.equal((await s.send('nope', {})).error.code, -32601);
    assert.equal((await s.send('tools/call', { name: 'nope', arguments: {} })).error.code, -32602);

    // Montage is not running and launch is off: status reports it instead of failing.
    const st = await s.send('tools/call', { name: 'status', arguments: { launch: false } });
    assert.equal(JSON.parse(st.result.content[0].text).running, false);

    // A tool that needs the app reports a tool error (isError), not a protocol error.
    const gp = await s.send('tools/call', { name: 'get_project', arguments: {} });
    assert.equal(gp.result.isError, true);
    assert.match(gp.result.content[0].text, /not running/);
    assert.deepEqual((await s.send('ping', {})).result, {});
  } finally { s.close(); }
});
