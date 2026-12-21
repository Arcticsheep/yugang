import fs from 'node:fs';
import path from 'node:path';
import { backupFile, readJson, readText, writeJson } from '../core/store.js';
import { asBool, formatShort } from './util.js';

const ID = 'whale';

function getNested(obj, key) {
  return key.split('.').reduce((cur, part) => (cur && typeof cur === 'object' ? cur[part] : undefined), obj);
}

function setNested(obj, key, value) {
  const parts = key.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}

const RULES = [
  { key: 'life.enabled', label: '启用生活系统', type: 'boolean', help: '总开关；关掉后不再自主活动' },
  { key: 'life.requireDraft', label: '发言前先出草稿', type: 'boolean', help: '开启后公开互动走草稿审核，更稳' },
  { key: 'share.enabled', label: '允许分享', type: 'boolean', help: '值得的内容到阈值才分享' },
  { key: 'share.via', label: '分享出口', type: 'select', options: [['dm', '私信'], ['comment', '公开评论 @ 你']], risk: true },
  { key: 'quota.shareDaily', label: '每天最多分享几条', type: 'number', min: 0, max: 20 },
  { key: 'chat.followup', label: '聊后余温', type: 'boolean', help: '回复后过一会儿回看，有话头才接茬' },
  { key: 'chat.dailyMax', label: '每天最多主动聊几次', type: 'number', min: 0, max: 3 },
  { key: 'chat.idle', label: '久未联系主动找你', type: 'boolean' },
  { key: 'chat.idleHours', label: '多久没联系算久', type: 'number', min: 3, max: 168, help: '单位：小时' },
  { key: 'chat.dynamic', label: '允许发公开动态', type: 'boolean', risk: true, help: '默认关闭；平台对 AI 账号治理很严' },
  { key: 'chat.dynamicDailyMax', label: '每天最多几条动态', type: 'number', min: 0, max: 1 },
  { key: 'listen.comment', label: '监听评论回复', type: 'boolean', risk: true, help: '长时间监听是风控头号风险' },
  { key: 'listen.dm', label: '监听主人私信', type: 'boolean' },
  { key: 'listen.allDay', label: '全天监听', type: 'boolean' },
  { key: 'night.skipChance', label: '跳过概率', type: 'number', min: 0, max: 1, help: '0–1；有权利今晚不醒' },
  { key: 'night.maxVideos', label: '每轮最多看几条', type: 'number', min: 1, max: 10 }
];
const RULE_KEYS = new Set(RULES.map((r) => r.key));

