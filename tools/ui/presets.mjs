import { proportionFields } from './reference-math.mjs';

export function normalizePreset(data) {
  if (!data || data.version !== 1 || typeof data.name !== 'string' || !data.name.trim() || data.name.length > 80) throw new Error('Preset inválido: nombre (1–80 caracteres) y versión 1 obligatorios.');
  const scales = {};
  for (const key of Object.keys(proportionFields)) {
    const value = data.scales?.[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < .5 || value > 1.5) throw new Error(`Preset inválido: ${proportionFields[key][0]} fuera de 50–150 %.`);
    scales[key] = value;
  }
  const height = data.height ?? null;
  if (height !== null && (typeof height !== 'number' || !Number.isFinite(height) || height <= .1 || height >= 10)) throw new Error('Altura de preset inválida.');
  return { version: 1, name: data.name.trim(), scales, height };
}

export function setupPresets({ api, read, apply, status }) {
  const $ = (id) => document.getElementById(id);
  let saved = [], revision = null, ready = false;
  function render(selected) {
    $('presetList').replaceChildren();
    for (const item of saved) { const option = document.createElement('option'); option.value = item.name; option.textContent = item.name; $('presetList').append(option); }
    if (selected) $('presetList').value = selected;
  }
  async function persist(next, name) {
    if (!ready) throw new Error('Los presets aún no se han cargado. Recarga el panel si hubo un error.');
    const response = await api('/api/presets', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision, presets: next }) });
    const data = await response.json(); saved = data.presets; revision = data.revision; render(name);
  }
  const current = () => normalizePreset({ version: 1, name: $('presetName').value, ...read() });
  const attempt = (fn) => async () => { try { await fn(); } catch (error) { status(error.message); } };
  $('presetSave').onclick = attempt(async () => {
    const preset = current();
    if (saved.some((p) => p.name === preset.name)) throw new Error('Ese nombre ya existe. Usa otro o elimina antes el preset guardado.');
    if (saved.length >= 100) throw new Error('Máximo 100 presets por navegador. Exporta y elimina alguno.');
    await persist([...saved, preset], preset.name); status(`Preset guardado: ${preset.name}. Conservado en el proyecto local, incluso si reinicias el panel.`);
  });
  $('presetApply').onclick = attempt(() => {
    const preset = saved.find((p) => p.name === $('presetList').value);
    if (!preset) throw new Error('Selecciona un preset guardado.');
    apply(preset); $('presetName').value = preset.name;
    status(`Aplicado: ${preset.name}. La referencia queda desvinculada; se aplica a la base seleccionada, sin crear un archivo todavía.`);
  });
  $('presetDelete').onclick = attempt(async () => {
    const name = $('presetList').value;
    if (!name || !confirm(`¿Eliminar el preset «${name}» del proyecto local? No se borran modelos.`)) return;
    await persist(saved.filter((p) => p.name !== name)); status('Preset eliminado. Modelos intactos.');
  });
  $('presetExport').onclick = attempt(() => {
    const preset = current(), url = URL.createObjectURL(new Blob([JSON.stringify(preset, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = 'proporciones-preset.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  });
  $('presetImport').onchange = attempt(async () => {
    const file = $('presetImport').files[0]; if (!file) return;
    if (file.size > 32000) throw new Error('Preset demasiado grande (máximo 32 KB).');
    const preset = normalizePreset(JSON.parse(await file.text()));
    apply(preset); $('presetName').value = preset.name;
    status(`Preset importado: ${preset.name}. Revisa los valores y pulsa Guardar si quieres conservarlo en el proyecto local.`);
  });
  $('presetReset').onclick = () => {
    apply({ scales: Object.fromEntries(Object.keys(proportionFields).map((key) => [key, 1])), height: null });
    status('Proporciones restablecidas a 100 %. La base y los archivos no se modificaron.');
  };
  render();
  return { async load() {
    const data = await (await api('/api/presets')).json();
    saved = data.presets.map(normalizePreset); revision = data.revision; ready = true; render();
  } };
}
