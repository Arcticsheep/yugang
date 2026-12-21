import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const ID = 'qq';

function defaultProbe(port, timeout = 250) {
  return new Promise((resolve) => {
    let done = false;
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const finish = (ok) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function findSnowLumaDir({ state, snowlumaDir }) {
  if (snowlumaDir === false || process.env.YUGANG_DISABLE_SNOWLUMA === '1') return null;
  const candidates = [];
  if (typeof snowlumaDir === 'string' && snowlumaDir) candidates.push(snowlumaDir);
  if (state?.qq?.snowlumaDir) candidates.push(state.qq.snowlumaDir);
  if (process.env.SNOWLUMA_HOME) candidates.push(process.env.SNOWLUMA_HOME);
  candidates.push(
    'D:/SnowLuma',
    path.join(os.homedir(), 'SnowLuma'),
    path.join(os.homedir(), 'Desktop', 'SnowLuma')
  );
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'config')) || fs.existsSync(path.join(dir, 'index.mjs'))) return dir;
    } catch {
      // 忽略无权限路径
    }
  }
  return null;
}

function readSnowLuma(dir) {
  const configDir = path.join(dir, 'config');
  const runtime = readJsonSafe(path.join(configDir, 'runtime.json')) || {};
  let files = [];
  try {
    files = fs.readdirSync(configDir).filter((name) => /^onebot.*\.json$/.test(name));
  } catch {
    files = [];
  }

  const httpPorts = new Set();
  const wsClients = new Set();

  for (const name of files) {
    const cfg = readJsonSafe(path.join(configDir, name));
    const networks = cfg?.networks || {};
    for (const server of networks.httpServers || []) {
      if (!server || server.enabled === false) continue;
      if (server.port) httpPorts.add(Number(server.port));
      else if (server.url) {
        try {
          const u = new URL(server.url);
          if (u.port) httpPorts.add(Number(u.port));
        } catch {}
      }
    }
    for (const client of networks.wsClients || []) {
      if (client && client.enabled !== false && client.url) wsClients.add(client.url);
    }
  }

  return {
    dir,
    webuiPort: runtime.webuiPort ? Number(runtime.webuiPort) : null,
    httpPorts: [...httpPorts].filter((n) => Number.isFinite(n) && n > 0),
    wsClients: [...wsClients],
    files
  };
}

