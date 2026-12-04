import * as THREE from 'three';

/*
 * Física secundaria para personajes exportados de Unreal.
 *
 * El GLB no trae PhysAnim ni Cloth: los huesos de pelo, falda, cintas y pecho
 * llegan ya animados en el clip. Este módulo añade encima una simulación de
 * cadenas (estilo "spring bones"):
 *
 *   - Cada hueso con física tiene una partícula en su cabeza.
 *   - La partícula persigue la posición animada con inercia (muelle + gravedad).
 *   - La distancia a la partícula del hueso padre se mantiene SIEMPRE constante,
 *     así que los huesos no pueden estirarse: se acabó el efecto "chicle".
 *   - Después se empuja cada partícula fuera de las cápsulas del cuerpo (torso,
 *     cabeza, brazos, muslos y pantorrillas) y del suelo.
 *
 * Todo se recalcula cada frame desde la pose que escribe el mixer, de modo que
 * no hay deriva: con la física apagada (o intensidad 0) la pose es exactamente
 * la del clip original.
 */

const DEG = Math.PI / 180;

/*
 * Ajustes por familia de huesos.
 *   stiffness: muelle que la devuelve a la pose animada (más alto = más rígida)
 *   damping:   frenado; evita el rebote infinito
 *   gravity:   caída extra (m/s²) para que el pelo/cinta cuelgue con peso
 *   limit:     desviación máxima por hueso respecto al clip (radianes)
 *   cap:       tope duro de corrección por hueso y frame (radianes); evita que
 *              un hueso corto se gire 180° cuando la partícula se retrasa
 *   margin:    holgura contra las cápsulas del cuerpo (metros)
 *   ground:    altura mínima sobre el suelo (metros)
 *   collide:   grupo de colisores que le afecta
 */
const FAMILIES = [
  {
    key: 'bangs',
    re: /bangs|flequillo|fringe/i,
    stiffness: 380,
    damping: 18,
    gravity: 2.5,
    limit: 12 * DEG,
    cap: 40 * DEG,
    margin: 0.02,
    ground: 0.02,
    collide: 'body',
    lenient: true,
  },
  {
    key: 'hair',
    re: /hair|pelo|cabello|ponytail|coleta/i,
    stiffness: 240,
    damping: 14,
    gravity: 5,
    limit: 16 * DEG,
    cap: 45 * DEG,
    margin: 0.028,
    ground: 0.025,
    collide: 'body',
    lenient: true,
  },
  {
    key: 'skirt',
    re: /skirt|falda|dress|vestido|hem/i,
    stiffness: 420,
    damping: 20,
    gravity: 3,
    limit: 12 * DEG,
    cap: 70 * DEG,
    margin: 0.035,
    ground: 0.03,
    collide: 'legs',
  },
  {
    key: 'sleeve',
    re: /sleeve|manga|cloth|robe|coat|cape|mantle|cloak|tunic|abrigo|chaqueta/i,
    stiffness: 280,
    damping: 15,
    gravity: 4,
    limit: 18 * DEG,
    cap: 50 * DEG,
    margin: 0.022,
    ground: 0.025,
    collide: 'body',
    lenient: true,
  },
  {
    key: 'ribbon',
    re: /ribbon|cinta|tassel|borla|bow|lazo|tail|cola|streamer|piao|ornament|accessor|pendant|charm/i,
    stiffness: 150,
    damping: 11,
    gravity: 6.5,
    limit: 22 * DEG,
    cap: 60 * DEG,
    margin: 0.022,
    ground: 0.02,
    collide: 'all',
    lenient: true,
  },
  {
    key: 'chest',
    re: /chest|breast|bust|pecho/i,
    stiffness: 700,
    damping: 24,
    gravity: 0,
    limit: 6 * DEG,
    cap: 20 * DEG,
    margin: 0.012,
    ground: 0.02,
    collide: 'none',
  },
];

// Grupos de colisores que usa cada familia.
const COLLIDE_GROUPS = {
  body: ['spine', 'head', 'arm'],
  legs: ['leg'],
  all: ['spine', 'head', 'arm', 'leg'],
  none: [],
};

function matchFamily(name) {
  for (const family of FAMILIES) {
    if (family.re.test(name)) return family;
  }
  return null;
}

// A qué grupo de colisión del cuerpo pertenece un hueso que arrastra un colisor
// de KawaiiPhysics. Los grupos deben coincidir con COLLIDE_GROUPS: así el pelo
// solo choca con torso/cabeza/brazos y la falda con las piernas.
function colliderGroup(name) {
  const bone = name || '';
  if (/thigh|calf|leg|knee|ankle|foot|toe/i.test(bone)) return 'leg';
  if (/head|neck|jaw|face|eye|ear/i.test(bone)) return 'head';
  if (/arm|hand|clavicle|shoulder|elbow|forearm|wrist|finger|thumb/i.test(bone)) return 'arm';
  return 'spine';
}

