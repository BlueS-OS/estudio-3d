import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

/*
 * Importación de poses externas.
 *
 * Formatos:
 *   - .bvh  → captura de movimiento (Rokoko, Blender, conversiones de Mixamo).
 *   - .glb / .gltf / .vrma → se toma la primera animación del archivo.
 *
 * La pose se devuelve como una lista de deltas en espacio mundo:
 *   mundo_nuevo = delta * mundo_reposo
 *
 * Así se puede aplicar a un rig distinto (Mixamo, VRM, Unreal Bip001) sin
 * copiar cuaterniones locales, que dependen de los ejes de cada hueso.
 */

const TARGETS = {
  hips: 'Bip001Pelvis',
  spine: 'Bip001Spine',
  spine1: 'Bip001Spine1',
  spine2: 'Bip001Spine2',
  neck: 'Bip001Neck',
  head: 'Bip001Head',
  shoulder: (side) => `Bip001${side}Clavicle`,
  upperArm: (side) => `Bip001${side}UpperArm`,
  lowerArm: (side) => `Bip001${side}Forearm`,
  hand: (side) => `Bip001${side}Hand`,
  upperLeg: (side) => `Bip001${side}Thigh`,
  lowerLeg: (side) => `Bip001${side}Calf`,
  foot: (side) => `Bip001${side}Foot`,
  toe: (side) => `Bip001${side}Toe0`,
};

const CENTER_BONES = new Set(['hips', 'spine', 'spine1', 'spine2', 'neck', 'head']);
const IGNORE = /twist|elbow|knee|helper|pole|finger|thumb|index|middle|ring|pinky|breast|jaw|eye|tongue|teeth|weapon|\bik|prop|attach|camera|light/;

// Nombres de rigs MMD/PMX (Blender MMD Tools, VRM japoneses, etc.).
const MMD_BONES = {
  センター: 'center',
  腰: 'waist',
  下半身: 'hips',
  上半身: 'spine',
  上半身2: 'spine2',
  首: 'neck',
  頭: 'head',
  肩: 'shoulder',
  腕: 'upperArm',
  ひじ: 'lowerArm',
  手首: 'hand',
  足: 'upperLeg',
  ひざ: 'lowerLeg',
  足首: 'foot',
  つま先: 'toe',
  足先EX: 'toe',
};
const MMD_CENTER = new Set(['center', 'waist', 'hips', 'spine', 'spine1', 'spine2', 'neck', 'head']);

function deltaKey(info) {
  return `${info.semantic}:${info.side || ''}`;
}

function matchSemantic(name) {
  if (/^(hips|pelvis)$/.test(name)) return 'hips';
  if (name === 'spine') return 'spine';
  if (/^spine0*1$/.test(name)) return 'spine1';
  if (/^spine0*2$/.test(name)) return 'spine2';
  if (/^spine0*3$/.test(name)) return 'spine2';
  if (/^(chest|upperchest)$/.test(name)) return 'spine2';
  if (/^neck/.test(name)) return 'neck';
  if (/^head/.test(name)) return 'head';
  if (/^(shoulder|clavicle)/.test(name)) return 'shoulder';
  if (/^(upperarm|arm)$/.test(name)) return 'upperArm';
  if (/^(forearm|lowerarm)/.test(name)) return 'lowerArm';
  if (/^hand/.test(name)) return 'hand';
  if (/^(upleg|upperleg|thigh)/.test(name)) return 'upperLeg';
  if (/^(lowerleg|calf|shin)/.test(name)) return 'lowerLeg';
  if (/^leg$/.test(name)) return 'lowerLeg';
  if (/^foot/.test(name)) return 'foot';
  if (/^(toe|toebase)/.test(name)) return 'toe';
  return null;
}

