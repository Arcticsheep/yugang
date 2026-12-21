import fs from 'node:fs';
import path from 'node:path';
import { backupFile, listFiles, readJson, readText, writeJson } from '../core/store.js';
import { asBool, formatShort } from './util.js';

const ID = 'bili-duty';
const RULE_KEYS = new Set([
  'enabled',
  'schedule.mode',
  'schedule.at',
  'keywords',
  'max_items_per_run',
  'auto_comment',
  'comment_at',
  'read_subtitles',
  'read_comments',
  'report_detail',
  'off_peak_only'
]);

export function createBiliDutyAdapter({ dshHome, audit }) {
  const dir = path.join(dshHome, 'bili-duty');
  const configFile = path.join(dir, 'config.json');
  const runsFile = path.join(dir, 'runs.md');
  const outDir = path.join(dir, 'out');

  const readConfig = () => readJson(configFile, null);

  function writeConfig(cfg) {
    const backup = backupFile(configFile);
    writeJson(configFile, cfg);
    return backup;
  }

  function parseLastRun() {
    const text = readText(runsFile);
    const rows = text.split('\n').filter((line) => /^\|\s*\d{4}-\d{2}-\d{2}/.test(line));
    if (!rows.length) return null;
    const cols = rows[rows.length - 1].split('|').map((s) => s.trim()).filter(Boolean);
    return {
      time: cols[0] || '',
      trigger: cols[1] || '',
      result: cols[2] || '',
      note: cols[cols.length - 1] || ''
    };
  }

  function latestReport() {
    const files = listFiles(outDir, (name) => /^\d{4}-\d{2}-\d{2}\.md$/.test(name)).sort((a, b) =>
      b.name.localeCompare(a.name)
    );
    if (!files.length) return null;
    const date = files[0].name.replace(/\.md$/, '');
    return { date, name: files[0].name, body: readText(files[0].file) };
  }

  function scheduleText(cfg) {
    const mode = cfg?.schedule?.mode || 'manual';
    if (mode === 'manual') return '手动';
    if (mode === 'daily') return `每天 ${cfg.schedule.at || '—'}`;
    if (mode === 'weekly') return `每周 ${(cfg.schedule.weekdays || []).join(',') || '—'} ${cfg.schedule.at || ''}`.trim();
    return mode;
  }

  return {
    id: ID,
    name: 'B 站值班表',
    kind: 'content',
    toggleable: true,
    description: '定时唤醒会话刷 B 站、读字幕与评论、写日报（bili-duty）',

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
          detail: '没有找到 ~/.dsh/bili-duty',
          lastActivity: null,
          metrics: [],
          capabilities: { toggle: false, rules: false },
          facts: {}
        };
      }

      const enabled = cfg?.enabled !== false;
      const last = parseLastRun();
      const report = latestReport();
      const plan = scheduleText(cfg);
      const detail = last ? `上次运行 ${formatShort(last.time)} · ${last.result}` : '还没有运行记录';

      return {
        id: ID,
        name: this.name,
        kind: this.kind,
        installed: true,
        enabled,
        state: enabled ? (last?.result === 'failed' ? 'attention' : 'idle') : 'paused',
        statusText: enabled ? `待命（${plan}）` : '已停用',
        detail,
        lastActivity: last?.time || null,
        metrics: [
          { label: '计划', value: plan },
          { label: '自动评论', value: cfg?.auto_comment ? '开' : '关' },
          { label: '最新日报', value: report ? report.date.slice(5) : '无' }
        ],
        capabilities: { toggle: true, rules: true },
        report,
        facts: {
          enabled,
          auto_comment: !!cfg?.auto_comment,
          comment_at: cfg?.comment_at || '',
          schedule: { mode: cfg?.schedule?.mode || 'manual', at: cfg?.schedule?.at || '12:30' },
          off_peak_only: cfg?.off_peak_only !== false
        }
      };
    },

    disable() {
      const cfg = readConfig();
      if (!cfg) return { supported: false };
      const wasEnabled = cfg.enabled !== false;
      if (wasEnabled) {
        const backup = writeConfig({ ...cfg, enabled: false });
        audit?.log({ actor: 'console', action: 'plugin.disable', target: ID, detail: `backup=${backup || 'none'}`, ok: true });
      }
      return { wasEnabled };
    },

    enable(snapshot, { explicit = false } = {}) {
      const cfg = readConfig();
      if (!cfg) return { ok: false, note: '没有找到 bili-duty 配置' };
      const shouldEnable = explicit ? true : snapshot?.wasEnabled !== false;
      if (shouldEnable && cfg.enabled === false) {
        const backup = writeConfig({ ...cfg, enabled: true });
        audit?.log({ actor: 'console', action: 'plugin.enable', target: ID, detail: `backup=${backup || 'none'}`, ok: true });
      }
      return { ok: true, note: shouldEnable ? '已开启' : '保持停用' };
    },

    getRules() {
      const cfg = readConfig() || {};
      const schedule = cfg.schedule || {};
      return [
        { key: 'enabled', label: '启用插件', type: 'boolean', value: cfg.enabled !== false, help: '关掉后不再定时唤醒，也不跑手动轮次' },
        {
          key: 'schedule.mode',
          label: '计划',
          type: 'select',
          value: schedule.mode || 'manual',
          options: [
            ['manual', '手动'],
            ['daily', '每天'],
            ['weekly', '每周']
          ],
          help: '每天/每周到点会自动唤醒目标会话'
        },
        { key: 'schedule.at', label: '触发时间', type: 'time', value: schedule.at || '12:30' },
        { key: 'keywords', label: '关键词', type: 'list', value: cfg.keywords || [], help: '每行一个；太宽的词会产生噪声' },
        { key: 'max_items_per_run', label: '每轮最多挑几条', type: 'number', value: cfg.max_items_per_run ?? 5, min: 1, max: 10 },
        {
          key: 'auto_comment',
          label: '自动评论',
          type: 'boolean',
          value: !!cfg.auto_comment,
          risk: true,
          help: '公开评论风险高，平台对 AI 评论治理很严；默认关闭'
        },
        { key: 'comment_at', label: '评论里 @ 谁', type: 'text', value: cfg.comment_at || '', help: '留空 = 不发评论' },
        { key: 'read_subtitles', label: '读字幕', type: 'boolean', value: cfg.read_subtitles !== false },
        { key: 'read_comments', label: '读评论', type: 'boolean', value: cfg.read_comments !== false },
        {
          key: 'report_detail',
          label: '日报详略',
          type: 'select',
          value: cfg.report_detail || 'full',
          options: [
            ['full', '完整'],
            ['thin', '薄版'],
            ['off', '不写']
          ]
        },
        { key: 'off_peak_only', label: '只在谷时跑', type: 'boolean', value: cfg.off_peak_only !== false }
      ];
    },

    setRules(patch) {
      const cfg = readConfig();
      if (!cfg) return { ok: false, note: '没有找到 bili-duty 配置' };
      const next = structuredClone(cfg);
      const applied = [];

      for (const [key, raw] of Object.entries(patch || {})) {
        if (!RULE_KEYS.has(key)) continue;
        if (key === 'enabled') {
          next.enabled = asBool(raw);
        } else if (key === 'schedule.mode') {
          const mode = String(raw);
          if (!['manual', 'daily', 'weekly'].includes(mode)) return { ok: false, note: `计划只能是 manual / daily / weekly` };
          next.schedule = { ...(next.schedule || {}), mode };
        } else if (key === 'schedule.at') {
          const at = String(raw);
          if (!/^\d{2}:\d{2}$/.test(at)) return { ok: false, note: '时间格式应为 HH:MM' };
          next.schedule = { ...(next.schedule || {}), at };
        } else if (key === 'keywords') {
          const list = Array.isArray(raw) ? raw : String(raw).split('\n');
          next.keywords = list.map((s) => String(s).trim()).filter(Boolean);
        } else if (key === 'max_items_per_run') {
          const n = Number(raw);
          if (!Number.isFinite(n)) return { ok: false, note: '每轮条数应为数字' };
          next.max_items_per_run = Math.max(1, Math.min(10, Math.round(n)));
        } else if (key === 'report_detail') {
          if (!['full', 'thin', 'off'].includes(String(raw))) return { ok: false, note: '日报详略只能是 full / thin / off' };
          next.report_detail = String(raw);
        } else if (['auto_comment', 'read_subtitles', 'read_comments', 'off_peak_only'].includes(key)) {
          next[key] = asBool(raw);
        } else if (key === 'comment_at') {
          next.comment_at = String(raw ?? '').trim();
        }
        applied.push(key);
      }

      if (!applied.length) return { ok: false, note: '没有可应用的字段' };
      const backup = writeConfig(next);
      return { ok: true, backup, applied, note: `已保存（${applied.join('、')}）` };
    },

    async diary() {
      const files = listFiles(outDir, (name) => /^\d{4}-\d{2}-\d{2}\.md$/.test(name)).sort((a, b) =>
        b.name.localeCompare(a.name)
      );
      return files.slice(0, 3).map((f) => {
        const date = f.name.replace(/\.md$/, '');
        const body = readText(f.file).replace(/^#\s+[^\n]*\n+/, '');
        return { date, source: 'B 站日报', title: `B 站日报 · ${date}`, body, kind: 'report' };
      });
    }
  };
}
