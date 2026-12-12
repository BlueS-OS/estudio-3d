# Estudio 3D · visor de modelos para dibujo

Visor web de modelos 3D para posar y dibujar: cámara libre, animaciones con
línea de tiempo, expresiones, fondos, capturas y ajustes de iluminación. Funciona
con archivos GLB/GLTF importados por el usuario. Es estático (sin backend) y se
puede publicar en GitHub Pages. Las herramientas opcionales de conversión son
para uso local.

> Proyecto de hobby, sin ánimo de lucro y sin relación con Kuro Games. Los
> modelos del juego no se incluyen en el repositorio público. Acreditar al
> titular no concede permiso de redistribución.

## Arrancar

```powershell
cd wuwa-studio
.\start.cmd
```

o manualmente:

```powershell
.\serve.ps1 -Port 5180
# http://localhost:5180
```

No hace falta Node, ni compilación, ni instalar dependencias: `three.js` está vendorizado
en `vendor/` para que funcione sin conexión.

### Registro público y registro local

- `data/characters.json` incluye solo **RobotExpressive (CC0)**. Los modelos
  propios se pueden abrir desde **Modelos** sin subirlos al sitio.
- `data/characters.local.json` guarda los personajes instalados en este equipo;
  está ignorado por Git. Ya incluye los modelos locales de esta instalación. Si
  clonas el proyecto en otro equipo, créalo copiando `data/characters.json` antes
  de añadir personajes. Las herramientas locales lo crean automáticamente.
- Al abrir el visor desde `localhost` o `127.0.0.1` se usa el registro local si
  existe; de lo contrario se usa el público. En GitHub Pages solo se lee el
  público. Importar un GLB/GLTF mediante el navegador no cambia ninguno de los
  dos manifiestos ni sube el archivo a un servidor.

## Estado actual

- Carga **GLB/GLTF** con esqueleto y animaciones.
- Auto-encuadre: escala el modelo a una altura legible, lo centra y lo deja sobre la rejilla
  (con `groundContact` en el manifiesto, además apoya las suelas sobre el suelo).
- Barra de reproducción: play/pausa, frame a frame, velocidad, bucle y línea de tiempo.
- Paneles: Animaciones, Modelos, Fondos, Voces, Expresiones y Pantalla.
- Los paneles **Animaciones**, **Expresiones** y **Voces** incluyen búsqueda
  instantánea por nombre (también por idioma/archivo en voces). Pulsa `/` para
  enfocar la búsqueda del panel abierto; `Esc` limpia el filtro. La búsqueda se
  conserva mientras eliges un elemento y se reinicia al cambiar de modelo.
- Iluminación de estudio (clave + relleno + contorno + luz ambiental de hemisferio),
  sombras suaves (VSM) con sombra de contacto, rejilla y cámara ortográfica.
- Gradación de color en el pase final (saturación + contraste) para compensar la
  desaturación del tone mapping filmico, ajustable desde Pantalla → *Color*.
- **Dos modos de render** (panel Pantalla → *Modo de render*): **Post-proceso** (bloom,
  contorno por pase y viñeteo) y **Entintado** (conserva los materiales del modelo y añade
  un *rim light* y un contorno tipo anime con cáscara invertida). Se cambia en caliente,
  sin recargar el modelo; el grosor y el color del contorno se ajustan desde el panel.
  El contorno se desplaza en **espacio de pantalla** (no en espacio de objeto), así que
  tiene grosor constante en píxeles y no aparece moteado en pelo o telas finas.
  El bloom usa *render targets* de 8 bits: con `HalfFloat` (RGBA16F) ANGLE/D3D11
  devolvía un disco blanco gigante con borde rojo en vez del brillo.
- **Física secundaria** opcional (Pantalla → *Física*): simula pelo, flequillo, falda,
  cintas y pecho como **cadenas de partículas con longitud fija** encima de los huesos que
  ya anima el clip. La distancia entre partículas nunca cambia, así que los huesos no se
  estiran (nada de efecto «chicle»); cada una persigue su posición animada con inercia,
  gravedad y frenado, y después se empuja el **segmento** del hueso fuera de las cápsulas
  del cuerpo (columna, cabeza, brazos, muslos y pantorrillas) y del suelo. Los huesos se
  giran hacia su partícula con un tope duro por familia, de modo que un hueso corto no
  puede darse la vuelta. Pelo y cintas no se empujan si el clip ya los apoya en el cuerpo
  (nacen ahí); la falda sí se corrige siempre. Tiene controles de intensidad y de
  colisiones, y se apaga sin deformar el modelo (la pose vuelve al clip original). En el
  manifiesto, `groundContact: true` muestrea el clip y baja el modelo lo justo para que
  las suelas toquen el suelo (útil cuando el pivote del GLB no coincide con los pies).
  - **Colisores del juego**: con el campo `colliders` se usan las esferas y cápsulas
    reales de **KawaiiPhysics** (el plugin de pelo/tela de WuWa), extraídas del
    `AnimBlueprint` del personaje con `tools/kawaii-colliders.mjs`. El mismo archivo
    aporta por grupo el `LimitAngle`, `Stiffness` y `Damping`, que se aplican a la cadena
    que cuelga de cada hueso raíz. Sin `colliders` se deducen 13 cápsulas del esqueleto.
