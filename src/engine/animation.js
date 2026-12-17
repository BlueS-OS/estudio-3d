// Núcleo de animación sin DOM, UI ni renderer. Los visores pueden compartir
// estas reglas sin importar cómo presentan o cargan los personajes.

export function hasBakedSecondary(clip) {
  const threshold = (1.5 * Math.PI) / 180;
  return (clip?.tracks || []).some((track) => {
    const dot = track.name.lastIndexOf('.');
    if (dot < 0) return false;
    const path = track.name.slice(dot + 1);
    const boneName = track.name.slice(0, dot);
    if (path !== 'quaternion' || !/Bone_(Hair|Piao|Skirt)/i.test(boneName)) return false;
    const values = track.values;
    if (!values || values.length < 8) return false;
    const [x0, y0, z0, w0] = values;
    for (let i = 4; i + 3 < values.length; i += 4) {
      const cosine = Math.abs(x0 * values[i] + y0 * values[i + 1] + z0 * values[i + 2] + w0 * values[i + 3]);
      if (2 * Math.acos(Math.min(1, cosine)) > threshold) return true;
    }
    return false;
  });
}

export function retargetTracks(clip, model) {
  const tracks = [];
  for (const track of clip.tracks) {
    const dot = track.name.lastIndexOf('.');
    if (dot < 0) continue;
    const path = track.name.slice(dot + 1);
    const boneName = track.name.slice(0, dot);
    if (path === 'scale') continue;
    if (path === 'position') {
      const bone = model?.getObjectByName(boneName);
      if (!bone || track.values.length < 3) continue;
      let offset = 0;
      for (let i = 0; i < 3; i++) {
        offset = Math.max(offset, Math.abs(track.values[i] - bone.position.getComponent(i)));
      }
      if (offset > 0.005) continue;
    }
    tracks.push(track);
  }
  return tracks;
}

export class ExpressionEngine {
  constructor() {
    this.expressions = new Map();
    this.weights = new Map();
    this.selected = null;
    this.animated = false;
  }

  setup(model) {
    this.expressions.clear();
    this.weights.clear();
    model.traverse((obj) => {
      if (!obj.isMesh || !obj.morphTargetDictionary || !obj.morphTargetInfluences) return;
      for (const [name, index] of Object.entries(obj.morphTargetDictionary)) {
        if (!this.expressions.has(name)) this.expressions.set(name, []);
        this.expressions.get(name).push({ mesh: obj, index });
      }
    });
    // Preserva el modo actual: valores manuales neutros, incluso si el GLB
    // llegó con morphs activos. Un futuro modo automático será explícito.
    this.set(null);
  }

  set(name) {
    this.animated = false;
    const entries = name ? this.expressions.get(name) : null;
    this.weights.clear();
    for (const [expressionName, list] of this.expressions) {
      this.weights.set(expressionName, 0);
      for (const { mesh, index } of list) mesh.morphTargetInfluences[index] = 0;
    }
    if (entries) {
      this.weights.set(name, 1);
      for (const { mesh, index } of entries) mesh.morphTargetInfluences[index] = 1;
    }
    this.selected = entries ? name : null;
  }

  weight(name) {
    return this.weights.get(name) || 0;
  }

  setWeight(name, weight) {
    const entries = this.expressions.get(name);
    if (!entries) return;
    this.animated = false;
    const value = Math.min(1, Math.max(0, Number(weight) || 0));
    this.weights.set(name, value);
    for (const { mesh, index } of entries) mesh.morphTargetInfluences[index] = value;
    this.selected = null;
  }

  apply() {
    if (this.animated) return; // deja que el mixer aplique pistas de morph
    for (const [name, value] of this.weights) {
      for (const { mesh, index } of this.expressions.get(name) || []) {
        mesh.morphTargetInfluences[index] = value;
      }
    }
  }
}
