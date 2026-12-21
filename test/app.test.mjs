import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { createApp } from '../src/core/app.js';
import { makeFixture, readConfig } from './helpers.mjs';

const noProbe = async () => false;

test('读取状态、插件与日记聚合', async () => {
  const fixture = makeFixture();
  try {
    const app = createApp({ dshHome: fixture.dshHome, dataDir: fixture.dataDir, probe: noProbe, snowlumaDir: false });
    const state = await app.getState();

    assert.equal(state.paused, false);
    assert.equal(state.plugins.length, 5);
    const bili = state.plugins.find((p) => p.id === 'bili-duty');
    assert.equal(bili.installed, true);
    assert.equal(bili.enabled, true);
    assert.match(bili.statusText, /待命/);
    assert.ok(state.today.recent.some((item) => item.source === 'B 站日报'));
    assert.ok(state.today.recent.some((item) => item.source === '贴吧日记'));
    assert.match(state.statusLine, /B 站/);
    assert.equal(state.conflicts.length, 0);
  } finally {
    fixture.cleanup();
  }
});

test('打烊停用插件，营业恢复原状态', async () => {
  const fixture = makeFixture({ biliEnabled: true, tiebaAutoReply: true, tiebaAutoRun: true });
  try {
    const app = createApp({ dshHome: fixture.dshHome, dataDir: fixture.dataDir, probe: noProbe, snowlumaDir: false });

    const paused = await app.pause();
    assert.equal(paused.state.paused, true);
    assert.match(paused.state.statusLine, /已打烊/);
    assert.equal(readConfig(fixture, 'bili-duty').enabled, false);
    assert.equal(readConfig(fixture, 'tieba-duty').autoRun, false);
    assert.equal(readConfig(fixture, 'tieba-duty').autoReply, false);

    const resumed = await app.resume();
    assert.equal(resumed.state.paused, false);
    assert.equal(readConfig(fixture, 'bili-duty').enabled, true);
    assert.equal(readConfig(fixture, 'tieba-duty').autoRun, true);
    assert.equal(readConfig(fixture, 'tieba-duty').autoReply, true);
  } finally {
    fixture.cleanup();
  }
});

test('单个插件开关与备份', async () => {
  const fixture = makeFixture();
  try {
    const app = createApp({ dshHome: fixture.dshHome, dataDir: fixture.dataDir, probe: noProbe, snowlumaDir: false });

    const off = await app.togglePlugin('bili-duty', false);
    assert.equal(off.ok, true);
    assert.equal(readConfig(fixture, 'bili-duty').enabled, false);

    const on = await app.togglePlugin('bili-duty', true);
    assert.equal(on.ok, true);
    assert.equal(readConfig(fixture, 'bili-duty').enabled, true);

    const backups = fs
      .readdirSync(fixture.dshHome + '/bili-duty')
      .filter((name) => name.startsWith('config.json.yugang-bak-'));
    assert.ok(backups.length >= 2);
  } finally {
    fixture.cleanup();
  }
});

test('改插件规则：校验、备份、写入', async () => {
  const fixture = makeFixture();
  try {
    const app = createApp({ dshHome: fixture.dshHome, dataDir: fixture.dataDir, probe: noProbe, snowlumaDir: false });

    const res = await app.setPluginRules('bili-duty', {
      max_items_per_run: 99,
      keywords: ['a', 'b'],
      'schedule.mode': 'daily',
      auto_comment: false
    });
    assert.equal(res.ok, true);
    const cfg = readConfig(fixture, 'bili-duty');
    assert.equal(cfg.max_items_per_run, 10);
    assert.deepEqual(cfg.keywords, ['a', 'b']);
    assert.equal(cfg.schedule.mode, 'daily');
    assert.equal(cfg.auto_comment, false);

    const bad = await app.setPluginRules('bili-duty', { 'schedule.mode': 'nope' });
    assert.equal(bad.ok, false);

    const tieba = await app.setPluginRules('tieba-duty', { replyPerDay: 2, autoReply: false });
    assert.equal(tieba.ok, true);
    assert.equal(readConfig(fixture, 'tieba-duty').replyPerDay, 2);
  } finally {
    fixture.cleanup();
  }
});