- Captura PNG con `P` (respeta el fondo transparente): renderiza hasta 2× la
  resolución CSS del visor, con límite de 4096 px por lado y 6 MP para no agotar
  la GPU. Los pases de contorno se calculan a resolución completa.
- El contorno de malla invertida incluye cara y ojos en **Entintado** y omite
  boca y lentes. En **Referencia → Línea**, la cara y los ojos conservan sus
  texturas en escala de grises en la variante gris; los ojos comparten el
  mismo contorno de malla que el cuerpo.
  El interruptor **Cara blanca con contorno** deja la piel facial blanca como
  el cuerpo, conserva los trazos oscuros de su textura y añade el borde de la
  cara con el mismo color, fuerza y grosor que el resto del modelo. Está apagado
  por defecto; los ojos se contornean en ambas variantes y el iris se entinta
  en blanco y negro en la variante de cara blanca, sin ajustes separados.
  Boca y lentes no reciben contorno de malla.
- En **Modelos**, el botón × quita un personaje del registro de este navegador;
  **Restaurar** lo devuelve a la lista. En **Quitados del registro**, **Eliminar
  definitivamente** lo olvida también de esa lista en este navegador. No se
  borran archivos ni se edita el manifiesto: para quitarlo del proyecto, borra
  manualmente el modelo en `assets/chars/` y su entrada en
  `data/characters.local.json`. Borrar los datos del sitio restablece este registro.
- En el GLB R2T1ZhezhiMd10011, el export dejó los aros y patillas de las gafas
  mezclados con la malla de ropa `Down`. El visor identifica esas piezas al
  cargarlo: el interruptor **Glasses** oculta montura y cristales juntos, sin
  modificar el GLB ni perder animaciones.
- Ajustes persistentes en `localStorage` y `?id=` en la URL para enlazar personajes.
- **Importación local**: arrastra la carpeta exportada a la ventana (o usa *Modelos →
  Abrir carpeta…*) y se carga al momento, sin copiar nada al proyecto ni subir archivos.
- **Pipeline de animaciones**: FModel (`.uemodel`/`.ueanim`) → Blender headless con el
  addon UEFormat → GLB con todos los clips, en un comando (`tools/convert-character.ps1`).

La versión pública incluye solo **RobotExpressive** (CC0). Puedes arrastrar
tus propios GLB/GLTF a la página. La instalación local conserva los modelos
privados sin publicarlos ni modificar el manifiesto público.

## Estructura

```
wuwa-studio/
  index.html
  styles.css
  src/
    main.js        # interfaz, paneles, teclado, ajustes
    viewer.js      # escena three.js, carga, animaciones, cámara
    secondary.js   # física secundaria (pelo, falda, cintas) + colisiones
  data/
    characters.json        # manifiesto público (solo RobotExpressive)
    characters.local.json  # registro privado ignorado por Git (solo en tu equipo)
  assets/
    chars/           # se publica solo placeholder/RobotExpressive.glb
  vendor/            # three.js y addons (offline)
  tools/
    wuwa.mjs               # sistema de importación: install / doctor / physics / colliders
    import-character.ps1   # copia un export y lo registra en el manifiesto
    convert-character.ps1  # FModel (.uemodel/.ueanim) → GLB con animaciones
    ueformat-to-glb.py     # el script que ejecuta Blender headless
    ueanim-to-glb.py       # .ueanim suelto → GLB ligero solo con el clip
    anim-report.py         # mide si un .ueanim trae pelo/falda horneados
    physics-profile.mjs    # PhysicsAsset.json de FModel → perfil de física
    kawaii-colliders.mjs   # AnimBlueprint de KawaiiPhysics → colisores reales
    rigify-character.py    # GLB → .blend con Rigify (addon WuWa Character Setup)
  docs/
    FMODEL.md        # guía de exportación
  serve.ps1
  start.cmd
```

## Panel de herramientas en el navegador

Desde la carpeta del proyecto, ejecuta:

cd "C:\ ubicación del rachivo \wuwa-studio"
node tools/wuwa.mjs

```powershell
node tools/wuwa.mjs
```

Se abre un **panel local con botones**. Requiere Node.js LTS; mantén abierta la
terminal mientras lo usas. No hay lanzador ni aplicación de escritorio.

