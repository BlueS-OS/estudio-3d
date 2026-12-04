"""Mide cuánto se mueven los huesos de física (pelo/cintas/falda) en un .ueanim.

Uso:
  blender -b -P tools/anim-report.py -- --model "...uemodel" --anim "..." [--anim ...]
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import math
import sys
from pathlib import Path

import bpy


HERE = Path(__file__).resolve().parent


def load_converter():
    spec = importlib.util.spec_from_file_location("ueformat_to_glb", HERE / "ueformat-to-glb.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser(prog="anim-report")
    p.add_argument("--model", required=True)
    p.add_argument("--anim", nargs="+", required=True)
    p.add_argument("--scale", type=float, default=0.01)
    p.add_argument("--fps", type=float, default=30.0)
    p.add_argument("--out")
    return p.parse_args(argv)


FAMILIES = ("Hair", "Piao", "Skirt", "Chest")


def family_of(name: str) -> str:
    for family in FAMILIES:
        if family.lower() in name.lower():
            return family.lower()
    return "body"


def curve_groups(action):
    """Agrupa fcurves por hueso: {'Bone_Hair031_L': {0: fcurve, 1: ..., }}."""
    groups: dict[str, dict[int, object]] = {}
    for curve in action.fcurves:
        if "rotation_quaternion" not in curve.data_path:
            continue
        bone = curve.data_path.split('"')[1] if '"' in curve.data_path else ""
        groups.setdefault(bone, {})[curve.array_index] = curve
    return groups


def swing_degrees(curves) -> float:
    """Máximo ángulo entre la primera muestra y cualquier otra del clip."""
    if len(curves) < 4:
        return 0.0
    times = sorted({round(k.co.x, 5) for c in curves.values() for k in c.keyframe_points})
    if not times:
        return 0.0
    samples = []
    for t in times:
        q = [curves[i].evaluate(t) if i in curves else 0.0 for i in range(4)]
        norm = math.sqrt(sum(v * v for v in q)) or 1.0
        samples.append([v / norm for v in q])
    base = samples[0]
    worst = 0.0
    for q in samples:
        dot = min(1.0, abs(sum(a * b for a, b in zip(base, q))))
        worst = max(worst, math.degrees(2 * math.acos(dot)))
    return worst


def analyse(action, scene_fps):
    groups = curve_groups(action)
    per_family = {name: [] for name in ("hair", "piao", "skirt", "chest")}
    for bone, curves in groups.items():
        fam = family_of(bone)
        if fam == "body":
            continue
        per_family[fam].append(swing_degrees(curves))

    report = {}
    for fam, values in per_family.items():
        if not values:
            continue
        values.sort()
        report[fam] = {
            "bones": len(values),
            "movingOver2deg": sum(1 for v in values if v > 2),
            "maxDeg": round(values[-1], 1),
            "medianDeg": round(values[len(values) // 2], 2),
        }

    frames = sorted({round(k.co.x, 4) for c in action.fcurves for k in c.keyframe_points})
    seconds = (frames[-1] - frames[0]) / scene_fps if len(frames) > 1 else 0.0
    return {
        "name": action.name,
        "bonesWithCurves": len(groups),
        "seconds": round(seconds, 3),
        "families": report,
    }


def main() -> int:
    args = parse_args()
    conv = load_converter()
    conv.reset_scene(args.fps)
    UEFormatImport, options = conv.load_ueformat()
    model = Path(args.model).expanduser()
    armature = conv.import_model(UEFormatImport, options, model, args.scale, False)
    if not armature:
        conv.log("sin armature")
        return 2

    files = []
    for item in args.anim:
        candidate = Path(item).expanduser()
        files.extend(sorted(candidate.rglob("*.ueanim")) if candidate.is_dir() else [candidate])
    clips = conv.import_anims(UEFormatImport, options, armature, files, args.fps)

    action_by_name = {}
    for action in bpy.data.actions:
        action_by_name[action.name] = action

    reports = []
    for clip in clips:
        action = action_by_name.get(clip["name"])
        if action is None:
            continue
        reports.append(analyse(action, args.fps))

    print("RESULT " + json.dumps(reports, ensure_ascii=False), flush=True)
    if args.out:
        Path(args.out).write_text(json.dumps(reports, indent=2, ensure_ascii=False), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
