"""Extrae el verde de COL0 facial a un sidecar, sin cambiar el GLB.

blender --background --python tools/export-face-outline-mask.py -- \
  MODELO.uemodel assets/chars/zhezhi/face-outline-green.bin
"""

import addon_utils
import importlib
from pathlib import Path
import struct
import sys

import numpy as np


def read_outline_normals(body, lod, used, name):
    """Oct-UV1 en base TBN, como la aproximación pública del visor encore."""
    attrs = importlib.import_module(f'{name}.importer.deserialize.attributes')
    lods = next(payload for key, payload in attrs.iter_attributes(body) if key == 'LODS')
    if lods.read_int() != 1 or lods.read_fstring() != lod.name:
        raise ValueError('El sidecar requiere exactamente el LOD exportado.')
    tangent = signs = None
    for key, payload in attrs.iter_attributes(lods):
        if key == 'TANGENTS':
            count = payload.read_int()
            tangent = np.array(payload.read_float_vector(count * 3)).reshape(count, 3)
        elif key == 'NORMALS':
            count = payload.read_int()
            signs = np.array(payload.read_float_vector(count * 4)).reshape(count, 4)[:, 0]
    if tangent is None or signs is None or len(tangent) != len(lod.vertices):
        raise ValueError('Faltan tangentes o signos binormales en el UEFormat.')
    # La página refleja el eje Y del UEFormat y luego gira el modelo al eje Y
    # vertical. El GLB local usa (x,z,y); pasar la normal a esa misma base.
    normal = lod.normals[used][:, [0, 1, 2]].copy()
    tangent = tangent[used].copy()
    normal[:, 1] *= -1
    tangent[:, 1] *= -1
    uv = lod.uvs[1][used].copy()
    z = uv[:, 0]
    y = uv[:, 1]
    w = 1 - np.abs(z) - np.abs(y)
    negative = w < 0
    x = z.copy()
    z[negative] = (1 - np.abs(y[negative])) * np.where(x[negative] >= 0, 1, -1)
    y[negative] = (1 - np.abs(x[negative])) * np.where(y[negative] >= 0, 1, -1)
    binormal = -np.cross(normal, tangent) * signs[used, None]
    direction = tangent * z[:, None] + binormal * y[:, None] + normal * w[:, None]
    lengths = np.linalg.norm(direction, axis=1)
    if np.any(lengths < 1e-6):
        raise ValueError('Normal de outline degenerada.')
    direction /= lengths[:, None]
    return direction[:, [0, 2, 1]].astype(np.float32)


def export(source, target, with_normal=False):
    source, target = Path(source), Path(target)
    if target.resolve() == source.resolve():
        raise ValueError('El archivo de salida no puede ser el modelo original.')
    name = next(m.__name__ for m in addon_utils.modules() if m.__name__.endswith('io_scene_ueformat'))
    context = importlib.import_module(f'{name}.importer.import_context')
    reader = importlib.import_module(f'{name}.importer.archive.reader')
    with reader.FArchiveReader(source.read_bytes()) as archive:
        header, body = context.parse_header(archive)
        model = context.parse_body(header, body)
    lod = model.lods[0]
    face = next(m for m in lod.materials if m.material_name == 'MI_R2T1ZhezhiMd10011Face')
    if not lod.colors:
        raise ValueError('Falta COL0 en la cara.')
    indices = lod.indices[face.first_index // 3:face.first_index // 3 + face.num_faces]
    used = np.unique(indices.ravel())
    if len(used) != 3386:
        raise ValueError(f'Número inesperado de vértices faciales: {len(used)}')
    positions = lod.vertices[used][:, [0, 2, 1]] / 100
    values = np.rint(lod.colors[0].data[used, 1] * 255).clip(0, 255).astype(np.uint8)
    normals = None
    if with_normal:
        with reader.FArchiveReader(source.read_bytes()) as archive:
            _header, second_body = context.parse_header(archive)
            normals = read_outline_normals(second_body, lod, used, name)
    result = bytearray(struct.pack('<4sI', b'ZFN1' if with_normal else b'ZFG1', len(used)))
    for index, (pos, green) in enumerate(zip(positions, values)):
        result.extend(struct.pack('<3fB3x', *pos, int(green)))
        if normals is not None:
            result.extend(struct.pack('<3f', *normals[index]))
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(result)
    print('FACE OUTLINE MASK', target, 'vertices', len(used), 'bytes', len(result), flush=True)


if __name__ == '__main__':
    args = sys.argv[sys.argv.index('--') + 1:]
    if len(args) not in (2, 3) or (len(args) == 3 and args[2] != '--normal'):
        raise SystemExit('Uso: -- origen.uemodel salida.bin [--normal]')
    export(args[0], args[1], with_normal=len(args) == 3)