- **Empaquetar**: selecciona un modelo GLB con texturas incrustadas y archivos o
  una carpeta de clips GLB/`.bin`. Busca por nombre, marca las animaciones y pulsa
  «Empaquetar y descargar GLB». Los originales no se modifican. No necesita Blender.
- **Instalar**: elige un GLB o indica carpetas FModel (una ruta por línea), nombre,
  ID y altura. Para actualizar un ID existente debes marcar la confirmación.
- **Rigify**: selecciona un personaje instalado y genera su `.blend` con Blender.
- **Crear variante de proporciones**: elige un GLB instalado con el rig de
  Zhezhi/Bip001, ajusta cabeza, torso, hombros, caderas, brazos, muslos y
  pantorrillas (50–150 % de la base) y usa un ID nuevo.
  Por defecto prueba cabeza al 110 % y piernas al 92 %. Conserva el rig, los
  pesos, las texturas, los morphs y los clips; corrige el reposo, los inverse
  bind matrices y las traslaciones animadas. Guarda y registra otro GLB en
  `assets/chars/<ID>/`, sin sobrescribir la base. Puede guardar también
  `prueba.blend` con las acciones (sin Rigify). Requiere Blender, pero no addons
  ni una instalación separada de Python/numpy. No hay previsualización en vivo.
  Las proporciones se aplican a la base seleccionada: usar una variante acumula
  los cambios. Revisa manos, pies y ropa por clip; no corrige contactos con IK.
  Los clips extra se incorporan antes del ajuste y los colisores del cuerpo se
  deducen del nuevo esqueleto, no se copian con sus dimensiones antiguas.
- **Ajustar a referencia** (dentro de Crear variante): carga JPG/PNG/WebP local,
  elige una sola vista frontal de pie y marca 11 puntos guiados: coronilla sin
  mechón, barbilla, hombros, caderas, rodilla, tobillo, codo, muñeca y suelo.
  Las extremidades se marcan del lado izquierdo de la imagen. Puedes ampliar,
  arrastrar, deshacer y exportar/importar los puntos en JSON. Pulsa **Calcular
  proporciones** y después **Crear variante**. La imagen nunca se envía al
  servidor: solo pasan las coordenadas y dimensiones. El servidor obtiene la
  base del rig y vuelve a calcular los factores, sin confiar en porcentajes del
  navegador. Guarda `reference.json` junto al resultado para reproducirlo.
  La guía naranja es el esqueleto original a igual altura, no la malla ajustada.
  No hay detección automática, reconstrucción 3D ni cambio de ropa/rostro/pelo.
  La barbilla base se aproxima mediante `Bip001Head`; las articulaciones ocultas
  por ropa, profundidad y perspectivas requieren revisión. Usa vistas frontales
  con poca perspectiva. Ajustes fuera del rango admitido se rechazan, no se
  recortan silenciosamente. Editar un porcentaje desvincula la referencia; vuelve
  a calcular si quieres usarla. La altura en metros es opcional y solo controla
  el encuadre/escala del visor: una imagen sin escala no determina estatura real.
  Por defecto se conservan brazos y hombros: la pose A y las mangas introducen
  demasiado error en esas medidas 2D. Puedes desactivar esta protección para
  probar el ajuste completo. El `.blend` de referencia se deja con los brazos
  relajados para comparar, sin modificar el reposo ni los clips. Los cristales
  de Zhezhi se adaptan al render de Blender para no tapar los ojos con el mapa
  negro de reflejos del juego.
  En el `.blend` se omiten los mapas `_N` empaquetados de cuerpo de Zhezhi:
  no son normales RGB estándar y oscurecen el cuerpo en Cycles. Es una vista
  simplificada de materiales para revisar proporciones, no el shader del juego.
- **Revisar instalaciones**: muestra el informe del doctor en el propio panel.
- **Presets** (dentro de Crear variante): guarda tus porcentajes y altura
  opcional en `data/proportions-presets.local.json` (privado, ignorado por Git),
  o importa/exporta un preset JSON para conservarlo
  o compartirlo. Aplicarlo desvincula la referencia y no crea archivos hasta
  pulsar Crear variante. No sobrescribe nombres existentes. Restablecer a
  100 % solo cambia los controles, nunca la base. Cada preset se aplica sobre
  el modelo seleccionado; usar una variante acumula los cambios.
  Persisten aunque cambie el puerto o reinicies el panel. Guardar comprueba la
  revisión del archivo para no pisar cambios de otro panel abierto.
