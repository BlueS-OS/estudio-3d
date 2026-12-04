"""Saca una animación `.ueanim` a un GLB ligero (solo esqueleto + clip).

Sirve para añadir al visor clips que no vienen dentro del GLB del personaje sin
volver a exportar malla ni texturas (el GLB de Zhezhi ya pesa 87 MB):

  blender -b -P tools/ueanim-to-glb.py -- `
      --model ".../R2T1ZhezhiMd10011.uemodel" `
      --anim ".../Run_F.ueanim" `
      --out "assets/chars/zhezhi/extra/Run_F.glb"

El GLB resultante contiene un armature con los mismos nombres de hueso que el
modelo, así que en three.js el clip se puede reproducir sobre el esqueleto ya
cargado (se enlaza por nombre de hueso, no por índice).

Reutiliza el importador de `tools/ueformat-to-glb.py` para que los huesos, la
escala y los tiempos coincidan con el modelo principal.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import sys
from pathlib import Path

import bpy


HERE = Path(__file__).resolve().parent


def load_converter():
    """Carga `ueformat-to-glb.py` como módulo (tiene guard __main__)."""
    spec = importlib.util.spec_from_file_location("ueformat_to_glb", HERE / "ueformat-to-glb.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(prog="ueanim-to-glb")
    parser.add_argument("--model", required=True, help=".uemodel/.glb del mismo esqueleto")
    parser.add_argument("--anim", nargs="+", required=True, help="archivo .ueanim o carpeta")
    parser.add_argument("--out", required=True)
    parser.add_argument("--scale", type=float, default=0.01)
    parser.add_argument("--fps", type=float, default=30.0)
    parser.add_argument("--no-morph", action="store_true")
    parser.add_argument("--report")
    return parser.parse_args(argv)


def collect_anims(items: list[str]) -> list[Path]:
    files: list[Path] = []
    for item in items:
        candidate = Path(item).expanduser()
        if candidate.is_dir():
            files.extend(sorted(candidate.rglob("*.ueanim")))
        elif candidate.exists():
            files.append(candidate)
        else:
            print(f"[wuwa] AVISO: no existe {candidate}", flush=True)
    return files


def drop_everything_but_armature(armature) -> None:
    """El GLB solo lleva huesos: fuera mallas, sockets y ayudantes."""
    for obj in list(bpy.context.scene.objects):
        if obj is not armature:
            bpy.data.objects.remove(obj, do_unlink=True)
    for datablock in list(bpy.data.meshes):
        if datablock.users == 0:
            bpy.data.meshes.remove(datablock)
    for datablock in list(bpy.data.materials):
        if datablock.users == 0:
            bpy.data.materials.remove(datablock)
    for datablock in list(bpy.data.images):
        if datablock.users == 0:
            bpy.data.images.remove(datablock)


def main() -> int:
    args = parse_args()
    conv = load_converter()
    model = Path(args.model).expanduser()
    out = Path(args.out).expanduser()

    if not model.exists():
        conv.log(f"no existe el modelo: {model}")
        return 2

    anims = collect_anims(args.anim)
    if not anims:
        conv.log("no encontré ningún .ueanim")
        return 2

    conv.reset_scene(args.fps)
    UEFormatImport, options = conv.load_ueformat()

    armature = conv.import_model(UEFormatImport, options, model, args.scale, not args.no_morph)
    if not armature:
        conv.log("el modelo no trajo armature")
        return 3
    conv.log(f"armature: {armature.name} · {len(armature.data.bones)} huesos")

    clips = conv.import_anims(UEFormatImport, options, armature, anims, args.fps)
    if not clips:
        conv.log("ningún clip se pudo importar")
        return 3

    drop_everything_but_armature(armature)
    conv.tidy_actions()
    out.parent.mkdir(parents=True, exist_ok=True)
    conv.export_glb(out)

    if not out.exists():
        conv.log("Blender no generó el GLB")
        return 4

    summary = conv.read_glb_summary(out)
    report = {
        "model": str(model),
        "output": str(out),
        "bytes": out.stat().st_size,
        "scale": args.scale,
        "fps": args.fps,
        "armature": armature.name,
        "bones": len(armature.data.bones),
        "clips": clips,
        "glb_animations": summary.get("animations", []),
        "nodes": summary.get("nodes", 0),
    }
    if args.report:
        Path(args.report).expanduser().write_text(
            json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8"
        )

    conv.log(
        f"listo: {out} · {out.stat().st_size / 1e6:.2f} MB · "
        f"{len(summary.get('animations', []))} animación(es) · {summary.get('nodes', 0)} nodos"
    )
    for animation in summary.get("animations", []):
        conv.log(f"  · {animation['name']} ({animation['seconds']}s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
