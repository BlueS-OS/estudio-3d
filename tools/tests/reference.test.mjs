import { test } from 'node:test';
import assert from 'node:assert/strict';
import { referenceMetrics, fitReference, normalizeReference, referenceSteps } from '../ui/reference-math.mjs';
import { measureDocument } from '../reference.mjs';

const reference = { width: 1200, height: 1200, filename: 'frontal.jpg', points: {
  crown: [142, 165], chin: [143, 300], shoulderLeft: [79, 350], shoulderRight: [204, 350],
  hipLeft: [103, 572], hipRight: [181, 572], knee: [116, 800], ankle: [129, 1020],
  elbow: [60, 477], wrist: [45, 616], floor: [132, 1096],
} };

test('Referencia: proporciones independientes de resolución y márgenes', () => {
  const other = { ...reference, width: 3000, height: 3000,
    points: Object.fromEntries(Object.entries(reference.points).map(([key, [x, y]]) => [key, [x*2+100, y*2+200]])) };
  const a = referenceMetrics(reference), b = referenceMetrics(other);
  for (const key of Object.keys(a)) assert.ok(Math.abs(a[key]-b[key]) < 1e-10, key);
  assert.deepEqual(fitReference(reference, other).scales, { legScale: 1, ...Object.fromEntries(Object.keys(a).map((key) => [key, 1])) });
});

test('Referencia: valida puntos, orientación y valores; no recorta cambios extremos', () => {
  for (const change of [{ height: 0 }, { width: Infinity }, { points: {} },
    { points: { ...reference.points, knee: [100, NaN] } },
    { points: { ...reference.points, hipLeft: [250, 572] } },
    { points: { ...reference.points, ankle: [129, 650] } }]) {
    assert.throws(() => referenceMetrics({ ...reference, ...change }));
  }
  const wide = { ...reference, preserveArms: false, points: { ...reference.points, shoulderRight: [350, 350] } };
  assert.throws(() => fitReference(reference, wide), /fuera del rango/);
  assert.deepEqual(Object.keys(normalizeReference({ ...reference, injected: 'no' })).sort(), ['filename', 'height', 'points', 'preserveArms', 'version', 'width']);
  assert.throws(() => normalizeReference({ ...reference, preserveArms: 'yes' }), /casilla/);
  assert.equal(referenceSteps.length, 11);
});

test('Referencia: conserva brazos y hombros por defecto; ajuste completo solo al desactivar la protección', () => {
  const target = { ...reference, points: { ...reference.points, shoulderLeft: [60, 350], shoulderRight: [223, 350], wrist: [45, 640] } };
  const safe = fitReference(reference, target).scales;
  assert.equal(safe.armScale, 1); assert.equal(safe.shoulderScale, 1);
  const full = fitReference(reference, { ...target, preserveArms: false }).scales;
  assert.ok(full.shoulderScale > 1); assert.ok(full.armScale > 1);
});

test('Referencia: obtiene landmarks del rig con matrices jerárquicas', () => {
  const nodes = [{ name: 'Root', children: [1] }, { name: 'Bip001', translation: [0, 1, 0], children: [2] },
    { name: 'Bip001Pelvis', children: [3, 4, 5, 6, 7] },
    { name: 'Bip001Head', translation: [0, .6, 0] },
    { name: 'Bip001RThigh', translation: [-.1, 0, 0], children: [8] },
    { name: 'Bip001LThigh', translation: [.1, 0, 0] },
    { name: 'Bip001RUpperArm', translation: [-.15, .4, 0], children: [10] },
    { name: 'Bip001LUpperArm', translation: [.15, .4, 0] },
    { name: 'Bip001RCalf', translation: [0, -.45, 0], children: [9] },
    { name: 'Bip001RFoot', translation: [0, -.45, 0] },
    { name: 'Bip001RForearm', translation: [-.15, -.2, 0], children: [11] },
    { name: 'Bip001RHand', translation: [-.15, -.2, 0] },
    { mesh: 0, skin: 0 }];
  const doc = { nodes, meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ min: [-.55, 0, -.1], max: [.55, 1.8, .1] }] };
  const data = measureDocument(doc), metrics = referenceMetrics(data);
  assert.ok(Math.abs(metrics.torsoScale - .4/1.8) < 1e-8);
  assert.ok(Math.abs(metrics.headScale - .2/1.8) < 1e-8);
  assert.ok(Math.abs(metrics.calfScale - .45/1.8) < 1e-8);
  assert.equal(data.points.floor[1], 1000);
  assert.throws(() => measureDocument({ ...doc, nodes: [{ ...nodes[0], children: [0] }, ...nodes.slice(1)] }), /Jerarquía/);
  assert.throws(() => measureDocument({ ...doc, accessors: [{}] }), /límites/);
});
