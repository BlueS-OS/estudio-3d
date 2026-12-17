# Rastros de outlines de WuWa en exportaciones FModel

## Referencia visual: visor de encore.moe

La ficha de [Zhezhi en encore.moe](https://encore.moe/character/1105?lang=es)
incluye un visor del personaje con interruptor y control de intensidad de
**Outline**. En la captura compartida, con `AM_Stand1_Action02` y Outline al
115 %, se aprecian contornos oscuros definidos en los mechones y el borde
exterior de la cara, mientras que la boca sigue siendo una línea fina y no
una mancha. Es una **referencia visual**, no evidencia de que podamos copiar
su shader ni de que use los mismos valores de los materiales `_OL`.

Para comparar con «WuWa» y «Plano + WuWa», igualar encuadre frontal,
animación/pose, tamaño de la cara en pantalla y grosor percibido; repetir de
cerca y de lejos. Revisar por separado boca, mandíbula, flequillo y pelo.
No ajustar el GLB ni dar por validado el recorte local de boca sin esa
comparación visual.

### Copia local del modelo visto en encore.moe

Los recursos públicos que cargó el visor están guardados en
`assets/chars/zhezhi/encore-reference/` (carpeta excluida de Git): `.uemodel`,
instancias `MI_*_OL.json`, materiales ordinarios y tres texturas de referencia.
`zhezhi-encore-lod1-neutral.glb` es una copia **estática** para arrastrar a
nuestro visor: se convirtió con Blender/UEFormat y los materiales/texturas
del GLB local como donante. Deja blanco `COLOR_0` en **todas** las piezas
para que las máscaras de vértice no tiñan de verde las texturas y conserva
sus valores originales en `_OUTLINE_MASK`. No es una
extracción del render de encore.moe ni contiene sus clips. La conversión
intermedia `zhezhi-encore-lod1-inspection.glb` no debe usarse para comparar
visualmente la cara porque aplica los colores de la máscara a la textura.
No se sustituyó ningún modelo instalado.

El `.uemodel` descargado tiene **LOD1** (29 844 vértices); nuestro `.uemodel`
de FModel tenía **LOD0** (58 259 vértices). Sin embargo, la sección **Face no
cambia de geometría**: los 3386 vértices tienen posiciones, normales y UV0–UV3
idénticos, y sus 4909 triángulos son el mismo conjunto (aunque cambien índices
y orden global). Sí cambian los datos de máscara `COL0`: el canal verde difiere
en 402 vértices y el azul en 114; en la franja central de boca
(`|x| < 0,045`, `1,34 < y < 1,38`), difieren en 64 y 40 respectivamente.
Las instancias `_OL` Face y Bangs
descargadas son idénticas por SHA-256 a las locales; la textura Face_D no lo
es. Por tanto, la diferencia de boca no se puede atribuir solo al ancho del
material: hay que contrastar LOD, máscara, textura y técnica de expansión.

En el JavaScript público de ese visor (`/_nuxt/DoT6r9jK.js`, versión
observada en esta inspección), su aproximación de outline usa un atributo
`outlineNormal` reconstruido de normales/tangentes y UV1, y `outlineWidth`
derivado del canal verde del color de vértice. La expansión se realiza en
espacio de vista, dependiente de la profundidad, con un factor ajustado a
ojo. **Es código de un visor web, no el shader cocinado original de WuWa.**
No se ha aplicado **el algoritmo completo** al motor local: primero hay que
comprobar el aspecto a igual pose, distancia y expresión. La copia neutral para
inspección conserva la máscara en `_OUTLINE_MASK` pero **nuestro shader no la
usa**: una boca mejor en esa copia no demostraría por sí sola que sus máscaras
sean la causa; podrían influir pose, partes vecinas, materiales o conversión.

### Ensayo en el Zhezhi instalado (sin cambiar su GLB)

`tools/export-face-outline-mask.py` extrajo de la cara del LOD1 de encore.moe
el canal verde de `COL0` a
`assets/chars/zhezhi/face-outline-green.bin` (archivo local excluido de Git).
El ensayo no dio el aspecto de encore.moe, así que se retiró la referencia
del manifiesto local. El sidecar queda guardado para investigación pero **no
se aplica por defecto**. Antes de añadir el
atributo `outlineMaskGreen` al objeto de la cara, `src/engine/faceOutlineMask.js`
comprueba el número de vértices y las **3386 posiciones** contra el GLB
instalado. Si la verificación falla, el visor conserva el comportamiento
anterior. `COLOR_0`, texturas, malla y animaciones originales no se modifican.

Si se indica `outlineMask` en el manifiesto local, el contorno facial multiplica
el grosor por ese verde en vez de usar el `COLOR_0` blanco o recortar una zona.
Esto **solo ensaya el ancho por vértice**, no las normales especiales ni la
expansión en espacio de vista de encore.moe; resultó insuficiente para igualarlo.

### Segundo ensayo aislado: técnica del visor de encore.moe

El primero no se parecía a la referencia, y su entrada `outlineMask` se retiró
del manifiesto. Ahora el manifiesto local de Zhezhi apunta a
`assets/chars/zhezhi/face-outline-site.bin` (`outlineData`, también excluido de
Git). Se regenera con `tools/export-face-outline-mask.py --normal` desde el
`.uemodel` LOD1 guardado localmente. Además de las posiciones y el verde,
incluye las normales de contorno reconstruidas desde UV1 y la base
normal/tangente/binormal del modelo; se validan antes de tocar la geometría
en memoria. El GLB instalado y sus animaciones siguen intactos.

**Solo en «Encore · experimental»**, la cara usa esas normales y una expansión
en espacio de vista dependiente de profundidad, en lugar del desplazamiento
constante en píxeles y el recorte rectangular de boca. «WuWa», «Plano + WuWa»,
Warfarin y post-proceso conservan su comportamiento. Es una aproximación
separada, todavía no validada visualmente ni idéntica al shading/toon de la
página. Si falla la lectura/verificación, Encore vuelve al contorno anterior.

La referencia también permite observar **expresiones durante la animación**.
No hay que confundir cambios de la boca causados por expresiones con artefactos
del outline: comparar el mismo fotograma y la misma expresión. En el GLB local
de Zhezhi hay 127 animaciones y solo `Wulian01_Start_Curves` contiene una
pista glTF `weights` (morph targets). El visor dispone de controles manuales
de expresiones, pero `applyExpressionWeights()` actualmente impone esos valores
después del mixer en cada fotograma, incluso si un clip anima morphs. Por tanto,
no afirmar que nuestros clips reproduzcan automáticamente las expresiones que
se ven en encore.moe; habría que estudiar sus fuentes y definir un modo
«automático» separado de la mezcla manual antes de cambiar ese comportamiento.

Inspección local de la exportación `Zhezhi-UEmodel/R2T1ZhezhiMd10011/Model`
y, como contraste, `Lili/R2T1LiliMd10011/Model`. No son shaders
recuperados: son **parámetros exportados de instancias de material**.

## Hallazgo verificable

Los `MI_*_OL.json` son materiales específicos para el contorno. Los cinco de
Zhezhi (`Bangs`, `Down`, `Face`, `Hair`, `Up`) declaran
`Properties.BasePropertyOverrides.ShadingModel = MSM_ToonOutline`,
`bIsBackFace = true` y `RenderQueue = 250`. El sufijo `_OL` no está presente
en los ocho materiales del GLB exportado por FModel: el glTF contiene las
superficies ordinarias, **no una segunda pasada de outline lista para dibujar**.

| Pieza Zhezhi | `OutlineWidth` | `OutlineClipWidth` | `OutlineHoldDistance` | `OutlineColor.Hex` |
|---|---:|---:|---:|---|
| Bangs | 0.10 | 0.7 | — | `331A15` |
| Hair | 0.10 | 1.2 | — | — |
| Face | — | — | 2.0 | `6C5854` |
| Up | 0.12 | 1.5 | 2.5 | — |
| Down | 0.12 | 1.2 | 2.0 | — |

Una ausencia en el JSON **no implica valor cero**: puede heredarse del material
padre. Otros colores pueden depender de `OutlineColorTint` y de `MainTex`.

Además, las instancias activan `UseVertexGreen_OutlineWidth`; varias activan
`UseVertexColorB_InnerOutline`. Las ocho primitivas del GLB de Zhezhi
conservan `COLOR_0`, pero **en el GLB instalado de Zhezhi el canal verde es
255 en las ocho primitivas**, por lo que este export no aporta variación de
grosor con ese canal. `Face_OL` declara `InnerOutlineMulti = 500` y
`InnerOutlineOffset = 0.5`. En Lili aparecen los mismos indicadores:
`Hair_OL` fija `OutlineColor.Hex = 979A9B`, `OutlineWidth = 0.12`;
`Face_OL` fija `OutlineColor.Hex = 7C6560` y los ajustes de línea interior.

**Hallazgo posterior:** el `.uemodel` UEFormat anterior al GLB *sí* conserva
`COL0` de la cara: 3386 vértices, 134 valores diferentes tanto en verde como
en azul. Azul: 811 vértices a 0, 2104 a 255 y 471 intermedios. En el GLB
instalado `COLOR_0` es blanco en toda la cara, pero los 3386 vértices están
en el **mismo orden**: transformando posición UEFormat `(x,z,y) / 100`, el
error máximo al compararla con `POSITION` del GLB es `5.8e-8`. Por tanto,
podemos transferir los colores de cara del `.uemodel` al GLB sin mover ni
modificar vértices ni UVs; habría que hacerlo en un archivo nuevo y probar
visualmente qué máscara controla el defecto de la boca. No se ha parcheado
el GLB instalado todavía.

### Prueba aislada de la máscara facial

`tools/restore-face-outline-mask.py` crea un **GLB nuevo**, sin alterar el
original: adjunta el `COL0` del `.uemodel` como atributo personalizado
`_OUTLINE_MASK` solo a la sección `Face`. Verifica primero que coincidan todos
los vértices. No sustituye el `COLOR_0` blanco: hacerlo multiplicaría la
textura de la cara por una máscara oscura al abrir el GLB en un visor estándar.

Se probó el canal verde como modulador de ancho y el azul como factor de
visibilidad en la cáscara facial. Una captura a mayor distancia mostró una
mancha grande; después se aclaró que el defecto **varía con la distancia**,
por lo que aquella captura no prueba que la máscara lo empeorara.
Se retiró su uso experimental del visor; el GLB de prueba sigue intacto para
inspección, pero su `_OUTLINE_MASK` se ignora por ahora.

Se probó atenuar **solo el grosor** cuando el alto proyectado de la cara era
pequeño; la captura a distancia siguió mostrando la mancha. La prueba actual
conserva la cáscara facial y **recorta únicamente una franja local alrededor
de la boca** cuando la cara ocupa menos de ~110 píxeles físicos, con
histéresis de 10 píxeles para evitar parpadeos. La franja, en coordenadas
locales de Zhezhi, es `|x| < 0,045` y `1,34 < y < 1,38` metros.
Se usa el alto aproximado de la sección facial (0,1585 m).
Esto es un LOD visual provisional, no una interpretación literal de
`OutlineHoldDistance` del juego. El contorno del pelo y ropa y la textura
facial no cambian.
El archivo de prueba local es
`assets/chars/zhezhi/R2T1ZhezhiMd10011-outline-test.glb`; se puede arrastrar
al visor y comparar con el modelo instalado. Conserva 127 animaciones, malla,
texturas y el BIN original; únicamente añade el atributo de 3386 vértices.
No se registra ni reemplaza en el manifiesto.

Para regenerarlo con Blender + UEFormat instalados:

```powershell
blender --background --python tools/restore-face-outline-mask.py -- `
  "assets/chars/zhezhi/R2T1ZhezhiMd10011.glb" `
  "C:\...\R2T1ZhezhiMd10011.uemodel" `
  "assets/chars/zhezhi/zhezhi-outline-nueva-prueba.glb"
```

El material ordinario `MI_R2T1LiliMd10011Hair.json` declara
`MSM_ToonHair` y texturas `MainTex`, `MaskTex`, `TypeMask`, `HairUVMap`;
incluye parámetros para sombras, gradientes y brillos. Esto demuestra que
FModel expone pistas del *toon shading*, no su implementación completa.

## Qué falta para reproducirlo

`MSM_ToonOutline`, `bIsBackFace` y los canales de color sugieren una pasada
de caras traseras controlada por vértices, **pero el JSON no especifica su
fórmula ni unidades**, ni demuestra cómo se combina con el postproceso.
`OutlineWidth = 0.12` no debe convertirse directamente en 0.12 metros.
Una implementación web requeriría comparar con el juego: material/espesor
por pieza, espacio de expansión, oclusión, línea interior y distancia.
La exportación glTF por sí sola no porta el shader de Unreal.

## Confirmación con el RAW completo de Zhezhi

En `FModel/Output/Exports/Client/Content/Aki/Character/Role/FemaleM/Zhezhi/R2T1ZhezhiMd10011/Model/`, el
`R2T1ZhezhiMd10011.uasset` contiene referencias directas a las cinco
instancias `_OL` anteriores y a `MI_Eye_OL`. También declara nombres de
propiedad `SectionExtraMaterialMap`, `LODSectionExtraMaterialMap`,
`MaxOutlineLod`, `bHasVertexColors` y `bHasPerLODVertexColors`. Es evidencia
de asociación del outline a secciones de la malla y de datos de vértice;
la sola presencia de esos nombres **no da los valores de la tabla ni el
algoritmo exacto**. La exportación glTF ordinaria no contiene materiales `_OL`.

Las tablas de nombres de las instancias RAW identifican estos padres:

| Instancia | Ruta del material padre referenciado |
|---|---|
| `Bangs_OL`, `Hair_OL` | `/Game/Aki/Character/MaterialInstance/Outline/MI_HairOL_Default` |
| `Up_OL`, `Down_OL` | `/Game/Aki/Character/MaterialInstance/Outline/MI_CharacterOL_Default` |
| `Face_OL` | `/Game/Aki/Render/Shaders/Character/M_CharacterOutline` |
| `Hair` (sin `_OL`) | `/Game/Aki/Character/MaterialInstance/Material/MI_Char_Hair` |

**Actualización:** los padres ya están exportados en RAW en
`Output/Exports/Client/Content/Aki/Character/MaterialInstance/Outline/`
y `Output/Exports/Client/Content/Aki/Render/Shaders/Character/`.
`MI_HairOL_Default.uasset` y `MI_CharacterOL_Default.uasset` referencian
`M_CharacterOutline` como padre. Este último conserva nombres de expresiones
`MaterialExpressionMaterialFunctionCall`, `WorldPositionOffset`,
`bUsedWithOutline`, `MSM_ToonOutline`, `MaxOutlineWidth` y parámetros de
distancia/anchura. Su tabla de referencias incluye:

- `/Game/Aki/Render/Shaders/MaterialFunction/CharacterEffect/MF_ClipSpaceOutline`
- `/Game/Aki/Render/Shaders/MaterialFunction/CharacterEffect/MF_VertexColorAddtionalOutline`
- `/Game/Aki/Render/Shaders/MaterialFunction/Toon/MF_DecodeOutlineNormal`
- `/Game/Aki/Render/Shaders/MaterialFunction/CharacterEffect/MF_CharacterOutlineEffectTemp`

Esto respalda que existe una **ruta de outline en clip space y datos por vértice**,
pero referencias y nombres de expresión no prueban la fórmula exacta ni qué
ramas están activas. Las funciones se exportaron posteriormente; véase abajo.
`MI_Eye_OL` es una excepción importante: apunta a `M_Empty`, con
`MSM_ToonCommon`, no a `M_CharacterOutline`.

## Funciones RAW exportadas: límite de la información

Se exportaron también las carpetas `MaterialFunction/CharacterEffect` y
`MaterialFunction/Toon`. Están los pares `.uasset/.uexp` de
`MF_ClipSpaceOutline`, `MF_VertexColorAddtionalOutline`,
`MF_DecodeOutlineNormal` y `MF_CharacterOutlineEffectTemp`. Sin embargo, cada
uno de esos `.uasset` mide solo ~700–760 bytes y sus `.uexp` ~81–107 bytes;
en su tabla de nombres solo aparece la identidad de `MaterialFunction`, no
un grafo de expresiones ni código HLSL. La exportación RAW disponible **no
permite recuperar la fórmula** de esas funciones. El material principal
`M_CharacterOutline.uasset/.uexp` sí contiene más metadatos y referencias,
pero tampoco proporciona por sí solo una implementación portable. El siguiente
paso útil ya no es pedir más RAW de estas mismas funciones: sería reconstruir
un shader aproximado en el visor a partir de los parámetros y colores por
vértice y compararlo visualmente con WuWa.

## Prueba opcional en el visor

La opción **«WuWa · contorno aproximado (Zhezhi)»** en «Modo de render»
reutiliza la cáscara de caras traseras y el desplazamiento de pantalla del
modo Entintado, con anchos por pieza y los colores explícitos de `MI_*_OL`.
Cuando falta un color explícito usa un color oscuro derivado del material GLB,
no un valor heredado recuperado. No dibuja contorno en Eye/Glass/Star; el
original `MI_Eye_OL` apunta a `M_Empty`. Si otro export trae valores de verde
distintos de blanco, ese canal modula el ancho. En otros personajes usa el
contorno genérico. No reproduce las líneas interiores ni el shader original.

La opción independiente **«Plano + WuWa · prueba»** en el mismo selector
combina el material sin luces de «Referencia → Plano» con el contorno por
pieza anterior. El Plano original sigue intacto: al elegir un estilo de
Referencia este toma prioridad y, al volver a «Normal», reaparece el motor
de prueba. Cambiar el motor devuelve los materiales originales sin recargar
el GLB.

## Referencias locales

- `FModel/Output/Exports/Client/Content/Aki/Character/Role/FemaleM/Zhezhi-UEmodel/R2T1ZhezhiMd10011/Model/MI_R2T1ZhezhiMd10011Hair_OL.json`
- Mismo directorio: `MI_R2T1ZhezhiMd10011Face_OL.json`, `MI_R2T1ZhezhiMd10011Bangs_OL.json` y `R2T1ZhezhiMd10011.glb`.
- `FModel/Output/Exports/Client/Content/Aki/Character/Role/FemaleMS/Lili/R2T1LiliMd10011/Model/MI_R2T1LiliMd10011Hair_OL.json`
- Mismo directorio: `MI_R2T1LiliMd10011Hair.json`, `MI_R2T1LiliMd10011Face_OL.json`.
