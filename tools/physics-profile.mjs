// Convierte el JSON que exporta FModel de un PhysicsAsset de Unreal en un
// "perfil de física" para el visor: qué huesos tienen física y de qué cuerpo
// cuelgan.
//
//   node tools/physics-profile.mjs "ruta/PHYS_Asset.json" zhezhi
//
// Escribe assets/chars/<id>/physics.json y avisa de lo que falta.
// `tools/wuwa.mjs` importa `buildProfile` para hacer lo mismo dentro del
// proceso de instalación.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function buildProfile(input) {
  const raw = JSON.parse(fs.readFileSync(input, 'utf8'));
  const objects = Array.isArray(raw) ? raw : [raw];

  const asset = objects.find((o) => /PhysicsAsset/.test(o.Class || ''));
  const joints = objects.filter((o) => /PhysicsConstraintTemplate/.test(o.Class || ''));

  if (!asset || joints.length === 0) {
    throw new Error(
      'No parece un export de PhysicsAsset de FModel (faltan PhysicsConstraintTemplate). ' +
        'Exporta el asset como JSON (carpeta), no en RAW.',
    );
  }

  const limitsOf = (profile) => {
    const out = {};
    for (const [key, value] of Object.entries(profile || {})) {
      if (value && typeof value === 'object' && value.Motion) {
        out[key] = value.Motion.replace('ACM_', '').toLowerCase();
      }
    }
    return out;
  };

  const chains = [];
  const seen = new Set();
  for (const joint of joints) {
    const d = joint.Properties?.DefaultInstance;
    if (!d?.ConstraintBone1) continue;
    if (seen.has(d.ConstraintBone1)) continue;
    seen.add(d.ConstraintBone1);
    const pos = d.Pos2 ? [d.Pos2.X, d.Pos2.Y, d.Pos2.Z] : null;
    chains.push({
      bone: d.ConstraintBone1,
      attach: d.ConstraintBone2 || null,
      // Unreal trabaja en centímetros; el visor en metros.
      joint: pos ? pos.map((n) => +(n / 100).toFixed(4)) : null,
      limits: limitsOf(d.ProfileInstance),
    });
  }

  chains.sort((a, b) => a.bone.localeCompare(b.bone));

  return {
    generator: 'tools/physics-profile.mjs',
    source: path.basename(input),
    asset: asset.Name || null,
    bones: chains.length,
    // FModel exporta los PhysicsConstraintTemplate pero no los SkeletalBodySetup,
    // así que no hay geometría de colisión (cápsulas) en este archivo.
    hasCollisionGeometry: objects.some((o) => /SkeletalBodySetup/.test(o.Class || '')),
    chains,
  };
}

function isMain() {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isMain()) {
  const [input, id] = process.argv.slice(2);
  if (!input || !id) {
    console.error('uso: node tools/physics-profile.mjs <physicsAsset.json> <idPersonaje>');
    process.exit(1);
  }

  const profile = buildProfile(input);
  const outDir = path.join(process.cwd(), 'assets', 'chars', id);
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, 'physics.json');
  fs.writeFileSync(outFile, `${JSON.stringify(profile, null, 2)}\n`, 'utf8');

  const chains = profile.chains;
  const roots = chains.filter((c) => !chains.some((o) => o.bone === c.attach));
  console.log(`${chains.length} huesos con física -> ${outFile}`);
  console.log(`raíces (cuelgan del cuerpo, no de otro hueso con física): ${roots.length}`);
  console.log(
    `geometría de colisión en el export: ${profile.hasCollisionGeometry ? 'sí' : 'NO (exporta el PhysicsAsset como carpeta)'}`,
  );
}
