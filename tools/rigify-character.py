"""
Genera un rig Rigify para un personaje de Estudio 3D.

Usa el addon ya instalado `wuwa_character_setup` (Akatsuki / fnoji), que sabe
renombrar el esqueleto de Unreal al del metarig humano, generar el rig de
Rigify y conservar los pesos (incluidos pelo, falda y cintas) mediante los
huesos ORG-.

Uso (lo normal es llamarlo desde tools/wuwa.mjs rig):
    blender --background --python tools/rigify-character.py -- \
        --glb "assets/chars/zhezhi/R2T1ZhezhiMd10011.glb" \
        --out "assets/chars/zhezhi/zhezhi-rig.blend"

Opcional:
    --only-mesh "R2T1ZhezhiMd10011_LOD0.002"   forzar la malla del personaje
    --keep                                     no borrar la escena antes de importar

Requisitos: Blender con el addon "WuWa Character Setup" instalado y Rigify
disponible (viene con Blender). El script lo activa solo.
"""

import argparse
import os
import sys

import bpy


ADDON_CANDIDATES = (
    "bl_ext.user_default.wuwa_character_setup",
    "wuwa_character_setup",
)


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--glb", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--only-mesh", default=None)
    parser.add_argument("--keep", action="store_true")
    return parser.parse_args(argv)


def enable_addon(module):
    try:
        bpy.ops.preferences.addon_enable(module=module)
        return True
    except Exception as exc:  # noqa: BLE001 - Blender lanza RuntimeError
        print(f"[rig] no pude activar {module}: {exc}")
        return False


def main():
    args = parse_args()

    if not enable_addon("rigify"):
        print("[rig] ERROR: Rigify no está disponible en este Blender.")
        return 2

    addon_ready = False
    for module in ADDON_CANDIDATES:
        if enable_addon(module):
            addon_ready = True
            break
    if not addon_ready or not hasattr(bpy.ops.shader, "rigify_armature"):
        print(
            "[rig] ERROR: falta el addon 'WuWa Character Setup'.\n"
            "      Instálalo desde https://github.com/fnoji/Blender-WuWa-Character-Setup\n"
            "      (Edit > Preferences > Get Extensions, o instala el .zip)."
        )
        return 2

    if not args.keep:
        bpy.ops.object.select_all(action="SELECT")
        bpy.ops.object.delete(use_global=False)

    print(f"[rig] importando {args.glb}")
    bpy.ops.import_scene.gltf(filepath=args.glb)

    armatures = [obj for obj in bpy.data.objects if obj.type == "ARMATURE"]
    armature = None
    for obj in armatures:
        if obj.name.startswith(("R2T1", "NHT1", "NH_", "MB1", "ML1", "NA0", "NM0")):
            armature = obj
            break
    if armature is None:
        # Reserva: la armadura con más huesos (el personaje, no un helper).
        armatures.sort(key=lambda obj: len(obj.data.bones), reverse=True)
        armature = armatures[0] if armatures else None

    if armature is None:
        print("[rig] ERROR: el GLB no contiene ninguna armadura.")
        return 1

    # El addon decide el tipo de modelo por esta propiedad; forzarla permite
    # usar el rig con personajes cuyo nombre no empiece por R2T1.
    if not armature.get("ww_model_prefix"):
        armature["ww_model_prefix"] = "R2T1"

    print(f"[rig] armadura {armature.name!r} ({len(armature.data.bones)} huesos)")

    # El importador glTF deja la última animación aplicada a la armadura. Si
    # Rigify se genera en esa pose, el rig nace deformado (154 huesos con pose
    # no nula). Se limpia la animación y la pose para partir del bind pose.
    if armature.animation_data:
        armature.animation_data_clear()
    bpy.ops.object.select_all(action="DESELECT")
    armature.select_set(True)
    bpy.context.view_layer.objects.active = armature
    bpy.ops.object.mode_set(mode="POSE")
    bpy.ops.pose.select_all(action="SELECT")
    bpy.ops.pose.transforms_clear()
    bpy.ops.object.mode_set(mode="OBJECT")

    bpy.ops.object.select_all(action="DESELECT")
    armature.select_set(True)
    bpy.context.view_layer.objects.active = armature

    result = bpy.ops.shader.rigify_armature()
    print(f"[rig] operador: {result}")

    rig = None
    for obj in bpy.data.objects:
        if obj.type == "ARMATURE" and obj.name.startswith("RIG-"):
            rig = obj
            break
    if rig is None:
        print("[rig] ERROR: no se creó ninguna armadura RIG-*.")
        return 1

    mesh = None
    if args.only_mesh:
        mesh = bpy.data.objects.get(args.only_mesh)
    if mesh is None:
        for obj in bpy.data.objects:
            if obj.type != "MESH" or obj.name.startswith(("WGT-", "ORG-")):
                continue
            for modifier in obj.modifiers:
                if modifier.type == "ARMATURE" and modifier.object == rig:
                    mesh = obj
                    break
            if mesh:
                break

    bones = {bone.name for bone in rig.data.bones}
    groups = [group.name for group in mesh.vertex_groups] if mesh else []
    orphans = [name for name in groups if name not in bones]
    weighted = set()
    if mesh:
        for vertex in mesh.data.vertices:
            for group in vertex.groups:
                if group.weight > 0.01:
                    weighted.add(mesh.vertex_groups[group.group].name)
    weighted_orphans = [name for name in weighted if name not in bones]

    print(
        f"[rig] OK rig={rig.name} huesos={len(bones)} "
        f"deform={len([b for b in rig.data.bones if b.use_deform])} "
        f"malla={mesh.name if mesh else '?'} grupos={len(groups)} "
        f"huerfanos={len(orphans)} con_peso_sin_hueso={len(weighted_orphans)}"
    )
    if orphans:
        print(f"[rig] AVISO: grupos sin hueso: {orphans[:12]}")
    if weighted_orphans:
        print(f"[rig] AVISO: pesos sin hueso: {weighted_orphans[:12]}")

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(args.out))
    print(f"[rig] guardado {args.out} ({os.path.getsize(args.out) / (1024 * 1024):.1f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
