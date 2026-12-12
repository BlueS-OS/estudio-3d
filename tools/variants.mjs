import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { packGlb } from './pack-glb.mjs';
import { proportionFields, normalizeReference, fitReference } from './ui/reference-math.mjs';
import { measureSource } from './reference.mjs';

export function variantOptions(data, characters) {
  const validId = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(id);
  if (!validId(data.source) || !characters.some((entry) => entry.id === data.source)) {
    throw new Error('Selecciona un modelo base instalado.');
  }
  if (!validId(data.id)) throw new Error('El ID solo admite letras minúsculas, números y guiones (máximo 64).');
  if (characters.some((entry) => entry.id === data.id)) throw new Error('Ese ID ya existe. Usa otro para conservar los originales.');
  const scale = (value, label, fallback) => {
    const n = value === undefined ? fallback : typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
    if (!Number.isFinite(n) || n < 0.5 || n > 1.5) throw new Error(`${label}: usa un porcentaje entre 50 y 150.`);
    return n;
  };
  if (data.blend !== undefined && typeof data.blend !== 'boolean') throw new Error('La opción .blend debe ser una casilla.');
  const source = characters.find((entry) => entry.id === data.source);
  const name = data.name === undefined ? `${source.name || source.id} · variante` : String(data.name).trim();
  if (!name || name.length > 120) throw new Error('El nombre debe tener entre 1 y 120 caracteres.');
  const result = { source: data.source, id: data.id, name, blend: data.blend === true };
  for (const [key, [label, , fallback]] of Object.entries(proportionFields)) result[key] = scale(data[key], label, fallback);
  if (data.reference !== undefined) result.reference = normalizeReference(data.reference);
  if (data.height !== undefined) {
    const height = typeof data.height === 'number' || (typeof data.height === 'string' && data.height.trim()) ? Number(data.height) : NaN;
    if (!(height > .1 && height < 10)) throw new Error('Altura final no válida. Usa metros o deja el campo vacío.');
    result.height = height;
  }
  return result;
}

// Lee solo el JSON: no carga las texturas para comprobar el tipo de rig.
function checkRig(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(20);
    if (fs.readSync(fd, header, 0, 20, 0) !== 20 || header.toString('ascii', 0, 4) !== 'glTF' || header.readUInt32LE(4) !== 2) {
      throw new Error('El modelo base debe ser un GLB 2.0.');
    }
    const length = header.readUInt32LE(12);
    if (length > 64 * 1024 * 1024 || header.readUInt32LE(16) !== 0x4e4f534a) throw new Error('Cabecera GLB no válida.');
    const buffer = Buffer.alloc(length);
    if (fs.readSync(fd, buffer, 0, length, 20) !== length) throw new Error('GLB truncado.');
    const doc = JSON.parse(buffer.toString('utf8').replace(/\0+$/, ''));
    const jointNames = new Set((doc.skins || []).flatMap((skin) => skin.joints || []).map((i) => doc.nodes?.[i]?.name));
    if (!['Root', 'Bip001', 'Bip001Pelvis', 'Bip001Head', 'Bip001LThigh', 'Bip001RThigh'].every((name) => jointNames.has(name))) {
      throw new Error('Rig no compatible. Esta prueba requiere el esqueleto de Zhezhi/Bip001, no MMD, Mixamo ni el robot.');
    }
  } finally { fs.closeSync(fd); }
}

