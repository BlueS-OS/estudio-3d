#!/usr/bin/env node
/*
 * Extrae los colisores de KawaiiPhysics de un AnimBlueprint de Unreal.
 *
 * WuWa no usa el PhysicsAsset para el pelo, las cintas ni la falda: usa el
 * plugin KawaiiPhysics, y sus límites de colisión (esferas y cápsulas atadas a
 * huesos del cuerpo) viven dentro del propio AnimBlueprint, como propiedades
 * etiquetadas del nodo `AnimGraphNode_KawaiiPhysicsGroup`.
 *
 * Este script lee el paquete crudo (`.uasset` + `.uexp` que exporta FModel en
 * modo RAW), recorre la tabla de nombres y el grafo de animación, y vuelca:
 *
 *   - los grupos de física (huesos raíz + Damping/Stiffness/LimitAngle/DummyBoneLength)
 *   - los colisores (esfera o cápsula, hueso que lo arrastra, radio, longitud y offset)
 *
 * Uso:
 *   node tools/kawaii-colliders.mjs --abp ".../ABP_R2T1ZhezhiMd10011_PC" \
 *        --out assets/chars/zhezhi/colliders.json
 *
 * (--abp sin extensión: se leen `<abp>.uasset` y `<abp>.uexp`.)
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/* ---------------------------------------------------------------- paquete */

function readPackage(abpPath) {
  const uasset = fs.readFileSync(`${abpPath}.uasset`);
  const uexp = fs.readFileSync(`${abpPath}.uexp`);

  // FPackageFileSummary cocinado: el nombre del paquete va en un FString y
  // detrás vienen NameCount/NameOffset. En estos paquetes el layout no es el
  // estándar (FolderName = "None" deja los campos desalineados), así que se
  // localiza la tabla validándola en vez de fiarse de un offset fijo.
  const nameTable = locateNameTable(uasset);
  if (!nameTable) throw new Error('no encontré la tabla de nombres del .uasset');
  return { uasset, uexp, names: nameTable };
}

function readNameTableAt(buf, offset, count) {
  let pos = offset;
  const names = [];
  for (let i = 0; i < count; i += 1) {
    if (pos + 8 > buf.length) break;
    const len = buf.readInt32LE(pos);
    // El contador de la cabecera puede ir un par de entradas por delante de lo
    // que hay escrito (paquetes cocinados); si una entrada no encaja, se corta.
    if (len < 1 || len > 512 || pos + 4 + len + 4 > buf.length) break;
    names.push(buf.subarray(pos + 4, pos + 4 + len - 1).toString('latin1'));
    pos += 4 + len + 4; // longitud + bytes + hash
  }
  return names.length ? { names, end: pos } : null;
}

function locateNameTable(buf) {
  // Camino rápido: offsets conocidos de estos paquetes (UE4.26 cocinado).
  for (const [countAt, offsetAt] of [
    [0x29, 0x2d],
    [0x2d, 0x31],
  ]) {
    const count = buf.readInt32LE(countAt);
    const offset = buf.readInt32LE(offsetAt);
    if (count > 0 && count < 200000 && offset > 0 && offset < buf.length) {
      const table = readNameTableAt(buf, offset, count);
      if (table && table.names[0]?.startsWith('/Game/')) return table.names;
    }
  }
  // Reserva: buscar un FString que empiece por /Game/ y probar ahí.
  const text = buf.toString('latin1');
  const m = text.match(/\/Game\/[^\u0000]{4,200}/);
  if (!m) return null;
  const start = m.index;
  for (let back = 4; back <= 8; back += 4) {
    const len = buf.readInt32LE(start - back);
    for (const count of [buf.readInt32LE(0x29), 0]) {
      const table = count ? readNameTableAt(buf, start - back, count) : null;
      if (table && len > 0) return table.names;
    }
  }
  return null;
}

/* ------------------------------------------------- propiedades etiquetadas */

