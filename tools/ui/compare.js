import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function setupComparison({ api, status }) {
  const $ = (id) => document.getElementById(id), host = $('compareStage');
  let renderer, camera, controls, observer, frame = 0, generation = 0, controller, models = [], entries = [];
  let previousTime = 0, elapsed = 0, playing = false, visible = false, duration = 0;
  const scenes = [new THREE.Scene(), new THREE.Scene()];
  for (const scene of scenes) {
    scene.background = new THREE.Color('#202b39');
    scene.add(new THREE.HemisphereLight(0xffffff, 0x647080, 2));
    const light = new THREE.DirectionalLight(0xffffff, 2.5); light.position.set(2, 3, 4); scene.add(light);
    scene.add(new THREE.GridHelper(6, 30, '#536576', '#374554'));
  }
  function dispose(model) {
    const textures = new Set(), geometries = new Set(), materials = new Set();
    model?.root.traverse((obj) => {
      if (obj.geometry) geometries.add(obj.geometry);
      for (const mat of obj.material ? (Array.isArray(obj.material) ? obj.material : [obj.material]) : []) {
        materials.add(mat); for (const value of Object.values(mat)) if (value?.isTexture) textures.add(value);
      }
      if (obj.skeleton) obj.skeleton.dispose();
    });
    model?.mixer.stopAllAction();
    if (model) model.mixer.uncacheRoot(model.animatedRoot || model.root);
    geometries.forEach((g) => g.dispose()); materials.forEach((m) => m.dispose());
    textures.forEach((t) => { t.dispose(); t.source?.data?.close?.(); });
    model?.root.removeFromParent();
  }
  function clear() { for (const model of models) dispose(model); models = []; }
  function initialize() {
    if (renderer) return;
    renderer = new THREE.WebGLRenderer({ antialias: true }); renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping;
    host.append(renderer.domElement); camera = new THREE.PerspectiveCamera(35, 1, .01, 100);
    controls = new OrbitControls(camera, renderer.domElement); controls.target.set(0, .85, 0); camera.position.set(0, .85, 4);
    controls.update();
    controls.addEventListener('change', schedule);
    new ResizeObserver(schedule).observe(host);
    renderer.domElement.addEventListener('webglcontextlost', (event) => { event.preventDefault(); stop(); status('La GPU perdió el contexto. Cierra y vuelve a abrir el panel para comparar.'); });
    observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; if (visible && models.length) schedule(); else stop(); });
    observer.observe(host);
  }
  function stop() { cancelAnimationFrame(frame); frame = 0; previousTime = 0; }
  function schedule() { if (!frame && visible && !document.hidden) frame = requestAnimationFrame(render); }
  function render(time) {
    frame = 0;
    if (!models.length || !visible || document.hidden) return;
    const dt = previousTime ? Math.min((time-previousTime)/1000, .1) : 0; previousTime = time;
    if (playing && duration > 0) elapsed = (elapsed + dt) % duration;
    for (const model of models) model.mixer.setTime(elapsed);
    $('compareTime').value = elapsed;
    $('compareClock').textContent = `${elapsed.toFixed(2)} / ${duration.toFixed(2)} s`;
    const width = Math.max(1, host.clientWidth), height = Math.max(1, host.clientHeight);
    if (renderer.domElement.clientWidth !== width || renderer.domElement.clientHeight !== height) renderer.setSize(width, height);
    camera.aspect = width/height; camera.updateProjectionMatrix(); controls.update();
    const divider = width * Number($('compareSplit').value)/100;
    renderer.setScissorTest(true);
    renderer.setViewport(0, 0, width, height); renderer.setScissor(0, 0, divider, height); renderer.render(scenes[0], camera);
    renderer.setScissor(divider, 0, width-divider, height); renderer.render(scenes[1], camera);
    renderer.setScissorTest(false);
    $('compareDivider').style.left = `${$('compareSplit').value}%`;
    if (playing) schedule();
  }
  function applyScale() {
    const equal = $('compareEqual').checked;
    const sameHeight = models[0]?.entry.height || 1.8;
    for (const model of models) model.root.scale.setScalar((equal ? sameHeight : model.entry.height || 1.8)/model.height);
    schedule();
  }
  function chooseClip() {
    elapsed = 0;
    const name = $('compareClip').value;
    duration = name && models.length === 2 ? Math.min(...models.map((m) => m.clips.find((c) => c.name === name)?.duration || 0)) : 0;
    $('compareTime').max = duration || 1; $('compareTime').value = 0; $('compareTime').disabled = !duration;
    for (const model of models) {
      model.mixer.stopAllAction();
      if (name) { const clip = model.clips.find((clip) => clip.name === name); if (clip) model.mixer.clipAction(clip).reset().play(); }
    }
    playing = !!name; $('comparePlay').textContent = playing ? 'Pausar' : 'Reproducir'; schedule();
  }
  async function load(entry, signal) {
    let result;
    try {
      const response = await api(`/api/model?id=${encodeURIComponent(entry.id)}`, { signal });
      const bytes = await response.arrayBuffer(); if (signal.aborted) throw new DOMException('Cancelado', 'AbortError');
      const loader = new GLTFLoader();
      // Solo GLB autocontenido: una URI inesperada nunca carga archivos/red.
      loader.manager.setURLModifier((url) => { if (!url.startsWith('blob:') && !url.startsWith('data:')) throw new Error('Recurso externo bloqueado. Usa un GLB autocontenido.'); return url; });
      const gltf = await loader.parseAsync(bytes, '');
      const root = gltf.scene, mixer = new THREE.AnimationMixer(root);
      result = { root, animatedRoot: root, mixer, clips: gltf.animations, entry };
      if (signal.aborted) throw new DOMException('Cancelado', 'AbortError');
      root.traverse((obj) => {
        if (!obj.isMesh) return;
        obj.frustumCulled = false;
        for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) {
          if (/^MI_R2T1Zhezhi/.test(mat.name)) {
            mat.vertexColors = false;
            if (/Up$|Down$/.test(mat.name)) mat.normalMap = null;
            if (/Glass$/.test(mat.name)) { mat.map = null; mat.color.set('#eaf7ff'); mat.transparent = true; mat.opacity = .06; mat.depthWrite = false; }
            mat.needsUpdate = true;
          }
        }
      });
      const bounds = new THREE.Box3().setFromObject(root, true), size = bounds.getSize(new THREE.Vector3());
      if (!Number.isFinite(size.y) || size.y <= 0) throw new Error('El modelo está vacío o no tiene altura.');
      // Offset compartido con todas las poses; no autoencuadrar cada frame.
      const offset = new THREE.Group(); offset.add(root);
      root.position.x -= (bounds.min.x+bounds.max.x)/2; root.position.y -= bounds.min.y; root.position.z -= (bounds.min.z+bounds.max.z)/2;
      result.root = offset; result.height = size.y;
      return result;
    } catch (error) { dispose(result); throw error; }
  }
  $('compareLoad').onclick = async () => {
    const version = ++generation; controller?.abort(); controller = new AbortController();
    const signal = controller.signal;
    stop(); clear(); playing = false;
    try {
      initialize();
      const selected = [$('compareBefore').value, $('compareAfter').value].map((id) => entries.find((e) => e.id === id));
      if (selected.some((e) => !e)) throw new Error('Selecciona dos modelos instalados.');
      status('Cargando comparación 3D… Puede tardar con modelos grandes.');
      // Carga secuencial para reducir picos de memoria al decodificar texturas.
      const first = await load(selected[0], signal);
      if (version !== generation) { dispose(first); return; }
      models.push(first);
      const second = await load(selected[1], signal);
      if (version !== generation) { dispose(second); return; }
      models.push(second);
      models.forEach((m, i) => scenes[i].add(m.root)); applyScale();
      const common = models[0].clips.filter((a) => models[1].clips.some((b) => a.name === b.name));
      $('compareClip').replaceChildren(new Option('Reposo (sin animación)', ''));
      common.forEach((clip) => $('compareClip').append(new Option(clip.name, clip.name)));
      chooseClip();
      $('compareNames').textContent = `Izquierda: ${selected[0].name} · Derecha: ${selected[1].name}`;
      const rect = host.getBoundingClientRect(); visible = rect.bottom > 0 && rect.top < innerHeight; schedule();
      status(`Comparación lista: ${common.length} clips comunes. Cámara y tiempo compartidos; arrastra para girar. Materiales simplificados, sin física secundaria.`);
    } catch (error) { if (version === generation) { clear(); if (error.name !== 'AbortError') status(`Comparación: ${error.message}`); } }
  };
  $('compareClip').onchange = chooseClip;
  $('comparePlay').onclick = () => { if (!$('compareClip').value) return; playing = !playing; previousTime = 0; $('comparePlay').textContent = playing ? 'Pausar' : 'Reproducir'; schedule(); };
  $('compareRestart').onclick = () => { elapsed = 0; schedule(); };
  $('compareTime').oninput = () => { elapsed = Number($('compareTime').value); playing = false; $('comparePlay').textContent = 'Reproducir'; schedule(); };
  $('compareEqual').onchange = applyScale;
  $('compareSplit').oninput = schedule;
  $('compareFront').onclick = () => { if (!camera) return; camera.position.set(0, .85, 4); controls.target.set(0, .85, 0); controls.update(); };
  $('compareClose').onclick = () => {
    generation++; controller?.abort(); stop(); clear();
    playing = false; elapsed = 0; duration = 0;
    $('compareTime').value = 0; $('compareTime').disabled = true; $('compareClock').textContent = '0.00 / 0.00 s';
    $('compareClip').replaceChildren(new Option('Reposo (sin animación)', '')); $('comparePlay').textContent = 'Reproducir';
    $('compareNames').textContent = 'Comparación descargada de memoria.'; renderer?.clear();
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); else schedule(); });
  return { update(list, latest) {
    entries = list;
    for (const id of ['compareBefore', 'compareAfter']) {
      const previous = $(id).value; $(id).replaceChildren();
      list.filter((e) => /\.glb$/i.test(e.file || '')).forEach((e) => $(id).append(new Option(e.name || e.id, e.id)));
      if (list.some((e) => e.id === previous)) $(id).value = previous;
    }
    const variant = list.find((e) => e.id === latest) || list.findLast((e) => e.proportions?.source);
    if (variant && (latest || !$('compareAfter').dataset.initialized)) {
      $('compareAfter').value = variant.id; $('compareBefore').value = variant.proportions.source;
    }
    $('compareAfter').dataset.initialized = 'true';
  } };
}