// Devuelve { target: 'Bip001LUpperArm'|null, semantic, side } o null.
export function matchBoneName(rawName) {
  const raw = String(rawName || '').trim();

  // Rig MMD/PMX: 腕.L, ひじ.R, 足L (GLTFLoader quita el punto)…
  const mmdSide = /^(.*?)(?:[._])?([LR])$/i.exec(raw);
  const mmdBase = mmdSide ? mmdSide[1] : raw;
  let mmdSemantic = MMD_BONES[mmdBase];
  let deform = false;
  if (!mmdSemantic) {
    // Deform bones de MMD: 足D.L, ひざD.L, 足首D.L… heredan el significado
    // del hueso de control sin la D.
    const withoutD = mmdBase.replace(/D$/i, '');
    if (withoutD !== mmdBase && MMD_BONES[withoutD]) {
      mmdSemantic = MMD_BONES[withoutD];
      deform = true;
    }
  }
  if (mmdSemantic) {
    const side = mmdSide ? mmdSide[2].toUpperCase() : null;
    if (!MMD_CENTER.has(mmdSemantic) && !side) return null;
    const entry = TARGETS[mmdSemantic];
    const target = typeof entry === 'function'
      ? (side ? entry(side) : null)
      : (entry || null);
    return { target, semantic: mmdSemantic, side, deform };
  }

  let name = raw
    .replace(/^mixamorig\d*[:_\s-]*/i, '')
    .replace(/^armature[|:_\s-]*/i, '')
    .replace(/^j[_\s-]?bip[_\s-]?/i, '')
    .replace(/[^a-z0-9]+/gi, '')
    .toLowerCase();

  // Bip001LUpperArm / Bip01Pelvis → luppperarm / pelvis
  name = name.replace(/^(bip001|bip01|bip)/, '');
  if (!name || IGNORE.test(name)) return null;

  let side = null;
  let rest = name;

  const longSide = /^(left|right)(?=[a-z])/.exec(rest);
  if (longSide) {
    side = longSide[1][0].toUpperCase();
    rest = rest.slice(longSide[1].length);
  } else {
    // Prefijos cortos de VRM (J_Bip_L_UpperArm → l + upperarm) y centro (C_).
    const shortSide = /^([lrc])([a-z0-9]+)$/.exec(rest);
    if (shortSide) {
      const candidate = shortSide[2];
      const semantic = matchSemantic(candidate);
      if (semantic && (shortSide[1] !== 'c' || CENTER_BONES.has(semantic))) {
        side = shortSide[1] === 'c' ? null : shortSide[1].toUpperCase();
        rest = candidate;
      }
    }
  }

  const semantic = matchSemantic(rest);
  if (!semantic) return null;
  if (!CENTER_BONES.has(semantic) && !side) return null;

  const entry = TARGETS[semantic];
  const target = typeof entry === 'function' ? (side ? entry(side) : null) : entry;
  return { target: target || null, semantic, side };
}

/* ---------- BVH ---------- */

function tokenizeBvh(text) {
  return String(text)
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter(Boolean);
}

function parseBvhHierarchy(lines) {
  let index = 0;
  while (index < lines.length && !/^HIERARCHY\b/i.test(lines[index])) index += 1;
  if (index >= lines.length) throw new Error('BVH: no encuentro HIERARCHY.');
  index += 1;

  const nodes = [];
  let root = null;

  const skipEndSite = () => {
    index += 1; // "End Site"
    if (lines[index] === '{') index += 1;
    while (index < lines.length && lines[index] !== '}') index += 1;
    if (lines[index] === '}') index += 1;
  };

  const parseNode = (parent) => {
    const header = /^(ROOT|JOINT)\s+(.+)$/i.exec(lines[index] || '');
    if (!header) throw new Error('BVH: se esperaba ROOT o JOINT.');
    index += 1;
    const node = {
      name: header[2].trim(),
      offset: [0, 0, 0],
      channels: [],
      children: [],
      parent,
    };
    nodes.push(node);
    if (!root) root = node;
    if (parent) parent.children.push(node);

    if (lines[index] !== '{') throw new Error('BVH: falta { después de ' + node.name);
    index += 1;
    while (index < lines.length) {
      const line = lines[index];
      if (line === '}') {
        index += 1;
        return node;
      }
      if (/^OFFSET\b/i.test(line)) {
        node.offset = line.split(/\s+/).slice(1).map(Number);
        index += 1;
      } else if (/^CHANNELS\b/i.test(line)) {
        node.channels = line.split(/\s+/).slice(2);
        index += 1;
      } else if (/^(ROOT|JOINT)\b/i.test(line)) {
        parseNode(node);
      } else if (/^End Site\b/i.test(line)) {
        skipEndSite();
      } else {
        index += 1;
      }
    }
    throw new Error('BVH: jerarquía sin cerrar.');
  };

  while (index < lines.length && !/^(ROOT|JOINT)\b/i.test(lines[index])) index += 1;
  parseNode(null);
  return { nodes, root };
}

function bvhLocalQuaternions(nodes, values) {
  const locals = new Map();
  let cursor = 0;

  for (const node of nodes) {
    let rx = 0;
    let ry = 0;
    let rz = 0;
    const order = [];

    for (const channel of node.channels) {
      const value = values[cursor++] ?? 0;
      if (/^Xrotation$/i.test(channel)) {
        rx = THREE.MathUtils.degToRad(value);
        order.push('X');
      } else if (/^Yrotation$/i.test(channel)) {
        ry = THREE.MathUtils.degToRad(value);
        order.push('Y');
      } else if (/^Zrotation$/i.test(channel)) {
        rz = THREE.MathUtils.degToRad(value);
        order.push('Z');
      }
    }

    locals.set(node, new THREE.Quaternion().setFromEuler(
      new THREE.Euler(rx, ry, rz, order.length === 3 ? order.join('') : 'XYZ'),
    ));
  }
  return locals;
}

