import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createVariant, variantOptions } from '../variants.mjs';
import { readGlb } from '../pack-glb.mjs';
import { measureSource } from '../reference.mjs';

function rigFixture() {
  const views = [], accessors = [], parts = [];
  let length = 0;
  const accessor = (values, type, width, componentType = 5126) => {
    const bytes = Buffer.alloc(values.length * (componentType === 5123 ? 2 : 4));
    values.forEach((v, i) => componentType === 5123 ? bytes.writeUInt16LE(v, i * 2) : bytes.writeFloatLE(v, i * 4));
    const pad = (4 - length % 4) % 4; parts.push(Buffer.alloc(pad)); length += pad;
    views.push({ buffer: 0, byteOffset: length, byteLength: bytes.length }); parts.push(bytes); length += bytes.length;
    accessors.push({ bufferView: views.length - 1, componentType, count: values.length / width, type });
    return accessors.length - 1;
  };
  const position = accessor([-.55, 1.7, 0, .1, .02, 0, .55, .8, 0], 'VEC3', 3);
  accessors[position].min = [-.55, .02, 0]; accessors[position].max = [.55, 1.7, 0];
  const normal = accessor([0, 0, 1, 0, 0, 1, 0, 0, 1], 'VEC3', 3);
  const joints = accessor([3, 0, 0, 0, 4, 0, 0, 0, 2, 0, 0, 0], 'VEC4', 4, 5123);
  const weights = accessor([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 'VEC4', 4);
  const inverse = [];
  for (const [x, y] of [[0, 0], [0, 1], [0, 1], [0, 1.5], [.1, 1], [-.1, 1],
    [-.15, 1.4], [.15, 1.4], [-.1, .55], [-.1, .1], [-.3, 1.2], [-.45, 1], [.1, .55], [.1, .1]]) {
    inverse.push(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -x, -y, 0, 1);
  }
  const bind = accessor(inverse, 'MAT4', 16);
  const times = accessor([0, 1], 'SCALAR', 1); accessors[times].min = [0]; accessors[times].max = [1];
  const movement = accessor([0, 0, 0, 0, .1, 0], 'VEC3', 3);
  const doc = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 6] }],
    nodes: [{ name: 'Root', children: [1] }, { name: 'Bip001', translation: [0, 1, 0], children: [2] },
      { name: 'Bip001Pelvis', children: [3, 4, 5, 7, 8] }, { name: 'Bip001Head', translation: [0, .5, 0] },
      { name: 'Bip001LThigh', translation: [.1, 0, 0], children: [13] }, { name: 'Bip001RThigh', translation: [-.1, 0, 0], children: [9] },
      { name: 'Mesh', mesh: 0, skin: 0 },
      { name: 'Bip001RUpperArm', translation: [-.15, .4, 0], children: [11] },
      { name: 'Bip001LUpperArm', translation: [.15, .4, 0] },
      { name: 'Bip001RCalf', translation: [0, -.45, 0], children: [10] }, { name: 'Bip001RFoot', translation: [0, -.45, 0] },
      { name: 'Bip001RForearm', translation: [-.15, -.2, 0], children: [12] }, { name: 'Bip001RHand', translation: [-.15, -.2, 0] },
      { name: 'Bip001LCalf', translation: [0, -.45, 0], children: [14] }, { name: 'Bip001LFoot', translation: [0, -.45, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: position, NORMAL: normal, JOINTS_0: joints, WEIGHTS_0: weights } }] }],
    skins: [{ joints: [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14], inverseBindMatrices: bind }],
    animations: [{ name: 'Idle', channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }],
      samplers: [{ input: times, output: movement, interpolation: 'LINEAR' }] }],
    buffers: [{ byteLength: length }], bufferViews: views, accessors };
  let text = Buffer.from(JSON.stringify(doc)); text = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 32)]);
  const bin = Buffer.concat(parts), header = Buffer.alloc(20), bh = Buffer.alloc(8);
  header.write('glTF'); header.writeUInt32LE(2, 4); header.writeUInt32LE(28 + text.length + bin.length, 8);
  header.writeUInt32LE(text.length, 12); header.writeUInt32LE(0x4e4f534a, 16);
  bh.writeUInt32LE(bin.length); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, text, bh, bin]);
}

function workspace() {
  const temp = process.platform === 'win32' ? path.join(os.tmpdir(), 'opencode') : os.tmpdir();
  fs.mkdirSync(temp, { recursive: true });
  const root = fs.mkdtempSync(path.join(temp, 'wuwa-variant-test-'));
  fs.mkdirSync(path.join(root, 'data'));
  fs.mkdirSync(path.join(root, 'assets/chars/base'), { recursive: true });
  fs.writeFileSync(path.join(root, 'assets/chars/base/base.glb'), rigFixture());
  const manifest = { characters: [{ id: 'base', name: 'Base', file: 'assets/chars/base/base.glb', height: 2,
    physics: 'assets/chars/base/physics.json', colliders: 'assets/chars/base/colliders.json', animation: 'Idle' }] };
  fs.writeFileSync(path.join(root, 'data/characters.json'), JSON.stringify(manifest));
  return root;
}
const options = { source: 'base', id: 'test', name: 'Prueba', headScale: 1.1, legScale: .92 };
function runner(_command, args) {
  const value = (name) => args[args.indexOf(name) + 1];
  const output = value('--out');
  fs.copyFileSync(value('--source'), output);
  fs.writeFileSync(output.replace(/\.glb$/, '.report.json'), JSON.stringify({ originalHeight: 2, testHeight: 1.8, clips: 1 }));
  if (args.includes('--blend')) fs.writeFileSync(value('--blend'), 'blend fixture');
  return { status: 0 };
}

