import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Agents call the CLI by its absolute path, so no PATH setup is needed.
export const LPF = path.join(ROOT, 'bin', 'lpf');
export const PORT = Number(process.env.LPF_PORT || 4242);
export const URL_BASE = process.env.LPF_URL || `http://127.0.0.1:${PORT}`;
