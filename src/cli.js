#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './core/app.js';
import { DEFAULT_PORT, PROJECT_ROOT } from './core/paths.js';
import { createQQNotifier, createReminder } from './core/reminder.js';
import { listen } from './core/server.js';
import { readJson } from './core/store.js';

const CLI = fileURLToPath(import.meta.url);

function flagValue(args, name, fallback = null) {
  const idx = args.indexOf(name);
  if (idx === -1) return fallback;
  return args[idx + 1] ?? fallback;
}

function hasFlag(args, name) {
  return args.includes(name);
}

function openBrowser(url) {
  const platform = process.platform;
  if (platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } else if (platform === 'darwin') {
    spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  }
}

async function probeHealth(url) {
  try {
    const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(800) });
    return res.ok;
  } catch {
    return false;
  }
}

function printHelp() {
  console.log(`鱼缸 · DSH 插件统一控制台

用法：
  node src/cli.js open                  启动并打开面板（已在运行则直接打开）
  node src/cli.js serve [--port 4318]   只启动本地服务（--open 同时打开浏览器）
  node src/cli.js status                看一句话状态与插件列表
  node src/cli.js pause | resume        打烊 / 营业（停掉或恢复所有主动行为）
  node src/cli.js plugins               列出插件
  node src/cli.js plugin enable|disable <id>
  node src/cli.js rules show [id]       查看规则
  node src/cli.js rules set <id> key=value ...
  node src/cli.js conflicts             检查冲突
  node src/cli.js diary [--date YYYY-MM-DD]
  node src/cli.js search <关键词>
  node src/cli.js task add <标题> [--due 2026-12-16T21:00]
  node src/cli.js task list | task done <id> | task reopen <id>
  node src/cli.js remind                检查一次到点待办并经 QQ 提醒（serve 时自动每 15 秒检查）
  node src/cli.js audit [--limit 20]
  node src/cli.js doctor                体检

环境变量：
  DSH_HOME          默认 ~/.dsh
  YUGANG_DATA_DIR   默认 <项目>/data
  YUGANG_PORT       默认 4318`);
}

function parseValue(key, raw) {
  if (key === 'keywords') return String(raw).split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  return raw;
}