// Utilidades reutilizadas (el bucle es por frame).
const vBone = new THREE.Vector3();
const vTip = new THREE.Vector3();
const vDir = new THREE.Vector3();
const vDesired = new THREE.Vector3();
const vRadial = new THREE.Vector3();
const vRest = new THREE.Vector3();
const vTmp = new THREE.Vector3();
const vSeg1 = new THREE.Vector3();
const vSeg2 = new THREE.Vector3();
const vSegR = new THREE.Vector3();
const vClosestA = new THREE.Vector3();
const vClosestB = new THREE.Vector3();
const vColBone = new THREE.Vector3();
const vColTip = new THREE.Vector3();
const vColDir = new THREE.Vector3();

const qParent = new THREE.Quaternion();
const qParentInv = new THREE.Quaternion();
const qFix = new THREE.Quaternion();
const qLimit = new THREE.Quaternion();
const qLocal = new THREE.Quaternion();

function depthOf(bone) {
  let depth = 0;
  for (let node = bone.parent; node; node = node.parent) depth += 1;
  return depth;
}

function isDescendant(bone, ancestor) {
  for (let node = bone.parent; node; node = node.parent) {
    if (node === ancestor) return true;
  }
  return false;
}

// Puntos más cercanos entre dos segmentos (Ericson, Real-Time Collision Detection).
function closestSegmentSegment(p1, q1, p2, q2, outA, outB) {
  vSeg1.subVectors(q1, p1);
  vSeg2.subVectors(q2, p2);
  vSegR.subVectors(p1, p2);
  const a = vSeg1.dot(vSeg1);
  const e = vSeg2.dot(vSeg2);
  const f = vSeg2.dot(vSegR);
  const EPS = 1e-9;
  let s;
  let t;
  if (a <= EPS && e <= EPS) {
    s = 0;
    t = 0;
  } else if (a <= EPS) {
    s = 0;
    t = THREE.MathUtils.clamp(f / e, 0, 1);
  } else {
    const c = vSeg1.dot(vSegR);
    if (e <= EPS) {
      t = 0;
      s = THREE.MathUtils.clamp(-c / a, 0, 1);
    } else {
      const b = vSeg1.dot(vSeg2);
      const denom = a * e - b * b;
      s = denom !== 0 ? THREE.MathUtils.clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = THREE.MathUtils.clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = THREE.MathUtils.clamp((b - c) / a, 0, 1);
      }
    }
  }
  outA.copy(p1).addScaledVector(vSeg1, s);
  outB.copy(p2).addScaledVector(vSeg2, t);
}


export class SecondaryMotion {
  constructor(root, options = {}) {
    this.root = root;
    this.enabled = true;
    this.strength = 1;
    this.collide = true;
    this.groundY = options.groundY ?? 0;

    this.entries = [];
    this.colliders = [];
    this.colliderOwners = new Set();
    this.stats = { maxDegrees: 0, maxOffset: 0, family: null, bone: null, collided: 0, capped: 0 };

    this.bodyRadius = options.bodyRadius || 0.09;
    this.legRadius = options.legRadius || 0.06;
    this.headRadius = 0.1;

    this.pelvis = null;
    this.head = null;

    // Perfil opcional generado con tools/physics-profile.mjs a partir del
    // PhysicsAsset del juego: lista exacta de huesos con física y de qué hueso
    // cuelga cada cadena. Sin perfil se deduce por nombre (regex de FAMILIES).
    this.profile = options.profile || null;

    // Colisores reales generados con tools/kawaii-colliders.mjs a partir del
    // AnimBlueprint del juego (KawaiiPhysics): esferas y cápsulas atadas a huesos
    // del cuerpo, con radio, longitud y offset en centímetros.
    this.colliderSpec = options.colliders || null;
    this.bonesByName = new Map();

    this.build(root);
  }

  // Cambia el perfil en caliente (se llama cuando termina de descargarse el
  // physics.json, después de cargar el modelo).
  setProfile(profile) {
    this.profile = profile && Array.isArray(profile.chains) && profile.chains.length ? profile : null;
    this.build(this.root);
    this.reset();
    return this.stats;
  }