export function createWhaleAdapter({ dshHome, audit }) {
  const diaryFile = path.join(dshHome, 'whale-diary.md');
  const configFile = path.join(dshHome, 'bili-whale.config.json');
  const habitsFile = path.join(dshHome, 'whale-habits.json');
  const schedulerFile = path.join(dshHome, 'whale-scheduler.json');
  const lifeDir = path.join(dshHome, 'whale-life');

  const readConfig = () => readJson(configFile, null);

  function writeConfig(cfg) {
    const backup = backupFile(configFile);
    writeJson(configFile, cfg);
    return backup;
  }

  const pluginDir = path.join(dshHome, 'plugins', 'dsh-bili-whale');

  function installed() {
    return (
      fs.existsSync(lifeDir) ||
      fs.existsSync(diaryFile) ||
      fs.existsSync(configFile) ||
      fs.existsSync(habitsFile) ||
      fs.existsSync(path.join(pluginDir, 'package.json'))
    );
  }

  function isEnabled(cfg) {
    if (!cfg) return true;
    return cfg.life?.enabled !== false && cfg.life?.paused !== true;
  }

  function parseDiary() {
    const text = readText(diaryFile);
    if (!text.trim()) return [];
    return text
      .split(/^##\s+/m)
      .slice(1)
      .map((block) => {
        const lines = block.split('\n');
        const heading = (lines.shift() || '').trim();
        const body = lines.join('\n').trim();
        const m = /(\d{4}-\d{2}-\d{2})/.exec(heading);
        return {
          date: m ? m[1] : '',
          source: '鲸鱼日记',
          title: `鲸鱼日记 · ${heading}`,
          body,
          kind: 'diary'
        };
      })
      .filter((item) => item.body);
  }

  return {
    id: ID,
    name: '鲸鱼沙箱',
    kind: 'life',
    toggleable: true,
    description: 'B 站养鱼主线：生物钟、日记、心情与记忆（dsh-bili-whale）',

    async status() {
      if (!installed()) {
        return {
          id: ID,
          name: this.name,
          kind: this.kind,
          installed: false,
          enabled: false,
          state: 'missing',
          statusText: '未安装',
          detail: '倾向主线：装好 dsh-bili-whale 后这里会自动出现日记与记忆',
          lastActivity: null,
          metrics: [],
          capabilities: { toggle: false, rules: false },
          facts: { installed: false, enabled: false }
        };
      }

      const cfg = readConfig();
      if (!cfg) {
        return {
          id: ID,
          name: this.name,
          kind: this.kind,
          installed: true,
          enabled: false,
          state: 'idle',
          statusText: '已安装 · 待配置',
          detail: '已装 dsh-bili-whale；去 DSH「设置 → 养鱼」保存配置并扫码登录后这里会自动亮起',
          lastActivity: null,
          metrics: [{ label: '配置', value: '未生成' }],
          capabilities: { toggle: false, rules: false },
          facts: { installed: true, enabled: false, configured: false }
        };
      }
      const sched = readJson(schedulerFile, null);
      const enabled = isEnabled(cfg);
      const diaryCount = parseDiary().length;
      const shareVia = cfg ? getNested(cfg, 'share.via') : undefined;

      return {
        id: ID,
        name: this.name,
        kind: this.kind,
        installed: true,
        enabled,
        state: enabled ? 'idle' : 'paused',
        statusText: enabled ? '已安装' : '已停用',
        detail: sched?.lastTickAt ? `上次 tick ${formatShort(sched.lastTickAt)}` : '配置来自 ~/.dsh/bili-whale.config.json',
        lastActivity: sched?.lastTickAt || null,
        metrics: [
          { label: '日记', value: `${diaryCount} 篇` },
          { label: '分享', value: shareVia === 'comment' ? '公开评论' : shareVia === 'dm' ? '私信' : '默认' }
        ],
        capabilities: { toggle: !!cfg, rules: !!cfg },
        facts: { installed: true, enabled }
      };
    },

    disable() {
      const cfg = readConfig();
      if (!cfg) return { supported: false };
      const snapshot = {
        paused: cfg.life?.paused === true,
        enabled: cfg.life?.enabled !== false
      };
      if (!snapshot.paused) {
        const next = structuredClone(cfg);
        setNested(next, 'life.paused', true);
        const backup = writeConfig(next);
        audit?.log({ actor: 'console', action: 'plugin.disable', target: ID, detail: `life.paused=true backup=${backup || 'none'}`, ok: true });
      }
      return snapshot;
    },

    enable(snapshot, { explicit = false } = {}) {
      const cfg = readConfig();
      if (!cfg) return { ok: false, note: '没有找到 bili-whale 配置' };
      const next = structuredClone(cfg);
      if (explicit) {
        setNested(next, 'life.paused', false);
        setNested(next, 'life.enabled', true);
      } else if (snapshot && typeof snapshot === 'object') {
        if (snapshot.paused === false) setNested(next, 'life.paused', false);
        if (snapshot.enabled === true) setNested(next, 'life.enabled', true);
      }
      const changed = JSON.stringify(next) !== JSON.stringify(cfg);
      if (changed) {
        const backup = writeConfig(next);
        audit?.log({ actor: 'console', action: 'plugin.enable', target: ID, detail: `backup=${backup || 'none'}`, ok: true });
      }
      return { ok: true, note: changed ? '已开启' : '保持停用' };
    },

    getRules() {
      const cfg = readConfig();
      if (!cfg) return [];
      return RULES.map((rule) => ({ ...rule, value: getNested(cfg, rule.key) }));
    },

    setRules(patch) {
      const cfg = readConfig();
      if (!cfg) return { ok: false, note: '没有找到 bili-whale 配置' };
      const next = structuredClone(cfg);
      const applied = [];

      for (const [key, raw] of Object.entries(patch || {})) {
        if (!RULE_KEYS.has(key)) continue;
        const rule = RULES.find((r) => r.key === key);
        if (rule.type === 'boolean') {
          setNested(next, key, asBool(raw));
        } else if (rule.type === 'select') {
          const allowed = rule.options.map(([v]) => v);
          if (!allowed.includes(String(raw))) return { ok: false, note: `${rule.label} 只能是 ${allowed.join(' / ')}` };
          setNested(next, key, String(raw));
        } else if (rule.type === 'number') {
          const n = Number(raw);
          if (!Number.isFinite(n)) return { ok: false, note: `${rule.label} 应为数字` };
          const min = rule.min ?? -Infinity;
          const max = rule.max ?? Infinity;
          if (n < min || n > max) return { ok: false, note: `${rule.label} 超出范围 ${min}–${max}` };
          setNested(next, key, n);
        }
        applied.push(key);
      }

      if (!applied.length) return { ok: false, note: '没有可应用的字段' };
      const backup = writeConfig(next);
      return { ok: true, backup, applied, note: `已保存（${applied.join('、')}）` };
    },

    async diary() {
      return parseDiary().slice(-6).reverse();
    }
  };
}
