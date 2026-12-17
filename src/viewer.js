import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutlinePass } from 'three/addons/postprocessing/OutlinePass.js';
import { SobelOutlinePass } from 'three/addons/postprocessing/SobelOutlinePass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { VignetteShader } from 'three/addons/shaders/VignetteShader.js';
import { SecondaryMotion } from './secondary.js';
import { readPoseFromFile, matchBoneName } from './poseImport.js';
import { outlineProfileForMaterial } from './wuwaOutline.js';

const FRAME = 1 / 30;
const UP = new THREE.Vector3(0, 1, 0);

// Estilos del modo referencia (para calcar) y su fondo de escenario.
const REFERENCE_STYLES = new Set(['normal', 'flat', 'silhouette', 'lines']);
const REFERENCE_BACKGROUNDS = {
  transparent: 'bg-transparent',
  white: 'bg-ref-white',
  gray: 'bg-ref-gray',
  dark: 'bg-studio',
};

// Partes que nunca se ocultan con "Ocultar todo": sin ellas el personaje
// desaparece y el ajuste se guarda, dejando la vista vacía en la siguiente carga.
// "Outfit" cuenta como cuerpo en modelos que no traen una malla "Body" aparte.
const ESSENTIAL_PARTS = /^(Body|Head|Face|Outfit)$/i;

// Clases CSS de fondo. Solo debe quedar activa una a la vez.
const BACKGROUND_CLASSES = [
  'bg-studio', 'bg-light', 'bg-jade', 'bg-transparent', 'bg-ref-white', 'bg-ref-gray',
];

/* ---------- Modo Warfarin: rim + contorno en el material (sin post-proceso) ---------- */

// Uniforms compartidos: entrar o salir del modo Warfarin no recompila shaders.
const warfarinRim = {
  color: { value: new THREE.Color(0xffe8cf) },
  power: { value: 3.2 },
  intensity: { value: 0.0 },
};

const WARFARIN_RIM_KEY = 'wuwa-warfarin-rim';
const WARFARIN_OUTLINE_KEY = 'wuwa-warfarin-outline';

// Añade un rim light tipo Fresnel al material estándar SIN sustituirlo, de forma
// que se conservan texturas, skinning, morph targets, sombras y tone mapping.
function patchWarfarinMaterial(mat) {
  if (!mat || !mat.isMeshStandardMaterial || mat.userData.warfarinPatched) return;
  mat.userData.warfarinPatched = true;

  const previousCompile = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    if (typeof previousCompile === 'function') previousCompile.call(mat, shader, renderer);

    shader.uniforms.uWarfarinRimColor = warfarinRim.color;
    shader.uniforms.uWarfarinRimPower = warfarinRim.power;
    shader.uniforms.uWarfarinRimIntensity = warfarinRim.intensity;

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\n' +
          'uniform vec3 uWarfarinRimColor;\n' +
          'uniform float uWarfarinRimPower;\n' +
          'uniform float uWarfarinRimIntensity;\n',
      )
      .replace(
        '#include <opaque_fragment>',
        '{\n' +
          '  vec3 wuwaN = normalize( normal );\n' +
          '  vec3 wuwaV = ( isOrthographic ) ? vec3( 0.0, 0.0, 1.0 ) : normalize( vViewPosition );\n' +
          // abs(): algunos modelos exportados traen las normales invertidas, y
          // así el rim sale igual de bien en ambos casos.
          '  float wuwaFacing = abs( dot( wuwaN, wuwaV ) );\n' +
          '  float wuwaRim = pow( clamp( 1.0 - wuwaFacing, 0.0, 1.0 ), uWarfarinRimPower ) * uWarfarinRimIntensity;\n' +
          '  outgoingLight += uWarfarinRimColor * wuwaRim;\n' +
          '}\n' +
          '#include <opaque_fragment>',
      );
  };

  mat.customProgramCacheKey = () => WARFARIN_RIM_KEY;
  mat.needsUpdate = true;
}

// Material del contorno: "cáscara" invertida (BackSide) desplazada **en espacio de
// pantalla** a lo largo de la normal proyectada. Al no mover el vértice en
// profundidad, la cáscara nunca atraviesa la superficie del personaje (las motas
// negras que salían con el desplazamiento en espacio de objeto) y el grosor queda
// constante en píxeles, se mire desde donde se mire.
function createOutlineMaterial(color, thicknessUniform, resolution, skinned, profile = null, vertexGreen = false) {
  const mat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(color),
    side: THREE.BackSide,
    toneMapped: false,
    fog: false,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uOutlineThickness = thicknessUniform;
    shader.uniforms.uOutlineResolution = { value: resolution };
    shader.uniforms.uOutlinePartWidth = { value: profile?.width ? profile.width / 0.12 : 1 };
    shader.vertexShader =
      'uniform float uOutlineThickness;\n' +
      'uniform vec2 uOutlineResolution;\n' +
      'uniform float uOutlinePartWidth;\n' +
      (vertexGreen ? 'attribute vec3 color;\n' : '') +
      (skinned ? '#define OUTLINE_SKINNED\n' : '') +
      shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <project_vertex>',
      /* glsl */ `
        vec4 mvPosition = vec4( transformed, 1.0 );
        #ifdef USE_BATCHING
          mvPosition = batchingMatrix * mvPosition;
        #endif
        #ifdef USE_INSTANCING
          mvPosition = instanceMatrix * mvPosition;
        #endif
        mvPosition = modelViewMatrix * mvPosition;
        gl_Position = projectionMatrix * mvPosition;

        #ifdef OUTLINE_SKINNED
          // 'transformedNormal' ya incluye skinning/morphing y está en espacio de vista.
          vec3 outlineNormal = transformedNormal;
          #ifdef FLIP_SIDED
            outlineNormal = -outlineNormal;
          #endif
        #else
          vec3 outlineNormal = normalize( normalMatrix * normal );
        #endif

        vec2 outlineDir = ( projectionMatrix * vec4( normalize( outlineNormal ), 0.0 ) ).xy;
        float outlineLen = length( outlineDir );
        if ( outlineLen > 1e-5 && uOutlineThickness > 0.0 ) {
          vec2 outlineAspect = vec2( uOutlineResolution.y / max( uOutlineResolution.x, 1.0 ), 1.0 );
          gl_Position.xy += ( outlineDir / outlineLen ) * outlineAspect
            * uOutlineThickness * uOutlinePartWidth
            ${vertexGreen ? '* mix( 0.35, 1.0, clamp( color.g, 0.0, 1.0 ) )' : ''}
            * ( 2.0 / max( uOutlineResolution.y, 1.0 ) ) * gl_Position.w;
        }
      `,
    );
  };

  mat.customProgramCacheKey = () => WARFARIN_OUTLINE_KEY + (skinned ? ':skin' : '') + (vertexGreen ? ':vertex-green' : '');
  return mat;
}

// UnrealBloomPass crea sus render targets en HalfFloat (RGBA16F). En Windows
// (ANGLE/D3D11, NVIDIA y también SwiftShader) esa combinación devuelve un
// patrón corrupto: un disco blanco gigante con borde rojo en vez del brillo.
// Con targets de 8 bits el bloom se ve limpio y el patrón desaparece. El buffer
// principal del composer sigue en HalfFloat, así que la imagen conserva su HDR;
// sólo se recortan a 1.0 los highlights que alimentan el bloom.
function useLdrBloomTargets(bloomPass) {
  const RT = bloomPass.renderTargetBright.constructor;
  const make = (rt) => new RT(rt.width, rt.height, { type: THREE.UnsignedByteType, depthBuffer: false });
  const swap = (rt) => {
    const next = make(rt);
    rt.dispose();
    return next;
  };
  bloomPass.renderTargetBright = swap(bloomPass.renderTargetBright);
  bloomPass.renderTargetsHorizontal = bloomPass.renderTargetsHorizontal.map(swap);
  bloomPass.renderTargetsVertical = bloomPass.renderTargetsVertical.map(swap);
}

function isGlassMaterial(mat) {
  if (!mat) return false;
  if (mat.transparent && mat.opacity < 0.95) return true;
  return /glass|lens|lente|gafas|sunglass/i.test(mat.name || '');
}