- **Comparar antes / después**: carga dos GLB instalados, desliza la división
  y gira una cámara compartida. Igualar altura permite comparar las proporciones;
  desactívalo para ver las alturas del manifiesto. Selecciona una animación
  común para reproducir ambas al mismo tiempo, pausar o mover la línea de tiempo.
  El bucle usa la duración menor de los dos clips. Es un visor de diagnóstico
  de archivos ya guardados, no una deformación en vivo: materiales simplificados,
  sin física secundaria, sin clips extra externos y sin ajuste de contactos.
  Los GLB deben ser autocontenidos y estar dentro de `assets/chars/` (máximo
  512 MB cada uno). Los modelos vacíos se rechazan con un mensaje explicativo.
  La comparación usa GPU/memoria; **Cerrar y liberar modelos** descarga sus
  recursos. La reproducción se suspende al ocultar la pestaña o el comparador.
  En pausa solo se vuelve a dibujar al mover cámara, división o controles para
  evitar consumo continuo de GPU.
- **Progreso recuperable**: recargar el panel recupera el trabajo activo de
  esa misma terminal, sin ejecutarlo otra vez. Muestra tiempo transcurrido y
  permite descargar el informe como texto. Durante un trabajo los controles
  quedan bloqueados para evitar cambiar parámetros a mitad de la operación.

El servidor solo escucha en `127.0.0.1`, usa una clave de sesión y no envía tus
archivos a Internet. Los archivos seleccionados se copian temporalmente al proceso
local. Sal con Ctrl+C para borrar las copias temporales; las descargas y los assets
instalados se conservan. Si cierras la pestaña, usa el enlace original de la terminal
para volver a entrar. La clave se conserva durante la sesión de esa pestaña.

El empaquetador enlaza huesos por **nombre exacto**, no retargetea rigs distintos ni
genera física. Conserva los clips existentes del modelo y añade los seleccionados.
Si un archivo tiene varias animaciones, se añaden todas las de ese archivo.

También se mantienen los comandos anteriores. Para no abrir el navegador:
`node tools/wuwa.mjs ui --no-open`. Para ver la ayuda: `node tools/wuwa.mjs help`.

La misma operación de proporciones desde la terminal (ID nuevo obligatorio):

```powershell
node tools/wuwa.mjs variant --source zhezhi --id zhezhi-manga-01 --name "Zhezhi · prueba manga" --head-scale 1.10 --leg-scale 0.92 --blend

# Usar un perfil de puntos exportado por el panel (o reference.json de otra prueba)
node tools/wuwa.mjs variant --source zhezhi --id zhezhi-referencia-02 --reference "C:\ruta\referencia-puntos.json" --height 1.60 --blend
```

Los controles adicionales también tienen flags: `--torso-scale`,
`--shoulder-scale`, `--hip-scale`, `--arm-scale`, `--thigh-scale` y `--calf-scale`.
Por defecto son `1`. El factor de muslos/pantorrillas se multiplica por el de
piernas global. Al usar `--reference`, los factores se calculan desde sus puntos.

Pruebas de herramientas: `node --test tools/tests/*.test.mjs`. Para incluir la
generación real de GLB y `.blend`, define `WUWA_TEST_BLENDER` con la ruta al
ejecutable de Blender antes de ejecutar las pruebas. Solo usa modelos sintéticos
y carpetas temporales; no modifica personajes instalados.

## Instalar un personaje en un comando

`tools/wuwa.mjs` encadena todo el proceso: detecta lo que hay en las carpetas de
FModel, convierte el modelo si hace falta, extrae la física y los colisores, copia los
assets y actualiza el manifiesto. Al final se autoverifica.

```powershell
# Modelo UEFormat + animaciones, y el AnimBlueprint en la exportación RAW
node tools/wuwa.mjs install `
  "C:\...\Role\FemaleM\Zhezhi-UEmodel" `
  "C:\...\Role\FemaleM\Zhezhi\R2T1ZhezhiMd10011" `
  --id zhezhi --name "Zhezhi" --height 1.68 --texture-size 1024