  // Colisores del juego (colliders.json). Se puede llamar después de construir:
  // solo se recalculan las cápsulas, sin tocar las cadenas.
  setColliders(spec) {
    this.colliderSpec = spec && Array.isArray(spec.colliders) && spec.colliders.length ? spec : null;
    // Los grupos del juego también fijan LimitAngle/Stiffness/Damping, así que
    // hay que reconstruir las cadenas para heredarlos (ocurre una vez, al cargar).
    this.build(this.root);
    this.reset();
    return this.colliders.length;
  }

  /* ---------- Construcción ---------- */

  build(root = this.root) {
    this.entries.length = 0;
    this.colliders.length = 0;
    this.pelvis = null;
    this.head = null;
    if (!root) return;

    root.updateMatrixWorld(true);

    // Huesos de todos los esqueletos (varias mallas pueden compartir esqueleto).
    const unique = new Set();
    root.traverse((obj) => {
      if (obj.isSkinnedMesh && obj.skeleton) {
        for (const bone of obj.skeleton.bones) unique.add(bone);
      }
    });
    if (unique.size === 0) return;
    const bones = [...unique];
    this.bonesByName = new Map(bones.map((bone) => [bone.name, bone]));
    const pick = (re, not) => bones.filter((bone) => re.test(bone.name || '') && !(not && not.test(bone.name || '')));

    // Anclas de colisión.
    this.pelvis = pick(/pelvis|hips|cadera/i)[0] || null;
    this.head = pick(/(^|[^a-z])head($|[^a-z])|cabeza/i)[0] || null;
    this.neck = pick(/neck|cuello/i)[0] || null;
    this.spines = pick(/spine/i).sort((a, b) => depthOf(a) - depthOf(b));
    this.thighs = pick(/thigh/i, /twist/i);
    this.calves = pick(/calf/i, /twist/i);
    this.feet = pick(/(^|[^a-z])foot($|[^a-z])|toe/i);
    this.upperArms = pick(/upperarm/i, /twist/i);
    this.forearms = pick(/forearm/i, /twist/i);

    // Radios deducidos de la separación de las caderas y de la caja del modelo.
    if (this.thighs.length >= 2) {
      const a = this.thighs[0].getWorldPosition(new THREE.Vector3());
      const b = this.thighs[1].getWorldPosition(new THREE.Vector3());
      const separation = Math.hypot(a.x - b.x, a.z - b.z);
      if (separation > 1e-3) {
        this.legRadius = THREE.MathUtils.clamp(separation * 0.38, 0.045, 0.11);
        this.bodyRadius = THREE.MathUtils.clamp(separation * 0.62, 0.06, 0.15);
      }
    }
    try {
      const box = new THREE.Box3().setFromObject(root);
      const size = box.getSize(new THREE.Vector3());
      const depth = Math.min(size.x, size.z);
      if (depth > 1e-4) this.bodyRadius = THREE.MathUtils.clamp(depth * 0.18, this.bodyRadius * 0.8, 0.15);
    } catch {
      /* sin caja válida: dejamos el radio por defecto */
    }
    if (this.neck && this.head) {
      const neckPos = this.neck.getWorldPosition(new THREE.Vector3());
      const headPos = this.head.getWorldPosition(new THREE.Vector3());
      this.headRadius = THREE.MathUtils.clamp(neckPos.distanceTo(headPos) * 0.75, 0.075, 0.14);
    }

    this.buildColliders();

    // Longitud media de hueso: sirve de referencia para las puntas sin hijo.
    let sum = 0;
    let count = 0;
    let axisSign = 0;
    const world = new THREE.Vector3();
    const child = new THREE.Vector3();
    for (const bone of bones) {
      const next = bone.children.find((c) => c.isBone);
      if (!next) continue;
      bone.getWorldPosition(world);
      next.getWorldPosition(child);
      const length = world.distanceTo(child);
      if (length > 1e-5) {
        sum += length;
        count += 1;
      }
      // Eje del hueso en espacio local (+X o -X): se deduce del hijo.
      axisSign += Math.sign(next.position.x) || 1;
    }
    const averageLength = count > 0 ? sum / count : 0.02;
    const boneAxis = axisSign < 0 ? -1 : 1;

    // Perfil del PhysicsAsset: restringe los huesos a los que el juego anima de
    // verdad y fija de qué cuerpo cuelga cada cadena.
    const profileBones = this.profile?.chains?.length
      ? new Map(this.profile.chains.map((chain) => [chain.bone, chain]))
      : null;

    for (const bone of bones) {
      const family = matchFamily(bone.name || '');
      if (!family) continue;
      if (profileBones && !profileBones.has(bone.name)) continue;

      // Punta de referencia: el hijo, o una prolongación corta si es hoja.
      const next = bone.children.find((c) => c.isBone);
      let tip = null;
      if (next) {
        next.getWorldPosition(vTip);
        tip = bone.worldToLocal(vTip.clone());
        if (tip.lengthSq() < 1e-8) tip = null;
      }
      if (!tip) {
        // Hueso hoja: no hay hijo que indique la dirección, así que se usa el
        // eje del hueso en su espacio local. En esqueletos de Unreal ese eje es
        // la X local; usar la dirección padre->hijo daba una orientación falsa
        // (el hueso podía estar girado respecto al padre) y la física lo hacía
        // girar 180°. La longitud se ajusta más abajo con la del tramo anterior.
        tip = new THREE.Vector3(boneAxis, 0, 0).multiplyScalar(averageLength * 0.75);
      }

      this.entries.push({
        bone,
        family: family.key,
        stiffness: family.stiffness,
        damping: family.damping,
        gravity: family.gravity,
        limit: family.limit,
        cap: family.cap || family.limit * 2.5,
        margin: family.margin,
        ground: family.ground,
        groups: COLLIDE_GROUPS[family.collide] || [],
        lenient: family.lenient === true,
        tip,
        restLength: tip.length(),
        depth: depthOf(bone),
        parentEntry: null,
        child: null,
        head: new THREE.Vector3(),
        anim: new THREE.Vector3(),
        velocity: new THREE.Vector3(),
        tipParticle: null,
        initialized: false,
      });
    }

    // Si el perfil no encaja con este modelo (nombres distintos), se descarta y
    // se vuelve a la detección por nombre.
    if (profileBones && this.entries.length < 3) {
      this.profile = null;
      this.build(root);
      return;
    }

    // Padres antes que hijos.
    this.entries.sort((a, b) => a.depth - b.depth);

    const byBone = new Map(this.entries.map((entry) => [entry.bone, entry]));
    for (const entry of this.entries) {
      if (profileBones) {
        // El perfil manda: la cadena cuelga del hueso que dice el juego. Si ese
        // hueso no tiene física (p. ej. Bip001Head), la cadena empieza ahí.
        // Ojo: `attach` es un nombre y `byBone` está indexado por hueso.
        const attach = profileBones.get(entry.bone.name)?.attach;
        const attachBone = attach ? this.bonesByName.get(attach) : null;
        entry.parentEntry = (attachBone && byBone.get(attachBone)) || null;
      } else {
        for (let node = entry.bone.parent; node; node = node.parent) {
          const parent = byBone.get(node);
          if (parent) {
            entry.parentEntry = parent;
            break;
          }
        }
      }
      entry.restRoot = entry.bone.getWorldPosition(new THREE.Vector3());
      if (entry.parentEntry) {
        entry.restLength = entry.restRoot.distanceTo(entry.parentEntry.restRoot);
      }
      // Los huesos hoja no tienen hijo que marque su longitud: se usa la del
      // tramo anterior, que en estas cadenas es el mismo (hebras uniformes).
      if (!entry.bone.children.some((c) => c.isBone) && entry.restLength > 1e-4) {
        entry.tip.set(boneAxis * entry.restLength, 0, 0);
      }
      entry.tipLength = entry.restRoot.distanceTo(vTmp.copy(entry.tip).applyMatrix4(entry.bone.matrixWorld));
    }

    // Ajustes por grupo de KawaiiPhysics: el juego guarda un LimitAngle,
    // Stiffness y Damping por cada nodo (pelo de delante, coletas, cintas,
    // falda…). Las raíces que lista el AnimBlueprint no siempre son los huesos
    // que simula el visor (el perfil del PhysicsAsset empieza un tramo más
    // abajo), así que el grupo se busca subiendo por la jerarquía real del
    // esqueleto: así `Hair033` hereda el grupo cuya raíz es `Hair032`.
    if (this.colliderSpec?.groups?.length) {
      const tuning = new Map();
      for (const group of this.colliderSpec.groups) {
        for (const bone of group.rootBones || []) tuning.set(bone, group);
      }
      const groupOf = (bone) => {
        for (let node = bone, depth = 0; node && depth < 16; node = node.parent, depth += 1) {
          const group = tuning.get(node.name);
          if (group) return group;
        }
        return null;
      };
      for (const entry of this.entries) {
        entry.tuning = groupOf(entry.bone);
        const t = entry.tuning;
        if (!t) continue;
        // LimitAngle del juego = desviación máxima por hueso respecto al clip.
        if (Number.isFinite(t.limitAngle) && t.limitAngle > 0) {
          entry.limit = t.limitAngle * DEG;
          entry.cap = Math.max(entry.cap, entry.limit * 1.5);
        }
        // Stiffness/Damping son fracciones por paso (0..1) en KawaiiPhysics; la
        // simulación usa constantes de muelle, así que se escalan respecto al
        // valor de referencia 0.2 para conservar el orden relativo entre grupos.
        if (Number.isFinite(t.stiffness) && t.stiffness > 0) {
          entry.stiffness *= THREE.MathUtils.clamp(t.stiffness / 0.2, 0.45, 1.8);
        }
        if (Number.isFinite(t.damping) && t.damping > 0) {
          entry.damping *= THREE.MathUtils.clamp(t.damping / 0.2, 0.5, 2);
        }
      }
    }

    for (const entry of this.entries) {
      entry.child = this.entries.find((other) => other.parentEntry === entry) || null;
      if (!entry.child) {
        // Punta de cadena: otra partícula para que el último hueso también se mueva.
        // La distancia es la longitud de la punta, no la del tramo padre->hijo:
        // si no, la partícula queda dentro del hueso y la orientación se vuelve loca.
        entry.tipParticle = {
          pos: new THREE.Vector3(),
          anim: new THREE.Vector3(),
          velocity: new THREE.Vector3(),
          restLength: entry.tipLength > 1e-4 ? entry.tipLength : entry.restLength,
          initialized: false,
        };
      }
    }
  }

