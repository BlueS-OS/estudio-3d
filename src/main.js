import { Viewer } from './viewer.js';

const SETTINGS_KEY = 'wuwa-studio:settings:v4';
const DEFAULTS = {
  theme: 'dark',
  bg: 'bg-studio',
  shadows: true,
  grid: true,
  rim: true,
  autoRotate: false,
  ortho: false,
  exposure: 1,
  saturation: 1.0,
  contrast: 1.06,
  fov: 35,
  glassOpacity: 0.6,
  bloom: true,
  bloomStrength: 1,
  bloomRadius: 0.4,
  bloomThreshold: 0.85,
  vignette: false,
  vignetteAmount: 1.2,
  outline: true,
  outlineStrength: 3.0,
  outlineThickness: 1.0,
  outlineGlow: 0.0,
  outlineColor: '#000000',
  sobelOutline: false,
  sobelStrength: 3.0,
  sobelThickness: 1.0,
  sobelGlow: 0.0,
  sobelNormalThresh: 0.1,
  sobelDepthThresh: 0.01,
  sobelUseNormal: true,
  sobelUseDepth: true,
  sobelColor: '#000000',
  speed: 1,
  loop: true,
  physics: true,
  physicsStrength: 1,
  physicsCollide: true,
  character: null,
  removedModels: [],
  forgottenModels: [],
  hidden: false,
  partVisibility: {},
  meshVisibility: {},
  shaderMode: 'post',
  warfarinRim: 0.6,
  referenceStyle: 'normal',
  referenceFaceOutline: false,
  referenceBg: 'transparent',
  sheetViews: 4,
  poseImportPosition: 0,
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const state = { ...DEFAULTS, ...readSettings() };
let manifest = { characters: [] };
let character = null;
let audio = null;
let audioName = null;
let seeking = false;
let toastTimer = 0;
let lastPoseSelection = null;
let modelLoadSerial = 0;
const panelSearch = { animations: '', expressions: '', voices: '' };

function resetPanelSearch() {
  for (const key of Object.keys(panelSearch)) panelSearch[key] = '';
}

function searchText(value) {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function matchesPanelSearch(panel, ...values) {
  const words = searchText(panelSearch[panel]).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = searchText(values.join(' '));
  return words.every((word) => text.includes(word));
}

function panelSearchField(panel, placeholder) {
  return `<div class="panel-search">
    <input type="search" data-panel-search="${panel}" value="${esc(panelSearch[panel])}" placeholder="${placeholder}" aria-label="${placeholder}" autocomplete="off" />
    <button type="button" data-clear-search="${panel}" aria-label="Limpiar búsqueda" title="Limpiar búsqueda" ${panelSearch[panel] ? '' : 'disabled'}>×</button>
  </div>`;
}

function bindPanelSearch(panel, render) {
  const input = $(`#panel-body [data-panel-search="${panel}"]`);
  const refresh = () => {
    const cursor = input.selectionStart;
    const scroll = $('#panel-body').scrollTop;
    panelSearch[panel] = input.value;
    render();
    const next = $(`#panel-body [data-panel-search="${panel}"]`);
    next?.focus();
    next?.setSelectionRange(cursor, cursor);
    $('#panel-body').scrollTop = scroll;
  };
  input?.addEventListener('input', refresh);
  input?.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (input.value) {
      input.value = '';
      refresh();
    } else {
      input.blur();
    }
  });
  $(`#panel-body [data-clear-search="${panel}"]`)?.addEventListener('click', () => {
    input.value = '';
    refresh();
  });
}

const ESSENTIAL_PARTS = /^(Body|Head|Face|Outfit)$/i;

function readSettings() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {};
  } catch {
    return {};
  }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {};

  // Migración de ajustes antiguos: la opacidad de lentes llegó a guardarse en
  // escala 0-100 (antes de corregir el slider) y dejaba el cristal opaco.
  if (saved.glassOpacity != null) {
    let glass = Number(saved.glassOpacity);
    if (!Number.isFinite(glass)) {
      delete saved.glassOpacity;
    } else {
      if (glass > 1) glass /= 100;
      saved.glassOpacity = Math.min(Math.max(glass, 0), 1);
    }
  }

  // Un localStorage editado a mano (o una versión anterior) no debe romper el
  // panel: los sliders llaman a .toFixed() y los switches leen booleanos.
  const NUMERIC = {
    exposure: 1, saturation: 1, contrast: 1.06, fov: 35,
    bloomStrength: 1, bloomRadius: 0.4, bloomThreshold: 0.85,
    vignetteAmount: 1.2, outlineStrength: 3, outlineThickness: 1,
    outlineGlow: 0, sobelStrength: 3, sobelThickness: 1, sobelGlow: 0,
    sobelNormalThresh: 0.1, sobelDepthThresh: 0.01, speed: 1,
    physicsStrength: 1, warfarinRim: 0.6, sheetViews: 4, poseImportPosition: 0,
  };
  for (const [key, fallback] of Object.entries(NUMERIC)) {
    if (saved[key] == null) continue;
    const value = Number(saved[key]);
    saved[key] = Number.isFinite(value) ? value : fallback;
  }

  const BOOLEAN = [
    'shadows', 'grid', 'rim', 'autoRotate', 'ortho', 'bloom', 'vignette',
    'outline', 'sobelOutline', 'sobelUseNormal', 'sobelUseDepth', 'loop',
    'physics', 'physicsCollide', 'hidden', 'referenceFaceOutline',
  ];
  for (const key of BOOLEAN) {
    if (key in saved) saved[key] = !!saved[key];
  }

  if (!saved.partVisibility || typeof saved.partVisibility !== 'object' || Array.isArray(saved.partVisibility)) saved.partVisibility = {};
  if (!saved.meshVisibility || typeof saved.meshVisibility !== 'object' || Array.isArray(saved.meshVisibility)) saved.meshVisibility = {};
  saved.removedModels = Array.isArray(saved.removedModels)
    ? [...new Set(saved.removedModels.filter((id) => typeof id === 'string'))]
    : [];
  saved.forgottenModels = Array.isArray(saved.forgottenModels)
    ? [...new Set(saved.forgottenModels.filter((id) => typeof id === 'string'))]
    : [];
  saved.removedModels = saved.removedModels.filter((id) => !saved.forgottenModels.includes(id));
  if (!['post', 'warfarin', 'wuwa', 'flat-wuwa', 'encore'].includes(saved.shaderMode)) saved.shaderMode = 'post';
  // El estilo experimental 3D pálido se retiró: conservar la referencia en Línea.
  if (saved.referenceStyle === 'pale3d') saved.referenceStyle = 'lines';
  if (saved.speed != null && !Number.isFinite(Number(saved.speed))) saved.speed = 1;
  if (saved.character != null && typeof saved.character !== 'string') saved.character = null;
  // El fondo puede ser uno de los CSS conocidos o un GLB "bg-3d-<clave>".
  const bgCss = ['bg-studio', 'bg-light', 'bg-jade', 'bg-transparent'];
  if (typeof saved.bg !== 'string' || !(bgCss.includes(saved.bg) || /^bg-3d-[\w.-]+$/.test(saved.bg))) {
    saved.bg = 'bg-studio';
  }

  return saved;
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state));
  } catch {
  }
}

const HTML_ENTITIES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ENTITIES[ch]);
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

