#!/usr/bin/env node
/*
 * Estudio 3D · sistema de importación
 *
 * Un solo punto de entrada para todo el proceso: detecta lo que hay en la
 * carpeta que exporta FModel, convierte el modelo si hace falta, extrae el
 * perfil de física y los colisores de KawaiiPhysics, copia los assets y
 * actualiza `data/characters.local.json`. Al final verifica el resultado.
 *
 *   node tools/wuwa.mjs install "C:\...\R2T1ZhezhiMd10011" --id zhezhi --name Zhezhi
 *   node tools/wuwa.mjs install "C:\...\Zhezhi" --id zhezhi --height 1.68
 *   node tools/wuwa.mjs doctor
 *   node tools/wuwa.mjs doctor --id zhezhi
 *   node tools/wuwa.mjs physics  "ruta/PHYS_Asset.json" --id zhezhi
 *   node tools/wuwa.mjs colliders "ruta/ABP_X_PC"        --id zhezhi
 *
 * Opciones de `install`:
 *   --id <id>            identificador (por defecto, deducido del nombre)
 *   --name <nombre>      nombre visible
 *   --subtitle <texto>   subtítulo (elemento · arma)
 *   --height <metros>    altura final (por defecto 1.75, o la que ya tuviera)
 *   --animation <clip>   clip inicial
 *   --rotation 0,90,0    corrección de orientación en grados
 *   --model <ruta>       forzar el modelo (.glb/.gltf/.uemodel)
 *   --physics <json>     forzar el PhysicsAsset exportado como JSON
 *   --abp <ruta>         forzar el AnimBlueprint (.uasset o sin extensión)
 *   --blender <ruta>     forzar blender.exe
 *   --scale <n>          escala de Unreal a metros (0.01)
 *   --fps <n>            fps de las animaciones (30)
 *   --texture-size <px>  reduce texturas al convertir con Blender
 *   --only <a,b>         al convertir, solo clips cuyo nombre contenga a o b
 *   --no-morph           no exportar morph targets
 *   --no-physics         no tocar physics.json
 *   --no-colliders       no tocar colliders.json
 *   --rig                generar también <id>-rig.blend con Rigify
 *   --clean              vaciar assets/chars/<id> antes de copiar
 *   --dry-run            solo mostrar lo que haría
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { extractColliders } from './kawaii-colliders.mjs';
import { buildProfile } from './physics-profile.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = path.join(ROOT, 'assets', 'chars');
const MANIFEST = path.join(ROOT, 'data', 'characters.local.json');
const PUBLIC_MANIFEST = path.join(ROOT, 'data', 'characters.json');
const SKIP_COPY = /\.(uasset|uexp|ubulk|pak|sig|uemodel|ueanim)$/i;

const out = (line = '') => process.stdout.write(`${line}\n`);
const step = (n, total, title) => out(`\n[${n}/${total}] ${title}`);
const ok = (text) => out(`  OK      ${text}`);
const info = (text) => out(`          ${text}`);
const warn = (text) => out(`  AVISO   ${text}`);
const bad = (text) => { process.exitCode = 1; out(`  ERROR   ${text}`); };

/* ------------------------------------------------------------------ args */

function parseArgs(argv) {
  const result = { _: [], opts: {}, flags: new Set() };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      result._.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    if (eq > 0) {
      result.opts[arg.slice(2, eq)] = arg.slice(eq + 1);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      result.opts[key] = next;
      i += 1;
    } else {
      result.flags.add(key);
    }
  }
  return result;
}

const has = (args, name) => args.flags.has(name);
const get = (args, name, fallback = null) => (args.opts[name] !== undefined ? args.opts[name] : fallback);

/* --------------------------------------------------------------- helpers */

function walk(dir, filter, found = [], depth = 0) {
  if (depth > 14) return found;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, filter, found, depth + 1);
    else if (filter(full)) found.push(full);
  }
  return found;
}

const exists = (p) => {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
};

function sizeMb(file) {
  return `${(fs.statSync(file).size / (1024 * 1024)).toFixed(1)} MB`;
}

function rel(file) {
  return path.relative(ROOT, file).replace(/\\/g, '/');
}

