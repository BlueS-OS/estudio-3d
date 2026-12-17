// Máscara de ancho facial opcional: vértices en orden del GLB, sin tocar el
// archivo original ni el COLOR_0 que multiplica la textura de la cara.
export function parseFaceOutlineMask(buffer, position) {
  return parseFaceOutlineData(buffer, position)?.green ?? null;
}

export function parseFaceOutlineData(buffer, position) {
  if (!buffer || !position || position.itemSize !== 3) return null;
  const view = new DataView(buffer);
  if (view.byteLength < 8) return null;
  const magic = view.getUint32(0, true);
  if (magic !== 0x3147465a && magic !== 0x314e465a) return null; // ZFG1 o ZFN1
  const count = view.getUint32(4, true);
  const stride = magic === 0x314e465a ? 28 : 16;
  if (count !== position.count || view.byteLength !== 8 + count * stride) return null;
  const green = new Float32Array(count);
  const normal = stride === 28 ? new Float32Array(count * 3) : null;
  for (let i = 0; i < count; i++) {
    const offset = 8 + i * stride;
    for (let axis = 0; axis < 3; axis++) {
      const expected = view.getFloat32(offset + axis * 4, true);
      const actual = position.getComponent(i, axis);
      if (!Number.isFinite(expected) || !Number.isFinite(actual) || Math.abs(expected - actual) > 1e-5) return null;
    }
    green[i] = view.getUint8(offset + 12) / 255;
    if (normal) {
      let lengthSquared = 0;
      for (let axis = 0; axis < 3; axis++) {
        const value = view.getFloat32(offset + 16 + axis * 4, true);
        if (!Number.isFinite(value)) return null;
        normal[i * 3 + axis] = value;
        lengthSquared += value * value;
      }
      if (Math.abs(lengthSquared - 1) > 0.01) return null;
    }
  }
  return { green, normal };
}