function prettyName(name) {
  return String(name)
    .replace(/^[A-Za-z0-9]+_/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .trim();
}

function displayName(name) {
  return String(name).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// Nombre para el panel de animaciones. `prettyName` quita cualquier prefijo
// `Palabra_`, lo que deja "Walk_F" y "Run_F" en "F"; aquí solo se quitan los
// prefijos de montaje de Unreal (AM_, AS_…) y se conserva el resto.
function clipLabel(name) {
  return String(name)
    .replace(/^(?:AM|AS|MM|SKM|P|M)_/i, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function toast(message, ms = 2600) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

const stage = $('#stage');
const viewer = new Viewer(stage, {
  onTick: updatePlayback,
  onLoad: handleLoaded,
  onError: handleLoadError,
  onPoseChange: (info) => {
    const selected = $('#pose-selected');
    if (selected) selected.textContent = info.selected ? boneLabel(info.selected) : 'ninguno';
    const toggle = $('#pose-toggle');
    if (toggle) toggle.setAttribute('aria-checked', String(info.posing));

    if (!isPanelOpen('reference')) return;
    if (info.selected !== lastPoseSelection) {
      // Cambió la articulación: hay que reconstruir la sección de transformación.
      lastPoseSelection = info.selected;
      renderReference();
    } else {
      // Arrastrando: solo refresca los valores, sin destruir los inputs.
      syncPoseTransformInputs(info.selected);
    }
  },
  onToast: (msg) => toast(msg),
  onProgress: (ratio, loaded, total) => {
    const bar = $('#load-bar');
    const detail = $('#load-detail');
    if (ratio == null) {
      bar.style.width = '35%';
      detail.textContent = total ? `${(loaded / 1024 / 1024).toFixed(1)} MB` : 'descargando...';
    } else {
      bar.style.width = `${Math.round(ratio * 100)}%`;
      detail.textContent = `${Math.round(ratio * 100)} %`;
    }
  },
});

window.__wuwa = viewer;

init();

function availableModels() {
  const removed = new Set([...state.removedModels, ...state.forgottenModels]);
  return manifest.characters.filter((entry) => !removed.has(entry.id));
}

function clearActiveModel() {
  modelLoadSerial += 1;
  viewer.disposeModel();
  viewer.releaseImportUrls();
  character = null;
  state.character = null;
  saveSettings();
  stopAudio();
  $('#char-name').textContent = 'Sin modelos';
  $('#char-subtitle').textContent = 'Importa uno o restaura un modelo';
  $('#credit-text').textContent = '';
  $('#loading').hidden = true;
  $('#playback').hidden = true;
  $('#tool-expressions').classList.add('is-empty');
  document.title = 'Estudio 3D';
  const url = new URL(location.href);
  url.searchParams.delete('id');
  history.replaceState(null, '', url);
  if (isPanelOpen('models')) renderModels();
}

async function init() {
  applyTheme(state.theme);

  try {
    // En local se usa el registro privado. GitHub Pages solo publica el CC0.
    const paths = ['localhost', '127.0.0.1'].includes(location.hostname)
      ? ['./data/characters.local.json', './data/characters.json']
      : ['./data/characters.json'];
    let loaded = false;
    for (const path of paths) {
      const response = await fetch(path, { cache: 'no-cache' });
      if (!response.ok) continue;
      manifest = await response.json();
      loaded = true;
      break;
    }
    if (!loaded) throw new Error('No se encontró ningún manifiesto de personajes');
  } catch (error) {
    manifest = { characters: [] };
    toast('No se pudo leer data/characters.json', 5000);
    console.error(error);
  }

  if (!Array.isArray(manifest.characters)) {
    manifest.characters = [];
  }

  bindChrome();
  bindImport();
  bindPlayback();
  bindKeyboard();
  applySettings();
  wireHelp();

  const models = availableModels();
  if (!models.length) {
    clearActiveModel();
    openPanel('models');
    return;
  }

  const params = new URLSearchParams(location.search);
  const shaderParam = params.get('shader');
  if (['warfarin', 'post', 'wuwa', 'flat-wuwa', 'encore'].includes(shaderParam)) {
    state.shaderMode = shaderParam;
    viewer.setShaderMode(shaderParam);
    saveSettings();
  }
  const requested = params.get('id') || state.character;
  character = models.find((c) => c.id === requested) || models[0];

  loadCharacter(character, { push: true });
}

async function loadCharacter(next, { push = true } = {}) {
  const serial = ++modelLoadSerial;
  if (character?.id !== next.id) resetPanelSearch();
  character = next;
  state.character = next.id;
  saveSettings();

  $('#char-name').textContent = next.name || next.id;
  $('#char-subtitle').textContent = next.subtitle || 'Wuthering Waves';
  $('#credit-text').textContent = next.credit || '';
  document.title = `${next.name || next.id} · Estudio 3D`;

  if (push) {
    const url = new URL(location.href);
    url.searchParams.set('id', next.id);
    history.replaceState(null, '', url);
  }

  stopAudio();
  showLoading(next.name || next.id);

  try {
    await viewer.load(next, () => serial === modelLoadSerial);
    if (serial !== modelLoadSerial) return;
    $('#loading').hidden = true;
    if (state.ortho) viewer.setProjection('ortho');

    // Un fondo 3D pertenece al personaje anterior: si la clave ya no existe
    // en este manifiesto, volver al fondo de estudio.
    if (state.bg.startsWith('bg-3d-')) {
      const bgKey = state.bg.slice('bg-3d-'.length);
      if (!next.backgrounds || !next.backgrounds[bgKey]) {
        state.bg = 'bg-studio';
        viewer.applyBackground(state.bg);
        saveSettings();
      }
    }

    const savedParts = state.partVisibility[next.id];
    if (savedParts && typeof savedParts === 'object') {
      for (const [partName, visible] of Object.entries(savedParts)) {
        // Las partes esenciales no se pueden ocultar: una versión anterior
        // guardaba "ocultar todo" también para ellas y dejaba al personaje
        // invisible en la siguiente carga.
        if (visible === false && ESSENTIAL_PARTS.test(partName)) {
          delete savedParts[partName];
          continue;
        }
        viewer.setPartVisibility(partName, visible !== false);
      }
      saveSettings();
    }

    const savedMeshes = state.meshVisibility[next.id];
    if (savedMeshes && typeof savedMeshes === 'object') {
      viewer.applyMeshVisibilityMap(savedMeshes);
      // Un estado antiguo pudo dejar todas las mallas ocultas: recuperar vista.
      if (!viewer.hasVisibleMesh()) {
        viewer.setAllMeshes(true);
        delete state.meshVisibility[next.id];
        saveSettings();
      }
    }

    if (isPanelOpen('models')) renderModels();
    if (isPanelOpen('expressions')) renderExpressions();
    if (isPanelOpen('backgrounds')) renderBackgrounds();
    if (isPanelOpen('reference')) renderReference();
  } catch (error) {
    if (serial !== modelLoadSerial) return;
    handleLoadError(error);
  }
}

function showLoading(name, detail = 'preparando...', ratio = 0.04) {
  $('#loading').hidden = false;
  $('#load-title').textContent = `Cargando ${name}...`;
  $('#load-detail').textContent = detail;
  $('#load-bar').style.width = `${Math.round(ratio * 100)}%`;
}

async function importFiles(fileList) {
  const files = [...fileList].filter((file) => file && Number.isFinite(file.size));
  if (!files.length) return;

  const candidates = files
    .filter((file) => /\.(glb|gltf)$/i.test(file.name))
    .map((file) => ({
      file,
      path: (file.relativePath || file.webkitRelativePath || file.name).replace(/\\/g, '/'),
    }))
    .sort((a, b) => {
      const depthA = (a.path.match(/\//g) || []).length;
      const depthB = (b.path.match(/\//g) || []).length;
      if (depthA !== depthB) return depthA - depthB;
      return a.path.length - b.path.length;
    });

  if (!candidates.length) {
    toast('No encuentro un .glb o .gltf en lo que soltaste.', 4000);
    return;
  }

  const main = candidates[0];
  const folder = main.path.includes('/') ? main.path.slice(0, main.path.indexOf('/')) : '';
  const name = displayName(folder || main.file.name.replace(/\.(glb|gltf)$/i, ''));
  const meta = {
    id: 'importado',
    name: name || 'Modelo importado',
    subtitle: 'importado localmente · solo esta sesión',
    height: 1.75,
  };

  const previous = character;
  const serial = ++modelLoadSerial;
  resetPanelSearch();
  character = meta;
  $('#char-name').textContent = meta.name;
  $('#char-subtitle').textContent = meta.subtitle;
  $('#credit-text').textContent = 'Archivo local · no se sube a ningún servidor';
  document.title = `${meta.name} · Estudio 3D`;
  closePanel();
  showLoading(meta.name, 'leyendo archivos...');

  try {
    await viewer.loadFromFiles(files, meta, () => serial === modelLoadSerial);
    if (serial !== modelLoadSerial) return;
    // Un modelo importado no tiene manifiesto: si venía un fondo 3D elegido,
    // no existe para esta escena. Volver al fondo de estudio.
    if (state.bg.startsWith('bg-3d-')) {
      state.bg = 'bg-studio';
      viewer.applyBackground(state.bg);
      saveSettings();
    }
    // Las mallas de un importado no se restauran en la próxima importación.
    if (state.meshVisibility.importado) {
      delete state.meshVisibility.importado;
      saveSettings();
    }
    toast(`Modelo importado: ${viewer.clips.length} animación(es) · ${files.length} archivo(s)`, 4200);
  } catch (error) {
    if (serial !== modelLoadSerial) return;
    if (previous) {
      character = previous;
      $('#char-name').textContent = previous.name || previous.id;
      $('#char-subtitle').textContent = previous.subtitle || 'Wuthering Waves';
      $('#credit-text').textContent = previous.credit || '';
      document.title = `${previous.name || previous.id} · Estudio 3D`;
    }
    handleLoadError(error, meta.name);
  }
}

function hasFiles(event) {
  const types = event.dataTransfer?.types;
  return !!types && [...types].includes('Files');
}

async function filesFromDataTransfer(dataTransfer) {
  const entries = dataTransfer.items
    ? [...dataTransfer.items].map((item) => item.webkitGetAsEntry?.()).filter(Boolean)
    : [];

  if (!entries.length) return [...dataTransfer.files];

  const files = [];
  const walk = async (entry, prefix = '') => {
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      try {
        Object.defineProperty(file, 'relativePath', {
          value: `${prefix}${file.name}`,
          configurable: true,
        });
      } catch {
      }
      files.push(file);
      return;
    }
    if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        for (const child of batch) await walk(child, `${prefix}${entry.name}/`);
      }
    }
  };

  for (const entry of entries) await walk(entry);
  return files;
}

function bindImport() {
  const folderInput = $('#folder-input');
  const fileInput = $('#file-input');

  folderInput.addEventListener('change', () => {
    importFiles(folderInput.files);
    folderInput.value = '';
  });
  fileInput.addEventListener('change', () => {
    importFiles(fileInput.files);
    fileInput.value = '';
  });

  $('#panel-body').addEventListener('click', (event) => {
    if (event.target.closest('#models-folder')) folderInput.click();
    if (event.target.closest('#models-file')) fileInput.click();
  });

  let dragDepth = 0;

  window.addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    $('#dropzone').hidden = false;
  });

  window.addEventListener('dragover', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });

  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) $('#dropzone').hidden = true;
  });

  window.addEventListener('drop', async (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    $('#dropzone').hidden = true;
    const files = await filesFromDataTransfer(event.dataTransfer);
    importFiles(files);
  });
}

function handleLoaded(info) {
  $('#loading').hidden = true;
  $('#playback').hidden = info.clips.length === 0;
  $('#tool-expressions').classList.toggle('is-empty', info.expressions.length === 0);

  const active = info.clips.find((clip) => clip.index === info.activeClip);
  if (active) $('#time-total').textContent = formatTime(active.duration);

  if (isPanelOpen('animations')) renderAnimations(info);
  if (isPanelOpen('expressions')) renderExpressions(info);
  if (isPanelOpen('voices')) renderVoices();
  if (isPanelOpen('backgrounds')) renderBackgrounds();
  if (isPanelOpen('models')) renderModels(info);
  if (isPanelOpen('reference')) renderReference();
}

function handleLoadError(error, label) {
  console.error(error);
  $('#loading').hidden = true;
  $('#playback').hidden = true;
  const id = label || character?.id || 'modelo';
  toast(`No se pudo cargar ${id}. Revisa que el archivo exista y sea .glb/.gltf.`, 6000);
  $('#char-subtitle').textContent = 'error de carga';
}

function bindChrome() {
  $$('#tools .tool[data-panel]').forEach((button) => {
    button.addEventListener('click', () => togglePanel(button.dataset.panel));
  });

  $('#panel-close').addEventListener('click', () => closePanel());

  $$('#gizmo button').forEach((button) => {
    button.addEventListener('click', () => viewer.setView(button.dataset.view));
  });

  $('#btn-lock').addEventListener('click', toggleLock);
  $('#btn-reset').addEventListener('click', () => {
    viewer.resetView();
    toast('Vista restablecida');
  });

  $('[data-action="screenshot"]').addEventListener('click', takeScreenshot);
  $('[data-action="theme"]').addEventListener('click', toggleTheme);
  $('[data-action="fullscreen"]').addEventListener('click', toggleFullscreen);
  $('[data-action="help"]').addEventListener('click', () => {
    const dialog = $('#help');
    dialog.showModal();
    dialog.scrollTop = 0;
  });
}

function bindPlayback() {
  $('[data-pb="prev"]').addEventListener('click', () => viewer.step(-1));
  $('[data-pb="play"]').addEventListener('click', () => viewer.togglePlay());
  $('[data-pb="next"]').addEventListener('click', () => viewer.step(1));
  $('[data-pb="loop"]').addEventListener('click', () => {
    state.loop = !state.loop;
    viewer.setLoop(state.loop);
    syncLoopButton();
    saveSettings();
  });
  $('[data-pb="hide"]').addEventListener('click', () => {
    $('#playback').hidden = true;
    toast('Barra oculta · H para mostrar la interfaz');
  });

  $('#speed').addEventListener('change', (event) => {
    state.speed = Number(event.target.value);
    viewer.setSpeed(state.speed);
    saveSettings();
  });

  const timeline = $('#timeline');
  timeline.addEventListener('pointerdown', () => { seeking = true; });
  timeline.addEventListener('pointerup', () => { seeking = false; });
  timeline.addEventListener('input', () => {
    const duration = viewer.action?.getClip().duration || 0;
    viewer.seek((Number(timeline.value) / 1000) * duration);
  });
}

function bindKeyboard() {
  document.addEventListener('keydown', (event) => {
    const tag = event.target?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (tag === 'BUTTON' && (event.key === ' ' || event.key === 'Enter')) return;
    if ($('#help').open) return;

    switch (event.key) {
      case '/': {
        const input = $('#panel-body [data-panel-search]');
        if (input && !$('#panel').hidden) {
          event.preventDefault();
          input.focus();
        }
        break;
      }
      case ' ':
        event.preventDefault();
        viewer.togglePlay();
        break;
      case 'r':
      case 'R':
        viewer.restart();
        break;
      case 'ArrowLeft':
        event.preventDefault();
        viewer.step(-1);
        break;
      case 'ArrowRight':
        event.preventDefault();
        viewer.step(1);
        break;
      case 'f':
      case 'F':
        viewer.resetView();
        break;
      case 'c':
      case 'C':
        toggleLock();
        break;
      case 'h':
      case 'H':
        toggleUi();
        break;
      case 'p':
      case 'P':
        takeScreenshot();
        break;
      case '+':
      case '=':
        viewer.zoomBy(0.88);
        break;
      case '-':
      case '_':
        viewer.zoomBy(1.14);
        break;
      case 'Escape':
        closePanel();
        break;
      default:
        break;
    }
  });
}

function wireHelp() {
  const dialog = $('#help');
  $('#help-close').addEventListener('click', () => dialog.close());
  $('#help-ok').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
}

function applySettings() {
  viewer.setLoop(state.loop);
  viewer.applyBackground(state.bg);
  viewer.applyShadows(state.shadows);
  viewer.applyGrid(state.grid);
  viewer.setRim(state.rim);
  viewer.setAutoRotate(state.autoRotate);
  viewer.setExposure(state.exposure);
  viewer.setSaturation(state.saturation);
  viewer.setContrast(state.contrast);
  viewer.setFov(state.fov);
  viewer.setGlassOpacity(state.glassOpacity);
  viewer.setBloom(state.bloom ? state.bloomStrength : 0, state.bloomRadius, state.bloomThreshold);
  viewer.setVignette(state.vignette);
  viewer.setVignetteAmount(state.vignetteAmount);
  viewer.setOutline(state.outline);
  viewer.setOutlineStrength(state.outlineStrength);
  viewer.setOutlineThickness(state.outlineThickness);
  viewer.setOutlineGlow(state.outlineGlow);
  viewer.setOutlineColor(state.outlineColor);
  viewer.setSobelOutline(state.sobelOutline);
  viewer.setSobelStrength(state.sobelStrength);
  viewer.setSobelThickness(state.sobelThickness);
  viewer.setSobelGlow(state.sobelGlow);
  viewer.setSobelNormalThreshold(state.sobelNormalThresh);
  viewer.setSobelDepthThreshold(state.sobelDepthThresh);
  viewer.setSobelUseNormal(state.sobelUseNormal);
  viewer.setSobelUseDepth(state.sobelUseDepth);
  viewer.setSobelColor(state.sobelColor);
  viewer.setSpeed(state.speed);
  viewer.setWarfarinRim(state.warfarinRim);
  viewer.setSecondaryMotion(state.physics, state.physicsStrength, state.physicsCollide);
  viewer.setShaderMode(state.shaderMode);
  if (state.ortho) viewer.setProjection('ortho');

  // Modo referencia: el fondo y el estilo van después del modo de render para
  // que el contorno de "línea" se reconstruya sobre el modelo correcto.
  viewer.referenceBg = state.referenceBg || 'transparent';
  viewer.referenceFaceOutline = !!state.referenceFaceOutline;
  viewer.applyReferenceStyle(state.referenceStyle || 'normal');

  $('#speed').value = String(state.speed);
  syncLoopButton();
  $('#btn-lock').setAttribute('aria-pressed', String(viewer.locked));

  if (state.hidden) document.body.classList.add('ui-hidden');
  if (location.hash === '#help') {
    const dialog = $('#help');
    dialog.showModal();
    dialog.scrollTop = 0;
  }
}

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = theme === 'light' ? '#e8edf1' : '#0a0d11';
}