```

Se pueden pasar **una o varias carpetas** (o un archivo suelto). El comando busca:

| Pieza | Qué detecta |
|---|---|
| Modelo | `.glb`/`.gltf` listo, o `.uemodel` + `.ueanim` para convertir con Blender. |
| Física | `*PhysicsAsset*.json` exportado como carpeta (perfil de 35 cadenas en Zhezhi). |
| Colisores | `ABP_*_PC.uasset/.uexp` con nodos de KawaiiPhysics (elige el del personaje). |
| Manifiesto | Alta o actualización de `data/characters.local.json` conservando voces, fondos y clips extra. |

Opciones útiles: `--dry-run` (solo enseña el plan), `--clean` (vacía el destino antes de
copiar), `--model/--physics/--abp` (forzar una ruta), `--blender` (ruta a `blender.exe`),
`--only Walk_F,Run_F` (convertir solo esos clips), `--no-physics`/`--no-colliders`.

Para comprobar lo que ya está instalado:

```powershell
node tools/wuwa.mjs doctor
node tools/wuwa.mjs doctor --id zhezhi --json
```

El `doctor` lee los GLB (clips, huesos, skins), valida `physics.json` y `colliders.json`
contra el esqueleto y avisa si un clip del manifiesto no existe, si faltan colisores o si
algún hueso del perfil no está en el modelo.

Si solo cambia una pieza:

```powershell
node tools/wuwa.mjs physics  "...\R2T1ZhezhiMd10011_PhysicsAsset.json" --id zhezhi
node tools/wuwa.mjs colliders "...\ABP_R2T1ZhezhiMd10011_PC" --id zhezhi
```

### Rigify para posar en Blender

```powershell
node tools/wuwa.mjs rig --id zhezhi
# o todo de una vez:
node tools/wuwa.mjs install "<carpeta>" --id zhezhi --rig
```

Genera `assets/chars/<id>/<id>-rig.blend` usando el addon **WuWa Character
Setup** ya instalado en Blender. El addon renombra el esqueleto de Unreal al
metarig humano, genera el rig de Rigify y conserva todos los pesos: los grupos
del juego pasan a los huesos `ORG-*`, así que pelo, falda y cintas siguen
funcionando.

Probado en Zhezhi (552 huesos, 60 DEF, 244 grupos, **0 huérfanos**; IK de mano y
pie y FK de brazo y pierna mueven la malla) y Lili (698 huesos, 390 grupos, 0
huérfanos). El `.blend` incluye IK/FK de brazos y piernas y colecciones separadas
de pelo, falda y cintas.

- Abre el `.blend`, selecciona `RIG-<Nombre>` y posa con los controles.
- El `.blend` pesa 100–200 MB (texturas incluidas); no se publica: `.gitignore`
  solo permite los archivos previstos de los dos modelos de demostración.
- Si falta el addon, el comando lo indica:
  <https://github.com/fnoji/Blender-WuWa-Character-Setup>.

## Probar un export al instante

Antes de copiar nada, puedes ver el resultado:

1. Arranca el servidor y abre <http://localhost:5180>.
2. Arrastra la **carpeta exportada** (la que contiene el `.glb` o el `.gltf` con sus
   `.bin` y texturas) sobre la ventana del navegador.
3. También vale *Modelos → Abrir carpeta…* (carpeta completa) o *Abrir .glb* (un solo
   archivo).

La importación vive solo en esa pestaña: al recargar se pierde y vuelve el personaje del
manifiesto. Nada se sube a ningún servidor; los archivos se leen en local con `File` y
`Blob`.

Si el modelo sale bien, pásalo a fijo con `node tools/wuwa.mjs install` (sección
anterior).

## Animaciones: de FModel a GLB

FModel exporta la malla a glTF pero **no escribe los clips dentro del glTF**. Para que el
personaje tenga animaciones hay que pasar por Blender (una sola vez, ya está montado en
esta máquina):

| Pieza | Dónde |
|---|---|
| Blender 4.5 LTS o posterior | Instálalo en tu equipo y pasa su ruta con `-Blender` si no está en PATH. |
| Addon UEFormat 0.10.0 | instalado como extensión (`portable/extensions/user_default/io_scene_ueformat`) |
| `zstandard` para Python de Blender | incluido en esta build |

### 1. Exportar desde FModel (dos pasadas)

La malla y las animaciones se sacan por separado porque FModel usa un único ajuste de
formato para ambas cosas:

| Qué | Mesh Format | Acción |
|---|---|---|
| Malla + materiales + texturas | `glTF 2.0 (binary)` | clic derecho en el `SkeletalMesh` → **Save Model** |
| Malla + materiales (JSON) | `UEFormat (uemodel)` | clic derecho en el `SkeletalMesh` → **Save Model** |
| Clips | `UEFormat (uemodel)` | selecciona las `AnimSequence` → **Save Animation** (`.ueanim`) |

Guarda la primera pasada como `.glb` (más cómodo: un solo archivo con las texturas
dentro) y la segunda con las animaciones que quieras.

Si FModel no te genera el `.glb` (pasa con algunos personajes nuevos), exporta la malla
como `.uemodel`: el conversor reconstruye los materiales a partir de los `MI_*.json` y
los `.png` que FModel deja en la misma carpeta (ver más abajo).

### 2. Convertir a GLB

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\convert-character.ps1 `
  -Model "C:\ruta\a\export\Zhezhi.glb" `
  -AnimDir "C:\ruta\a\export\Animaciones" `
  -Id zhezhi -Name "Zhezhi" -Subtitle "Glacio · Rectifier" -Height 1.72
