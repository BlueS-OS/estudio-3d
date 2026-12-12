import { proportionFields } from './reference-math.mjs';
import { setupReference } from './reference.js';
import { setupPresets } from './presets.mjs';
import { setupComparison } from './compare.js';
const $ = (id) => document.getElementById(id);
const token = location.hash.slice(1) || sessionStorage.getItem('wuwa-tools-key') || '';
if (token) sessionStorage.setItem('wuwa-tools-key', token);
history.replaceState(null, '', '/');
let items = [];
let busy = false;
let installedCharacters = [];
const status = (text) => { $('status').textContent = text; };
const inputId = (key) => key === 'headScale' ? 'headPercent' : key === 'legScale' ? 'legPercent' : `${key}Percent`;
for (const [key, [label]] of Object.entries(proportionFields)) {
  if (['headScale', 'legScale'].includes(key)) continue;
  const row = document.createElement('label'); row.textContent = `${label} (%)`;
  const input = document.createElement('input'); input.id = inputId(key); input.type = 'number';
  input.min = '50'; input.max = '150'; input.step = '0.1'; input.value = '100';
  row.append(input); $('proportionAdvanced').append(row);
}
const reference = setupReference({ api, getSource: () => $('variantSource').value,
  applyScales(scales) {
    for (const [key, value] of Object.entries(scales)) $(inputId(key)).value = String(Math.round(value*1000)/10);
    $('headRange').value = $('headPercent').value; $('legRange').value = $('legPercent').value;
  }, onError: (error) => status(`Referencia: ${error.message}`) });
const presets = setupPresets({ api, read: () => ({ scales: Object.fromEntries(Object.keys(proportionFields).map((key) => [key, Number($(inputId(key)).value)/100])),
  height: $('variantHeight').value ? Number($('variantHeight').value) : null }),
  apply(preset) {
    reference.detach();
    for (const [key, value] of Object.entries(preset.scales)) $(inputId(key)).value = String(Math.round(value*1000)/10);
    $('headRange').value = $('headPercent').value; $('legRange').value = $('legPercent').value;
    $('variantHeight').value = preset.height ?? '';
  }, status });
