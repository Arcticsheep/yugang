import { parseClock } from '../adapters/util.js';

export function checkConflicts({ plugins = [] }) {
  const conflicts = [];
  const byId = Object.fromEntries(plugins.map((p) => [p.id, p]));
  const bili = byId['bili-duty'];
  const tieba = byId['tieba-duty'];
  const whale = byId['whale'];
  const bf = bili?.facts || {};
  const tf = tieba?.facts || {};
  const wf = whale?.facts || {};

  if (bili?.installed && bf.enabled && bf.auto_comment) {
    conflicts.push({
      id: 'bili-auto-comment',
      level: 'warn',
      title: 'B 站自动评论开着',
      detail: bf.comment_at
        ? `自动评论会 @ ${bf.comment_at}。平台对 AI 评论治理很严，建议默认关闭。`
        : '自动评论开着但没填「@ 谁」，可能不会发评论；建议直接关掉。',
      fix: { label: '关闭自动评论', type: 'rules', plugin: 'bili-duty', patch: { auto_comment: false } }
    });
  }

  const tiebaOutbound = ['autoReply', 'allowNewThread', 'allowSubReply', 'allowMentionReply'].filter((k) => tf[k]);
  if (tieba?.installed && tiebaOutbound.length) {
    const labels = { autoReply: '回帖', allowNewThread: '发新帖', allowSubReply: '楼中楼', allowMentionReply: '回复 @' };
    conflicts.push({
      id: 'tieba-outbound',
      level: 'warn',
      title: '贴吧不是纯只读了',
      detail: `已开：${tiebaOutbound.map((k) => labels[k]).join('、')}。贴吧是逆向页面，频繁请求和公开回复都有风控；只读最稳。`,
      fix: {
        label: '切回只读',
        type: 'rules',
        plugin: 'tieba-duty',
        patch: { autoReply: false, allowNewThread: false, allowSubReply: false, allowMentionReply: false }
      }
    });
  }

  if (bili?.installed && bf.enabled && whale?.installed && wf.enabled) {
    conflicts.push({
      id: 'double-browse',
      level: 'warn',
      title: '两个插件都在刷 B 站',
      detail: 'whale 和 bili-duty 同号自动浏览会重复、抢额度、撞风控。建议只留一个主动浏览者。',
      fix: { label: '停用 bili-duty', type: 'toggle', plugin: 'bili-duty', enabled: false }
    });
  }

  if (bili?.installed && bf.enabled && bf.schedule?.mode !== 'manual' && tf.autoRun) {
    const a = parseClock(bf.schedule?.at);
    const b = Number(tf.runHour) * 60;
    if (a !== null && Number.isFinite(b)) {
      const diff = Math.abs(a - b);
      const distance = Math.min(diff, 1440 - diff);
      if (distance <= 30) {
        conflicts.push({
          id: 'schedule-overlap',
          level: 'info',
          title: '两个任务会在相近时间唤醒会话',
          detail: `bili-duty ${bf.schedule.at} 与贴吧 ${tf.runHour}:00 相差不到 30 分钟，可能同时抢会话和模型额度。`,
          fix: null
        });
      }
    }
  }

  return conflicts;
}
