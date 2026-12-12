// Medidas 2D orientativas. No reconoce personajes ni reconstruye volúmenes.
export const referenceSteps = [
  ['crown', 'Coronilla (sin el mechón suelto)'], ['chin', 'Barbilla'],
  ['shoulderLeft', 'Centro del hombro a la izquierda de la imagen'],
  ['shoulderRight', 'Centro del hombro a la derecha de la imagen'],
  ['hipLeft', 'Articulación de cadera del lado izquierdo (no la cintura)'],
  ['hipRight', 'Articulación de cadera del lado derecho'],
  ['knee', 'Rodilla del lado izquierdo'], ['ankle', 'Tobillo del mismo lado'],
  ['elbow', 'Codo del lado izquierdo'], ['wrist', 'Muñeca del mismo lado'],
  ['floor', 'Suelo bajo la suela del mismo lado'],
];
export const proportionFields = {
  headScale: ['Cabeza', 'head-scale', 1.1], legScale: ['Piernas (global)', 'leg-scale', .92],
  torsoScale: ['Largo del torso', 'torso-scale', 1], shoulderScale: ['Ancho de hombros', 'shoulder-scale', 1],
  hipScale: ['Separación de caderas', 'hip-scale', 1], armScale: ['Largo de brazos', 'arm-scale', 1],
  thighScale: ['Muslos', 'thigh-scale', 1], calfScale: ['Pantorrillas', 'calf-scale', 1],
};

export function referenceMetrics(data) {
  const { width, height, points } = data || {};
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1 || width > 30000 || height > 30000) {
    throw new Error('Tamaño de imagen no válido.');
  }
  for (const [key, label] of referenceSteps) {
    const p = points?.[key];
    if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite) || p[0] < 0 || p[0] > width || p[1] < 0 || p[1] > height) {
      throw new Error(`Marca correctamente: ${label}.`);
    }
  }
  const p = points, y = (a, b) => (p[a][1] + p[b][1]) / 2;
  const levels = [p.crown[1], p.chin[1], y('shoulderLeft', 'shoulderRight'), y('hipLeft', 'hipRight'), p.knee[1], p.ankle[1], p.floor[1]];
  if (levels.some((v, i) => i && v <= levels[i - 1])) throw new Error('Orden anatómico no válido: revisa barbilla, hombros, cadera, rodilla, tobillo y suelo.');
  const h = p.floor[1] - p.crown[1];
  const distance = (a, b) => Math.hypot(p[a][0] - p[b][0], p[a][1] - p[b][1]);
  const measures = { headScale: (p.chin[1] - p.crown[1]) / h,
    torsoScale: (levels[3] - levels[2]) / h,
    shoulderScale: Math.abs(p.shoulderRight[0] - p.shoulderLeft[0]) / h,
    hipScale: Math.abs(p.hipRight[0] - p.hipLeft[0]) / h,
    armScale: (distance('shoulderLeft', 'elbow') + distance('elbow', 'wrist')) / h,
    thighScale: distance('hipLeft', 'knee') / h, calfScale: distance('knee', 'ankle') / h };
  if (Object.values(measures).some((v) => v < .015 || v > .7)) throw new Error('Medidas degeneradas o pose no frontal. Revisa los puntos.');
  if (p.shoulderLeft[0] >= p.shoulderRight[0] || p.hipLeft[0] >= p.hipRight[0]) throw new Error('Los puntos izquierdo/derecho están intercambiados.');
  return measures;
}

export function normalizeReference(data) {
  referenceMetrics(data);
  if (data.preserveArms !== undefined && typeof data.preserveArms !== 'boolean') throw new Error('La protección de brazos y hombros debe ser una casilla.');
  return { version: 1, filename: String(data.filename || 'referencia').slice(0, 160), width: data.width, height: data.height,
    preserveArms: data.preserveArms !== false,
    points: Object.fromEntries(referenceSteps.map(([key]) => [key, [...data.points[key]]])) };
}

export function fitReference(base, target) {
  const sourceMetrics = referenceMetrics(base), targetMetrics = referenceMetrics(target);
  const scales = { legScale: 1 };
  const outside = [];
  for (const key of Object.keys(sourceMetrics)) {
    if (target.preserveArms !== false && ['armScale', 'shoulderScale'].includes(key)) {
      scales[key] = 1;
      continue;
    }
    const value = Math.round(targetMetrics[key] / sourceMetrics[key] * 1000) / 1000;
    if (value < .5 || value > 1.5) outside.push(`${proportionFields[key][0]}: ${Math.round(value * 100)} %`);
    scales[key] = value;
  }
  if (outside.length) throw new Error(`Ajuste fuera del rango seguro (50–150 %): ${outside.join(', ')}. Revisa puntos y pose; no se recortan los valores automáticamente.`);
  return { scales, sourceMetrics, targetMetrics };
}
