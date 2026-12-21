import fs from 'node:fs';
import path from 'node:path';
import { backupFile, listFiles, readJson, readText, writeJson } from '../core/store.js';
import { asBool, formatShort } from './util.js';

const ID = 'tieba-duty';
const PAUSE_KEYS = ['autoRun', 'autoReply', 'allowNewThread', 'allowSubReply', 'allowMentionReply'];
const RULE_KEYS = new Set([
  'autoRun',
  'valleyOnly',
  'runHour',
  'autoReply',
  'replyPerDay',
  'allowSubReply',
  'allowNewThread',
  'allowMentionReply',
  'autoSign',
  'diaryEnabled'
]);

export function createTiebaDutyAdapter({ dshHome, audit }) {
  const dir = path.join(dshHome, 'tieba-duty');
  const configFile = path.join(dir, 'config.json');
  const hbFile = path.join(dir, 'hb.json');
  const stateFile = path.join(dir, 'state.json');
  const reportsDir = path.join(dir, 'reports');
  const publicDiaryFile = path.join(dir, 'diary', 'public.md');

  const readConfig = () => readJson(configFile, null);

  function writeConfig(cfg) {
    const backup = backupFile(configFile);
    writeJson(configFile, cfg);
    return backup;
  }

  function latestReport() {
    const files = listFiles(reportsDir, (name) => /^\d{4}-\d{2}-\d{2}\.md$/.test(name)).sort((a, b) =>
      b.name.localeCompare(a.name)
    );
    if (!files.length) return null;
    const date = files[0].name.replace(/\.md$/, '');
    return { date, name: files[0].name, body: readText(files[0].file) };
  }

  function parsePublicDiary() {
    const text = readText(publicDiaryFile);
    if (!text.trim()) return [];
    const blocks = text.split(/^##\s+/m).slice(1);
    return blocks
      .map((block) => {
        const lines = block.split('\n');
        const heading = (lines.shift() || '').trim();
        const body = lines.join('\n').trim();
        const date = heading.slice(0, 10);
        return {
          date,
          source: '贴吧日记',
          title: `贴吧日记 · ${heading}`,
          body,
          kind: 'diary'
        };
      })
      .filter((item) => item.body);
  }

  function isActive(cfg) {
    return !!cfg && PAUSE_KEYS.some((key) => cfg[key] === true);
  }

  return {
    id: ID,
    name: '贴吧值班',
    kind: 'content',
    toggleable: true,
    description: '刷贴吧、读帖写日报、可选回帖与楼中楼（dsh-tieba-dive）',

    async status() {
      const cfg = readConfig();
      const installed = !!cfg || fs.existsSync(dir);
      if (!installed) {
        return {
          id: ID,
          name: this.name,
          kind: this.kind,
          installed: false,
          enabled: false,
          state: 'missing',
          statusText: '未安装',
          detail: '没有找到 ~/.dsh/tieba-duty',
          lastActivity: null,
          metrics: [],
          capabilities: { toggle: false, rules: false },
          facts: {}
        };
      }

      const hb = readJson(hbFile, null);
      const st = readJson(stateFile, {});
      const report = latestReport();
      const hbFresh = !!(hb && hb.at && Date.now() - hb.at < 10 * 60 * 1000);
      const active = isActive(cfg);
      const runHour = Number.isFinite(Number(cfg?.runHour)) ? Number(cfg.runHour) : 21;
      const replies = Number(st?.replies) || 0;
      const replyPerDay = Number(cfg?.replyPerDay) || 0;

      let statusText;
      if (hbFresh) statusText = '正在值班';
      else if (cfg?.autoRun) statusText = `自动值班 · 每天 ${runHour}:00`;
      else if (active) statusText = '待命（可互动）';
      else statusText = '只读待命';

      return {
        id: ID,
        name: this.name,
        kind: this.kind,
        installed: true,
        enabled: active,
        state: hbFresh ? 'running' : active ? 'idle' : 'paused',
        statusText,
        detail: `今日回复 ${replies}/${replyPerDay} · 上次心跳 ${formatShort(hb?.at)}`,
        lastActivity: hb?.at || st?.lastReplyAt || null,
        metrics: [
          { label: '回帖', value: cfg?.autoReply ? '开' : '关' },
          { label: '新帖', value: cfg?.allowNewThread ? '开' : '关' },
          { label: '今日回复', value: `${replies}/${replyPerDay}` }
        ],
        capabilities: { toggle: true, rules: true },
        report,
        facts: {
          autoRun: !!cfg?.autoRun,
          runHour,
          autoReply: !!cfg?.autoReply,
          allowNewThread: !!cfg?.allowNewThread,
          allowSubReply: !!cfg?.allowSubReply,
          allowMentionReply: !!cfg?.allowMentionReply,
          replyPerDay
        }
      };
    },

    disable() {
      const cfg = readConfig();
      if (!cfg) return { supported: false };
      const snapshot = {};
      for (const key of PAUSE_KEYS) snapshot[key] = cfg[key] === true;
      if (PAUSE_KEYS.some((key) => snapshot[key])) {
        const next = { ...cfg };
        for (const key of PAUSE_KEYS) next[key] = false;
        const backup = writeConfig(next);
        audit?.log({ actor: 'console', action: 'plugin.disable', target: ID, detail: `backup=${backup || 'none'}`, ok: true });
      }
      return snapshot;
    },

    enable(snapshot, { explicit = false } = {}) {
      const cfg = readConfig();
      if (!cfg) return { ok: false, note: '没有找到 tieba-duty 配置' };
      const anyTrue = snapshot && PAUSE_KEYS.some((key) => snapshot[key] === true);
      if (anyTrue) {
        const next = { ...cfg };
        for (const key of PAUSE_KEYS) next[key] = snapshot[key] === true;
        const backup = writeConfig(next);
        audit?.log({ actor: 'console', action: 'plugin.enable', target: ID, detail: `restore backup=${backup || 'none'}`, ok: true });
        return { ok: true, note: '已恢复' };
      }
      if (explicit) {
        const backup = writeConfig({ ...cfg, autoRun: true });
        audit?.log({ actor: 'console', action: 'plugin.enable', target: ID, detail: `autoRun=true backup=${backup || 'none'}`, ok: true });
        return { ok: true, note: '已开启自动值班' };
      }
      return { ok: true, note: '保持停用' };
    },

    getRules() {
      const cfg = readConfig() || {};
      return [
        { key: 'autoRun', label: '每天自动值班', type: 'boolean', value: !!cfg.autoRun, help: '到点用 headless 子进程跑一轮' },
        { key: 'valleyOnly', label: '只在谷时跑', type: 'boolean', value: cfg.valleyOnly !== false },
        { key: 'runHour', label: '每天几点跑', type: 'number', value: Number(cfg.runHour ?? 21), min: 0, max: 23 },
        {
          key: 'autoReply',
          label: '允许回帖',
          type: 'boolean',
          value: !!cfg.autoReply,
          risk: true,
          help: '默认只读；打开后会在贴吧公开回复'
        },
        { key: 'replyPerDay', label: '每天最多回几帖', type: 'number', value: Number(cfg.replyPerDay ?? 5), min: 0, max: 20 },
        { key: 'allowSubReply', label: '允许楼中楼', type: 'boolean', value: !!cfg.allowSubReply, risk: true },
        {
          key: 'allowNewThread',
          label: '允许发新主题帖',
          type: 'boolean',
          value: !!cfg.allowNewThread,
          risk: true,
          help: '风险最高；建议保持关闭'
        },
        {
          key: 'allowMentionReply',
          label: '回复 @ 我的',
          type: 'boolean',
          value: !!cfg.allowMentionReply,
          risk: true,
          help: '别人 @ 你时的自动回复；只读模式下保持关闭'
        },
        { key: 'autoSign', label: '自动签到', type: 'boolean', value: !!cfg.autoSign },
        { key: 'diaryEnabled', label: '写日记', type: 'boolean', value: cfg.diaryEnabled !== false }
      ];
    },

    setRules(patch) {
      const cfg = readConfig();
      if (!cfg) return { ok: false, note: '没有找到 tieba-duty 配置' };
      const next = structuredClone(cfg);
      const applied = [];

      for (const [key, raw] of Object.entries(patch || {})) {
        if (!RULE_KEYS.has(key)) continue;
        if (['autoRun', 'valleyOnly', 'autoReply', 'allowSubReply', 'allowNewThread', 'allowMentionReply', 'autoSign', 'diaryEnabled'].includes(key)) {
          next[key] = asBool(raw);
        } else if (key === 'runHour') {
          const n = Number(raw);
          if (!Number.isFinite(n)) return { ok: false, note: '小时应为数字' };
          next.runHour = Math.max(0, Math.min(23, Math.round(n)));
        } else if (key === 'replyPerDay') {
          const n = Number(raw);
          if (!Number.isFinite(n)) return { ok: false, note: '每天回帖数应为数字' };
          next.replyPerDay = Math.max(0, Math.min(20, Math.round(n)));
        }
        applied.push(key);
      }

      if (!applied.length) return { ok: false, note: '没有可应用的字段' };
      const backup = writeConfig(next);
      return { ok: true, backup, applied, note: `已保存（${applied.join('、')}）` };
    },

    async diary() {
      const items = [...parsePublicDiary()];
      const files = listFiles(reportsDir, (name) => /^\d{4}-\d{2}-\d{2}\.md$/.test(name)).sort((a, b) =>
        b.name.localeCompare(a.name)
      );
      for (const f of files.slice(0, 2)) {
        const date = f.name.replace(/\.md$/, '');
        const body = readText(f.file).replace(/^#\s+[^\n]*\n+/, '');
        items.push({ date, source: '贴吧日报', title: `贴吧日报 · ${date}`, body, kind: 'report' });
      }
      return items;
    }
  };
}
