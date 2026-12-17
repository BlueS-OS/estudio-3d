"""Attach the UEFormat face vertex mask as a separate GLB attribute.

Run with Blender (UEFormat addon installed):
  blender --background --python tools/restore-face-outline-mask.py -- MODEL.glb MODEL.uemodel OUTPUT.glb

Does not modify the input mesh, COLOR_0 or materials. `_OUTLINE_MASK` is an
experimental custom vertex attribute used only by WuWa Studio's outline hull.
"""

import importlib
import json
from pathlib import Path
import struct
import sys

import addon_utils
import numpy as np


def run(model_path, ue_path, output_path):
    model_path, ue_path, output_path = map(Path, (model_path, ue_path, output_path))
    if output_path.resolve() in (model_path.resolve(), ue_path.resolve()) or output_path.exists():
        raise ValueError('El destino debe ser nuevo: nunca sobrescribas el GLB o UEFormat original.')

    name = next(m.__name__ for m in addon_utils.modules() if m.__name__.endswith('io_scene_ueformat'))
    context = importlib.import_module(f'{name}.importer.import_context')
    reader = importlib.import_module(f'{name}.importer.archive.reader')
    with reader.FArchiveReader(ue_path.read_bytes()) as archive:
        header, body = context.parse_header(archive)
        raw = context.parse_body(header, body)
    if not raw.lods or not raw.lods[0].colors:
        raise ValueError('El UEFormat no contiene colores de vértice.')
    lod = raw.lods[0]
    sections = {mat.material_name: mat for mat in lod.materials}

    glb = model_path.read_bytes()
    if glb[:4] != b'glTF' or struct.unpack_from('<I', glb, 4)[0] != 2 or struct.unpack_from('<I', glb, 8)[0] != len(glb):
        raise ValueError('El modelo debe ser GLB 2.0 válido.')
    json_length, json_tag = struct.unpack_from('<II', glb, 12)
    if json_tag != 0x4E4F534A:
        raise ValueError('Falta la cabecera JSON del GLB.')
    gltf = json.loads(glb[20:20 + json_length])
    bin_header = 20 + json_length
    bin_length, bin_tag = struct.unpack_from('<II', glb, bin_header)
    if bin_tag != 0x004E4942 or bin_header + 8 + bin_length != len(glb):
        raise ValueError('BIN del GLB no compatible.')
    if len(gltf.get('buffers', [])) != 1 or gltf['buffers'][0].get('uri'):
        raise ValueError('Se requiere un único buffer BIN incrustado.')
    binary = glb[bin_header + 8:]
    added = []
    for mesh in gltf['meshes']:
        for primitive in mesh['primitives']:
            material_name = gltf['materials'][primitive['material']]['name']
            if not material_name.endswith('ZhezhiMd10011Face'):
                continue
            section = sections.get(material_name)
            if section is None or '_OUTLINE_MASK' in primitive['attributes']:
                raise ValueError(f'No se puede emparejar la sección {material_name}.')
            indices = lod.indices[section.first_index // 3:section.first_index // 3 + section.num_faces]
            vertices = np.unique(indices.ravel())
            accessor = gltf['accessors'][primitive['attributes']['POSITION']]
            if accessor['type'] != 'VEC3' or accessor['componentType'] != 5126 or accessor['count'] != len(vertices):
                raise ValueError('Cantidad o formato de vértices distinto: no transferir sin remapear.')
            view = gltf['bufferViews'][accessor['bufferView']]
            if 'byteStride' in view:
                raise ValueError('POSITION intercalado no compatible con esta prueba.')
            start = view.get('byteOffset', 0) + accessor.get('byteOffset', 0)
            positions = np.frombuffer(binary, dtype='<f4', count=len(vertices) * 3, offset=start).reshape(-1, 3)
            converted = lod.vertices[vertices][:, [0, 2, 1]] / 100
            delta = float(np.max(np.abs(positions - converted)))
            if delta > 1e-5:
                raise ValueError(f'El orden de vértices no coincide (diferencia máxima {delta}).')

            color = np.rint(lod.colors[0].data[vertices] * 255).clip(0, 255).astype(np.uint8).tobytes()
            pad = b'\x00' * (-len(binary) % 4)
            offset = len(binary) + len(pad)
            binary += pad + color
            view_index = len(gltf['bufferViews'])
            gltf['bufferViews'].append({'buffer': 0, 'byteOffset': offset, 'byteLength': len(color), 'target': 34962})
            accessor_index = len(gltf['accessors'])
            gltf['accessors'].append({
                'bufferView': view_index, 'byteOffset': 0, 'componentType': 5121,
                'normalized': True, 'count': len(vertices), 'type': 'VEC4',
            })
            primitive['attributes']['_OUTLINE_MASK'] = accessor_index
            added.append((material_name, len(vertices), delta))

    if len(added) != 1:
        raise ValueError(f'Se esperaba una única cara de Zhezhi, encontradas: {len(added)}.')
    gltf['buffers'][0]['byteLength'] = len(binary)
    text = json.dumps(gltf, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    text += b' ' * (-len(text) % 4)
    binary += b'\x00' * (-len(binary) % 4)
    result = b''.join((
        struct.pack('<4sII', b'glTF', 2, 28 + len(text) + len(binary)),
        struct.pack('<II', len(text), 0x4E4F534A), text,
        struct.pack('<II', len(binary), 0x004E4942), binary,
    ))
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(result)
    print('OUTLINE_MASK', added, 'OUTPUT', output_path, 'BYTES', len(result), flush=True)


if __name__ == '__main__':
    try:
        args = sys.argv[sys.argv.index('--') + 1:]
        if len(args) != 3:
            raise ValueError('Uso: -- modelo.glb modelo.uemodel salida-nueva.glb')
        run(*args)
    except Exception as error:
        print('ERROR OUTLINE_MASK:', error, flush=True)
        raise