export function createQQAdapter({ dshHome, getState, probe = defaultProbe, snowlumaDir }) {
  const channelConfig = path.join(dshHome, 'whale-channels', 'channels', 'qq.json');

  return {
    id: ID,
    name: 'QQ 入口',
    kind: 'channel',
    toggleable: false,
    description: '本机 SnowLuma 的 OneBot 通道；当前它也可以作为 qq-whale 的上游',

    async status() {
      const state = getState();
      const snowDir = findSnowLumaDir({ state, snowlumaDir });
      const snow = snowDir ? readSnowLuma(snowDir) : null;
      const fallbackPort = Number(state?.qq?.onebotPort) || 3000;
      const hasChannel = fs.existsSync(channelConfig);

      let listeningPort = null;
      for (const port of snow?.httpPorts || []) {
        if (await probe(port)) {
          listeningPort = port;
          break;
        }
      }
      if (listeningPort === null && !(snow && snow.httpPorts.length) && (await probe(fallbackPort))) {
        listeningPort = fallbackPort;
      }

      const channelCfg = readJsonSafe(channelConfig);
      const channelIndex = readJsonSafe(path.join(dshHome, 'whale-channels', 'index.json'));
      const qqWhaleEnabled = channelIndex?.channels?.qq?.enabled === true;
      const qqWhaleText = channelCfg
        ? qqWhaleEnabled
          ? '已启用'
          : '已配置（未启用）'
        : '未配置';

      if (listeningPort !== null) {
        return {
          id: ID,
          name: this.name,
          kind: this.kind,
          installed: true,
          enabled: true,
          state: 'running',
          statusText: `OneBot HTTP 已连通（:${listeningPort}）`,
          detail: snow ? `SnowLuma · ${snow.dir}` : 'OneBot 11 桥在跑',
          lastActivity: null,
          metrics: [
            { label: '端口', value: String(listeningPort) },
            { label: '方式', value: 'OneBot HTTP' },
            { label: 'qq-whale', value: qqWhaleText }
          ],
          capabilities: { toggle: false, rules: false },
          facts: {
            port: listeningPort,
            listening: true,
            snowluma: !!snow,
            webuiPort: snow?.webuiPort || null,
            qqWhaleConfigured: !!channelCfg,
            qqWhaleEnabled
          }
        };
      }

      if (snow) {
        const webui = snow.webuiPort ? `WebUI :${snow.webuiPort}` : 'WebUI 端口未知';
        if (snow.httpPorts.length) {
          return {
            id: ID,
            name: this.name,
            kind: this.kind,
            installed: true,
            enabled: false,
            state: 'idle',
            statusText: `OneBot HTTP 已配置（:${snow.httpPorts.join(',')}，未监听）`,
            detail: `SnowLuma 在 ${snow.dir}；等它启动后这里会亮，qq-whale 可直接指到这个端口`,
            lastActivity: null,
            metrics: [
              { label: '端口', value: snow.httpPorts.join(', ') },
              { label: '方式', value: 'OneBot HTTP' },
              { label: 'WebUI', value: snow.webuiPort ? `:${snow.webuiPort}` : '未知' }
            ],
            capabilities: { toggle: false, rules: false },
            facts: { port: snow.httpPorts[0], listening: false, snowluma: true, webuiPort: snow.webuiPort }
          };
        }
        if (snow.wsClients.length) {
          return {
            id: ID,
            name: this.name,
            kind: this.kind,
            installed: true,
            enabled: false,
            state: 'idle',
            statusText: 'SnowLuma 以 WS 客户端连 AstrBot',
            detail: `OneBot WS → ${snow.wsClients.join(' / ')}。没有 HTTP 服务端，DSH 的 qq-whale 暂时连不上；要接的话在 SnowLuma 里加一个 OneBot HTTP 服务端。`,
            lastActivity: null,
            metrics: [
              { label: 'WebUI', value: snow.webuiPort ? `:${snow.webuiPort}` : '未知' },
              { label: '方式', value: 'WS 客户端' }
            ],
            capabilities: { toggle: false, rules: false },
            facts: { port: fallbackPort, listening: false, snowluma: true, webuiPort: snow.webuiPort, wsClients: snow.wsClients }
          };
        }
        return {
          id: ID,
          name: this.name,
          kind: this.kind,
          installed: true,
          enabled: false,
          state: 'idle',
          statusText: 'SnowLuma 已安装，未配置 OneBot 网络',
          detail: `${snow.dir}；${webui}`,
          lastActivity: null,
          metrics: [{ label: 'WebUI', value: snow.webuiPort ? `:${snow.webuiPort}` : '未知' }],
          capabilities: { toggle: false, rules: false },
          facts: { port: fallbackPort, listening: false, snowluma: true, webuiPort: snow.webuiPort }
        };
      }

      return {
        id: ID,
        name: this.name,
        kind: this.kind,
        installed: hasChannel,
        enabled: false,
        state: 'missing',
        statusText: `未检测到 SnowLuma（:${fallbackPort}）`,
        detail: '没有找到 SnowLuma 目录；可在 data/state.json 的 qq.snowlumaDir 指定，或改 qq.onebotPort',
        lastActivity: null,
        metrics: [
          { label: '端口', value: String(fallbackPort) },
          { label: '状态', value: '未监听' }
        ],
        capabilities: { toggle: false, rules: false },
        facts: { port: fallbackPort, listening: false, snowluma: false }
      };
    }
  };
}
