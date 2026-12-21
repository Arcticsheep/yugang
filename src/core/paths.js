import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const PROJECT_ROOT = path.resolve(HERE, '..', '..');
export const WEB_DIR = path.join(PROJECT_ROOT, 'src', 'web');
export const DEFAULT_DSH_HOME = path.join(os.homedir(), '.dsh');
export const DEFAULT_DATA_DIR = path.join(PROJECT_ROOT, 'data');
export const DEFAULT_PORT = Number(process.env.YUGANG_PORT || 4318);