function bvhWorldQuaternions(root, locals) {
  const world = new Map();
  const walk = (node, parentQuat) => {
    const local = locals.get(node) || new THREE.Quaternion();
    const quat = parentQuat.clone().multiply(local);
    world.set(node, quat);
    for (const child of node.children) walk(child, quat);
  };
  walk(root, new THREE.Quaternion());
  return world;
}

function readBvh(text, { frame = 0 } = {}) {
  const lines = tokenizeBvh(text);
  const { nodes, root } = parseBvhHierarchy(lines);

  let index = lines.findIndex((line) => /^MOTION\b/i.test(line));
  if (index < 0) throw new Error('BVH: no encuentro MOTION.');

  while (index < lines.length && !/^Frames:/i.test(lines[index])) index += 1;
  let frameCount = 0;
  if (index < lines.length) {
    frameCount = Number(lines[index].split(/\s+/)[1]) || 0;
    index += 1;
  }

  let frameTime = 0;
  if (index < lines.length && /^Frame Time:/i.test(lines[index])) {
    frameTime = Number(lines[index].split(/\s+/)[2]) || 0;
    index += 1;
  }

  const channelsPerFrame = nodes.reduce((total, node) => total + node.channels.length, 0);
  const allValues = lines.slice(index).join(' ').split(/\s+/).filter(Boolean).map(Number);
  const frames = [];
  for (let f = 0; f < frameCount; f += 1) {
    const start = f * channelsPerFrame;
    const values = allValues.slice(start, start + channelsPerFrame);
    if (values.length < channelsPerFrame) break;
    frames.push(values);
  }
  if (!frames.length) throw new Error('BVH: no contiene fotogramas de movimiento.');

  const usedFrame = Math.min(Math.max(Math.round(Number(frame) || 0), 0), frames.length - 1);
  const locals = bvhLocalQuaternions(nodes, frames[usedFrame]);
  const world = bvhWorldQuaternions(root, locals);

  const deltas = [];
  const seen = new Set();
  for (const node of nodes) {
    const info = matchBoneName(node.name);
    if (!info) continue;
    const key = deltaKey(info);
    if (seen.has(key)) continue;
    const quat = world.get(node);
    if (!quat) continue;
    seen.add(key);
    deltas.push({
      target: info.target,
      semantic: info.semantic,
      side: info.side,
      worldQuat: quat.clone(),
    });
  }

  return {
    deltas,
    format: 'bvh',
    label: 'BVH',
    frame: usedFrame,
    frameCount: frames.length,
    frameTime,
  };
}

/* ---------- glTF / GLB / VRMA ---------- */

function gltfAnimatedNames(animations) {
  const names = new Set();
  for (const clip of animations || []) {
    for (const track of clip.tracks || []) {
      const dot = track.name.lastIndexOf('.');
      if (dot > 0) names.add(track.name.slice(0, dot));
    }
  }
  return names;
}

function gltfWeightedBones(scene) {
  const weighted = new Set();
  scene.traverse((obj) => {
    if (!obj.isSkinnedMesh || !obj.skeleton || !obj.geometry) return;
    const skinIndex = obj.geometry.attributes?.skinIndex;
    const skinWeight = obj.geometry.attributes?.skinWeight;
    if (!skinIndex || !skinWeight) return;
    const bones = obj.skeleton.bones;
    const count = Math.min(skinIndex.count, skinWeight.count);
    for (let v = 0; v < count; v += 1) {
      const w = [skinWeight.getX(v), skinWeight.getY(v), skinWeight.getZ(v), skinWeight.getW(v)];
      if (w[0] <= 1e-4 && w[1] <= 1e-4 && w[2] <= 1e-4 && w[3] <= 1e-4) continue;
      const index = [skinIndex.getX(v), skinIndex.getY(v), skinIndex.getZ(v), skinIndex.getW(v)];
      for (let k = 0; k < 4; k += 1) {
        if (w[k] > 1e-4) {
          const bone = bones[index[k]];
          if (bone) weighted.add(bone);
        }
      }
    }
  });
  return weighted;
}

