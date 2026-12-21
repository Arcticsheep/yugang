import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeFixture } from './helpers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MCP = path.join(HERE, '..', 'src', 'mcp.js');

test('MCP stdio：初始化、列工具、记一条、搜得到', async () => {
  const fixture = makeFixture();
  const child = spawn(process.execPath, [MCP], {
    env: {
      ...process.env,
      DSH_HOME: fixture.dshHome,
      YUGANG_DATA_DIR: fixture.dataDir,
      YUGANG_DISABLE_SNOWLUMA: '1'
    },
    stdio: ['pipe', 'pipe', 'pipe']
  });

  const pending = new Map();
  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    try {
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    } catch {}
  });

  let nextId = 0;
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => reject(new Error(`timeout: ${method}`)), 5000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

  try {
    const init = await call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    assert.equal(init.result.serverInfo.name, 'yugang-memory');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

    const list = await call('tools/list', {});
    const names = list.result.tools.map((t) => t.name);
    assert.ok(names.includes('memory_remember'));
    assert.ok(names.includes('task_add'));
    assert.ok(names.includes('diary_search'));

    const remember = await call('tools/call', { name: 'memory_remember', arguments: { text: '明早七点提醒我体检' } });
    assert.match(remember.result.content[0].text, /已记住/);

    const search = await call('tools/call', { name: 'memory_search', arguments: { query: '体检' } });
    assert.match(search.result.content[0].text, /明早七点提醒我体检/);

    const task = await call('tools/call', { name: 'task_add', arguments: { title: '交周报', dueAt: '2026-12-17T18:00' } });
    assert.match(task.result.content[0].text, /交周报/);

    const tasks = await call('tools/call', { name: 'task_list', arguments: { status: 'open' } });
    assert.match(tasks.result.content[0].text, /交周报/);

    const diary = await call('tools/call', { name: 'diary_search', arguments: { query: 'DSH' } });
    assert.match(diary.result.content[0].text, /B 站日报|贴吧/);

    const unknown = await call('tools/call', { name: 'nope', arguments: {} });
    assert.equal(unknown.result.isError, true);
  } finally {
    child.stdin.end();
    child.kill();
    fixture.cleanup();
  }
});
