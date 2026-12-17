import { test } from 'node:test';
import assert from 'node:assert/strict';
import { outlineProfileForMaterial } from '../../src/wuwaOutline.js';

test('Solo los materiales originales de Zhezhi usan el perfil WuWa', () => {
  assert.deepEqual(outlineProfileForMaterial('MI_R2T1ZhezhiMd10011Bangs'), { color: '#331a15', width: 0.10 });
  assert.deepEqual(outlineProfileForMaterial('MI_R2T1ZhezhiMd10011Face'), { color: '#6c5854', width: 0.12 });
  assert.deepEqual(outlineProfileForMaterial('MI_R2T1ZhezhiMd10011Hair'), { width: 0.10 });
  assert.equal(outlineProfileForMaterial('MI_R2T1ZhezhiMd10011Eye'), null);
  assert.equal(outlineProfileForMaterial('MI_R2T1LiliMd10011Hair'), null);
  assert.equal(outlineProfileForMaterial('MI_R2T1ZhezhiMd10011Hair_OL'), null);
});
