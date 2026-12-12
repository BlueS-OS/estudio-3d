import { referenceSteps, normalizeReference, fitReference, proportionFields } from './reference-math.mjs';

export function setupReference({ api, getSource, applyScales, onError }) {
  const $ = (id) => document.getElementById(id);
  const canvas = $('referenceCanvas'), ctx = canvas.getContext('2d');
  let image = null, filename = '', points = {}, base = null, source = '', request = 0, dragging = null, imageRequest = 0;
  let history = [];
  const message = (text) => { $('referenceStatus').textContent = text; };
  for (const [i, [, label]] of referenceSteps.entries()) {
    const option = document.createElement('option'); option.value = i; option.textContent = `${i + 1}. ${label}`;
    $('referenceStep').append(option);
  }
  const snapshot = () => normalizeReference({ width: canvas.width, height: canvas.height, filename, points,
    preserveArms: $('referencePreserve').checked });
  function detach() { $('referenceUse').checked = false; }
  function guide() {
    const next = referenceSteps.findIndex(([key]) => !points[key]);
    if (next >= 0) $('referenceStep').value = next;
    message(next < 0 ? '11 puntos completos. Pulsa Calcular proporciones. Puedes seleccionar un punto para corregirlo.'
      : `${Object.keys(points).length}/11 puntos. Marca: ${referenceSteps[Number($('referenceStep').value)][1]}.`);
  }
  const edges = [['crown', 'chin'], ['shoulderLeft', 'shoulderRight'], ['hipLeft', 'hipRight'],
    ['shoulderLeft', 'hipLeft'], ['shoulderRight', 'hipRight'], ['hipLeft', 'knee'], ['knee', 'ankle'],
    ['shoulderLeft', 'elbow'], ['elbow', 'wrist']];
  function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!image) return;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const unit = canvas.width / Math.max(1, canvas.getBoundingClientRect().width);
    function lines(ps, color, dashed = false) {
      ctx.strokeStyle = color; ctx.lineWidth = 2 * unit; ctx.setLineDash(dashed ? [5*unit, 4*unit] : []);
      for (const [a, b] of edges) if (ps[a] && ps[b]) {
        ctx.beginPath(); ctx.moveTo(...ps[a]); ctx.lineTo(...ps[b]); ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    if (base && $('referenceOverlay').checked && points.crown && points.floor) {
      const factor = (points.floor[1] - points.crown[1]) / (base.points.floor[1] - base.points.crown[1]);
      const overlay = Object.fromEntries(Object.entries(base.points).map(([key, p]) => [key,
        [points.crown[0] + (p[0]-base.points.crown[0])*factor, points.crown[1] + (p[1]-base.points.crown[1])*factor]]));
      lines(overlay, '#ed8057', true);
    }
    lines(points, '#007b83');
    for (const [i, [key]] of referenceSteps.entries()) if (points[key]) {
      const [x, y] = points[key]; ctx.beginPath(); ctx.arc(x, y, 6*unit, 0, Math.PI*2);
      ctx.fillStyle = Number($('referenceStep').value) === i ? '#ffd34f' : '#65ddd0'; ctx.fill();
      ctx.strokeStyle = '#10232c'; ctx.lineWidth = 2*unit; ctx.stroke();
      ctx.font = `bold ${14*unit}px system-ui`; ctx.fillStyle = '#10232c';
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 3*unit;
      ctx.strokeText(String(i+1), x+8*unit, y-6*unit); ctx.fillText(String(i+1), x+8*unit, y-6*unit);
    }
  }
  $('referenceImage').onchange = async () => {
    const file = $('referenceImage').files[0]; if (!file) return;
    const version = ++imageRequest;
    detach(); points = {}; history = []; image?.close(); image = null; draw();
    try {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 25*1024*1024) throw new Error('Usa JPG, PNG o WebP de hasta 25 MB.');
      const bitmap = await createImageBitmap(file);
      if (version !== imageRequest) { bitmap.close(); return; }
      if (bitmap.width > 16000 || bitmap.height > 16000 || bitmap.width*bitmap.height > 32000000) {
        bitmap.close(); throw new Error('Imagen demasiado grande (máximo 32 megapíxeles y 16000 px por lado).');
      }
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      image = bitmap; filename = file.name; $('referenceZoom').value = '100'; canvas.style.width = '100%';
      guide(); draw();
    } catch (error) { if (version === imageRequest) { message(error.message); onError(error); } }
  };
  function coordinate(event) {
    const rect = canvas.getBoundingClientRect();
    return [Math.max(0, Math.min(canvas.width, (event.clientX-rect.left)*canvas.width/rect.width)),
      Math.max(0, Math.min(canvas.height, (event.clientY-rect.top)*canvas.height/rect.height))];
  }
  canvas.onpointerdown = (event) => {
    if (!image) return;
    event.preventDefault(); const p = coordinate(event);
    const radius = 14*canvas.width / canvas.getBoundingClientRect().width;
    const nearest = referenceSteps.findIndex(([key]) => points[key] && Math.hypot(points[key][0]-p[0], points[key][1]-p[1]) < radius);
    const index = nearest >= 0 ? nearest : Number($('referenceStep').value);
    dragging = referenceSteps[index][0]; $('referenceStep').value = index;
    history.push(structuredClone(points)); if (history.length > 100) history.shift();
    points[dragging] = p; detach(); canvas.setPointerCapture(event.pointerId); draw();
  };
  canvas.onpointermove = (event) => { if (dragging) { points[dragging] = coordinate(event); draw(); } };
  function release() { if (dragging) { dragging = null; guide(); draw(); } }
  canvas.onpointerup = release; canvas.onpointercancel = release;
  $('referenceStep').onchange = () => { draw(); message(`Marca o arrastra: ${referenceSteps[Number($('referenceStep').value)][1]}.`); };
  $('referenceOverlay').onchange = draw;
  $('referencePreserve').onchange = () => { detach(); message('Vuelve a calcular las proporciones para aplicar la protección de brazos y hombros.'); };
  $('referenceZoom').oninput = () => { canvas.style.width = `${$('referenceZoom').value}%`; draw(); };
  $('referenceUndo').onclick = () => {
    if (history.length) points = history.pop(); detach(); guide(); draw();
  };
  $('referenceReset').onclick = () => { history.push(structuredClone(points)); points = {}; detach(); guide(); draw(); };
  $('referenceCalculate').onclick = () => {
    try {
      if (!image) throw new Error('Carga primero una imagen frontal.');
      if (!base || source !== getSource()) throw new Error('El modelo base no tiene medidas compatibles.');
      const result = fitReference(base, snapshot()); applyScales(result.scales); $('referenceUse').checked = true;
      message(`Aproximación: ${Object.entries(result.scales).filter(([key]) => key !== 'legScale').map(([key, value]) => `${proportionFields[key][0]} ${Math.round(value*1000)/10} %`).join(' · ')}. Revisa y crea la variante abajo.`);
    } catch (error) { detach(); message(error.message); onError(error); }
  };
  $('referenceExport').onclick = () => {
    try {
      const data = snapshot(), blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url; link.download = 'referencia-puntos.json'; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (error) { message(error.message); }
  };
  $('referenceImport').onchange = async () => {
    try {
      const file = $('referenceImport').files[0]; if (!file) return;
      if (file.size > 100000) throw new Error('Perfil JSON demasiado grande.');
      const data = normalizeReference(JSON.parse(await file.text()));
      if (!image || data.width !== canvas.width || data.height !== canvas.height) throw new Error('Carga primero la imagen correspondiente con el mismo tamaño que el perfil.');
      history.push(structuredClone(points)); points = data.points; $('referencePreserve').checked = data.preserveArms;
      detach(); guide(); draw();
    } catch (error) { message(error.message); onError(error); }
  };
  return {
    detach,
    async loadBase() {
      const selected = getSource(); if (source === selected && base) return;
      const version = ++request; base = null; source = ''; detach();
      try {
        const data = await (await api(`/api/reference-base?source=${encodeURIComponent(selected)}`)).json();
        if (version !== request) return;
        base = data; source = selected; $('referenceBaseNote').textContent = data.note; draw();
      } catch (error) { if (version === request) $('referenceBaseNote').textContent = `Base no compatible: ${error.message}`; }
    },
    payload() {
      if (!$('referenceUse').checked) return undefined;
      if (!base || source !== getSource()) throw new Error('Vuelve a calcular las proporciones para el modelo seleccionado.');
      const data = snapshot(); fitReference(base, data); return data;
    },
  };
}
