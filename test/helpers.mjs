import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function makeFixture(options = {}) {
  const {
    biliEnabled = true,
    autoComment = false,
    tiebaAutoReply = false,
    tiebaAutoRun = false,
    withWhale = false
  } = options;

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yugang-test-'));
  const dshHome = path.join(root, 'dsh');
  const dataDir = path.join(root, 'data');

  fs.mkdirSync(path.join(dshHome, 'bili-duty', 'out'), { recursive: true });
  fs.mkdirSync(path.join(dshHome, 'tieba-duty', 'reports'), { recursive: true });
  fs.mkdirSync(path.join(dshHome, 'tieba-duty', 'diary'), { recursive: true });

  fs.writeFileSync(
    path.join(dshHome, 'bili-duty', 'config.json'),
    JSON.stringify(
      {
        enabled: biliEnabled,
        keywords: ['DSH', '插件'],
        schedule: { mode: 'manual', at: '12:30', weekdays: [] },
        max_items_per_run: 5,
        auto_comment: autoComment,
        comment_at: '',
        read_subtitles: true,
        read_comments: true,
        report_detail: 'full',
        off_peak_only: true
      },
      null,
      2
    )
  );

  fs.writeFileSync(
    path.join(dshHome, 'bili-duty', 'runs.md'),
    '# runs\n\n| 时间 | 触发 | 结果 | 扫描 | 收取 | 跳过 | 无字幕 | 评论 | 备注 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n| 2026-12-13 19:52:38 | api | ok | 18 | 2 | 16 | 0 | 0 | 第三轮 |\n'
  );
  fs.writeFileSync(path.join(dshHome, 'bili-duty', 'out', '2026-12-13.md'), '# 2026-12-13\n\n值得看：DSH 插件测试报告。');

  fs.writeFileSync(
    path.join(dshHome, 'tieba-duty', 'config.json'),
    JSON.stringify(
      {
        autoRun: tiebaAutoRun,
        valleyOnly: true,
        runHour: 21,
        autoReply: tiebaAutoReply,
        replyPerDay: 5,
        allowSubReply: false,
        allowNewThread: false,
        autoSign: false,
        diaryEnabled: true,
        bars: ['测试吧']
      },
      null,
      2
    )
  );
  fs.writeFileSync(path.join(dshHome, 'tieba-duty', 'hb.json'), JSON.stringify({ pid: 1, at: Date.now() - 3600_000 }));
  fs.writeFileSync(path.join(dshHome, 'tieba-duty', 'state.json'), JSON.stringify({ date: '2026-12-16', replies: 0, lastReplyAt: 0 }));
  fs.writeFileSync(
    path.join(dshHome, 'tieba-duty', 'diary', 'public.md'),
    '\n## 2026-12-07 11:57\n\n今天读到一个关于 DSH 的帖子。\n'
  );
  fs.writeFileSync(path.join(dshHome, 'tieba-duty', 'reports', '2026-12-07.md'), '# 贴吧日报 · 2026-12-07\n\n- 一条帖子');

  if (withWhale) {
    fs.mkdirSync(path.join(dshHome, 'whale-life'), { recursive: true });
    fs.writeFileSync(
      path.join(dshHome, 'bili-whale.config.json'),
      JSON.stringify(
        {
          life: { enabled: true, paused: false, requireDraft: false },
          share: { enabled: true, via: 'dm' },
          quota: { shareDaily: 3 },
          chat: { followup: false, dailyMax: 3, idle: false, idleHours: 3, dynamic: false, dynamicDailyMax: 1 },
          listen: { comment: false, dm: true, allDay: false },
          night: { skipChance: 0.3, maxVideos: 5 }
        },
        null,
        2
      )
    );
    fs.writeFileSync(path.join(dshHome, 'whale-diary.md'), '# 日记\n\n## 2026-12-16 08:00\n\n今天看了一个关于 DSH 的视频。\n');
  }

  return {
    root,
    dshHome,
    dataDir,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true })
  };
}

export function readConfig(fixture, plugin) {
  return JSON.parse(fs.readFileSync(path.join(fixture.dshHome, plugin, 'config.json'), 'utf8'));
}