```

El script llama a Blender en segundo plano: importa el glTF (con sus texturas), le pega
cada `.ueanim` al mismo armature como una acción y exporta un `.glb` con todos los clips.
Después copia el resultado a `assets/chars/<id>/` y actualiza el manifiesto
**local**. `.gitignore` excluye los modelos nuevos del repositorio. Por eso `-Id`.

Si los huesos del glTF y los del `.ueanim` no casan y las animaciones salen raras, usa el
`.uemodel` como modelo y pásale los materiales del glTF:

```powershell
... -Model "...\SKM_Zhezhi.uemodel" -MaterialsFrom "...\Zhezhi.glb" -AnimDir "..."
```

**Texturas automáticas con `.uemodel`** (sin `-MaterialsFrom`): los `.uemodel` no llevan
materiales, pero FModel deja al lado el `R2T1<Personaje>.uasset` convertido a
`MI_<material>.json` y las texturas `.png`. El conversor lee cada `MI_*.json`, coge
`MainTex` como color base y `Normal_Roughness_Metallic` (o `PM_Normals`) como normal, y
arma un material Principled por malla. Detalles:

- El canal alfa de esas difusas es una **máscara de ruido** (dithering), no un recorte:
  se ignora y los materiales quedan opacos, como en el juego.
- Si una textura no está exportada (p. ej. el `T_Fur02_M` del pelaje) el material queda
  con un gris cálido neutro en vez de negro.
- `-TextureSize 1024` reduce las texturas al exportar (recomendado: esos PNG de 2048 px
  pesan 16 MB cada uno y sin reducirlos el GLB se va a ~280 MB).

Opciones útiles:

- `-Anims "Idle.ueanim","Attack_01.ueanim"` para elegir clips sueltos.
- `-TextureSize 1024` reduce las texturas a NxN px (0 = tamaño original).
- `-NoMorph` si el personaje no tiene morph targets y quieres un GLB más ligero.
- `-Fps 30` (por defecto) ajusta cada clip a la tasa de la escena; si un `.ueanim` viene
  a 24 fps se estira para que dure lo mismo.
- `-Scale 0.01` (Unreal en cm → metros). No lo cambies salvo que el modelo salga
  gigante o diminuto en Blender.
- `-Blender "C:\ruta\blender.exe"` si mueves la carpeta de herramientas.
- `-Out "C:\temp\zhezhi.glb"` para no tocar el proyecto todavía (sin `-Id`).

Sin `-Id` solo genera el GLB; puedes arrastrarlo al visor para probarlo al momento. La
consola lista cada clip con su duración, así ves de un vistazo si falta alguno. Con `-Id`
el GLB intermedio se genera en la carpeta temporal del sistema y al proyecto solo se copia
el modelo final (nada de texturas sueltas).

## Añadir un personaje

La vía rápida es el script, que copia el export, limpia los `.uasset` sobrantes y añade
la entrada al manifiesto:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\import-character.ps1 `
  -Path "C:\ruta\a\export\Zhezhi" `
  -Id zhezhi -Name "Zhezhi" -Subtitle "Glacio · Rectifier" -Height 1.72 -Animation Idle
```

Añade `-Clean` para vaciar `assets/chars/<id>/` antes de copiar y `-Rotation 0,90,0` si
el modelo sale girado. El script detecta el `.glb`/`.gltf` principal, actualiza la
entrada si ya existe y no toca los demás personajes.

Si prefieres hacerlo a mano:

1. Exporta desde FModel siguiendo [docs/FMODEL.md](docs/FMODEL.md).
2. Copia la carpeta exportada a `assets/chars/<id>/` **manteniendo la estructura**
   (el `.gltf` referencia sus `.bin` y texturas por ruta relativa).
3. Añade una entrada a `data/characters.local.json` (haz una copia de
   `data/characters.json` si todavía no existe):

```json
{
  "id": "zhezhi",
  "name": "Zhezhi",
  "subtitle": "Glacio · Rectifier",
  "file": "assets/chars/zhezhi/Zhezhi.glb",
  "height": 1.72,
  "animation": "Idle",
  "credit": "Modelo extraído de Wuthering Waves · Kuro Games",
  "voices": [
    { "name": "Saludo", "file": "assets/chars/zhezhi/audio/hello.ogg", "language": "EN" }
  ]
}
```

### Campos del manifiesto

