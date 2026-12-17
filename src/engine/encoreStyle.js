import { outlineProfileForMaterial } from '../wuwaOutline.js';

// Referencia visual aproximada de encore.moe, no su shader ni sus assets.
// Mantener independiente del perfil WuWa para que los ensayos no lo alteren.
export function encoreOutlineProfile(name) {
  const base = outlineProfileForMaterial(name);
  if (!base) return null;
  if (name.endsWith('Face')) return { ...base, color: '#4c3533', width: 0.10 };
  if (name.endsWith('Bangs')) return { ...base, color: '#261d1b', width: 0.09 };
  if (name.endsWith('Hair')) return { ...base, color: '#242021', width: 0.09 };
  return { ...base, width: 0.095 };
}

export const ENCORE_LIGHTING = Object.freeze({ environment: 0.48, hemisphere: 0.52, key: 1.65, fill: 0.95, rim: 0.65 });
