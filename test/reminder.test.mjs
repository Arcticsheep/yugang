import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/core/app.js';
import { createQQNotifier, createReminder } from '../src/core/reminder.js';
import { makeFixture } from './helpers.mjs';

const noProbe = async () => false;

function makeApp(fixture) {
  return createApp({ dshHome: fixture.dshHome, dataDir: fixture.dataDir, probe: noProbe, snowlumaDir: false });
}

test('待办记录来源：mcp 添加/完成与恢复都会写进任务和审计', async () => {
  const fixture = makeFixture();
  try {
    const app = makeApp(fixture);
    const added = app.addTask({ title: '交电费', dueAt: '2026-12-20T09:00', source: 'mcp' });
    assert.equal(added.ok, true);
    assert.equal(added.task.source, 'mcp');

    const done = app.completeTask(added.task.id, 'mcp');
    assert.equal(done.ok, true);
    assert.equal(done.task.status, 'done');
    assert.equal(app.completeTask(added.task.id, 'mcp').ok, false);

    const reopened = app.reopenTask(added.task.id, 'console');
    assert.equal(reopened.ok, true);
    assert.equal(reopened.task.status, 'open');
    assert.equal(reopened.task.doneAt, null);
    assert.equal(reopened.task.remindedAt, null);

    const audit = app.getAudit(10);
    const actions = audit.map((r) => `${r.actor}:${r.action}`);
    assert.ok(actions.includes('mcp:task.add'));
    assert.ok(actions.includes('mcp:task.done'));
    assert.ok(actions.includes('console:task.reopen'));
  } finally {
    fixture.cleanup();
  }
});

test('到点提醒：只提醒一次、不自动完成，且写入 remindedAt 与审计', async () => {
  const fixture = makeFixture();
  try {
    const app = makeApp(fixture);
    const nowMs = Date.parse('2026-12-20T10:00:00Z');
    const sent = [];
    const reminder = createReminder({
      app,
      notify: async (task) => sent.push(task),
      now: () => nowMs
    });

    const due = app.addTask({ title: '到点提醒', dueAt: new Date(nowMs - 1000).toISOString(), source: 'console' });
    const later = app.addTask({ title: '还没到', dueAt: new Date(nowMs + 60_000).toISOString(), source: 'console' });

    const first = await reminder.checkOnce();
    assert.equal(first.reminded.length, 1);
    assert.equal(first.reminded[0].id, due.task.id);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].title, '到点提醒');

    const tasks = app.hub.listTasks();
    const dueAfter = tasks.find((t) => t.id === due.task.id);
    const laterAfter = tasks.find((t) => t.id === later.task.id);
    assert.equal(dueAfter.status, 'open', '提醒后不能自动完成');
    assert.ok(dueAfter.remindedAt, '应记录已提醒时间');
    assert.equal(laterAfter.remindedAt, null);

    const second = await reminder.checkOnce();
    assert.equal(second.reminded.length, 0);
    assert.equal(sent.length, 1);

    const remindAudit = app.getAudit(20).filter((r) => r.action === 'task.remind');
    assert.equal(remindAudit.length, 1);
    assert.equal(remindAudit[0].actor, 'scheduler');
    assert.equal(remindAudit[0].ok, true);
  } finally {
    fixture.cleanup();
  }
});

test('到点提醒：打烊时跳过，太久以前的不补发，发送失败会冷却重试', async () => {
  const fixture = makeFixture();
  try {
    const app = makeApp(fixture);
    const nowMs = Date.parse('2026-12-20T10:00:00Z');
    const sent = [];
    let failNext = true;
    const reminder = createReminder({
      app,
      notify: async (task) => {
        if (failNext) throw new Error('OneBot 没开');
        sent.push(task);
      },
      now: () => nowMs,
      maxAgeMs: 3600_000,
      retryCooldownMs: 60_000
    });

    const old = app.addTask({ title: '陈年旧账', dueAt: new Date(nowMs - 48 * 3600_000).toISOString() });
    const fresh = app.addTask({ title: '刚过点', dueAt: new Date(nowMs - 1000).toISOString() });

    // 打烊中：不提醒、不标记
    await app.pause();
    const paused = await reminder.checkOnce();
    assert.equal(paused.paused, true);
    assert.equal(sent.length, 0);
    assert.equal(app.hub.listTasks().find((t) => t.id === fresh.task.id).remindedAt, null);
    await app.resume();

    // 营业后：陈年的直接跳过并标记，新的发送失败
    const first = await reminder.checkOnce();
    assert.equal(first.skipped.length, 1);
    assert.equal(first.skipped[0].id, old.task.id);
    assert.ok(app.hub.listTasks().find((t) => t.id === old.task.id).remindedAt);
    assert.equal(first.failed.length, 1);
    assert.equal(app.hub.listTasks().find((t) => t.id === fresh.task.id).remindedAt, null);
    const failedAudit = app.getAudit(20).find((r) => r.action === 'task.remind' && r.ok === false);
    assert.match(failedAudit.detail, /OneBot 没开/);

    // 冷却期内不重复尝试
    failNext = false;
    const cooldown = await reminder.checkOnce();
    assert.equal(cooldown.reminded.length, 0);
    assert.equal(sent.length, 0);

    // 冷却结束（把 now 推后）后重试成功
    const laterReminder = createReminder({
      app,
      notify: async (task) => sent.push(task),
      now: () => nowMs + 61_000
    });
    const retried = await laterReminder.checkOnce();
    assert.equal(retried.reminded.length, 1);
    assert.equal(sent.length, 1);
    assert.ok(app.hub.listTasks().find((t) => t.id === fresh.task.id).remindedAt);
  } finally {
    fixture.cleanup();
  }
});

test('QQ 通知器：用主人 QQ 与 SnowLuma OneBot token 调 send_private_msg', async () => {
  const fixture = makeFixture();
  try {
    fs.mkdirSync(path.join(fixture.dshHome, 'whale-channels', 'channels'), { recursive: true });
    fs.mkdirSync(fixture.dataDir, { recursive: true });
    fs.writeFileSync(
      path.join(fixture.dshHome, 'whale-channels', 'channels', 'qq.json'),
      JSON.stringify({ owner: { uin: '1000000000' } })
    );
    fs.writeFileSync(path.join(fixture.dataDir, 'snowluma-onebot-token.txt'), 'test-token');
    const app = makeApp(fixture);
    const calls = [];
    const notifier = createQQNotifier({
      app,
      dshHome: fixture.dshHome,
      dataDir: fixture.dataDir,
      fetchImpl: async (url, options) => {
        calls.push({ url, options });
        return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 1 } }) };
      }
    });
    await notifier({ id: 't1', title: '喝水' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://127.0.0.1:3000/send_private_msg');
    assert.equal(calls[0].options.headers.authorization, 'Bearer test-token');
    const body = JSON.parse(calls[0].options.body);
    assert.equal(body.user_id, '1000000000');
    assert.match(body.message[0].data.text, /待办到点：喝水/);
  } finally {
    fixture.cleanup();
  }
});