| Campo | Obligatorio | Uso |
|---|---|---|
| `id` | sí | Identificador único; se usa en `?id=` y en el nombre de la captura. |
| `name` | sí | Título que se muestra arriba. |
| `subtitle` | no | Línea pequeña (elemento, arma, variante…). |
| `file` | sí | Ruta al `.glb` o `.gltf`, relativa a `index.html`. |
| `height` | no | Altura deseada en metros (por defecto `1.8`). El visor escala solo. |
| `animation` | no | Clip que se reproduce al cargar (por defecto busca `idle/stand/wait`). |
| `rotation` | no | `[x, y, z]` en grados, si el export sale girado (p. ej. `[0, 90, 0]`). |
| `groundContact` | no | `true` para apoyar el punto más bajo de la malla en el suelo durante el clip (pies, suelas). |
| `groundOffset` | no | Ajuste fino en metros del apoyo anterior (negativo = baja más). |
| `physics` | no | Ruta a un `physics.json` (ver `tools/physics-profile.mjs`) con los huesos que tienen física según el `PhysicsAsset` del juego. Sin él, se deducen por nombre. |
| `colliders` | no | Ruta a un `colliders.json` (ver `tools/kawaii-colliders.mjs`) con las esferas y cápsulas reales de KawaiiPhysics y el `LimitAngle`/`Stiffness`/`Damping` de cada grupo. Sin él, las cápsulas se deducen del esqueleto. |
| `extraClips` | no | Lista de GLB ligeros con animaciones sueltas (ver `tools/ueanim-to-glb.py`). Se enlazan al esqueleto del modelo por nombre de hueso. |
| `credit` | no | Texto de crédito abajo a la izquierda. |
| `voices` | no | Lista `{ name, file, language }` para el panel Voces. |

Puedes tener varias variantes del mismo personaje (por ejemplo, `zhezhi`, `zhezhi-alt`)
apuntando a carpetas distintas.

## Controles

| Acción | Atajo |
|---|---|
| Orbitar / desplazar / zoom | Arrastrar · clic derecho · rueda |
| Reproducir / pausar | `Espacio` |
| Reiniciar animación | `R` |
| Frame anterior / siguiente | `←` / `→` |
| Restablecer cámara | `F` |
| Bloquear cámara | `C` |
| Ocultar interfaz | `H` |
| Captura PNG | `P` |
| Acercar / alejar | `+` / `−` |

### Poses externas

En **Referencia → Importar / Exportar Pose** se pueden importar poses de otros
programas con **`.bvh`**, **`.glb`**, **`.gltf`** o **`.vrma`**. Las rotaciones se
transferencian al rig actual por significado de hueso: Bip001, Mixamo, VRM/VRoid
y MMD/PMX (incluidos los huesos de deformación `D`). El campo *Frame / tiempo*
elige el fotograma del BVH o el segundo de la animación del GLB. Los FBX de
Mixamo hay que convertirlos antes a BVH o GLB (por ejemplo, desde Blender).

En **Referencia → Pose manual** los puntos se filtran por grupo: cuerpo principal
por defecto, y opcionalmente dedos, pelo, ropa/falda, cara/ojos u otros. Los
grupos adicionales solo incluyen huesos con peso en la malla; ocultar un grupo
no borra las rotaciones ya aplicadas.

**Movimiento con límites** está activado por defecto: manos y pies se trasladan
mediante una cadena IK de dos huesos con alcance limitado; las demás
articulaciones se rotan en lugar de trasladarse y su giro directo se limita
respecto a la pose inicial. La raíz/pelvis puede moverse dentro de un radio
limitado. Desactiva la opción para permitir traslaciones libres (que pueden
separar o estirar la malla). Esto no sustituye los pesos de piel del modelo ni
simula colisiones físicas.

Los huesos de **Cara y ojos** quedan libres para rotación y traslación aun con
los límites del cuerpo activados. Si el modelo tiene *morph targets*, en el
panel **Expresiones** hay deslizadores independientes de intensidad (0–100 %)
para combinar varias expresiones; los botones siguen sirviendo como presets.

## Publicar en GitHub Pages

1. Inicializa el repositorio **dentro de esta carpeta**, no en la carpeta padre.
   `data/characters.json` incluye solo el robot CC0; el registro completo
   `data/characters.local.json` y los demás modelos en `assets/chars/` están
   ignorados por Git. El visor local usa el registro privado; Pages usa el público.
2. Antes del primer commit revisa `git status --short` y `git diff --cached --stat`:
   **no** debe aparecer `data/characters.local.json` ni ningún modelo, textura,
   audio o `.blend` que no esté autorizado. No uses `git add -f` para incluirlos.
3. Publica el contenido de esta carpeta en la rama `main` y activa
   Settings → Pages → *Deploy from a branch* → `main` / `/ (root)`.
4. Prueba la URL pública: debe cargar RobotExpressive y permitir importar un
   GLB propio desde **Modelos → Abrir carpeta…** o arrastrándolo al visor.
   Las rutas son relativas y sirven también en `usuario.github.io/repo/`.

## Animaciones sueltas (`.ueanim` → GLB ligero)

