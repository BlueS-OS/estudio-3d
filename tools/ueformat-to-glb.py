"""Convierte un export de FModel (UEFormat) en un GLB con animaciones.

Se ejecuta con Blender en modo headless:

    blender.exe --background --python tools/ueformat-to-glb.py -- ^
        --model  C:\ruta\SKM_Zhezhi.uemodel ^
        --anim-dir C:\ruta\Animaciones ^
        --out    assets\chars\zhezhi\zhezhi.glb

Por qué existe: FModel exporta la malla a glTF, pero **nunca** mete los clips dentro
del glTF. Con `Mesh Format = UEFormat` sí escribe `.uemodel` y `.ueanim`; este script
los importa con el addon UEFormat, los junta en un solo armature y exporta un GLB con
una animación por `.ueanim`.

Opciones:
  --model         .glb/.gltf (con texturas) o .uemodel — obligatorio
  --anim          uno o varios .ueanim (se puede repetir)
  --anim-dir      carpeta con .ueanim (se recorren las subcarpetas)
  --materials-from  glTF/GLB del que sacar materiales y texturas (para .uemodel)
  --texture-size  reduce las texturas a NxN píxeles (0 = tamaño original)
  --only          filtra animaciones por nombre (subcadena, sin distinguir mayúsculas)
  --no-dedupe     no unifica los pares montaje/secuencia (AM_X + X)
  --out           destino .glb — obligatorio
  --scale         0.01 por defecto (Unreal trabaja en cm)
  --fps           30 por defecto; ajusta los keyframes de cada clip a esta tasa
  --no-morph      no importar morph targets
  --report        ruta de un JSON con el resumen de la conversión
"""

from __future__ import annotations

import argparse
import importlib
import json
import re
import struct
import sys
from pathlib import Path

import bpy