  // Cápsulas del cuerpo. Se recolocan cada frame con el esqueleto.
  //
  // Con `colliders.json` (tools/kawaii-colliders.mjs) se usan los colisores
  // reales del juego: cada nodo de KawaiiPhysics trae su propia lista de esferas
  // y cápsulas, y el mismo hueso puede tener radios distintos según el grupo
  // (el flequillo usa una esfera de cabeza más pequeña que las coletas). Por eso
  // se guarda un colisor por grupo (`owner`) y cada cadena solo usa los de su
  // grupo. Sin ese archivo se deducen del propio esqueleto.
  buildColliders() {
    this.colliders.length = 0;

    const spec = this.colliderSpec;
    if (spec && this.bonesByName?.size) {
      // El GLB viene en metros (Blender exporta a 0.01) y el visor lo reescala
      // para cuadrar la altura: el mismo factor convierte los cm del juego.
      const unit = 0.01 * (this.root?.scale?.x || 1);
      const addSpec = (item, owner) => {
        const bone = this.bonesByName.get(item.bone);
        if (!bone) return;
        const capsule = item.shape === 'capsule';
        // El eje del colisor es el del hueso: hacia el hijo (como lo recorre el
        // juego). En esferas y huesos sin hijo se usa la dirección del padre.
        let tip = capsule ? bone.children.find((c) => c.isBone) : null;
        let sign = 1;
        if (!tip) {
          tip = bone.parent?.isBone ? bone.parent : null;
          sign = -1;
        }
        if (!tip) return;
        this.colliders.push({
          kind: 'axis',
          bone,
          tip,
          sign,
          owner,
          offset: (item.offset?.[0] || 0) * unit,
          half: capsule ? Math.max(item.length || 0, 0) * unit * 0.5 : 0,
          radius: Math.max((item.radius || 0) * unit, 0.004),
          group: colliderGroup(item.bone),
          wa: new THREE.Vector3(),
          wb: new THREE.Vector3(),
        });
      };

      const groups = (spec.groups || []).filter((group) => group.colliders?.length);
      if (groups.length) {
        for (const group of groups) {
          for (const item of group.colliders) addSpec(item, group.index);
        }
      } else {
        for (const item of spec.colliders || []) addSpec(item, undefined);
      }
      if (this.colliders.length) {
        this.colliderOwners = new Set(
          this.colliders.map((collider) => collider.owner).filter((owner) => owner !== undefined),
        );
        return;
      }
    }
    this.colliderOwners = new Set();

    const add = (a, b, radius, group) => {
      if (!a || !b || a === b) return;
      this.colliders.push({
        kind: 'bones',
        a,
        b,
        radius,
        group,
        wa: a.getWorldPosition(new THREE.Vector3()),
        wb: b.getWorldPosition(new THREE.Vector3()),
      });
    };

    const spine = [this.pelvis, ...this.spines].filter(Boolean);
    for (let i = 0; i < spine.length - 1; i += 1) add(spine[i], spine[i + 1], this.bodyRadius, 'spine');
    if (this.neck) {
      const last = spine[spine.length - 1];
      if (last) add(last, this.neck, this.bodyRadius * 0.75, 'spine');
      add(this.neck, this.head || this.neck, this.headRadius, 'head');
    }

    for (const thigh of this.thighs) {
      const calf = this.calves.find((bone) => isDescendant(bone, thigh));
      if (calf) {
        add(thigh, calf, this.legRadius, 'leg');
        const foot = this.feet.find((bone) => isDescendant(bone, calf));
        add(calf, foot || calf, this.legRadius * 0.8, 'leg');
      } else {
        const next = thigh.children.find((c) => c.isBone);
        if (next) add(thigh, next, this.legRadius, 'leg');
      }
    }

    for (const arm of this.upperArms) {
      const forearm = this.forearms.find((bone) => isDescendant(bone, arm));
      if (!forearm) continue;
      const length = arm.getWorldPosition(new THREE.Vector3()).distanceTo(forearm.getWorldPosition(new THREE.Vector3()));
      const radius = THREE.MathUtils.clamp(length * 0.22, 0.03, 0.06);
      add(arm, forearm, radius, 'arm');
      const hand = forearm.children.find((c) => c.isBone);
      if (hand) add(forearm, hand, radius * 0.85, 'arm');
    }
  }