/*
 * En estos paquetes, una `FPropertyTag` ocuparía:
 *   Name (FName) · Type (FName) · Size (int32) · ArrayIndex (int32)
 *   + StructName (FName, si StructProperty) / BoolVal / EnumName / InnerType
 *   + 1 byte de "tiene GUID" + 16 bytes de GUID (siempre, aunque el byte sea 0)
 * y detrás, `Size` bytes de valor.
 *
 * Los structs nativos (Vector, Rotator, Quat, Plane, Transform) van en crudo.
 * Un TArray<FStruct> escribe la cuenta y luego UNA etiqueta que describe el
 * tipo del elemento, con `Size` = cuenta × tamaño de un cuerpo.
 */
function createParser(names, buf) {
  const fname = (off) => {
    if (off + 8 > buf.length) return null;
    const index = buf.readInt32LE(off);
    const number = buf.readInt32LE(off + 4);
    if (index === 0 && number === 0) return { name: '', index: 0, number: 0 };
    if (index < 0 || index >= names.length) return null;
    return { name: names[index], index, number };
  };

  function tag(off) {
    if (off + 24 > buf.length) return null;
    const name = fname(off);
    if (!name) return null;
    const type = fname(off + 8);
    if (!type) return null;
    let p = off + 16;
    const size = buf.readInt32LE(p);
    p += 4;
    const arrayIndex = buf.readInt32LE(p);
    p += 4;
    if (size < 0 || size > buf.length) return null;
    let structName = null;
    let innerType = null;
    let enumName = null;
    let boolVal = null;
    if (type.name === 'StructProperty') {
      structName = fname(p);
      if (!structName) return null;
      p += 8;
    }
    if (type.name === 'BoolProperty') {
      boolVal = buf.readUInt8(p);
      p += 1;
    }
    if (type.name === 'ByteProperty' || type.name === 'EnumProperty') {
      enumName = fname(p);
      if (!enumName) return null;
      p += 8;
    }
    if (type.name === 'ArrayProperty' || type.name === 'SetProperty') {
      innerType = fname(p);
      if (!innerType) return null;
      p += 8;
    }
    if (type.name === 'MapProperty') p += 16;
    const hasGuid = buf.readUInt8(p);
    p += 1;
    if (hasGuid) p += 16;
    if (type.name === 'StructProperty') p += 16;
    return {
      off,
      name: name.name,
      index: name.index,
      type: type.name,
      size,
      arrayIndex,
      structName: structName?.name ?? null,
      innerType: innerType?.name ?? null,
      enumName: enumName?.name ?? null,
      boolVal,
      valueStart: p,
      valueEnd: p + size,
    };
  }

  const NATIVE = {
    Vector: 12,
    Rotator: 12,
    Quat: 16,
    Plane: 16,
    Guid: 16,
    Transform: 40,
  };

  function rawStruct(structName, off) {
    const size = NATIVE[structName];
    if (!size) return null;
    const floats = [];
    for (let i = 0; i + 4 <= size; i += 4) floats.push(+buf.readFloatLE(off + i).toFixed(4));
    return floats;
  }

  function structBody(start, depth = 0) {
    if (depth > 12) return null;
    let p = start;
    const props = {};
    for (let guard = 0; guard < 512; guard += 1) {
      const t = tag(p);
      if (!t) return null;
      if (t.name === 'None' || t.index === 0) return { value: props, end: p + 8 };
      props[t.name] = readValue(t, depth);
      p = t.valueEnd;
      if (p > buf.length) return null;
    }
    return null;
  }

  function readValue(t, depth = 0) {
    const v = t.valueStart;
    switch (t.type) {
      case 'FloatProperty':
        return buf.readFloatLE(v);
      case 'DoubleProperty':
        return buf.readDoubleLE(v);
      case 'IntProperty':
        return buf.readInt32LE(v);
      case 'Int64Property':
        return Number(buf.readBigInt64LE(v));
      case 'BoolProperty':
        return t.boolVal === 1;
      case 'NameProperty':
        return fname(v)?.name;
      case 'StrProperty':
      case 'TextProperty': {
        const len = buf.readInt32LE(v);
        return len > 0 && len < 4096 ? buf.subarray(v + 4, v + 4 + len - 1).toString('latin1') : '';
      }
      case 'EnumProperty':
      case 'ByteProperty':
        return t.size === 8 ? fname(v)?.name : buf.readUInt8(v);
      case 'ObjectProperty':
        return { raw: buf.readInt32LE(v) };
      case 'StructProperty': {
        const raw = rawStruct(t.structName, v);
        if (raw) return raw;
        const r = structBody(v, depth + 1);
        return r ? r.value : null;
      }
      case 'ArrayProperty': {
        const count = buf.readInt32LE(v);
        if (count < 0 || count > 4096) return { error: 'count' };
        if (count === 0) return [];
        if (t.innerType === 'StructProperty') {
          const head = tag(v + 4);
          if (!head) return { error: 'array-head' };
          const per = Math.floor(head.size / count);
          const out = [];
          for (let i = 0; i < count; i += 1) {
            const r = structBody(head.valueStart + i * per, depth + 1);
            if (!r) {
              out.push({ error: 'element' });
              break;
            }
            out.push(r.value);
          }
          return out;
        }
        const width = { FloatProperty: 4, IntProperty: 4, NameProperty: 8, BoolProperty: 1 }[t.innerType];
        if (!width) return { count, bytes: t.size };
        const out = [];
        for (let i = 0; i < count; i += 1) {
          const at = v + 4 + i * width;
          if (t.innerType === 'FloatProperty') out.push(buf.readFloatLE(at));
          else if (t.innerType === 'IntProperty') out.push(buf.readInt32LE(at));
          else if (t.innerType === 'NameProperty') out.push(fname(at)?.name);
          else out.push(buf.readUInt8(at) === 1);
        }
        return out;
      }
      default:
        return { bytes: t.size };
    }
  }

  function chain(start, limit = 64) {
    let p = start;
    const out = [];
    for (let i = 0; i < limit; i += 1) {
      const t = tag(p);
      if (!t) return out;
      if (t.name === 'None' || t.index === 0) return out;
      out.push({ ...t, value: readValue(t) });
      p = t.valueEnd;
      if (p >= buf.length) return out;
    }
    return out;
  }

  return { tag, chain, structBody, readValue };
}