export function createVariant({ root, blender, run = spawnSync, log = console.log, ...data }) {
  const manifestFile = path.join(root, 'data', 'characters.local.json');
  const publicFile = path.join(root, 'data', 'characters.json');
  const manifest = () => JSON.parse(fs.readFileSync(fs.existsSync(manifestFile) ? manifestFile : publicFile, 'utf8'));
  const initial = manifest();
  const opts = variantOptions(data, initial.characters || []);
  const source = initial.characters.find((entry) => entry.id === opts.source);
  const relative = (file) => path.relative(root, file).replace(/\\/g, '/');
  const assets = path.join(root, 'assets', 'chars');
  const destination = path.join(assets, opts.id);
  if (fs.existsSync(destination)) throw new Error('La carpeta de destino ya existe. Usa otro ID; no se sobrescribe nada.');
  const base = path.resolve(root, source.file || '');
  if (path.extname(base).toLowerCase() !== '.glb') throw new Error('Selecciona un modelo GLB instalado.');
  checkRig(base);
  let referenceFit;
  if (opts.reference) {
    referenceFit = fitReference(measureSource(base), opts.reference);
    Object.assign(opts, referenceFit.scales);
  }
  if (!blender || !fs.existsSync(blender)) throw new Error('No encuentro Blender. Instálalo o define BLENDER con la ruta a blender.exe.');
  fs.mkdirSync(assets, { recursive: true });
  const stage = fs.mkdtempSync(path.join(assets, '.variant-'));
  let moved = false;
  try {
    let model = base;
    if (source.extraClips?.length) {
      model = path.join(stage, 'base-con-clips.glb');
      packGlb(base, source.extraClips.map((file) => path.resolve(root, file)), model);
    }
    const output = path.join(stage, `${opts.id}.glb`);
    const args = ['--background', '--factory-startup', '--disable-autoexec', '--python-exit-code', '1',
      '--python', path.join(root, 'tools', 'manga-proportions.py'), '--', '--source', model, '--out', output];
    for (const [key, [, flag]] of Object.entries(proportionFields)) args.push(`--${flag}`, String(opts[key]));
    if (opts.blend) args.push('--blend', path.join(stage, 'prueba.blend'));
    if (opts.reference && opts.blend) args.push('--reference-pose');
    log(`Creando ${opts.name}: cabeza ${Math.round(opts.headScale * 1000) / 10} %, piernas ${Math.round(opts.legScale * 1000) / 10} %…`);
    const result = run(blender, args, { cwd: root, stdio: 'inherit', windowsHide: true });
    if (result.error || result.status !== 0) throw new Error(result.error?.message || 'Falló la creación. Revisa el informe de Blender; no se ha registrado la variante.');
    const reportFile = path.join(stage, `${opts.id}.report.json`);
    if (!fs.existsSync(output) || !fs.existsSync(reportFile) || (opts.blend && !fs.existsSync(path.join(stage, 'prueba.blend')))) {
      throw new Error('Blender no generó todos los archivos esperados. No se ha registrado la variante.');
    }
    const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
    if (!(report.originalHeight > 0 && Number.isFinite(report.testHeight) && report.testHeight > 0)) throw new Error('Informe de proporciones inválido.');
    report.source = base;
    report.output = path.join(destination, `${opts.id}.glb`);
    if (opts.blend) report.blend = path.join(destination, 'prueba.blend');
    if (opts.reference) {
      report.reference = { ...opts.reference, ...referenceFit };
      fs.writeFileSync(path.join(stage, 'reference.json'), `${JSON.stringify(report.reference, null, 2)}\n`, 'utf8');
    }
    fs.writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    if (model !== base) fs.rmSync(model);
    // Releer tras Blender para no descartar altas hechas durante el proceso.
    const latest = manifest();
    variantOptions(opts, latest.characters || []);
    if (fs.existsSync(destination)) throw new Error('La carpeta de destino apareció durante el proceso. No se ha sobrescrito.');
    const entry = { id: opts.id, name: opts.name,
      subtitle: `Variante · cabeza ${Math.round(opts.headScale * 100)} % · piernas ${Math.round(opts.legScale * 100)} %`,
      file: relative(report.output), height: opts.height ?? Number(((source.height || 1.8) * report.testHeight / report.originalHeight).toFixed(4)),
      proportions: { source: opts.source, ...Object.fromEntries(Object.keys(proportionFields).map((key) => [key, opts[key]])) } };
    if (opts.reference) entry.proportions.reference = relative(path.join(destination, 'reference.json'));
    for (const key of ['animation', 'rotation', 'credit', 'physics', 'groundContact', 'groundOffset', 'voices', 'backgrounds']) {
      if (source[key] !== undefined) entry[key] = source[key];
    }
    // No reutilizar colliders con dimensiones originales: el visor los deduce
    // del nuevo esqueleto. extraClips ya se incorporaron y corrigieron en el GLB.
    latest.characters ||= [];
    latest.characters.push(entry);
    fs.renameSync(stage, destination);
    moved = true;
    const temporaryManifest = `${manifestFile}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporaryManifest, `${JSON.stringify(latest, null, 2)}\n`, 'utf8');
      fs.renameSync(temporaryManifest, manifestFile);
    } finally { fs.rmSync(temporaryManifest, { force: true }); }
    log(`OK: ${report.clips} clips · ${entry.file}`);
    if (opts.blend) log(`Blender: ${relative(report.blend)}`);
    log('Recarga el visor y selecciona la variante en Modelos. Revisa los contactos de manos y pies.');
    return { entry, report };
  } finally {
    // Solo se limpia el temporal creado por esta ejecución, nunca un modelo previo.
    if (!moved) fs.rmSync(stage, { recursive: true, force: true });
  }
}