  updateColliders() {
    for (const collider of this.colliders) {
      if (collider.kind === 'axis') {
        // Colisor del juego: centro = hueso + offset a lo largo del eje del
        // hueso, y el segmento se extiende media longitud hacia cada lado.
        vColBone.setFromMatrixPosition(collider.bone.matrixWorld);
        vColTip.setFromMatrixPosition(collider.tip.matrixWorld);
        vColDir.subVectors(vColTip, vColBone);
        if (vColDir.lengthSq() < 1e-12) vColDir.set(1, 0, 0);
        else vColDir.normalize();
        vColDir.multiplyScalar(collider.sign);
        vColBone.addScaledVector(vColDir, collider.offset);
        collider.wa.copy(vColBone).addScaledVector(vColDir, -collider.half);
        collider.wb.copy(vColBone).addScaledVector(vColDir, collider.half);
        continue;
      }
      collider.wa.setFromMatrixPosition(collider.a.matrixWorld);
      collider.wb.setFromMatrixPosition(collider.b.matrixWorld);
    }
  }

  /* ---------- Ajustes en caliente ---------- */

  setEnabled(value) {
    this.enabled = !!value;
    if (!this.enabled) this.reset();
  }

  setStrength(value) {
    this.strength = THREE.MathUtils.clamp(Number(value) || 0, 0, 2);
  }