test('Variantes: valida ID, escalas y tipo de opción sin sobrescribir', () => {
  const list = [{ id: 'base', name: 'Base' }];
  assert.equal(variantOptions(options, list).headScale, 1.1);
  for (const change of [{ id: '../fuera' }, { id: 'base' }, { source: 'no-existe' }, { headScale: NaN },
    { headScale: Infinity }, { headScale: '' }, { headScale: null }, { headScale: true },
    { legScale: .49 }, { legScale: 1.51 }, { torsoScale: null }, { hipScale: 2 }, { armScale: 'bad' },
    { reference: {} }, { height: '' }, { height: Infinity }, { blend: 'false' }, { name: '' }]) {
    assert.throws(() => variantOptions({ ...options, ...change }, list));
  }
});

test('Variantes: registra la copia, ajusta altura y conserva el manifiesto público y la base', () => {
  const root = workspace();
  try {
    const base = fs.readFileSync(path.join(root, 'assets/chars/base/base.glb'));
    const original = fs.readFileSync(path.join(root, 'data/characters.json'));
    const { entry } = createVariant({ root, blender: process.execPath, run: runner, log() {}, ...options, blend: true });
    assert.equal(entry.height, 1.8); assert.equal(entry.animation, 'Idle'); assert.equal(entry.colliders, undefined);
    assert.equal(entry.physics, 'assets/chars/base/physics.json');
    assert.ok(fs.existsSync(path.join(root, entry.file)));
    assert.ok(fs.existsSync(path.join(root, 'assets/chars/test/prueba.blend')));
    assert.deepEqual(fs.readFileSync(path.join(root, 'assets/chars/base/base.glb')), base);
    assert.deepEqual(fs.readFileSync(path.join(root, 'data/characters.json')), original);
    const saved = JSON.parse(fs.readFileSync(path.join(root, 'data/characters.local.json')));
    assert.deepEqual(saved.characters.map((c) => c.id), ['base', 'test']);
    assert.throws(() => createVariant({ root, blender: process.execPath, run: runner, ...options }), /ya existe/);
    assert.ok(!fs.readdirSync(path.join(root, 'assets/chars')).some((file) => file.startsWith('.variant-')));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Variantes: fallo de Blender limpia solo el temporal y no registra una copia incompleta', () => {
  const root = workspace();
  try {
    assert.throws(() => createVariant({ root, blender: process.execPath, run: () => ({ status: 1 }), log() {}, ...options }), /Falló/);
    assert.ok(!fs.existsSync(path.join(root, 'data/characters.local.json')));
    assert.deepEqual(fs.readdirSync(path.join(root, 'assets/chars')), ['base']);
    fs.mkdirSync(path.join(root, 'assets/chars/test'));
    assert.throws(() => createVariant({ root, blender: process.execPath, run: runner, ...options }), /carpeta.*existe/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Variantes: referencia recalculada en el servidor y perfil conservado sin imagen', () => {
  const root = workspace();
  try {
    const reference = measureSource(path.join(root, 'assets/chars/base/base.glb'));
    let called;
    const result = createVariant({ root, blender: process.execPath, ...options, height: 1.6, reference,
      run(command, args) { called = args; return runner(command, args); }, log() {} });
    assert.equal(called[called.indexOf('--head-scale')+1], '1');
    assert.equal(called[called.indexOf('--leg-scale')+1], '1');
    assert.equal(result.entry.height, 1.6);
    const profile = JSON.parse(fs.readFileSync(path.join(root, 'assets/chars/test/reference.json'), 'utf8'));
    assert.equal(profile.points.chin[1], reference.points.chin[1]);
    assert.equal(profile.scales.torsoScale, 1);
    assert.equal(profile.image, undefined);
    assert.equal(result.entry.proportions.reference, 'assets/chars/test/reference.json');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Variantes: rechaza un rig incompatible antes de ejecutar Blender', () => {
  const root = workspace();
  try {
    const file = path.join(root, 'assets/chars/base/base.glb');
    const bytes = fs.readFileSync(file); fs.writeFileSync(file, Buffer.from(bytes.toString('latin1').replace('Bip001Head', 'Other_Head'), 'latin1'));
    assert.throws(() => createVariant({ root, blender: process.execPath, run() { assert.fail('No debe ejecutarse'); }, ...options }), /compatible/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Variantes: integración real con Blender, GLB y .blend opcional', { skip: !process.env.WUWA_TEST_BLENDER }, () => {
  const root = workspace();
  try {
    fs.mkdirSync(path.join(root, 'tools'));
    fs.copyFileSync(fileURLToPath(new URL('../manga-proportions.py', import.meta.url)), path.join(root, 'tools/manga-proportions.py'));
    const { entry, report } = createVariant({ root, blender: process.env.WUWA_TEST_BLENDER, log() {}, ...options,
      torsoScale: .95, shoulderScale: 1.1, hipScale: .9, armScale: 1.1, thighScale: 1.02, calfScale: .98, blend: true });
    assert.equal(report.clips, 1); assert.equal(report.joints, 14); assert.ok(report.testHeight < report.originalHeight);
    assert.equal(report.torsoScale, .95); assert.equal(report.calfScale, .98);
    const result = readGlb(path.join(root, entry.file)).json;
    assert.equal(result.animations[0].name, 'Idle');
    assert.ok(fs.statSync(path.join(root, 'assets/chars/test/prueba.blend')).size > 1000);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Blender: materiales del juego y pose frontal sin alterar longitudes', { skip: !process.env.WUWA_TEST_BLENDER }, () => {
  const script = fileURLToPath(new URL('./blender-checks.py', import.meta.url));
  const result = spawnSync(process.env.WUWA_TEST_BLENDER, ['--background', '--factory-startup', '--disable-autoexec',
    '--python-exit-code', '1', '--python', script], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});
