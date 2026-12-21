#!/usr/bin/env node
// 鱼缸 Web 面板无头浏览器冒烟测试（零 npm 依赖，Node 22）
//
// 运行方式：
//   node scripts/ui-smoke.mjs
//
// 说明：
//   - 使用 test/helpers.mjs 的 makeFixture() 在系统临时目录生成夹具，不读写真实 ~/.dsh 或 D:/SnowLuma
//   - 启动本地服务后，用本机 Edge 无头模式 + CDP（全局 WebSocket）驱动页面
//   - 每步输出 PASS/FAIL，任一步失败退出码为 1；结束时清理浏览器进程、服务和临时目录
//   - 可选截图写入系统临时目录并打印路径，不写入项目目录

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/core/app.js';
import { listen } from '../src/core/server.js';
import { makeFixture } from '../test/helpers.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const EDGE_CANDIDATES = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function randomPort() {
  return 40000 + Math.floor(Math.random() * 20000);
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

async function waitFor(label, fn, { timeout = 15000, interval = 150 } = {}) {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`等待超时（${label}）${lastError ? `：${lastError.message}` : ''}`);
}

function findEdge() {
  for (const candidate of EDGE_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('未找到 Microsoft Edge，检查过：' + EDGE_CANDIDATES.join('、'));
}

async function launchEdge(edgePath, debugPort, userDataDir) {
  const child = spawn(
    edgePath,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${userDataDir}`,
      'about:blank'
    ],
    { stdio: 'ignore', windowsHide: true }
  );
  let exited = false;
  child.once('exit', () => {
    exited = true;
  });

  await waitFor(
    'Edge CDP 端口就绪',
    async () => {
      if (exited) throw new Error('Edge 进程提前退出');
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
      return res.ok;
    },
    { timeout: 25000, interval: 200 }
  );

  return child;
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8'));
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        clearTimeout(timer);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message || 'CDP 错误'}${msg.error.data ? `：${msg.error.data}` : ''}`));
        else resolve(msg.result);
      }
    });
    ws.addEventListener('close', () => {
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(new Error('CDP WebSocket 已关闭'));
      }
      this.pending.clear();
    });
  }

  static connect(wsUrl) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {}
        reject(new Error('连接 CDP WebSocket 超时'));
      }, 10000);
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve(new Cdp(ws));
        },
        { once: true }
      );
      ws.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          reject(new Error('连接 CDP WebSocket 失败'));
        },
        { once: true }
      );
    });
  }

  send(method, params = {}, { timeout = 15000 } = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 命令超时：${method}`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async eval(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (result.exceptionDetails) {
      const desc = result.exceptionDetails.exception?.description || result.exceptionDetails.text || '页面脚本异常';
      throw new Error(desc);
    }
    return result.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function openTarget(debugPort) {
  const res = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent('about:blank')}`, {
    method: 'PUT'
  });
  if (!res.ok) throw new Error(`创建页面目标失败：HTTP ${res.status}`);
  const info = await res.json();
  if (!info.webSocketDebuggerUrl) throw new Error('CDP 目标缺少 webSocketDebuggerUrl');
  return info.webSocketDebuggerUrl;
}

async function navigate(cdp, url) {
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Page.navigate', { url });
  await waitFor(
    '页面加载完成',
    async () => {
      try {
        const state = await cdp.eval(`(() => {
          if (document.readyState !== 'complete') return false;
          const line = document.querySelector('#statusLine');
          if (!line) return false;
          const text = line.textContent.trim();
          return !!text && text !== '正在读取…';
        })()`);
        return state === true;
      } catch {
        return false;
      }
    },
    { timeout: 20000 }
  );
}

