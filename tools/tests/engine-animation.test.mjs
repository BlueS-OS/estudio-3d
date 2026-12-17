import test from 'node:test';
import assert from 'node:assert/strict';
import { ExpressionEngine, hasBakedSecondary, retargetTracks } from '../../src/engine/animation.js';

const quaternion = (name, angle) => ({
  name: `${name}.quaternion`,
  values: [0, 0, 0, 1, 0, Math.sin(angle / 2), 0, Math.cos(angle / 2)],
});

test('Física horneada: detecta rotación real de pelo, no pistas constantes ni gestos', () => {
  assert.equal(hasBakedSecondary({ tracks: [quaternion('Bone_Hair_01', 0.05)] }), true);
  assert.equal(hasBakedSecondary({ tracks: [quaternion('Bone_Hair_01', 0.01)] }), false);
  assert.equal(hasBakedSecondary({ tracks: [quaternion('Bone_Head', 0.3)] }), false);
});

test('Retarget: conserva morphs y rotaciones, rechaza root motion y escala', () => {
  const position = (name, x) => ({ name: `${name}.position`, values: [x, 0, 0] });
  const bone = { position: { getComponent: () => 0 } };
  const model = { getObjectByName: (name) => name === 'Bone' ? bone : null };
  const rotation = quaternion('Bone', 0.1);
  const morph = { name: 'Face.morphTargetInfluences', values: [0, 1] };
  const tracks = [position('Bone', 0.001), position('Bone', 0.1), position('Other', 0), rotation, morph, { name: 'Bone.scale', values: [1, 1, 1] }];
  assert.deepEqual(retargetTracks({ tracks }, model), [tracks[0], rotation, morph]);
});

test('Expresiones manuales mantienen el estado neutro y pueden mezclarse', () => {
  const mesh = { isMesh: true, morphTargetDictionary: { Blink: 0, Smile: 1 }, morphTargetInfluences: [0.8, 0.4] };
  const model = { traverse: (visit) => visit(mesh) };
  const engine = new ExpressionEngine();
  engine.setup(model);
  assert.deepEqual(mesh.morphTargetInfluences, [0, 0]);
  engine.set('Blink');
  assert.deepEqual(mesh.morphTargetInfluences, [1, 0]);
  engine.setWeight('Smile', 0.4);
  mesh.morphTargetInfluences[0] = 0; // simula un mixer que anima el morph
  engine.apply();
  assert.deepEqual(mesh.morphTargetInfluences, [1, 0.4]);
  assert.equal(engine.selected, null);
  engine.set(null);
  assert.deepEqual(mesh.morphTargetInfluences, [0, 0]);
  engine.animated = true;
  mesh.morphTargetInfluences[1] = 0.75;
  engine.apply();
  assert.equal(mesh.morphTargetInfluences[1], 0.75);
  engine.setWeight('Smile', 0.25);
  assert.equal(engine.animated, false);
  assert.equal(mesh.morphTargetInfluences[1], 0.25);
});