// El export R2T1ZhezhiMd10011 guardó los aros y patillas bajo el material
// "Down" (ropa), mientras los cristales están en "Glass". Sus piezas son
// componentes desconectados de la geometría: guardar dos índices permite
// ocultarlas con el mismo interruptor sin alterar el GLB ni sus morph targets.
function bakedGlassesFrameIndices(geometry) {
  const index = geometry?.index;
  const position = geometry?.attributes?.position;
  if (!index || !position) return null;

  const parent = Array.from({ length: position.count }, (_, i) => i);
  const root = (vertex) => {
    while (parent[vertex] !== vertex) {
      parent[vertex] = parent[parent[vertex]];
      vertex = parent[vertex];
    }
    return vertex;
  };
  for (let i = 0; i < index.count; i += 3) {
    const a = root(index.getX(i));
    parent[root(index.getX(i + 1))] = a;
    parent[root(index.getX(i + 2))] = a;
  }

  const components = new Map();
  for (let i = 0; i < position.count; i++) {
    const key = root(i);
    const box = components.get(key) || { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    for (let axis = 0; axis < 3; axis++) {
      const value = position.getComponent(i, axis);
      box.min[axis] = Math.min(box.min[axis], value);
      box.max[axis] = Math.max(box.max[axis], value);
    }
    components.set(key, box);
  }

  const frames = new Set([...components].filter(([, box]) => (
    box.min[1] > 1.35 && box.max[1] < 1.42 &&
    box.min[0] > -0.08 && box.max[0] < 0.08 &&
    box.min[2] > -0.05 && box.max[2] > 0.015
  )).map(([key]) => key));
  // Coordenadas específicas de este export: si cambia, no ocultar piezas al azar.
  if (frames.size < 20 || frames.size > 40) return null;

  const kept = [];
  for (let i = 0; i < index.count; i += 3) {
    if (frames.has(root(index.getX(i)))) continue;
    kept.push(index.getX(i), index.getX(i + 1), index.getX(i + 2));
  }
  return new THREE.BufferAttribute(new index.array.constructor(kept), 1);
}

function isFacialOutlineMaterial(mat) {
  const name = mat?.name || '';
  return /(?:^|[_\s])(?:face|eye|mouth|teeth|tongue|rostro|cara|ojo|boca)(?:$|[_\s\d])/i.test(name)
    || /(?:Face|Eye|Mouth|Teeth|Tongue)$/.test(name);
}

function isFaceContourMaterial(mat) {
  const name = mat?.name || '';
  return /(?:^|[_\s])(?:face|rostro|cara)(?:$|[_\s\d])/i.test(name) || /Face$/.test(name);
}

function isEyeContourMaterial(mat) {
  const name = mat?.name || '';
  return /(?:^|[_\s])(?:eye|ojo)(?:$|[_\s\d])/i.test(name) || /Eye$/.test(name);
}

/* ---------- Pase de salida (tone mapping + sRGB) ---------- */

// El EffectComposer renderiza la escena a un render target, y en ese caso
// three.js NO aplica tone mapping ni codificación sRGB (lo deja en lineal).
// Los pases (bloom, contornos, viñeteo) escriben esos valores lineales en el
// canvas, por lo que la imagen sale oscura y saturada. Este pase final hace lo
// mismo que el OutputPass oficial: ACES filmic + transferencia sRGB.
const FinishShader = {
  name: 'FinishShader',
  uniforms: {
    tDiffuse: { value: null },
    toneMappingExposure: { value: 1.0 },
    uVibrance: { value: 0.35 },
    uSaturation: { value: 1.0 },
    uContrast: { value: 1.06 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uVibrance;
    uniform float uSaturation;
    uniform float uContrast;
    varying vec2 vUv;

    // 'toneMappingExposure', 'ACESFilmicToneMapping' y 'sRGBTransferOETF' ya
    // vienen inyectados por three.js en el prefijo de cualquier ShaderMaterial.
    void main() {
      vec4 texel = texture2D( tDiffuse, vUv );
      vec3 color = ACESFilmicToneMapping( max( texel.rgb, vec3( 0.0 ) ) );

      // Viveza: recupera la saturación que se pierde con el tone mapping
      // filmico, incidiendo más en los tonos apagados que en los ya vivos.
      float luma = dot( color, vec3( 0.2126, 0.7152, 0.0722 ) );
      float maxc = max( color.r, max( color.g, color.b ) );
      float minc = min( color.r, min( color.g, color.b ) );
      float sat = maxc > 0.0001 ? ( maxc - minc ) / maxc : 0.0;
      float boost = ( 1.0 + uVibrance * ( 1.0 - sat ) ) * uSaturation;
      color = clamp( mix( vec3( luma ), color, boost ), 0.0, 1.0 );

      // Contraste suave ya en espacio de pantalla.
      color = pow( color, vec3( 1.0 / max( uContrast, 0.001 ) ) );

      gl_FragColor = sRGBTransferOETF( vec4( color, texel.a ) );
    }
  `,
};

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

// Sombra de contacto suave (degradado radial) que se coloca bajo los pies.
// Aporta el "asentamiento" tipo estudio que las sombras proyectadas por sí
// solas no consiguen cuando el mapa de sombras tiene poca resolución.
function createContactShadow() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0.0, 'rgba(0,0,0,0.42)');
  gradient.addColorStop(0.45, 'rgba(0,0,0,0.24)');
  gradient.addColorStop(1.0, 'rgba(0,0,0,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;

  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.renderOrder = 1;
  mesh.userData.contactShadow = true;
  return mesh;
}

function disposeObject(root) {
  if (!root) return;
  root.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose();
    const materials = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    for (const mat of materials) {
      for (const value of Object.values(mat)) {
        if (value && value.isTexture) value.dispose();
      }
      mat.dispose?.();
    }
  });
}

function normalisePath(value) {
  return String(value).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

function pickMainFile(files) {
  const candidates = files.filter((file) => /\.(glb|gltf)$/i.test(file.name));
  candidates.sort((a, b) => {
    const pathA = normalisePath(a.relativePath || a.webkitRelativePath || a.name);
    const pathB = normalisePath(b.relativePath || b.webkitRelativePath || b.name);
    const depthA = (pathA.match(/\//g) || []).length;
    const depthB = (pathB.match(/\//g) || []).length;
    if (depthA !== depthB) return depthA - depthB;
    const extA = /\.glb$/i.test(a.name) ? 0 : 1;
    const extB = /\.glb$/i.test(b.name) ? 0 : 1;
    if (extA !== extB) return extA - extB;
    return pathA.length - pathB.length;
  });
  return candidates[0] || null;
}

function resolveAssetUrl(url, map, base) {
  let clean = String(url).split('?')[0].split('#')[0];

  if (/^(blob:|data:)/i.test(clean)) return url;
  if (/^https?:/i.test(clean)) {
    try {
      clean = new URL(clean).pathname;
    } catch {
      return url;
    }
  }

  clean = normalisePath(clean);
  const variants = [clean];
  try {
    variants.push(decodeURIComponent(clean));
  } catch {
    /* secuencias inválidas: nos quedamos con la ruta tal cual */
  }

  for (const variant of variants) {
    const rel = base && variant.startsWith(base) ? variant.slice(base.length) : variant;
    if (map.has(rel)) return map.get(rel);
  }

  for (const variant of variants) {
    const rel = (base && variant.startsWith(base) ? variant.slice(base.length) : variant).toLowerCase();
    if (map.has(rel)) return map.get(rel);
    for (const [key, value] of map) {
      const lowerKey = key.toLowerCase();
      if (lowerKey === rel || lowerKey.endsWith(`/${rel}`)) return value;
    }
  }

  return url;
}

export class Viewer {
  constructor(container, opts = {}) {
    this.container = container;
    this.onTick = opts.onTick || (() => {});
    this.onLoad = opts.onLoad || (() => {});
    this.onError = opts.onError || (() => {});
    this.onProgress = opts.onProgress || (() => {});

    this.scene = new THREE.Scene();
    this.scene.background = null;

    this.persp = new THREE.PerspectiveCamera(35, 1, 0.01, 8000);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -8000, 8000);
    this.camera = this.persp;
    this.projection = 'persp';

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.shadowMap.enabled = true;
    // VSM da penumbras suaves y limpias (PCF de 5 muestras se ve granulado).
    this.renderer.shadowMap.type = THREE.VSMShadowMap;
    this.renderer.setClearAlpha(0);
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.screenSpacePanning = true;
    this.controls.minPolarAngle = 0.02;
    this.controls.maxPolarAngle = Math.PI - 0.02;
    this.controls.target.set(0, 0.95, 0);
    this.controls.enableZoom = true;
    this.controls.zoomSpeed = 0.8;

    this.glassOpacity = 0.6;

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.environment;
    this.scene.environmentIntensity = 0.65;
    pmrem.dispose();

    // Luz de relleno ambiental (cielo frío / suelo oscuro): evita que las
    // zonas en sombra queden planas y negras, como en el visor de referencia.
    this.hemi = new THREE.HemisphereLight(0xdbe7f5, 0x2a3037, 0.35);
    this.scene.add(this.hemi);

    this.key = new THREE.DirectionalLight(0xfff2e0, 2.2);
    this.key.position.set(2.8, 4.8, 3.6);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.bias = -0.0002;
    this.key.shadow.normalBias = 0.01;
    this.key.shadow.radius = 18;
    this.key.shadow.blurSamples = 12;
    this.scene.add(this.key);
    this.scene.add(this.key.target);

    this.fill = new THREE.DirectionalLight(0xa9d9ff, 0.8);
    this.fill.position.set(-4, 2.4, -2.5);
    this.scene.add(this.fill);

    this.rim = new THREE.DirectionalLight(0xffd9a0, 1.15);
    this.rim.position.set(-1.5, 3.4, -5);
    this.scene.add(this.rim);

    this.ground = new THREE.Mesh(
      new THREE.PlaneGeometry(60, 60),
      new THREE.ShadowMaterial({ color: 0x0d141b, opacity: 0.28, transparent: true }),
    );
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.scene.add(this.ground);

    this.contactShadow = createContactShadow();
    this.contactShadow.visible = false;
    this.scene.add(this.contactShadow);

    this.grid = new THREE.GridHelper(30, 60, 0x3fd0c9, 0x55636e);
    this.grid.material.transparent = true;
    this.grid.material.opacity = 0.24;
    this.grid.position.y = 0.001;
    this.scene.add(this.grid);

    this.clock = new THREE.Clock();
    this.mixer = null;
    this.model = null;
    this.clips = [];
    this.actions = [];
    this.action = null;
    this.playing = false;
    this.activeClipBaked = false;
    this.speed = 1;
    this.loop = true;
    this.locked = false;

    // Física secundaria (pelo, falda, cintas) sobre la animación horneada.
    this.secondary = null;
    this.secondaryOn = true;
    this.secondaryStrength = 1;
    this.secondaryCollide = true;

    this.bg = 'bg-studio';
    this.shadows = true;
    this.gridOn = true;
    this.rimOn = true;
    this.autoRotate = false;
    this.expressions = new Map();
    this.expression = null;
    this.expressionWeights = new Map();
    this.defaultCamera = null;
    this.character = null;
    this.importedUrls = [];

    // Model parts system
    this.modelParts = new Map();
    this.partVisibility = new Map();

    // Control de visibilidad por malla (independiente de la parte y el material).
    this.meshList = [];
    this.meshVisibility = new Map();
    this.bakedGlassesFrames = [];

    // Material-based visibility control
    this.materialVisibility = new Map();
    this.materialOriginalOpacity = new Map();

    // Background model
    this.bgModel = null;
    this.bgLoadToken = 0;

    // Custom materials cache
    this.customMaterials = new Map();

    // Shader mode: 'post' (post-processing) | 'warfarin' (rim + contorno en material)
    this.shaderMode = 'post';
    this.outlineHulls = [];
    this.outlineColor = '#000000';
    this.outlineWanted = true;
    this.outlineStrength = 3;
    this.warfarinOutlineWidth = 0.008;
    this.warfarinRimIntensity = 0.6;
    // Grosor del hull en píxeles + tamaño del framebuffer (para el contorno en
    // espacio de pantalla). El uniform se comparte entre todos los hulls.
    this.outlineThicknessUniform = { value: 0 };
    this.outlineResolution = new THREE.Vector2(1, 1);
    this.postPassState = null;

    // Modo referencia para dibujo: materiales planos, fondo limpio y hoja de
    // vistas. 'normal' deja el render del visor tal cual.
    this.referenceStyle = 'normal'; // normal | flat | silhouette | lines
    this.referenceBg = 'transparent';
    this.referenceOutlineWidth = 0.006;
    this.referenceFaceOutline = false;
    this.referenceOriginals = new Map();
    this.referenceMaterials = [];
    this.flatWuwaOriginals = new Map();
    this.flatWuwaMaterials = [];

    // Pose manual (FK) sobre el esqueleto ya cargado. Los marcadores viven en
    // la escena (no en el modelo) para que el GLB exportado no los incluya.
    this.posing = false;
    this.poseBones = [];
    this.poseBoneGroups = new Set(['main']);
    this.poseLimits = true;
    this.poseSelected = null;
    this.poseDrag = null;
    this.poseMarkerGeo = null;
    this.poseMarkerMat = null;
    this.poseMarkers = new THREE.Group();
    this.poseMarkers.name = '__poseMarkers';
    this.poseMarkers.visible = false;
    this.scene.add(this.poseMarkers);

    // Gizmo tipo TransformControls (traslación + rotación) para el hueso seleccionado.
    // Por defecto empieza en rotación y con un tamaño discreto: lo justo para
    // agarrar los anillos sin tapar la articulación.
    this.poseGizmo = new TransformControls(this.camera, this.renderer.domElement);
    this.poseGizmo.setMode('rotate');
    this.poseGizmo.setSize(0.7);
    this.poseGizmo.setTranslationSnap(0.01);
    this.poseGizmo.setRotationSnap(THREE.MathUtils.degToRad(15));
    this.poseGizmo.setScaleSnap(0.1);

    // Colores tipo posemy.art (rojo/verde/azul vibrantes).
    this.poseGizmo.setColors(0xff3333, 0x33ff33, 0x3333ff, 0xffff33);

    // En three r169+ TransformControls ya no es un Object3D: el dibujo del gizmo
    // vive en un helper que hay que añadir a la escena. Sin esto el gizmo
    // existía pero era invisible (solo se veían los marcadores de los huesos).
    this.poseGizmoHelper = this.poseGizmo.getHelper();
    this.poseGizmoHelper.name = '__poseGizmo';
    this.poseGizmoHelper.visible = false;
    this.scene.add(this.poseGizmoHelper);

    this.poseGizmo.addEventListener('change', () => this.onPoseGizmoChange());
    this.poseGizmo.addEventListener('mouseDown', () => {
      this.controls.enabled = false;
      this.poseGizmoDragging = true;
      this.captureGizmoStart();
    });
    this.poseGizmo.addEventListener('mouseUp', () => { this.controls.enabled = !this.locked; this.poseGizmoDragging = false; this.gizmoStart = null; });
    this.poseGizmoDragging = false;
    this.gizmoStart = null;
    this.poseGizmoMode = 'rotate';

    this.onPoseChange = opts.onPoseChange || (() => {});
    this.onToast = opts.onToast || ((msg) => { console.log('[viewer]', msg); });
    this.poseRay = new THREE.Raycaster();
    this.posePointer = new THREE.Vector2();
    this.poseAxis = new THREE.Vector3();
    this.poseDelta = new THREE.Quaternion();
    this.poseParent = new THREE.Quaternion();
    this.poseLocal = new THREE.Quaternion();
    this.bindPoseInput();

    this.applyBackground(this.bg);
    this.applyShadows(true);
    this.applyGrid(true);

    this.controls.addEventListener('change', () => {
      if (this.projection === 'ortho') this.updateOrthoFrustum();
    });

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.composer = new EffectComposer(this.renderer);
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight),
      1.0,
      0.4,
      0.85
    );
    useLdrBloomTargets(this.bloomPass);
    this.composer.addPass(this.bloomPass);
    this.outlinePass = new OutlinePass(
      new THREE.Vector2(window.innerWidth, window.innerHeight),
      this.scene,
      this.camera
    );
    this.outlinePass.edgeStrength = 3.0;
    this.outlinePass.edgeGlow = 0.0;
    this.outlinePass.edgeThickness = 1.0;
    this.outlinePass.downSampleRatio = 1;
    this.outlinePass.pulsePeriod = 0;
    this.outlinePass.visibleEdgeColor.set('#000000');
    this.outlinePass.hiddenEdgeColor.set('#000000');
    this.composer.addPass(this.outlinePass);

    // Sobel outline pass (bordes internos reales por normales/profundidad)
    this.sobelPass = new SobelOutlinePass(
      new THREE.Vector2(window.innerWidth, window.innerHeight),
      this.scene,
      this.camera
    );
    this.sobelPass.edgeStrength = 3.0;
    this.sobelPass.edgeGlow = 0.0;
    this.sobelPass.edgeThickness = 1.0;
    this.sobelPass.normalThreshold = 0.1;
    this.sobelPass.depthThreshold = 0.01;
    this.sobelPass.useNormalMap = true;
    this.sobelPass.useDepthMap = true;
    this.sobelPass.visibleEdgeColor.set('#000000');
    this.sobelPass.hiddenEdgeColor.set('#000000');
    this.composer.addPass(this.sobelPass);

    this.vignettePass = new ShaderPass(VignetteShader);
    this.vignettePass.enabled = false;
    this.composer.addPass(this.vignettePass);

    // Pase final de salida (ACES + sRGB). Debe ir siempre al final y activo:
    // es el que convierte el buffer lineal del composer en imagen de pantalla.
    this.finishPass = new ShaderPass(FinishShader);
    this.finishPass.uniforms.toneMappingExposure.value = this.renderer.toneMappingExposure;
    this.finishPass.enabled = true;
    this.composer.addPass(this.finishPass);

    this.renderer.setAnimationLoop(() => this.frame());
  }

  /* ---------- Escena ---------- */

  resize() {
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    if (!width || !height) return;
    this.renderer.setSize(width, height, false);
    this.renderer.getDrawingBufferSize(this.outlineResolution);
    this.composer?.setSize(width, height);
    this.outlinePass?.setSize(width, height);
    this.sobelPass?.setSize(width, height);
    this.persp.aspect = width / height;
    this.persp.updateProjectionMatrix();
    this.updateOrthoFrustum();
  }

  updateOrthoFrustum() {
    const height = this.container.clientHeight || window.innerHeight;
    const width = this.container.clientWidth || window.innerWidth;
    if (this.projection !== 'ortho') return;
    const dist = Math.max(this.camera.position.distanceTo(this.controls.target), 0.001);
    const h = 2 * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2)) * dist;
    const w = h * (width / height);
    this.ortho.left = -w / 2;
    this.ortho.right = w / 2;
    this.ortho.top = h / 2;
    this.ortho.bottom = -h / 2;
    this.ortho.updateProjectionMatrix();
  }

  frame() {
    const dt = Math.min(this.clock.getDelta(), 0.1);
    if (this.autoRotate) {
      const offset = new THREE.Vector3().subVectors(this.camera.position, this.controls.target);
      offset.applyAxisAngle(UP, dt * 0.35);
      this.camera.position.copy(this.controls.target).add(offset);
    }
    this.controls.update();
    if (this.mixer && !this.posing) {
      if (this.playing) {
        this.mixer.update(dt * this.speed);
      } else {
        this.mixer.update(0);
      }
    }
    this.applyExpressionWeights();
    // Física secundaria: se simula en tiempo real (no escala con la velocidad
    // del clip; al pausar, el muelle se asienta y devuelve la pose original).
    // Con la pose manual activa se congela para no pelear con el ratón.
    if (!this.posing) this.secondary?.update(dt);
    this.updatePoseMarkers();
    this.syncOutlineHulls();

    this.renderScene();
    this.onTick({
      playing: this.playing,
      time: this.action ? this.action.time : 0,
      duration: this.action ? this.action.getClip().duration : 0,
    });
  }

  // El modo referencia renderiza sin post-proceso: sale limpio (y con alfa)
  // para calcar, sin bloom ni contornos de pantalla.
  renderScene() {
    if (this.referenceStyle !== 'normal') {
      this.renderer.render(this.scene, this.camera);
    } else {
      this.composer.render();
    }
  }

  /* ---------- Carga ---------- */

  async load(character, isCurrent = () => true) {
    this.character = character;
    const gltf = await new Promise((resolve, reject) => {
      new GLTFLoader().load(
        character.file,
        resolve,
        (event) => {
          if (event && event.total) {
            this.onProgress?.(event.loaded / event.total, event.loaded, event.total);
          } else if (event) {
            this.onProgress?.(null, event.loaded, 0);
          }
        },
        (err) => reject(err),
      );
    });
    if (!isCurrent()) return;
    this.applyGltf(gltf, character);
    this.releaseImportUrls();
  }

  /* Carga una carpeta exportada sin copiarla al proyecto: crea blob URLs
     para el .gltf/.bin/texturas y deja que GLTFLoader resuelva las relativas. */
  async loadFromFiles(files, character, isCurrent = () => true) {
    const map = new Map();
    const urls = [];

    for (const file of files) {
      const path = normalisePath(file.relativePath || file.webkitRelativePath || file.name);
      const url = URL.createObjectURL(file);
      urls.push(url);
      map.set(path, url);
      map.set(path.toLowerCase(), url);
    }

    const main = pickMainFile(files);
    if (!main) {
      for (const url of urls) URL.revokeObjectURL(url);
      throw new Error('No hay ningún .glb o .gltf en la selección.');
    }

    const mainPath = normalisePath(main.relativePath || main.webkitRelativePath || main.name);
    const base = mainPath.includes('/') ? mainPath.slice(0, mainPath.lastIndexOf('/') + 1) : '';

    this.character = character;
    this.onProgress?.(null);

    const manager = new THREE.LoadingManager();
    manager.setURLModifier((url) => resolveAssetUrl(url, map, base));

    let gltf;
    try {
      gltf = await new Promise(async (resolve, reject) => {
        const loader = new GLTFLoader(manager);
        try {
          if (/\.glb$/i.test(main.name)) {
            const buffer = await main.arrayBuffer();
            loader.parse(buffer, base, resolve, reject);
          } else {
            const text = await main.text();
            loader.parse(text, base, resolve, reject);
          }
        } catch (error) {
          reject(error);
        }
      });
    } catch (error) {
      for (const url of urls) URL.revokeObjectURL(url);
      throw error;
    }

    if (!isCurrent()) {
      for (const url of urls) URL.revokeObjectURL(url);
      return;
    }

    try {
      this.applyGltf(gltf, character || {});
    } catch (error) {
      for (const url of urls) URL.revokeObjectURL(url);
      throw error;
    }

    this.releaseImportUrls();
    this.importedUrls = urls;
  }

  applyGltf(gltf, character = {}) {
    this.disposeModel();

    const model = gltf.scene || gltf.scenes?.[0];
    if (!model) throw new Error('El archivo no contiene una escena válida.');

    // Build model parts map
    this.modelParts.clear();
    this.partVisibility.clear();
    this.meshList = [];
    this.meshVisibility.clear();
    this.bakedGlassesFrames = [];

    model.traverse((obj) => {
      if (!obj.isMesh) return;
      obj.castShadow = true;
      obj.receiveShadow = true;
      obj.frustumCulled = false;
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      if (materials.some((mat) => mat?.name === 'MI_R2T1ZhezhiMd10011Down')) {
        const hiddenIndex = bakedGlassesFrameIndices(obj.geometry);
        if (hiddenIndex) this.bakedGlassesFrames.push({ geometry: obj.geometry, originalIndex: obj.geometry.index, hiddenIndex });
      }
      for (const mat of materials) {
        if (!mat) continue;
        const isGlass = /glass|lente|gafas|sunglass/i.test(mat.name || '');
        const isHair = /hair|bangs|cabello|pelo/i.test(mat.name || '');
        if (isGlass) {
          mat.metalness = 0.05;
          mat.roughness = 0.04;
          if ('envMapIntensity' in mat) mat.envMapIntensity = 2.0;
          mat.transparent = true;
          mat.opacity = this.glassOpacity;
        } else if (isHair) {
          // Un poco de brillo especular para que el pelo no quede mate y plano.
          if ('roughness' in mat) mat.roughness = Math.min(mat.roughness ?? 1, 0.55);
          if ('envMapIntensity' in mat) mat.envMapIntensity = 1.0;
        } else {
          if ('envMapIntensity' in mat) mat.envMapIntensity = 0.85;
        }
        if (mat.map) mat.map.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
        patchWarfarinMaterial(mat);
        mat.needsUpdate = true;
      }

      // Categorize mesh into parts. Los nombres de malla de Unreal suelen ser
      // genéricos ("..._LOD0_1"), así que también se miran los materiales.
      const partName = this.guessPartName(obj.name, materials);
      if (!this.modelParts.has(partName)) {
        this.modelParts.set(partName, []);
        this.partVisibility.set(partName, true);
      }
      this.modelParts.get(partName).push(obj);
      obj.userData.partName = partName;

      // Lista de mallas para el control individual. La clave se basa en el
      // nombre, que se conserva entre cargas del mismo GLB.
      const meshName = obj.name || `Malla ${this.meshList.length + 1}`;
      let meshKey = meshName;
      for (let n = 2; this.meshList.some((entry) => entry.key === meshKey); n += 1) {
        meshKey = `${meshName}#${n}`;
      }
      this.meshList.push({
        key: meshKey,
        mesh: obj,
        name: meshName,
        part: partName,
        materials: materials.map((mat) => mat?.name).filter(Boolean),
      });
    });

    this.model = model;

    if (Array.isArray(character.rotation)) {
      const [rx, ry, rz] = character.rotation;
      model.rotation.set(
        THREE.MathUtils.degToRad(rx || 0),
        THREE.MathUtils.degToRad(ry || 0),
        THREE.MathUtils.degToRad(rz || 0),
      );
    }
    this.scene.add(model);

    // Seleccionar modelo para OutlinePass
    if (this.outlinePass) {
      this.outlinePass.selectedObjects = [model];
    }

    this.fit(model, character);

    // Configurar Sobel outline pass si está activo
    this.sobelPass.enabled = !!this.outlineEnabled && this.shaderMode === 'post';

    // Guardar la pose de reposo/bind antes de reproducir cualquier animación.
    this.captureBindPose(model);
    this.setupAnimations(gltf.animations || [], character);
    this.setupExpressions(model);

    // Simulación de pelo/falda/cintas + apoyo en el suelo (opcional por ficha).
    this.setupSecondary();
    this.alignFeetToGround(character);

    // Modo Warfarin: contorno por "cáscara" invertida (se hace tras el fit
    // para que el contorno no altere el encuadre calculado).
    if (this.shaderMode !== 'post') {
      if (this.shaderMode === 'flat-wuwa') this.applyFlatWuwaMaterials();
      if (this.referenceStyle === 'normal') this.applyWarfarinMode();
    }

    // Si el usuario venía en modo referencia, se aplica al modelo nuevo.
    if (this.referenceStyle !== 'normal') this.applyReferenceStyle(this.referenceStyle);

    // El fondo elegido por el usuario manda: puede ser un fondo CSS o un GLB
    // del manifiesto del personaje (state.bg = "bg-3d-<clave>").
    this.applyBackground(this.bg);

    this.notifyLoad(character);
    this.loadExtraClips(character).catch((error) => {
      console.warn('[wuwa] clips extra:', error?.message || error);
    });
  }

  notifyLoad(character = this.character) {
    this.onLoad({
      name: character?.name,
      clips: this.clips.map((clip, index) => ({
        index,
        name: clip.name,
        duration: clip.duration,
        baked: clip.bakedSecondary === true,
      })),
      activeClip: this.action ? this.clips.indexOf(this.action.getClip()) : -1,
      expressions: [...this.expressions.keys()],
      parts: [...this.modelParts.keys()].map(name => ({
        name,
        visible: this.partVisibility.get(name) ?? true,
      })),
    });
  }

  /* ---------- Clips extra (animaciones fuera del GLB) ---------- */

  // `extraClips` en el manifiesto: GLB ligeros con solo esqueleto + clips,
  // generados con `tools/ueanim-to-glb.py` (p. ej. una animación de diálogo que
  // FModel exporta aparte). Se enlazan al esqueleto ya cargado por nombre de
  // hueso, así que no hace falta volver a exportar el modelo ni las texturas.
  async loadExtraClips(character) {
    const urls = Array.isArray(character?.extraClips) ? character.extraClips : [];
    if (!urls.length) return [];
    const mixer = this.mixer;
    const model = this.model;
    const added = [];

    for (const url of urls) {
      let gltf;
      try {
        gltf = await new Promise((resolve, reject) => {
          new GLTFLoader().load(url, resolve, undefined, reject);
        });
      } catch (error) {
        console.warn(`[wuwa] no pude cargar el clip extra ${url}:`, error?.message || error);
        continue;
      }
      // Si mientras descargaba se cambió de personaje, se descarta.
      if (!this.mixer || this.mixer !== mixer || this.model !== model) return added;

      for (const raw of gltf.animations || []) {
        const clip = this.retargetClip(raw);
        if (!clip || !clip.tracks.length) continue;
        const name = this.clips.some((c) => c.name === clip.name) ? `${clip.name} (extra)` : clip.name;
        clip.name = name;
        this.clips.push(clip);
        const action = this.mixer.clipAction(clip);
        action.setLoop(this.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
        action.clampWhenFinished = true;
        this.actions.push(action);
        added.push({ name, duration: clip.duration, tracks: clip.tracks.length });
      }
    }

    if (added.length) this.notifyLoad(character);
    return added;
  }

  // Deja el clip en condiciones de reproducirse sobre este esqueleto:
  // - fuera las pistas de posición que no coinciden con el reposo (root motion),
  //   porque desplazarían al personaje fuera del encuadre;
  // - fuera las de escala (constantes en estos clips);
  // - marca el clip si ya trae horneada la física secundaria (pelo/falda/cintas).
  retargetClip(clip) {
    const tracks = [];
    for (const track of clip.tracks) {
      const dot = track.name.lastIndexOf('.');
      if (dot < 0) continue;
      const path = track.name.slice(dot + 1);
      const boneName = track.name.slice(0, dot);

      if (path === 'scale') continue;

      if (path === 'position') {
        const bone = this.model?.getObjectByName(boneName);
        if (!bone || track.values.length < 3) continue;
        let offset = 0;
        for (let i = 0; i < 3; i++) {
          offset = Math.max(offset, Math.abs(track.values[i] - bone.position.getComponent(i)));
        }
        // 5 mm: por debajo es el propio reposo (redondeo del export).
        if (offset > 0.005) continue;
      }

      tracks.push(track);
    }
    if (!tracks.length) return null;
    const prepared = new THREE.AnimationClip(clip.name, clip.duration, tracks);
    prepared.bakedSecondary = this.clipHasBakedSecondary(prepared);
    return prepared;
  }

  /* ---------- Modo Warfarin ---------- */

  // Crea una "cáscara" de contorno por malla (estilo anime / Warfarin).
  // No sustituye los materiales originales: solo añade una copia invertida.
  buildOutlineHulls(root = this.model) {
    this.clearOutlineHulls();
    if (!root) return;
    root.updateMatrixWorld(true);

    const color = this.outlineColor || '#0b0e14';
    const visible = this.hullOutlineVisible();
    const faceOn = this.referenceStyle === 'lines' && this.referenceFaceOutline;
    const gameStyle = ['wuwa', 'flat-wuwa'].includes(this.shaderMode) && this.referenceStyle === 'normal';
    let zhezhiModel = false;
    if (gameStyle) root.traverse((obj) => {
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      if (materials.some((mat) => outlineProfileForMaterial(mat?.name))) zhezhiModel = true;
    });

    root.traverse((obj) => {
      if (!obj.isMesh || obj.userData.warfarinOutline) return;
      const geometry = obj.geometry;
      if (!geometry || !geometry.attributes || !geometry.attributes.normal) return;
      if (!geometry.boundingSphere) geometry.computeBoundingSphere();
      const radius = geometry.boundingSphere ? geometry.boundingSphere.radius : 1;

      const sourceMaterials = Array.isArray(obj.material) ? obj.material : [obj.material];
      // Ojos y cuerpo usan la misma cáscara en ambos modos. La cara necesita
      // silueta en Entintado; en Línea sigue siendo opcional. Boca, dientes y
      // lentes no reciben cáscara.
      const outlineDetail = (mat) => isEyeContourMaterial(mat)
        || (faceOn && isFaceContourMaterial(mat));
      const excluded = (mat) => isGlassMaterial(mat)
        || (zhezhiModel && !outlineProfileForMaterial(mat?.name))
        || (isFacialOutlineMaterial(mat) && !outlineDetail(mat)
          && !(this.referenceStyle !== 'lines' && isFaceContourMaterial(mat)));
      if (sourceMaterials.every(excluded)) return;

      const outlineMaterials = sourceMaterials.map((mat) => {
        if (excluded(mat)) return null;
        const profile = gameStyle ? outlineProfileForMaterial(mat?.name) : null;
        // No hay color explícito en todos los MI_*_OL: derivar uno tenue del
        // material base, sin afirmar que reproduce el shader original.
        const derived = mat?.color?.clone().multiplyScalar(0.20) || new THREE.Color(color);
        return createOutlineMaterial(
          profile?.color || (profile ? derived : color),
          this.outlineThicknessUniform,
          this.outlineResolution,
          !!obj.isSkinnedMesh,
          profile,
          !!profile && !!geometry.attributes.color,
        );
      });
      const hiddenMat = new THREE.MeshBasicMaterial({ visible: false });

      const hullMaterials = outlineMaterials.map((mat) => mat || hiddenMat);
      // Con un array de un solo material el renderer no dibuja nada si la
      // geometría no tiene grupos (caso habitual en GLB de un solo primitivo).
      const hullMaterial = hullMaterials.length === 1 ? hullMaterials[0] : hullMaterials;

      let hull;
      if (obj.isSkinnedMesh) {
        hull = new THREE.SkinnedMesh(geometry, hullMaterial);
        hull.bindMode = obj.bindMode;
        hull.bind(obj.skeleton, obj.bindMatrix);
        hull.morphTargetDictionary = obj.morphTargetDictionary;
        hull.morphTargetInfluences = obj.morphTargetInfluences;
      } else {
        hull = new THREE.Mesh(geometry, hullMaterial);
      }

      if (!obj.parent) return;

      hull.name = `${obj.name || 'mesh'}__warfarin_outline`;
      hull.userData.warfarinOutline = true;
      hull.castShadow = false;
      hull.receiveShadow = false;
      hull.frustumCulled = false;
      hull.matrixAutoUpdate = false;
      hull.matrix.copy(obj.matrix);
      hull.matrixWorldNeedsUpdate = true;
      hull.renderOrder = (obj.renderOrder || 0) - 1;
      hull.visible = visible && obj.visible;

      obj.parent.add(hull);
      this.outlineHulls.push({ hull, source: obj, materials: [...outlineMaterials.filter(Boolean), hiddenMat], radius });
    });

    this.applyHullOutlineStyle();
  }

  clearOutlineHulls() {
    for (const entry of this.outlineHulls || []) {
      entry.hull.parent?.remove(entry.hull);
      for (const mat of entry.materials) mat?.dispose();
      // La geometría es compartida con el modelo original: no se libera aquí.
    }
    if (this.outlineHulls) this.outlineHulls.length = 0;
  }

  // ¿Debe verse el contorno del modo Warfarin? Respeta el interruptor
  // "Outline" y el grosor/fuerza a 0, para que la UI mande de verdad.
  hullOutlineVisible() {
    // El estilo "línea" del modo referencia usa la misma cáscara invertida.
    if (this.referenceStyle === 'lines') return (this.outlineStrength ?? 3) > 0;
    return (
      this.shaderMode !== 'post' &&
      this.outlineWanted !== false &&
      (this.outlineStrength ?? 3) > 0 &&
      (this.warfarinOutlineWidth ?? 0) > 0
    );
  }

  // Aplica visibilidad, grosor y opacidad actuales a todos los hulls.
  applyHullOutlineStyle() {
    if (!this.outlineHulls || this.outlineHulls.length === 0) return;
    const visible = this.hullOutlineVisible();
    const width = this.referenceStyle === 'lines'
      ? this.referenceOutlineWidth
      : (this.warfarinOutlineWidth || 0);
    const factor = Math.max(width, 0);
    const alpha = Math.min(Math.max((this.outlineStrength ?? 3) / 3, 0), 1);

    // Grosor en píxeles: 'warfarinOutlineWidth' vale 0.008 con grosor 1 en la UI,
    // así que 400 px/unidad deja ~3 px de contorno por defecto.
    if (this.outlineThicknessUniform) this.outlineThicknessUniform.value = factor * 400;

    for (const entry of this.outlineHulls) {
      for (const mat of entry.materials.slice(0, -1)) {
        if (mat.opacity !== alpha) mat.opacity = alpha;
        const transparent = alpha < 1;
        if (mat.transparent !== transparent) {
          mat.transparent = transparent;
          mat.depthWrite = !transparent;
          mat.needsUpdate = true;
        }
      }
      const wantVisible = visible && (entry.source?.visible ?? true);
      if (entry.hull.visible !== wantVisible) entry.hull.visible = wantVisible;
    }
  }

  syncOutlineHulls() {
    if (!this.outlineHulls || this.outlineHulls.length === 0) return;
    const visible = this.hullOutlineVisible();
    for (const { hull, source } of this.outlineHulls) {
      if (!source.parent) continue;
      hull.matrix.copy(source.matrix);
      hull.matrixWorldNeedsUpdate = true;
      const wantVisible = visible && source.visible;
      if (hull.visible !== wantVisible) hull.visible = wantVisible;
    }
  }

  applyWarfarinMode() {
    warfarinRim.intensity.value = this.shaderMode === 'warfarin' ? this.warfarinRimIntensity : 0;
    this.buildOutlineHulls(this.model);
  }

  disableWarfarinMode() {
    warfarinRim.intensity.value = 0.0;
    this.clearOutlineHulls();
  }

  setWarfarinRim(intensity, power, color) {
    if (intensity !== undefined) {
      this.warfarinRimIntensity = Number(intensity) || 0;
      if (this.shaderMode === 'warfarin') warfarinRim.intensity.value = this.warfarinRimIntensity;
    }
    if (power !== undefined) warfarinRim.power.value = power;
    if (color !== undefined) warfarinRim.color.value.set(color);
  }

  guessPartName(name, materials = []) {
    const matNames = (Array.isArray(materials) ? materials : [materials])
      .map((mat) => mat?.name || '')
      .join(' ');
    const lower = `${name || ''} ${matNames}`.toLowerCase();
    if (lower.includes('hair') || lower.includes('bangs') || lower.includes('pelos') || lower.includes('cabello')) return 'Hair';
    if (lower.includes('face') || lower.includes('eye') || lower.includes('mouth') || lower.includes('brow') || lower.includes('cara') || lower.includes('ojo') || lower.includes('boca')) return 'Face';
    if (lower.includes('glass') || lower.includes('lens') || lower.includes('gafas') || lower.includes('lente')) return 'Glasses';
    if (lower.includes('body') || lower.includes('skin') || lower.includes('cuerpo') || lower.includes('piel') || lower.includes('torso') || lower.includes('arm') || lower.includes('leg') || lower.includes('hand') || lower.includes('foot')) return 'Body';
    if (lower.includes('cloth') || lower.includes('outfit') || lower.includes('coat') || lower.includes('jacket') || lower.includes('shirt') || lower.includes('pants') || lower.includes('skirt') || lower.includes('dress') || lower.includes('ropa') || lower.includes('vestid') || lower.includes('camisa') || lower.includes('pantalon') || lower.includes('falda') || lower.includes('chaqueta')) return 'Outfit';
    // Prendas de Wuthering Waves: los materiales terminan en "Up"/"Down".
    if (/(?:^|md\d+)(?:up|down)$/i.test(matNames.trim())) return 'Outfit';
    if (lower.includes('accessory') || lower.includes('acc') || lower.includes('prop') || lower.includes('weapon') || lower.includes('arma') || lower.includes('accesorio')) return 'Accessories';
    if (lower.includes('head') || lower.includes('cabeza') || lower.includes('neck') || lower.includes('cuello')) return 'Head';
    return 'Other';
  }

  releaseImportUrls() {
    for (const url of this.importedUrls || []) URL.revokeObjectURL(url);
    this.importedUrls = [];
  }

  disposeModel() {
    // Limpieza que debe ocurrir incluso si no hay modelo (p. ej. el fondo 3D
    // cargado antes de que termine la descarga del personaje).
    this.posing = false;
    this.poseBoneGroups = new Set(['main']);
    this.poseMarkers.visible = false;
    this.clearPoseBones();
    for (const [obj, material] of this.referenceOriginals) obj.material = material;
    this.referenceOriginals.clear();
    for (const mat of this.referenceMaterials) mat.dispose();
    this.referenceMaterials = [];
    this.restoreFlatWuwaMaterials();
    this.secondary?.dispose();
    this.secondary = null;
    this.groundAlign = null;
    this.clearOutlineHulls();
    this.bakedGlassesFrames = [];

    if (this.model) {
      this.scene.remove(this.model);
      disposeObject(this.model);
    }
    this.model = null;
    if (this.outlinePass) this.outlinePass.selectedObjects = [];
    this.mixer = null;
    this.action = null;
    this.actions = [];
    this.clips = [];
    this.playing = false;
    this.activeClipBaked = false;
    this.expressions.clear();
    this.expression = null;
    this.expressionWeights.clear();
    this.modelParts.clear();
    this.partVisibility.clear();
    this.meshList = [];
    this.meshVisibility.clear();
    this.materialVisibility.clear();
    this.materialOriginalOpacity.clear();

    // Invalidar cargas de fondo en curso y quitar el modelo 3D actual.
    this.bgLoadToken += 1;
    this.clearBackgroundModel();
  }

  fit(model, character) {
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    if (box.isEmpty()) {
      throw new Error('El modelo no tiene geometría visible.');
    }

    const size = box.getSize(new THREE.Vector3());
    const targetHeight = character.height || 1.8;
    const autoScale = size.y > 0 ? targetHeight / size.y : 1;
    model.scale.multiplyScalar(autoScale);
    model.updateMatrixWorld(true);

    box.setFromObject(model);
    const center = box.getCenter(new THREE.Vector3());
    model.position.x -= center.x;
    model.position.z -= center.z;
    model.position.y -= box.min.y;
    model.updateMatrixWorld(true);

    box.setFromObject(model);
    const fitted = box.getSize(new THREE.Vector3());
    const focus = new THREE.Vector3(0, fitted.y * 0.52, 0);

    const fov = THREE.MathUtils.degToRad(this.persp.fov);
    const dist = (fitted.y / (2 * Math.tan(fov / 2))) * 1.55;

    this.controls.target.copy(focus);
    this.camera.position.copy(focus).add(new THREE.Vector3(0.62, 0.24, 1).normalize().multiplyScalar(dist));
    this.camera.near = 0.001;
    this.camera.far = dist * 40;
    this.camera.updateProjectionMatrix();

    this.controls.minDistance = dist * 0.04;
    this.controls.maxDistance = dist * 8;
    this.controls.update();

    this.defaultCamera = {
      position: this.camera.position.clone(),
      target: this.controls.target.clone(),
      distance: dist,
    };

    this.ground.position.y = 0;
    this.grid.position.y = 0.002;

    const footprint = Math.max(fitted.x, fitted.z, 0.35);
    const blob = footprint * 2.4;
    this.contactShadow.scale.set(blob * 0.72, blob, 1);
    this.contactShadow.position.set(0, 0.003, 0);

    const shadowCam = this.key.shadow.camera;
    const radius = Math.max(fitted.y, fitted.x) * 1.1;
    shadowCam.left = -radius;
    shadowCam.right = radius;
    shadowCam.top = radius;
    shadowCam.bottom = -radius;
    shadowCam.near = 0.01;
    shadowCam.far = radius * 12;
    shadowCam.updateProjectionMatrix();
    this.key.target.position.copy(focus);
  }

  // ¿El clip ya trae horneada la física de pelo/falda/cintas? Si es así, la
  // física procedural debe apagarse para no duplicar el movimiento. No basta con
  // que existan pistas de esos huesos: el export las escribe siempre (constantes).
  // Hay que medir cuánto giran de verdad respecto a la primera clave.
  clipHasBakedSecondary(clip) {
    const THRESHOLD = (1.5 * Math.PI) / 180;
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
        const cosine = Math.abs(
          x0 * values[i] + y0 * values[i + 1] + z0 * values[i + 2] + w0 * values[i + 3],
        );
        const angle = 2 * Math.acos(Math.min(1, cosine));
        if (angle > THRESHOLD) return true;
      }
      return false;
    });
  }

  setupAnimations(clips, character) {
    this.clips = clips;
    for (const clip of this.clips) {
      if (clip.bakedSecondary === undefined) {
        clip.bakedSecondary = this.clipHasBakedSecondary(clip);
      }
    }
    this.mixer = new THREE.AnimationMixer(this.model);
    this.actions = clips.map((clip) => {
      const action = this.mixer.clipAction(clip);
      action.setLoop(this.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
      action.clampWhenFinished = true;
      return action;
    });

    this.mixer.addEventListener('finished', () => {
      this.playing = false;
    });

    if (!this.clips.length) {
      this.playing = false;
      return;
    }

    let index = 0;
    const preferred = character.animation;
    if (preferred) {
      const found = this.clips.findIndex((clip) => clip.name === preferred);
      if (found >= 0) index = found;
    } else {
      const idle = this.clips.findIndex((clip) => /idle|stand|wait|loop/i.test(clip.name));
      if (idle >= 0) index = idle;
    }

    this.playClip(index, { restart: true, silent: true });
  }

  /* ---------- Física secundaria y apoyo en el suelo ---------- */

  setupSecondary() {
    this.secondary?.dispose();
    this.secondary = null;
    if (!this.model) return null;
    this.secondary = new SecondaryMotion(this.model, { groundY: 0 });
    this.applySecondarySettings();
    this.loadPhysicsProfile(this.character);
    this.loadColliders(this.character);
    return this.secondary;
  }

  // Colisores reales del juego (`colliders` en el manifiesto): esferas y
  // cápsulas de KawaiiPhysics extraídas del AnimBlueprint con
  // tools/kawaii-colliders.mjs. Sin ese archivo se deducen del esqueleto.
  async loadColliders(character) {
    const url = character?.colliders;
    if (!url) return null;
    try {
      const res = await fetch(url, { cache: 'no-cache' });
      if (!res.ok) return null;
      const spec = await res.json();
      if (this.character !== character || !this.secondary) return null;
      this.secondary.setColliders(spec);
      this.applySecondarySettings();
      return spec;
    } catch {
      return null;
    }
  }

  // Perfil de física opcional (`physics` en el manifiesto): lista exacta de
  // huesos con física sacada del PhysicsAsset del juego. Si no existe, la física
  // se deduce por nombre de hueso.
  async loadPhysicsProfile(character) {
    const url = character?.physics;
    if (!url) return null;
    try {
      const res = await fetch(url, { cache: 'no-cache' });
      if (!res.ok) return null;
      const profile = await res.json();
      if (this.character !== character || !this.secondary) return null;
      this.secondary.setProfile(profile);
      this.applySecondarySettings();
      return profile;
    } catch {
      return null;
    }
  }

  applySecondarySettings() {
    if (!this.secondary) return;
    this.secondary.setStrength(this.secondaryStrength);
    this.secondary.setCollide(this.secondaryCollide);
    // Los clips que ya traen la física horneada (pelo/cintas/falda animados por
    // el propio clip) se reproducen sin simulación: si no, se movería dos veces.
    this.secondary.setEnabled(this.secondaryOn && !this.activeClipBaked);
  }

  setSecondaryMotion(enabled, strength, collide) {
    if (typeof enabled === 'boolean') this.secondaryOn = enabled;
    if (Number.isFinite(strength)) this.secondaryStrength = strength;
    if (typeof collide === 'boolean') this.secondaryCollide = collide;
    this.applySecondarySettings();
  }

  setSecondaryStrength(value) {
    this.setSecondaryMotion(null, value, null);
  }

  setSecondaryCollide(value) {
    this.setSecondaryMotion(null, null, value);
  }

  // Información para depurar desde la consola / pruebas.
  physicsInfo() {
    const s = this.secondary;
    if (!s) return { enabled: false, bones: 0 };
    const families = {};
    for (const entry of s.entries) families[entry.family] = (families[entry.family] || 0) + 1;
    return {
      enabled: s.enabled,
      strength: s.strength,
      collide: s.collide,
      bones: s.entries.length,
      families,
      bodyRadius: +s.bodyRadius.toFixed(3),
      legRadius: +s.legRadius.toFixed(3),
      colliders: s.colliders?.length || 0,
      colliderGroups: s.colliderSpec?.groups?.length || 0,
      colliderSource: s.colliderSpec?.source || null,
      profile: s.profile ? { bones: s.profile.bones, source: s.profile.source, asset: s.profile.asset } : null,
      bakedClip: this.activeClipBaked === true,
      pelvis: s.pelvis?.name || null,
      head: s.head?.name || null,
      stats: {
        maxDegrees: +(s.stats?.maxDegrees || 0).toFixed(1),
        maxOffsetMm: +((s.stats?.maxOffset || 0) * 1000).toFixed(1),
        family: s.stats?.family || null,
        collided: s.stats?.collided || 0,
      },
    };
  }

  // Baja el modelo justo lo necesario para que su punto de contacto más bajo
  // (suelas, normalmente) quede sobre el suelo durante el clip. Se muestrea la
  // animación porque el pivote del GLB no suele coincidir con los pies.
  alignFeetToGround(character) {
    if (!character?.groundContact) return null;
    if (!this.model || !this.mixer || !this.actions.length) return null;

    const meshes = [];
    this.model.traverse((obj) => {
      if (obj.isSkinnedMesh && obj.geometry?.attributes?.position) meshes.push(obj);
    });
    if (!meshes.length) return null;

    this.model.updateMatrixWorld(true);

    // Vértices candidatos: los más bajos de la pose de bind (suelas, dobladillo).
    const sampled = [];
    const point = new THREE.Vector3();
    for (const mesh of meshes) {
      const position = mesh.geometry.attributes.position;
      const step = Math.max(1, Math.floor(position.count / 3000));
      for (let i = 0; i < position.count; i += step) {
        point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
        sampled.push({ mesh, index: i, y: point.y });
      }
    }
    if (!sampled.length) return null;
    sampled.sort((a, b) => a.y - b.y);
    const floor = sampled[0].y;
    const contact = sampled.filter((entry) => entry.y <= floor + 0.04).slice(0, 160);

    // Mixer temporal: no interfiere con el que está en reproducción.
    const clip = this.action.getClip();
    const probe = new THREE.AnimationMixer(this.model);
    probe.clipAction(clip).play();
    const world = new THREE.Vector3();
    let lowest = Infinity;
    const steps = 16;
    for (let s = 0; s < steps; s += 1) {
      probe.setTime((s / steps) * clip.duration);
      this.model.updateMatrixWorld(true);
      for (const entry of contact) {
        world.fromBufferAttribute(entry.mesh.geometry.attributes.position, entry.index);
        entry.mesh.applyBoneTransform(entry.index, world);
        world.applyMatrix4(entry.mesh.matrixWorld);
        if (world.y < lowest) lowest = world.y;
      }
    }
    probe.stopAllAction();
    probe.uncacheRoot(this.model);

    if (!Number.isFinite(lowest)) return null;
    const offset = character.groundOffset ? Number(character.groundOffset) : 0;
    const shift = -(lowest - offset);
    this.model.position.y += shift;
    this.model.updateMatrixWorld(true);
    this.groundAlign = { offset: shift, contactVertices: contact.length };

    // El encuadre se calculó con el modelo en su sitio original: desplazamos
    // cámara y luz lo mismo para no dejarlo fuera de cuadro.
    if (Math.abs(shift) > 1e-4) {
      this.camera.position.y += shift;
      this.controls.target.y += shift;
      this.controls.update();
      if (this.defaultCamera) {
        this.defaultCamera.position.y += shift;
        this.defaultCamera.target.y += shift;
      }
      this.key.target.position.y += shift;
      this.key.target.updateMatrixWorld();
    }

    // La pose quedó movida por el mixer temporal: que el real la reescriba
    // (0.2 s salta el fade-in inicial y evita un parpadeo en el primer frame).
    this.mixer.update(0.2);
    this.model.updateMatrixWorld(true);
    return this.groundAlign;
  }

  playClip(index, { restart = true, silent = false } = {}) {
    const next = this.actions[index];
    if (!next) return;
    if (this.posing) this.setPoseMode(false);
    const previous = this.action;
    if (previous === next && !restart) {
      next.paused = false;
      this.playing = true;
      return;
    }
    if (previous && previous !== next) {
      previous.fadeOut(0.18);
    }
    next.reset();
    next.setEffectiveWeight(1);
    next.setEffectiveTimeScale(1);
    next.fadeIn(0.18).play();
    next.paused = false;
    this.action = next;
    this.playing = true;
    this.activeClipBaked = next.getClip().bakedSecondary === true;
    this.applySecondarySettings();
    // Al cambiar de clip la pose salta: la física se reinicia para no arrastrar
    // la inercia del anterior (evita un latigazo de un frame).
    this.secondary?.reset();
    if (!silent) this.onTick({ playing: this.playing, time: 0, duration: next.getClip().duration });
  }

  stopAnimation() {
    if (this.action) this.action.stop();
    this.action = null;
    this.playing = false;
  }

  togglePlay() {
    if (this.posing) this.setPoseMode(false);
    if (!this.action) {
      if (this.actions.length) this.playClip(0);
      return;
    }
    const duration = this.action.getClip().duration;
    if (!this.playing && this.action.time >= duration - 1e-4) {
      this.restart();
      return;
    }
    this.playing = !this.playing;
  }

  restart() {
    if (!this.action) return;
    this.action.reset();
    this.action.play();
    this.playing = true;
    this.secondary?.reset();
  }

  seek(time) {
    if (!this.action) return;
    if (this.posing) this.setPoseMode(false);
    const duration = this.action.getClip().duration;
    this.action.time = clamp(time, 0, duration);
    if (this.mixer) this.mixer.update(0);
    this.secondary?.reset();
  }

  step(frames) {
    if (!this.action) return;
    if (this.posing) this.setPoseMode(false);
    this.playing = false;
    const duration = this.action.getClip().duration;
    let t = this.action.time + frames * FRAME;
    if (t < 0) t = this.loop ? duration + (t % duration) : 0;
    if (t > duration) t = this.loop ? t % duration : duration;
    this.seek(t);
  }

  setSpeed(speed) {
    this.speed = speed;
    if (this.mixer) this.mixer.timeScale = 1;
  }

  setLoop(loop) {
    this.loop = !!loop;
    for (const action of this.actions) {
      action.setLoop(this.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
      action.clampWhenFinished = true;
    }
  }

  /* ---------- Model Parts ---------- */

  getParts() {
    return [...this.modelParts.keys()].map(name => ({
      name,
      visible: this.partVisibility.get(name) ?? true,
    }));
  }

  setPartVisibility(partName, visible) {
    if (!this.modelParts.has(partName)) return;
    this.partVisibility.set(partName, visible);
    // La malla también puede estar oculta individualmente: no se pisa su estado.
    this.applyMeshVisibility();
    // Update outline pass selection
    if (this.outlinePass && this.model) {
      this.outlinePass.selectedObjects = [this.model];
    }
  }

  togglePart(partName) {
    const current = this.partVisibility.get(partName) ?? true;
    this.setPartVisibility(partName, !current);
  }

  setAllParts(visible) {
    const names = [...this.modelParts.keys()];
    // Si ningún grupo es esencial (modelos que caen todos en "Other"), al menos
    // se mantiene visible el grupo más grande para no dejar la escena vacía.
    let keepVisible = null;
    if (!visible) {
      const hasEssential = names.some((name) => ESSENTIAL_PARTS.test(name));
      if (!hasEssential && names.length) {
        keepVisible = names.reduce((best, name) => (
          this.modelParts.get(name).length > this.modelParts.get(best).length ? name : best
        ));
      }
    }
    for (const name of names) {
      // No ocultar partes esenciales (Body, Head, Face) al hacer "Ocultar todo"
      // para que el personaje siempre sea visible.
      if (!visible && (ESSENTIAL_PARTS.test(name) || name === keepVisible)) continue;
      this.setPartVisibility(name, visible);
    }
  }

  // Restaurar solo partes esenciales (Body, Head, Face, Outfit)
  setEssentialParts(visible = true) {
    for (const [name] of this.modelParts) {
      if (ESSENTIAL_PARTS.test(name)) this.setPartVisibility(name, visible);
    }
  }

  /* ---------- Mallas individuales ---------- */

  // Visibilidad efectiva = parte visible && malla visible.
  applyMeshVisibility() {
    for (const entry of this.meshList) {
      const partOn = this.partVisibility.get(entry.part) ?? true;
      const meshOn = this.meshVisibility.get(entry.key) ?? true;
      entry.mesh.visible = partOn && meshOn;
    }
    const glassesOn = this.partVisibility.get('Glasses') !== false;
    for (const entry of this.bakedGlassesFrames) {
      const wanted = glassesOn ? entry.originalIndex : entry.hiddenIndex;
      if (entry.geometry.index !== wanted) entry.geometry.setIndex(wanted);
    }
  }

  getMeshes() {
    return this.meshList.map((entry) => ({
      key: entry.key,
      name: entry.name,
      part: entry.part,
      materials: entry.materials,
      visible: this.meshVisibility.get(entry.key) ?? true,
    }));
  }

  setMeshVisibility(meshKey, visible) {
    const entry = this.meshList.find((item) => item.key === meshKey);
    if (!entry) return;
    this.meshVisibility.set(meshKey, !!visible);
    this.applyMeshVisibility();
    if (this.outlinePass && this.model) {
      this.outlinePass.selectedObjects = [this.model];
    }
  }

  setAllMeshes(visible) {
    for (const entry of this.meshList) this.meshVisibility.set(entry.key, !!visible);
    this.applyMeshVisibility();
  }

  // Aplica un mapa guardado { claveMalla: visible } tras cargar un modelo.
  applyMeshVisibilityMap(map) {
    this.meshVisibility.clear();
    if (map && typeof map === 'object') {
      for (const entry of this.meshList) {
        if (typeof map[entry.key] === 'boolean') {
          this.meshVisibility.set(entry.key, map[entry.key]);
        }
      }
    }
    this.applyMeshVisibility();
  }

  // ¿Queda alguna malla realmente visible? (para no guardar/restaurar escenas vacías)
  hasVisibleMesh() {
    return this.meshList.some((entry) => entry.mesh.visible);
  }

  // ========== Material Visibility Control ==========

  getMaterials() {
    const materials = [];
    const seen = new Set();
    this.model?.traverse((obj) => {
      if (!obj.isMesh) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!mat || !mat.name) continue;
        const key = mat.uuid;
        if (seen.has(key)) continue;
        seen.add(key);
        materials.push({
          name: mat.name,
          uuid: mat.uuid,
          visible: this.materialVisibility.get(mat.uuid) ?? true,
          opacity: this.materialOriginalOpacity.get(mat.uuid) ?? mat.opacity ?? 1,
        });
      }
    });
    return materials;
  }

  setMaterialVisibility(materialUuid, visible) {
    this.materialVisibility.set(materialUuid, visible);
    this.model?.traverse((obj) => {
      if (!obj.isMesh) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (mat.uuid === materialUuid) {
          if (!this.materialOriginalOpacity.has(mat.uuid)) {
            this.materialOriginalOpacity.set(mat.uuid, mat.opacity ?? 1);
          }
          mat.visible = visible;
        }
      }
    });
  }

  setMaterialOpacity(materialUuid, opacity) {
    const value = THREE.MathUtils.clamp(Number(opacity), 0, 1);
    this.model?.traverse((obj) => {
      if (!obj.isMesh) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (mat.uuid === materialUuid) {
          if (!this.materialOriginalOpacity.has(mat.uuid)) {
            this.materialOriginalOpacity.set(mat.uuid, mat.opacity ?? 1);
          }
          mat.opacity = value;
          // Cambiar `transparent` requiere recompilar el material.
          let changed = false;
          if (value < 1 && !mat.transparent) {
            mat.transparent = true;
            changed = true;
          } else if (value >= 1 && mat.transparent && this.materialOriginalOpacity.get(mat.uuid) === 1) {
            mat.transparent = false;
            changed = true;
          }
          if (changed) mat.needsUpdate = true;
        }
      }
    });
  }

  getMaterialVisibility(materialUuid) {
    return this.materialVisibility.get(materialUuid) ?? true;
  }

  /* ---------- Expresiones ---------- */

  setupExpressions(model) {
    this.expressions.clear();
    this.expressionWeights.clear();
    model.traverse((obj) => {
      if (!obj.isMesh || !obj.morphTargetDictionary || !obj.morphTargetInfluences) return;
      for (const [name, index] of Object.entries(obj.morphTargetDictionary)) {
        if (!this.expressions.has(name)) {
          this.expressions.set(name, []);
        }
        this.expressions.get(name).push({ mesh: obj, index });
      }
    });
    // Algunos GLB llegan con morphs faciales activados desde el archivo o
    // desde el clip inicial. Forzar el estado neutro al cargar cada modelo.
    this.setExpression(null);
  }

  setExpression(name) {
    const entries = name ? this.expressions.get(name) : null;
    this.expressionWeights.clear();
    for (const [expressionName, list] of this.expressions) {
      // Guardar también el valor cero: el mixer puede volver a animar los
      // morphs en cada frame y "Ninguna" debe seguir siendo neutra.
      this.expressionWeights.set(expressionName, 0);
      for (const { mesh, index } of list) mesh.morphTargetInfluences[index] = 0;
    }
    if (entries) {
      this.expressionWeights.set(name, 1);
      for (const { mesh, index } of entries) mesh.morphTargetInfluences[index] = 1;
    }
    this.expression = entries ? name : null;
  }

  getExpressionWeight(name) {
    return this.expressionWeights.get(name) || 0;
  }

  setExpressionWeight(name, weight) {
    const entries = this.expressions.get(name);
    if (!entries) return;
    const value = THREE.MathUtils.clamp(Number(weight) || 0, 0, 1);
    this.expressionWeights.set(name, value);
    for (const { mesh, index } of entries) mesh.morphTargetInfluences[index] = value;
    this.expression = null; // combinación manual de varias expresiones
  }

  applyExpressionWeights() {
    for (const [name, value] of this.expressionWeights) {
      for (const { mesh, index } of this.expressions.get(name) || []) {
        mesh.morphTargetInfluences[index] = value;
      }
    }
  }

  /* ---------- Backgrounds ---------- */

  clearBackgroundModel() {
    if (!this.bgModel) return;
    this.scene.remove(this.bgModel);
    disposeObject(this.bgModel);
    this.bgModel = null;
  }

  async loadBackground(url) {
    // Cada llamada invalida las cargas anteriores: si el usuario cambia de
    // fondo mientras un GLB está descargando, el resultado viejo se descarta.
    const token = ++this.bgLoadToken;
    this.clearBackgroundModel();
    if (!url || url === 'none') return;

    try {
      const gltf = await new GLTFLoader().loadAsync(url);
      if (token !== this.bgLoadToken) {
        disposeObject(gltf.scene);
        return;
      }
      this.bgModel = gltf.scene;
      this.bgModel.traverse(obj => {
        if (obj.isMesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
          // Make background unlit/shadeless if desired
          if (obj.material) {
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            mats.forEach(mat => {
              if (!mat || !mat.color) return;
              mat.emissive = mat.color.clone();
              mat.emissiveIntensity = 0.3;
            });
          }
        }
      });
      this.scene.add(this.bgModel);
    } catch (e) {
      if (token === this.bgLoadToken) {
        console.warn('Failed to load background:', url, e);
        this.onToast?.('No se pudo cargar el fondo 3D');
      }
    }
  }

  /* ---------- Modo referencia (para dibujar) ---------- */

  setReferenceFaceOutline(on) {
    this.referenceFaceOutline = !!on;
    // También cambian los materiales faciales (papel blanco + detalles de tinta).
    if (this.referenceStyle === 'lines' && this.model) this.applyReferenceStyle('lines');
  }

  // Motor de prueba: mismo material sin luces que «Plano», pero con propiedad
  // separada para poder volver al render original sin alterar Referencia.
  applyFlatWuwaMaterials() {
    if (!this.model || this.referenceStyle !== 'normal' || this.flatWuwaOriginals.size) return;
    this.model.traverse((obj) => {
      if (!obj.isMesh || obj.userData.warfarinOutline) return;
      this.flatWuwaOriginals.set(obj, obj.material);
      const originals = Array.isArray(obj.material) ? obj.material : [obj.material];
      const swapped = originals.map((mat) => this.makeReferenceMaterial(mat, 'flat', this.flatWuwaMaterials));
      obj.material = Array.isArray(obj.material) ? swapped : swapped[0];
    });
  }

  restoreFlatWuwaMaterials() {
    for (const [obj, material] of this.flatWuwaOriginals) obj.material = material;
    this.flatWuwaOriginals.clear();
    for (const mat of this.flatWuwaMaterials) mat.dispose();
    this.flatWuwaMaterials.length = 0;
  }

  // Sustituye los materiales del modelo por versiones planas:
  //   flat       → color base sin luces (para calcar)
  //   silhouette → figura en negro (para estudiar la forma)
  //   lines      → blanco + contorno negro (tipo entintado)
  applyReferenceStyle(style = this.referenceStyle) {
    this.referenceStyle = REFERENCE_STYLES.has(style) ? style : 'normal';
    this.restoreReferenceMaterials();
    if (this.referenceStyle !== 'normal') this.restoreFlatWuwaMaterials();

    if (this.model && this.referenceStyle !== 'normal') {
      this.model.traverse((obj) => {
        if (!obj.isMesh || obj.userData.warfarinOutline) return;
        const originals = Array.isArray(obj.material) ? obj.material : [obj.material];
        if (!this.referenceOriginals.has(obj)) this.referenceOriginals.set(obj, obj.material);
        const swapped = originals.map((mat) => this.makeReferenceMaterial(mat, this.referenceStyle));
        obj.material = Array.isArray(obj.material) ? swapped : swapped[0];
      });
      if (this.referenceStyle === 'lines') this.buildOutlineHulls(this.model);
    } else if (this.model && this.shaderMode !== 'post') {
      if (this.shaderMode === 'flat-wuwa') this.applyFlatWuwaMaterials();
      this.applyWarfarinMode();
    }

    this.applyReferenceBackground(this.referenceStyle === 'normal' ? null : this.referenceBg);
    return this.referenceStyle;
  }

  makeReferenceMaterial(source, style, owned = this.referenceMaterials) {
    const flat = style === 'flat';
    // En "Línea" la cara y los ojos necesitan su textura: si todo se pinta
    // blanco se borran pupilas, boca y cejas. Con la cara blanca, el iris
    // también pasa a tinta blanca/negra; en la variante gris conserva sus tonos.
    // Las lentes siguen transparentes para no tapar los ojos.
    const faceDetail = style === 'lines' && isFacialOutlineMaterial(source);
    const glassDetail = style === 'lines' && isGlassMaterial(source);
    const whiteFace = faceDetail && this.referenceFaceOutline && isFaceContourMaterial(source);
    const whiteEye = faceDetail && this.referenceFaceOutline && isEyeContourMaterial(source);
    const keepTexture = flat || faceDetail || glassDetail;
    const mat = new THREE.MeshBasicMaterial({
      map: keepTexture ? (source?.map || null) : null,
      color: 0xffffff,
      side: source?.side ?? THREE.FrontSide,
      transparent: keepTexture ? !!source?.transparent : false,
      opacity: keepTexture ? (source?.opacity ?? 1) : 1,
      alphaTest: source?.alphaTest || 0,
      depthWrite: source?.depthWrite ?? true,
      toneMapped: false,
    });
    mat.name = source?.name || '';
    if ((faceDetail || glassDetail) && !whiteFace && !whiteEye && source?.color) mat.color.copy(source.color);
    if ((faceDetail || glassDetail) && mat.map) {
      mat.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <map_fragment>',
          whiteFace || whiteEye
            ? `#include <map_fragment>\n float faceInk = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));\n diffuseColor.rgb = vec3(smoothstep(${whiteEye ? '0.22, 0.58' : '0.18, 0.55'}, faceInk));`
            : '#include <map_fragment>\n diffuseColor.rgb = vec3(dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114)));',
        );
      };
      mat.customProgramCacheKey = () => whiteEye ? 'wuwa-reference-eye-ink'
        : whiteFace ? 'wuwa-reference-face-ink' : 'wuwa-reference-face-grayscale';
    }
    if (style === 'silhouette') mat.color.set(0x14181d);
    if (flat && !source?.map && source?.color) mat.color.copy(source.color);
    owned.push(mat);
    return mat;
  }

  restoreReferenceMaterials() {
    for (const [obj, material] of this.referenceOriginals) obj.material = material;
    this.referenceOriginals.clear();
    for (const mat of this.referenceMaterials) mat.dispose();
    this.referenceMaterials = [];
    this.clearOutlineHulls();
  }

  // Fondo del escenario. `null` devuelve el fondo normal del visor.
  applyReferenceBackground(name) {
    if (name) this.referenceBg = name;
    const cls = name ? REFERENCE_BACKGROUNDS[name] : null;
    for (const value of BACKGROUND_CLASSES) {
      this.container.classList.toggle(value, value === cls);
    }
    if (cls) {
      // El fondo 3D estorba detrás de un fondo plano de referencia.
      this.bgLoadToken += 1;
      this.clearBackgroundModel();
    } else {
      this.applyBackground(this.bg);
    }
    return this.referenceBg;
  }

  /* ---------- Pose manual (FK) ---------- */

  findSkeleton() {
    let skeleton = null;
    this.model?.traverse((obj) => {
      if (!skeleton && obj.isSkinnedMesh) skeleton = obj.skeleton;
    });
    return skeleton;
  }

  // Solo las articulaciones útiles para posar a mano: fuera dedos, twists y
  // huesos auxiliares del rig de Unreal (elbow/knee/shoulder helpers).
  isPoseableBone(name) {
    if (!name) return false;
    if (/^Bip001/i.test(name)) {
      return !/Finger|Twist|_F$|_B$|_M$|Shoulder_|_Knee_|_Calf|_Leg_|Elbow/i.test(name);
    }
    // Otros rigs (Mixamo, VRM, MMD/PMX, humanoides genéricos): se usan los
    // huesos principales que reconoce el mismo mapeador que las poses externas.
    return !!matchBoneName(name);
  }

  poseBoneGroup(name) {
    if (/finger|thumb|index|middle|ring|pinky|指|親指|人差指|中指|薬指|小指/i.test(name)) return 'fingers';
    if (/hair|髪|毛|piao|前髪|後髪/i.test(name)) return 'hair';
    if (/skirt|スカート|dress|裙|裾|衣|袖|cape|cloak/i.test(name)) return 'clothes';
    if (/eye|brow|lash|jaw|mouth|lip|tongue|teeth|顔|目|眉|口|舌|顎|頬/i.test(name)) return 'face';
    return 'other';
  }

  // Huesos que realmente deforman la malla (peso > 0). En rigs MMD los huesos
  // de control de las piernas (足.L) no llevan peso; los que deforman son los
  // "D" (足D.L). Se usan los pesos para elegir el hueso correcto por articulación.
  collectWeightedBones() {
    const weighted = new Set();
    this.model?.traverse((obj) => {
      if (!obj.isSkinnedMesh || !obj.skeleton || !obj.geometry) return;
      const skinIndex = obj.geometry.attributes?.skinIndex;
      const skinWeight = obj.geometry.attributes?.skinWeight;
      if (!skinIndex || !skinWeight) return;
      const bones = obj.skeleton.bones;
      const count = Math.min(skinIndex.count, skinWeight.count);
      for (let v = 0; v < count; v += 1) {
        const w = [skinWeight.getX(v), skinWeight.getY(v), skinWeight.getZ(v), skinWeight.getW(v)];
        if (w[0] <= 1e-4 && w[1] <= 1e-4 && w[2] <= 1e-4 && w[3] <= 1e-4) continue;
        const index = [skinIndex.getX(v), skinIndex.getY(v), skinIndex.getZ(v), skinIndex.getW(v)];
        for (let k = 0; k < 4; k += 1) {
          if (w[k] > 1e-4) {
            const bone = bones[index[k]];
            if (bone) weighted.add(bone);
          }
        }
      }
    });
    return weighted;
  }

  buildPoseBones() {
    this.clearPoseBones();
    const skeleton = this.findSkeleton();
    if (!skeleton) return;
    const radius = Math.max(0.01, (this.character?.height || 1.7) * 0.011);
    this.poseMarkerGeo = new THREE.SphereGeometry(radius, 10, 8);
    this.poseMarkerMat = new THREE.MeshBasicMaterial({
      color: 0x3fd0c9,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.9,
      toneMapped: false,
    });

    // Una articulación por significado (hombro, codo, muslo…). Si hay hueso de
    // control y hueso de deformación, se prefiere el que tiene peso en la malla.
    const weighted = this.collectWeightedBones();
    const hasWeights = weighted.size > 0;
    const selected = new Map();
    for (const bone of skeleton.bones) {
      if (!this.isPoseableBone(bone.name)) continue;
      const info = matchBoneName(bone.name);
      const key = info ? `${info.semantic}:${info.side || ''}` : `name:${bone.name}`;
      const isWeighted = hasWeights ? weighted.has(bone) : true;
      const prev = selected.get(key);
      if (!prev || (!prev.isWeighted && isWeighted)) {
        selected.set(key, { bone, isWeighted });
      }
    }

    const main = new Set([...selected.values()].map(({ bone }) => bone));
    const entries = [
      ...[...selected.values()].map(({ bone }) => ({ bone, group: 'main' })),
      ...skeleton.bones
        .filter((bone) => !main.has(bone) && weighted.has(bone))
        .map((bone) => ({ bone, group: this.poseBoneGroup(bone.name) })),
    ];

    for (const { bone, group } of entries) {
      const marker = new THREE.Mesh(this.poseMarkerGeo, this.poseMarkerMat);
      marker.renderOrder = 999;
      marker.userData.bone = bone;
      marker.visible = this.poseBoneGroups.has(group);
      this.poseMarkers.add(marker);
      this.poseBones.push({
        bone,
        marker,
        group,
        base: bone.quaternion.clone(),
        basePos: bone.position.clone(),
      });
    }
    this.updatePoseMarkers();
  }

  clearPoseBones() {
    this.poseGizmo.detach();
    if (this.poseGizmoHelper) this.poseGizmoHelper.visible = false;
    this.poseMarkers.clear();
    this.poseBones = [];
    this.poseSelected = null;
    this.poseDrag = null;
    this.poseMarkerGeo?.dispose();
    this.poseMarkerMat?.dispose();
    this.poseMarkerGeo = null;
    this.poseMarkerMat = null;
  }

  updatePoseMarkers() {
    if (!this.poseMarkers.visible) return;
    for (const { bone, marker } of this.poseBones) {
      if (!marker.visible) continue;
      bone.getWorldPosition(marker.position);
      // Alinear el marcador seleccionado con la rotación real del hueso para
      // que los anillos del gizmo no salgan en una orientación arbitraria.
      // Durante el arrastre manda TransformControls.
      if (marker === this.poseSelected && !this.poseGizmoDragging) {
        const parentQuat = new THREE.Quaternion();
        marker.parent?.getWorldQuaternion(parentQuat);
        const boneQuat = bone.getWorldQuaternion(new THREE.Quaternion());
        marker.quaternion.copy(parentQuat.invert().multiply(boneQuat));
        marker.updateMatrixWorld(true);
      }
    }
  }

  poseInfo() {
    const groups = { main: 0, fingers: 0, hair: 0, clothes: 0, face: 0, other: 0 };
    for (const entry of this.poseBones) groups[entry.group]++;
    return {
      posing: this.posing,
      bones: this.poseBones.filter((entry) => entry.marker.visible).length,
      groups,
      selected: this.poseSelected?.userData?.bone?.name || null,
    };
  }

  setPoseBoneGroup(group, visible) {
    if (!['main', 'fingers', 'hair', 'clothes', 'face', 'other'].includes(group)) return;
    if (visible) this.poseBoneGroups.add(group);
    else this.poseBoneGroups.delete(group);
    for (const entry of this.poseBones) {
      if (entry.group === group) entry.marker.visible = !!visible;
    }
    if (this.poseSelected && !this.poseSelected.visible) {
      this.poseGizmo.detach();
      if (this.poseGizmoHelper) this.poseGizmoHelper.visible = false;
      this.poseSelected = null;
      this.poseDrag = null;
    }
    this.updatePoseMarkers();
    this.onPoseChange?.(this.poseInfo());
  }

  setPoseMode(on) {
    const want = !!on;
    if (want === this.posing) return this.poseInfo();
    if (want && !this.model) return this.poseInfo();

    if (want) {
      this.buildPoseBones();
      if (!this.poseBones.length) return this.poseInfo();
      this.posing = true;
      this.playing = false;
      this.poseMarkers.visible = true;
    } else {
      this.posing = false;
      this.poseMarkers.visible = false;
      this.poseGizmo.detach();
      if (this.poseGizmoHelper) this.poseGizmoHelper.visible = false;
      this.poseDrag = null;
      this.clearPoseBones();
      // Vuelve a la pose del clip en el fotograma actual.
      this.mixer?.update(0);
    }

    this.onPoseChange(this.poseInfo());
    return this.poseInfo();
  }

  // Captura la rotación y posición actual de todos los huesos posables (relativa al bind pose).
  getPoseData() {
    return this.poseBones.map(({ bone, base, basePos }) => {
      const q = bone.quaternion.clone().multiply(base.clone().invert());
      const p = bone.position.clone().sub(basePos || new THREE.Vector3());
      return {
        name: bone.name,
        q: q.toArray(),
        p: p.toArray(),
      };
    });
  }

  // Aplica una pose guardada (array de {name, q[4], p[3]}).
  // Guarda la transformación local de reposo de cada hueso. Se captura antes
  // de reproducir clips, para poder aplicar poses externas sobre el bind real.
  captureBindPose(model = this.model) {
    model?.traverse((obj) => {
      if (!obj.isBone || obj.userData.bindQuaternion) return;
      obj.userData.bindQuaternion = obj.quaternion.clone();
      obj.userData.bindPosition = obj.position.clone();
      obj.userData.bindScale = obj.scale.clone();
    });
  }

  // Devuelve todos los huesos a la pose de reposo capturada al cargar el GLB.
  resetBindPose() {
    this.poseGizmo.detach();
    if (this.poseGizmoHelper) this.poseGizmoHelper.visible = false;

    this.model?.traverse((obj) => {
      if (!obj.isBone) return;
      const quat = obj.userData.bindQuaternion;
      const position = obj.userData.bindPosition;
      const scale = obj.userData.bindScale;
      if (quat) obj.quaternion.copy(quat);
      if (position) obj.position.copy(position);
      if (scale) obj.scale.copy(scale);
      obj.updateMatrixWorld(true);
    });

    this.poseSelected = null;
    this.updatePoseMarkers();
    this.onPoseChange?.(this.poseInfo());
  }

  applyPoseData(data) {
    if (!Array.isArray(data)) return;
    const byName = new Map(this.poseBones.map(e => [e.bone.name, e]));
    for (const { name, q, p } of data) {
      const entry = byName.get(name);
      if (!entry) continue;
      if (q) {
        const delta = new THREE.Quaternion().fromArray(q);
        entry.bone.quaternion.copy(entry.base).premultiply(delta);
      }
      if (p && entry.basePos) {
        entry.bone.position.copy(entry.basePos).add(new THREE.Vector3().fromArray(p));
      }
      entry.bone.updateMatrixWorld(true);
    }
  }

  // Importa una pose de BVH/GLB/VRMA y la aplica al rig Bip001 actual.
  async importExternalPose(file, options = {}) {
    if (!this.model) throw new Error('No hay modelo cargado.');
    const result = await readPoseFromFile(file, options);
    if (!result.deltas?.length) {
      throw new Error('No se reconoció ningún hueso de la pose.');
    }
    if (!this.posing && !this.setPoseMode(true).posing) {
      throw new Error('Este modelo no tiene huesos posables (Bip001).');
    }
    const applied = this.applyExternalPose(result.deltas);
    if (!applied) {
      throw new Error('La pose no coincide con ningún hueso de este rig.');
    }
    return { ...result, applied };
  }

  // Aplica deltas de rotación en espacio mundo sobre la pose de reposo.
  // `deltas`: [{ target: 'Bip001LUpperArm', worldQuat: Quaternion }]
  applyExternalPose(deltas) {
    if (!this.posing || !Array.isArray(deltas) || !deltas.length) return 0;

    // Los deltas externos son relativos al reposo/bind del archivo de origen.
    // Si el visor está en un fotograma de animación, hay que partir del bind.
    const hasBind = this.poseBones.some((entry) => entry.bone.userData.bindQuaternion);
    if (hasBind) this.resetBindPose();
    else this.resetPose();
    this.model?.updateMatrixWorld(true);

    const byName = new Map(this.poseBones.map((entry) => [entry.bone.name, entry]));
    const bySemantic = new Map();
    for (const entry of this.poseBones) {
      const info = matchBoneName(entry.bone.name);
      if (!info) continue;
      const key = `${info.semantic}:${info.side || ''}`;
      if (!bySemantic.has(key)) bySemantic.set(key, entry);
    }

    // Un rig Bip001 usa el nombre destino; uno MMD/VRM/Mixamo usa el significado
    // (hombro, codo, muslo…) para encontrar su hueso equivalente.
    const resolve = (delta) => {
      if (delta.target && byName.has(delta.target)) return byName.get(delta.target);
      if (delta.semantic) {
        return bySemantic.get(`${delta.semantic}:${delta.side || ''}`) || null;
      }
      const info = matchBoneName(delta.target || '');
      return info ? bySemantic.get(`${info.semantic}:${info.side || ''}`) || null : null;
    };

    const rest = new Map();
    for (const entry of this.poseBones) {
      rest.set(entry, entry.bone.getWorldQuaternion(new THREE.Quaternion()));
    }

    let applied = 0;
    const depthOf = (bone) => {
      let depth = 0;
      for (let node = bone.parent; node; node = node.parent) depth += 1;
      return depth;
    };
    // Padres antes que hijos: el cuaternión local de un hijo depende del padre ya posado.
    const ordered = deltas
      .map((delta) => ({ delta, entry: resolve(delta) }))
      .filter(({ delta, entry }) => !!entry && !!delta.worldQuat)
      .sort((a, b) => depthOf(a.entry.bone) - depthOf(b.entry.bone));

    for (const { delta, entry } of ordered) {
      const restQuat = rest.get(entry);
      if (!restQuat) continue;

      const newWorld = delta.worldQuat.clone().multiply(restQuat);
      const parentQuat = new THREE.Quaternion();
      if (entry.bone.parent) entry.bone.parent.getWorldQuaternion(parentQuat);
      entry.bone.quaternion.copy(parentQuat.invert().multiply(newWorld));
      entry.bone.updateMatrixWorld(true);
      applied += 1;
    }

    this.updatePoseMarkers();
    this.onPoseChange?.(this.poseInfo());
    return applied;
  }

  // Espejo de pose: copia la pose del lado opuesto (L ↔ R).
  // direction: 'LtoR' | 'RtoL' | 'auto' (si hay seleccionado, espejo de ese lado al otro).
  mirrorPose(direction = 'auto') {
    const chains = this.getIKChains();
    // Mapa de huesos espejo (clave = nombre original, valor = nombre espejo).
    const mirrorMap = {
      // Columna / centro (se copian a sí mismos o se ignoran)
      'Bip001': 'Bip001',
      'Bip001Pelvis': 'Bip001Pelvis',
      'Bip001Spine': 'Bip001Spine',
      'Bip001Spine1': 'Bip001Spine1',
      'Bip001Spine2': 'Bip001Spine2',
      'Bip001Neck': 'Bip001Neck',
      'Bip001Head': 'Bip001Head',
      // Brazos
      'Bip001LClavicle': 'Bip001RClavicle',
      'Bip001RClavicle': 'Bip001LClavicle',
      'Bip001LUpperArm': 'Bip001RUpperArm',
      'Bip001RUpperArm': 'Bip001LUpperArm',
      'Bip001LForearm': 'Bip001RForearm',
      'Bip001RForearm': 'Bip001LForearm',
      'Bip001LHand': 'Bip001RHand',
      'Bip001RHand': 'Bip001LHand',
      // Piernas
      'Bip001LThigh': 'Bip001RThigh',
      'Bip001RThigh': 'Bip001LThigh',
      'Bip001LCalf': 'Bip001RCalf',
      'Bip001RCalf': 'Bip001LCalf',
      'Bip001LFoot': 'Bip001RFoot',
      'Bip001RFoot': 'Bip001LFoot',
      'Bip001LToe0': 'Bip001RToe0',
      'Bip001RToe0': 'Bip001LToe0',
    };

    // Determinar dirección si es 'auto'.
    if (direction === 'auto' && this.poseSelected) {
      const selName = this.poseSelected.userData.bone.name;
      const selSide = this.boneSide(selName);
      direction = selSide === 'R' ? 'RtoL' : 'LtoR';
    }

    const sourcePrefix = direction === 'LtoR' ? 'L' : 'R';

    const byName = new Map(this.poseBones.map(e => [e.bone.name, e]));

    for (const entry of this.poseBones) {
      const srcName = entry.bone.name;
      const tgtName = mirrorMap[srcName] || this.mirrorBoneName(srcName);
      if (!tgtName || !byName.has(tgtName)) continue;

      const src = byName.get(srcName);
      const tgt = byName.get(tgtName);
      if (!src || !tgt) continue;

      // Solo procesar el lado de origen (evita duplicados y huesos centrales).
      if (this.boneSide(srcName) !== sourcePrefix) continue;

      // Copiar rotación con espejo: X y Z se invierten para espejo en eje Y.
      const srcQuat = src.bone.quaternion.clone();
      srcQuat.premultiply(src.base.clone().invert()); // delta relativo a base
      // Espejar: en coordenadas locales, X y Z se niegan.
      const mirroredQuat = new THREE.Quaternion(-srcQuat.x, srcQuat.y, -srcQuat.z, srcQuat.w);
      tgt.bone.quaternion.copy(tgt.base).premultiply(mirroredQuat);

      // Copiar posición con espejo: X se niega.
      if (src.basePos && tgt.basePos) {
        const srcPos = src.bone.position.clone().sub(src.basePos);
        const mirroredPos = new THREE.Vector3(-srcPos.x, srcPos.y, srcPos.z);
        tgt.bone.position.copy(tgt.basePos).add(mirroredPos);
      }

      tgt.bone.updateMatrixWorld(true);
    }

    // Actualizar marcadores y gizmo.
    this.updatePoseMarkers();
    if (this.poseSelected && byName.has(this.poseSelected.userData.bone.name)) {
      this.attachGizmo(this.poseSelected);
    }
    this.onPoseChange?.(this.poseInfo());
  }

  // Grupos de huesos para copiar/pegar parcial. Se construyen a partir del
  // significado de cada hueso, así funcionan tanto con Bip001 como con
  // Mixamo, VRM o rigs MMD.
  getBoneGroups() {
    const groups = {
      arms: [],
      legs: [],
      spine: [],
      fingers: [],
      leftArm: [],
      rightArm: [],
      leftLeg: [],
      rightLeg: [],
    };

    for (const { bone } of this.poseBones) {
      const info = matchBoneName(bone.name);
      if (!info) continue;
      const { semantic, side } = info;

      if (['shoulder', 'upperArm', 'lowerArm', 'hand'].includes(semantic)) {
        if (side === 'L') groups.leftArm.push(bone.name);
        else if (side === 'R') groups.rightArm.push(bone.name);
      } else if (['upperLeg', 'lowerLeg', 'foot', 'toe'].includes(semantic)) {
        if (side === 'L') groups.leftLeg.push(bone.name);
        else if (side === 'R') groups.rightLeg.push(bone.name);
      } else if (['hips', 'spine', 'spine1', 'spine2', 'neck', 'head'].includes(semantic)) {
        groups.spine.push(bone.name);
      }
    }

    groups.arms = [...groups.leftArm, ...groups.rightArm];
    groups.legs = [...groups.leftLeg, ...groups.rightLeg];
    return groups;
  }

  // Nombre del hueso espejo (L ↔ R) para cualquier convención habitual.
  mirrorBoneName(name) {
    if (!name) return null;
    if (/\.L$/i.test(name)) return name.slice(0, -2) + (name.endsWith('.L') ? '.R' : '.r');
    if (/\.R$/i.test(name)) return name.slice(0, -2) + (name.endsWith('.R') ? '.L' : '.l');
    if (/^Bip001L/i.test(name)) return name.replace(/^Bip001L/i, 'Bip001R');
    if (/^Bip001R/i.test(name)) return name.replace(/^Bip001R/i, 'Bip001L');
    if (/^mixamorig:Left/i.test(name)) return name.replace(/^mixamorig:Left/i, 'mixamorig:Right');
    if (/^mixamorig:Right/i.test(name)) return name.replace(/^mixamorig:Right/i, 'mixamorig:Left');
    if (/^J_Bip_L_/i.test(name)) return name.replace(/^J_Bip_L_/i, 'J_Bip_R_');
    if (/^J_Bip_R_/i.test(name)) return name.replace(/^J_Bip_R_/i, 'J_Bip_L_');
    if (/^Left/.test(name)) return 'Right' + name.slice(4);
    if (/^Right/.test(name)) return 'Left' + name.slice(5);

    // MMD/PMX: los nombres llegan como 腕L, ひじR… Se busca el equivalente
    // del mismo tipo y lado opuesto dentro del rig actual.
    const info = matchBoneName(name);
    if (info?.side) {
      for (const entry of this.poseBones) {
        const other = matchBoneName(entry.bone.name);
        if (other && other.semantic === info.semantic && other.side && other.side !== info.side) {
          return entry.bone.name;
        }
      }
    }
    return null;
  }

  // Lado de un hueso (L/R) según su nombre, o null si es central.
  boneSide(name) {
    if (!name) return null;
    const info = matchBoneName(name);
    if (info?.side) return info.side;
    if (/\.L$/i.test(name) || /^Bip001L/i.test(name) || /^Left/i.test(name) || /^mixamorig:Left/i.test(name) || /^J_Bip_L_/i.test(name)) return 'L';
    if (/\.R$/i.test(name) || /^Bip001R/i.test(name) || /^Right/i.test(name) || /^mixamorig:Right/i.test(name) || /^J_Bip_R_/i.test(name)) return 'R';
    return null;
  }

  // Copia la pose actual de un grupo de huesos al portapapeles interno.
  copyPoseGroup(groupName) {
    const groups = this.getBoneGroups();
    const names = groups[groupName];
    if (!names) return null;
    const byName = new Map(this.poseBones.map(e => [e.bone.name, e]));
    const data = [];
    for (const name of names) {
      const entry = byName.get(name);
      if (!entry) continue;
      const q = entry.bone.quaternion.clone().multiply(entry.base.clone().invert());
      const p = entry.basePos ? entry.bone.position.clone().sub(entry.basePos) : new THREE.Vector3();
      data.push({ name, q: q.toArray(), p: p.toArray() });
    }
    this._clipboard = { group: groupName, data, timestamp: Date.now() };
    this.onToast(`Copiado: ${groupName} (${data.length} huesos)`);
    return this._clipboard;
  }

  // Pega la pose del portapapeles a un grupo (mismo o diferente).
  pastePoseGroup(targetGroupName) {
    if (!this._clipboard || !this._clipboard.data) return false;
    const groups = this.getBoneGroups();
    const targetNames = groups[targetGroupName];
    if (!targetNames) return false;

    const sourceNames = this.getBoneGroups()[this._clipboard.group] || [];
    const sourceGroup = this._clipboard.group;

    const byName = new Map(this.poseBones.map(e => [e.bone.name, e]));
    const mirrorMap = {
      'Bip001LClavicle': 'Bip001RClavicle', 'Bip001RClavicle': 'Bip001LClavicle',
      'Bip001LUpperArm': 'Bip001RUpperArm', 'Bip001RUpperArm': 'Bip001LUpperArm',
      'Bip001LForearm': 'Bip001RForearm', 'Bip001RForearm': 'Bip001LForearm',
      'Bip001LHand': 'Bip001RHand', 'Bip001RHand': 'Bip001LHand',
      'Bip001LThigh': 'Bip001RThigh', 'Bip001RThigh': 'Bip001LThigh',
      'Bip001LCalf': 'Bip001RCalf', 'Bip001RCalf': 'Bip001LCalf',
      'Bip001LFoot': 'Bip001RFoot', 'Bip001RFoot': 'Bip001LFoot',
      'Bip001LToe0': 'Bip001RToe0', 'Bip001RToe0': 'Bip001LToe0',
    };

    // Detectar modo de pegado:
    // 1. Mismo grupo -> copia directa 1:1 por índice
    // 2. Grupos espejo mismo tamaño (leftArm <-> rightArm) -> espejo por nombre
    // 3. Grupo doble -> lado simple (arms -> leftArm/rightArm) -> espejo la mitad correspondiente
    const isSameGroup = sourceGroup === targetGroupName;
    const isMirrorGroups = !isSameGroup && sourceNames.length === targetNames.length && 
      (sourceGroup === 'leftArm' && targetGroupName === 'rightArm' || 
       sourceGroup === 'rightArm' && targetGroupName === 'leftArm' ||
       sourceGroup === 'leftLeg' && targetGroupName === 'rightLeg' ||
       sourceGroup === 'rightLeg' && targetGroupName === 'leftLeg');
    const isDoubleToSingle = sourceNames.length === 2 * targetNames.length && 
      (sourceGroup === 'arms' && (targetGroupName === 'leftArm' || targetGroupName === 'rightArm') ||
       sourceGroup === 'legs' && (targetGroupName === 'leftLeg' || targetGroupName === 'rightLeg'));

    let applied = 0;

    // Para el caso double-to-single, solo iteramos halfSize veces (la mitad del clipboard)
    const iterations = isDoubleToSingle ? targetNames.length : this._clipboard.data.length;

    for (let i = 0; i < iterations; i++) {
      let clip, targetName = null, doMirror = false;

      if (isSameGroup) {
        // Copia directa 1:1
        clip = this._clipboard.data[i];
        targetName = targetNames[i];
      } else if (isMirrorGroups) {
        // Grupos espejo (leftArm <-> rightArm) -> espejo por nombre
        clip = this._clipboard.data[i];
        targetName = mirrorMap[sourceNames[i]] || this.mirrorBoneName(sourceNames[i]);
        doMirror = true;
      } else if (isDoubleToSingle) {
        // Grupo doble (arms/legs) -> lado simple (leftArm/rightArm/leftLeg/rightLeg)
        // El clipboard tiene [L..., R...] (primero izquierda, luego derecha).
        // Al pegar a leftArm: queremos el lado DERECHO (índices 4-7) -> espejar.
        // Al pegar a rightArm: queremos el lado IZQUIERDO (índices 0-3) -> espejar.
        const halfSize = targetNames.length;
        const srcIndex = targetGroupName.startsWith('left') ? i + halfSize : i;
        clip = this._clipboard.data[srcIndex];
        targetName = targetNames[i];
        doMirror = true;
      } else if (targetNames[i]) {
        // Fallback: índice directo si existe
        clip = this._clipboard.data[i];
        targetName = targetNames[i];
      } else {
        continue;
      }

      if (!targetName) continue;

      const entry = byName.get(targetName);
      if (!entry) continue;

      const q = new THREE.Quaternion().fromArray(clip.q);
      if (doMirror) {
        const mirroredQuat = new THREE.Quaternion(-q.x, q.y, -q.z, q.w);
        entry.bone.quaternion.copy(entry.base).premultiply(mirroredQuat);
      } else {
        entry.bone.quaternion.copy(entry.base).premultiply(q);
      }

      if (clip.p && entry.basePos) {
        const p = new THREE.Vector3().fromArray(clip.p);
        if (doMirror) p.x = -p.x;
        entry.bone.position.copy(entry.basePos).add(p);
      }
      entry.bone.updateMatrixWorld(true);
      applied++;
    }

    this.updatePoseMarkers();
    this.onPoseChange?.(this.poseInfo());
    this.onToast(`Pegado: ${targetGroupName} (${applied} huesos)`);
    return applied > 0;
  }

  // Atajos de teclado para copy/paste (Ctrl+Shift+C/V + tecla grupo).
  // Se manejan en onKeyDown.

  resetPose() {
    // Detach gizmo FIRST to avoid 'change' event overwriting reset bones.
    this.poseGizmo.detach();
    if (this.poseGizmoHelper) this.poseGizmoHelper.visible = false;
    
    for (const { bone, base, basePos } of this.poseBones) {
      bone.quaternion.copy(base);
      if (basePos) bone.position.copy(basePos);
      bone.updateMatrix();
      bone.updateMatrixWorld(true);
    }
    this.poseSelected = null;
    this.updatePoseMarkers();
    this.onPoseChange?.(this.poseInfo());
  }

  pickPoseBone(event) {
    const canvas = this.renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    this.posePointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.poseRay.setFromCamera(this.posePointer, this.camera);
    const hits = this.poseRay.intersectObjects(this.poseMarkers.children.filter((marker) => marker.visible), false);
    if (!hits.length) return null;
    // Varios huesos pueden solaparse en pantalla: se elige el marcador más
    // centrado respecto al clic, no el más cercano a la cámara.
    let best = hits[0].object;
    let bestDistance = Infinity;
    for (const hit of hits) {
      hit.object.getWorldPosition(this.poseAxis);
      this.poseAxis.project(this.camera);
      const dx = (this.poseAxis.x - this.posePointer.x) * rect.width;
      const dy = (this.poseAxis.y - this.posePointer.y) * rect.height;
      const distance = dx * dx + dy * dy;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = hit.object;
      }
    }
    return best;
  }

  // Gira el hueso con el arrastre: el eje sale de la cámara, así que se siente
  // como agarrar la articulación y llevarla con el ratón.
  rotatePoseBone(bone, dx, dy) {
    if (!bone) return;
    const length = Math.hypot(dx, dy);
    if (length < 0.5) return;
    this.poseAxis.set(dy, dx, 0).normalize().applyQuaternion(this.camera.quaternion);
    this.poseDelta.setFromAxisAngle(this.poseAxis, length * 0.008);
    if (bone.parent) bone.parent.getWorldQuaternion(this.poseParent);
    else this.poseParent.identity();
    this.poseLocal.copy(this.poseParent).invert().multiply(this.poseDelta).multiply(this.poseParent);
    bone.quaternion.premultiply(this.poseLocal);
    this.limitPoseRotation(this.poseBones.find((entry) => entry.bone === bone));
    bone.updateMatrixWorld(true);
    this.onPoseChange?.(this.poseInfo());
  }

  // Establece rotación local del hueso en grados (orden YXZ = yaw-pitch-roll).
  setPoseBoneRotation(boneName, xDeg, yDeg, zDeg) {
    const entry = this.poseBones.find(e => e.bone.name === boneName);
    if (!entry) return;
    const q = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(THREE.MathUtils.degToRad(xDeg), THREE.MathUtils.degToRad(yDeg), THREE.MathUtils.degToRad(zDeg), 'YXZ')
    );
    entry.bone.quaternion.copy(entry.base).premultiply(q);
    this.limitPoseRotation(entry);
    entry.bone.updateMatrixWorld(true);
    this.onPoseChange?.(this.poseInfo());
  }

  // Obtiene rotación local actual en grados (YXZ).
  getPoseBoneRotation(boneName) {
    const entry = this.poseBones.find(e => e.bone.name === boneName);
    if (!entry) return { x: 0, y: 0, z: 0 };
    // setPoseBoneRotation aplica bone = q * base, así que el delta es bone * base⁻¹.
    const local = entry.bone.quaternion.clone().multiply(entry.base.clone().invert());
    const euler = new THREE.Euler().setFromQuaternion(local, 'YXZ');
    return {
      x: +THREE.MathUtils.radToDeg(euler.x).toFixed(1),
      y: +THREE.MathUtils.radToDeg(euler.y).toFixed(1),
      z: +THREE.MathUtils.radToDeg(euler.z).toFixed(1),
    };
  }

  // Traslación local del hueso (relativa a su bind pose).
  setPoseBonePosition(boneName, x, y, z) {
    const entry = this.poseBones.find(e => e.bone.name === boneName);
    if (!entry) return;
    if (this.poseLimits && !this.isPoseRoot(entry.bone) && entry.group !== 'face') return;
    // La posición local del hueso en su espacio padre (bind pose).
    // Guardamos el offset base al crear los poseBones.
    if (!entry.basePos) entry.basePos = entry.bone.position.clone();
    const offset = new THREE.Vector3(x, y, z);
    if (this.poseLimits && entry.group !== 'face') offset.clampLength(0, (this.character?.height || 1.7) * 0.5);
    entry.bone.position.copy(entry.basePos).add(offset);
    entry.bone.updateMatrixWorld(true);
    this.onPoseChange?.(this.poseInfo());
  }

  getPoseBonePosition(boneName) {
    const entry = this.poseBones.find(e => e.bone.name === boneName);
    if (!entry || !entry.basePos) return { x: 0, y: 0, z: 0 };
    const diff = new THREE.Vector3().subVectors(entry.bone.position, entry.basePos);
    return { x: +diff.x.toFixed(3), y: +diff.y.toFixed(3), z: +diff.z.toFixed(3) };
  }

  // IK simple de 2 huesos (brazo/pierna): target = mano/pie, mid = codo/rodilla, root = hombro/cadera.
  // Resuelve rotaciones para que el effector alcance 'targetPos' (espacio mundo).
  solveTwoBoneIK(rootName, midName, tipName, targetPos, polePos) {
    const root = this.poseBones.find(e => e.bone.name === rootName);
    const mid = this.poseBones.find(e => e.bone.name === midName);
    const tip = this.poseBones.find(e => e.bone.name === tipName);
    if (!root || !mid || !tip) return false;

    // Actualizar matrices para leer posiciones/rotaciones mundiales correctas.
    root.bone.updateMatrixWorld(true);

    const rootWorld = root.bone.getWorldPosition(new THREE.Vector3());
    const midWorld0 = mid.bone.getWorldPosition(new THREE.Vector3());
    const tipWorld0 = tip.bone.getWorldPosition(new THREE.Vector3());

    // Longitudes de los segmentos. Las distancias actuales entre articulaciones
    // no cambian al rotar, así que son válidas aunque el hueso ya esté posado.
    const len1 = rootWorld.distanceTo(midWorld0) || 0.3;
    const len2 = midWorld0.distanceTo(tipWorld0) || 0.3;

    // Vector desde la raíz al objetivo, con la distancia limitada al alcance.
    const toTarget = new THREE.Vector3().subVectors(targetPos, rootWorld);
    let dist = toTarget.length();
    if (dist < 1e-5) return false;
    const u = toTarget.clone().normalize();
    const minReach = Math.abs(len1 - len2) + 1e-4;
    const maxReach = (len1 + len2) * 0.999;
    dist = THREE.MathUtils.clamp(dist, minReach, maxReach);

    // Dirección del codo/rodilla (pole) ortogonal a u.
    const poleDir = polePos
      ? new THREE.Vector3().subVectors(polePos, rootWorld)
      : new THREE.Vector3().subVectors(midWorld0, rootWorld);
    poleDir.addScaledVector(u, -poleDir.dot(u));
    if (poleDir.lengthSq() < 1e-8) {
      // Cualquier perpendicular estable si el pole coincide con la línea.
      poleDir.copy(Math.abs(u.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0));
      poleDir.addScaledVector(u, -poleDir.dot(u));
    }
    poleDir.normalize();

    // Posición del codo y de la muñeca/pie resueltos por ley de cosenos.
    const along = (len1 * len1 - len2 * len2 + dist * dist) / (2 * dist);
    const height = Math.sqrt(Math.max(0, len1 * len1 - along * along));
    const elbow = rootWorld.clone().addScaledVector(u, along).addScaledVector(poleDir, height);
    const end = rootWorld.clone().addScaledVector(u, dist);

    // Aplica una rotación en espacio mundo a un hueso, respetando el padre.
    const applyWorldDelta = (entry, deltaWorld) => {
      const parentQ = new THREE.Quaternion();
      if (entry.bone.parent) entry.bone.parent.getWorldQuaternion(parentQ);
      const worldQ = entry.bone.getWorldQuaternion(new THREE.Quaternion());
      const newWorldQ = deltaWorld.clone().multiply(worldQ);
      entry.bone.quaternion.copy(parentQ.invert().multiply(newWorldQ));
      entry.bone.updateMatrixWorld(true);
    };

    // 1) Girar el hueso raíz para que el codo apunte a su nueva posición.
    const curDir1 = new THREE.Vector3().subVectors(midWorld0, rootWorld).normalize();
    const wantDir1 = new THREE.Vector3().subVectors(elbow, rootWorld).normalize();
    if (curDir1.lengthSq() > 1e-8 && wantDir1.lengthSq() > 1e-8) {
      applyWorldDelta(root, new THREE.Quaternion().setFromUnitVectors(curDir1, wantDir1));
    }

    // 2) Recalcular y girar el hueso medio para que el tip llegue al objetivo.
    const midWorld1 = mid.bone.getWorldPosition(new THREE.Vector3());
    const tipWorld1 = tip.bone.getWorldPosition(new THREE.Vector3());
    const curDir2 = new THREE.Vector3().subVectors(tipWorld1, midWorld1).normalize();
    const wantDir2 = new THREE.Vector3().subVectors(end, midWorld1).normalize();
    if (curDir2.lengthSq() > 1e-8 && wantDir2.lengthSq() > 1e-8) {
      applyWorldDelta(mid, new THREE.Quaternion().setFromUnitVectors(curDir2, wantDir2));
    }

    root.bone.updateMatrixWorld(true);
    this.onPoseChange?.(this.poseInfo());
    return true;
  }

  // Cadenas IK del rig actual, obtenidas por significado de hueso para Bip001,
  // MMD, Mixamo y VRM. Mover la mano o el pie gira la cadena, no la estira.
  getIKChains() {
    const names = new Map();
    for (const { bone, group } of this.poseBones) {
      if (group !== 'main') continue;
      const info = matchBoneName(bone.name);
      if (info) names.set(`${info.semantic}:${info.side || ''}`, bone.name);
    }
    const chains = {};
    for (const side of ['L', 'R']) {
      for (const [part, joints, pole] of [
        ['Arm', ['upperArm', 'lowerArm', 'hand'], `Bip001_${side}_Elbow_F`],
        ['Leg', ['upperLeg', 'lowerLeg', 'foot'], `Bip001_${side}_Knee_F`],
      ]) {
        const [root, mid, tip] = joints.map((joint) => names.get(`${joint}:${side}`));
        if (root && mid && tip) chains[`${side === 'L' ? 'left' : 'right'}${part}`] = { root, mid, tip, pole };
      }
    }
    return chains;
  }

  isPoseRoot(bone) {
    if (!bone) return false;
    const info = matchBoneName(bone.name);
    return !!info && !info.side && ['center', 'waist', 'hips'].includes(info.semantic);
  }

  // Límite de giro respecto a la pose inicial. Es un cono angular genérico,
  // no un límite anatómico por eje (los rigs usan ejes locales diferentes).
  limitPoseRotation(entry) {
    if (!this.poseLimits || !entry || entry.group === 'face') return;
    const semantic = matchBoneName(entry.bone.name)?.semantic;
    const degrees = ['neck', 'head'].includes(semantic) ? 70
      : ['lowerArm', 'lowerLeg'].includes(semantic) ? 150
        : 120;
    const maxAngle = THREE.MathUtils.degToRad(degrees);
    const current = entry.bone.quaternion;
    const angle = entry.base.angleTo(current);
    if (angle > maxAngle) {
      const target = current.clone();
      current.copy(entry.base).slerp(target, maxAngle / angle);
    }
  }

  canTranslatePoseBone(name) {
    if (!this.poseLimits) return true;
    const entry = this.poseBones.find((item) => item.bone.name === name);
    return !!entry && (entry.group === 'face' || this.isPoseRoot(entry.bone) || Object.values(this.getIKChains()).some((chain) => chain.tip === name));
  }

  setPoseLimits(enabled) {
    this.poseLimits = !!enabled;
    if (this.poseLimits) {
      for (const entry of this.poseBones) {
        if (entry.group !== 'face' && !this.isPoseRoot(entry.bone) && entry.basePos) entry.bone.position.copy(entry.basePos);
        this.limitPoseRotation(entry);
      }
      this.model?.updateMatrixWorld(true);
      this.updatePoseMarkers();
    }
    if (this.poseGizmoMode === 'translate' && this.poseSelected && !this.canTranslatePoseBone(this.poseSelected.userData.bone.name)) {
      this.setGizmoMode('rotate');
    }
    this.onPoseChange?.(this.poseInfo());
  }

  // Activa modo IK para una cadena: arrastra el tip y se resuelve.
  setIKMode(chainName, on) {
    this.ikActive = on ? chainName : null;
    this.ikDrag = null;
  }

  // Arrastre IK: 'clientX/Y' en pantalla.
  dragIK(clientX, clientY) {
    if (!this.ikActive) return;
    const chain = this.getIKChains()[this.ikActive];
    if (!chain) return;
    const canvas = this.renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    // Plano perpendicular a la cámara pasando por el tip actual.
    const tipEntry = this.poseBones.find(e => e.bone.name === chain.tip);
    if (!tipEntry) return;
    const tipWorld = new THREE.Vector3();
    tipEntry.bone.getWorldPosition(tipWorld);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new THREE.Vector3()).negate(), tipWorld);
    const target = new THREE.Vector3();
    if (!ray.ray.intersectPlane(plane, target)) return;

    // Pole: usa el hueso pole si existe, si no, plano por defecto.
    // Los helpers tipo *_Elbow_F no son poseables, así que se buscan en el modelo.
    let polePos = null;
    if (chain.pole) {
      const poleBone = this.model?.getObjectByName(chain.pole)
        || this.poseBones.find(e => e.bone.name === chain.pole)?.bone;
      if (poleBone) poleBone.getWorldPosition(polePos = new THREE.Vector3());
    }
    this.solveTwoBoneIK(chain.root, chain.mid, chain.tip, target, polePos);
  }

  // Guarda las transformaciones al empezar a arrastrar un handle. El giro se
  // aplica como delta respecto a este estado: antes se usaba la orientación
  // absoluta del marcador y el hueso se deformaba nada más seleccionarlo.
  captureGizmoStart() {
    const marker = this.poseSelected;
    if (!marker) {
      this.gizmoStart = null;
      return;
    }
    const bone = marker.userData.bone;
    this.gizmoStart = {
      markerPos: marker.getWorldPosition(new THREE.Vector3()),
      markerQuat: marker.getWorldQuaternion(new THREE.Quaternion()),
      bonePos: bone.getWorldPosition(new THREE.Vector3()),
      boneQuat: bone.getWorldQuaternion(new THREE.Quaternion()),
    };
  }

  // Actualiza el hueso cuando el gizmo cambia (traslación/rotación).
  onPoseGizmoChange() {
    // 'change' también salta al cambiar de modo o al adjuntar el gizmo. Solo
    // debe mover huesos mientras se arrastra un handle.
    if (!this.poseSelected || !this.poseGizmoDragging || !this.gizmoStart) return;
    const marker = this.poseSelected;
    const bone = marker.userData.bone;
    const entry = this.poseBones.find(e => e.bone === bone);
    if (!entry) return;
    const start = this.gizmoStart;

    if (this.poseGizmoMode === 'translate') {
      const markerPos = marker.getWorldPosition(new THREE.Vector3());
      const targetWorld = start.bonePos.clone().add(markerPos.sub(start.markerPos));
      const chain = this.poseLimits && Object.values(this.getIKChains()).find((item) => item.tip === bone.name);
      if (chain) {
        const poleBone = this.model?.getObjectByName(chain.pole);
        const polePos = poleBone?.getWorldPosition(new THREE.Vector3());
        this.solveTwoBoneIK(chain.root, chain.mid, chain.tip, targetWorld, polePos);
      } else if (this.poseLimits && this.isPoseRoot(bone)) {
        const parentInverse = bone.parent ? new THREE.Matrix4().copy(bone.parent.matrixWorld).invert() : null;
        const local = parentInverse ? targetWorld.applyMatrix4(parentInverse) : targetWorld;
        const base = entry.basePos || new THREE.Vector3();
        bone.position.copy(base).add(local.sub(base).clampLength(0, (this.character?.height || 1.7) * 0.5));
      } else if (this.poseLimits && entry.group !== 'face') {
        return;
      } else if (bone.parent) {
        const parentInverse = new THREE.Matrix4().copy(bone.parent.matrixWorld).invert();
        bone.position.copy(targetWorld.applyMatrix4(parentInverse));
      } else {
        bone.position.copy(targetWorld);
      }
    } else if (this.poseGizmoMode === 'rotate') {
      const markerQuat = marker.getWorldQuaternion(new THREE.Quaternion());
      const deltaWorld = markerQuat.multiply(start.markerQuat.clone().invert());
      const newWorldQuat = deltaWorld.multiply(start.boneQuat);
      if (bone.parent) {
        const parentWorldQuat = bone.parent.getWorldQuaternion(new THREE.Quaternion());
        bone.quaternion.copy(parentWorldQuat.invert().multiply(newWorldQuat));
      } else {
        bone.quaternion.copy(newWorldQuat);
      }
      this.limitPoseRotation(entry);
    }
    bone.updateMatrixWorld(true);
    this.updatePoseMarkers();
    this.onPoseChange?.(this.poseInfo());
  }

  // Adjunta el gizmo al marcador seleccionado.
  attachGizmo(marker) {
    if (!marker) {
      this.poseGizmo.detach();
      if (this.poseGizmoHelper) this.poseGizmoHelper.visible = false;
      return;
    }
    if (this.poseGizmoMode === 'translate' && !this.canTranslatePoseBone(marker.userData.bone.name)) {
      this.poseGizmoMode = 'rotate';
    }
    this.poseGizmo.attach(marker);
    this.poseGizmo.setMode(this.poseGizmoMode);
    if (this.poseGizmoHelper) this.poseGizmoHelper.visible = true;
    // Asegurar que el gizmo se renderice encima de todo
    this.poseGizmo._gizmo?.traverse((obj) => {
      if (obj.isMesh || obj.isLine) {
        obj.renderOrder = 9999;
        obj.depthTest = false;
        obj.depthWrite = false;
      }
    });
    // Personalizar handles después de que el gizmo se haya creado internamente
    this.customizeGizmoHandles();
    // Orientar los anillos con el hueso antes de que el usuario arrastre.
    this.updatePoseMarkers();
  }

  // Personaliza los handles del gizmo para estilo posemy.art:
  // handles más grandes, colores vibrantes, mejor visibilidad.
  customizeGizmoHandles() {
    const gizmo = this.poseGizmo._gizmo;
    if (!gizmo || !gizmo.materialLib) return;

    // Materiales más vibrantes y opacos
    const matLib = gizmo.materialLib;
    
    // Colores más vibrantes para ejes (estilo posemy.art)
    matLib.xAxis.color.setHex(0xff3333);
    matLib.yAxis.color.setHex(0x33ff33);
    matLib.zAxis.color.setHex(0x3333ff);
    matLib.active.color.setHex(0xffff33);
    
    // Versiones transparentes más visibles y opacas
    matLib.xAxisTransparent.color.setHex(0xff3333);
    matLib.xAxisTransparent.opacity = 1.0;
    matLib.yAxisTransparent.color.setHex(0x33ff33);
    matLib.yAxisTransparent.opacity = 1.0;
    matLib.zAxisTransparent.color.setHex(0x3333ff);
    matLib.zAxisTransparent.opacity = 1.0;
    matLib.activeTransparent.color.setHex(0xffff33);
    matLib.activeTransparent.opacity = 1.0;

    // El tamaño general lo controla setSize(); aquí solo engrosamos las líneas.
    gizmo.traverse((obj) => {
      if (obj.isLine && obj.material && !obj.userData.gizmoLineWidth) {
        obj.material.linewidth = 4;
        obj.userData.gizmoLineWidth = true;
      }
    });
    
    // Forzar actualización de materiales
    gizmo.materialLib.xAxis.needsUpdate = true;
    gizmo.materialLib.yAxis.needsUpdate = true;
    gizmo.materialLib.zAxis.needsUpdate = true;
    gizmo.materialLib.active.needsUpdate = true;
    gizmo.materialLib.xAxisTransparent.needsUpdate = true;
    gizmo.materialLib.yAxisTransparent.needsUpdate = true;
    gizmo.materialLib.zAxisTransparent.needsUpdate = true;
    gizmo.materialLib.activeTransparent.needsUpdate = true;
  }

  // Cambia modo del gizmo: 'translate' | 'rotate'
  setGizmoMode(mode) {
    if (mode === 'translate' && this.poseSelected && !this.canTranslatePoseBone(this.poseSelected.userData.bone.name)) {
      this.onToast('Mover solo permite raíz, manos y pies; usa Rotar para este hueso.');
      mode = 'rotate';
    }
    this.poseGizmoMode = mode;
    this.poseGizmo.setMode(mode);
    if (this.poseSelected) this.attachGizmo(this.poseSelected);
  }

  bindPoseInput() {
    const canvas = this.renderer.domElement;

    // Atajos de teclado (estilo Blender) para modo pose.
    // Portapapeles de pose: Ctrl+Shift+1..8 copia un grupo, Ctrl+Alt+1..8 lo pega.
    // Ctrl+Shift+C / Ctrl+Shift+V repiten el último grupo usado.
    this.onKeyDown = (event) => {
      if (!this.posing || event.isComposing) return;
      // Ignorar si el usuario está escribiendo en un input.
      const target = event.target;
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return;

      const key = event.key.toLowerCase();
      const groupKeys = {
        '1': 'arms', '2': 'legs', '3': 'spine', '4': 'fingers',
        '5': 'leftArm', '6': 'rightArm', '7': 'leftLeg', '8': 'rightLeg',
      };
      // Con Shift, event.key de los números es el símbolo ("!" en vez de "1").
      // event.code sí es estable en cualquier distribución de teclado.
      const digit = /^(?:Digit|Numpad)([1-8])$/.exec(event.code || '');
      const groupKey = digit ? digit[1] : event.key;

      // Copiar / pegar grupos de huesos.
      if (event.ctrlKey && event.shiftKey && groupKeys[groupKey]) {
        event.preventDefault();
        event.stopPropagation();
        this._lastPoseGroup = groupKeys[groupKey];
        this.copyPoseGroup(this._lastPoseGroup);
        return;
      }
      if (event.ctrlKey && event.altKey && groupKeys[groupKey]) {
        event.preventDefault();
        event.stopPropagation();
        this._lastPoseGroup = groupKeys[groupKey];
        if (!this.pastePoseGroup(this._lastPoseGroup)) this.onToast('No hay pose copiada para pegar');
        return;
      }
      if (event.ctrlKey && event.shiftKey && (key === 'c' || key === 'v')) {
        event.preventDefault();
        event.stopPropagation();
        const group = this._lastPoseGroup || 'arms';
        this._lastPoseGroup = group;
        if (key === 'c') this.copyPoseGroup(group);
        else if (!this.pastePoseGroup(group)) this.onToast('No hay pose copiada para pegar');
        return;
      }

      // No interceptar atajos del navegador o del sistema.
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      let handled = true;
      // Escape también cierra el panel: no hay que bloquear su propagación.
      let propagate = false;
      switch (key) {
        case 'w': // Mover (translate)
        case 'g': // Grab (alias de mover)
          this.setGizmoMode('translate');
          this.onToast('Gizmo: Mover (W)');
          break;
        case 'e': // Rotar (rotate)
        case 'r': // Alias de rotar
          this.setGizmoMode('rotate');
          this.onToast('Gizmo: Rotar (E)');
          break;
        case 'm': // Espejo
          this.mirrorPose();
          this.onToast('Pose espejada (M)');
          break;
        case 'escape': // Deseleccionar
          this.poseSelected = null;
          this.poseGizmo.detach();
          if (this.poseGizmoHelper) this.poseGizmoHelper.visible = false;
          this.onPoseChange?.(this.poseInfo());
          propagate = true;
          break;
        case 'delete':
        case 'backspace': // Reset hueso seleccionado
          if (this.poseSelected) {
            const bone = this.poseSelected.userData.bone;
            const entry = this.poseBones.find(e => e.bone === bone);
            if (entry) {
              bone.quaternion.copy(entry.base);
              if (entry.basePos) bone.position.copy(entry.basePos);
              bone.updateMatrixWorld(true);
              this.updatePoseMarkers();
              this.onPoseChange?.(this.poseInfo());
            }
          }
          break;
        default:
          handled = false;
      }

      if (handled) {
        event.preventDefault();
        if (!propagate) event.stopPropagation();
      }
    };

    // En fase de captura para adelantarse a OrbitControls: si se acierta un
    // marcador, el arrastre gira el hueso en vez de la cámara.
    this.onPoseDown = (event) => {
      if (!this.posing || event.button !== 0 || event.target !== canvas) return;
      const marker = this.pickPoseBone(event);
      if (!marker) return;
      event.preventDefault();
      event.stopPropagation();
      for (const entry of this.poseBones) entry.marker.scale.setScalar(entry.marker === marker ? 1.9 : 1);
      this.poseSelected = marker;
      this.attachGizmo(marker);
      this.poseDrag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
      this.onPoseChange(this.poseInfo());
    };

    this.onPoseMove = (event) => {
      if (!this.poseDrag) return;
      event.preventDefault();
      event.stopPropagation();
      // Si hay IK activo y se arrastra el tip, usa el solver IK.
      if (this.ikActive && this.poseSelected) {
        const bone = this.poseSelected.userData.bone;
        const chains = this.getIKChains();
        const chain = chains[this.ikActive];
        if (chain && chain.tip === bone.name) {
          this.dragIK(event.clientX, event.clientY);
          return;
        }
      }
      const dx = event.clientX - this.poseDrag.x;
      const dy = event.clientY - this.poseDrag.y;
      this.poseDrag.x = event.clientX;
      this.poseDrag.y = event.clientY;
      this.rotatePoseBone(this.poseSelected?.userData?.bone, dx, dy);
    };

    this.onPoseUp = () => {
      if (!this.poseDrag) return;
      this.poseDrag = null;
    };

    window.addEventListener('pointerdown', this.onPoseDown, true);
    window.addEventListener('pointermove', this.onPoseMove, true);
    window.addEventListener('pointerup', this.onPoseUp, true);
    window.addEventListener('pointercancel', this.onPoseUp, true);
    window.addEventListener('keydown', this.onKeyDown, true);
  }

  /* ---------- Exportar / hoja de vistas ---------- */

  downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 8000);
  }

  // GLB estático con la pose actual: CSP lo importa como capa 3D (sin huesos
  // ni animación, pero con la pose y las texturas base).
  async exportPoseGLB(filename = 'pose') {
    if (!this.model) throw new Error('No hay modelo cargado.');
    const previousStyle = this.referenceStyle;
    const markersVisible = this.poseMarkers.visible;
    const hiddenHulls = this.outlineHulls.filter((entry) => entry.hull.visible).map((entry) => entry.hull);

    if (previousStyle !== 'normal') this.applyReferenceStyle('normal');
    this.poseMarkers.visible = false;
    for (const hull of hiddenHulls) hull.visible = false;

    try {
      const exporter = new GLTFExporter();
      const data = await exporter.parseAsync(this.model, {
        binary: true,
        animations: [],
        onlyVisible: true,
      });
      const blob = new Blob([data], { type: 'model/gltf-binary' });
      this.downloadBlob(blob, `${filename}.glb`);
      return blob.size;
    } finally {
      this.poseMarkers.visible = markersVisible;
      for (const hull of hiddenHulls) hull.visible = true;
      if (previousStyle !== 'normal') this.applyReferenceStyle(previousStyle);
    }
  }

  // Cuadrícula con la misma pose desde varios ángulos, en una sola imagen.
  async captureViewSheet({ views = 4, size = 1024, bg = 'transparent', filename = 'vistas' } = {}) {
    if (!this.model) throw new Error('No hay modelo cargado.');

    const angles = views >= 8
      ? [0, 45, 90, 135, 180, 225, 270, 315]
      : views >= 6
        ? [0, 45, 90, 180, 270, 315]
        : [0, 90, 180, 270];
    const cols = views >= 8 ? 4 : views >= 6 ? 3 : 2;
    const rows = Math.ceil(angles.length / cols);
    const labels = {
      0: 'Frente', 45: '3/4', 90: 'Perfil', 135: '3/4 espalda',
      180: 'Espalda', 225: '3/4 espalda', 270: 'Perfil', 315: '3/4',
    };

    // Encuadre: caja del modelo + posiciones de los huesos, porque la pose
    // puede sacar un brazo fuera de la caja de reposo.
    const box = new THREE.Box3().setFromObject(this.model);
    const point = new THREE.Vector3();
    this.model.traverse((obj) => {
      if (obj.isBone) {
        obj.getWorldPosition(point);
        box.expandByPoint(point);
      }
    });
    const bounds = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const frame = Math.max(bounds.y, bounds.x, bounds.z * 0.8, 0.2) * 1.14;
    const distance = Math.max(bounds.x, bounds.y, bounds.z) * 3 + 1;

    const camera = new THREE.OrthographicCamera(
      -frame / 2, frame / 2, frame / 2, -frame / 2, 0.01, distance * 4,
    );
    camera.up.set(0, 1, 0);

    const renderer = this.renderer;
    const previousSize = renderer.getSize(new THREE.Vector2());
    const previousRatio = renderer.getPixelRatio();
    const previousBackground = this.scene.background;
    const previousGrid = this.grid.visible;
    const previousGround = this.ground.visible;
    const previousContact = this.contactShadow.visible;
    const previousMarkers = this.poseMarkers.visible;
    const previousGizmo = this.poseGizmoHelper?.visible ?? false;

    const canvas = document.createElement('canvas');
    canvas.width = cols * size;
    canvas.height = rows * size;
    const ctx = canvas.getContext('2d');
    const fill = bg === 'white' ? '#ffffff' : bg === 'gray' ? '#c2cbd3' : null;
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    renderer.setPixelRatio(1);
    renderer.setSize(size, size, false);
    this.grid.visible = false;
    this.ground.visible = false;
    this.contactShadow.visible = false;
    this.poseMarkers.visible = false;
    if (this.poseGizmoHelper) this.poseGizmoHelper.visible = false;
    this.scene.background = null;

    try {
      angles.forEach((angle, index) => {
        const radians = THREE.MathUtils.degToRad(angle);
        camera.position.copy(center).add(
          new THREE.Vector3(Math.sin(radians), 0, Math.cos(radians)).multiplyScalar(distance),
        );
        camera.lookAt(center);
        camera.updateMatrixWorld();
        renderer.render(this.scene, camera);

        const x = (index % cols) * size;
        const y = Math.floor(index / cols) * size;
        ctx.drawImage(renderer.domElement, x, y, size, size);
        ctx.font = `600 ${Math.round(size * 0.026)}px system-ui, sans-serif`;
        ctx.fillStyle = fill ? 'rgba(18, 24, 30, 0.55)' : 'rgba(255, 255, 255, 0.72)';
        ctx.fillText(labels[angle] || `${angle}°`, x + size * 0.035, y + size * 0.965);
      });
    } finally {
      this.grid.visible = previousGrid;
      this.ground.visible = previousGround;
      this.contactShadow.visible = previousContact;
      this.poseMarkers.visible = previousMarkers;
      if (this.poseGizmoHelper) this.poseGizmoHelper.visible = previousGizmo;
      this.scene.background = previousBackground;
      renderer.setPixelRatio(previousRatio);
      renderer.setSize(previousSize.x, previousSize.y, false);
      this.resize();
    }

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    this.downloadBlob(blob, `${filename}.png`);
    return { angles: angles.length, width: canvas.width, height: canvas.height };
  }

  /* ---------- Presentación ---------- */

  applyBackground(name) {
    this.bg = name;
    const is3d = typeof name === 'string' && name.startsWith('bg-3d-');
    for (const cls of BACKGROUND_CLASSES) {
      this.container.classList.toggle(cls, cls === name);
    }
    // Un fondo 3D necesita el lienzo transparente para que se vea la escena GLB.
    if (is3d) this.container.classList.add('bg-transparent');

    const light = name === 'bg-light';
    this.grid.material.opacity = light ? 0.18 : 0.24;
    this.ground.material.opacity = light ? 0.18 : 0.28;
    this.ground.visible = this.shadows && !is3d && name !== 'bg-transparent';
    this.contactShadow.material.opacity = light ? 0.85 : 0.8;
    this.contactShadow.visible = this.shadows && !is3d && name !== 'bg-transparent';

    if (!is3d) {
      // Volver a un fondo CSS retira cualquier modelo 3D anterior.
      this.loadBackground(null);
      return;
    }

    const key = name.slice('bg-3d-'.length);
    const entry = this.character?.backgrounds?.[key];
    const url = typeof entry === 'string' ? entry : entry?.file;
    if (!url) {
      if (this.character) console.warn(`[wuwa] Fondo 3D "${key}" no definido en el manifiesto.`);
      this.loadBackground(null);
      return;
    }
    this.loadBackground(url);
  }

  applyShadows(on) {
    this.shadows = !!on;
    this.key.castShadow = this.shadows;
    const hideGround = this.bg === 'bg-transparent'
      || (typeof this.bg === 'string' && this.bg.startsWith('bg-3d-'));
    this.ground.visible = this.shadows && !hideGround;
    this.contactShadow.visible = this.shadows && !hideGround;
  }

  applyGrid(on) {
    this.gridOn = !!on;
    this.grid.visible = this.gridOn;
  }

  setRim(on) {
    this.rimOn = !!on;
    this.rim.visible = this.rimOn;
  }

  setAutoRotate(on) {
    this.autoRotate = !!on;
  }

  setExposure(value) {
    this.renderer.toneMappingExposure = value;
    if (this.finishPass) this.finishPass.uniforms.toneMappingExposure.value = value;
  }

  // Color grading del pase final (afecta a los dos modos de render).
  setSaturation(value) {
    if (!this.finishPass) return;
    this.finishPass.uniforms.uSaturation.value = Math.max(Number(value) || 0, 0);
  }

  setContrast(value) {
    if (!this.finishPass) return;
    this.finishPass.uniforms.uContrast.value = Math.max(Number(value) || 1, 0.2);
  }

  setVibrance(value) {
    if (!this.finishPass) return;
    this.finishPass.uniforms.uVibrance.value = Math.max(Number(value) || 0, 0);
  }

  setFov(deg) {
    this.persp.fov = deg;
    this.persp.updateProjectionMatrix();
    this.updateOrthoFrustum();
  }

  setBloom(strength, radius, threshold) {
    if (!this.bloomPass) return;
    this.bloomPass.strength = strength;
    this.bloomPass.radius = radius;
    this.bloomPass.threshold = threshold;
  }

  setVignette(on) {
    this.vignetteWanted = !!on;
    if (!this.vignettePass) return;
    this.vignettePass.enabled = !!on && this.shaderMode === 'post';
  }

  setVignetteAmount(amount) {
    if (!this.vignettePass) return;
    this.vignettePass.uniforms['darkness'].value = amount;
  }

  setOutline(on) {
    this.outlineWanted = !!on;
    if (this.outlinePass) {
      // En modo Warfarin el contorno va en el material: no se activa el pase.
      this.outlinePass.enabled = !!on && this.shaderMode === 'post';
    }
    this.applyHullOutlineStyle();
  }

  setOutlineStrength(value) {
    this.outlineStrength = Number(value) || 0;
    if (this.outlinePass) this.outlinePass.edgeStrength = value;
    this.applyHullOutlineStyle();
  }

  setOutlineThickness(value) {
    // 0 → 5 en la UI equivale a 0 → 4% del radio de cada malla.
    this.warfarinOutlineWidth = Math.max(Number(value) || 0, 0) * 0.008;
    if (this.outlinePass) this.outlinePass.edgeThickness = value;
    this.applyHullOutlineStyle();
  }

  setOutlineGlow(value) {
    if (!this.outlinePass) return;
    this.outlinePass.edgeGlow = value;
  }

  setOutlineColor(hex) {
    this.outlineColor = hex;
    if (this.outlinePass) this.outlinePass.visibleEdgeColor.set(hex);
    if (this.shaderMode === 'warfarin' || this.referenceStyle === 'lines') {
      for (const entry of this.outlineHulls || []) {
        for (const mat of entry.materials.slice(0, -1)) mat.color.set(hex);
      }
    }
  }

  // Sobel outline pass (bordes internos reales por normales/profundidad)
  setSobelOutline(on) {
    this.outlineEnabled = !!on;
    if (!this.sobelPass) return;
    this.sobelPass.enabled = !!on && this.shaderMode === 'post';
  }

  setSobelStrength(value) {
    if (!this.sobelPass) return;
    this.sobelPass.edgeStrength = value;
  }

  setSobelThickness(value) {
    if (!this.sobelPass) return;
    this.sobelPass.edgeThickness = value;
  }

  setSobelGlow(value) {
    if (!this.sobelPass) return;
    this.sobelPass.edgeGlow = value;
  }

  setSobelNormalThreshold(value) {
    if (!this.sobelPass) return;
    this.sobelPass.normalThreshold = value;
  }

  setSobelDepthThreshold(value) {
    if (!this.sobelPass) return;
    this.sobelPass.depthThreshold = value;
  }

  setSobelUseNormal(on) {
    if (!this.sobelPass) return;
    this.sobelPass.useNormalMap = on;
  }

  setSobelUseDepth(on) {
    if (!this.sobelPass) return;
    this.sobelPass.useDepthMap = on;
  }

  setSobelColor(hex) {
    if (!this.sobelPass) return;
    this.sobelPass.visibleEdgeColor.set(hex);
  }

  setGlassOpacity(value) {
    this.glassOpacity = value;
    if (!this.model) return;
    this.model.traverse((obj) => {
      if (!obj.isMesh) return;
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of materials) {
        if (!mat) continue;
        if (/glass|lente|gafas|sunglass/i.test(mat.name || '')) {
          mat.transparent = true;
          mat.opacity = value;
          mat.needsUpdate = true;
        }
      }
    });
  }

  setShaderMode(mode) {
    const next = ['warfarin', 'wuwa', 'flat-wuwa'].includes(mode) ? mode : 'post';
    if (next === this.shaderMode) return;
    const warfarin = next !== 'post';
    this.clearOutlineHulls();
    if (this.shaderMode === 'flat-wuwa') this.restoreFlatWuwaMaterials();

    if (warfarin) {
      // Recordar qué pases tenía activos el usuario en post-proceso.
      if (this.shaderMode === 'post') this.postPassState = {
        bloom: this.bloomPass ? this.bloomPass.enabled : true,
        sobel: this.sobelPass ? this.sobelPass.enabled : false,
        outline: this.outlinePass ? this.outlinePass.enabled : true,
        vignette: this.vignettePass ? this.vignettePass.enabled : false,
      };
      if (this.bloomPass) this.bloomPass.enabled = false;
      if (this.sobelPass) this.sobelPass.enabled = false;
      if (this.outlinePass) this.outlinePass.enabled = false;
      if (this.vignettePass) this.vignettePass.enabled = false;
    } else {
      const saved = this.postPassState || {};
      if (this.bloomPass) this.bloomPass.enabled = saved.bloom !== false;
      if (this.sobelPass) this.sobelPass.enabled = !!saved.sobel && !!this.outlineEnabled;
      if (this.outlinePass) this.outlinePass.enabled = saved.outline !== false && this.outlineWanted !== false;
      if (this.vignettePass) this.vignettePass.enabled = !!saved.vignette;
    }

    this.shaderMode = next;

    // Sin recargar el modelo (65 MB): solo se añade o se quita el contorno.
    if (warfarin) {
      if (next === 'flat-wuwa') this.applyFlatWuwaMaterials();
      if (this.referenceStyle === 'normal') this.applyWarfarinMode();
    } else {
      this.disableWarfarinMode();
    }

    // El estilo "línea" del modo referencia manda sobre el modo de render.
    if (this.referenceStyle === 'lines') this.applyReferenceStyle('lines');
  }

  setProjection(mode) {
    if (mode === this.projection) return;
    const previous = this.camera;
    const next = mode === 'ortho' ? this.ortho : this.persp;

    next.position.copy(previous.position);
    next.quaternion.copy(previous.quaternion);
    next.near = previous.near;
    next.far = previous.far;
    next.updateProjectionMatrix();

    this.camera = next;
    this.projection = mode;
    this.controls.object = next;

    // Los pases de post-proceso y el gizmo guardan su propia cámara; si no se
    // actualizan, el modo ortográfico sigue renderizando con la perspectiva.
    if (this.renderPass) this.renderPass.camera = next;
    if (this.outlinePass) this.outlinePass.renderCamera = next;
    if (this.sobelPass) this.sobelPass.camera = next;
    if (this.poseGizmo) this.poseGizmo.camera = next;

    this.controls.update();

    if (mode === 'ortho') {
      this.updateOrthoFrustum();
    } else {
      this.persp.aspect = (this.container.clientWidth || 1) / (this.container.clientHeight || 1);
      this.persp.updateProjectionMatrix();
    }
  }

  lockCamera(locked) {
    this.locked = !!locked;
    this.controls.enabled = !this.locked;
  }

  resetView() {
    if (!this.defaultCamera) return;
    this.camera.position.copy(this.defaultCamera.position);
    this.controls.target.copy(this.defaultCamera.target);
    this.camera.zoom = 1;
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  setView(name) {
    if (!this.defaultCamera) return;
    const distance = this.defaultCamera.distance;
    const target = this.controls.target.clone();
    const dirs = {
      front: new THREE.Vector3(0, 0.12, 1),
      back: new THREE.Vector3(0, 0.12, -1),
      left: new THREE.Vector3(-1, 0.12, 0),
      right: new THREE.Vector3(1, 0.12, 0),
      top: new THREE.Vector3(0, 1, 0.05),
      bottom: new THREE.Vector3(0, -1, 0.05),
    };
    const dir = dirs[name] || dirs.front;
    this.camera.position.copy(target).add(dir.clone().normalize().multiplyScalar(distance));
    this.camera.up.copy(UP);
    this.camera.lookAt(target);
    this.controls.update();
    if (this.projection === 'ortho') this.updateOrthoFrustum();
  }

  zoomBy(factor) {
    const offset = new THREE.Vector3().subVectors(this.camera.position, this.controls.target);
    const distance = clamp(offset.length() * factor, this.controls.minDistance, this.controls.maxDistance);
    this.camera.position.copy(this.controls.target).add(offset.setLength(distance));
    if (this.projection === 'ortho') this.updateOrthoFrustum();
    this.controls.update();
  }

  screenshot(filename = 'estudio-3d') {
    const width = this.container.clientWidth || this.renderer.domElement.clientWidth;
    const height = this.container.clientHeight || this.renderer.domElement.clientHeight;
    if (!width || !height) throw new Error('El visor no tiene tamaño para capturar.');

    // Render real a ~2 píxeles por píxel CSS (no escalar un PNG ya pixelado).
    // Limitar dimensiones y megapíxeles para no agotar la GPU con GLB grandes.
    const maxTexture = Math.min(this.renderer.capabilities.maxTextureSize, 4096);
    const scale = Math.min(2, maxTexture / width, maxTexture / height, Math.sqrt(6e6 / (width * height)));
    const captureWidth = Math.max(1, Math.floor(width * scale));
    const captureHeight = Math.max(1, Math.floor(height * scale));
    const pixelRatio = this.renderer.getPixelRatio();
    const composerPixelRatio = this.composer._pixelRatio;
    const hullWidth = this.outlineThicknessUniform.value;
    const markersVisible = this.poseMarkers.visible;
    const gizmoVisible = this.poseGizmoHelper?.visible;

    try {
      this.poseMarkers.visible = false;
      if (this.poseGizmoHelper) this.poseGizmoHelper.visible = false;
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(captureWidth, captureHeight, false);
      this.renderer.getDrawingBufferSize(this.outlineResolution);
      this.composer.setPixelRatio(1);
      this.composer.setSize(captureWidth, captureHeight);
      this.outlineThicknessUniform.value = hullWidth * (captureWidth / Math.max(width * pixelRatio, 1));
      this.renderScene();

      const png = this.renderer.domElement.toDataURL('image/png');
      if (png === 'data:,') throw new Error('El navegador no pudo generar el PNG.');
      const link = document.createElement('a');
      link.download = `${filename}.png`;
      link.href = png;
      link.click();
      return { width: captureWidth, height: captureHeight };
    } finally {
      this.renderer.setPixelRatio(pixelRatio);
      this.renderer.setSize(width, height, false);
      this.renderer.getDrawingBufferSize(this.outlineResolution);
      this.composer.setPixelRatio(composerPixelRatio);
      this.composer.setSize(width, height);
      this.outlineThicknessUniform.value = hullWidth;
      this.poseMarkers.visible = markersVisible;
      if (this.poseGizmoHelper) this.poseGizmoHelper.visible = gizmoVisible;
      this.renderScene();
    }
  }

  dispose() {
    this.resizeObserver.disconnect();
    this.renderer.setAnimationLoop(null);
    window.removeEventListener('pointerdown', this.onPoseDown, true);
    window.removeEventListener('pointermove', this.onPoseMove, true);
    window.removeEventListener('pointerup', this.onPoseUp, true);
    window.removeEventListener('pointercancel', this.onPoseUp, true);
    window.removeEventListener('keydown', this.onKeyDown, true);
    this.controls.dispose();
    this.disposeModel();
    this.releaseImportUrls();
    this.environment?.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