async function main() {
  const results = [];
  let currentStep = '';
  const step = async (name, fn) => {
    currentStep = name;
    const started = Date.now();
    try {
      const detail = await fn();
      const ms = Date.now() - started;
      results.push({ name, ok: true });
      console.log(`PASS  ${name}${detail ? ` —— ${detail}` : ''} (${ms}ms)`);
    } catch (error) {
      const ms = Date.now() - started;
      results.push({ name, ok: false, error: error.message });
      console.log(`FAIL  ${name} —— ${error.message} (${ms}ms)`);
      throw error;
    }
  };

  let fixture = null;
  let server = null;
  let edgeChild = null;
  let cdp = null;
  let edgeProfileDir = null;
  let browserClosed = false;
  let screenshotPath = null;

  try {
    fixture = makeFixture({ tiebaAutoReply: true, tiebaAutoRun: true });
    const app = createApp({
      dshHome: fixture.dshHome,
      dataDir: fixture.dataDir,
      probe: async () => false,
      snowlumaDir: false
    });
    const { server: httpServer, url } = await listen(app, { port: randomPort(), dataDir: fixture.dataDir });
    server = httpServer;

    const edgePath = findEdge();
    const debugPort = randomPort();
    edgeProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yugang-edge-profile-'));
    edgeChild = await launchEdge(edgePath, debugPort, edgeProfileDir);

    const wsUrl = await openTarget(debugPort);
    cdp = await Cdp.connect(wsUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    const biliConfigFile = path.join(fixture.dshHome, 'bili-duty', 'config.json');
    const tiebaConfigFile = path.join(fixture.dshHome, 'tieba-duty', 'config.json');
    const TASK_TITLE = '冒烟测试待办';

    await step('a. 首页加载并显示状态行', async () => {
      await navigate(cdp, `${url}/`);
      const text = await cdp.eval(`document.querySelector('#statusLine').textContent.trim()`);
      assert(text.length > 0, '#statusLine 为空');
      assert(text.includes('B 站') || text.includes('whale'), `状态行不含 B 站/whale：${text}`);
      return `statusLine = ${text}`;
    });

    await step('b. 总闸打烊与恢复，夹具配置同步', async () => {
      const clickPower = `document.querySelector('#powerBtn').click(); true`;
      await cdp.eval(clickPower);
      await waitFor('状态变为已打烊', async () => {
        const t = await cdp.eval(`document.querySelector('#powerPillText').textContent.trim()`);
        return t === '已打烊';
      });

      const biliPaused = readJsonFile(biliConfigFile);
      const tiebaPaused = readJsonFile(tiebaConfigFile);
      assert(biliPaused.enabled === false, `打烊后 bili enabled 应为 false，实际 ${biliPaused.enabled}`);
      assert(tiebaPaused.autoReply === false, `打烊后 tieba autoReply 应为 false，实际 ${tiebaPaused.autoReply}`);
      assert(tiebaPaused.autoRun === false, `打烊后 tieba autoRun 应为 false，实际 ${tiebaPaused.autoRun}`);

      await waitFor('打烊后按钮恢复可点', async () => {
        return (await cdp.eval(`document.querySelector('#powerBtn').disabled === false`)) === true;
      });
      await cdp.eval(clickPower);
      await waitFor('状态恢复营业中', async () => {
        const t = await cdp.eval(`document.querySelector('#powerPillText').textContent.trim()`);
        return t === '营业中';
      });

      const biliResumed = readJsonFile(biliConfigFile);
      const tiebaResumed = readJsonFile(tiebaConfigFile);
      assert(biliResumed.enabled === true, `恢复后 bili enabled 应为 true，实际 ${biliResumed.enabled}`);
      assert(tiebaResumed.autoReply === true, `恢复后 tieba autoReply 应为 true，实际 ${tiebaResumed.autoReply}`);
      assert(tiebaResumed.autoRun === true, `恢复后 tieba autoRun 应为 true，实际 ${tiebaResumed.autoRun}`);
      return '打烊/恢复配置一致';
    });

    await step('c. 修改 bili-duty 规则 max_items_per_run = 3', async () => {
      const opened = await cdp.eval(`(() => {
        const btn = document.querySelector('.plugin-rules');
        if (!btn) return false;
        const plugin = btn.closest('.plugin');
        if (!plugin || plugin.dataset.id !== 'bili-duty') return false;
        btn.click();
        return true;
      })()`);
      assert(opened, '未找到 bili-duty 的 .plugin-rules 按钮');
      await waitFor('规则弹窗打开', async () => {
        return (await cdp.eval(`document.querySelector('#rulesDialog').hasAttribute('open')`)) === true;
      });
      await waitFor('规则字段渲染完成', async () => {
        return (
          (await cdp.eval(
            `!!document.querySelector('#rulesFields .field[data-key="max_items_per_run"] input[data-role="value"]')`
          )) === true
        );
      });
      const changed = await cdp.eval(`(() => {
        const input = document.querySelector('#rulesFields .field[data-key="max_items_per_run"] input[data-role="value"]');
        if (!input) return false;
        input.value = '3';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`);
      assert(changed, '未能设置 max_items_per_run 输入框');
      await cdp.eval(`document.querySelector('#rulesForm').requestSubmit(); true`);
      await waitFor('规则弹窗关闭', async () => {
        return (await cdp.eval(`document.querySelector('#rulesDialog').hasAttribute('open')`)) === false;
      });
      const bili = readJsonFile(biliConfigFile);
      assert(bili.max_items_per_run === 3, `bili max_items_per_run 应为 3，实际 ${bili.max_items_per_run}`);
      return `max_items_per_run = ${bili.max_items_per_run}`;
    });

    await step('d. 新增待办并标记完成', async () => {
      await cdp.eval(`(() => {
        const input = document.querySelector('#taskInput');
        input.value = ${JSON.stringify(TASK_TITLE)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#taskForm').requestSubmit();
        return true;
      })()`);
      await waitFor('待办出现在列表', async () => {
        const text = await cdp.eval(`document.querySelector('#tasks').textContent`);
        return typeof text === 'string' && text.includes(TASK_TITLE);
      });
      const clicked = await cdp.eval(`(() => {
        const items = [...document.querySelectorAll('#tasks .task')];
        const item = items.find((el) => el.textContent.includes(${JSON.stringify(TASK_TITLE)}));
        if (!item) return false;
        const check = item.querySelector('.check');
        if (!check) return false;
        check.click();
        return true;
      })()`);
      assert(clicked, '未找到待办的 .check 按钮');
      await waitFor('待办出现 .task.done', async () => {
        return (
          (await cdp.eval(`(() => {
            const item = [...document.querySelectorAll('#tasks .task.done')].find((el) =>
              el.textContent.includes(${JSON.stringify(TASK_TITLE)})
            );
            return !!item;
          })()`)) === true
        );
      });
      return '待办新增并完成';
    });

    await step('e. 搜索待办并出现结果', async () => {
      await cdp.eval(`(() => {
        const input = document.querySelector('#searchInput');
        input.value = ${JSON.stringify(TASK_TITLE)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#searchForm').requestSubmit();
        return true;
      })()`);
      await waitFor('搜索结果出现', async () => {
        return (
          (await cdp.eval(`(() => {
            const box = document.querySelector('#searchResults');
            if (!box) return false;
            const results = box.querySelectorAll('.result');
            if (!results.length) return false;
            return [...results].some((el) => el.textContent.includes(${JSON.stringify(TASK_TITLE)}));
          })()`)) === true
        );
      });
      const count = await cdp.eval(`document.querySelectorAll('#searchResults .result').length`);
      return `结果数 = ${count}`;
    });

    await step('f. 390px 移动端视口无横向溢出', async () => {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 1400,
        deviceScaleFactor: 1,
        mobile: true
      });
      await cdp.send('Page.reload', { ignoreCache: true });
      await waitFor(
        '移动端刷新后页面就绪',
        async () => {
          try {
            return (
              (await cdp.eval(`(() => {
                if (document.readyState !== 'complete') return false;
                const line = document.querySelector('#statusLine');
                if (!line) return false;
                const text = line.textContent.trim();
                return !!text && text !== '正在读取…';
              })()`)) === true
            );
          } catch {
            return false;
          }
        },
        { timeout: 20000 }
      );
      await sleep(300);
      const metrics = await cdp.eval(`({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      })`);
      assert(
        metrics.scrollWidth <= metrics.innerWidth + 1,
        `横向溢出：scrollWidth=${metrics.scrollWidth}, innerWidth=${metrics.innerWidth}`
      );
      return `scrollWidth=${metrics.scrollWidth}, innerWidth=${metrics.innerWidth}`;
    });

    // g. 可选截图到系统临时目录（不写入项目目录）
    try {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, { timeout: 20000 });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      screenshotPath = path.join(os.tmpdir(), `yugang-ui-smoke-${stamp}.png`);
      fs.writeFileSync(screenshotPath, Buffer.from(shot.data, 'base64'));
      console.log(`PASS  g. 截图已保存 —— ${screenshotPath}`);
    } catch (error) {
      console.log(`WARN  g. 截图失败（不影响冒烟结果）—— ${error.message}`);
    }
  } catch (error) {
    if (!results.length || results[results.length - 1].ok) {
      console.log(`FAIL  ${currentStep || '初始化'} —— ${error.message}`);
    }
    process.exitCode = 1;
  } finally {
    if (cdp) {
      try {
        await cdp.send('Browser.close', {}, { timeout: 3000 });
        browserClosed = true;
      } catch {}
      cdp.close();
    }
    if (edgeChild && !browserClosed) {
      try {
        edgeChild.kill();
      } catch {}
    }
    if (edgeChild && edgeChild.exitCode === null) {
      try {
        execFileSync('taskkill', ['/pid', String(edgeChild.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 });
      } catch {}
      await sleep(200);
    }
    if (server) {
      try {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(() => resolve()));
      } catch {}
    }
    if (fixture) {
      try {
        fixture.cleanup();
      } catch {}
    }
    if (edgeProfileDir) {
      for (let i = 0; i < 5; i++) {
        try {
          fs.rmSync(edgeProfileDir, { recursive: true, force: true });
          if (!fs.existsSync(edgeProfileDir)) break;
        } catch {}
        await sleep(300);
      }
    }
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n总结：${results.length - failed.length}/${results.length} 步通过`);
  if (screenshotPath && fs.existsSync(screenshotPath)) console.log(`截图：${screenshotPath}`);
  if (failed.length) {
    for (const f of failed) console.log(`  - ${f.name}: ${f.error}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`FAIL  脚本异常 —— ${error.stack || error.message}`);
  process.exitCode = 1;
});