function toggleTheme() {
  applyTheme(state.theme === 'dark' ? 'light' : 'dark');
  saveSettings();
}

function toggleLock() {
  const locked = !viewer.locked;
  viewer.lockCamera(locked);
  $('#btn-lock').setAttribute('aria-pressed', String(locked));
  toast(locked ? 'Cámara bloqueada' : 'Cámara libre');
}

function toggleUi() {
  state.hidden = !state.hidden;
  document.body.classList.toggle('ui-hidden', state.hidden);
  saveSettings();
  if (state.hidden) toast('Interfaz oculta · H para mostrar', 1800);
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      await document.documentElement.requestFullscreen();
    }
  } catch {
    toast('El navegador no permite pantalla completa aquí');
  }
}

function takeScreenshot() {
  if (!character) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  try {
    const { width, height } = viewer.screenshot(`estudio3d-${character.id}-${stamp}`);
    toast(`PNG guardado (${width} × ${height})`);
  } catch (error) {
    console.error(error);
    toast('No se pudo generar la captura; prueba con una ventana más pequeña.');
  }
}

const PANEL_TITLES = {
  animations: 'Animaciones',
  models: 'Modelos',
  backgrounds: 'Fondos',
  voices: 'Voces',
  expressions: 'Expresiones',
  display: 'Pantalla',
  reference: 'Referencia de dibujo',
};

function isPanelOpen(name) {
  const panel = $('#panel');
  return !panel.hidden && panel.dataset.panel === name;
}

function togglePanel(name) {
  if (isPanelOpen(name)) closePanel();
  else openPanel(name);
}

function openPanel(name) {
  const panel = $('#panel');
  panel.hidden = false;
  panel.dataset.panel = name;
  $('#panel-title').textContent = PANEL_TITLES[name] || name;
  $$('#tools .tool[data-panel]').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.panel === name);
  });
  renderPanel(name);
}

function closePanel() {
  $('#panel').hidden = true;
  $$('#tools .tool[data-panel]').forEach((button) => button.classList.remove('is-active'));
}

function renderPanel(name) {
  if (name === 'animations') renderAnimations();
  if (name === 'models') renderModels();
  if (name === 'backgrounds') renderBackgrounds();
  if (name === 'voices') renderVoices();
  if (name === 'expressions') renderExpressions();
  if (name === 'display') renderDisplay();
  if (name === 'reference') renderReference();
}

function renderAnimations(info) {
  const clips = info?.clips || viewer.clips.map((clip, index) => ({
    index,
    name: clip.name,
    duration: clip.duration,
    baked: clip.bakedSecondary === true,
  }));
  const activeIndex = info?.activeClip ?? (viewer.action ? viewer.clips.indexOf(viewer.action.getClip()) : -1);

  if (!clips.length) {
    $('#panel-body').innerHTML = `
      <p class="panel-note">Este modelo no tiene animaciones incluidas. Si exportaste desde FModel, activa <em>Auto-Export Animations</em> y vuelve a exportar el esqueleto con sus clips.</p>`;
    return;
  }

  const shown = clips.filter((clip) => matchesPanelSearch('animations', clip.name, clipLabel(clip.name)));
  const items = shown.map((clip) => `
    <button class="opt ${clip.index === activeIndex ? 'is-active' : ''}" data-clip="${clip.index}">
      <span class="opt-mark"></span>
      <span class="opt-main">
        <span class="opt-name">${esc(clipLabel(clip.name))}</span>
        <span class="opt-sub">${formatTime(clip.duration)}${clip.baked ? ' · física horneada' : ''}</span>
      </span>
    </button>`).join('');

  $('#panel-body').innerHTML = `
    <p class="panel-note">${shown.length} de ${clips.length} animaciones · ${esc(character?.name || '')}</p>
    ${panelSearchField('animations', 'Buscar animaciones…')}
    <div class="opt-list">${items || '<p class="panel-note">No hay animaciones que coincidan.</p>'}</div>
    <div class="btn-row">
      <button class="btn ghost" id="anim-stop">Detener</button>
      <button class="btn" id="anim-restart">Reiniciar</button>
    </div>`;

  $$('#panel-body [data-clip]').forEach((button) => {
    button.addEventListener('click', () => {
      const index = Number(button.dataset.clip);
      viewer.playClip(index);
      renderAnimations();
    });
  });
  bindPanelSearch('animations', renderAnimations);
  $('#anim-stop')?.addEventListener('click', () => {
    viewer.stopAnimation();
    $('#playback').classList.remove('is-playing');
    renderAnimations();
  });
  $('#anim-restart')?.addEventListener('click', () => viewer.restart());
}

function renderModels(info) {
  const parts = info?.parts || viewer.getParts();
  const models = availableModels();
  const removed = manifest.characters.filter((entry) => state.removedModels.includes(entry.id) && !state.forgottenModels.includes(entry.id));
  const charParts = state.partVisibility[character?.id] || {};
  const mergedParts = parts.map(p => ({
    ...p,
    visible: charParts[p.name] ?? p.visible,
  }));

  const imported = character?.id === 'importado' ? `
    <div class="model-row">
      <button class="opt is-active" disabled>
        <span class="opt-mark"></span>
        <span class="opt-main">
          <span class="opt-name">${esc(character.name)}</span>
          <span class="opt-sub">importado en esta sesión</span>
        </span>
      </button>
      <button class="model-remove" data-remove-model="importado" aria-label="Quitar ${esc(character.name)} del visor" title="Quitar modelo importado">×</button>
    </div>` : '';

  const modelItems = models.map((entry) => `
    <div class="model-row">
      <button class="opt ${entry.id === character?.id ? 'is-active' : ''}" data-model="${esc(entry.id)}">
        <span class="opt-mark"></span>
        <span class="opt-main">
          <span class="opt-name">${esc(entry.name || entry.id)}</span>
          <span class="opt-sub">${esc(entry.subtitle || entry.file || '')}</span>
        </span>
      </button>
      <button class="model-remove" data-remove-model="${esc(entry.id)}" aria-label="Quitar ${esc(entry.name || entry.id)} del registro" title="Quitar del registro">×</button>
    </div>`).join('');

  const partItems = mergedParts.map((part) => `
    <label class="part-toggle ${part.visible ? '' : 'off'}" data-part="${esc(part.name)}">
      <span class="part-icon">${getPartIcon(part.name)}</span>
      <span class="part-name">${esc(part.name)}</span>
      <span class="switch" role="switch" aria-checked="${part.visible}" data-toggle-part="${esc(part.name)}"></span>
    </label>`).join('');

  $('#panel-body').innerHTML = `
    <div class="panel-section">
      <h3 class="section-title">Personajes</h3>
      <div class="btn-row" style="margin: 0 0 10px">
        <button class="btn primary" id="models-folder">Abrir carpeta...</button>
        <button class="btn ghost" id="models-file">Abrir .glb</button>
      </div>
      <p class="panel-note">También puedes arrastrar la carpeta exportada a la ventana. Se lee en local: nada se sube a ningún servidor.</p>
      <p class="panel-note">${models.length} modelo(s) visibles · ${removed.length} quitado(s) del registro de este navegador.</p>
      <div class="opt-list">${imported}${modelItems || (!imported ? '<p class="panel-note">No hay modelos visibles. Puedes restaurarlos abajo.</p>' : '')}</div>
      ${removed.length ? `
        <h3 class="section-title" style="margin-top:14px">Quitados del registro</h3>
        <div class="opt-list">${removed.map((entry) => `
          <div class="model-removed-row">
            <span class="model-removed-name" title="${esc(entry.name || entry.id)}">${esc(entry.name || entry.id)}</span>
            <div class="btn-row">
              <button class="btn ghost" data-restore-model="${esc(entry.id)}">Restaurar</button>
              <button class="btn ghost" data-forget-model="${esc(entry.id)}" title="Quitar también de esta lista">Eliminar definitivamente</button>
            </div>
          </div>`).join('')}</div>` : ''}
      <p class="panel-note">Quitar o eliminar de la lista no borra archivos. Más detalles en Ayuda (?).</p>
    </div>
    <div class="panel-section">
      <h3 class="section-title">Partes del modelo</h3>
      <p class="panel-note">${mergedParts.length} parte(s) detectada(s) por malla y material.</p>
      <div class="part-list">${partItems || '<p class="panel-note">No se detectaron partes separadas.</p>'}</div>
      <div class="btn-row">
        <button class="btn" id="parts-show-all">Mostrar todo</button>
        <button class="btn ghost" id="parts-hide-all">Ocultar todo</button>
      </div>
    </div>`;

  $$('#panel-body [data-model]').forEach((button) => {
    button.addEventListener('click', () => {
      const next = availableModels().find((entry) => entry.id === button.dataset.model);
      if (!next || next.id === character?.id) return;
      closePanel();
      loadCharacter(next);
    });
  });

  $$('#panel-body [data-remove-model]').forEach((button) => {
    button.addEventListener('click', () => {
      const id = button.dataset.removeModel;
      const entry = id === 'importado' && character?.id === 'importado'
        ? character : models.find((item) => item.id === id);
      if (!entry) return;
      if (!window.confirm(`¿Quitar «${entry.name || entry.id}» de este navegador?\n\nEl archivo del modelo NO se borrará; podrás restaurarlo desde este panel.`)) return;

      if (id !== 'importado') {
        state.removedModels.push(id);
        saveSettings();
      }
      if (character?.id === id) {
        const next = availableModels()[0];
        if (next) loadCharacter(next);
        else clearActiveModel();
      }
      renderModels();
      toast('Modelo quitado del registro; el archivo sigue intacto.');
    });
  });

  $$('#panel-body [data-restore-model]').forEach((button) => {
    button.addEventListener('click', () => {
      state.removedModels = state.removedModels.filter((id) => id !== button.dataset.restoreModel);
      saveSettings();
      renderModels();
      toast('Modelo restaurado en la lista.');
    });
  });

  $$('#panel-body [data-forget-model]').forEach((button) => {
    button.addEventListener('click', () => {
      const id = button.dataset.forgetModel;
      const entry = removed.find((item) => item.id === id);
      if (!entry) return;
      if (!window.confirm(`¿Eliminar «${entry.name || entry.id}» definitivamente del registro de este navegador?\n\nDejará de aparecer en la lista y en «Restaurar». No se borran archivos ni se modifica el manifiesto local.`)) return;
      state.removedModels = state.removedModels.filter((item) => item !== id);
      state.forgottenModels.push(id);
      delete state.partVisibility[id];
      delete state.meshVisibility[id];
      if (state.character === id) state.character = null;
      saveSettings();
      renderModels();
      toast('Modelo eliminado del registro de este navegador.');
    });
  });

  $$('#panel-body [data-toggle-part]').forEach((button) => {
    button.addEventListener('click', () => {
      const partName = button.dataset.togglePart;
      const current = button.getAttribute('aria-checked') === 'true';
      const next = !current;
      button.setAttribute('aria-checked', String(next));
      button.closest('.part-toggle').classList.toggle('off', !next);
      viewer.setPartVisibility(partName, next);

      if (!state.partVisibility[character.id]) state.partVisibility[character.id] = {};
      state.partVisibility[character.id][partName] = next;
      saveSettings();
    });
  });

  const applyAllParts = (visible) => {
    viewer.setAllParts(visible);
    // setAllParts respeta las partes esenciales: reflejamos el estado real en
    // la UI y en los ajustes para no guardar "Body oculto" y perder el modelo.
    const actual = new Map(viewer.getParts().map((part) => [part.name, part.visible]));
    const key = character?.id;
    if (key && !state.partVisibility[key]) state.partVisibility[key] = {};
    $$('#panel-body [data-toggle-part]').forEach((btn) => {
      const name = btn.dataset.togglePart;
      const on = actual.get(name) ?? visible;
      btn.setAttribute('aria-checked', String(on));
      btn.closest('.part-toggle')?.classList.toggle('off', !on);
      if (key) state.partVisibility[key][name] = on;
    });
    saveSettings();
  };

  $('#parts-show-all')?.addEventListener('click', () => applyAllParts(true));
  $('#parts-hide-all')?.addEventListener('click', () => applyAllParts(false));
}

function getPartIcon(name) {
  const lower = name.toLowerCase();
  if (lower.includes('hair')) return '💇';
  if (lower.includes('face') || lower.includes('head')) return '👤';
  if (lower.includes('glass')) return '👓';
  if (lower.includes('body')) return '🧍';
  if (lower.includes('outfit') || lower.includes('cloth')) return '👗';
  if (lower.includes('accessory')) return '💍';
  return '🔧';
}

