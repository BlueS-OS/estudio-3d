import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readGlb, packGlb } from '../pack-glb.mjs';
import { startUI } from '../wuwa-ui.mjs';

function fixture(json, bin = Buffer.alloc(8)) {
  const text = Buffer.from(JSON.stringify(json));
  const padded = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 32)]);
  const header = Buffer.alloc(20);
  header.write('glTF'); header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + padded.length + bin.length, 8);
  header.writeUInt32LE(padded.length, 12); header.writeUInt32LE(0x4e4f534a, 16);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(bin.length); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, padded, bh, bin]);
}
test('Empaquetado: remapea nodos y buffers; conserva Unicode y originales', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wuwa-test-'));
  try {
    const model = path.join(dir, 'model.glb'); const clip = path.join(dir, 'clip.glb'); const output = path.join(dir, 'out.glb');
    const original = fixture({ asset: { version: '2.0' }, meshes: [{}], nodes: [{ name: 'raíz' }, { name: 'mano' }], buffers: [{ byteLength: 8 }] });
    fs.writeFileSync(model, original);
    fs.writeFileSync(clip, fixture({ asset: { version: '2.0' }, nodes: [{ name: 'mano' }], buffers: [{ byteLength: 8 }], bufferViews: [{ buffer: 0, byteLength: 8 }], accessors: [{ bufferView: 0, componentType: 5126, count: 2, type: 'SCALAR' }], animations: [{ name: 'Saludó', channels: [{ sampler: 0, target: { node: 0, path: 'rotation' } }], samplers: [{ input: 0, output: 0 }] }] }));
    assert.equal(packGlb(model, [clip], output).added, 1);
    const merged = readGlb(output).json;
    assert.equal(merged.animations[0].channels[0].target.node, 1);
    assert.equal(merged.bufferViews[0].byteOffset, 8);
    assert.equal(merged.animations[0].name, 'Saludó');
    assert.deepEqual(fs.readFileSync(model), original);
    const raw = readGlb(clip); raw.json.nodes[0].name = 'incompatible'; fs.writeFileSync(clip, fixture(raw.json));
    assert.throws(() => packGlb(model, [clip], output), /No puedo enlazar/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('Panel local: autenticación, origen y carga de GLB', async () => {
  const ui = await startUI({ open: false });
  const headers = { Authorization: `Bearer ${ui.token}` };
  try {
    assert.equal((await fetch(ui.origin)).status, 200);
    assert.equal((await fetch(`${ui.origin}/api/characters`)).status, 403);
    assert.equal((await fetch(`${ui.origin}/api/characters`, { headers: { ...headers, Origin: 'https://otro.test' } })).status, 403);
    assert.equal((await fetch(`${ui.origin}/api/characters`, { headers })).status, 200);
    const response = await fetch(`${ui.origin}/api/upload`, { method: 'POST', headers, body: fixture({ asset: { version: '2.0' }, meshes: [{}], buffers: [{ byteLength: 8 }] }) });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).meshes, 1);
  } finally { ui.stop(); }
});
