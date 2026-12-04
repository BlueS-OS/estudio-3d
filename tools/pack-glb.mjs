import fs from 'node:fs';
import path from 'node:path';

export function readGlb(file) {
  const data = fs.readFileSync(file);
  if (data.length < 20 || data.toString('ascii', 0, 4) !== 'glTF' || data.readUInt32LE(4) !== 2 || data.readUInt32LE(8) !== data.length) {
    throw new Error('El archivo no es un GLB 2 válido.');
  }
  let json;
  let bin = Buffer.alloc(0);
  for (let offset = 12; offset + 8 <= data.length;) {
    const size = data.readUInt32LE(offset);
    const type = data.readUInt32LE(offset + 4);
    const end = offset + 8 + size;
    if (end > data.length) throw new Error('GLB truncado.');
    const chunk = data.subarray(offset + 8, end);
    if (type === 0x4e4f534a) json = JSON.parse(chunk.toString('utf8').replace(/\0+$/, ''));
    if (type === 0x004e4942) bin = chunk;
    offset = end;
  }
  if (!json) throw new Error('El GLB no tiene JSON.');
  if ((json.buffers || []).some((buffer) => buffer.uri)) throw new Error('Este GLB tiene buffers externos. Usa recursos incrustados.');
  return { json, bin };
}

export function describeGlb(file) {
  const { json } = readGlb(file);
  return { clips: (json.animations || []).map((clip) => clip.name || '(sin nombre)'), meshes: (json.meshes || []).length };
}

// Solo añade datos y remapea animaciones por nombre exacto; no reexporta la malla.
export function packGlb(model, clips, output) {
  const targetPath = path.resolve(output).toLowerCase();
  if ([model, ...clips].some((file) => path.resolve(file).toLowerCase() === targetPath)) {
    throw new Error('La salida no puede sobrescribir un archivo original.');
  }
  const { json, bin } = readGlb(model);
  if (!(json.meshes || []).length) throw new Error('El modelo no contiene mallas.');
  const names = new Map();
  (json.nodes || []).forEach((node, index) => {
    if (!node.name) return;
    if (names.has(node.name)) names.set(node.name, null);
    else names.set(node.name, index);
  });
  json.bufferViews ||= [];
  json.accessors ||= [];
  json.animations ||= [];
  const parts = [bin];
  let length = bin.length;
  let added = 0;
  const clipNames = new Set(json.animations.map((clip) => clip.name));
  for (const file of clips) {
    const source = readGlb(file);
    if (!source.json.animations?.length) throw new Error('Un archivo seleccionado no tiene animaciones.');
    const pad = (4 - length % 4) % 4;
    if (pad) { parts.push(Buffer.alloc(pad)); length += pad; }
    const base = length;
    parts.push(source.bin);
    length += source.bin.length;
    const views = new Map();
    const accessors = new Map();
    const copyView = (index) => {
      if (views.has(index)) return views.get(index);
      const view = structuredClone(source.json.bufferViews?.[index]);
      if (!view || (view.buffer || 0) !== 0 || view.extensions) throw new Error('Buffer de animación no compatible.');
      view.buffer = 0;
      view.byteOffset = base + (view.byteOffset || 0);
      const target = json.bufferViews.push(view) - 1;
      views.set(index, target);
      return target;
    };
    const copyAccessor = (index) => {
      if (accessors.has(index)) return accessors.get(index);
      const accessor = structuredClone(source.json.accessors?.[index]);
      if (!accessor || accessor.extensions) throw new Error('Accessor de animación no compatible.');
      if (accessor.bufferView !== undefined) accessor.bufferView = copyView(accessor.bufferView);
      if (accessor.sparse) {
        accessor.sparse.indices.bufferView = copyView(accessor.sparse.indices.bufferView);
        accessor.sparse.values.bufferView = copyView(accessor.sparse.values.bufferView);
      }
      const target = json.accessors.push(accessor) - 1;
      accessors.set(index, target);
      return target;
    };
    for (const raw of source.json.animations) {
      const animation = structuredClone(raw);
      for (const channel of animation.channels) {
        const name = source.json.nodes?.[channel.target.node]?.name;
        const target = names.get(name);
        if (target === undefined || target === null || channel.target.extensions) {
          throw new Error(`No puedo enlazar el hueso «${name || '(sin nombre)'}». Usa clips del mismo personaje.`);
        }
        channel.target.node = target;
      }
      for (const sampler of animation.samplers) {
        sampler.input = copyAccessor(sampler.input);
        sampler.output = copyAccessor(sampler.output);
      }
      const label = animation.name || 'Animación';
      let suffix = 2;
      animation.name = label;
      while (clipNames.has(animation.name)) animation.name = `${label} (${suffix++})`;
      clipNames.add(animation.name);
      json.animations.push(animation);
      added++;
    }
  }
  json.buffers = [{ byteLength: length }];
  const text = Buffer.from(JSON.stringify(json), 'utf8');
  const textPad = Buffer.alloc((4 - text.length % 4) % 4, 32);
  const binaryPad = Buffer.alloc((4 - length % 4) % 4);
  const header = Buffer.alloc(20);
  header.write('glTF');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + text.length + textPad.length + length + binaryPad.length, 8);
  header.writeUInt32LE(text.length + textPad.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  const binaryHeader = Buffer.alloc(8);
  binaryHeader.writeUInt32LE(length + binaryPad.length);
  binaryHeader.writeUInt32LE(0x004e4942, 4);
  fs.writeFileSync(output, Buffer.concat([header, text, textPad, binaryHeader, ...parts, binaryPad]));
  return { added, total: json.animations.length, bytes: fs.statSync(output).size };
}
