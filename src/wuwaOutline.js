// Parámetros observados en MI_R2T1ZhezhiMd10011*_OL.json (FModel).
// El ancho es relativo: las unidades exactas del shader cocinado no se conocen.
const ZHEZHI = {
  Bangs: { color: '#331a15', width: 0.10 },
  Hair: { width: 0.10 },
  Face: { color: '#6c5854', width: 0.12 }, // ancho heredado: aproximación
  Up: { width: 0.12 },
  Down: { width: 0.12 },
};

export function outlineProfileForMaterial(name) {
  const match = /^MI_R2T1ZhezhiMd10011(Bangs|Hair|Face|Up|Down)$/.exec(name || '');
  return match ? ZHEZHI[match[1]] : null;
}