const comparison = setupComparison({ api, status });
async function api(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { Authorization: `Bearer ${token}`, ...options.headers } });
   if (!response.ok) { const error = await response.json(); throw new Error(error.error || 'Error local.'); }
  return response;
}
async function post(url, data) { return (await api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })).json(); }
async function run(fn) {
  if (busy) return;
  busy = true;
  const disabled = [...document.querySelectorAll('button, input, select, textarea')].map((element) => [element, element.disabled]);
  disabled.forEach(([element]) => { element.disabled = true; });
  try { await fn(); } catch (error) { status(`Error: ${error.message}`); }
  finally { busy = false; disabled.forEach(([element, previous]) => { element.disabled = previous; }); }
}
async function upload(file) {
  if (!file) throw new Error('Selecciona un archivo.');
  return (await api('/api/upload', { method: 'POST', body: file })).json();
}
// Leer solo el JSON del GLB para mostrar nombres antes de enviar los archivos.
async function describe(file) {
  const head = new DataView(await file.slice(0, 20).arrayBuffer());
  if (head.byteLength < 20 || head.getUint32(0, true) !== 0x46546c67) throw new Error(`${file.name}: no es GLB.`);
  const length = head.getUint32(12, true);
  if (length > 64 * 1024 * 1024) throw new Error('Cabecera demasiado grande.');
  const json = JSON.parse(await file.slice(20, 20 + length).text());
  return (json.animations || []).map((clip) => clip.name || '(sin nombre)');
}
function visible(item) { return item.label.toLowerCase().includes($('filter').value.toLowerCase()); }
function render() {
  $('clips').replaceChildren();
  for (const item of items.filter(visible)) {
    const row = document.createElement('label');
    const check = document.createElement('input'); check.type = 'checkbox'; check.checked = item.checked;
    check.onchange = () => { item.checked = check.checked; updateCount(); };
    row.append(check, document.createTextNode(` ${item.label}`)); $('clips').append(row);
  }
  updateCount();
}
function updateCount() { $('count').textContent = `${items.filter((i) => i.checked).length} / ${items.length} archivos seleccionados`; }
async function selectClips(files) {
  await run(async () => {
    const next = []; let skipped = 0;
    for (const file of Array.from(files).filter((f) => /\.(glb|bin)$/i.test(f.name))) {
      status(`Leyendo ${file.name}…`);
      try { const names = await describe(file); if (names.length) next.push({ file, label: names.join(' · '), checked: true }); else skipped++; }
      catch { skipped++; }
    }
    items = next; render(); status(`${items.length} archivos de animación listos; ${skipped} omitidos sin clips o no compatibles.`);
  });
}
$('clipFiles').onchange = (event) => selectClips(event.target.files);
$('clipFolder').onchange = (event) => selectClips(event.target.files);
$('filter').oninput = render;
$('all').onclick = () => { items.filter(visible).forEach((item) => { item.checked = true; }); render(); };
$('none').onclick = () => { items.forEach((item) => { item.checked = false; }); render(); };
$('pack').onclick = () => run(async () => {
  const selected = items.filter((item) => item.checked);
  if (!selected.length) throw new Error('Selecciona animaciones.');
  status('Copiando el modelo al proceso local…');
  const model = await upload($('model').files[0]);
  const clips = [];
  for (const [index, item] of selected.entries()) {
    status(`Preparando animación ${index + 1}/${selected.length}: ${item.label}`);
    clips.push((await upload(item.file)).id);
  }
  status('Empaquetando…');
  const result = await post('/api/pack', { model: model.id, clips });
  const blob = await (await api('/api/download')).blob();
  const url = URL.createObjectURL(blob); const link = document.createElement('a');
  link.href = url; link.download = 'personaje-animado.glb'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  status(`Listo: ${result.total} animaciones, ${(result.bytes / 1048576).toFixed(1)} MB. Revisa las descargas de tu navegador.`);
});
async function characters() {
  installedCharacters = await (await api('/api/characters')).json();
  for (const id of ['character', 'variantSource']) {
    const select = $(id); const previous = select.value; select.replaceChildren();
    for (const entry of installedCharacters) {
      const option = document.createElement('option'); option.value = entry.id; option.textContent = entry.name || entry.id; select.append(option);
    }
    if (installedCharacters.some((entry) => entry.id === previous)) select.value = previous;
    else if (id === 'variantSource' && installedCharacters.some((entry) => entry.id === 'zhezhi')) select.value = 'zhezhi';
  }
  if (!$('variantId').value) variantDefaults();
  await reference.loadBase();
  comparison.update(installedCharacters);
}
function variantDefaults() {
  const base = installedCharacters.find((entry) => entry.id === $('variantSource').value);
  if (!base) return;
  let number = 1;
  const prefix = `${base.id.slice(0, 48)}-manga-`;
  while (installedCharacters.some((entry) => entry.id === `${prefix}${String(number).padStart(2, '0')}`)) number++;
  $('variantId').value = `${prefix}${String(number).padStart(2, '0')}`;
  $('variantName').value = `${base.name || base.id} · prueba manga`.slice(0, 120);
}
$('variantSource').onchange = () => { variantDefaults(); reference.loadBase(); };
for (const prefix of ['head', 'leg']) {
  $(`${prefix}Range`).oninput = () => { $(`${prefix}Percent`).value = $(`${prefix}Range`).value; reference.detach(); };
  $(`${prefix}Percent`).oninput = () => {
    const input = $(`${prefix}Percent`);
    reference.detach();
    if (input.value !== '' && input.checkValidity()) $(`${prefix}Range`).value = input.value;
  };
}
for (const key of Object.keys(proportionFields).filter((key) => !['headScale', 'legScale'].includes(key))) $(inputId(key)).oninput = () => reference.detach();
async function task(data) {
  await post('/api/task', data);
  return watchJob();
}
async function watchJob() {
  let failures = 0;
  while (true) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    let job;
    try { job = await (await api('/api/job')).json(); failures = 0; }
    catch (error) {
      if (++failures >= 4) throw new Error('Se perdió la conexión con el panel. El proceso puede seguir en la terminal; vuelve a abrir el enlace para recuperar su progreso.');
      status(`Conexión interrumpida; reintentando (${failures}/4)…`); continue;
    }
    $('log').textContent = job.log || 'Iniciando…';
    $('log').scrollTop = $('log').scrollHeight;
    const seconds = job.startedAt ? Math.round(((job.finishedAt || Date.now()) - job.startedAt)/1000) : 0;
    status(job.running ? `Trabajando · ${seconds} s… No cierres la terminal.` : job.success ? `Trabajo terminado · ${seconds} s. Revisa el informe.` : 'El proceso terminó con errores. Revisa el informe.');
    if (!job.running) { await characters(); return job; }
  }
}
$('variant').onclick = () => run(async () => {
  for (const id of Object.keys(proportionFields).map(inputId)) {
    if (!$(id).value || !$(id).reportValidity()) throw new Error('Usa porcentajes entre 50 y 150.');
  }
  const id = $('variantId').value.trim();
  const blend = $('variantBlend').checked;
  $('variantResult').textContent = 'Preparando la variante… El progreso aparece abajo.';
  try {
    if ($('variantHeight').value && !$('variantHeight').reportValidity()) throw new Error('Altura no válida.');
    const job = await task({ action: 'variant', source: $('variantSource').value, id,
      name: $('variantName').value.trim(),
      ...Object.fromEntries(Object.keys(proportionFields).map((key) => [key, Number($(inputId(key)).value)/100])),
      reference: reference.payload(), ...($('variantHeight').value ? { height: Number($('variantHeight').value) } : {}), blend });
    $('variantResult').textContent = job.success
      ? `Guardado: assets/chars/${id}/${id}.glb${blend ? ` y assets/chars/${id}/prueba.blend` : ''}. Recarga el visor y selecciónalo en Modelos. Revisa los contactos de manos y pies.`
      : 'No se pudo crear la variante. Revisa el informe de abajo; la base no se ha modificado.';
    if (job.success) { comparison.update(installedCharacters, id); variantDefaults(); }
  } catch (error) {
    $('variantResult').textContent = `No se creó la variante: ${error.message}`;
    throw error;
  }
});
$('doctor').onclick = () => run(() => task({ action: 'doctor' }));
$('rig').onclick = () => run(() => task({ action: 'rig', id: $('character').value }));
$('install').onclick = () => run(async () => {
  let uploaded;
  if ($('installFile').files[0]) { status('Preparando el modelo…'); uploaded = await upload($('installFile').files[0]); }
  await task({ action: 'install', upload: uploaded?.id, sources: $('sources').value, name: $('name').value, id: $('id').value, height: $('height').value, replace: $('replace').checked, rig: $('rigInstall').checked });
});
$('name').oninput = () => { $('id').value = $('name').value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); };
$('logExport').onclick = () => {
  const url = URL.createObjectURL(new Blob([$('log').textContent], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a'); link.href = url; link.download = 'wuwa-informe.txt'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
};
async function initialize() {
  await characters();
  try { await presets.load(); } catch (error) { status(`No se pudieron cargar presets: ${error.message}. El archivo se ha conservado.`); }
  const job = await (await api('/api/job')).json();
  if (job.running) await run(watchJob);
  else if (job.log) $('log').textContent = job.log;
}
initialize().catch((error) => status(error.message));
