const $ = (id) => document.getElementById(id);
const token = location.hash.slice(1) || sessionStorage.getItem('wuwa-tools-key') || '';
if (token) sessionStorage.setItem('wuwa-tools-key', token);
history.replaceState(null, '', '/');
let items = [];
let busy = false;
const status = (text) => { $('status').textContent = text; };
async function api(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { Authorization: `Bearer ${token}`, ...options.headers } });
  if (!response.ok) { const error = await response.json(); throw new Error(error.error || 'Error local.'); }
  return response;
}
async function post(url, data) { return (await api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })).json(); }
async function run(fn) {
  if (busy) return;
  busy = true;
  document.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  try { await fn(); } catch (error) { status(`Error: ${error.message}`); }
  finally { busy = false; document.querySelectorAll('button').forEach((b) => { b.disabled = false; }); }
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
  const list = await (await api('/api/characters')).json(); $('character').replaceChildren();
  for (const entry of list) { const option = document.createElement('option'); option.value = entry.id; option.textContent = entry.name || entry.id; $('character').append(option); }
}
async function task(data) {
  await post('/api/task', data);
  while (true) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    const job = await (await api('/api/job')).json(); $('log').textContent = job.log || 'Iniciando…';
    $('log').scrollTop = $('log').scrollHeight;
    status(job.running ? 'Trabajando… No cierres la terminal.' : job.success ? 'Trabajo terminado. Revisa el informe.' : 'El proceso terminó con errores. Revisa el informe.');
    if (!job.running) break;
  }
  await characters();
}
$('doctor').onclick = () => run(() => task({ action: 'doctor' }));
$('rig').onclick = () => run(() => task({ action: 'rig', id: $('character').value }));
$('install').onclick = () => run(async () => {
  let uploaded;
  if ($('installFile').files[0]) { status('Preparando el modelo…'); uploaded = await upload($('installFile').files[0]); }
  await task({ action: 'install', upload: uploaded?.id, sources: $('sources').value, name: $('name').value, id: $('id').value, height: $('height').value, replace: $('replace').checked, rig: $('rigInstall').checked });
});
$('name').oninput = () => { $('id').value = $('name').value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); };
characters().catch((error) => status(error.message));
