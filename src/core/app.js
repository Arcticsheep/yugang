import fs from 'node:fs';
import path from 'node:path';
import { createAdapters } from '../adapters/index.js';
import { localDate, parseClock } from '../adapters/util.js';
import { createAudit } from './audit.js';
import { checkConflicts } from './conflicts.js';
import { createHub } from './hub.js';
import { DEFAULT_DATA_DIR, DEFAULT_DSH_HOME } from './paths.js';
import { readJson, writeJson } from './store.js';

const DEFAULT_STATE = {
  paused: false,
  pausedAt: null,
  preset: 'normal',
  rules: { quietStart: '23:00', quietEnd: '08:00', maxInterrupts: 3 },
  previous: {},
  pauseSnapshots: {},
  presetBaseline: {},
  qq: { onebotPort: 3000 }
};

const PRESET_BUDGET = { quiet: 1, normal: 3, active: 6 };

// 全局节奏会同步调整的键（只动“打扰频率/主动行为”，绝不自动打开公开评论、发帖或外发分享）
const PRESET_MANAGED = {
  'bili-duty': ['schedule.mode', 'max_items_per_run'],
  'tieba-duty': ['autoRun', 'autoReply', 'allowNewThread', 'allowSubReply', 'allowMentionReply'],
  whale: ['share.enabled', 'chat.followup', 'chat.idle', 'chat.dynamic', 'listen.comment']
};
const PRESET_LABELS = { quiet: '安静', normal: '正常', active: '活跃' };
const PRESET_OVERRIDES = {
  // 安静：暂停一切主动外发与定时，只保留手动触发
  quiet: {
    'bili-duty': { 'schedule.mode': 'manual', max_items_per_run: 3 },
    'tieba-duty': { autoRun: false, autoReply: false, allowNewThread: false, allowSubReply: false, allowMentionReply: false },
    whale: { 'share.enabled': false, 'chat.followup': false, 'chat.idle': false, 'chat.dynamic': false, 'listen.comment': false }
  },
  // 活跃：只在基线之上打开“主动找你/聊后余温”并提高单轮上限；分享、公开动态、公开评论保持基线
  active: {
    'bili-duty': { max_items_per_run: 5 },
    whale: { 'chat.followup': true, 'chat.idle': true }
  }
};

function normalizeState(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    paused: src.paused === true,
    pausedAt: src.pausedAt || null,
    preset: ['quiet', 'normal', 'active', 'custom'].includes(src.preset) ? src.preset : DEFAULT_STATE.preset,
    rules: {
      quietStart: src.rules?.quietStart || DEFAULT_STATE.rules.quietStart,
      quietEnd: src.rules?.quietEnd || DEFAULT_STATE.rules.quietEnd,
      maxInterrupts: Number.isFinite(Number(src.rules?.maxInterrupts))
        ? Number(src.rules.maxInterrupts)
        : DEFAULT_STATE.rules.maxInterrupts
    },
    previous: src.previous && typeof src.previous === 'object' ? src.previous : {},
    pauseSnapshots: src.pauseSnapshots && typeof src.pauseSnapshots === 'object' ? src.pauseSnapshots : {},
    presetBaseline: src.presetBaseline && typeof src.presetBaseline === 'object' ? src.presetBaseline : {},
    qq: { onebotPort: Number(src.qq?.onebotPort) || 3000 },
    updatedAt: src.updatedAt || null
  };
}

function buildStatusLine(plugins) {
  const labels = { 'bili-duty': 'B 站', 'tieba-duty': '贴吧', whale: 'whale' };
  const parts = plugins
    .filter((p) => labels[p.id])
    .map((p) =>
      `${labels[p.id]} ${
        p.installed ? (p.enabled || p.statusText.startsWith('已安装') ? p.statusText : '已停用') : '未安装'
      }`
    );
  return parts.join(' · ') || '鱼缸是空的';
}