test('全局节奏与待办、搜索', async () => {
  const fixture = makeFixture({ withWhale: true });
  try {
    const app = createApp({ dshHome: fixture.dshHome, dataDir: fixture.dataDir, probe: noProbe, snowlumaDir: false });

    assert.equal((await app.setGlobalRules({ preset: 'quiet' })).ok, true);
    let state = await app.getState();
    assert.equal(state.preset, 'quiet');
    assert.equal(state.rules.maxInterrupts, 1);

    assert.equal((await app.setGlobalRules({ maxInterrupts: 5 })).ok, true);
    state = await app.getState();
    assert.equal(state.preset, 'custom');
    assert.equal(state.rules.maxInterrupts, 5);

    const added = app.addTask({ title: '明早七点体检', dueAt: '2026-12-17T07:00' });
    assert.equal(added.ok, true);
    const found = await app.search('体检');
    assert.ok(found.some((r) => r.type === 'task' && r.title === '明早七点体检'));

    const diaryHit = await app.search('DSH');
    assert.ok(diaryHit.some((r) => r.type === 'diary'));

    const done = app.completeTask(added.task.id);
    assert.equal(done.ok, true);
    state = await app.getState();
    assert.equal(state.tasks.find((t) => t.id === added.task.id).status, 'done');
  } finally {
    fixture.cleanup();
  }
});

test('手动停用后再打烊/营业，仍保持手动停用', async () => {
  const fixture = makeFixture({ tiebaAutoReply: true, tiebaAutoRun: true });
  try {
    const app = createApp({ dshHome: fixture.dshHome, dataDir: fixture.dataDir, probe: noProbe, snowlumaDir: false });

    await app.togglePlugin('bili-duty', false);
    assert.equal(readConfig(fixture, 'bili-duty').enabled, false);

    await app.pause();
    assert.equal(readConfig(fixture, 'tieba-duty').autoReply, false);

    const resumed = await app.resume();
    assert.equal(resumed.ok, true);
    assert.equal(readConfig(fixture, 'bili-duty').enabled, false);
    assert.equal(readConfig(fixture, 'tieba-duty').autoReply, true);

    // 手动快照还在：再次显式开启能恢复
    const on = await app.togglePlugin('bili-duty', true);
    assert.equal(on.ok, true);
    assert.equal(readConfig(fixture, 'bili-duty').enabled, true);
  } finally {
    fixture.cleanup();
  }
});

test('whale 适配器：读取 life 配置、开关与规则', async () => {
  const fixture = makeFixture({ withWhale: true });
  try {
    const app = createApp({ dshHome: fixture.dshHome, dataDir: fixture.dataDir, probe: noProbe, snowlumaDir: false });
    let state = await app.getState();
    const whale = state.plugins.find((p) => p.id === 'whale');
    assert.equal(whale.installed, true);
    assert.equal(whale.enabled, true);
    assert.equal(whale.capabilities.toggle, true);
    assert.equal(whale.capabilities.rules, true);

    await app.togglePlugin('whale', false);
    assert.equal(JSON.parse(fs.readFileSync(fixture.dshHome + '/bili-whale.config.json', 'utf8')).life.paused, true);
    state = await app.getState();
    assert.equal(state.plugins.find((p) => p.id === 'whale').enabled, false);

    await app.togglePlugin('whale', true);
    assert.equal(JSON.parse(fs.readFileSync(fixture.dshHome + '/bili-whale.config.json', 'utf8')).life.paused, false);

    const res = await app.setPluginRules('whale', { 'share.via': 'comment', 'chat.dailyMax': 2, 'night.skipChance': 0.5 });
    assert.equal(res.ok, true);
    const cfg = JSON.parse(fs.readFileSync(fixture.dshHome + '/bili-whale.config.json', 'utf8'));
    assert.equal(cfg.share.via, 'comment');
    assert.equal(cfg.chat.dailyMax, 2);
    assert.equal(cfg.night.skipChance, 0.5);

    const bad = await app.setPluginRules('whale', { 'share.via': 'nope' });
    assert.equal(bad.ok, false);
  } finally {
    fixture.cleanup();
  }
});

test('whale 与 bili-duty 同时开启会出现在冲突列表', async () => {
  const fixture = makeFixture({ withWhale: true });
  try {
    const app = createApp({ dshHome: fixture.dshHome, dataDir: fixture.dataDir, probe: noProbe, snowlumaDir: false });
    const state = await app.getState();
    assert.ok(state.conflicts.some((c) => c.id === 'double-browse'));
  } finally {
    fixture.cleanup();
  }
});