async function cmdServe(args) {
  const app = createApp();
  const port = Number(flagValue(args, '--port', DEFAULT_PORT)) || DEFAULT_PORT;
  const { url } = await listen(app, { port, dataDir: app.dataDir });
  console.log(`鱼缸已开张：${url}`);
  const reminder = hasFlag(args, '--no-remind')
    ? null
    : createReminder({ app, notify: createQQNotifier({ app, dshHome: app.dshHome, dataDir: app.dataDir }) });
  if (reminder) {
    reminder.start();
    console.log(`到点提醒已开：每 ${Math.round(reminder.intervalMs / 1000)} 秒查一次，到点经 QQ 通知主人（不会自动完成）`);
  }
  console.log('Ctrl+C 关闭服务');
  if (hasFlag(args, '--open')) openBrowser(url);
  const stop = () => {
    if (reminder) reminder.stop();
    console.log('\n已收起鱼缸');
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

async function cmdOpen() {
  const app = createApp();
  const serverFile = path.join(app.dataDir, 'server.json');
  const saved = readJson(serverFile, null);
  if (saved?.url && (await probeHealth(saved.url))) {
    openBrowser(saved.url);
    console.log(`已打开 ${saved.url}`);
    return;
  }
  const port = Number(saved?.port) || DEFAULT_PORT;
  const child = spawn(process.execPath, [CLI, 'serve', '--open', '--port', String(port)], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: process.env
  });
  child.unref();
  console.log(`正在后台启动鱼缸（端口 ${port}）…`);
}

async function cmdStatus(args) {
  const app = createApp();
  const state = await app.getState();
  if (hasFlag(args, '--json')) {
    console.log(JSON.stringify(state, null, 2));
    return;
  }
  console.log(`\n${state.paused ? '● 已打烊' : '● 营业中'}  ${state.statusLine}`);
  console.log(`  ${state.subLine}\n`);
  for (const p of state.plugins) {
    const mark = p.installed ? (p.enabled ? '●' : '○') : '·';
    console.log(`  ${mark} ${p.name.padEnd(8, ' ')}  ${p.statusText}`);
    if (p.detail) console.log(`      ${p.detail}`);
  }
  if (state.conflicts.length) {
    console.log('\n提醒：');
    for (const c of state.conflicts) console.log(`  [${c.level === 'warn' ? '!' : 'i'}] ${c.title} — ${c.detail}`);
  } else {
    console.log('\n提醒：无');
  }
  console.log('');
}

async function cmdPlugins() {
  const app = createApp();
  const state = await app.getState();
  for (const p of state.plugins) {
    console.log(`${p.id.padEnd(12)} ${p.name.padEnd(8)} ${p.installed ? (p.enabled ? 'on ' : 'off') : '-- '}  ${p.statusText}`);
  }
}

async function cmdRules(args) {
  const sub = args[0];
  const app = createApp();
  if (sub === 'show') {
    const id = args[1];
    if (id) {
      const rules = app.getPluginRules(id);
      if (!rules) {
        console.error(`没有 ${id} 的规则`);
        process.exitCode = 1;
        return;
      }
      console.log(JSON.stringify(rules, null, 2));
      return;
    }
    for (const p of (await app.getState()).plugins) {
      if (!p.capabilities?.rules) continue;
      console.log(`\n[${p.id}] ${p.name}`);
      for (const r of app.getPluginRules(p.id) || []) {
        console.log(`  ${r.key.padEnd(22)} ${JSON.stringify(r.value)}${r.risk ? '  ⚠ 高风险' : ''}`);
      }
    }
    return;
  }
  if (sub === 'set') {
    const id = args[1];
    const pairs = args.slice(2);
    if (!id || !pairs.length) {
      console.error('用法：rules set <id> key=value ...');
      process.exitCode = 1;
      return;
    }
    const patch = {};
    for (const pair of pairs) {
      const eq = pair.indexOf('=');
      if (eq === -1) {
        console.error(`忽略无法解析的参数：${pair}`);
        continue;
      }
      const key = pair.slice(0, eq);
      patch[key] = parseValue(key, pair.slice(eq + 1));
    }
    const res = await app.setPluginRules(id, patch);
    if (!res.ok) {
      console.error(`保存失败：${res.error}`);
      process.exitCode = 1;
    } else {
      console.log(`${res.note}${res.backup ? `（已备份到 ${res.backup}）` : ''}`);
    }
    return;
  }
  console.error('用法：rules show [id] | rules set <id> key=value ...');
  process.exitCode = 1;
}

async function cmdDiary(args) {
  const app = createApp();
  const date = flagValue(args, '--date');
  const all = await app.getDiary();
  const items = all.filter((item) => (date ? item.date === date : true));
  if (!items.length) {
    console.log(date ? `${date} 没有记录` : '还没有日记或日报');
    return;
  }
  for (const item of items) {
    console.log(`\n── ${item.date} · ${item.source} ──\n${item.body.slice(0, 1200)}${item.body.length > 1200 ? '\n…' : ''}`);
  }
}

async function cmdSearch(args) {
  const q = args.join(' ').trim();
  if (!q) {
    console.error('用法：search <关键词>');
    process.exitCode = 1;
    return;
  }
  const app = createApp();
  const results = await app.search(q);
  if (!results.length) {
    console.log('没有找到相关记忆');
    return;
  }
  for (const r of results) {
    console.log(`- [${r.source}] ${r.title}${r.date ? ` (${String(r.date).slice(0, 10)})` : ''}\n  ${r.snippet}`);
  }
}

async function cmdTask(args) {
  const app = createApp();
  const sub = args[0];
  if (sub === 'add') {
    const title = args[1];
    const dueAt = flagValue(args, '--due');
    const res = app.addTask({ title, dueAt, source: 'cli' });
    if (!res.ok) {
      console.error(res.error);
      process.exitCode = 1;
      return;
    }
    console.log(`已记下：${res.task.title}${res.task.dueAt ? `（截止 ${res.task.dueAt}）` : ''}`);
    return;
  }
  if (sub === 'done') {
    const res = app.completeTask(args[1], 'cli');
    if (!res.ok) {
      console.error(res.error);
      process.exitCode = 1;
      return;
    }
    console.log(`已完成：${res.task.title}`);
    return;
  }
  if (sub === 'reopen') {
    const res = app.reopenTask(args[1], 'cli');
    if (!res.ok) {
      console.error(res.error);
      process.exitCode = 1;
      return;
    }
    console.log(`已恢复为待办：${res.task.title}`);
    return;
  }
  const state = await app.getState();
  if (!state.tasks.length) {
    console.log('没有待办');
    return;
  }
  for (const t of state.tasks) {
    console.log(
      `${t.status === 'done' ? '[x]' : '[ ]'} ${t.id}  ${t.title}${t.dueAt ? `  截止 ${t.dueAt}` : ''}${t.remindedAt ? '  已提醒' : ''}  (${t.source})`
    );
  }
}

async function cmdRemind() {
  const app = createApp();
  const reminder = createReminder({ app, notify: createQQNotifier({ app, dshHome: app.dshHome, dataDir: app.dataDir }) });
  const result = await reminder.checkOnce();
  if (result.paused) {
    console.log('已打烊，跳过提醒检查');
    return;
  }
  if (!result.reminded.length && !result.skipped.length && !result.failed.length) {
    console.log('没有到点的待办');
    return;
  }
  for (const t of result.reminded) console.log(`已提醒：${t.title}`);
  for (const t of result.skipped) console.log(`太久以前，跳过：${t.title}（${t.dueAt}）`);
  for (const f of result.failed) console.log(`提醒失败：${f.task.title} — ${f.error}`);
}

async function cmdAudit(args) {
  const app = createApp();
  const limit = Number(flagValue(args, '--limit', 20)) || 20;
  const rows = app.getAudit(limit);
  if (!rows.length) {
    console.log('还没有动作记录');
    return;
  }
  for (const r of rows) {
    console.log(`${r.ts.slice(0, 19).replace('T', ' ')}  ${r.ok === false ? '×' : '·'} ${r.action}  ${r.target || ''}  ${r.detail || ''}`);
  }
}

async function cmdDoctor() {
  const app = createApp();
  const state = await app.getState();
  const dshCmd = path.join(app.dshHome, 'bin', 'dsh.cmd');
  const checks = [
    ['Node 版本', process.version],
    ['DSH 目录', fs.existsSync(app.dshHome) ? app.dshHome : `未找到：${app.dshHome}`],
    ['DSH 启动器', fs.existsSync(dshCmd) ? dshCmd : '未找到（可选）'],
    ['bili-duty 配置', fs.existsSync(path.join(app.dshHome, 'bili-duty', 'config.json')) ? '已找到' : '未找到'],
    ['tieba-duty 配置', fs.existsSync(path.join(app.dshHome, 'tieba-duty', 'config.json')) ? '已找到' : '未找到'],
    ['whale 沙箱', fs.existsSync(path.join(app.dshHome, 'whale-life')) ? '已找到' : '未安装（可稍后接入）'],
    ['数据目录', app.dataDir],
    ['服务记录', fs.existsSync(path.join(app.dataDir, 'server.json')) ? '有' : '无（还没启动过面板）']
  ];
  console.log('\n鱼缸体检');
  for (const [label, value] of checks) console.log(`  ${label.padEnd(14, ' ')} ${value}`);
  console.log('\n插件状态');
  for (const p of state.plugins) console.log(`  ${p.name.padEnd(8, ' ')} ${p.installed ? (p.enabled ? '运行中' : '已停用') : '未安装'}  ${p.statusText}`);
  console.log(`\n项目目录：${PROJECT_ROOT}\n`);
}

async function main() {
  const [cmd = 'help', ...args] = process.argv.slice(2);
  switch (cmd) {
    case 'open':
      return cmdOpen();
    case 'serve':
      return cmdServe(args);
    case 'status':
      return cmdStatus(args);
    case 'pause': {
      const app = createApp();
      const res = await app.pause();
      console.log(res.state.statusLine);
      return;
    }
    case 'resume': {
      const app = createApp();
      const res = await app.resume();
      console.log(res.state.statusLine);
      return;
    }
    case 'plugins':
      return cmdPlugins();
    case 'plugin': {
      const [action, id] = args;
      if (!['enable', 'disable'].includes(action) || !id) {
        console.error('用法：plugin enable|disable <id>');
        process.exitCode = 1;
        return;
      }
      const app = createApp();
      const res = await app.togglePlugin(id, action === 'enable');
      if (!res.ok) {
        console.error(res.error || '操作失败');
        process.exitCode = 1;
      } else {
        console.log(res.note || '已更新');
      }
      return;
    }
    case 'rules':
      return cmdRules(args);
    case 'conflicts': {
      const app = createApp();
      const state = await app.getState();
      if (!state.conflicts.length) {
        console.log('没有发现冲突');
        return;
      }
      for (const c of state.conflicts) console.log(`[${c.level}] ${c.title} — ${c.detail}`);
      return;
    }
    case 'diary':
      return cmdDiary(args);
    case 'search':
      return cmdSearch(args);
    case 'task':
      return cmdTask(args);
    case 'remind':
      return cmdRemind();
    case 'audit':
      return cmdAudit(args);
    case 'doctor':
      return cmdDoctor();
    case 'help':
    case '--help':
    case '-h':
      printHelp();
      return;
    default:
      console.error(`未知命令：${cmd}\n`);
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
