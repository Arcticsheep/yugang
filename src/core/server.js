import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { WEB_DIR } from './paths.js';
import { writeJson } from './store.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8'
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  });
  res.end(body);
}

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw httpError(400, 'URL 编码不合法');
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > 1_000_000) {
        tooLarge = true;
        reject(httpError(413, '请求体过大'));
        return;
      }
      raw += chunk;
    });
    req.on('end', () => {
      if (tooLarge) return;
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(httpError(400, 'JSON 格式不对'));
      }
    });
    req.on('error', reject);
  });
}

function checkWriteRequest(req) {
  const contentType = String(req.headers['content-type'] || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (contentType !== 'application/json') {
    throw httpError(415, '写操作需要 Content-Type: application/json');
  }
  const origin = req.headers.origin;
  if (origin) {
    let originHost = '';
    try {
      originHost = new URL(origin).host;
    } catch {
      throw httpError(403, 'Origin 不合法');
    }
    if (originHost !== req.headers.host) throw httpError(403, '不接受跨站请求');
  }
}

async function handleApi(req, res, url, app) {
  const method = req.method || 'GET';
  const parts = url.pathname.split('/').filter(Boolean);
  if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) checkWriteRequest(req);

  if (method === 'GET' && url.pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, name: 'yugang', now: new Date().toISOString() });
  }

  if (method === 'GET' && url.pathname === '/api/state') {
    return sendJson(res, 200, await app.getState());
  }

  if (method === 'POST' && url.pathname === '/api/power') {
    const body = await readBody(req);
    if (body.action === 'pause') return sendJson(res, 200, await app.pause());
    if (body.action === 'resume') {
      const result = await app.resume();
      return sendJson(res, result.ok === false ? 409 : 200, result);
    }
    return sendJson(res, 400, { error: 'action 只能是 pause 或 resume' });
  }

  if (method === 'POST' && parts[1] === 'plugins' && parts[3] === 'toggle') {
    const id = safeDecode(parts[2]);
    const body = await readBody(req);
    const result = await app.togglePlugin(id, !!body.enabled);
    return sendJson(res, result.ok ? 200 : 400, result);
  }

  if (parts[1] === 'plugins' && parts[3] === 'rules') {
    const id = safeDecode(parts[2]);
    if (method === 'GET') {
      const rules = app.getPluginRules(id);
      if (!rules) return sendJson(res, 404, { error: '没有这个插件，或它不支持规则编辑' });
      return sendJson(res, 200, { rules });
    }
    if (method === 'PATCH' || method === 'POST') {
      const body = await readBody(req);
      const result = await app.setPluginRules(id, body.patch || body || {});
      return sendJson(res, result.ok ? 200 : 400, result);
    }
  }

  if (method === 'POST' && url.pathname === '/api/rules') {
    const body = await readBody(req);
    const result = await app.setGlobalRules(body.patch || body || {});
    return sendJson(res, result.ok ? 200 : result.paused ? 409 : 400, result);
  }

  if (method === 'GET' && url.pathname === '/api/search') {
    const q = url.searchParams.get('q') || '';
    return sendJson(res, 200, { results: await app.search(q) });
  }

  if (method === 'POST' && url.pathname === '/api/tasks') {
    const body = await readBody(req);
    const result = app.addTask({ title: body.title, dueAt: body.dueAt, source: 'console' });
    return sendJson(res, result.ok ? 200 : 400, result);
  }

  if (method === 'POST' && parts[1] === 'tasks' && parts[3] === 'done') {
    const result = app.completeTask(safeDecode(parts[2]), 'console');
    return sendJson(res, result.ok ? 200 : 404, result);
  }

  if (method === 'POST' && parts[1] === 'tasks' && parts[3] === 'reopen') {
    const result = app.reopenTask(safeDecode(parts[2]), 'console');
    return sendJson(res, result.ok ? 200 : 404, result);
  }

  if (method === 'GET' && url.pathname === '/api/audit') {
    const limit = Number(url.searchParams.get('limit')) || 30;
    return sendJson(res, 200, { audit: app.getAudit(limit) });
  }

  return sendJson(res, 404, { error: 'not found' });
}

function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  } catch {
    return sendJson(res, 400, { error: 'URL 编码不合法' });
  }
  const file = path.resolve(WEB_DIR, rel);
  const root = WEB_DIR.endsWith(path.sep) ? WEB_DIR : WEB_DIR + path.sep;
  if (!file.startsWith(root)) {
    return sendJson(res, 403, { error: 'forbidden' });
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const ext = path.extname(file);
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': 'no-store'
    });
    res.end(data);
  });
}

function hostAllowed(req) {
  const host = String(req.headers.host || '').toLowerCase();
  if (!host) return false;
  const name = host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.split(':')[0];
  return ['127.0.0.1', 'localhost', '::1'].includes(name);
}

export function createServer({ app }) {
  return http.createServer(async (req, res) => {
    try {
      if (!hostAllowed(req)) {
        return sendJson(res, 403, { error: '只接受本机访问' });
      }
      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      if (url.pathname.startsWith('/api/')) {
        return await handleApi(req, res, url, app);
      }
      return serveStatic(req, res, url.pathname);
    } catch (error) {
      if (res.headersSent) {
        res.end();
        return;
      }
      sendJson(res, error.status || 500, { error: error.message || '服务器内部错误' });
    }
  });
}

export async function listen(app, { port = 4318, host = '127.0.0.1', dataDir } = {}) {
  let lastError = null;
  for (let p = port; p < port + 12; p++) {
    const server = createServer({ app });
    try {
      await new Promise((resolve, reject) => {
        const onError = (err) => {
          server.off('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          server.off('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(p, host);
      });
      const url = `http://${host}:${p}`;
      if (dataDir) {
        writeJson(path.join(dataDir, 'server.json'), {
          pid: process.pid,
          port: p,
          host,
          url,
          startedAt: new Date().toISOString()
        });
      }
      return { server, port: p, url };
    } catch (error) {
      lastError = error;
      try {
        server.close();
      } catch {}
      if (error.code !== 'EADDRINUSE') throw error;
    }
  }
  throw lastError || new Error('没有可用端口');
}
