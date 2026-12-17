# Motor reutilizable · primera separación

WuWa Studio conserva su UI y `src/viewer.js` como adaptador actual. Los
módulos de `src/engine/` no importan `main.js`, no crean paneles y no leen el
DOM:

- `animation.js`: detección de física horneada, preparación de pistas y
  expresiones manuales. No depende de Three.js ni del renderizador.
- `outlineMaterial.js`: material de la pasada de contorno; recibe el perfil,
  la resolución y los uniforms del cliente. Utiliza Three.js, pero no la UI.

`src/engine/index.js` expone ambas partes como entrada para otros clientes.

El modo «Encore · experimental» en Pantalla usa un perfil de contorno e
iluminación separado (`encoreStyle.js`), sin reemplazar «WuWa» ni «Plano +
WuWa». Conserva los clips horneados; permite que el mixer controle los morphs
faciales cuando existen pistas en el clip, y la selección manual de expresiones
vuelve a tener prioridad. Es una aproximación visual a la captura compartida,
no el shader ni las animaciones del sitio. Para el Zhezhi instalado, un segundo
ensayo local de «Encore» usa normales de contorno reconstruidas y verde por
vértice como sidecar verificado; los modos WuWa conservan el recorte de boca
anterior. El nuevo ensayo también requiere comparación visual.

El adaptador sigue encargándose de cargar GLB, crear el mixer, escoger los
clips, simular física, mantener la escena, cámara y postproceso. Esto **no es
todavía un motor autónomo completo**: la siguiente etapa será trasladar esas
responsabilidades detrás de una API del motor, de forma incremental y con
pruebas visuales de los modos WuWa, Plano + WuWa y Warfarin. No se cambió el
comportamiento de las expresiones automáticas ni el recorte experimental de
la boca: ambos requieren validación con la referencia visual.
