import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_MAX_AGE_MS = 24 * 3600 * 1000;
const DEFAULT_RETRY_COOLDOWN_MS = 5 * 60 * 1000;
const DEFAULT_INTERVAL_MS = 15 * 1000;

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function readToken(dataDir, port) {
  try {
    const token = fs.readFileSync(path.join(dataDir, 'snowluma-onebot-token.txt'), 'utf8').trim();
    if (token) return token;
  } catch {}
  const snowDir = process.env.SNOWLUMA_HOME || 'D:/SnowLuma';
  let files = [];
  try {
    files = fs.readdirSync(path.join(snowDir, 'config')).filter((name) => /^onebot.*\.json$/.test(name));
  } catch {
    return '';
  }
  for (const name of files) {
    const cfg = readJsonSafe(path.join(snowDir, 'config', name));
    for (const server of cfg?.networks?.httpServers || []) {
      if (server?.enabled === false) continue;
      if (Number(server?.port) === port && server?.accessToken) return String(server.accessToken);
    }
  }
  return '';
}

function readOwnerUin(dshHome) {
  const cfg = readJsonSafe(path.join(dshHome, 'whale-channels', 'channels', 'qq.json'));
  const uin = cfg?.owner?.uin;
  return uin === undefined || uin === null || uin === '' ? null : uin;
}

// 通过本机 SnowLuma 的 OneBot HTTP 给主人发一条私聊消息
export function createQQNotifier({ app, dshHome, dataDir, fetchImpl = fetch }) {
  return async function notify(task) {
    const state = await app.getState();
    const port = Number(state?.qq?.onebotPort) || 3000;
    const owner = readOwnerUin(dshHome);
    if (owner === null) throw new Error('没有配置主人 QQ（~/.dsh/whale-channels/channels/qq.json 的 owner.uin）');
    const token = readToken(dataDir, port);
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetchImpl(`http://127.0.0.1:${port}/send_private_msg`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        user_id: owner,
        message: [{ type: 'text', data: { text: `⏰ 待办到点：${task.title}` } }]
      }),
      signal: AbortSignal.timeout(5000)
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`OneBot 返回 HTTP ${res.status}`);
    if (body && (body.status === 'failed' || (typeof body.retcode === 'number' && body.retcode !== 0))) {
      throw new Error(`OneBot 发送失败（retcode ${body.retcode ?? '?'}）`);
    }
    return body;
  };
}

// 读 hub.db 里到点的待办，经 notify 提醒；只标记 reminded_at，绝不自动完成
export function createReminder({
  app,
  notify,
  now = () => Date.now(),
  maxAgeMs = DEFAULT_MAX_AGE_MS,
  retryCooldownMs = DEFAULT_RETRY_COOLDOWN_MS,
  intervalMs = DEFAULT_INTERVAL_MS
}) {
  const failedAt = new Map();
  let running = false;
  let timer = null;

  async function checkOnce() {
    if (running) return { busy: true, paused: false, reminded: [], skipped: [], failed: [] };
    running = true;
    try {
      const state = await app.getState();
      if (state.paused) return { busy: false, paused: true, reminded: [], skipped: [], failed: [] };
      const nowMs = now();
      const candidates = app.hub
        .listTasks()
        .filter((t) => t.status === 'open' && t.dueAt && !t.remindedAt)
        .reverse(); // 先记的先提醒
      const reminded = [];
      const skipped = [];
      const failed = [];
      for (const task of candidates) {
        const dueMs = new Date(task.dueAt).getTime();
        if (!Number.isFinite(dueMs) || dueMs > nowMs) continue;
        if (nowMs - dueMs > maxAgeMs) {
          // 太久以前（比如电脑关了几天）就不补发了，避免开机被旧提醒轰炸
          if (app.hub.markReminded(task.id)) {
            app.audit.log({ actor: 'scheduler', action: 'task.remind.skip', target: task.id, detail: task.title, ok: true });
          }
          skipped.push(task);
          continue;
        }
        const lastFail = failedAt.get(task.id) || 0;
        if (nowMs - lastFail < retryCooldownMs) continue;
        try {
          await notify(task);
          app.hub.markReminded(task.id);
          app.audit.log({ actor: 'scheduler', action: 'task.remind', target: task.id, detail: task.title, ok: true });
          failedAt.delete(task.id);
          reminded.push(task);
        } catch (error) {
          failedAt.set(task.id, nowMs);
          app.audit.log({ actor: 'scheduler', action: 'task.remind', target: task.id, detail: `失败：${error.message}`, ok: false });
          failed.push({ task, error: error.message });
        }
      }
      return { busy: false, paused: false, reminded, skipped, failed };
    } finally {
      running = false;
    }
  }

  function start({ immediate = true } = {}) {
    if (timer) return stop;
    if (immediate) checkOnce().catch(() => {});
    timer = setInterval(() => {
      checkOnce().catch(() => {});
    }, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    return stop;
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { checkOnce, start, stop, intervalMs };
}
