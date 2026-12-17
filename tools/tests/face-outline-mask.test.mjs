import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFaceOutlineMask, parseFaceOutlineData } from '../../src/engine/faceOutlineMask.js';

const bytes = new ArrayBuffer(8 + 2 * 16);
const view = new DataView(bytes);
view.setUint32(0, 0x3147465a, true);
view.setUint32(4, 2, true);
view.setFloat32(8, 0.02, true);
view.setFloat32(12, 1.36, true);
view.setFloat32(16, 0.03, true);
view.setUint8(20, 0);
view.setFloat32(24, -0.02, true);
view.setFloat32(28, 1.40, true);
view.setFloat32(32, 0.04, true);
view.setUint8(36, 255);

const position = {
  itemSize: 3,
  count: 2,
  getComponent(i, axis) { return [[0.02, 1.36, 0.03], [-0.02, 1.40, 0.04]][i][axis]; },
};

test('Máscara facial: valida cada posición antes de aplicar el ancho', () => {
  assert.deepEqual([...parseFaceOutlineMask(bytes, position)], [0, 1]);
  assert.equal(parseFaceOutlineMask(bytes, { ...position, count: 3 }), null);
  assert.equal(parseFaceOutlineMask(bytes, { ...position, getComponent: () => 99 }), null);
  assert.equal(parseFaceOutlineMask(bytes.slice(0, -1), position), null);
  const broken = bytes.slice(0);
  new DataView(broken).setUint32(0, 0, true);
  assert.equal(parseFaceOutlineMask(broken, position), null);
});

test('Sidecar con normales: valida dirección y conserva canal verde separado', () => {
  const site = new ArrayBuffer(8 + 2 * 28);
  const raw = new DataView(site);
  raw.setUint32(0, 0x314e465a, true);
  raw.setUint32(4, 2, true);
  for (let i = 0; i < 2; i++) {
    const offset = 8 + i * 28;
    for (let axis = 0; axis < 3; axis++) raw.setFloat32(offset + axis * 4, position.getComponent(i, axis), true);
    raw.setUint8(offset + 12, i ? 255 : 0);
    raw.setFloat32(offset + 16, 1, true);
  }
  assert.deepEqual([...parseFaceOutlineData(site, position).normal], [1, 0, 0, 1, 0, 0]);
  assert.deepEqual([...parseFaceOutlineData(site, position).green], [0, 1]);
  raw.setFloat32(24, 0, true); // primera normal degenerada
  assert.equal(parseFaceOutlineData(site, position), null);
});
