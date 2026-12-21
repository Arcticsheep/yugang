#!/usr/bin/env node
import readline from 'node:readline';
import { createApp } from './core/app.js';

const app = createApp();

const TOOLS = [
  {
    name: 'memory_remember',
    description: '把一条值得记住的事写进鱼缸的跨插件记忆（笔记）。所有插件与渠道共享这一份。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要记住的内容' }
      },
      required: ['text']
    }
  },
  {
    name: 'memory_search',
    description: '搜索鱼缸里的记忆：待办、笔记、日记、日报都会查。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词' },
        limit: { type: 'number', description: '最多返回几条，默认 8' }
      },
      required: ['query']
    }
  },
  {
    name: 'task_add',
    description: '添加一条待办（可带截止时间）。到点后鱼缸的提醒调度器会经 QQ 通知主人，不需要另设定时任务。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        dueAt: { type: 'string', description: 'ISO 时间或 YYYY-MM-DDTHH:mm，可留空' }
      },
      required: ['title']
    }
  },
  {
    name: 'task_list',
    description: '列出待办。',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['open', 'done'], description: '不填则全部' }
      }
    }
  },
  {
    name: 'task_complete',
    description:
      '把一条待办标记为已完成。只在主人明确表示已经做完、或明确要求标记完成时调用；到点提醒送达后不要自动标记完成，待办是否完成由主人决定。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' }
      },
      required: ['id']
    }
  },
  {
    name: 'diary_search',
    description: '只搜索日记与日报（B 站日报、贴吧日记/日报、鲸鱼日记）。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'number', description: '默认 6' }
      },
      required: ['query']
    }
  },
  {
    name: 'diary_latest',
    description: '看最近的日记与日报摘要。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: '默认 4' }
      }
    }
  }
];

function formatResults(results, limit) {
  const list = results.slice(0, limit);
  if (!list.length) return '没有找到相关记忆';
  return list
    .map((r, i) => `${i + 1}. [${r.source}] ${r.title}${r.date ? ` (${String(r.date).slice(0, 10)})` : ''}\n   ${r.snippet}`)
    .join('\n');
}

async function callTool(name, args = {}) {
  switch (name) {
    case 'memory_remember': {
      const note = app.hub.addNote({ text: args.text });
      if (!note) throw new Error('text 不能为空');
      app.audit.log({ actor: 'mcp', action: 'memory.remember', target: note.id, detail: note.text.slice(0, 80), ok: true });
      return `已记住（${note.id}）：${note.text}`;
    }
    case 'memory_search': {
      const results = await app.search(args.query || '');
      return formatResults(results, Number(args.limit) || 8);
    }
    case 'task_add': {
      const result = app.addTask({ title: args.title, dueAt: args.dueAt || null, source: 'mcp' });
      if (!result.ok) throw new Error(result.error);
      return `已添加待办（${result.task.id}）：${result.task.title}${result.task.dueAt ? `，截止 ${result.task.dueAt}` : ''}`;
    }
    case 'task_list': {
      const tasks = app.hub.listTasks().filter((t) => !args.status || t.status === args.status);
      if (!tasks.length) return '没有待办';
      return tasks
        .map((t) => `${t.status === 'done' ? '[x]' : '[ ]'} ${t.id} ${t.title}${t.dueAt ? ` 截止 ${t.dueAt}` : ''}${t.source ? `（来自 ${t.source}）` : ''}`)
        .join('\n');
    }
    case 'task_complete': {
      const result = app.completeTask(args.id, 'mcp');
      if (!result.ok) throw new Error(result.error);
      return `已完成：${result.task.title}`;
    }
    case 'diary_search': {
      const results = (await app.search(args.query || '')).filter((r) => r.type === 'diary');
      return formatResults(results, Number(args.limit) || 6);
    }
    case 'diary_latest': {
      const state = await app.getState();
      const items = [...state.today.items, ...state.today.recent].filter(
        (item, index, arr) => arr.findIndex((x) => x.title === item.title) === index
      );
      const limit = Number(args.limit) || 4;
      if (!items.length) return '还没有日记或日报';
      return items
        .slice(0, limit)
        .map((item) => `[${item.source}] ${item.title} (${item.date})\n   ${String(item.body).replace(/\s+/g, ' ').slice(0, 160)}`)
        .join('\n');
    }
    default:
      throw new Error(`未知工具：${name}`);
  }
}

async function handle(message) {
  if (Array.isArray(message) || !message || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return {
      jsonrpc: '2.0',
      id: message && !Array.isArray(message) && message.id !== undefined ? message.id : null,
      error: { code: -32600, message: 'Invalid Request' }
    };
  }
  const { id, method, params } = message;

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return null;

  if (method === 'initialize') {
    const protocolVersion = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05';
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'yugang-memory', version: '0.1.0' }
      }
    };
  }

  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  }

  if (method === 'tools/call') {
    try {
      const text = await callTool(params?.name, params?.arguments || {});
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } };
    } catch (error) {
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: error.message }], isError: true } };
    }
  }

  if (id !== undefined) {
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
  }
  return null;
}

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

process.stdout.on('error', (error) => {
  if (error.code === 'EPIPE') process.exit(0);
});

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  const response = await handle(message);
  if (response) send(response);
});
