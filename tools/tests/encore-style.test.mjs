import test from 'node:test';
import assert from 'node:assert/strict';
import { encoreOutlineProfile, ENCORE_LIGHTING } from '../../src/engine/encoreStyle.js';
import { outlineProfileForMaterial } from '../../src/wuwaOutline.js';

test('Encore: perfil propio sin mutar WuWa ni aplicarse a otros personajes', () => {
  const name = 'MI_R2T1ZhezhiMd10011Face';
  assert.equal(encoreOutlineProfile(name).width, 0.10);
  assert.equal(outlineProfileForMaterial(name).width, 0.12);
  assert.equal(encoreOutlineProfile(name).minScreenHeight, 110);
  assert.equal(encoreOutlineProfile('MI_R2T1LiliMd10011Face'), null);
  assert.ok(ENCORE_LIGHTING.key > ENCORE_LIGHTING.rim);
});
