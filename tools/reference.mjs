import fs from 'node:fs';
import { referenceMetrics } from './ui/reference-math.mjs';

function multiply(a, b) {
  return Array.from({ length: 16 }, (_, k) => {
    const row = k % 4, col = Math.floor(k / 4);
    return [0, 1, 2, 3].reduce((v, j) => v + a[j * 4 + row] * b[col * 4 + j], 0);
  });
}
function matrix(n) {
  if (n.matrix) return n.matrix;
  let [x, y, z, w] = n.rotation || [0, 0, 0, 1];
  const len = Math.hypot(x, y, z, w); [x, y, z, w] = [x / len, y / len, z / len, w / len];
  const [sx, sy, sz] = n.scale || [1, 1, 1], [tx, ty, tz] = n.translation || [0, 0, 0];
  return [(1-2*(y*y+z*z))*sx, 2*(x*y+z*w)*sx, 2*(x*z-y*w)*sx, 0,
    2*(x*y-z*w)*sy, (1-2*(x*x+z*z))*sy, 2*(y*z+x*w)*sy, 0,
    2*(x*z+y*w)*sz, 2*(y*z-x*w)*sz, (1-2*(x*x+y*y))*sz, 0, tx, ty, tz, 1];
}
const point = (m, p = [0, 0, 0]) => [0, 1, 2].map((r) => m[r]*p[0] + m[4+r]*p[1] + m[8+r]*p[2] + m[12+r]);

export function measureDocument(doc) {
  const nodes = doc.nodes || [], parents = new Map(), worlds = new Map();
  nodes.forEach((n, i) => (n.children || []).forEach((child) => parents.set(child, i)));
  const visiting = new Set();
  function world(i) {
    if (!nodes[i] || visiting.has(i)) throw new Error('Jerarquía GLB inválida.');
    if (!worlds.has(i)) {
      visiting.add(i);
      const m = matrix(nodes[i]); worlds.set(i, parents.has(i) ? multiply(world(parents.get(i)), m) : m);
      visiting.delete(i);
    }
    return worlds.get(i);
  }
  nodes.forEach((_, i) => world(i));
  const position = (name) => {
    const i = nodes.findIndex((n) => n.name === name);
    if (i < 0) throw new Error(`El rig no permite este ajuste: falta ${name}.`);
    return point(world(i));
  };
  const corners = [];
  nodes.forEach((n, i) => {
    if (n.mesh === undefined || n.skin === undefined) return;
    for (const primitive of doc.meshes?.[n.mesh]?.primitives || []) {
      const a = doc.accessors?.[primitive.attributes?.POSITION];
      if (!a?.min || !a?.max) throw new Error('Faltan los límites POSITION del GLB.');
      for (const x of [a.min[0], a.max[0]]) for (const y of [a.min[1], a.max[1]]) for (const z of [a.min[2], a.max[2]]) corners.push(point(world(i), [x, y, z]));
    }
  });
  if (!corners.length) throw new Error('El modelo no tiene una malla con esqueleto.');
  const low = [0, 1, 2].map((i) => Math.min(...corners.map((p) => p[i])));
  const high = [0, 1, 2].map((i) => Math.max(...corners.map((p) => p[i])));
  const h = high[1] - low[1], scale = 1000 / h;
  if (!(h > 0)) throw new Error('El GLB debe estar orientado con Y hacia arriba.');
  const rounded = (n) => Math.round(n * 1e8) / 1e8;
  const project = (p) => [rounded((p[0] - low[0]) * scale), rounded((high[1] - p[1]) * scale)];
  const head = position('Bip001Head');
  const result = { version: 1, width: Math.max(1, rounded((high[0]-low[0])*scale)), height: 1000,
    points: { crown: project([head[0], high[1], head[2]]), chin: project(head),
      shoulderLeft: project(position('Bip001RUpperArm')), shoulderRight: project(position('Bip001LUpperArm')),
      hipLeft: project(position('Bip001RThigh')), hipRight: project(position('Bip001LThigh')),
      knee: project(position('Bip001RCalf')), ankle: project(position('Bip001RFoot')),
      elbow: project(position('Bip001RForearm')), wrist: project(position('Bip001RHand')),
      floor: project([position('Bip001RFoot')[0], low[1], 0]) },
    note: 'Base estimada desde el rig en reposo. La barbilla se aproxima con Bip001Head y la coronilla con los límites de la malla; no son detecciones anatómicas exactas.' };
  referenceMetrics(result);
  return result;
}

export function measureSource(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(20);
    if (fs.readSync(fd, header, 0, 20, 0) !== 20 || header.toString('ascii', 0, 4) !== 'glTF' || header.readUInt32LE(4) !== 2 || header.readUInt32LE(16) !== 0x4e4f534a) throw new Error('Se requiere un GLB 2.0.');
    const length = header.readUInt32LE(12);
    if (length < 1 || length > 64*1024*1024) throw new Error('Cabecera GLB inválida.');
    const text = Buffer.alloc(length);
    if (fs.readSync(fd, text, 0, length, 20) !== length) throw new Error('GLB truncado.');
    return measureDocument(JSON.parse(text.toString('utf8').replace(/\0+$/, '')));
  } finally { fs.closeSync(fd); }
}
