import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../src/core/app.js';
import { listen } from '../src/core/server.js';
import { makeFixture } from './helpers.mjs';

test('HTTP 接口与静态页', async () => {
  const fixture = makeFixture();
  const app = createApp({ dshHome: fixture.dshHome, dataDir: fixture.dataDir, probe: async () => false, snowlumaDir: false });
  const port = 45000 + Math.floor(Math.random() * 1000);
  const { server, url } = await listen(app, { port, dataDir: fixture.dataDir });

  try {
    const home = await fetch(`${url}/`);
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.match(html, /鱼缸/);

    const stateRes = await fetch(`${url}/api/state`);
    assert.equal(stateRes.status, 200);
    const state = await stateRes.json();
    assert.equal(state.paused, false);
    assert.ok(Array.isArray(state.plugins));

    const taskRes = await fetch(`${url}/api/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '测试待办', dueAt: null })
    });
    assert.equal(taskRes.status, 200);
    const task = await taskRes.json();
    assert.equal(task.ok, true);

    const searchRes = await fetch(`${url}/api/search?q=${encodeURIComponent('测试待办')}`);
    const search = await searchRes.json();
    assert.ok(search.results.some((r) => r.title === '测试待办'));

    const rulesRes = await fetch(`${url}/api/plugins/bili-duty/rules`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ patch: { max_items_per_run: 3 } })
    });
    assert.equal(rulesRes.status, 200);

    const pauseRes = await fetch(`${url}/api/power`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'pause' })
    });
    const paused = await pauseRes.json();
    assert.equal(paused.state.paused, true);

    const resumeRes = await fetch(`${url}/api/power`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'resume' })
    });
    const resumed = await resumeRes.json();
    assert.equal(resumed.state.paused, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fixture.cleanup();
  }
});

test('写接口拒绝非 JSON 与跨站来源，坏 URL / 坏 JSON / 过大请求体有正确状态码', async () => {
  const fixture = makeFixture();
  const app = createApp({ dshHome: fixture.dshHome, dataDir: fixture.dataDir, probe: async () => false, snowlumaDir: false });
  const port = 46000 + Math.floor(Math.random() * 1000);
  const { server, url } = await listen(app, { port, dataDir: fixture.dataDir });

  try {
    const textPlain = await fetch(`${url}/api/power`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ action: 'pause' })
    });
    assert.equal(textPlain.status, 415);

    const cross = await fetch(`${url}/api/power`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://evil.example' },
      body: JSON.stringify({ action: 'pause' })
    });
    assert.equal(cross.status, 403);

    const badUri = await fetch(`${url}/%E0%A4%A`);
    assert.equal(badUri.status, 400);

    const badJson = await fetch(`${url}/api/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{oops'
    });
    assert.equal(badJson.status, 400);

    const tooLarge = await fetch(`${url}/api/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'x'.repeat(1_100_000) })
    });
    assert.equal(tooLarge.status, 413);

    const state = await app.getState();
    assert.equal(state.paused, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fixture.cleanup();
  }
});

test('待办接口：添加后完成、再恢复为待办，审计动作对应 console', async () => {
  const fixture = makeFixture();
  const app = createApp({ dshHome: fixture.dshHome, dataDir: fixture.dataDir, probe: async () => false, snowlumaDir: false });
  const port = 47000 + Math.floor(Math.random() * 1000);
  const { server, url } = await listen(app, { port, dataDir: fixture.dataDir });
  const post = (pathname) =>
    fetch(`${url}${pathname}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });

  try {
    const added = await (
      await fetch(`${url}/api/tasks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: '恢复测试' })
      })
    ).json();
    assert.equal(added.ok, true);
    assert.equal(added.task.source, 'console');
    const id = added.task.id;

    const done = await (await post(`/api/tasks/${id}/done`)).json();
    assert.equal(done.task.status, 'done');
    assert.equal((await post(`/api/tasks/${id}/done`)).status, 404);

    const reopened = await (await post(`/api/tasks/${id}/reopen`)).json();
    assert.equal(reopened.task.status, 'open');
    assert.equal(reopened.task.doneAt, null);
    assert.equal((await post(`/api/tasks/${id}/reopen`)).status, 404);

    const state = await app.getState();
    const task = state.tasks.find((t) => t.id === id);
    assert.equal(task.status, 'open');
    const audit = app.getAudit(10).map((r) => `${r.actor}:${r.action}`);
    assert.ok(audit.includes('console:task.add'));
    assert.ok(audit.includes('console:task.done'));
    assert.ok(audit.includes('console:task.reopen'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fixture.cleanup();
  }
});
