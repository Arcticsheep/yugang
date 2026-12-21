import fs from 'node:fs';
import path from 'node:path';
import { ensureDir } from './store.js';

export function createAudit(dataDir) {
  const file = path.join(dataDir, 'audit.jsonl');
  ensureDir(dataDir);

  return {
    file,
    log(entry) {
      const line = JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n';
      try {
        fs.appendFileSync(file, line, 'utf8');
      } catch {
        // 审计写入失败不阻断主流程
      }
    },
    read(limit = 30) {
      const max = Math.max(1, Math.min(500, Number(limit) || 30));
      try {
        const lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
        return lines
          .slice(-max)
          .reverse()
          .map((line) => {
            try {
              return JSON.parse(line);
            } catch {
              return null;
            }
          })
          .filter(Boolean);
      } catch {
        return [];
      }
    }
  };
}
