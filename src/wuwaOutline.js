// Parámetros observados en MI_R2T1ZhezhiMd10011*_OL.json (FModel).
// El ancho es relativo: las unidades exactas del shader cocinado no se conocen.
const ZHEZHI = {
  Bangs: { color: '#331a15', width: 0.10 },
  Hair: { width: 0.10 },
  // Con la cara pequeña la cáscara pinta superficies interiores cerca de la
  // boca; limitar esta pasada sin tocar el contorno del pelo ni la textura.
  Face: { color: '#6c5854', width: 0.12, minScreenHeight: 110 },
  Up: { width: 0.12 },
  Down: { width: 0.12 },
};

export function outlineProfileForMaterial(name) {
  const match = /^MI_R2T1ZhezhiMd10011(Bangs|Hair|Face|Up|Down)$/.exec(name || '');
  return match ? ZHEZHI[match[1]] : null;
}

// Histéresis en píxeles físicos para que no parpadee en el umbral de zoom.
export function faceHullVisibleAtSize(heightPixels, wasVisible, threshold = 110) {
  return heightPixels >= threshold + (wasVisible ? -10 : 10);
}