function renderBackgrounds() {
  const options = [
    ['bg-studio', 'Estudio'],
    ['bg-light', 'Claro'],
    ['bg-jade', 'Jade'],
    ['bg-transparent', 'Transparente'],
  ];

  const bg3d = character?.backgrounds || {};
  const bg3dOptions = Object.entries(bg3d).map(([key, url]) => [`bg-3d-${key}`, `🌐 ${key}`]);

  const allOptions = [...options, ...bg3dOptions];

  $('#panel-body').innerHTML = `
    <p class="panel-note">El fondo no afecta a la captura: el PNG se guarda con transparencia si eliges <em>Transparente</em>.</p>
    <div class="swatch-grid">
      ${allOptions.map(([value, label]) => `
        <button class="swatch ${state.bg === value ? 'is-active' : ''}" data-bg="${value}">
          <span>${label}</span>
        </button>`).join('')}
    </div>
    ${bg3dOptions.length ? `<p class="panel-note" style="margin-top:12px">Fondos 3D cargados desde el manifiesto del personaje.</p>` : ''}`;

  $$('#panel-body [data-bg]').forEach((button) => {
    button.addEventListener('click', () => {
      state.bg = button.dataset.bg;
      viewer.applyBackground(state.bg);
      saveSettings();
      renderBackgrounds();
    });
  });
}

function renderVoices() {
  const voices = character?.voices || [];
  if (!voices.length) {
    $('#panel-body').innerHTML = `
      <p class="panel-note">Sin voces asignadas. Añade archivos de audio al manifiesto:
      <code>"voices": [{ "name": "Saludo", "file": "assets/chars/id/audio/saludo.ogg", "language": "es" }]</code></p>`;
    return;
  }

  const shown = voices.map((voice, index) => ({ voice, index }))
    .filter(({ voice }) => matchesPanelSearch('voices', voice.name, voice.language, voice.file));
  const items = shown.map(({ voice, index }) => `
    <button class="opt ${audioName === voice.name ? 'is-active' : ''}" data-voice="${index}">
      <span class="opt-mark"></span>
      <span class="opt-main">
        <span class="opt-name">${esc(voice.name)}</span>
        <span class="opt-sub">${esc(voice.language || 'audio')}</span>
      </span>
    </button>`).join('');

  $('#panel-body').innerHTML = `
    <p class="panel-note">${shown.length} de ${voices.length} voces · reproducción local.</p>
    ${panelSearchField('voices', 'Buscar voces, idioma o archivo…')}
    <div class="opt-list">${items || '<p class="panel-note">No hay voces que coincidan.</p>'}</div>
    <div class="btn-row"><button class="btn ghost" id="voice-stop">Detener</button></div>`;

  $$('#panel-body [data-voice]').forEach((button) => {
    button.addEventListener('click', () => {
      const voice = voices[Number(button.dataset.voice)];
      playAudio(voice);
      renderVoices();
    });
  });
  bindPanelSearch('voices', renderVoices);
  $('#voice-stop')?.addEventListener('click', () => {
    stopAudio();
    renderVoices();
  });
}

function playAudio(voice) {
  stopAudio();
  audio = new Audio(voice.file);
  audioName = voice.name;
  audio.play().catch(() => toast('No se pudo reproducir el audio'));
  audio.addEventListener('ended', () => {
    audioName = null;
    if (isPanelOpen('voices')) renderVoices();
  });
}

function stopAudio() {
  if (audio) {
    audio.pause();
    audio.src = '';
    audio = null;
  }
  audioName = null;
}

function renderExpressions(info) {
  const names = info?.expressions || [...viewer.expressions.keys()];
  if (!names.length) {
    $('#panel-body').innerHTML = `
      <p class="panel-note">Este modelo no trae <em>morph targets</em> faciales. FModel puede exportarlos si activas <em>Auto-Export Morph Targets</em>; si el personaje usa huesos de cara en lugar de blendshapes, no aparecerán aquí.</p>`;
    return;
  }

  const active = viewer.expression;
  const shown = names.filter((name) => matchesPanelSearch('expressions', name, prettyName(name)));
  const items = shown.map((name) => `
    <button class="opt ${active === name ? 'is-active' : ''}" data-expression="${esc(name)}">
      <span class="opt-mark"></span>
      <span class="opt-main"><span class="opt-name">${esc(prettyName(name))}</span></span>
    </button>`).join('');

  $('#panel-body').innerHTML = `
    <p class="panel-note">${shown.length} de ${names.length} expresiones.</p>
    ${panelSearchField('expressions', 'Buscar expresiones…')}
    <div class="opt-list">
      <button class="opt ${!active ? 'is-active' : ''}" data-expression="">
        <span class="opt-mark"></span>
        <span class="opt-main"><span class="opt-name">Ninguna</span></span>
      </button>
      ${items}
      ${!shown.length ? '<p class="panel-note">No hay expresiones que coincidan.</p>' : ''}
    </div>
    <div class="panel-section">
      <h3 class="section-title">Mezclar expresiones</h3>
      <p class="panel-note">Ajusta cada expresión de 0 a 100 %; puedes combinar varias a la vez.</p>
      ${shown.map((name) => `
        <label class="field">
          <span title="${esc(name)}">${esc(prettyName(name))}</span>
          <input type="range" min="0" max="100" step="1" value="${Math.round(viewer.getExpressionWeight(name) * 100)}" data-expression-weight="${esc(name)}" aria-label="Intensidad de ${esc(prettyName(name))}" style="width:100px;" />
          <output>${Math.round(viewer.getExpressionWeight(name) * 100)} %</output>
        </label>`).join('')}
    </div>`;

  $$('#panel-body [data-expression]').forEach((button) => {
    button.addEventListener('click', () => {
      viewer.setExpression(button.dataset.expression || null);
      renderExpressions();
    });
  });
  bindPanelSearch('expressions', renderExpressions);
  $$('#panel-body [data-expression-weight]').forEach((slider) => {
    slider.addEventListener('input', () => {
      viewer.setExpressionWeight(slider.dataset.expressionWeight, Number(slider.value) / 100);
      slider.nextElementSibling.textContent = `${slider.value} %`;
      $$('#panel-body [data-expression]').forEach((button) => button.classList.toggle('is-active', false));
    });
  });
}