  setCollide(value) {
    this.collide = !!value;
  }

  reset() {
    for (const entry of this.entries) {
      entry.velocity.set(0, 0, 0);
      entry.initialized = false;
      entry.tipParticle?.velocity.set(0, 0, 0);
      if (entry.tipParticle) entry.tipParticle.initialized = false;
    }
  }

  /* ---------- Simulación ---------- */

  update(dt) {
    if (!this.enabled || this.entries.length === 0) return;
    const step = Math.min(Math.max(dt, 0), 1 / 30);
    if (step <= 0) return;

    this.root.updateMatrixWorld(true);

    // 1) Pose animada de referencia (antes de tocar ningún hueso).
    for (const entry of this.entries) {
      entry.anim.setFromMatrixPosition(entry.bone.matrixWorld);
      if (entry.tipParticle) entry.tipParticle.anim.copy(entry.tip).applyMatrix4(entry.bone.matrixWorld);
    }
    // Distancia entre cabezas de hueso en el clip. Para huesos consecutivos es
    // constante, pero el perfil puede saltarse huesos intermedios: en ese caso
    // la distancia animada cambia al doblarse la cadena y usarla como longitud
    // del tramo evita que la simulación luche contra el clip (falda que se
    // estira, pelo que se separa de la cabeza).
    for (const entry of this.entries) {
      entry.animLength = entry.parentEntry ? entry.anim.distanceTo(entry.parentEntry.anim) : 0;
    }

    if (this.collide) this.updateColliders();

    const strength = this.strength;
    const alive = strength > 0.001;
    let collided = 0;

    // 2) Integración: cada partícula persigue su posición animada.
    for (const entry of this.entries) {
      const parent = entry.parentEntry;
      if (!parent) {
        entry.head.copy(entry.anim);
        entry.velocity.set(0, 0, 0);
        entry.initialized = true;
        continue;
      }
      if (!entry.initialized) {
        entry.head.copy(entry.anim);
        entry.velocity.set(0, 0, 0);
        entry.initialized = true;
        continue;
      }
      if (!alive) {
        entry.head.copy(entry.anim);
        entry.velocity.set(0, 0, 0);
        continue;
      }
      // Salto grande en la pose (cambio de clip, salto de la línea de tiempo):
      // recolocamos la partícula en vez de arrastrar una inercia imposible.
      if (entry.head.distanceToSquared(entry.anim) > 0.12) {
        entry.head.copy(entry.anim);
        entry.velocity.set(0, 0, 0);
        continue;
      }
      const stiffness = entry.stiffness / strength;
      vDir.subVectors(entry.anim, entry.head);
      entry.velocity.addScaledVector(vDir, stiffness * step);
      entry.velocity.y -= entry.gravity * strength * step;
      entry.velocity.multiplyScalar(Math.exp(-entry.damping * step));
      entry.head.addScaledVector(entry.velocity, step);
    }

    // 3) Restricciones: longitud fija, límite angular y colisiones.
    for (let iteration = 0; iteration < 2; iteration += 1) {
      for (const entry of this.entries) {
        const parent = entry.parentEntry;
        if (!parent) continue;
        if (!alive) {
          entry.head.copy(entry.anim);
          continue;
        }

        // Longitud del tramo: la del clip si el padre está a un hueso de
        // distancia (constante), o la distancia animada cuando el perfil se
        // salta huesos intermedios. Así los huesos no se estiran ni se separan.
        const link = entry.animLength > 1e-4 ? entry.animLength : entry.restLength;
        vDir.subVectors(entry.head, parent.head);
        const distance = vDir.length() || 1e-6;
        entry.head.copy(parent.head).addScaledVector(vDir, link / distance);

        // Límite angular respecto a la dirección animada (evita vuelcos).
        vRest.subVectors(entry.anim, parent.anim);
        if (vRest.lengthSq() > 1e-8) {
          vRest.normalize();
          vDir.subVectors(entry.head, parent.head).normalize();
          const angle = vDir.angleTo(vRest);
          if (angle > entry.limit) {
            vDir.lerp(vRest, (angle - entry.limit) / angle).normalize();
            entry.head.copy(parent.head).addScaledVector(vDir, link);
          }
        }

        if (this.collide && this.pushOut(entry, entry.head, parent.head, entry.anim)) collided += 1;
      }
    }

    // 4) Puntas sueltas de cada cadena (último hueso).
    for (const entry of this.entries) {
      const tip = entry.tipParticle;
      if (!tip) continue;
      if (!alive) {
        tip.pos.copy(tip.anim);
        tip.velocity.set(0, 0, 0);
        continue;
      }
      if (!tip.initialized) {
        tip.pos.copy(tip.anim);
        tip.velocity.set(0, 0, 0);
        tip.initialized = true;
      }
      const stiffness = entry.stiffness / strength;
      vDir.subVectors(tip.anim, tip.pos);
      tip.velocity.addScaledVector(vDir, stiffness * step);
      tip.velocity.y -= entry.gravity * strength * step;
      tip.velocity.multiplyScalar(Math.exp(-entry.damping * step));
      tip.pos.addScaledVector(tip.velocity, step);

      for (let iteration = 0; iteration < 2; iteration += 1) {
        vDir.subVectors(tip.pos, entry.head);
        const distance = vDir.length() || 1e-6;
        tip.pos.copy(entry.head).addScaledVector(vDir, tip.restLength / distance);
        if (this.collide && this.pushOut(entry, tip.pos, entry.head, tip.anim)) collided += 1;
      }
    }

    // 5) Girar los huesos para que apunten a su partícula.
    let maxDegrees = 0;
    let maxFamily = null;
    let maxBone = null;
    let maxOffset = 0;
    let capped = 0;
    for (const entry of this.entries) {
      const bone = entry.bone;
      if (!bone.parent) continue;
      const target = entry.child ? entry.child.head : entry.tipParticle ? entry.tipParticle.pos : null;
      if (!target) continue;

      // Desviación real respecto al clip: es la métrica que se nota a la vista
      // (los grados no sirven en huesos de pocos milímetros).
      maxOffset = Math.max(maxOffset, target.distanceTo(entry.child ? entry.child.anim : entry.tipParticle.anim));

      bone.updateWorldMatrix(false, false);
      vBone.setFromMatrixPosition(bone.matrixWorld);
      vTip.copy(entry.tip).applyMatrix4(bone.matrixWorld);
      vDir.subVectors(vTip, vBone);
      if (vDir.lengthSq() < 1e-10) continue;
      vDir.normalize();

      // La dirección deseada se calcula DENTRO de la cadena de partículas
      // (de la partícula de este hueso a la del hijo). Si se calculase desde la
      // raíz animada del hueso, el desfase entre partícula y raíz podía dejar
      // el objetivo detrás y girar el hueso 180°.
      vDesired.subVectors(target, entry.head);
      if (vDesired.lengthSq() < 1e-10) continue;
      vDesired.normalize();

      const angle = vDir.angleTo(vDesired);
      // Tope duro por hueso: en huesos de pocos milímetros cualquier retraso de
      // la partícula pide giros de 180°, que dan la vuelta a la malla. Se limita
      // la corrección a un múltiplo del límite de la familia.
      const cap = entry.cap;
      const applied = Math.min(angle, cap);
      if (applied > maxDegrees) {
        maxDegrees = applied;
        maxFamily = entry.family;
        maxBone = bone.name;
      }
      if (angle > cap) capped += 1;
      if (angle < 1e-5) continue;

      qFix.setFromUnitVectors(vDir, vDesired);
      if (angle > cap) {
        qLimit.identity().slerp(qFix, cap / angle);
        qFix.copy(qLimit);
      }
      bone.parent.getWorldQuaternion(qParent);
      qParentInv.copy(qParent).invert();
      qLocal.copy(qParentInv).multiply(qFix).multiply(qParent);
      bone.quaternion.premultiply(qLocal);
      bone.updateWorldMatrix(false, false);
    }

    this.stats.maxDegrees = maxDegrees / DEG;
    this.stats.maxOffset = maxOffset;
    this.stats.family = maxFamily;
    this.stats.bone = maxBone;
    this.stats.collided = collided;
    this.stats.capped = capped;
  }

