import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePreset } from '../ui/presets.mjs';
import { proportionFields } from '../ui/reference-math.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPresets, writePresets } from '../presets-store.mjs';
import { startUI } from '../wuwa-ui.mjs';

const preset = { version: 1, name: 'Manga suave', scales: Object.fromEntries(Object.keys(proportionFields).map((key) => [key, 1])), height: null };
test('Presets: validación estricta y JSON portable sin campos adicionales', () => {
  assert.deepEqual(normalizePreset(JSON.parse(JSON.stringify(preset))), preset);
  assert.deepEqual(normalizePreset({ ...preset, injected: 'no' }), preset);
  assert.notEqual(normalizePreset(preset).scales, preset.scales);
  for (const bad of [null, {}, { ...preset, version: 2 }, { ...preset, name: '' }, { ...preset, name: 'a'.repeat(81) },
    { ...preset, scales: {} }, { ...preset, scales: { ...preset.scales, armScale: '1' } },
    { ...preset, scales: { ...preset.scales, headScale: NaN } }, { ...preset, scales: { ...preset.scales, legScale: 1.6 } },
    { ...preset, height: 10 }, { ...preset, height: '1.6' }]) assert.throws(() => normalizePreset(bad));
});

test('Presets: guardado atómico y rechazo de revisiones obsoletas o datos corruptos', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wuwa-presets-')), file = path.join(dir, 'presets.json');
  try {
    assert.deepEqual(readPresets(file), { revision: null, presets: [] });
    const saved = writePresets(file, { revision: null, presets: [preset] });
    assert.equal(saved.presets[0].name, preset.name); assert.ok(saved.revision);
    const before = fs.readFileSync(file, 'utf8');
    assert.throws(() => writePresets(file, { revision: null, presets: [] }), /otro panel/);
    assert.throws(() => writePresets(file, { revision: saved.revision, presets: [preset, preset] }), /duplicados/);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.deepEqual(writePresets(file, { revision: saved.revision, presets: [] }).presets, []);
    fs.writeFileSync(file, 'corrupto');
    assert.throws(() => writePresets(file, { revision: null, presets: [] }));
    assert.equal(fs.readFileSync(file, 'utf8'), 'corrupto');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Presets: API autenticada y persistencia al reiniciar el servidor/puerto', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wuwa-presets-')), presetFile = path.join(dir, 'presets.json');
  let ui = await startUI({ open: false, presetFile });
  try {
    assert.equal((await fetch(`${ui.origin}/api/presets`)).status, 403);
    let headers = { Authorization: `Bearer ${ui.token}`, 'Content-Type': 'application/json' };
    const first = await fetch(`${ui.origin}/api/presets`, { method: 'POST', headers, body: JSON.stringify({ revision: null, presets: [preset] }) });
    assert.equal(first.status, 200);
    assert.equal((await fetch(`${ui.origin}/api/presets`, { method: 'POST', headers, body: JSON.stringify({ revision: null, presets: [] }) })).status, 400);
    ui.stop(); ui = await startUI({ open: false, presetFile });
    headers = { Authorization: `Bearer ${ui.token}` };
    const after = await (await fetch(`${ui.origin}/api/presets`, { headers })).json();
    assert.deepEqual(after.presets, [preset]);
  } finally { ui.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});