test('全局节奏联动插件：安静关闭主动行为、正常恢复基线、活跃只开主动聊天', async () => {
  const fixture = makeFixture({ tiebaAutoReply: true, tiebaAutoRun: true, withWhale: true });
  const whaleFile = fixture.dshHome + '/bili-whale.config.json';
  const readWhale = () => JSON.parse(fs.readFileSync(whaleFile, 'utf8'));
  try {
    const app = createApp({ dshHome: fixture.dshHome, dataDir: fixture.dataDir, probe: noProbe, snowlumaDir: false });

    // 安静：B 站计划转手动、上限 3；贴吧全停；whale 分享/主动聊天/动态/监听全关；auto_comment 不动
    const quiet = await app.setGlobalRules({ preset: 'quiet' });
    assert.equal(quiet.ok, true);
    assert.match(quiet.note, /安静/);
    let bili = readConfig(fixture, 'bili-duty');
    let tieba = readConfig(fixture, 'tieba-duty');
    let whale = readWhale();
    assert.equal(bili['schedule'].mode, 'manual');
    assert.equal(bili.max_items_per_run, 3);
    assert.equal(bili.auto_comment, false);
    assert.equal(tieba.autoRun, false);
    assert.equal(tieba.autoReply, false);
    assert.equal(tieba.allowNewThread, false);
    assert.equal(whale.share.enabled, false);
    assert.equal(whale.chat.followup, false);
    assert.equal(whale.chat.idle, false);
    assert.equal(whale.chat.dynamic, false);
    assert.equal(whale.listen.comment, false);
    assert.equal((await app.getState()).rules.maxInterrupts, 1);

    // 活跃：恢复贴吧基线、whale 主动聊天打开，但分享/公开动态/监听仍保持基线（不自动外发）
    const active = await app.setGlobalRules({ preset: 'active' });
    assert.equal(active.ok, true);
    bili = readConfig(fixture, 'bili-duty');
    tieba = readConfig(fixture, 'tieba-duty');
    whale = readWhale();
    assert.equal(bili.max_items_per_run, 5);
    assert.equal(bili.auto_comment, false);
    assert.equal(tieba.autoRun, true);
    assert.equal(tieba.autoReply, true);
    assert.equal(whale.share.enabled, true);
    assert.equal(whale.chat.followup, true);
    assert.equal(whale.chat.idle, true);
    assert.equal(whale.chat.dynamic, false);
    assert.equal(whale.listen.comment, false);
    assert.equal((await app.getState()).rules.maxInterrupts, 6);

    // 正常：全部回到基线
    const normal = await app.setGlobalRules({ preset: 'normal' });
    assert.equal(normal.ok, true);
    bili = readConfig(fixture, 'bili-duty');
    tieba = readConfig(fixture, 'tieba-duty');
    whale = readWhale();
    assert.equal(bili.max_items_per_run, 5);
    assert.equal(tieba.autoRun, true);
    assert.equal(tieba.autoReply, true);
    assert.equal(whale.share.enabled, true);
    assert.equal(whale.chat.followup, false);
    assert.equal(whale.chat.idle, false);
    assert.equal((await app.getState()).rules.maxInterrupts, 3);

    // 高风险管理：用户原本 auto_comment 开着，节奏切换不会去动它
    await app.setPluginRules('bili-duty', { auto_comment: true });
    await app.setGlobalRules({ preset: 'quiet' });
    await app.setGlobalRules({ preset: 'active' });
    assert.equal(readConfig(fixture, 'bili-duty').auto_comment, true);
    await app.setGlobalRules({ preset: 'normal' });
  } finally {
    fixture.cleanup();
  }
});

test('全局节奏：打烊中拒绝切换，且 auto_comment 关着时活跃节奏不会打开', async () => {
  const fixture = makeFixture({ withWhale: true });
  try {
    const app = createApp({ dshHome: fixture.dshHome, dataDir: fixture.dataDir, probe: noProbe, snowlumaDir: false });
    const active = await app.setGlobalRules({ preset: 'active' });
    assert.equal(active.ok, true);
    assert.equal(readConfig(fixture, 'bili-duty').auto_comment, false);

    await app.pause();
    const blocked = await app.setGlobalRules({ preset: 'quiet' });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.paused, true);
    assert.match(blocked.error, /打烊/);
    await app.resume();
  } finally {
    fixture.cleanup();
  }
});

test('打烊中拒绝单独开关', async () => {
  const fixture = makeFixture();
  try {
    const app = createApp({ dshHome: fixture.dshHome, dataDir: fixture.dataDir, probe: noProbe, snowlumaDir: false });
    await app.pause();
    const res = await app.togglePlugin('bili-duty', false);
    assert.equal(res.ok, false);
  } finally {
    fixture.cleanup();
  }
});

test('whale 未安装时状态为 missing', async () => {
  const fixture = makeFixture();
  try {
    const app = createApp({ dshHome: fixture.dshHome, dataDir: fixture.dataDir, probe: noProbe, snowlumaDir: false });
    const state = await app.getState();
    const whale = state.plugins.find((p) => p.id === 'whale');
    assert.equal(whale.installed, false);
    assert.equal(whale.statusText, '未安装');
  } finally {
    fixture.cleanup();
  }
});