function gltfMappedBones(root, animatedNames, weighted = new Set()) {
  const mapped = new Map();
  const hasWeights = weighted.size > 0;
  root.traverse((obj) => {
    if (!obj.isBone && !animatedNames.has(obj.name)) return;
    const info = matchBoneName(obj.name || obj.userData?.originalName || '');
    if (!info) return;
    const key = deltaKey(info);
    const isWeighted = hasWeights ? weighted.has(obj) : true;
    const prev = mapped.get(key);
    // En rigs con huesos de control y deformación (MMD: 足.L / 足D.L) se
    // prefiere el que realmente lleva pesos de piel.
    if (!prev || (!prev.isWeighted && isWeighted)) {
      mapped.set(key, { obj, info, isWeighted });
    }
  });
  return mapped;
}

function gltfWorldQuats(mapped) {
  const result = new Map();
  for (const [key, { obj }] of mapped) {
    result.set(key, obj.getWorldQuaternion(new THREE.Quaternion()));
  }
  return result;
}

function gltfBindQuats(scene) {
  const bind = new Map();
  scene.traverse((obj) => {
    if (!obj.isSkinnedMesh || !obj.skeleton) return;
    obj.skeleton.bones.forEach((bone, index) => {
      if (bind.has(bone)) return;
      const inverse = obj.skeleton.boneInverses?.[index];
      if (!inverse) return;
      const matrix = new THREE.Matrix4().copy(inverse).invert();
      const position = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      matrix.decompose(position, quat, scale);
      bind.set(bone, quat);
    });
  });
  return bind;
}

async function readGltf(file, { time = 0, clipIndex = 0 } = {}) {
  const url = URL.createObjectURL(file);
  try {
    const gltf = await new GLTFLoader().loadAsync(url);
    const scene = gltf.scene || gltf.scenes?.[0];
    if (!scene) throw new Error('El archivo no contiene una escena.');

    scene.updateMatrixWorld(true);
    const animations = gltf.animations || [];
    const mapped = gltfMappedBones(scene, gltfAnimatedNames(animations), gltfWeightedBones(scene));
    if (!mapped.size) {
      throw new Error('No reconozco huesos Mixamo/VRM/Bip001/MMD en este archivo.');
    }

    if (animations.length) {
      const clip = animations[Math.min(Math.max(Number(clipIndex) || 0, 0), animations.length - 1)];
      const rest = gltfWorldQuats(mapped);
      const mixer = new THREE.AnimationMixer(scene);
      const action = mixer.clipAction(clip);
      action.play();
      const usedTime = THREE.MathUtils.clamp(Number(time) || 0, 0, clip.duration);
      mixer.setTime(usedTime);
      scene.updateMatrixWorld(true);

      const deltas = [];
      for (const [key, { obj, info }] of mapped) {
        const before = rest.get(key);
        if (!before) continue;
        const after = obj.getWorldQuaternion(new THREE.Quaternion());
        deltas.push({
          target: info.target,
          semantic: info.semantic,
          side: info.side,
          worldQuat: after.multiply(before.clone().invert()),
        });
      }
      mixer.stopAllAction();

      return {
        deltas,
        format: 'gltf',
        label: clip.name || file.name,
        clipCount: animations.length,
        duration: clip.duration,
        time: usedTime,
      };
    }

    // Archivo estático: se usa la pose de bind del esqueleto como referencia.
    const bind = gltfBindQuats(scene);
    if (!bind.size) {
      throw new Error('El GLB no tiene animaciones ni una pose de esqueleto utilizable.');
    }
    const deltas = [];
    for (const [, { obj, info }] of mapped) {
      const bindQuat = bind.get(obj);
      if (!bindQuat) continue;
      const current = obj.getWorldQuaternion(new THREE.Quaternion());
      deltas.push({
        target: info.target,
        semantic: info.semantic,
        side: info.side,
        worldQuat: current.multiply(bindQuat.clone().invert()),
      });
    }
    if (!deltas.length) {
      throw new Error('El GLB no contiene una pose compatible con este rig.');
    }

    return {
      deltas,
      format: 'gltf-static',
      label: file.name,
      clipCount: 0,
      duration: 0,
      time: 0,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/* ---------- API ---------- */

export async function readPoseFromFile(file, options = {}) {
  if (!file) throw new Error('No hay archivo.');
  const name = String(file.name || '').toLowerCase();
  if (name.endsWith('.bvh')) {
    return readBvh(await file.text(), options);
  }
  if (name.endsWith('.glb') || name.endsWith('.gltf') || name.endsWith('.vrma')) {
    return readGltf(file, options);
  }
  throw new Error('Formato no soportado. Usa .bvh, .glb, .gltf o .vrma.');
}
