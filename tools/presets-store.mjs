import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { normalizePreset } from './ui/presets.mjs';

export function readPresets(file) {
  if (!fs.existsSync(file)) return { revision: null, presets: [] };
  const raw = fs.readFileSync(file, 'utf8');
  const data = JSON.parse(raw);
  if (data.version !== 1 || !Array.isArray(data.presets) || data.presets.length > 100) throw new Error('El archivo local de presets no es válido. Consérvalo y revisa su formato antes de guardar.');
  const presets = data.presets.map(normalizePreset);
  if (new Set(presets.map((p) => p.name)).size !== presets.length) throw new Error('El archivo local tiene nombres de preset duplicados.');
  return { revision: crypto.createHash('sha256').update(raw).digest('hex'), presets };
}

export function writePresets(file, { revision, presets } = {}) {
  const previous = readPresets(file);
  if (revision !== previous.revision) throw new Error('Los presets cambiaron en otro panel. Recarga antes de guardar para no sobrescribirlos.');
  if (!Array.isArray(presets) || presets.length > 100) throw new Error('Máximo 100 presets.');
  const normalized = presets.map(normalizePreset);
  if (new Set(normalized.map((p) => p.name)).size !== normalized.length) throw new Error('Hay nombres de preset duplicados.');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify({ version: 1, presets: normalized }, null, 2)}\n`, 'utf8');
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
  return readPresets(file);
}
