# Exportar un personaje de Wuthering Waves para Estudio 3D

Guía pensada para **FModel 4.4.4** con el juego ya montado (AES keys y `.usmap` cargados,
como en el inventario de 3.7). El objetivo es un `.glb`/`.gltf` con esqueleto, materiales
y animaciones que el visor pueda cargar tal cual.

> **Antes de empezar, lo importante**: FModel exporta la malla a glTF, pero **no mete las
> animaciones dentro del glTF**. Con `Mesh Format = glTF`, *Save Animation* produce `.psa`
> (ActorX), y con `UEFormat` produce `.ueanim`. Para tener clips en el GLB hay que pasar
> por **Blender** (gratis) con el addon de UEFormat o un importador de PSA. Sin ese paso
> el visor carga el personaje y sus texturas, pero la barra de reproducción no aparece.
>
> Dos caminos:
>
> | Quiero… | Ruta |
> |---|---|
> | Ver malla y materiales ya | FModel en `glTF 2.0 (binary)` → `Save Model` → cargar el `.gltf` |
> | Ver animaciones | FModel en `UEFormat (uemodel)` → `.uemodel` + `.ueanim` → Blender + addon UEFormat → GLB |
>
> La segunda ruta es la buena para el objetivo del visor. La primera sirve para validar
> escala, orientación y materiales en cinco minutos.

> Los assets son propiedad de Kuro Games. Esto es para un visor fan no comercial:
> no publiques los archivos extraídos, solo el visor y capturas con crédito.

---

## Ruta rápida: malla en glTF (sin animaciones)

### 1. Ajustes de FModel

`Settings` → pestaña **Models** (etiquetas de FModel 4.4.4):

| Ajuste | Valor |
|---|---|
| Mesh Format | `glTF 2.0 (binary)` |
| Texture Format | `PNG` (o `WebP` si quieres menos peso) |
| Save Materials Embedded within Meshes | ✅ |
| Save Morph Targets in Meshes | ✅ (para expresiones) |
| Handle Skeletons as Empty Meshes | ❌ (no lo necesitamos) |
| Material Format | el que venga por defecto; el glTF lleva sus materiales |

En **General**, apunta `Output Directory` a una carpeta cómoda, por ejemplo
`C:\Users\Blue\Documents\Fmodel\Output`. FModel creará `Exports/` ahí.

### 2. Localizar al personaje

En el explorador de archivos, la base de personajes es:

```
<Juego>/Content/Aki/Character/Role/
```

Dentro hay una carpeta por **esqueleto** (`FemaleM`, `FemaleMS`, `FemaleS`, `FemaleXL`,
`FemaleZ`, `FemaleZ2`, `MaleM`, `MaleS`, `MaleXL`) y dentro, una por personaje. Por
ejemplo, Lingyang:

```
Content/Aki/Character/Role/MaleS/Lingyang/
```

Si no sabes en qué esqueleto está, usa el buscador de FModel y escribe el nombre del
personaje (p. ej. `Zhezhi`). Verás el paquete del mesh (`SKM_...`) y las carpetas de
animación (`CommonAnim`, `Animation`, `Skill`, etc.).

### 3. Exportar la malla

1. Clic derecho sobre el **SkeletalMesh** del personaje (el asset `SKM_...`) →
   `Save Model`. En FModel 4.4.4 ese es el nombre del menú.
2. Con `Mesh Format = glTF 2.0 (binary)` obtendrás un `.gltf` + `.bin` con esqueleto,
   materiales y texturas incrustadas o en su carpeta. **Sin animaciones**: el glTF de
   FModel no las incluye.
3. Las texturas suelen ir con el modelo. Si falta alguna, selecciónala → `Save Texture`.

El resultado típico es:

```
Zhezhi/
  Zhezhi.gltf
  Zhezhi.bin
  textures/
    T_Zhezhi_D.png
    T_Zhezhi_N.png
    ...
```

Si quieres animaciones, salta a la sección **Ruta con animaciones (Blender)**.

### 4. Probarlo sin copiar nada

Arranca el visor (`start.cmd`) y **arrastra la carpeta exportada** a la ventana del
navegador. También puedes usar *Modelos → Abrir carpeta…* o *Abrir .glb*. La carga es
local y temporal: sirve para comprobar escala, rotación y materiales antes de tocar el
proyecto. Si el export no trae clips, la barra de reproducción estará oculta: es normal.

### 5. Copiar al proyecto

> **Atajo (recomendado)**: `node tools/wuwa.mjs install "<carpeta export>" --id zhezhi
> --name "Zhezhi" --height 1.72` hace los pasos 5 y 6, y además extrae el perfil de
> física y los colisores de KawaiiPhysics si están en la exportación. Admite varias
> carpetas (modelo UEFormat + AnimBlueprint RAW) y tiene `--dry-run` y `doctor`.
> Ver el README.

La vía rápida:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\import-character.ps1 `
  -Path "<ruta del export>" -Id zhezhi -Name "Zhezhi" `
  -Subtitle "Glacio · Rectifier" -Height 1.72 -Animation Idle