export function createApp(options = {}) {
  const dshHome = options.dshHome || process.env.DSH_HOME || DEFAULT_DSH_HOME;
  const dataDir = options.dataDir || process.env.YUGANG_DATA_DIR || DEFAULT_DATA_DIR;
  const stateFile = path.join(dataDir, 'state.json');

  fs.mkdirSync(dataDir, { recursive: true });
  if (!fs.existsSync(stateFile)) {
    writeJson(stateFile, { ...DEFAULT_STATE, updatedAt: new Date().toISOString() });
  }

  const audit = createAudit(dataDir);
  const hub = createHub({ dataDir });
  const loadState = () => normalizeState(readJson(stateFile, null));
  const saveState = (state) => {
    state.updatedAt = new Date().toISOString();
    writeJson(stateFile, state);
  };

  const adapters = createAdapters({
    dshHome,
    audit,
    getState: loadState,
    probe: options.probe,
    snowlumaDir: options.snowlumaDir
  });

  async function collectPlugins() {
    return Promise.all(
      adapters.map(async (adapter) => {
        try {
          return await adapter.status();
        } catch (error) {
          return {
            id: adapter.id,
            name: adapter.name,
            kind: adapter.kind,
            installed: false,
            enabled: false,
            state: 'error',
            statusText: '读取失败',
            detail: error.message,
            lastActivity: null,
            metrics: [],
            capabilities: { toggle: false, rules: false },
            facts: {}
          };
        }
      })
    );
  }

  async function collectDiary() {
    const lists = await Promise.all(
      adapters.map(async (adapter) => {
        try {
          return typeof adapter.diary === 'function' ? await adapter.diary() : [];
        } catch {
          return [];
        }
      })
    );
    return lists.flat().sort((a, b) => String(b.date).localeCompare(String(a.date)));
  }

  async function getState() {
    const state = loadState();
    const plugins = await collectPlugins();
    const conflicts = checkConflicts({ plugins, state });
    const allItems = await collectDiary();
    const today = localDate();
    const todayItems = allItems.filter((item) => item.date === today);
    const recent = allItems.slice(0, 6);
    const tasks = hub.listTasks();
    const openTasks = tasks.filter((task) => task.status === 'open');

    const statusLine = state.paused ? '已打烊 · 主动唤醒、定时任务和外发已停' : buildStatusLine(plugins);
    const subLine = state.paused
      ? '你找它聊天照常；点右上角「营业」恢复'
      : `${todayItems.length ? `今天 ${todayItems.length} 条记录` : '今天还没有记录'} · ${openTasks.length} 件待办 · ${
          conflicts.length ? `${conflicts.length} 条提醒` : '一切正常'
        }`;

    return {
      now: new Date().toISOString(),
      paused: state.paused,
      pausedAt: state.pausedAt,
      preset: state.preset,
      rules: state.rules,
      statusLine,
      subLine,
      plugins,
      conflicts,
      today: { date: today, items: todayItems, recent },
      tasks,
      notes: hub.listNotes(),
      audit: audit.read(12)
    };
  }

  async function pause() {
    const state = loadState();
    if (state.paused) return { ok: true, state: await getState() };
    // pauseSnapshots 记录“按下打烊那一刻”的真实状态；与手动开关的 previous 分开存
    const snapshots = {};
    for (const adapter of adapters) {
      if (typeof adapter.disable !== 'function') continue;
      try {
        const snapshot = adapter.disable();
        if (snapshot && snapshot.supported !== false) snapshots[adapter.id] = snapshot;
      } catch (error) {
        audit.log({ actor: 'console', action: 'pause.error', target: adapter.id, detail: error.message, ok: false });
      }
    }
    state.paused = true;
    state.pausedAt = new Date().toISOString();
    state.pauseSnapshots = snapshots;
    saveState(state);
    audit.log({ actor: 'console', action: 'pause', target: 'all', detail: Object.keys(snapshots).join(',') || 'no-op', ok: true });
    return { ok: true, state: await getState() };
  }

  async function resume() {
    const state = loadState();
    if (!state.paused) return { ok: true, state: await getState() };
    const restored = [];
    const failed = [];
    for (const adapter of adapters) {
      if (typeof adapter.enable !== 'function') continue;
      const snapshot = state.pauseSnapshots?.[adapter.id];
      if (snapshot === undefined) continue;
      try {
        const result = await adapter.enable(snapshot, { explicit: false });
        if (result && result.ok === false) {
          failed.push(adapter.id);
        } else {
          restored.push(adapter.id);
        }
      } catch (error) {
        failed.push(adapter.id);
        audit.log({ actor: 'console', action: 'resume.error', target: adapter.id, detail: error.message, ok: false });
      }
    }
    const remaining = { ...(state.pauseSnapshots || {}) };
    for (const id of restored) delete remaining[id];
    state.pauseSnapshots = remaining;
    if (failed.length) {
      // 还有插件没恢复成功：保持打烊，留快照供下次重试
      saveState(state);
      audit.log({ actor: 'console', action: 'resume.partial', target: failed.join(','), detail: '', ok: false });
      return { ok: false, error: `部分插件恢复失败：${failed.join('、')}，可再点一次「营业」重试`, state: await getState() };
    }
    state.paused = false;
    state.pausedAt = null;
    saveState(state);
    audit.log({ actor: 'console', action: 'resume', target: 'all', detail: '', ok: true });
    return { ok: true, state: await getState() };
  }

  async function togglePlugin(id, enabled) {
    const state = loadState();
    if (state.paused) return { ok: false, error: '总闸打烊中，先点「营业」再单独开关' };
    const adapter = adapters.find((a) => a.id === id);
    if (!adapter || typeof adapter.disable !== 'function') {
      return { ok: false, error: '这个插件不支持一键开关' };
    }

    if (enabled) {
      const snapshot = state.previous?.[id];
      const result = await adapter.enable(snapshot, { explicit: true });
      if (result && result.ok === false) return { ok: false, error: result.note || '开启失败' };
      delete state.previous[id];
      saveState(state);
      return { ok: true, note: result?.note || '已开启' };
    }

    const snapshot = adapter.disable();
    if (!snapshot || snapshot.supported === false) {
      return { ok: false, error: '没有找到这个插件的配置，无法停用' };
    }
    state.previous = { ...state.previous, [id]: snapshot };
    saveState(state);
    return { ok: true, note: '已停用' };
  }

  function getPluginRules(id) {
    const adapter = adapters.find((a) => a.id === id);
    if (!adapter || typeof adapter.getRules !== 'function') return null;
    return adapter.getRules();
  }

  async function setPluginRules(id, patch) {
    const adapter = adapters.find((a) => a.id === id);
    if (!adapter || typeof adapter.setRules !== 'function') {
      return { ok: false, error: '这个插件不支持改规则' };
    }
    const result = adapter.setRules(patch);
    if (!result.ok) return { ok: false, error: result.note || '保存失败' };
    audit.log({ actor: 'console', action: 'rules.set', target: id, detail: result.note || '', ok: true });
    return { ok: true, note: result.note, backup: result.backup };
  }

  function readRuleValues(id) {
    const rules = getPluginRules(id);
    if (!rules) return null;
    const values = {};
    for (const rule of rules) values[rule.key] = rule.value;
    return values;
  }

  function capturePresetBaseline() {
    const baseline = {};
    for (const id of Object.keys(PRESET_MANAGED)) {
      const values = readRuleValues(id);
      if (!values) continue;
      const entry = {};
      for (const key of PRESET_MANAGED[id]) {
        if (key in values) entry[key] = values[key];
      }
      if (Object.keys(entry).length) baseline[id] = entry;
    }
    return baseline;
  }

  async function applyPreset(preset) {
    const state = loadState();
    if (state.paused) return { ok: false, paused: true, error: '总闸打烊中，先点「营业」再调节奏' };
    // 基线 = 上一次处于「正常」节奏时的配置；用户手动改过规则后，在正常节奏下再切换会重新采样
    if (!Object.keys(state.presetBaseline || {}).length || state.preset === 'normal') {
      state.presetBaseline = capturePresetBaseline();
    }
    const baseline = state.presetBaseline;
    const results = [];

    for (const [id, keys] of Object.entries(PRESET_MANAGED)) {
      const current = readRuleValues(id);
      if (!current) continue;
      const base = baseline[id] || {};
      const target = {};
      for (const key of keys) {
        if (key in base) target[key] = base[key];
        else if (key in current) target[key] = current[key];
      }
      if (preset !== 'normal') Object.assign(target, PRESET_OVERRIDES[preset]?.[id] || {});

      const patch = {};
      for (const [key, value] of Object.entries(target)) {
        if (JSON.stringify(current[key]) !== JSON.stringify(value)) patch[key] = value;
      }
      if (!Object.keys(patch).length) continue;

      const result = await setPluginRules(id, patch);
      results.push({ id, ok: result.ok, keys: Object.keys(patch), error: result.error });
    }

    state.preset = preset;
    state.rules = { ...state.rules, maxInterrupts: PRESET_BUDGET[preset] ?? state.rules.maxInterrupts };
    state.updatedAt = new Date().toISOString();
    writeJson(stateFile, state);
    audit.log({
      actor: 'console',
      action: 'preset.apply',
      target: preset,
      detail: results.map((r) => `${r.id}:${r.keys.join('+')}`).join(', ') || 'no changes',
      ok: results.every((r) => r.ok)
    });

    const failed = results.filter((r) => !r.ok);
    if (failed.length) {
      return { ok: false, error: `部分规则保存失败：${failed.map((f) => f.id).join('、')}`, results };
    }
    const touched = results.filter((r) => r.ok).map((r) => r.id);
    return {
      ok: true,
      results,
      note: touched.length
        ? `已切换到「${PRESET_LABELS[preset]}」节奏，调整了 ${touched.join('、')}`
        : `已切换到「${PRESET_LABELS[preset]}」节奏`
    };
  }

  async function setGlobalRules(patch) {
    if (patch.preset && ['quiet', 'normal', 'active'].includes(patch.preset)) {
      const presetResult = await applyPreset(patch.preset);
      if (!presetResult.ok) return presetResult;
      const rest = { ...patch };
      delete rest.preset;
      if (Object.keys(rest).length) {
        const restResult = await setGlobalRules(rest);
        if (!restResult.ok) return restResult;
      }
      return { ok: true, note: presetResult.note, results: presetResult.results };
    }

    const state = loadState();
    const next = structuredClone(state);

    if (patch.preset !== undefined) {
      if (!['custom'].includes(patch.preset)) {
        return { ok: false, error: '未知节奏' };
      }
      next.preset = patch.preset;
    }
    for (const key of ['quietStart', 'quietEnd']) {
      if (patch[key] !== undefined) {
        if (parseClock(String(patch[key])) === null) return { ok: false, error: '时间格式应为 HH:MM（00:00–23:59）' };
        next.rules[key] = String(patch[key]);
      }
    }
    if (patch.maxInterrupts !== undefined) {
      const n = Number(patch.maxInterrupts);
      if (!Number.isFinite(n)) return { ok: false, error: '打扰次数应为数字' };
      next.rules.maxInterrupts = Math.max(0, Math.min(8, Math.round(n)));
      if (patch.preset === undefined) next.preset = 'custom';
    }
    if (
      patch.preset === undefined &&
      patch.quietStart === undefined &&
      patch.quietEnd === undefined &&
      patch.maxInterrupts === undefined
    ) {
      return { ok: false, error: '没有可应用的字段' };
    }

    saveState(next);
    audit.log({ actor: 'console', action: 'rules.global', target: 'rules', detail: JSON.stringify(patch), ok: true });
    return { ok: true };
  }

  async function search(query) {
    const needle = String(query || '').trim().toLowerCase();
    if (!needle) return [];
    const results = [...hub.search(query)];
    const items = await collectDiary();
    for (const item of items) {
      const body = String(item.body || '');
      const hay = `${item.title}\n${body}`.toLowerCase();
      const idx = hay.indexOf(needle);
      if (idx === -1) continue;
      const start = Math.max(0, idx - 30);
      results.push({
        type: 'diary',
        source: item.source,
        title: item.title,
        snippet: body.slice(start, start + 140).replace(/\s+/g, ' '),
        date: item.date
      });
    }
    const seen = new Set();
    return results
      .filter((r) => {
        const key = `${r.type}:${r.title}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 12);
  }

  function actorOf(source) {
    return ['console', 'mcp', 'cli', 'scheduler'].includes(source) ? source : 'console';
  }

  function addTask({ title, dueAt, source = 'console' }) {
    const actor = actorOf(source);
    const task = hub.addTask({ title, dueAt, source: actor });
    if (!task) return { ok: false, error: '标题不能为空' };
    audit.log({ actor, action: 'task.add', target: task.id, detail: task.title, ok: true });
    return { ok: true, task };
  }

  function completeTask(id, source = 'console') {
    const actor = actorOf(source);
    const task = hub.completeTask(id);
    if (!task) return { ok: false, error: '没有找到这条待办（或它已经完成）' };
    audit.log({ actor, action: 'task.done', target: task.id, detail: task.title, ok: true });
    return { ok: true, task };
  }

  function reopenTask(id, source = 'console') {
    const actor = actorOf(source);
    const task = hub.reopenTask(id);
    if (!task) return { ok: false, error: '没有找到这条待办（或它还没完成）' };
    audit.log({ actor, action: 'task.reopen', target: task.id, detail: task.title, ok: true });
    return { ok: true, task };
  }

  return {
    dshHome,
    dataDir,
    stateFile,
    audit,
    hub,
    getState,
    getDiary: collectDiary,
    pause,
    resume,
    togglePlugin,
    getPluginRules,
    setPluginRules,
    setGlobalRules,
    search,
    addTask,
    completeTask,
    reopenTask,
    getAudit: (limit) => audit.read(limit)
  };
}