function renderDisplay() {
  $('#panel-body').innerHTML = `
    <div class="panel-section">
      <h3 class="section-title">Vista</h3>
      <div class="field">
        <span>Cámara ortográfica</span>
        <button class="switch" role="switch" aria-checked="${state.ortho}" data-toggle="ortho" aria-label="Cámara ortográfica"></button>
      </div>
      <div class="field">
        <span>Sombras</span>
        <button class="switch" role="switch" aria-checked="${state.shadows}" data-toggle="shadows" aria-label="Sombras"></button>
      </div>
      <div class="field">
        <span>Rejilla</span>
        <button class="switch" role="switch" aria-checked="${state.grid}" data-toggle="grid" aria-label="Rejilla"></button>
      </div>
      <div class="field">
        <span>Luz de contorno</span>
        <button class="switch" role="switch" aria-checked="${state.rim}" data-toggle="rim" aria-label="Luz de contorno"></button>
      </div>
      <div class="field">
        <span>Giro automático</span>
        <button class="switch" role="switch" aria-checked="${state.autoRotate}" data-toggle="autoRotate" aria-label="Giro automático"></button>
      </div>

      <div class="slider-field">
        <div class="slider-head"><span>Exposición</span><output id="exposure-out">${state.exposure.toFixed(2)}</output></div>
        <input id="exposure" type="range" min="0.4" max="2" step="0.05" value="${state.exposure}" />
      </div>
      <div class="slider-field">
        <div class="slider-head"><span>Campo de visión</span><output id="fov-out">${Math.round(state.fov)}°</output></div>
        <input id="fov" type="range" min="18" max="65" step="1" value="${state.fov}" />
      </div>
      <div class="slider-field">
        <div class="slider-head"><span>Transparencia lentes</span><output id="glass-out">${(state.glassOpacity * 100).toFixed(0)}%</output></div>
        <input id="glass-opacity" type="range" min="0" max="100" step="5" value="${state.glassOpacity * 100}" />
      </div>
    </div>

    <div class="panel-section">
      <h3 class="section-title">Física</h3>
      <div class="field">
        <span>Física secundaria (pelo, falda, cintas)</span>
        <button class="switch" role="switch" aria-checked="${state.physics}" data-toggle="physics" aria-label="Física secundaria"></button>
      </div>
      <div class="slider-field">
        <div class="slider-head"><span>Intensidad</span><output id="physics-strength-out">${state.physicsStrength.toFixed(2)}</output></div>
        <input id="physics-strength" type="range" min="0" max="2" step="0.05" value="${state.physicsStrength}" />
      </div>
      <div class="field">
        <span>Colisiones (cuerpo y suelo)</span>
        <button class="switch" role="switch" aria-checked="${state.physicsCollide}" data-toggle="physicsCollide" aria-label="Colisiones de la física"></button>
      </div>
      <p class="panel-note">La inercia se aplica sobre la animación ya incluida en el GLB. Las colisiones evitan que el pelo y la falda atraviesen el torso y el suelo.</p>
    </div>

    <div class="panel-section">
      <h3 class="section-title">Color</h3>
      <div class="slider-field">
        <div class="slider-head"><span>Saturación</span><output id="saturation-out">${state.saturation.toFixed(2)}</output></div>
        <input id="saturation" type="range" min="0" max="2" step="0.05" value="${state.saturation}" />
      </div>
      <div class="slider-field">
        <div class="slider-head"><span>Contraste</span><output id="contrast-out">${state.contrast.toFixed(2)}</output></div>
        <input id="contrast" type="range" min="0.8" max="1.4" step="0.02" value="${state.contrast}" />
      </div>
      <p class="panel-note">El pase final recupera el color que el tone mapping filmico apaga. Sube la saturación si lo ves lavado.</p>
    </div>

    <div class="panel-section">
      <h3 class="section-title">Modo de render</h3>
      <div class="field">
        <span>Modo</span>
        <select id="shader-mode" style="flex:1; padding:6px 8px; border-radius:8px; border:1px solid var(--line); background:var(--panel); color:var(--ink); font-size:12px;">
          <option value="post" ${viewer.shaderMode === 'post' ? 'selected' : ''}>Post-proceso (Sobel + Bloom)</option>
          <option value="warfarin" ${viewer.shaderMode === 'warfarin' ? 'selected' : ''}>Entintado (luz de borde + contorno)</option>
          <option value="wuwa" ${viewer.shaderMode === 'wuwa' ? 'selected' : ''}>WuWa · contorno aproximado (Zhezhi)</option>
          <option value="flat-wuwa" ${viewer.shaderMode === 'flat-wuwa' ? 'selected' : ''}>Plano + WuWa · prueba</option>
          <option value="encore" ${viewer.shaderMode === 'encore' ? 'selected' : ''}>Encore · experimental</option>
        </select>
      </div>
      <div class="slider-field">
        <div class="slider-head"><span>Luz de borde</span><output id="warfarin-rim-out">${state.warfarinRim.toFixed(2)}</output></div>
        <input id="warfarin-rim" type="range" min="0" max="2" step="0.05" value="${state.warfarinRim}" />
      </div>
      <p class="panel-note"><strong>Post-proceso:</strong> Sobel, bloom, viñeteo y OutlinePass. <strong>Entintado:</strong> luz de borde y contorno tipo anime. <strong>WuWa:</strong> contorno aproximado por pieza. <strong>Plano + WuWa:</strong> prueba con los colores sin luces de Plano y el contorno de Zhezhi; no modifica el estilo Plano de Referencia. <strong>Encore:</strong> referencia visual experimental con contorno e iluminación propios; conserva nuestros clips y permite morphs animados cuando el clip los trae.</p>
    </div>

    <div class="panel-section">
      <h3 class="section-title">Post-proceso</h3>
      <div class="field">
        <span>Bloom</span>
        <button class="switch" role="switch" aria-checked="${state.bloom}" data-toggle="bloom" aria-label="Bloom"></button>
      </div>
      <div class="slider-field">
        <div class="slider-head"><span>Bloom fuerza</span><output id="bloom-out">${state.bloomStrength.toFixed(2)}</output></div>
        <input id="bloom-strength" type="range" min="0" max="3" step="0.1" value="${state.bloomStrength}" ${state.bloom ? '' : 'disabled'} />
      </div>
      <div class="slider-field">
        <div class="slider-head"><span>Bloom radio</span><output id="bloom-radius-out">${state.bloomRadius.toFixed(2)}</output></div>
        <input id="bloom-radius" type="range" min="0" max="2" step="0.05" value="${state.bloomRadius}" />
      </div>
      <div class="slider-field">
        <div class="slider-head"><span>Bloom umbral</span><output id="bloom-thr-out">${state.bloomThreshold.toFixed(2)}</output></div>
        <input id="bloom-threshold" type="range" min="0" max="2" step="0.05" value="${state.bloomThreshold}" />
      </div>

      <div class="field">
        <span>Viñeteo</span>
        <button class="switch" role="switch" aria-checked="${state.vignette}" data-toggle="vignette" aria-label="Viñeteo"></button>
      </div>
      <div class="slider-field">
        <div class="slider-head"><span>Viñeteo intensidad</span><output id="vignette-out">${state.vignetteAmount.toFixed(2)}</output></div>
        <input id="vignette-amount" type="range" min="0" max="3" step="0.05" value="${state.vignetteAmount}" />
      </div>

      <div class="field">
        <span>Outline (silhouette)</span>
        <button class="switch" role="switch" aria-checked="${state.outline}" data-toggle="outline" aria-label="Outline"></button>
      </div>
      <div class="slider-field">
        <div class="slider-head"><span>Outline fuerza</span><output id="outline-str-out">${state.outlineStrength.toFixed(1)}</output></div>
        <input id="outline-strength" type="range" min="0" max="10" step="0.1" value="${state.outlineStrength}" />
      </div>
      <div class="slider-field">
        <div class="slider-head"><span>Outline grosor</span><output id="outline-thick-out">${state.outlineThickness.toFixed(2)}</output></div>
        <input id="outline-thickness" type="range" min="0" max="5" step="0.05" value="${state.outlineThickness}" />
      </div>
      <div class="slider-field">
        <div class="slider-head"><span>Outline glow</span><output id="outline-glow-out">${state.outlineGlow.toFixed(1)}</output></div>
        <input id="outline-glow" type="range" min="0" max="5" step="0.1" value="${state.outlineGlow}" />
      </div>
      <div class="field">
        <span>Outline color</span>
        <input id="outline-color" type="color" value="${state.outlineColor}" />
      </div>

      <div class="field">
        <span>Sobel outline (bordes internos)</span>
        <button class="switch" role="switch" aria-checked="${state.sobelOutline}" data-toggle="sobelOutline" aria-label="Sobel outline"></button>
      </div>
      <div class="slider-field">
        <div class="slider-head"><span>Sobel fuerza</span><output id="sobel-str-out">${state.sobelStrength.toFixed(1)}</output></div>
        <input id="sobel-strength" type="range" min="0" max="10" step="0.1" value="${state.sobelStrength}" />
      </div>
      <div class="slider-field">
        <div class="slider-head"><span>Sobel grosor</span><output id="sobel-thick-out">${state.sobelThickness.toFixed(2)}</output></div>
        <input id="sobel-thickness" type="range" min="0" max="5" step="0.05" value="${state.sobelThickness}" />
      </div>
      <div class="slider-field">
        <div class="slider-head"><span>Sobel glow</span><output id="sobel-glow-out">${state.sobelGlow.toFixed(1)}</output></div>
        <input id="sobel-glow" type="range" min="0" max="5" step="0.1" value="${state.sobelGlow}" />
      </div>
      <div class="slider-field">
        <div class="slider-head"><span>Umbral normales</span><output id="sobel-norm-out">${state.sobelNormalThresh.toFixed(2)}</output></div>
        <input id="sobel-normal-thresh" type="range" min="0" max="1" step="0.01" value="${state.sobelNormalThresh}" />
      </div>
      <div class="slider-field">
        <div class="slider-head"><span>Umbral profundidad</span><output id="sobel-depth-out">${state.sobelDepthThresh.toFixed(3)}</output></div>
        <input id="sobel-depth-thresh" type="range" min="0" max="0.5" step="0.005" value="${state.sobelDepthThresh}" />
      </div>
      <div class="field">
        <span>Usar normales</span>
        <button class="switch" role="switch" aria-checked="${state.sobelUseNormal}" data-toggle="sobelUseNormal" aria-label="Usar normales"></button>
      </div>
      <div class="field">
        <span>Usar profundidad</span>
        <button class="switch" role="switch" aria-checked="${state.sobelUseDepth}" data-toggle="sobelUseDepth" aria-label="Usar profundidad"></button>
      </div>
      <div class="field">
        <span>Sobel color</span>
        <input id="sobel-color" type="color" value="${state.sobelColor}" />
      </div>
    </div>

    <div class="btn-row">
      <button class="btn" id="display-shot">Captura PNG</button>
      <button class="btn ghost" id="display-full">Pantalla completa</button>
    </div>`;

  $$('#panel-body [data-toggle]').forEach((button) => {
    button.addEventListener('click', () => {
      const key = button.dataset.toggle;
      state[key] = !state[key];
      button.setAttribute('aria-checked', String(state[key]));
      if (key === 'ortho') viewer.setProjection(state.ortho ? 'ortho' : 'persp');
      if (key === 'shadows') viewer.applyShadows(state.shadows);
      if (key === 'grid') viewer.applyGrid(state.grid);
      if (key === 'rim') viewer.setRim(state.rim);
      if (key === 'autoRotate') viewer.setAutoRotate(state.autoRotate);
      if (key === 'vignette') viewer.setVignette(state.vignette);
      if (key === 'outline') viewer.setOutline(state.outline);
      if (key === 'sobelOutline') viewer.setSobelOutline(state.sobelOutline);
      if (key === 'sobelUseNormal') viewer.setSobelUseNormal(state.sobelUseNormal);
      if (key === 'sobelUseDepth') viewer.setSobelUseDepth(state.sobelUseDepth);
      if (key === 'bloom') {
        // No se pierde la fuerza guardada al apagar: solo se manda 0 al pase.
        viewer.setBloom(state.bloom ? state.bloomStrength : 0, state.bloomRadius, state.bloomThreshold);
        const slider = $('#bloom-strength');
        if (slider) slider.disabled = !state.bloom;
      }
      if (key === 'physics') viewer.setSecondaryMotion(state.physics, state.physicsStrength, state.physicsCollide);
      if (key === 'physicsCollide') viewer.setSecondaryMotion(state.physics, state.physicsStrength, state.physicsCollide);
      saveSettings();
    });
  });

  $('#outline-color')?.addEventListener('input', (e) => {
    state.outlineColor = e.target.value;
    viewer.setOutlineColor(state.outlineColor);
    saveSettings();
  });
  $('#sobel-color')?.addEventListener('input', (e) => {
    state.sobelColor = e.target.value;
    viewer.setSobelColor(state.sobelColor);
    saveSettings();
  });

  // Algunos sliders no se llaman igual que su <output> (glass-opacity →
  // glass-out, bloom-strength → bloom-out…). Sin este mapa, el número del panel
  // se quedaba congelado al arrastrar.
  const SLIDER_OUTPUTS = {
    'glass-opacity': 'glass-out',
    'bloom-strength': 'bloom-out',
    'bloom-threshold': 'bloom-thr-out',
    'vignette-amount': 'vignette-out',
    'outline-strength': 'outline-str-out',
    'outline-thickness': 'outline-thick-out',
    'sobel-strength': 'sobel-str-out',
    'sobel-thickness': 'sobel-thick-out',
    'sobel-normal-thresh': 'sobel-norm-out',
    'sobel-depth-thresh': 'sobel-depth-out',
  };

  const bindSlider = (id, stateKey, viewerFn, formatFn) => {
    const el = $(`#${id}`);
    el?.addEventListener('input', () => {
      state[stateKey] = Number(el.value);
      viewerFn(state[stateKey]);
      const out = document.getElementById(SLIDER_OUTPUTS[id] || `${id}-out`);
      if (out) out.textContent = formatFn ? formatFn(state[stateKey]) : state[stateKey];
      saveSettings();
    });
  };

  bindSlider('exposure', 'exposure', v => viewer.setExposure(v), v => v.toFixed(2));
  bindSlider('saturation', 'saturation', v => viewer.setSaturation(v), v => v.toFixed(2));
  bindSlider('contrast', 'contrast', v => viewer.setContrast(v), v => v.toFixed(2));
  bindSlider('fov', 'fov', v => viewer.setFov(v), v => `${Math.round(v)}°`);

  // La opacidad de lentes se guarda en 0..1 pero el slider trabaja en 0..100.
  const glassSlider = $('#glass-opacity');
  glassSlider?.addEventListener('input', () => {
    const pct = Number(glassSlider.value);
    state.glassOpacity = pct / 100;
    viewer.setGlassOpacity(state.glassOpacity);
    const out = $('#glass-out');
    if (out) out.textContent = `${Math.round(pct)}%`;
    saveSettings();
  });

  const updateBloom = () => viewer.setBloom(
    state.bloom ? state.bloomStrength : 0,
    state.bloomRadius,
    state.bloomThreshold,
  );
  bindSlider('bloom-strength', 'bloomStrength', (v) => {
    if (v > 0 && !state.bloom) {
      state.bloom = true;
      $('[data-toggle="bloom"]')?.setAttribute('aria-checked', 'true');
      const slider = $('#bloom-strength');
      if (slider) slider.disabled = false;
    }
    updateBloom();
  }, v => v.toFixed(2));
  bindSlider('bloom-radius', 'bloomRadius', updateBloom, v => v.toFixed(2));
  bindSlider('bloom-threshold', 'bloomThreshold', updateBloom, v => v.toFixed(2));

  bindSlider('vignette-amount', 'vignetteAmount', v => viewer.setVignetteAmount(v), v => v.toFixed(2));

  bindSlider('outline-strength', 'outlineStrength', v => viewer.setOutlineStrength(v), v => v.toFixed(1));
  bindSlider('outline-thickness', 'outlineThickness', v => viewer.setOutlineThickness(v), v => v.toFixed(2));
  bindSlider('outline-glow', 'outlineGlow', v => viewer.setOutlineGlow(v), v => v.toFixed(1));

  bindSlider('sobel-strength', 'sobelStrength', v => viewer.setSobelStrength(v), v => v.toFixed(1));
  bindSlider('sobel-thickness', 'sobelThickness', v => viewer.setSobelThickness(v), v => v.toFixed(2));
  bindSlider('sobel-glow', 'sobelGlow', v => viewer.setSobelGlow(v), v => v.toFixed(1));
  bindSlider('sobel-normal-thresh', 'sobelNormalThresh', v => viewer.setSobelNormalThreshold(v), v => v.toFixed(2));
  bindSlider('sobel-depth-thresh', 'sobelDepthThresh', v => viewer.setSobelDepthThreshold(v), v => v.toFixed(3));
  bindSlider('warfarin-rim', 'warfarinRim', v => viewer.setWarfarinRim(v), v => v.toFixed(2));
  bindSlider('physics-strength', 'physicsStrength', v => viewer.setSecondaryMotion(state.physics, v, state.physicsCollide), v => v.toFixed(2));

  $('#shader-mode')?.addEventListener('change', (e) => {
    state.shaderMode = ['warfarin', 'wuwa', 'flat-wuwa', 'encore'].includes(e.target.value) ? e.target.value : 'post';
    viewer.setShaderMode(state.shaderMode);
    saveSettings();
  });

  $('#display-shot')?.addEventListener('click', takeScreenshot);
  $('#display-full')?.addEventListener('click', toggleFullscreen);
}