function slug(text) {
  return String(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function readManifest() {
  return JSON.parse(fs.readFileSync(fs.existsSync(MANIFEST) ? MANIFEST : PUBLIC_MANIFEST, 'utf8'));
}

function writeManifest(json) {
  fs.writeFileSync(MANIFEST, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
}

function upsertCharacter(fields) {
  const json = readManifest();
  if (!Array.isArray(json.characters)) json.characters = [];
  const existing = json.characters.find((c) => c.id === fields.id);
  if (existing) {
    Object.assign(existing, fields);
    writeManifest(json);
    return { created: false, entry: existing };
  }
  const entry = {};
  for (const key of ['id', 'name', 'subtitle', 'file', 'physics', 'colliders', 'extraClips', 'height', 'animation', 'credit']) {
    if (fields[key] !== undefined) entry[key] = fields[key];
  }
  for (const [key, value] of Object.entries(fields)) {
    if (!(key in entry)) entry[key] = value;
  }
  json.characters.push(entry);
  writeManifest(json);
  return { created: true, entry };
}

// Actualiza un campo de un personaje que ya existe (physics/colliders sueltos).
// Devuelve false si el id no está en el manifiesto.
function updateExisting(id, fields) {
  const json = readManifest();
  const entry = (json.characters || []).find((c) => c.id === id);
  if (!entry) return false;
  Object.assign(entry, fields);
  writeManifest(json);
  return true;
}

/* ------------------------------------------------------------- detección */

function parseGlb(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.gltf') {
    const buf = fs.readFileSync(file);
    const json = JSON.parse(buf.toString('utf8'));
    return summarizeGltf(json, buf.length);
  }
  // Leer solo la cabecera y el chunk JSON: un GLB con texturas puede pesar
  // cientos de MB y aquí solo hacen falta nombres de clips y de huesos.
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(20);
    if (fs.readSync(fd, header, 0, 20, 0) !== 20 || header.readUInt32LE(0) !== 0x46546c67) {
      throw new Error('no es un GLB válido (falta la firma glTF)');
    }
    const version = header.readUInt32LE(4);
    const chunkLength = header.readUInt32LE(12);
    const chunkType = header.readUInt32LE(16);
    if (chunkType !== 0x4e4f534a) throw new Error('el primer chunk del GLB no es JSON');
    if (chunkLength <= 0 || chunkLength > 256 * 1024 * 1024) throw new Error('chunk JSON inválido');
    const chunk = Buffer.alloc(chunkLength);
    fs.readSync(fd, chunk, 0, chunkLength, 20);
    const text = chunk.toString('utf8').replace(/\u0000+$/g, '');
    const json = JSON.parse(text);
    return { ...summarizeGltf(json, fs.statSync(file).size), version };
  } finally {
    fs.closeSync(fd);
  }
}

function summarizeGltf(json, bytes) {
  const nodes = (json.nodes || []).map((node) => node.name).filter(Boolean);
  const animations = (json.animations || []).map((anim, i) => anim.name || `clip_${i}`);
  return {
    bytes,
    version: 2,
    generator: json.asset?.generator || null,
    clips: animations,
    nodes,
    nodeSet: new Set(nodes),
    meshes: (json.meshes || []).length,
    skins: (json.skins || []).length,
  };
}

function collectFiles(dirs) {
  const files = new Set();
  for (const dir of dirs) {
    if (!exists(dir)) continue;
    if (fs.statSync(dir).isFile()) files.add(path.resolve(dir));
    else for (const file of walk(dir, () => true)) files.add(path.resolve(file));
  }
  return [...files];
}

function pickModel(files, { explicit = null } = {}) {
  if (explicit) {
    const file = path.resolve(explicit);
    if (!exists(file)) throw new Error(`no existe el modelo: ${file}`);
    return { file, ext: path.extname(file).toLowerCase(), explicit: true };
  }

  const models = files.filter((file) => /\.(glb|gltf|uemodel)$/i.test(file));
  if (models.length === 0) return null;
  const hasAnimations = files.some((file) => /\.ueanim$/i.test(file));

  const candidates = models.map((file) => {
    const ext = path.extname(file).toLowerCase();
    const base = path.basename(file);
    let score = 0;
    if (ext === '.glb') {
      let clips = -1;
      try {
        clips = parseGlb(file).clips.length;
      } catch {
        /* GLB ilegible: que decida el resto */
      }
      score = clips > 0 ? 500 : hasAnimations ? 120 : 250;
    } else if (ext === '.gltf') {
      score = 200;
    } else {
      // .uemodel: solo merece la pena si hay .ueanim que añadirle.
      score = hasAnimations ? 400 : 100;
    }
    if (/_lod[1-9]/i.test(base)) score -= 300;
    if (/skeleton/i.test(base)) score -= 350;
    return { file, ext, score, depth: file.split(path.sep).length, size: fs.statSync(file).size };
  });

  candidates.sort((a, b) => b.score - a.score || b.size - a.size || a.depth - b.depth);
  return candidates[0];
}

function pickPhysics(files, { explicit = null } = {}) {
  if (explicit) {
    const file = path.resolve(explicit);
    if (!exists(file)) throw new Error(`no existe el PhysicsAsset: ${file}`);
    return { file, profile: buildProfile(file) };
  }
  const candidates = files.filter((file) => /\.json$/i.test(file) && /phys/i.test(path.basename(file)));
  for (const file of candidates) {
    try {
      return { file, profile: buildProfile(file) };
    } catch {
      /* no es un export de PhysicsAsset */
    }
  }
  return null;
}

function pickAbp(files, { explicit = null, hint = null } = {}) {
  if (explicit) {
    const base = path.resolve(explicit).replace(/\.(uasset|uexp)$/i, '');
    if (!exists(`${base}.uasset`) || !exists(`${base}.uexp`)) {
      throw new Error(`faltan ${path.basename(base)}.uasset/.uexp`);
    }
    return { base, data: extractColliders(base) };
  }

  const candidates = files.filter((file) => /^ABP_.*_PC\.uasset$/i.test(path.basename(file)));
  const scored = [];
  for (const file of candidates) {
    const base = file.replace(/\.uasset$/i, '');
    try {
      const data = extractColliders(base);
      if (!data.colliders?.length) continue;
      let score = data.colliders.length + data.groups.length;
      const name = path.basename(base).toLowerCase();
      if (hint && name.includes(hint.toLowerCase())) score += 1000;
      scored.push({ base, data, score });
    } catch {
      /* el ABP no usa KawaiiPhysics */
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored[0] || null;
}

/* --------------------------------------------------------------- Blender */

function findBlender(explicit) {
  if (explicit) {
    const file = path.resolve(explicit);
    if (exists(file)) return file;
    throw new Error(`no existe blender.exe: ${file}`);
  }
  if (process.env.BLENDER && exists(process.env.BLENDER)) return process.env.BLENDER;

  const toolRoot = 'C:\\Users\\Blue\\Documents\\Herramientas';
  if (exists(toolRoot)) {
    const dirs = fs
      .readdirSync(toolRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^blender-.*-windows-x64$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort()
      .reverse();
    for (const dir of dirs) {
      const file = path.join(toolRoot, dir, 'blender.exe');
      if (exists(file)) return file;
    }
  }

  const where = spawnSync('where', ['blender'], { encoding: 'utf8' });
  if (where.status === 0) {
    const first = where.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first && exists(first)) return first;
  }
  return null;
}

function convertUemodel(model, extras, options) {
  const blender = findBlender(get(options, 'blender'));
  if (!blender) {
    throw new Error(
      'no encuentro blender.exe. Pásalo con --blender "C:\\ruta\\blender.exe" o define BLENDER.',
    );
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wuwa-'));
  const target = path.join(temp, `${path.basename(model, '.uemodel')}.glb`);
  const animFiles = extras.animationFiles || [];
  const animDirs = [...new Set(animFiles.map((file) => path.dirname(file)))];
  const args = [
    '--background',
    '--python',
    path.join(ROOT, 'tools', 'ueformat-to-glb.py'),
    '--',
    '--model',
    model,
    '--out',
    target,
    '--scale',
    String(get(options, 'scale', 0.01)),
    '--fps',
    String(get(options, 'fps', 30)),
  ];
  const materials = get(options, 'materials-from') || extras.materialsFrom;
  if (materials) args.push('--materials-from', path.resolve(materials));
  if (get(options, 'texture-size')) args.push('--texture-size', String(get(options, 'texture-size')));
  if (has(options, 'no-morph')) args.push('--no-morph');
  // `--anim` acepta varias carpetas y las recorre; `--only` filtra por nombre.
  // Van al final para que argparse no se coma los siguientes flags.
  if (animDirs.length) args.push('--anim', ...animDirs);
  if (get(options, 'only')) {
    args.push('--only', ...String(get(options, 'only')).split(',').map((token) => token.trim()).filter(Boolean));
  }

  info(`Blender: ${blender}`);
  info(`Modelo : ${model}`);
  info(`Clips  : ${animFiles.length ? `${animFiles.length} .ueanim` : 'los del glTF'}`);
  if (materials) info(`Texturas: desde ${rel(materials)}`);
  const result = spawnSync(blender, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Blender terminó con código ${result.status}`);
  if (!exists(target)) throw new Error('Blender no generó el GLB');
  return target;
}

function buildRig(glb, out, options = {}) {
  const blender = findBlender(get(options, 'blender'));
  if (!blender) {
    throw new Error('no encuentro blender.exe. Pásalo con --blender "C:\\ruta\\blender.exe".');
  }
  const script = path.join(ROOT, 'tools', 'rigify-character.py');
  info(`Blender: ${blender}`);
  info(`GLB    : ${rel(glb)}`);
  info(`Salida : ${rel(out)}`);
  const result = spawnSync(blender, ['--background', '--python', script, '--', '--glb', glb, '--out', out], {
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`la generación del rig terminó con código ${result.status}`);
  if (!exists(out)) throw new Error('Blender no generó el .blend del rig');
  return out;
}

/* ------------------------------------------------------------------ copia */

function copyTree(source, dest) {
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(source, dest, {
    recursive: true,
    force: true,
    filter: (file) => {
      try {
        return fs.statSync(file).isDirectory() || !SKIP_COPY.test(file);
      } catch {
        return false;
      }
    },
  });
}

function installModel(chosen, dest, options, extras = {}) {
  if (chosen.ext === '.uemodel') {
    // Convertir primero: si Blender falla, no se toca el destino.
    const glb = convertUemodel(chosen.file, extras, options);
    if (has(options, 'clean')) fs.rmSync(dest, { recursive: true, force: true });
    fs.mkdirSync(dest, { recursive: true });
    const target = path.join(dest, path.basename(glb));
    fs.copyFileSync(glb, target);
    return target;
  }
  if (has(options, 'clean')) fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  if (chosen.ext === '.glb') {
    const target = path.join(dest, path.basename(chosen.file));
    fs.copyFileSync(chosen.file, target);
    return target;
  }
  // .gltf + .bin + texturas: hay que conservar la carpeta entera.
  const sourceDir = path.dirname(chosen.file);
  copyTree(sourceDir, dest);
  return path.join(dest, path.relative(sourceDir, chosen.file));
}

/* --------------------------------------------------------------- doctor */

function checkCharacter(character) {
  const report = {
    id: character.id,
    name: character.name,
    errors: [],
    warnings: [],
    model: null,
    physics: null,
    colliders: null,
    extras: [],
  };

  const modelPath = path.join(ROOT, character.file || '');
  if (!character.file) {
    report.errors.push('sin campo "file" en el manifiesto');
  } else if (!exists(modelPath)) {
    report.errors.push(`no existe el modelo ${character.file}`);
  } else {
    try {
      const glb = parseGlb(modelPath);
      const model = {
        path: character.file,
        bytes: glb.bytes,
        clips: glb.clips,
        nodes: glb.nodeSet,
        meshes: glb.meshes,
        skins: glb.skins,
      };
      report.model = model;
      if (glb.skins === 0) report.warnings.push('el GLB no tiene skin (¿es solo la malla?)');
      if (glb.clips.length === 0) report.warnings.push('el GLB no tiene clips');
      if (character.animation && !glb.clips.includes(character.animation)) {
        report.warnings.push(`el clip "${character.animation}" no está en el GLB`);
      }
    } catch (error) {
      report.errors.push(`no se pudo leer el modelo: ${error.message}`);
    }
  }

  const nodes = report.model?.nodes || new Set();

  if (character.physics) {
    const file = path.join(ROOT, character.physics);
    if (!exists(file)) {
      report.errors.push(`no existe ${character.physics}`);
    } else {
      try {
        const profile = JSON.parse(fs.readFileSync(file, 'utf8'));
        const bones = (profile.chains || []).map((chain) => chain.bone);
        const missing = bones.filter((bone) => !nodes.has(bone));
        report.physics = { path: character.physics, chains: bones.length, missing };
        if (missing.length) {
          report.warnings.push(`physics.json: ${missing.length} hueso(s) no están en el GLB`);
        }
      } catch (error) {
        report.errors.push(`physics.json inválido: ${error.message}`);
      }
    }
  } else {
    report.warnings.push('sin physics.json (la física se deduce por nombre)');
  }

  if (character.colliders) {
    const file = path.join(ROOT, character.colliders);
    if (!exists(file)) {
      report.errors.push(`no existe ${character.colliders}`);
    } else {
      try {
        const spec = JSON.parse(fs.readFileSync(file, 'utf8'));
        const groups = spec.groups || [];
        const colliders = groups.flatMap((group) => group.colliders || []);
        const bones = new Set();
        for (const group of groups) for (const bone of group.rootBones || []) bones.add(bone);
        for (const collider of colliders) bones.add(collider.bone);
        const missing = [...bones].filter((bone) => !nodes.has(bone));
        report.colliders = {
          path: character.colliders,
          groups: groups.length,
          colliders: colliders.length,
          missing,
        };
        if (missing.length) {
          report.warnings.push(`colliders.json: ${missing.length} hueso(s) no están en el GLB`);
        }
        if (colliders.length === 0) report.warnings.push('colliders.json no tiene colisores');
      } catch (error) {
        report.errors.push(`colliders.json inválido: ${error.message}`);
      }
    }
  } else {
    report.warnings.push('sin colliders.json (se deducen del esqueleto)');
  }

  for (const clip of character.extraClips || []) {
    const file = path.join(ROOT, clip);
    if (!exists(file)) {
      report.errors.push(`no existe el clip extra ${clip}`);
      continue;
    }
    try {
      const glb = parseGlb(file);
      report.extras.push({ path: clip, bytes: glb.bytes, clips: glb.clips });
      if (glb.clips.length === 0) report.warnings.push(`${clip} no tiene clips`);
      if (report.model) {
        const missing = glb.nodes.filter((node) => !nodes.has(node));
        if (missing.length === glb.nodes.length) {
          report.warnings.push(`${clip}: ningún hueso coincide con el modelo`);
        }
      }
    } catch (error) {
      report.errors.push(`${clip} inválido: ${error.message}`);
    }
  }

  return report;
}

function printCharacterReport(report, verbose = true) {
  const head = `\n${report.id}${report.name ? ` · ${report.name}` : ''}`;
  out(head);
  if (report.model) {
    out(`  modelo      ${report.model.path} (${(report.model.bytes / (1024 * 1024)).toFixed(1)} MB)`);
    out(
      `  malla       ${report.model.meshes} malla(s), ${report.model.skins} skin(s), ${report.model.nodes.size} huesos`,
    );
    out(`  clips       ${report.model.clips.length}${report.model.clips.length ? ` (${report.model.clips.slice(0, 6).join(', ')}${report.model.clips.length > 6 ? '…' : ''})` : ''}`);
  }
  if (report.physics) {
    out(`  fisica      ${report.physics.path} · ${report.physics.chains} cadenas`);
  }
  if (report.colliders) {
    out(
      `  colisores   ${report.colliders.path} · ${report.colliders.groups} grupos, ${report.colliders.colliders} colisores`,
    );
  }
  if (report.extras.length) {
    for (const extra of report.extras) {
      out(`  extra       ${extra.path} · ${extra.clips.length} clip(s)`);
    }
  }
  if (verbose) {
    for (const warning of report.warnings) warn(warning);
    for (const error of report.errors) bad(error);
  }
  if (report.errors.length === 0 && report.warnings.length === 0) ok('sin problemas');
  else if (report.errors.length === 0) out(`  estado      OK con ${report.warnings.length} aviso(s)`);
  else out(`  estado      ${report.errors.length} error(es)`);
}

/* ---------------------------------------------------------------- comandos */

function identityFromPath(p) {
  // `...\FemaleM\Zhezhi\R2T1ZhezhiMd10011` -> { name: 'Zhezhi', hint: 'R2T1ZhezhiMd10011' }
  const parts = path.resolve(p).split(path.sep);
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const match = parts[i].match(/^R2T1([A-Za-z0-9]+?)Md\d+/i);
    if (match) return { name: match[1], hint: parts[i] };
  }
  // `...\FemaleM\Zhezhi-UEmodel` -> Zhezhi
  const base = path.basename(path.resolve(p)).replace(/-?(uemodel|ueformat|gltf|glb|raw|export)$/i, '');
  return { name: base || 'personaje', hint: base };
}

function commandInstall(args) {
  const sourceArgs = args._;
  if (sourceArgs.length === 0) {
    out('uso: node tools/wuwa.mjs install <carpetaExport> [otraCarpeta...] --id <id> [opciones]');
    process.exit(1);
  }
  const sources = sourceArgs.map((source) => path.resolve(source));
  for (const source of sources) {
    if (!exists(source)) {
      bad(`no existe: ${source}`);
      process.exit(1);
    }
  }

  // Identidad: del nombre de la variante (`R2T1ZhezhiMd10011`) sale `zhezhi`.
  let identity = null;
  for (const source of sources) {
    const found = identityFromPath(source);
    if (!identity) identity = found;
    if (/^R2T1/i.test(found.hint)) {
      identity = found;
      break;
    }
  }
  const id = slug(get(args, 'id', identity.name));
  const name = get(args, 'name', identity.name);
  const hint = identity.hint;
  const dest = path.join(ASSETS, id);
  const manifest = readManifest();
  const previous = (manifest.characters || []).find((c) => c.id === id) || null;

  const dirs = sources.map((source) => (fs.statSync(source).isFile() ? path.dirname(source) : source));
  const files = collectFiles(dirs);

  out('Estudio 3D · instalación');
  for (const source of sources) out(`  origen  ${source}`);
  out(`  destino ${rel(dest)}`);
  out(`  id      ${id}`);
  out(`  archivos ${files.length} (${files.filter((f) => /\.ueanim$/i.test(f)).length} .ueanim)`);

  const dry = has(args, 'dry-run');
  const total = has(args, 'rig') ? 6 : 5;
  let modelTarget = null;
  let physicsFile = null;
  let collidersFile = null;

  /* 1 · modelo */
  step(1, total, 'Modelo');
  let chosen = null;
  try {
    chosen = pickModel(files, { explicit: get(args, 'model') });
  } catch (error) {
    bad(error.message);
  }
  if (!chosen) {
    // Instalación de física/colisores sobre un personaje ya instalado.
    const previousFile = previous?.file ? path.join(ROOT, previous.file) : null;
    if (previousFile && exists(previousFile)) {
      chosen = { file: previousFile, ext: path.extname(previousFile).toLowerCase(), explicit: true };
      info(`no hay modelo en el origen; se reutiliza ${previous.file}`);
    } else if (exists(dest)) {
      const existing = pickModel(collectFiles([dest]));
      if (existing) {
        chosen = existing;
        info(`no hay modelo en el origen; se reutiliza ${rel(existing.file)}`);
      }
    }
  }
  if (!chosen) {
    bad('no encontré ningún .glb/.gltf/.uemodel. Pásalo con --model o exporta la malla.');
    warn('seguiré con física/colisores si el personaje ya existe en assets/');
  } else if (chosen.file.startsWith(dest)) {
    modelTarget = chosen.file;
    ok(`modelo ya instalado: ${rel(modelTarget)}`);
  } else if (dry) {
    ok(`modelo detectado: ${rel(chosen.file)} (${sizeMb(chosen.file)}) [dry-run]`);
    modelTarget = path.join(dest, path.basename(chosen.file).replace(/\.uemodel$/i, '.glb'));
  } else {
    try {
      const animationFiles = files.filter((file) => /\.ueanim$/i.test(file));
      const glbs = files
        .filter((file) => /\.(glb|gltf)$/i.test(file) && file !== chosen.file)
        .sort((a, b) => Number(b.endsWith('.glb')) - Number(a.endsWith('.glb')) || fs.statSync(b).size - fs.statSync(a).size);
      modelTarget = installModel(chosen, dest, args, { animationFiles, materialsFrom: glbs[0] || null });
      ok(`${rel(chosen.file)} (${sizeMb(chosen.file)}) -> ${rel(modelTarget)}`);
    } catch (error) {
      bad(error.message);
    }
  }

  /* 2 · física */
  step(2, total, 'Física (PhysicsAsset)');
  if (has(args, 'no-physics')) {
    info('omitida con --no-physics');
  } else {
    try {
      const found = pickPhysics(files, { explicit: get(args, 'physics') });
      if (!found) {
        warn('sin PhysicsAsset JSON en la carpeta; la física se deduce por nombre.');
      } else {
        physicsFile = path.join(dest, 'physics.json');
        info(`origen: ${rel(found.file)} (${found.profile.bones} cadenas)`);
        if (dry) ok(`se escribiría ${rel(physicsFile)} [dry-run]`);
        else {
          fs.mkdirSync(dest, { recursive: true });
          fs.writeFileSync(physicsFile, `${JSON.stringify(found.profile, null, 2)}\n`, 'utf8');
          ok(`${rel(physicsFile)} · ${found.profile.bones} cadenas`);
        }
      }
    } catch (error) {
      bad(error.message);
    }
  }

  /* 3 · colisores */
  step(3, total, 'Colisores (KawaiiPhysics)');
  if (has(args, 'no-colliders')) {
    info('omitidos con --no-colliders');
  } else {
    try {
      const found = pickAbp(files, { explicit: get(args, 'abp'), hint });
      if (!found) {
        warn('sin AnimBlueprint con KawaiiPhysics; se usan las cápsulas deducidas.');
      } else {
        collidersFile = path.join(dest, 'colliders.json');
        const totalColliders = found.data.groups.reduce((sum, group) => sum + (group.colliders?.length || 0), 0);
        info(
          `origen: ${path.basename(found.base)} · ${found.data.groups.length} grupos, ${totalColliders} colisores`,
        );
        if (dry) ok(`se escribiría ${rel(collidersFile)} [dry-run]`);
        else {
          fs.mkdirSync(dest, { recursive: true });
          fs.writeFileSync(collidersFile, `${JSON.stringify(found.data, null, 2)}\n`, 'utf8');
          ok(`${rel(collidersFile)} · ${found.data.groups.length} grupos, ${totalColliders} colisores`);
        }
      }
    } catch (error) {
      bad(error.message);
    }
  }

  /* 4 · manifiesto */
  step(4, total, 'Manifiesto');
  const fileRel = modelTarget && exists(modelTarget) ? rel(modelTarget) : previous?.file || null;
  if (!fileRel) {
    bad('sin modelo no puedo registrar el personaje.');
  } else {
    const rotation = get(args, 'rotation');
    const fields = {
      id,
      name: name || previous?.name || id,
      subtitle: get(args, 'subtitle', previous?.subtitle || 'Wuthering Waves'),
      file: fileRel,
      height: Number(get(args, 'height', previous?.height || 1.75)),
      credit: previous?.credit || 'Modelo extraído de Wuthering Waves · Kuro Games',
    };
    const physicsRel = physicsFile && exists(physicsFile) ? rel(physicsFile) : previous?.physics;
    const collidersRel = collidersFile && exists(collidersFile) ? rel(collidersFile) : previous?.colliders;
    if (physicsRel) fields.physics = physicsRel;
    if (collidersRel) fields.colliders = collidersRel;
    const animation = get(args, 'animation', previous?.animation);
    if (animation) fields.animation = animation;
    if (rotation) {
      const parts = String(rotation).split(/[,\s]+/).filter(Boolean).map(Number);
      if (parts.length === 3 && parts.every(Number.isFinite)) fields.rotation = parts;
      else warn(`rotation ignorada: usa tres números, p. ej. 0,90,0 (recibido: ${rotation})`);
    }
    if (dry) {
      ok(`se registraría '${id}' [dry-run]`);
      info(JSON.stringify(fields));
    } else {
      const { created } = upsertCharacter(fields);
      ok(`'${id}' ${created ? 'añadido' : 'actualizado'} en data/characters.local.json`);
      info(`file=${fields.file}`);
      if (fields.physics) info(`physics=${fields.physics}`);
      if (fields.colliders) info(`colliders=${fields.colliders}`);
    }
  }

  /* 5 · verificación */
  step(5, total, 'Verificación');
  if (dry) {
    info('omitida en dry-run');
  } else {
    const latest = readManifest().characters.find((c) => c.id === id);
    if (!latest) bad('no encontré la entrada recién creada');
    else printCharacterReport(checkCharacter(latest));
  }

  /* 6 · rig Rigify (opcional) */
  if (has(args, 'rig')) {
    step(6, total, 'Rig Rigify');
    if (!modelTarget || !exists(modelTarget)) {
      warn('sin modelo no se puede generar el rig.');
    } else if (dry) {
      info(`se generaría ${rel(path.join(dest, `${id}-rig.blend`))} [dry-run]`);
    } else {
      const outPath = path.join(dest, `${id}-rig.blend`);
      try {
        buildRig(modelTarget, outPath, args);
        ok(`${rel(outPath)} (${sizeMb(outPath)})`);
      } catch (error) {
        bad(error.message);
      }
    }
  }

  out('');
  if (dry) out('Dry-run: no se ha escrito nada.');
  else out(`Listo. Abre http://localhost:5180/?id=${id} (recarga con Ctrl+F5).`);
}

function commandDoctor(args) {
  const only = get(args, 'id');
  const json = readManifest();
  const characters = (json.characters || []).filter((c) => !only || c.id === only);
  if (characters.length === 0) {
    bad(only ? `no hay ningún personaje con id '${only}'` : 'el manifiesto está vacío');
    process.exit(1);
  }

  const reports = characters.map(checkCharacter);
  if (has(args, 'json')) {
    out(
      JSON.stringify(
        reports.map((report) => ({
          id: report.id,
          errors: report.errors,
          warnings: report.warnings,
          clips: report.model?.clips.length ?? 0,
          bones: report.model?.nodes.size ?? 0,
          physics: report.physics ? { chains: report.physics.chains, missing: report.physics.missing } : null,
          colliders: report.colliders
            ? { groups: report.colliders.groups, colliders: report.colliders.colliders, missing: report.colliders.missing }
            : null,
          extras: report.extras.map((extra) => ({ path: extra.path, clips: extra.clips.length })),
        })),
        null,
        2,
      ),
    );
  } else {
    out('Estudio 3D · doctor');
    for (const report of reports) printCharacterReport(report);
    const errors = reports.reduce((sum, report) => sum + report.errors.length, 0);
    const warnings = reports.reduce((sum, report) => sum + report.warnings.length, 0);
    out(`\n${reports.length} personaje(s) · ${errors} error(es) · ${warnings} aviso(s)`);
  }
  process.exit(reports.some((report) => report.errors.length) ? 1 : 0);
}

function commandPhysics(args) {
  const input = args._[0];
  const id = get(args, 'id');
  if (!input || !id) {
    out('uso: node tools/wuwa.mjs physics <physicsAsset.json> --id <id>');
    process.exit(1);
  }
  const profile = buildProfile(path.resolve(input));
  const dest = path.join(ASSETS, slug(id));
  fs.mkdirSync(dest, { recursive: true });
  const file = path.join(dest, 'physics.json');
  fs.writeFileSync(file, `${JSON.stringify(profile, null, 2)}\n`, 'utf8');
  if (updateExisting(slug(id), { physics: rel(file) })) ok(`manifiesto: '${slug(id)}' actualizado`);
  else warn(`'${slug(id)}' no está en el manifiesto; no se actualizó (usa install)`);
  ok(`${rel(file)} · ${profile.bones} cadenas`);
}

function commandColliders(args) {
  const input = args._[0];
  const id = get(args, 'id');
  if (!input || !id) {
    out('uso: node tools/wuwa.mjs colliders <ABP_x_PC> --id <id>');
    process.exit(1);
  }
  const base = path.resolve(input).replace(/\.(uasset|uexp)$/i, '');
  const data = extractColliders(base);
  const dest = path.join(ASSETS, slug(id));
  fs.mkdirSync(dest, { recursive: true });
  const file = path.join(dest, 'colliders.json');
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  if (updateExisting(slug(id), { colliders: rel(file) })) ok(`manifiesto: '${slug(id)}' actualizado`);
  else warn(`'${slug(id)}' no está en el manifiesto; no se actualizó (usa install)`);
  const totalColliders = data.groups.reduce((sum, group) => sum + (group.colliders?.length || 0), 0);
  ok(`${rel(file)} · ${data.groups.length} grupos, ${totalColliders} colisores`);
}

function commandRig(args) {
  const id = slug(get(args, 'id', args._[0] || ''));
  if (!id) {
    out('uso: node tools/wuwa.mjs rig --id <id> [--out <ruta.blend>] [--blender <ruta>]');
    process.exit(1);
  }
  const character = (readManifest().characters || []).find((entry) => entry.id === id);
  if (!character) {
    bad(`'${id}' no está en el manifiesto. Instálalo antes con "install".`);
    process.exit(1);
  }
  const glb = path.join(ROOT, character.file || '');
  if (!exists(glb)) {
    bad(`no existe el modelo ${character.file}`);
    process.exit(1);
  }
  const outPath = path.resolve(get(args, 'out', path.join(ASSETS, id, `${id}-rig.blend`)));
  out(`Estudio 3D · rig Rigify para ${character.name || id}`);
  try {
    buildRig(glb, outPath, args);
    ok(`${rel(outPath)} (${sizeMb(outPath)})`);
    info('Ábrelo en Blender y posa con los controles IK/FK de RIG-' + (character.name || id) + '.');
    info('El addon "WuWa Character Setup" ya deja las colecciones de pelo, falda y cintas.');
  } catch (error) {
    bad(error.message);
    process.exit(1);
  }
}

function help() {
  out(`Estudio 3D · sistema de importación

  node tools/wuwa.mjs install <carpeta> [carpeta...] [opciones]
  node tools/wuwa.mjs ui                  panel con botones (por defecto)
  node tools/wuwa.mjs pack <modelo.glb> <clip.glb> [...] --out <salida.glb>
  node tools/wuwa.mjs doctor [--id <id>] [--json]
  node tools/wuwa.mjs rig --id <id> [--out <ruta.blend>]
  node tools/wuwa.mjs variant --source <id> --id <nuevo-id> [--head-scale 1.10] [--leg-scale 0.92] [--blend]
  node tools/wuwa.mjs variant --source <id> --id <nuevo-id> --reference <puntos.json> [--height 1.60] [--blend]
  node tools/wuwa.mjs physics <json> --id <id>
  node tools/wuwa.mjs colliders <ABP> --id <id>

La carpeta puede ser la exportación de FModel (RAW, glTF o UEFormat), una
subcarpeta o un archivo concreto (.glb/.gltf/.uemodel). Se pueden pasar varias
carpetas para combinar pasadas (por ejemplo, el modelo en 'Zhezhi-UEmodel' y
el AnimBlueprint en la exportación RAW). Detecta solo:
  - el modelo y sus animaciones (.glb/.gltf/.uemodel + .ueanim)
  - el PhysicsAsset exportado como JSON (perfil de física)
  - el AnimBlueprint con nodos de KawaiiPhysics (colisores)

'rig' genera un .blend con Rigify usando el addon WuWa Character Setup ya
instalado en Blender. 'install --rig' lo hace todo de una vez.

Ejemplos:
  node tools/wuwa.mjs install "C:\\...\\FemaleM\\Zhezhi\\R2T1ZhezhiMd10011" --id zhezhi --name Zhezhi --height 1.68
  node tools/wuwa.mjs install "C:\\...\\Zhezhi-UEmodel" "C:\\...\\Zhezhi\\R2T1ZhezhiMd10011" --id zhezhi --texture-size 1024 --rig
  node tools/wuwa.mjs rig --id zhezhi
  node tools/wuwa.mjs doctor --id zhezhi
`);
}

/* -------------------------------------------------------------- ejecución */

const args = parseArgs(process.argv.slice(2));
const command = args._.shift() || 'ui';

try {
  switch (command) {
    case 'variant': {
      const { createVariant } = await import('./variants.mjs');
      const { proportionFields } = await import('./ui/reference-math.mjs');
      createVariant({ root: ROOT, blender: findBlender(get(args, 'blender')),
        source: get(args, 'source'), id: get(args, 'id'), name: args.opts.name,
        ...Object.fromEntries(Object.entries(proportionFields).map(([key, [, flag, fallback]]) => [key, get(args, flag, fallback)])),
        ...(args.opts.reference ? { reference: JSON.parse(fs.readFileSync(args.opts.reference, 'utf8')) } : {}),
        ...(args.opts.height !== undefined ? { height: args.opts.height } : {}), blend: has(args, 'blend') });
      break;
    }
    case 'pack': {
      const { packGlb } = await import('./pack-glb.mjs');
      const [model, ...clips] = args._;
      const target = get(args, 'out');
      if (!model || !clips.length || !target) throw new Error('Uso: pack <modelo.glb> <clip.glb> [...] --out <salida.glb>');
      if (exists(path.resolve(target))) throw new Error('La salida ya existe. Usa otro nombre para conservarla.');
      const result = packGlb(path.resolve(model), clips.map((file) => path.resolve(file)), path.resolve(target));
      ok(`${result.total} animaciones · ${(result.bytes / 1048576).toFixed(1)} MB -> ${target}`);
      break;
    }
    case 'ui': {
      const { startUI } = await import('./wuwa-ui.mjs');
      await startUI({ open: !has(args, 'no-open') });
      break;
    }
    case 'install':
      commandInstall(args);
      break;
    case 'doctor':
      commandDoctor(args);
      break;
    case 'physics':
      commandPhysics(args);
      break;
    case 'colliders':
      commandColliders(args);
      break;
    case 'rig':
      commandRig(args);
      break;
    case 'help':
    case '--help':
    case '-h':
      help();
      break;
    default:
      bad(`comando desconocido: ${command}`);
      help();
      process.exit(1);
  }
} catch (error) {
  bad(error.message || String(error));
  process.exit(1);
}