  // Empuja una partícula fuera de las cápsulas y del suelo. Se comprueba el
  // segmento hueso-padre -> partícula, no solo la punta, para que la falda no
  // atraviese el muslo a media altura.
  //
  // `reference` es la posición que tiene esa misma partícula en el clip. Si el
  // clip ya la mete dentro de la cápsula (pelo o cintas apoyadas en el cuerpo),
  // no se corrige: la tela nace ahí y empujarla solo genera latigazos.
  pushOut(entry, point, anchor, reference) {
    let hit = false;
    const groups = entry.groups;
    // Cada cadena choca con los colisores de SU nodo de KawaiiPhysics. Las
    // cadenas que el AnimBlueprint no cubre (sin grupo) usan todos, y si un
    // grupo no define ninguno también se usan todos (mejor de más que de menos).
    const owner = Number.isFinite(entry.tuning?.index) ? entry.tuning.index : null;
    const ownColliders = owner !== null && this.colliderOwners?.has(owner);
    if (groups.length) {
      for (const collider of this.colliders) {
        if (!groups.includes(collider.group)) continue;
        if (ownColliders && collider.owner !== undefined && collider.owner !== owner) continue;
        const radius = collider.radius + entry.margin;
        // Solo pelo y cintas: si el clip ya las apoya dentro del cuerpo, no se
        // empujan (nacerían fuera). La falda sí se corrige siempre.
        if (entry.lenient && reference) {
          closestSegmentSegment(reference, reference, collider.wa, collider.wb, vClosestA, vClosestB);
          if (vClosestA.distanceTo(vClosestB) < radius) continue;
        }
        closestSegmentSegment(anchor, point, collider.wa, collider.wb, vClosestA, vClosestB);
        vRadial.subVectors(vClosestA, vClosestB);
        const distance = vRadial.length();
        if (distance >= radius) continue;

        // Si el hueso nace dentro de la cápsula (raíz de la falda en la cadera)
        // girarlo no arregla nada: solo corregimos a partir de un 15 % del hueso.
        vTmp.subVectors(point, anchor);
        const boneLength = vTmp.length();
        if (boneLength < 1e-6) continue;
        const t = THREE.MathUtils.clamp(vTmp.dot(vRest.subVectors(vClosestA, anchor)) / (boneLength * boneLength), 0, 1);
        if (t < 0.15) continue;

        if (distance < 1e-5) {
          vRadial.set(point.x - vClosestB.x, 0.0001, point.z - vClosestB.z);
          if (vRadial.lengthSq() < 1e-8) vRadial.set(1, 0, 0);
        }
        vRadial.normalize();
        const push = Math.min((radius - distance) / Math.max(t, 0.25), 0.25);
        point.addScaledVector(vRadial, push);
        hit = true;
      }
    }

    const ground = this.groundY + entry.ground;
    if (point.y < ground && !(reference && reference.y < ground)) {
      point.y = ground;
      hit = true;
    }

    if (hit) entry.velocity.multiplyScalar(0.35);
    return hit;
  }

  dispose() {
    this.entries.length = 0;
    this.colliders.length = 0;
    this.colliderOwners = new Set();
    this.root = null;
    this.pelvis = null;
    this.head = null;
    this.profile = null;
    this.colliderSpec = null;
    this.bonesByName = new Map();
  }
}
