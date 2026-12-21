import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHub } from '../src/core/hub.js';

test('Hub 使用 SQLite，并自动迁移旧 hub.json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yugang-hub-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'hub.json'),
      JSON.stringify({
        tasks: [
          {
            id: 't1',
            title: '旧待办',
            dueAt: null,
            status: 'open',
            source: 'console',
            createdAt: '2026-12-01T00:00:00.000Z',
            doneAt: null
          }
        ],
        notes: [{ id: 'n1', text: '旧笔记', createdAt: '2026-12-01T00:00:00.000Z' }]
      })
    );

    const hub = createHub({ dataDir: dir });
    assert.ok(fs.existsSync(path.join(dir, 'hub.db')));
    assert.equal(hub.listTasks().length, 1);
    assert.equal(hub.listTasks()[0].title, '旧待办');
    assert.equal(hub.listNotes()[0].text, '旧笔记');

    const task = hub.addTask({ title: '新待办', dueAt: '2026-12-17T07:00' });
    assert.ok(task.id);
    assert.equal(hub.listTasks().length, 2);
    assert.equal(hub.completeTask(task.id).status, 'done');
    assert.equal(hub.completeTask('missing'), null);

    const note = hub.addNote({ text: '明早七点体检' });
    assert.ok(note.id);
    assert.ok(hub.search('体检').some((r) => r.type === 'note'));
    assert.ok(hub.search('新待办').some((r) => r.type === 'task'));

    const hub2 = createHub({ dataDir: dir });
    assert.equal(hub2.listTasks().length, 2);
    assert.equal(hub2.listNotes().length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