/* --------------------------------------------------------------- extracción */

const unwrap = (value) =>
  value && typeof value === 'object' && !Array.isArray(value) && 'type' in value ? unwrap(value.value) : value;

function boneName(value) {
  const v = unwrap(value);
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object') return unwrap(v.BoneName) ?? null;
  return null;
}

function limitEntry(element, key) {
  const v = unwrap(element);
  const inner = v && typeof v === 'object' && v[key] ? unwrap(v[key]) : v;
  return inner && typeof inner === 'object' ? inner : null;
}

export function extractColliders(abpPath) {
  const { uexp, names } = readPackage(abpPath);
  const parser = createParser(names, uexp);

  // El grafo de animación es la cadena de propiedades más larga del paquete:
  // una lista de nodos (`AnimGraphNode_*`) colgando de `AnimGraph`.
  let best = null;
  for (let off = 0; off + 32 < uexp.length; off += 4) {
    const t = parser.tag(off);
    if (!t || !t.name || t.index === 0) continue;
    if (!/^AnimGraphNode_/.test(t.name)) continue;
    const chain = parser.chain(off, 128);
    if (chain.length >= 4 && (!best || chain.length > best.length)) best = chain;
  }
  if (!best) throw new Error('no encontré el grafo de animación (AnimGraphNode_*)');

  const groups = [];
  for (const node of best) {
    if (node.name !== 'AnimGraphNode_KawaiiPhysicsGroup') continue;
    const body = unwrap(node.value);
    if (!body || typeof body !== 'object') continue;

    const settings = unwrap(body.PhysicsSettings) || {};
    const rootBones = (unwrap(body.RootBones) || []).map(boneName).filter(Boolean);
    const colliders = [];

    for (const [key, shape] of [
      ['SphericalLimits', 'sphere'],
      ['CapsuleLimits', 'capsule'],
      ['PlanarLimits', 'plane'],
    ]) {
      const list = unwrap(body[key]);
      if (!Array.isArray(list)) continue;
      for (const element of list) {
        const limit = limitEntry(element, key);
        if (!limit) continue;
        const bone = boneName(limit.DrivingBone);
        if (!bone) continue;
        const entry = {
          bone,
          shape,
          radius: round(unwrap(limit.Radius), 4),
          offset: (unwrap(limit.OffsetLocation) || [0, 0, 0]).map((n) => round(n, 4)),
          rotation: (unwrap(limit.OffsetRotation) || [0, 0, 0]).map((n) => round(n, 3)),
        };
        if (shape === 'capsule') entry.length = round(unwrap(limit.Length), 4);
        if (shape === 'plane') entry.plane = (unwrap(limit.Plane) || []).map((n) => round(n, 4));
        const limitType = unwrap(limit.LimitType);
        if (typeof limitType === 'string') entry.limitType = limitType.split('::').pop();
        colliders.push(entry);
      }
    }

    groups.push({
      index: groups.length,
      rootBones,
      limitAngle: round(unwrap(settings.LimitAngle), 3),
      damping: round(unwrap(settings.Damping), 4),
      stiffness: round(unwrap(settings.Stiffness), 4),
      worldDampingLocation: round(unwrap(settings.WorldDampingLocation), 4),
      worldDampingRotation: round(unwrap(settings.WorldDampingRotation), 4),
      boneRadius: round(unwrap(settings.Radius), 4),
      halfWidth: round(unwrap(settings.HalfWidth), 4),
      shape: String(unwrap(settings.Shape) || '').split('::').pop() || null,
      dummyBoneLength: round(unwrap(body.DummyBoneLength), 4),
      gravity: unwrap(body.Gravity),
      wind: { enabled: unwrap(body.bEnableWind) === true, scale: round(unwrap(body.WindScale), 4) },
      colliders,
    });
  }

  return {
    source: path.basename(abpPath),
    plugin: 'KawaiiPhysics',
    units: 'cm',
    groups,
    colliders: mergeColliders(groups),
  };
}

