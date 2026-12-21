import fs from 'node:fs';
import path from 'node:path';
import { makeId } from '../adapters/util.js';
import { ensureDir, readJson } from './store.js';

// node:sqlite 在 Node 22 仍会打印 ExperimentalWarning；只在加载时静音这一条，其它警告照常
const originalEmitWarning = process.emitWarning;
process.emitWarning = (warning, ...args) => {
  const text = typeof warning === 'string' ? warning : warning?.message || '';
  if (/SQLite is an experimental feature/i.test(text)) return;
  return originalEmitWarning.call(process, warning, ...args);
};
const { DatabaseSync } = await import('node:sqlite');
process.emitWarning = originalEmitWarning;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  due_at TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  source TEXT NOT NULL DEFAULT 'console',
  created_at TEXT NOT NULL,
  done_at TEXT,
  reminded_at TEXT
);
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);
`;

function normalize(raw) {
  return {
    tasks: Array.isArray(raw?.tasks) ? raw.tasks : [],
    notes: Array.isArray(raw?.notes) ? raw.notes : []
  };
}

export function createHub({ dataDir }) {
  const file = path.join(dataDir, 'hub.db');
  const legacyFile = path.join(dataDir, 'hub.json');
  ensureDir(dataDir);

  function withDb(fn) {
    const db = new DatabaseSync(file);
    try {
      db.exec('PRAGMA busy_timeout = 2000;');
      return fn(db);
    } finally {
      db.close();
    }
  }

  // 初始化表结构 + 从旧 hub.json 迁移一次
  withDb((db) => {
    db.exec(SCHEMA);
    const columns = db.prepare('PRAGMA table_info(tasks)').all().map((c) => c.name);
    if (!columns.includes('reminded_at')) db.exec('ALTER TABLE tasks ADD COLUMN reminded_at TEXT');
    const migrated = db.prepare('SELECT value FROM meta WHERE key = ?').get('legacy_migrated');
    if (!migrated && fs.existsSync(legacyFile)) {
      const legacy = normalize(readJson(legacyFile, {}));
      const insertTask = db.prepare(
        'INSERT OR IGNORE INTO tasks (id, title, due_at, status, source, created_at, done_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      const insertNote = db.prepare('INSERT OR IGNORE INTO notes (id, text, created_at) VALUES (?, ?, ?)');
      for (const task of legacy.tasks) {
        if (!task?.id || !task?.title) continue;
        insertTask.run(
          String(task.id),
          String(task.title),
          task.dueAt ?? null,
          task.status === 'done' ? 'done' : 'open',
          String(task.source || 'console'),
          String(task.createdAt || new Date().toISOString()),
          task.doneAt ?? null
        );
      }
      for (const note of legacy.notes) {
        if (!note?.id || !note?.text) continue;
        insertNote.run(String(note.id), String(note.text), String(note.createdAt || new Date().toISOString()));
      }
      db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('legacy_migrated', new Date().toISOString());
    }
  });

  const TASK_COLUMNS =
    'id, title, due_at AS dueAt, status, source, created_at AS createdAt, done_at AS doneAt, reminded_at AS remindedAt';

  return {
    file,

    listTasks() {
      return withDb((db) => db.prepare(`SELECT ${TASK_COLUMNS} FROM tasks ORDER BY created_at DESC, id DESC`).all());
    },

    listNotes() {
      return withDb((db) => db.prepare('SELECT id, text, created_at AS createdAt FROM notes ORDER BY created_at DESC, id DESC').all());
    },

    addTask({ title, dueAt = null, source = 'console' }) {
      const clean = String(title || '').trim();
      if (!clean) return null;
      const task = {
        id: makeId('t'),
        title: clean,
        dueAt: dueAt || null,
        status: 'open',
        source: String(source || 'console'),
        createdAt: new Date().toISOString(),
        doneAt: null,
        remindedAt: null
      };
      withDb((db) => {
        db.prepare('INSERT INTO tasks (id, title, due_at, status, source, created_at, done_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
          task.id,
          task.title,
          task.dueAt,
          task.status,
          task.source,
          task.createdAt,
          task.doneAt
        );
      });
      return task;
    },

    completeTask(id) {
      const now = new Date().toISOString();
      const changes = withDb((db) =>
        db.prepare("UPDATE tasks SET status = 'done', done_at = ? WHERE id = ? AND status = 'open'").run(now, String(id))
      ).changes;
      if (!changes) return null;
      return withDb((db) => db.prepare(`SELECT ${TASK_COLUMNS} FROM tasks WHERE id = ?`).get(String(id)));
    },

    reopenTask(id) {
      const changes = withDb((db) =>
        db.prepare("UPDATE tasks SET status = 'open', done_at = NULL, reminded_at = NULL WHERE id = ? AND status = 'done'").run(String(id))
      ).changes;
      if (!changes) return null;
      return withDb((db) => db.prepare(`SELECT ${TASK_COLUMNS} FROM tasks WHERE id = ?`).get(String(id)));
    },

    markReminded(id) {
      const now = new Date().toISOString();
      const changes = withDb((db) =>
        db.prepare("UPDATE tasks SET reminded_at = ? WHERE id = ? AND status = 'open' AND reminded_at IS NULL").run(now, String(id))
      ).changes;
      return changes > 0;
    },

    addNote({ text }) {
      const clean = String(text || '').trim();
      if (!clean) return null;
      const note = { id: makeId('n'), text: clean, createdAt: new Date().toISOString() };
      withDb((db) => {
        db.prepare('INSERT INTO notes (id, text, created_at) VALUES (?, ?, ?)').run(note.id, note.text, note.createdAt);
      });
      return note;
    },

    search(query) {
      const needle = String(query || '').trim().toLowerCase();
      if (!needle) return [];
      const results = [];
      for (const task of this.listTasks()) {
        if (String(task.title || '').toLowerCase().includes(needle)) {
          results.push({
            type: 'task',
            source: '待办',
            title: task.title,
            snippet: task.status === 'done' ? '已完成' : task.dueAt ? `截止 ${task.dueAt}` : '未设截止时间',
            date: task.createdAt
          });
        }
      }
      for (const note of this.listNotes()) {
        if (String(note.text || '').toLowerCase().includes(needle)) {
          results.push({ type: 'note', source: '笔记', title: '记忆片段', snippet: note.text, date: note.createdAt });
        }
      }
      return results;
    }
  };
}