Algunos clips (diálogos, emotes, secuencias) no vienen en el GLB del personaje aunque
el export los tenga aparte. Volver a exportar el modelo entero por un clip no tiene
sentido (Zhezhi pesa 87 MB), así que se saca la animación sola:

```powershell
& "C:\...\blender-4.5.16-windows-x64\blender.exe" -b -P .\tools\ueanim-to-glb.py -- `
  --model "C:\...\R2T1ZhezhiMd10011.uemodel" `
  --anim  "C:\...\DialogAnim\FemaleM\Zhezhi\Body\Fuyong\Run_F.ueanim" `
  --out   "assets\chars\zhezhi\extra\Run_F.glb"
```

El GLB resultante (~0.3 MB) solo lleva el esqueleto y el clip. Se registra en el
manifiesto y el visor lo enlaza al modelo ya cargado **por nombre de hueso**, sin
duplicar malla ni texturas:

```json
"extraClips": ["assets/chars/zhezhi/extra/Run_F.glb"]
```

Detalles de la conversión:

- Se descartan las pistas de **posición** que no coinciden con el reposo del modelo
  (el *root motion* del clip desplazaría al personaje) y las de **escala**.
- Si el clip ya trae animados los huesos de pelo/cintas/falda (`Bone_Hair*`,
  `Bone_Piao*`, `Bone_Skirt*`), el visor **apaga la física secundaria** en ese clip:
  el juego hornea el resultado de su simulación en la animación y, si se suma la
  nuestra, el pelo se movería dos veces (`physicsInfo().bakedClip` lo indica).
- Requiere que el `.uemodel` y el GLB del personaje compartan esqueleto (mismos
  nombres de hueso).

Antes de convertirlos merece la pena comprobar si el `.ueanim` trae de verdad pelo/falda
animados (los de gameplay **no**: el juego los simula en runtime y solo las cinemáticas
los hornean):

```powershell
& $blender -b -P .\tools\anim-report.py -- --model "…\R2T1ZhezhiMd10011.uemodel" --anim "…\Walk_F.ueanim"
# RESULT [{"name":"Walk_F", …, "families":{"hair":{"maxDeg":0.0}, …}}]
```

## Licencia

El código original es MIT (ver `LICENSE`). Three.js, distribuido en `vendor/`,
tiene su propia licencia MIT y aviso en `vendor/LICENSE-threejs`. RobotExpressive
es CC0. El GLB local de Zhezhi contiene contenido de *Wuthering Waves* cuyos
derechos pertenecen a sus titulares: **no se incluye en este repositorio**.

## Límites conocidos

- **Animaciones**: el visor reproduce los clips que vengan dentro del GLB, pero FModel
  **no** los incluye al exportar glTF. Hay que sacar `.ueanim` y convertirlos con
  `tools/convert-character.ps1` (ver arriba); si un `.ueanim` no sale, el GLB se genera
  igual con el resto de clips. Un clip suelto se añade sin reexportar el modelo con
  `tools/ueanim-to-glb.py` + `extraClips`.
- **Materiales**: los shaders de Unreal no se convierten 1:1. Si un personaje se ve
  apagado o con zonas negras, revisa en Blender el material exportado y ajusta
  `metalness/roughness` antes de exportar el GLB.
- **Expresiones**: dependen de que el export incluya *morph targets*. Si el juego anima
  la cara con huesos, no aparecerán en el panel.
- **Voces**: el visor no extrae audio del juego; hay que exportarlo aparte y añadirlo al
  manifiesto.
- **Tamaño**: un personaje con texturas 4K puede pesar 100–300 MB. Para web conviene
  bajar texturas a 1K/2K y usar WebP/JPEG dentro del GLB.
- **Rendimiento**: en móvil, desactiva sombras y luz de contorno desde Pantalla.
- **Física**: los colisores se deducen del esqueleto (13 cápsulas en Lili) salvo que el
  personaje tenga `colliders.json`. El GLB no trae ni `PhysAnim` ni `Cloth`, y FModel no
  exporta los `SkeletalBodySetup` del `PhysicsAsset`, así que de ese JSON solo se
  aprovechan los huesos con física y de qué cuerpo cuelgan
  (`node tools/physics-profile.mjs <PhysicsAsset.json> <id>` → `assets/chars/<id>/physics.json`).
  Las cápsulas de verdad viven en el `AnimBlueprint`, como nodos de KawaiiPhysics:
  `node tools/kawaii-colliders.mjs --abp <ruta/ABP_x> --out assets/chars/<id>/colliders.json`
  (lee `.uasset` + `.uexp` en RAW de FModel y saca 9 grupos con 16 colisores en
  Zhezhi: 8 huesos únicos, algunos con radio distinto según el grupo).