function round(value, digits = 4) {
  return typeof value === 'number' && Number.isFinite(value) ? +value.toFixed(digits) : value ?? null;
}

// Un colisor por hueso y forma: si el juego define varios para el mismo hueso
// (cada grupo afina el suyo), se queda el de mayor radio; a igual radio, el más
// largo. Los offsets/rotaciones son ajustes finos dentro del hueso y no cambian
// el hueso al que se atan.
function mergeColliders(groups) {
  const byBone = new Map();
  for (const group of groups) {
    for (const collider of group.colliders) {
      const key = `${collider.bone}|${collider.shape}`;
      const current = byBone.get(key);
      if (!current) {
        byBone.set(key, { ...collider, groups: [group.index] });
        continue;
      }
      current.groups.push(group.index);
      const better =
        (collider.radius || 0) > (current.radius || 0) ||
        ((collider.radius || 0) === (current.radius || 0) && (collider.length || 0) > (current.length || 0));
      if (better) byBone.set(key, { ...collider, groups: current.groups });
    }
  }
  return [...byBone.values()];
}

/* -------------------------------------------------------------------- CLI */

// Solo se ejecuta como script (`node tools/kawaii-colliders.mjs`); al importarlo
// desde tools/wuwa.mjs no hace nada.
function isMain() {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isMain()) {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : null;
  };

  const abp = flag('abp');
  const out = flag('out');
  if (!abp || !out) {
    console.error('uso: node tools/kawaii-colliders.mjs --abp <ruta/ABP_x> --out <colliders.json>');
    process.exit(2);
  }

  const data = extractColliders(abp.replace(/\.(uasset|uexp)$/i, ''));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(data, null, 2)}\n`, 'utf8');

  console.log(`${path.basename(out)}: ${data.groups.length} grupos, ${data.colliders.length} colisores`);
  for (const group of data.groups) {
    const roots = group.rootBones.length > 6 ? `${group.rootBones.slice(0, 6).join(', ')}…` : group.rootBones.join(', ');
    console.log(
      `  · grupo ${group.index}: ${roots || '(sin raíces)'} · LimitAngle ${group.limitAngle}° · ` +
        `Stiffness ${group.stiffness} · Damping ${group.damping} · ${group.colliders.length} colisor(es)`,
    );
  }
  for (const collider of data.colliders) {
    const size = collider.shape === 'capsule' ? `r=${collider.radius} L=${collider.length}` : `r=${collider.radius}`;
    console.log(`  → ${collider.shape.padEnd(7)} ${collider.bone.padEnd(16)} ${size} cm`);
  }
}
