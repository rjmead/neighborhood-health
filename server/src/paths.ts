import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repo root. This file lives in server/src (dev) or server/dist (build); both are two levels down. */
export const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

export const configDir = path.join(repoRoot, 'config');
export const dataDir = path.join(repoRoot, 'data');
export const rawDir = path.join(dataDir, 'raw');
export const defaultDbPath = path.join(dataDir, 'health.db');