# ---------------------------------------------------------------- argumentos


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(prog="ueformat-to-glb")
    parser.add_argument("--model", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--anim", nargs="*", default=[])
    parser.add_argument("--anim-dir")
    parser.add_argument("--materials-from", dest="materials_from")
    parser.add_argument("--texture-size", dest="texture_size", type=int, default=0)
    parser.add_argument("--only", nargs="*", default=None)
    parser.add_argument("--no-dedupe", dest="no_dedupe", action="store_true")
    parser.add_argument("--scale", type=float, default=0.01)
    parser.add_argument("--fps", type=float, default=30.0)
    parser.add_argument("--no-morph", action="store_true")
    parser.add_argument("--report")
    return parser.parse_args(argv)


def log(message: str) -> None:
    print(f"[wuwa] {message}", flush=True)


# ---------------------------------------------------------------- addon


def load_ueformat():
    """Devuelve (UEFormatImport, options) resolviendo el nombre real del addon."""
    import addon_utils

    names = [m.__name__ for m in addon_utils.modules() if m.__name__.endswith("io_scene_ueformat")]
    if not names:
        raise SystemExit(
            "No encuentro el addon UEFormat. Instálalo con:\n"
            "  blender --command extension install-file --repo user_default --enable io_scene_ueformat.zip"
        )

    name = names[0]
    _loaded, enabled = addon_utils.check(name)
    if not enabled:
        log(f"activando {name}")
        addon_utils.enable(name, default_set=True)

    context = importlib.import_module(f"{name}.importer.import_context")
    options = importlib.import_module(f"{name}.options")
    return context.UEFormatImport, options


# ---------------------------------------------------------------- escena


def reset_scene(fps: float) -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = int(round(fps))
    scene.render.fps_base = 1.0
    scene.frame_start = 1
    scene.frame_end = 2


def find_armature(obj):
    if obj is None:
        return None
    if obj.type == "ARMATURE":
        return obj
    for child in obj.children_recursive:
        if child.type == "ARMATURE":
            return child
    if obj.parent and obj.parent.type == "ARMATURE":
        return obj.parent
    for modifier in getattr(obj, "modifiers", []):
        if modifier.type == "ARMATURE" and modifier.object:
            return modifier.object
    return None


def import_donor_materials(path: Path) -> dict:
    """Importa un glTF/GLB solo para quedarse con sus materiales y texturas.

    FModel exporta la malla a glTF con materiales y texturas, pero los `.uemodel` de
    UEFormat llegan sin texturas. Truco: importar primero el glTF, borrar su geometría
    y dejar los materiales en `bpy.data`. Al importar después el `.uemodel`, el addon
    busca materiales por nombre y reutiliza estos, que ya tienen texturas.
    """
    existing = {obj.as_pointer() for obj in bpy.context.scene.objects}
    actions_before = {action.as_pointer() for action in bpy.data.actions}

    log(f"materiales de {path.name}")
    bpy.ops.import_scene.gltf(filepath=str(path))

    donor_objects = [obj for obj in bpy.context.scene.objects if obj.as_pointer() not in existing]
    materials = {}
    for obj in donor_objects:
        for slot in getattr(obj, "material_slots", []):
            if slot.material:
                materials.setdefault(slot.material.name.split(".")[0].lower(), slot.material)

    # Las animaciones del glTF no nos sirven: las buenas son las .ueanim.
    for action in [a for a in bpy.data.actions if a.as_pointer() not in actions_before]:
        bpy.data.actions.remove(action)
    for obj in donor_objects:
        bpy.data.objects.remove(obj, do_unlink=True)

    log(f"  {len(materials)} material(es) retenidos: {', '.join(sorted(materials)[:6])}")
    return materials


# ---------------------------------------------------------------- texturas (MI_*.json)


def texture_ref(entry) -> str | None:
    """Saca el nombre del asset de un `{"ObjectName": "Texture2D'T_..."}`."""
    if not entry:
        return None
    raw = str(entry.get("ObjectName") or "")
    if "'" in raw:
        raw = raw.split("'")[1]
    return raw.split(".")[0] or None


def resolve_texture(name: str | None, index: dict[str, Path]) -> Path | None:
    if not name:
        return None
    found = index.get(name.lower())
    if found:
        return found
    # FModel a veces recorta el sufijo del asset (T_..._2 en vez de T_..._N).
    trimmed = re.match(r"^(.*)_\d+$", name)
    if trimmed:
        return index.get((trimmed.group(1) + "_n").lower())
    return None


def pick_texture(textures: dict, keys: tuple[str, ...], index: dict[str, Path]) -> Path | None:
    for key in keys:
        path = resolve_texture(texture_ref(textures.get(key)), index)
        if path:
            return path
    return None


def load_image(path: Path, non_color: bool = False, max_size: int = 0):
    image = bpy.data.images.load(str(path), check_existing=True)
    if non_color and image.colorspace_settings.name != "Non-Color":
        image.colorspace_settings.name = "Non-Color"
    if max_size:
        width, height = image.size
        longest = max(width, height)
        if longest > max_size:
            ratio = max_size / longest
            image.scale(max(1, round(width * ratio)), max(1, round(height * ratio)))
    return image


def build_material(mat, diffuse: Path | None, normal: Path | None, max_size: int) -> int:
    """Principled BSDF con difusa + normal. Devuelve cuántas texturas enlazó."""
    mat.use_nodes = True
    tree = mat.node_tree
    tree.nodes.clear()

    output = tree.nodes.new("ShaderNodeOutputMaterial")
    output.location = (600, 0)
    principled = tree.nodes.new("ShaderNodeBsdfPrincipled")
    principled.location = (300, 0)
    tree.links.new(principled.outputs["BSDF"], output.inputs["Surface"])

    principled.inputs["Metallic"].default_value = 0.0
    principled.inputs["Roughness"].default_value = 0.7

    linked = 0
    if diffuse:
        tex = tree.nodes.new("ShaderNodeTexImage")
        tex.location = (-360, 220)
        tex.image = load_image(diffuse, max_size=max_size)
        tree.links.new(tex.outputs["Color"], principled.inputs["Base Color"])
        linked += 1
    else:
        # Sin difusa exportada: gris cálido para que no salga negro.
        principled.inputs["Base Color"].default_value = (0.78, 0.75, 0.70, 1.0)

    if normal:
        tex = tree.nodes.new("ShaderNodeTexImage")
        tex.location = (-560, -220)
        tex.image = load_image(normal, non_color=True, max_size=max_size)
        mapping = tree.nodes.new("ShaderNodeNormalMap")
        mapping.location = (-220, -220)
        tree.links.new(tex.outputs["Color"], mapping.inputs["Color"])
        tree.links.new(mapping.outputs["Normal"], principled.inputs["Normal"])
        linked += 1

    return linked


def assign_textures_from_json(folder: Path, max_size: int = 0) -> tuple[int, int]:
    """Texturiza los materiales del `.uemodel` a partir de los `MI_*.json` de FModel.

    Los `.uemodel` llegan sin texturas: FModel escribe los materiales como JSON al
    lado del modelo y las texturas como PNG sueltos. Aquí se reconstruye un material
    Principled por cada `MI_<nombre>.json` usando `MainTex` (difusa) y
    `Normal_Roughness_Metallic` / `PM_Normals` (normales).

    Ojo: el alfa de estas difusas es una máscara de ruido (dithering), no un recorte,
    así que se ignora a propósito y los materiales quedan opacos.
    """
    if not folder.is_dir():
        return 0, 0

    sources = {p.stem.lower(): p for p in folder.glob("MI_*.json")}
    index = {p.stem.lower(): p for p in folder.glob("*.png")}
    if not sources or not index:
        return 0, 0

    materials = 0
    textures = 0
    for mat in bpy.data.materials:
        source = sources.get(mat.name.split(".")[0].lower())
        if not source:
            continue
        try:
            data = json.loads(source.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            log(f"AVISO {source.name}: {error}")
            continue

        slots = {str(name).lower(): entry for name, entry in (data.get("Textures") or {}).items()}
        diffuse = pick_texture(slots, ("maintex", "pm_diffuse"), index)
        normal = pick_texture(slots, ("normal_roughness_metallic", "pm_normals"), index)

        linked = build_material(mat, diffuse, normal, max_size)
        materials += 1
        textures += linked
        detail = f"{diffuse.name if diffuse else 'sin difusa'}"
        if normal:
            detail += f" + {normal.name}"
        log(f"material {mat.name}: {detail}")

    return materials, textures


def import_model(UEFormatImport, options, path: Path, scale: float, morph: bool):
    if path.suffix.lower() in {".glb", ".gltf"}:
        log(f"modelo glTF: {path.name}")
        bpy.ops.import_scene.gltf(filepath=str(path))
        armatures = [o for o in bpy.context.scene.objects if o.type == "ARMATURE"]
        return armatures[0] if armatures else None

    log(f"modelo UEFormat: {path.name}")
    opts = options.UEModelOptions(
        scale_factor=scale,
        import_morph_targets=morph,
        import_sockets=True,
    )
    created = UEFormatImport(opts).import_file(str(path))
    return find_armature(created)


# ---------------------------------------------------------------- animaciones


def rescale_action(action, factor: float) -> None:
    if abs(factor - 1.0) < 1e-6:
        return
    for curve in action.fcurves:
        for key in curve.keyframe_points:
            key.co.x *= factor
            key.handle_left.x *= factor
            key.handle_right.x *= factor
        curve.update()


def import_anims(UEFormatImport, options, armature, files, scene_fps):
    opts = options.UEAnimOptions(override_skeleton=armature, link=True)
    importer = UEFormatImport(opts)
    clips = []

    for path in files:
        try:
            action, dto = importer.import_file_with_dto(str(path))
        except Exception as error:  # un clip roto no debe tumbar el resto
            log(f"AVISO {path.name}: {error}")
            continue

        if action is None:
            log(f"AVISO {path.name}: el addon no creó ninguna acción")
            continue

        action.name = path.stem
        action.use_fake_user = True

        # El DTO guarda la información de tiempo en .metadata, no en la raíz.
        metadata = getattr(dto, "metadata", None)
        clip_fps = float(getattr(metadata, "frames_per_second", 0) or 0)
        frames = int(getattr(metadata, "num_frames", 0) or 0)
        seconds = frames / clip_fps if clip_fps > 0 and frames else 0.0

        # Unreal guarda frames enteros a la tasa del clip; Blender los interpreta a la
        # tasa de la escena, así que estiramos/encogemos cuando no coinciden.
        if clip_fps > 0:
            rescale_action(action, scene_fps / clip_fps)
        clips.append(
            {
                "name": action.name,
                "file": path.name,
                "frames": frames,
                "fps": clip_fps,
                "seconds": round(seconds, 3),
            }
        )
        log(f"clip {action.name}: {frames} frames @ {clip_fps:g} fps")

    return clips


def dedupe_twins(files: list[Path]) -> list[Path]:
    """FModel exporta el montaje (`AM_X`) y su secuencia (`X`) por duplicado.

    Nos quedamos con un solo archivo por nombre normalizado, prefiriendo el nombre sin
    el prefijo `AM_` (queda más limpio en el panel de animaciones).
    """
    best: dict[str, Path] = {}
    for file in sorted(files, key=lambda path: (path.stem.startswith("AM_"), len(path.stem), str(path))):
        key = file.stem.lower()
        if key.startswith("am_"):
            key = key[3:]
        best.setdefault(key, file)
    return [best[key] for key in sorted(best)]


def tidy_actions() -> None:
    """Deja un único usuario por acción para que el exportador no las duplique."""
    for action in bpy.data.actions:
        action.use_fake_user = True


def material_stats(meshes) -> tuple[int, int]:
    used = {}
    for obj in meshes:
        for slot in obj.material_slots:
            if slot.material:
                used[slot.material.name] = slot.material

    textured = sum(
        1
        for mat in used.values()
        if mat.use_nodes and any(node.type == "TEX_IMAGE" and node.image for node in mat.node_tree.nodes)
    )
    return len(used), textured


# ---------------------------------------------------------------- export


def export_glb(path: Path) -> None:
    props = set(bpy.ops.export_scene.gltf.get_rna_type().properties.keys())
    wanted = {
        "filepath": str(path),
        "export_format": "GLB",
        "use_selection": False,
        "export_apply": False,
        "export_yup": True,
        "export_texcoords": True,
        "export_normals": True,
        "export_tangents": False,
        "export_materials": "EXPORT",
        "export_skins": True,
        "export_morph": True,
        "export_morph_normal": True,
        "export_animations": True,
        "export_animation_mode": "ACTIONS",
        "export_nla_strips": False,
        "export_bake_animation": False,
        "export_frame_range": False,
        "export_force_sampling": True,
        "export_optimize_animation_size": True,
        "export_optimize_animation_keep_anim_armature": True,
        "export_anim_slide_to_zero": True,
        "export_negative_frame": "SLIDE",
        "export_current_frame": False,
        "export_extras": False,
        "export_cameras": False,
        "export_lights": False,
    }
    kwargs = {key: value for key, value in wanted.items() if key in props or key == "filepath"}
    log(f"exportando {path.name}")
    bpy.ops.export_scene.gltf(**kwargs)


def read_glb_summary(path: Path) -> dict:
    """Lee la cabecera del GLB para comprobar nombres y duración de los clips."""
    with path.open("rb") as handle:
        magic, _version, _length = struct.unpack("<III", handle.read(12))
        if magic != 0x46546C67:
            return {}
        chunk_length, chunk_type = struct.unpack("<II", handle.read(8))
        if chunk_type != 0x4E4F534A:
            return {}
        data = json.loads(handle.read(chunk_length).decode("utf-8"))

    animations = []
    accessors = data.get("accessors", [])
    for animation in data.get("animations", []):
        longest = 0.0
        for sampler in animation.get("samplers", []):
            accessor = accessors[sampler["input"]] if sampler["input"] < len(accessors) else None
            if accessor and accessor.get("max"):
                longest = max(longest, float(accessor["max"][0]))
        animations.append({"name": animation.get("name", ""), "seconds": round(longest, 3)})

    return {
        "meshes": len(data.get("meshes", [])),
        "materials": len(data.get("materials", [])),
        "nodes": len(data.get("nodes", [])),
        "animations": animations,
    }


# ---------------------------------------------------------------- main


def main() -> int:
    args = parse_args()
    model = Path(args.model).expanduser()
    out = Path(args.out).expanduser()

    if not model.exists():
        log(f"no existe el modelo: {model}")
        return 2

    reset_scene(args.fps)
    UEFormatImport, options = load_ueformat()

    if args.model.lower().endswith(".uemodel") and not args.materials_from:
        log("materiales: se texturizan desde los MI_*.json de la carpeta del modelo")
    if args.materials_from:
        import_donor_materials(Path(args.materials_from).expanduser())

    armature = import_model(UEFormatImport, options, model, args.scale, not args.no_morph)
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if not meshes:
        log("el modelo no trajo ninguna malla")
        return 3

    if model.suffix.lower() == ".uemodel" and not args.materials_from:
        found, linked = assign_textures_from_json(model.parent, args.texture_size)
        if found:
            log(f"texturas: {found} material(es), {linked} textura(s) enlazadas")
        else:
            log("AVISO: no encontré MI_*.json junto al modelo; usa --materials-from")
    if armature:
        log(f"armature: {armature.name} · {len(armature.data.bones)} huesos")
    else:
        log("AVISO: el modelo no tiene armature; sin él no se pueden importar los .ueanim")

    files: list[Path] = []
    for item in args.anim:
        candidate = Path(item).expanduser()
        if candidate.is_dir():
            files.extend(sorted(candidate.rglob("*.ueanim")))
        else:
            files.append(candidate)
    if args.anim_dir:
        files.extend(sorted(Path(args.anim_dir).expanduser().rglob("*.ueanim")))

    seen = set()
    unique = []
    for file in files:
        key = str(file.resolve()).lower()
        if key not in seen and file.exists():
            seen.add(key)
            unique.append(file)
        elif not file.exists():
            log(f"AVISO: no existe {file}")

    if args.only:
        wanted = [token.lower() for token in args.only]
        unique = [f for f in unique if any(token in f.name.lower() for token in wanted)]
    elif not args.no_dedupe:
        before = len(unique)
        unique = dedupe_twins(unique)
        if before != len(unique):
            log(f"duplicados montaje/secuencia: {before} → {len(unique)} archivos")

    clips = []
    if unique and armature:
        clips = import_anims(UEFormatImport, options, armature, unique, args.fps)
    elif unique and not armature:
        log("se omiten las animaciones: no hay armature")

    tidy_actions()
    out.parent.mkdir(parents=True, exist_ok=True)
    export_glb(out)

    if not out.exists():
        log("Blender no generó el GLB")
        return 4

    summary = read_glb_summary(out)
    material_count, textured_count = material_stats(meshes)
    report = {
        "model": str(model),
        "output": str(out),
        "bytes": out.stat().st_size,
        "scale": args.scale,
        "fps": args.fps,
        "armature": armature.name if armature else None,
        "bones": len(armature.data.bones) if armature else 0,
        "meshes": summary.get("meshes", len(meshes)),
        "materials": summary.get("materials", material_count),
        "materials_used": material_count,
        "materials_textured": textured_count,
        "imported": clips,
        "glb_animations": summary.get("animations", []),
    }

    if textured_count == 0 and model.suffix.lower() == ".uemodel" and not args.materials_from:
        log("AVISO: los materiales del .uemodel quedaron sin textura; revisa los MI_*.json")
    else:
        log(f"materiales: {material_count} ({textured_count} con textura)")

    log(f"listo: {out} · {out.stat().st_size / 1e6:.1f} MB · {len(summary.get('animations', []))} animación(es)")
    for animation in summary.get("animations", []):
        log(f"  · {animation['name']} ({animation['seconds']}s)")

    if args.report:
        Path(args.report).expanduser().write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
        log(f"informe: {args.report}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