function boneLabel(name) {
  const label = String(name || '')
    .replace(/^Bip001_?/i, '')
    .replace(/^Bone_/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .trim();
  return label || String(name || '');
}

// Refresca los campos Rot/Pos del panel Referencia mientras se arrastra una
// articulación, sin volver a construir el panel (eso cortaría el arrastre).
function syncPoseTransformInputs(boneName) {
  if (!boneName || !viewer.posing) return;
  const rot = viewer.getPoseBoneRotation?.(boneName);
  const pos = viewer.getPoseBonePosition?.(boneName);
  const fields = [
    ['rot-x', rot?.x, 1],
    ['rot-y', rot?.y, 1],
    ['rot-z', rot?.z, 1],
    ['pos-x', pos?.x, 3],
    ['pos-y', pos?.y, 3],
    ['pos-z', pos?.z, 3],
  ];
  for (const [id, value, digits] of fields) {
    if (!Number.isFinite(value)) continue;
    const input = document.getElementById(id);
    if (!input || document.activeElement === input) continue;
    input.value = Number(value).toFixed(digits);
  }
}

function renderReference() {
  const styles = [
    ['normal', 'Normal', 'render del visor'],
    ['flat', 'Plano', 'color base sin luces'],
    ['silhouette', 'Silueta', 'figura en negro'],
    ['lines', 'Línea', 'blanco y negro'],
  ];
  const backgrounds = [
    ['transparent', 'Transparente'],
    ['white', 'Blanco'],
    ['gray', 'Gris'],
    ['dark', 'Estudio'],
  ];
  const info = viewer.poseInfo();

  $('#panel-body').innerHTML = `
    <p class="panel-note">Para calcar: elige un estilo, congela la pose y captura con <kbd>P</kbd>.</p>

    <div class="panel-section">
      <h3 class="section-title">Estilo de dibujo</h3>
      <div class="opt-list">
        ${styles.map(([value, label, hint]) => `
          <button class="opt ${state.referenceStyle === value ? 'is-active' : ''}" data-ref-style="${value}">
            <span class="opt-mark"></span>
            <span class="opt-main">
              <span class="opt-name">${label}</span>
              <span class="opt-sub">${hint}</span>
            </span>
          </button>`).join('')}
      </div>
      ${state.referenceStyle === 'lines' ? `
        <label class="field" style="margin-top:10px">
          <span>Cara blanca con contorno</span>
          <input type="checkbox" id="ref-face-outline" ${state.referenceFaceOutline ? 'checked' : ''} />
        </label>
        <p class="panel-note">Desactivado conserva la cara y los ojos en gris; activado deja la cara blanca con contorno y convierte el iris a blanco y negro. Los ojos usan el mismo borde del cuerpo; las lentes siguen transparentes.</p>
      ` : ''}
    </div>

    <div class="panel-section">
      <h3 class="section-title">Fondo</h3>
      <div class="swatch-grid">
        ${backgrounds.map(([value, label]) => `
          <button class="swatch ${state.referenceBg === value ? 'is-active' : ''}" data-ref-bg="${value}">
            <span>${label}</span>
          </button>`).join('')}
      </div>
    </div>

    <div class="panel-section">
      <h3 class="section-title">Pose manual</h3>
      <div class="field">
        <span>Posar con el ratón</span>
        <button class="switch" id="pose-toggle" role="switch" aria-checked="${info.posing}" aria-label="Posar con el ratón"></button>
      </div>
      <p class="panel-note">Clic en un punto del cuerpo y arrastra para girar esa articulación. Seleccionada: <strong id="pose-selected">${info.selected ? boneLabel(info.selected) : 'ninguno'}</strong> · ${info.bones} articulaciones.</p>
      <label class="field">
        <span>Movimiento con límites</span>
        <input type="checkbox" id="pose-limits" ${viewer.poseLimits ? 'checked' : ''} />
      </label>
      <p class="panel-note">Activo: manos y pies usan IK; pelvis/raíz y huesos de cara se pueden trasladar directamente. Desactívalo para editar libremente todo el rig.</p>
      <p class="panel-note">Puntos visibles por grupo (los adicionales solo incluyen huesos que deforman la malla):</p>
      ${[
        ['main', 'Cuerpo principal'],
        ['fingers', 'Dedos'],
        ['hair', 'Pelo'],
        ['clothes', 'Ropa y falda'],
        ['face', 'Cara y ojos'],
        ['other', 'Otros'],
      ].filter(([key]) => info.groups[key] > 0 || key === 'main').map(([key, label]) => `
        <label class="field">
          <span>${label} (${info.groups[key]})</span>
          <input type="checkbox" data-pose-bone-group="${key}" ${viewer.poseBoneGroups.has(key) ? 'checked' : ''} ${!info.posing ? 'disabled' : ''} />
        </label>`).join('')}
      <div class="btn-row">
        <button class="btn ghost" id="pose-reset">Reiniciar pose</button>
      </div>
    </div>

    <div class="panel-section">
      <h3 class="section-title">Partes del modelo</h3>
      <p class="panel-note">Oculta/muestra partes (lentes, cabello, accesorios, etc.) para posar mejor.</p>
      <div class="part-list" id="ref-part-list"></div>
      <div class="btn-row">
        <button class="btn" id="ref-parts-show-all">Mostrar todo</button>
        <button class="btn ghost" id="ref-parts-hide-all">Ocultar todo</button>
        <button class="btn" id="ref-parts-restore-essential" title="Restaurar solo cuerpo, cabeza y cara">🔧 Restaurar esenciales</button>
      </div>
    </div>

    <div class="panel-section">
      <h3 class="section-title">Mallas individuales</h3>
      <p class="panel-note">Oculta cada pieza del modelo por separado. Se combina con las partes y se guarda por personaje.</p>
      <div class="part-list" id="ref-mesh-list"></div>
      <div class="btn-row">
        <button class="btn" id="ref-meshes-show-all">Mostrar todas</button>
      </div>
    </div>

    <div class="panel-section">
      <h3 class="section-title">Materiales (texturas)</h3>
      <p class="panel-note">Controla visibilidad y opacidad por material/textura individual.</p>
      <div class="part-list" id="ref-material-list"></div>
      <div class="btn-row">
        <button class="btn" id="ref-mats-show-all">Mostrar todo</button>
        <button class="btn ghost" id="ref-mats-hide-all">Ocultar todo</button>
      </div>
    </div>

    ${info.posing && info.selected ? (() => {
      const rot = viewer.getPoseBoneRotation ? viewer.getPoseBoneRotation(info.selected) : { x: 0, y: 0, z: 0 };
      const pos = viewer.getPoseBonePosition ? viewer.getPoseBonePosition(info.selected) : { x: 0, y: 0, z: 0 };
      const chains = viewer.getIKChains ? viewer.getIKChains() : {};
      const isIKTip = Object.values(chains).some(c => c.tip === info.selected);
      const isIKRoot = Object.values(chains).some(c => c.root === info.selected);
      const isIKMid = Object.values(chains).some(c => c.mid === info.selected);
      const ikChain = isIKTip ? Object.keys(chains).find(k => chains[k].tip === info.selected) : null;
      const positionLocked = viewer.poseLimits && !viewer.isPoseRoot(viewer.poseSelected?.userData?.bone)
        && !viewer.poseBones.some((entry) => entry.bone.name === info.selected && entry.group === 'face');
      return `
    <div class="panel-section">
      <h3 class="section-title">Transform: ${boneLabel(info.selected)}</h3>
       <p class="panel-note">Relativo a la pose base. <strong>Rot</strong> = grados (Y-X-Z). <strong>Pos</strong> = metros${positionLocked ? ' (bloqueada: usa las flechas IK en manos/pies)' : ''}.</p>

      <div class="field"><span>Rot X</span><input type="number" id="rot-x" value="${rot.x}" step="0.1" min="-180" max="180" style="width:80px; padding:4px 8px; border-radius:6px; border:1px solid var(--line); background:var(--panel); color:var(--ink); font-size:12px;" /></div>
      <div class="field"><span>Rot Y</span><input type="number" id="rot-y" value="${rot.y}" step="0.1" min="-180" max="180" style="width:80px; padding:4px 8px; border-radius:6px; border:1px solid var(--line); background:var(--panel); color:var(--ink); font-size:12px;" /></div>
      <div class="field"><span>Rot Z</span><input type="number" id="rot-z" value="${rot.z}" step="0.1" min="-180" max="180" style="width:80px; padding:4px 8px; border-radius:6px; border:1px solid var(--line); background:var(--panel); color:var(--ink); font-size:12px;" /></div>

       <div class="field"><span>Pos X</span><input type="number" id="pos-x" value="${pos.x}" step="0.001" min="-2" max="2" ${positionLocked ? 'disabled' : ''} style="width:80px; padding:4px 8px; border-radius:6px; border:1px solid var(--line); background:var(--panel); color:var(--ink); font-size:12px;" /></div>
       <div class="field"><span>Pos Y</span><input type="number" id="pos-y" value="${pos.y}" step="0.001" min="-2" max="2" ${positionLocked ? 'disabled' : ''} style="width:80px; padding:4px 8px; border-radius:6px; border:1px solid var(--line); background:var(--panel); color:var(--ink); font-size:12px;" /></div>
       <div class="field"><span>Pos Z</span><input type="number" id="pos-z" value="${pos.z}" step="0.001" min="-2" max="2" ${positionLocked ? 'disabled' : ''} style="width:80px; padding:4px 8px; border-radius:6px; border:1px solid var(--line); background:var(--panel); color:var(--ink); font-size:12px;" /></div>

      <div class="btn-row">
        <button class="btn ghost" id="rot-apply">Aplicar Rot</button>
          <button class="btn ghost" id="pos-apply" ${positionLocked ? 'disabled' : ''}>Aplicar Pos</button>
        <button class="btn ghost" id="transform-zero">Cero Todo</button>
        <button class="btn ghost" id="pose-mirror" title="Espejar pose L ↔ R (auto según selección)">⇄ Espejo</button>
      </div>

      <div class="panel-note" style="margin-top:8px;"><strong>Atajos:</strong> ↑/↓ = ±0.1°/0.001m | Shift+↑/↓ = ±5°/0.01m | Ctrl+↑/↓ = ±15°/0.05m</div>

      <div class="btn-row" style="margin-top:4px;">
        <button class="btn ghost" id="rot-x-plus1" title="Rot X +1°">X+1°</button>
        <button class="btn ghost" id="rot-x-minus1" title="Rot X -1°">X-1°</button>
        <button class="btn ghost" id="rot-y-plus1" title="Rot Y +1°">Y+1°</button>
        <button class="btn ghost" id="rot-y-minus1" title="Rot Y -1°">Y-1°</button>
        <button class="btn ghost" id="rot-z-plus1" title="Rot Z +1°">Z+1°</button>
        <button class="btn ghost" id="rot-z-minus1" title="Rot Z -1°">Z-1°</button>
      </div>
      <div class="btn-row" style="margin-top:2px;">
        <button class="btn ghost" id="rot-x-plus5" title="Rot X +5°">X+5°</button>
        <button class="btn ghost" id="rot-x-minus5" title="Rot X -5°">X-5°</button>
        <button class="btn ghost" id="rot-y-plus5" title="Rot Y +5°">Y+5°</button>
        <button class="btn ghost" id="rot-y-minus5" title="Rot Y -5°">Y-5°</button>
        <button class="btn ghost" id="rot-z-plus5" title="Rot Z +5°">Z+5°</button>
        <button class="btn ghost" id="rot-z-minus5" title="Rot Z -5°">Z-5°</button>
      </div>
      <div class="btn-row" style="margin-top:2px;">
        <button class="btn ghost" id="rot-x-plus15" title="Rot X +15°">X+15°</button>
        <button class="btn ghost" id="rot-x-minus15" title="Rot X -15°">X-15°</button>
        <button class="btn ghost" id="rot-y-plus15" title="Rot Y +15°">Y+15°</button>
        <button class="btn ghost" id="rot-y-minus15" title="Rot Y -15°">Y-15°</button>
        <button class="btn ghost" id="rot-z-plus15" title="Rot Z +15°">Z+15°</button>
        <button class="btn ghost" id="rot-z-minus15" title="Rot Z -15°">Z-15°</button>
      </div>
      <div class="btn-row" style="margin-top:2px;">
        <button class="btn ghost" id="rot-x-plus45" title="Rot X +45°">X+45°</button>
        <button class="btn ghost" id="rot-x-minus45" title="Rot X -45°">X-45°</button>
        <button class="btn ghost" id="rot-y-plus45" title="Rot Y +45°">Y+45°</button>
        <button class="btn ghost" id="rot-y-minus45" title="Rot Y -45°">Y-45°</button>
        <button class="btn ghost" id="rot-z-plus45" title="Rot Z +45°">Z+45°</button>
        <button class="btn ghost" id="rot-z-minus45" title="Rot Z -45°">Z-45°</button>
      </div>
      <div class="btn-row" style="margin-top:2px;">
        <button class="btn ghost" id="rot-x-plus90" title="Rot X +90°">X+90°</button>
        <button class="btn ghost" id="rot-x-minus90" title="Rot X -90°">X-90°</button>
        <button class="btn ghost" id="rot-y-plus90" title="Rot Y +90°">Y+90°</button>
        <button class="btn ghost" id="rot-y-minus90" title="Rot Y -90°">Y-90°</button>
        <button class="btn ghost" id="rot-z-plus90" title="Rot Z +90°">Z+90°</button>
        <button class="btn ghost" id="rot-z-minus90" title="Rot Z -90°">Z-90°</button>
      </div>

      ${ikChain ? `
      <div class="field" style="margin-top:8px;">
        <span>Modo IK</span>
        <button class="switch" id="ik-toggle" role="switch" aria-checked="${viewer.ikActive === ikChain}" aria-label="Activar IK para esta cadena"></button>
      </div>
      <p class="panel-note">IK activa: arrastra el marcador ${boneLabel(info.selected)} y la cadena (${boneLabel(chains[ikChain].root)} → ${boneLabel(chains[ikChain].mid)} → ${boneLabel(chains[ikChain].tip)}) sigue. Pole = ${boneLabel(chains[ikChain].pole)}.</p>
      ` : ''}
      ${info.posing ? `
      <div class="field" style="margin-top:8px;">
        <span>Gizmo</span>
        <select id="gizmo-mode" style="flex:1; padding:6px 8px; border-radius:8px; border:1px solid var(--line); background:var(--panel); color:var(--ink); font-size:12px;">
          <option value="rotate" ${viewer.poseGizmoMode === 'rotate' ? 'selected' : ''}>Rotar (anillos)</option>
           <option value="translate" ${viewer.poseGizmoMode === 'translate' ? 'selected' : ''} ${viewer.poseLimits && !viewer.canTranslatePoseBone(info.selected) ? 'disabled' : ''}>Mover (flechas${viewer.poseLimits ? ' / IK' : ''})</option>
        </select>
      </div>
      <p class="panel-note"><strong>Mover</strong> = flechas XYZ (traslación). <strong>Rotar</strong> = anillos XYZ (rotación). Clic en el gizmo y arrastra.</p>
      ` : ''}
    </div>`;
    })() : ''}

    <div class="panel-section">
      <h3 class="section-title">Biblioteca de poses</h3>
      <p class="panel-note">Guarda la pose actual (con el FK activado) y recúpérala luego. Se guarda en el navegador y vale para cualquier personaje.</p>
      <div class="field">
        <input type="text" id="pose-name" placeholder="Nombre de la pose (ej. ataque_arriba)" style="flex:1; padding:6px 8px; border-radius:8px; border:1px solid var(--line); background:var(--panel); color:var(--ink); font-size:12px;" />
      </div>
      <div class="btn-row">
        <button class="btn" id="pose-save">Guardar pose</button>
        <button class="btn ghost" id="pose-clear-all" title="Borra todas las poses guardadas">Limpiar biblioteca</button>
      </div>
      <div id="pose-library" class="opt-list" style="margin-top:8px;"></div>
    </div>

    <div class="panel-section">
      <h3 class="section-title">Hoja de vistas</h3>
      <div class="field">
        <span>Número de vistas</span>
        <select id="sheet-views" style="flex:1; padding:6px 8px; border-radius:8px; border:1px solid var(--line); background:var(--panel); color:var(--ink); font-size:12px;">
          <option value="4" ${Number(state.sheetViews) === 4 ? 'selected' : ''}>4 vistas</option>
          <option value="6" ${Number(state.sheetViews) === 6 ? 'selected' : ''}>6 vistas</option>
          <option value="8" ${Number(state.sheetViews) === 8 ? 'selected' : ''}>8 vistas</option>
        </select>
      </div>
      <p class="panel-note">Cuadrícula con la pose actual desde varios ángulos, en un solo PNG.</p>
      <div class="btn-row">
        <button class="btn" id="sheet-download">Descargar hoja</button>
      </div>
    </div>

    <div class="panel-section">
      <h3 class="section-title">Para Clip Studio Paint</h3>
      <p class="panel-note">Exporta la pose actual como GLB estático e impórtalo con <em>Archivo → Importar → Datos 3D</em>. CSP lo abre como capa 3D que puedes girar; pierde animación y huesos.</p>
      <div class="btn-row">
        <button class="btn" id="pose-export">Exportar pose a GLB</button>
      </div>
    </div>

    <div class="panel-section">
      <h3 class="section-title">Importar / Exportar Pose</h3>
      <p class="panel-note">Guarda la pose actual en JSON o cárgala después. También puedes importar poses de otros programas y rigs.</p>
      <div class="btn-row">
        <button class="btn" id="pose-export-json">Exportar JSON</button>
        <button class="btn ghost" id="pose-import-json">Importar JSON</button>
      </div>
      <div class="field" style="margin-top:8px;">
        <span>Pose externa</span>
        <button class="btn ghost" id="pose-import-external" style="flex:1;">Importar GLB / VRMA / BVH</button>
      </div>
      <div class="field">
        <span>Frame / tiempo</span>
        <input id="pose-import-position" type="number" min="0" step="0.01" value="${state.poseImportPosition}" style="width:90px; padding:4px 8px; border-radius:6px; border:1px solid var(--line); background:var(--panel); color:var(--ink); font-size:12px;" />
      </div>
      <p class="panel-note"><strong>Pose externa:</strong> .vrma/.glb/.gltf con animación o .bvh (captura). El campo es el <em>frame</em> para BVH y los <em>segundos</em> para GLB. Se transfieren las rotaciones al rig Bip001 (Mixamo, VRM, Unreal); la traslación de la cadera no se importa.</p>
      <input type="file" id="file-input-pose" accept=".json" style="display:none;" />
      <input type="file" id="file-input-pose-external" accept=".bvh,.glb,.gltf,.vrma" style="display:none;" />
    </div>`;

  $$('#panel-body [data-ref-style]').forEach((button) => {
    button.addEventListener('click', () => {
      state.referenceStyle = button.dataset.refStyle;
      viewer.referenceBg = state.referenceBg;
      viewer.applyReferenceStyle(state.referenceStyle);
      saveSettings();
      renderReference();
    });
  });

  $('#ref-face-outline')?.addEventListener('change', (event) => {
    state.referenceFaceOutline = event.target.checked;
    viewer.setReferenceFaceOutline(state.referenceFaceOutline);
    saveSettings();
  });

  $$('#panel-body [data-ref-bg]').forEach((button) => {
    button.addEventListener('click', () => {
      state.referenceBg = button.dataset.refBg;
      viewer.applyReferenceBackground(state.referenceBg);
      saveSettings();
      renderReference();
    });
  });

  $('#pose-toggle')?.addEventListener('click', () => {
    viewer.setPoseMode(!viewer.posing);
    renderReference();
  });

  $('#pose-limits')?.addEventListener('change', (event) => {
    viewer.setPoseLimits(event.target.checked);
    renderReference();
  });

  $$('#panel-body [data-pose-bone-group]').forEach((input) => {
    input.addEventListener('change', () => {
      viewer.setPoseBoneGroup(input.dataset.poseBoneGroup, input.checked);
      renderReference();
    });
  });

  $('#pose-reset')?.addEventListener('click', () => {
    viewer.resetPose();
    toast('Pose restablecida');
  });

  $('#sheet-views')?.addEventListener('change', (event) => {
    state.sheetViews = Number(event.target.value) || 4;
    saveSettings();
  });

  $('#sheet-download')?.addEventListener('click', async () => {
    if (!character) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    toast('Generando hoja de vistas…', 5000);
    try {
      await viewer.captureViewSheet({
        views: Number(state.sheetViews) || 4,
        bg: state.referenceBg,
        filename: `estudio3d-${character.id}-vistas-${stamp}`,
      });
      toast('Hoja de vistas descargada');
    } catch (error) {
      console.error(error);
      toast('No se pudo generar la hoja de vistas');
    }
  });

  $('#pose-export')?.addEventListener('click', async () => {
    if (!character) return;
    toast('Exportando GLB… puede tardar unos segundos', 8000);
    try {
      const bytes = await viewer.exportPoseGLB(`estudio3d-${character.id}-pose`);
      toast(`GLB exportado (${(bytes / 1048576).toFixed(1)} MB)`);
    } catch (error) {
      console.error(error);
      toast('No se pudo exportar el GLB');
    }
  });

  // Importar / Exportar Pose (JSON)
  $('#pose-export-json')?.addEventListener('click', () => {
    if (!viewer.posing) { toast('Activa "Posar con el ratón" primero'); return; }
    const data = viewer.getPoseData();
    const json = JSON.stringify({ version: 1, timestamp: new Date().toISOString(), character: character?.id, bones: data.length, data }, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pose-${character?.id || 'pose'}-${new Date().toISOString().slice(0,19).replace(/[:.]/g,'-')}.json`;
    a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Pose exportada a JSON');
  });
  $('#pose-import-json')?.addEventListener('click', () => {
    const input = document.getElementById('file-input-pose');
    if (!input) return;
    input.accept = '.json';
    input.value = '';
    input.click();
  });
  $('#file-input-pose')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    if (!file.name.toLowerCase().endsWith('.json')) {
      toast('Para JSON usa un archivo .json');
      return;
    }
    try {
      const poseData = JSON.parse(await file.text());
      if (!Array.isArray(poseData.data)) { toast('JSON inválido: falta el campo "data"'); return; }
      if (!ensurePoseMode()) { toast('Este modelo no tiene huesos posables'); return; }
      viewer.applyPoseData(poseData.data);
      renderReference();
      toast(`Pose importada: ${poseData.data.length} huesos`);
    } catch (error) {
      console.error(error);
      toast('Error al leer el JSON de la pose');
    }
  });

  // Poses de otros programas/rigs: GLB/VRMA (animación) o BVH (captura).
  $('#pose-import-external')?.addEventListener('click', () => {
    const input = document.getElementById('file-input-pose-external');
    if (!input) return;
    input.value = '';
    input.click();
  });
  $('#file-input-pose-external')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    const position = Number($('#pose-import-position')?.value) || 0;
    state.poseImportPosition = Math.max(0, position);
    saveSettings();
    toast('Leyendo pose externa…', 6000);
    try {
      const result = await viewer.importExternalPose(file, {
        frame: Math.max(0, Math.round(position)),
        time: Math.max(0, position),
      });
      renderReference();
      const extra = result.format === 'bvh'
        ? ` · frame ${result.frame}/${Math.max(0, result.frameCount - 1)}`
        : (result.clipCount ? ` · ${result.label} @ ${result.time.toFixed(2)} s` : '');
      toast(`Pose aplicada: ${result.applied} huesos${extra}`, 6000);
    } catch (error) {
      console.error(error);
      toast(error?.message || 'No se pudo importar la pose', 6000);
    }
  });

  // Biblioteca de poses
  const POSE_LIB_KEY = 'wuwa-studio:pose-library:v1';
  function loadPoseLibrary() {
    try { return JSON.parse(localStorage.getItem(POSE_LIB_KEY) || '[]') || []; } catch { return []; }
  }
  function savePoseLibrary(lib) {
    try { localStorage.setItem(POSE_LIB_KEY, JSON.stringify(lib)); } catch {}
  }

  // La pose manual solo existe con el modo posar activo. Importar/cargar una
  // pose sin él no hacía nada (y el toast decía que se había aplicado).
  function ensurePoseMode() {
    if (!viewer.posing) viewer.setPoseMode(true);
    return viewer.posing;
  }
  function renderPoseLibrary() {
    const lib = loadPoseLibrary();
    const el = $('#pose-library');
    if (!el) return;
    if (!lib.length) {
      el.innerHTML = '<p class="panel-note" style="margin:4px 0;">(biblioteca vacía)</p>';
      return;
    }
    el.innerHTML = lib.map((pose, idx) => `
      <div class="opt" style="display:flex; align-items:center; gap:6px;">
        <button class="opt-main" data-pose-load="${idx}" style="display:flex; flex-direction:column; align-items:flex-start; gap:2px; flex:1; min-width:0; background:none; border:0; color:inherit; text-align:left; padding:0; cursor:pointer;">
          <span class="opt-name" style="max-width:100%; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(pose.name)}</span>
          <span class="opt-sub">${Number(pose.bones ?? pose.data?.length ?? 0)} huesos · ${esc(pose.timestamp || '')}</span>
        </button>
        <button class="btn ghost" data-pose-del="${idx}" style="padding:2px 8px; font-size:11px; flex:0 0 auto;" title="Borrar pose" aria-label="Borrar pose ${esc(pose.name)}">🗑</button>
      </div>`).join('');
    $$('#pose-library [data-pose-load]').forEach(btn => {
      btn.addEventListener('click', () => {
        const lib = loadPoseLibrary();
        const pose = lib[Number(btn.dataset.poseLoad)];
        if (!pose) return;
        if (!ensurePoseMode()) { toast('Este modelo no tiene huesos posables'); return; }
        viewer.applyPoseData(pose.data);
        renderReference();
        toast(`Pose cargada: ${pose.name}`);
      });
    });
    $$('#pose-library [data-pose-del]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const lib = loadPoseLibrary();
        lib.splice(Number(btn.dataset.poseDel), 1);
        savePoseLibrary(lib);
        renderPoseLibrary();
      });
    });
  }

  $('#pose-save')?.addEventListener('click', () => {
    const name = $('#pose-name')?.value?.trim();
    if (!name) { toast('Pon un nombre a la pose'); return; }
    if (!viewer.posing) { toast('Activa "Posar con el ratón" primero'); return; }
    const data = viewer.getPoseData();
    const lib = loadPoseLibrary();
    lib.push({
      name,
      bones: data.length,
      timestamp: new Date().toLocaleString('es-ES', { hour12: false }),
      data,
    });
    savePoseLibrary(lib);
    $('#pose-name').value = '';
    renderPoseLibrary();
    toast(`Pose guardada: ${name}`);
  });

  $('#pose-clear-all')?.addEventListener('click', () => {
    if (confirm('¿Borrar TODAS las poses guardadas?')) {
      savePoseLibrary([]);
      renderPoseLibrary();
      toast('Biblioteca limpiada');
    }
  });

  // Transform + IK
  const rotSel = info.selected;
  const chains = viewer.getIKChains ? viewer.getIKChains() : {};
  const isIKTip = rotSel && Object.values(chains).some(c => c.tip === rotSel);
  const ikChain = isIKTip ? Object.keys(chains).find(k => chains[k].tip === rotSel) : null;

  $('#rot-apply')?.addEventListener('click', () => {
    if (!rotSel) return;
    const x = Number($('#rot-x')?.value) || 0;
    const y = Number($('#rot-y')?.value) || 0;
    const z = Number($('#rot-z')?.value) || 0;
    viewer.setPoseBoneRotation(rotSel, x, y, z);
    const r = viewer.getPoseBoneRotation(rotSel);
    $('#rot-x').value = r.x; $('#rot-y').value = r.y; $('#rot-z').value = r.z;
    renderReference();
  });
  $('#pos-apply')?.addEventListener('click', () => {
    if (!rotSel) return;
    const x = Number($('#pos-x')?.value) || 0;
    const y = Number($('#pos-y')?.value) || 0;
    const z = Number($('#pos-z')?.value) || 0;
    viewer.setPoseBonePosition(rotSel, x, y, z);
    const p = viewer.getPoseBonePosition(rotSel);
    $('#pos-x').value = p.x; $('#pos-y').value = p.y; $('#pos-z').value = p.z;
    renderReference();
  });
  $('#transform-zero')?.addEventListener('click', () => {
    if (!rotSel) return;
    viewer.setPoseBoneRotation(rotSel, 0, 0, 0);
    viewer.setPoseBonePosition(rotSel, 0, 0, 0);
    $('#rot-x').value = 0; $('#rot-y').value = 0; $('#rot-z').value = 0;
    $('#pos-x').value = 0; $('#pos-y').value = 0; $('#pos-z').value = 0;
    renderReference();
  });
  $('#pose-mirror')?.addEventListener('click', () => {
    viewer.mirrorPose();
    renderReference();
    toast('Pose espejada');
  });

  // IK toggle
  $('#ik-toggle')?.addEventListener('click', () => {
    if (!ikChain) return;
    const next = viewer.ikActive !== ikChain;
    viewer.setIKMode(ikChain, next);
    renderReference();
  });

  // Gizmo mode
  $('#gizmo-mode')?.addEventListener('change', (e) => {
    viewer.setGizmoMode(e.target.value);
    renderReference();
  });

  // Botones de rotación rápida (±1°, ±5°, ±15°, ±45°, ±90°)
  const rotButtons = [
    ['rot-x-plus1', 'rot-x-minus1', 1, 'x'],
    ['rot-y-plus1', 'rot-y-minus1', 1, 'y'],
    ['rot-z-plus1', 'rot-z-minus1', 1, 'z'],
    ['rot-x-plus5', 'rot-x-minus5', 5, 'x'],
    ['rot-y-plus5', 'rot-y-minus5', 5, 'y'],
    ['rot-z-plus5', 'rot-z-minus5', 5, 'z'],
    ['rot-x-plus15', 'rot-x-minus15', 15, 'x'],
    ['rot-y-plus15', 'rot-y-minus15', 15, 'y'],
    ['rot-z-plus15', 'rot-z-minus15', 15, 'z'],
    ['rot-x-plus45', 'rot-x-minus45', 45, 'x'],
    ['rot-y-plus45', 'rot-y-minus45', 45, 'y'],
    ['rot-z-plus45', 'rot-z-minus45', 45, 'z'],
    ['rot-x-plus90', 'rot-x-minus90', 90, 'x'],
    ['rot-y-plus90', 'rot-y-minus90', 90, 'y'],
    ['rot-z-plus90', 'rot-z-minus90', 90, 'z'],
  ];

  rotButtons.forEach(([plusId, minusId, deg, axis]) => {
    const plusBtn = document.getElementById(plusId);
    const minusBtn = document.getElementById(minusId);
    const applyBtn = document.getElementById('rot-apply');
    
    const applyChange = (delta) => {
      if (!rotSel) return;
      const input = document.getElementById(`rot-${axis}`);
      if (!input) return;
      const current = Number(input.value) || 0;
      input.value = (current + delta).toFixed(1);
      applyBtn.click();
    };
    
    plusBtn?.addEventListener('click', () => applyChange(deg));
    minusBtn?.addEventListener('click', () => applyChange(-deg));
  });

  // Atajos de teclado para inputs numéricos (↑/↓ = ±0.1, Shift+↑/↓ = ±5, Ctrl+↑/↓ = ±15)
  ['rot-x', 'rot-y', 'rot-z', 'pos-x', 'pos-y', 'pos-z'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    const isRot = id.startsWith('rot-');
    const step = isRot ? 0.1 : 0.001;
    const stepShift = isRot ? 5 : 0.01;
    const stepCtrl = isRot ? 15 : 0.05;
    
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { 
        $('#rot-apply').click(); 
        $('#pos-apply').click(); 
        return;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const delta = e.key === 'ArrowUp' ? 1 : -1;
        let stepVal = step;
        if (e.shiftKey) stepVal = stepShift;
        if (e.ctrlKey || e.metaKey) stepVal = stepCtrl;
        const current = Number(el.value) || 0;
        el.value = (current + delta * stepVal).toFixed(isRot ? 1 : 3);
        if (isRot) $('#rot-apply').click(); else $('#pos-apply').click();
      }
    });
  });

  // Partes del modelo (toggle visibilidad)
  function renderRefParts() {
    const parts = viewer.getParts();
    const charParts = state.partVisibility[character?.id] || {};
    const mergedParts = parts.map(p => ({
      ...p,
      visible: charParts[p.name] ?? p.visible,
    }));
    const partItems = mergedParts.map((part) => `
      <label class="part-toggle ${part.visible ? '' : 'off'}" data-part="${esc(part.name)}">
        <span class="part-icon">${getPartIcon(part.name)}</span>
        <span class="part-name">${esc(part.name)}</span>
        <span class="switch" role="switch" aria-checked="${part.visible}" data-toggle-part="${esc(part.name)}"></span>
      </label>`).join('');
    const el = $('#ref-part-list');
    if (el) el.innerHTML = partItems || '<p class="panel-note">No se detectaron partes.</p>';
    $$('#ref-part-list [data-toggle-part]').forEach((button) => {
      button.addEventListener('click', () => {
        const partName = button.dataset.togglePart;
        const current = button.getAttribute('aria-checked') === 'true';
        const next = !current;
        button.setAttribute('aria-checked', String(next));
        button.closest('.part-toggle').classList.toggle('off', !next);
        viewer.setPartVisibility(partName, next);
        if (!state.partVisibility[character.id]) state.partVisibility[character.id] = {};
        state.partVisibility[character.id][partName] = next;
        saveSettings();
      });
    });
  }

  // Guarda el estado real de las partes tras "mostrar/ocultar todo" (las
  // esenciales no se ocultan, así que no se puede asumir que todo es false).
  function syncPartState() {
    const key = character?.id;
    if (!key) return;
    if (!state.partVisibility[key]) state.partVisibility[key] = {};
    for (const part of viewer.getParts()) {
      state.partVisibility[key][part.name] = part.visible;
    }
    saveSettings();
  }

  $('#ref-parts-show-all')?.addEventListener('click', () => {
    viewer.setAllParts(true);
    syncPartState();
    renderRefParts();
  });
  $('#ref-parts-hide-all')?.addEventListener('click', () => {
    viewer.setAllParts(false);
    syncPartState();
    renderRefParts();
  });
  $('#ref-parts-restore-essential')?.addEventListener('click', () => {
    viewer.setEssentialParts(true);
    syncPartState();
    renderRefParts();
    toast('Partes esenciales restauradas');
  });

  // Mallas individuales (independiente de partes y materiales)
  function renderRefMeshes() {
    const meshes = viewer.getMeshes();
    const el = $('#ref-mesh-list');
    if (!el) return;
    el.innerHTML = meshes.length ? meshes.map((mesh) => {
      const detail = [mesh.part, ...(mesh.materials || [])].filter(Boolean).join(' · ');
      return `
      <label class="part-toggle ${mesh.visible ? '' : 'off'}" data-mesh="${esc(mesh.key)}">
        <span class="part-icon">🧩</span>
        <span class="part-name" style="display:flex; flex-direction:column; gap:2px; min-width:0;">
          <span style="overflow:hidden; text-overflow:ellipsis;">${esc(mesh.name)}</span>
          <span class="opt-sub" title="${esc(detail)}">${esc(detail)}</span>
        </span>
        <span class="switch" role="switch" aria-checked="${mesh.visible}" data-toggle-mesh="${esc(mesh.key)}"></span>
      </label>`;
    }).join('') : '<p class="panel-note">No se detectaron mallas.</p>';

    $$('#ref-mesh-list [data-toggle-mesh]').forEach((button) => {
      button.addEventListener('click', () => {
        const key = button.dataset.toggleMesh;
        const next = button.getAttribute('aria-checked') !== 'true';
        button.setAttribute('aria-checked', String(next));
        button.closest('.part-toggle')?.classList.toggle('off', !next);
        viewer.setMeshVisibility(key, next);
        // Los modelos importados no se guardan: la próxima sesión puede ser otro.
        const id = character?.id;
        if (id && id !== 'importado') {
          if (!state.meshVisibility[id]) state.meshVisibility[id] = {};
          state.meshVisibility[id][key] = next;
          saveSettings();
        }
      });
    });
  }

  $('#ref-meshes-show-all')?.addEventListener('click', () => {
    viewer.setAllMeshes(true);
    const id = character?.id;
    if (id && id !== 'importado') {
      delete state.meshVisibility[id];
      saveSettings();
    }
    renderRefMeshes();
  });

  // Material controls
  $('#ref-mats-show-all')?.addEventListener('click', () => {
    const materials = viewer.getMaterials();
    materials.forEach(mat => viewer.setMaterialVisibility(mat.uuid, true));
    renderRefMaterials();
  });
  $('#ref-mats-hide-all')?.addEventListener('click', () => {
    const materials = viewer.getMaterials();
    materials.forEach(mat => viewer.setMaterialVisibility(mat.uuid, false));
    renderRefMaterials();
  });

  renderRefParts();
  renderRefMeshes();
  renderRefMaterials();
  renderPoseLibrary();
}

// Materiales (control por textura/material con opacidad)
function renderRefMaterials() {
  const materials = viewer.getMaterials();
  if (!materials.length) return;
  const items = materials.map((mat) => `
    <label class="part-toggle ${mat.visible ? '' : 'off'}" data-material="${esc(mat.uuid)}">
      <span class="part-icon">🎨</span>
      <span class="part-name" title="${esc(mat.name)}">${esc(mat.name)}</span>
      <div class="material-controls" style="display:flex; gap:4px; align-items:center; margin-left:auto;">
        <span class="switch" role="switch" aria-checked="${mat.visible}" data-toggle-material="${esc(mat.uuid)}" style="margin-right:8px;"></span>
        <input type="range" class="material-opacity" data-uuid="${esc(mat.uuid)}" min="0" max="1" step="0.01" value="${mat.opacity}" style="width:80px; height:20px;" title="Opacidad: ${(mat.opacity*100).toFixed(0)}%" />
      </div>
    </label>`).join('');
  const el = $('#ref-material-list');
  if (el) el.innerHTML = items || '<p class="panel-note">No se detectaron materiales.</p>';
  $$('#ref-material-list [data-toggle-material]').forEach((button) => {
    button.addEventListener('click', () => {
      const uuid = button.dataset.toggleMaterial;
      const current = button.getAttribute('aria-checked') === 'true';
      const next = !current;
      button.setAttribute('aria-checked', String(next));
      button.closest('.part-toggle').classList.toggle('off', !next);
      viewer.setMaterialVisibility(uuid, next);
    });
  });
  $$('#ref-material-list .material-opacity').forEach((input) => {
    input.addEventListener('input', () => {
      const uuid = input.dataset.uuid;
      const val = Number(input.value);
      viewer.setMaterialOpacity(uuid, val);
      input.title = `Opacidad: ${(val*100).toFixed(0)}%`;
    });
  });
}

function updatePlayback({ playing, time, duration }) {
  const bar = $('#playback');
  bar.classList.toggle('is-playing', playing);
  $('[data-pb="play"]').setAttribute('aria-label', playing ? 'Pausar' : 'Reproducir');

  const timeline = $('#timeline');
  if (!seeking && duration > 0) {
    const value = Math.round((time / duration) * 1000);
    if (timeline.value !== String(value)) timeline.value = String(value);
  }
  if (duration > 0) {
    $('#time-total').textContent = formatTime(duration);
    $('#time-now').textContent = formatTime(time);
  }
}

function syncLoopButton() {
  $('#btn-loop').setAttribute('aria-pressed', String(state.loop));
}