```

Opciones útiles: `-Rotation 0,90,0` si sale girado, `-Clean` para vaciar el destino
antes de copiar. El script copia a `assets/chars/<id>/`, elimina `.uasset/.uexp/.ubulk`
y actualiza el manifiesto.

A mano: copia la carpeta a

```
wuwa-studio/assets/chars/zhezhi/
```

**Mantén la estructura relativa**: si mueves el `.gltf` sin sus `.bin` y texturas, se
cargará gris o directamente fallará.

### 6. Registrar el personaje

Edita `data/characters.local.json` (copia `data/characters.json` si aún no existe):

```json
{
  "id": "zhezhi",
  "name": "Zhezhi",
  "subtitle": "Glacio · Rectifier",
  "file": "assets/chars/zhezhi/Zhezhi.gltf",
  "height": 1.72,
  "animation": "Idle",
  "credit": "Modelo extraído de Wuthering Waves · Kuro Games"
}
```

Recarga con `Ctrl+F5`. El visor escala, centra y encuadra solo; `height` solo decide el
tamaño final en metros.

---

## Ruta con animaciones (Blender)

FModel no escribe clips dentro del glTF. Para tener animaciones en el visor hay dos
variantes; la de **UEFormat** es la más fiable con FModel 4.4.x.

### Opción A · UEFormat para los clips (recomendada)

Ya está todo instalado en esta máquina; solo hay que exportar y lanzar el script.

1. **Malla, materiales y texturas**: `Settings` → **Models** → `Mesh Format` =
   `glTF 2.0 (binary)`, clic derecho en el `SkeletalMesh` → `Save Model`. Guarda el
   `.glb` (o `.gltf` + `.bin` + texturas).
2. **Animaciones**: cambia `Mesh Format` a `UEFormat (uemodel)` y selecciona las
   `AnimSequence`/`AnimMontage` → `Save Animation` (`.ueanim`). No hace falta volver a
   exportar la malla en este formato.
3. Convierte con un comando:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\convert-character.ps1 `
     -Model "C:\...\Zhezhi.glb" -AnimDir "C:\...\Animaciones" `
     -Id zhezhi -Name "Zhezhi" -Height 1.72
   ```

   `tools/ueformat-to-glb.py` hace el trabajo dentro de Blender: importa el glTF,
   añade cada `.ueanim` como acción del mismo armature, ajusta los frames a la tasa de
   la escena y exporta un GLB con `export_animation_mode=ACTIONS`.

4. Si los huesos no coinciden y las animaciones salen giradas o retorcidas, usa el
   `.uemodel` como base y trasplanta los materiales del glTF:

   ```powershell
   ... -Model "...\SKM_Zhezhi.uemodel" -MaterialsFrom "...\Zhezhi.glb" -AnimDir "..."
   ```

   El script importa el glTF solo para quedarse con sus materiales/texturas (los
   `.uemodel` llegan sin texturas) y los reutiliza al importar el `.uemodel`.

5. Si FModel no generó ningún `.glb` (pasa con personajes nuevos), no hace falta
   `-MaterialsFrom`: exporta la malla como `.uemodel` (FModel deja al lado los
   `MI_*.json` de cada material y los `.png`) y el conversor arma los materiales solo
   (`MainTex` → color base, `Normal_Roughness_Metallic`/`PM_Normals` → normal). Añade
   `-TextureSize 1024` para que el GLB no se dispare de tamaño.

Entorno de referencia (ruta usada por el script por defecto):

```
C:\Users\Blue\Documents\Herramientas\blender-4.5.16-windows-x64\blender.exe
portable\extensions\user_default\io_scene_ueformat   (addon 0.10.0, ya activado)
```

`zstandard` viene incluido en el Python de esa build, así que el addon importa sin tocar
nada más. Si algún día se reinstala Blender: `python.exe -c "import zstandard"` debe
funcionar; si no, `python.exe -m pip install zstandard`.

### Opción B · glTF + PSA

1. `Mesh Format = glTF 2.0 (binary)` → `Save Model` para la malla.
2. Con ese mismo formato, `Save Animation` genera `.psa`.
3. Importa el glTF y los PSA en Blender con un importador de ActorX
   (por ejemplo el addon PSK/PSA de la comunidad).
4. Exporta GLB con animaciones, igual que en la opción A.

Ventajas de UEFormat: conserva morph targets, respeta mejor los materiales y evita
reconstruir el esqueleto.

---

## Problemas frecuentes

| Síntoma | Causa probable | Solución |
|---|---|---|
| Todo gris / sin texturas | Se movió el `.gltf` sin su carpeta de texturas | Conserva rutas relativas o exporta GLB. |
| `.uemodel` sin texturas | No hay `MI_*.json` junto al modelo | Exporta también los materiales desde FModel (deja los JSON y PNG al lado). |
| Gigante o diminuto | Escala en cm de Unreal | Ajusta `height` en el manifiesto; el visor normaliza. |
| No hay animaciones | El glTF de FModel nunca lleva clips | Exporta `.ueanim`/`.psa` y pásalos por Blender (ver arriba). |
| Materiales negros o planos | Shader de Unreal no convertible | Reconstruye en Blender: base color, roughness, emissive. |
| Ojos/cara raros | Materiales separados o morphs sin exportar | Activa `Save Morph Targets in Meshes`; revisa los materiales de ojos. |
| Pesa demasiado | Texturas 4K | Baja a 1K/2K y usa WebP/JPEG dentro del GLB. |
| Se ve “flotando” | Pivote del export | El visor apoya los pies en el suelo; si no, ajusta el origen en Blender. |

---

## Voces

Las voces no vienen con el mesh. En el inventario están en:

```
Saved/Resources/<versión>/RoleVoice/<personaje>/<idioma>/
```

Exporta los `.wem` con FModel (o conviértelos a `.ogg`/`.wav` con vgmstream) y colócalos
en `assets/chars/<id>/audio/`. Luego añádelos al manifiesto:

```json
"voices": [
  { "name": "Saludo", "file": "assets/chars/zhezhi/audio/hello_en.ogg", "language": "EN" },
  { "name": "Saludo", "file": "assets/chars/zhezhi/audio/hello_ja.ogg", "language": "JA" }
]
```

El panel **Voces** los reproduce en el navegador; no se sube nada a ningún servidor.
