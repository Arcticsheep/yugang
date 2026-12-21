import assert from 'node:assert/strict';
import test from 'node:test';
import { checkConflicts } from '../src/core/conflicts.js';

function plugin(id, overrides = {}) {
  return { id, installed: true, enabled: true, facts: {}, metrics: [], ...overrides };
}

test('干净配置没有冲突', () => {
  const conflicts = checkConflicts({
    plugins: [
      plugin('bili-duty', { facts: { enabled: true, auto_comment: false, schedule: { mode: 'manual', at: '12:30' } } }),
      plugin('tieba-duty', { facts: { autoRun: false, autoReply: false, allowNewThread: false, allowSubReply: false, allowMentionReply: false, runHour: 21 } }),
      plugin('whale', { installed: false, facts: {} })
    ]
  });
  assert.equal(conflicts.length, 0);
});

test('B 站自动评论触发警告并给出修复', () => {
  const conflicts = checkConflicts({
    plugins: [
      plugin('bili-duty', { facts: { enabled: true, auto_comment: true, comment_at: '主人', schedule: { mode: 'manual', at: '12:30' } } })
    ]
  });
  const c = conflicts.find((x) => x.id === 'bili-auto-comment');
  assert.ok(c);
  assert.equal(c.level, 'warn');
  assert.deepEqual(c.fix.patch, { auto_comment: false });
});

test('贴吧回帖/新帖会触发只读警告', () => {
  const conflicts = checkConflicts({
    plugins: [
      plugin('tieba-duty', { facts: { autoReply: true, allowNewThread: true, allowSubReply: false, allowMentionReply: false, autoRun: false, runHour: 21 } })
    ]
  });
  const c = conflicts.find((x) => x.id === 'tieba-outbound');
  assert.ok(c);
  assert.equal(c.fix.patch.autoReply, false);
  assert.equal(c.fix.patch.allowNewThread, false);
});

test('whale 与 bili-duty 同时开启会报双刷冲突', () => {
  const conflicts = checkConflicts({
    plugins: [
      plugin('bili-duty', { facts: { enabled: true, auto_comment: false, schedule: { mode: 'manual', at: '12:30' } } }),
      plugin('whale', { facts: { installed: true, enabled: true } })
    ]
  });
  const c = conflicts.find((x) => x.id === 'double-browse');
  assert.ok(c);
  assert.equal(c.fix.type, 'toggle');
  assert.equal(c.fix.plugin, 'bili-duty');
});

test('定时时间相近会提示抢会话', () => {
  const conflicts = checkConflicts({
    plugins: [
      plugin('bili-duty', { facts: { enabled: true, auto_comment: false, schedule: { mode: 'daily', at: '21:10' } } }),
      plugin('tieba-duty', { facts: { autoRun: true, autoReply: false, allowNewThread: false, allowSubReply: false, allowMentionReply: false, runHour: 21 } })
    ]
  });
  const c = conflicts.find((x) => x.id === 'schedule-overlap');
  assert.ok(c);
  assert.equal(c.level, 'info');
});
