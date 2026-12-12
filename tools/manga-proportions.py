"""Crea una variante GLB local sin resamplear clips ni recomprimir texturas.

Requiere Python + numpy. Conserva el rig y sus rotaciones; modifica la malla,
el reposo, los inverse bind matrices y las traslaciones de las animaciones.
Las proporciones son una prueba artística, no una copia del esqueleto MMD.
"""

import argparse
import copy
import json
from pathlib import Path
import struct
import sys

import numpy as np


DTYPES = {5120: 'i1', 5121: 'u1', 5122: '<i2', 5123: '<u2', 5125: '<u4', 5126: '<f4'}
WIDTHS = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}


class Glb:
    def __init__(self, path):
        raw = Path(path).read_bytes()
        magic, version, size = struct.unpack_from('<4sII', raw)
        if magic != b'glTF' or version != 2 or size != len(raw):
            raise ValueError('GLB 2.0 inválido')
        length, kind = struct.unpack_from('<II', raw, 12)
        if kind != 0x4E4F534A:
            raise ValueError('Falta el JSON del GLB')
        self.doc = json.loads(raw[20:20 + length])
        start = 20 + length
        length, kind = struct.unpack_from('<II', raw, start)
        if kind != 0x004E4942 or len(self.doc['buffers']) != 1:
            raise ValueError('Se requiere un GLB con un solo buffer incrustado')
        self.binary = bytearray(raw[start + 8:start + 8 + length])

    def array(self, index):
        acc = self.doc['accessors'][index]
        dt = np.dtype(DTYPES[acc['componentType']])
        width = WIDTHS[acc['type']]
        a = np.zeros((acc['count'], width), dtype=dt)
        if 'bufferView' in acc:
            view = self.doc['bufferViews'][acc['bufferView']]
            offset = view.get('byteOffset', 0) + acc.get('byteOffset', 0)
            stride = view.get('byteStride', width * dt.itemsize)
            a = np.ndarray((acc['count'], width), dt, self.binary, offset,
                           (stride, dt.itemsize)).copy()
        if 'sparse' in acc:
            sparse = acc['sparse']
            iv = self.doc['bufferViews'][sparse['indices']['bufferView']]
            vv = self.doc['bufferViews'][sparse['values']['bufferView']]
            indices = np.frombuffer(self.binary, dtype=DTYPES[sparse['indices']['componentType']],
                                    count=sparse['count'], offset=iv.get('byteOffset', 0) + sparse['indices'].get('byteOffset', 0))
            values = np.frombuffer(self.binary, dtype=dt, count=sparse['count']*width,
                                   offset=vv.get('byteOffset', 0) + sparse['values'].get('byteOffset', 0))
            a[indices] = values.reshape(-1, width)
        if acc.get('normalized'):
            a = np.maximum(a.astype(float) / np.iinfo(dt).max, -1)
        return a

    def append(self, a, template, sparse=False):
        a = np.asarray(a, dtype='<f4')
        if sparse:
            mask = np.any(np.abs(a) > 1e-7, axis=1)
            if mask.sum() < len(a) / 2:
                acc = {'componentType': 5126, 'count': len(a), 'type': template['type']}
                if 'min' in template or template['type'] == 'VEC3':
                    a = a.copy()
                    a[~mask] = 0
                    acc['min'] = a.min(axis=0).tolist()
                    acc['max'] = a.max(axis=0).tolist()
                if mask.any():
                    indices = np.flatnonzero(mask).astype('<u2' if len(a) <= 65536 else '<u4')
                    views = []
                    for blob in [indices.tobytes(), a[mask].tobytes()]:
                        while len(self.binary) % 4:
                            self.binary.append(0)
                        self.doc['bufferViews'].append({'buffer': 0, 'byteOffset': len(self.binary), 'byteLength': len(blob)})
                        views.append(len(self.doc['bufferViews'])-1)
                        self.binary.extend(blob)
                    acc['sparse'] = {'count': int(mask.sum()),
                                     'indices': {'bufferView': views[0], 'componentType': 5123 if indices.dtype.itemsize == 2 else 5125},
                                     'values': {'bufferView': views[1]}}
                self.doc['accessors'].append(acc)
                return len(self.doc['accessors'])-1
        while len(self.binary) % 4:
            self.binary.append(0)
        view = {'buffer': 0, 'byteOffset': len(self.binary), 'byteLength': a.nbytes}
        self.doc['bufferViews'].append(view)
        self.binary.extend(a.tobytes())
        acc = {'bufferView': len(self.doc['bufferViews']) - 1,
               'componentType': 5126, 'count': len(a), 'type': template['type']}
        if 'min' in template or template['type'] == 'VEC3':
            acc['min'] = a.min(axis=0).tolist()
            acc['max'] = a.max(axis=0).tolist()
        self.doc['accessors'].append(acc)
        return len(self.doc['accessors']) - 1

    def save(self, path):
        self.doc['buffers'][0]['byteLength'] = len(self.binary)
        text = json.dumps(self.doc, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        text += b' ' * (-len(text) % 4)
        binary = bytes(self.binary)
        binary += b'\0' * (-len(binary) % 4)
        raw = (struct.pack('<4sII', b'glTF', 2, 28 + len(text) + len(binary))
               + struct.pack('<II', len(text), 0x4E4F534A) + text
               + struct.pack('<II', len(binary), 0x004E4942) + binary)
        Path(path).write_bytes(raw)


def local_matrix(node):
    if 'matrix' in node:
        return np.array(node['matrix'], dtype=float).reshape(4, 4).T
    x, y, z, w = node.get('rotation', [0, 0, 0, 1])
    qnorm = x*x + y*y + z*z + w*w
    k = 2 / qnorm
    rot = np.array([
        [1-k*(y*y+z*z), k*(x*y-z*w), k*(x*z+y*w)],
        [k*(x*y+z*w), 1-k*(x*x+z*z), k*(y*z-x*w)],
        [k*(x*z-y*w), k*(y*z+x*w), 1-k*(x*x+y*y)],
    ])
    m = np.eye(4)
    m[:3, :3] = rot @ np.diag(node.get('scale', [1, 1, 1]))
    m[:3, 3] = node.get('translation', [0, 0, 0])
    return m


def hierarchy(nodes):
    parents = {child: i for i, n in enumerate(nodes) for child in n.get('children', [])}
    world = {}
    def visit(i):
        if i not in world:
            m = local_matrix(nodes[i])
            world[i] = visit(parents[i]) @ m if i in parents else m
        return world[i]
    for i in range(len(nodes)):
        visit(i)
    return parents, world


def descendants(nodes, root):
    found = {root}
    for child in nodes[root].get('children', []):
        found.update(descendants(nodes, child))
    return found


def transform_points(a, m):
    return a @ m[:3, :3].T + m[:3, 3]


class ProportionWarp:
    """Ajuste por regiones del rig, conservando los ejes de reposo originales."""
    def __init__(self, nodes, worlds, head=1.1, legs=.92, torso=1, shoulders=1,
                 hips=1, arms=1, thighs=1, calves=1):
        self.names = {n.get('name'): i for i, n in enumerate(nodes)}
        self.worlds = worlds
        self.head, self.legs, self.torso = head, legs, torso
        self.shoulders, self.hips, self.arms = shoulders, hips, arms
        self.thighs, self.calves = thighs, calves
        self.hip_y = self.position('Bip001Pelvis')[1]
        self.knee_y = self.average_height('Calf', self.hip_y * .56)
        self.ankle_y = self.average_height('Foot', self.hip_y * .12)
        self.shoulder_y = self.average_height('UpperArm', self.hip_y + .4)
        if not 0 < self.ankle_y < self.knee_y < self.hip_y < self.shoulder_y:
            raise ValueError('El rig no tiene piernas/torso verticales en reposo')
        self.new_hip_y = self.leg_height(np.array([self.hip_y]))[0][0]
        self.origins = {1: self.position('Bip001Head')}
        self.groups = np.zeros(len(nodes), dtype=int)
        for group, bone in [(1, 'Bip001Head'), (2, 'Bip001LThigh'), (3, 'Bip001RThigh'),
                            (4, 'Bip001LUpperArm'), (5, 'Bip001RUpperArm')]:
            if bone in self.names:
                for i in descendants(nodes, self.names[bone]):
                    self.groups[i] = group
                if group >= 4:
                    self.origins[group] = self.position(bone)

    def position(self, name):
        return self.worlds[self.names[name]][:3, 3].copy()

    def average_height(self, part, fallback):
        values = [self.position(f'Bip001{s}{part}')[1] for s in ['L', 'R'] if f'Bip001{s}{part}' in self.names]
        return sum(values) / len(values) if values else fallback

    def leg_height(self, y):
        a, k = self.ankle_y, self.knee_y
        sc, st = self.legs * self.calves, self.legs * self.thighs
        result = np.where(y < a, y * self.legs,
                          np.where(y < k, a*self.legs + (y-a)*sc,
                                   a*self.legs + (k-a)*sc + (y-k)*st))
        derivative = np.where(y < a, self.legs, np.where(y < k, sc, st))
        return result, derivative

    def apply(self, group, points):
        p = np.asarray(points, dtype=float)
        result = p.copy()
        jac = np.broadcast_to(np.eye(3), (len(p), 3, 3)).copy()
        if group == 0:
            span = self.shoulder_y - self.hip_y
            t = np.clip((p[:, 1] - self.hip_y) / span, 0, 1)
            width = self.hips + (self.shoulders-self.hips)*t
            result[:, 0] *= width
            result[:, 1] = self.new_hip_y + (p[:, 1]-self.hip_y)*self.torso
            jac[:, 0, 0] = width
            jac[:, 1, 1] = self.torso
            jac[:, 0, 1] = np.where((t > 0) & (t < 1), p[:, 0]*(self.shoulders-self.hips)/span, 0)
        elif group in [2, 3]:
            side = 'L' if group == 2 else 'R'
            result[:, 0] += self.position(f'Bip001{side}Thigh')[0] * (self.hips-1)
            result[:, 1], jac[:, 1, 1] = self.leg_height(p[:, 1])
        else:
            origin = self.origins[group]
            new_origin = self.apply(0, origin[None, :])[0][0]
            scale = self.head if group == 1 else self.arms
            result = new_origin + (p-origin)*scale
            jac *= scale
        return result, jac


def make_variant(source, destination, head_scale=1.10, leg_scale=0.92, torso_scale=1,
                 shoulder_scale=1, hip_scale=1, arm_scale=1, thigh_scale=1, calf_scale=1):
    if Path(source).resolve() == Path(destination).resolve():
        raise ValueError('El destino debe ser distinto del original')
    if Path(destination).exists():
        raise FileExistsError(f'No se sobrescribe un archivo existente: {destination}')
    glb = Glb(source)
    doc = glb.doc
    original = copy.deepcopy(doc)
    nodes = doc['nodes']
    names = {n.get('name'): i for i, n in enumerate(nodes)}
    required = ['Bip001Head', 'Bip001Pelvis', 'Bip001LThigh', 'Bip001RThigh', 'Root']
    if any(n not in names for n in required):
        raise ValueError('No es el rig Bip001 de Zhezhi esperado')
    parents, old_world = hierarchy(nodes)
    warp = ProportionWarp(nodes, old_world, head_scale, leg_scale, torso_scale,
                          shoulder_scale, hip_scale, arm_scale, thigh_scale, calf_scale)
    joints = {j for skin in doc['skins'] for j in skin['joints']}
    def warp_bone(i, p):
        if i == names['Root']:
            return p
        return warp.apply(warp.groups[i], p[None, :])[0][0]

    new_world = {i: m.copy() for i, m in old_world.items()}
    for i in joints:
        if 'matrix' in nodes[i]:
            raise ValueError('Se requieren huesos TRS, no matrices animadas')
        new_world[i][:3, 3] = warp_bone(i, old_world[i][:3, 3])
    for i in joints:
        parent = new_world[parents[i]] if i in parents else np.eye(4)
        nodes[i]['translation'] = (np.linalg.inv(parent) @ new_world[i])[:3, 3].tolist()
    _, rebuilt = hierarchy(nodes)
    assert max(np.max(np.abs(rebuilt[i]-new_world[i])) for i in joints) < 1e-6

    bind_error = 0.
    bounds_old, bounds_new = [], []
    vertex_count = 0
    for mesh_node, node in enumerate(nodes):
        if 'mesh' not in node or 'skin' not in node:
            continue
        skin = doc['skins'][node['skin']]
        # Un skin compartido por varias mallas con matrices diferentes necesita
        # un tratamiento específico; este export de Zhezhi tiene una sola malla.
        if sum(n.get('skin') == node['skin'] for n in nodes) != 1:
            raise ValueError('Se requiere una malla por skin')
        mesh_world = old_world[mesh_node]
        mesh_inverse = np.linalg.inv(mesh_world)
        old_bind = glb.array(skin['inverseBindMatrices']).reshape(-1, 4, 4).transpose(0, 2, 1)
        for j, joint in enumerate(skin['joints']):
            bind_error = max(bind_error, float(np.max(np.abs(old_world[joint] @ old_bind[j] - mesh_world))))
        if bind_error > 1e-4:
            raise ValueError(f'El bind original no coincide con el reposo: {bind_error}')
        binds = np.array([np.linalg.inv(new_world[j]) @ mesh_world for j in skin['joints']])
        skin['inverseBindMatrices'] = glb.append(binds.transpose(0, 2, 1).reshape(-1, 16), {'type': 'MAT4'})
        group_table = warp.groups[skin['joints']]
        cache = {}
        for primitive in doc['meshes'][node['mesh']]['primitives']:
            attrs = primitive['attributes']
            signature = tuple(sorted(attrs.items()))
            if signature in cache and not primitive.get('targets'):
                attrs.update(cache[signature])
                continue
            pos = glb.array(attrs['POSITION'])
            group_weights = np.zeros((len(pos), 6))
            total = np.zeros(len(pos))
            for slot in range(8):
                if f'JOINTS_{slot}' not in attrs:
                    break
                js = glb.array(attrs[f'JOINTS_{slot}']).astype(int)
                ws = glb.array(attrs[f'WEIGHTS_{slot}'])
                for group in range(6):
                    group_weights[:, group] += ((group_table[js] == group) * ws).sum(axis=1)
                total += ws.sum(axis=1)
            if np.min(total) < 0.99 or np.max(total) > 1.01:
                raise ValueError('Hay vértices sin pesos normalizados')
            group_weights /= total[:, None]
            p = transform_points(pos, mesh_world)
            result = np.zeros_like(p)
            jac = np.zeros((len(pos), 3, 3))
            for group in range(6):
                if not np.any(group_weights[:, group]):
                    continue
                transformed, derivative = warp.apply(group, p)
                result += group_weights[:, group, None]*transformed
                jac += group_weights[:, group, None, None]*derivative
            inverse_jac = np.linalg.inv(jac)
            local = transform_points(result, mesh_inverse)
            replacement = {'POSITION': glb.append(local, doc['accessors'][attrs['POSITION']])}
            # Aproximación local del jacobiano: conserva las normales personalizadas
            # del export, corrigiendo el acortamiento vertical de las piernas.
            if 'NORMAL' in attrs:
                old_normal = glb.array(attrs['NORMAL'])
                normal = old_normal @ np.linalg.inv(mesh_world[:3, :3])
                normal = np.einsum('ni,nij->nj', normal, inverse_jac)
                normal = normal @ mesh_world[:3, :3]
                normal /= np.linalg.norm(normal, axis=1, keepdims=True)
                replacement['NORMAL'] = glb.append(normal, doc['accessors'][attrs['NORMAL']])
            if 'TANGENT' in attrs:
                tangent = glb.array(attrs['TANGENT'])
                vec = np.einsum('nij,nj->ni', jac, tangent[:, :3] @ mesh_world[:3, :3].T)
                vec = vec @ mesh_inverse[:3, :3].T
                vec /= np.linalg.norm(vec, axis=1, keepdims=True)
                tangent[:, :3] = vec
                replacement['TANGENT'] = glb.append(tangent, doc['accessors'][attrs['TANGENT']])
            for target in primitive.get('targets', []):
                for semantic, index in list(target.items()):
                    delta = glb.array(index)
                    if semantic == 'POSITION':
                        delta = np.einsum('nij,nj->ni', jac, delta @ mesh_world[:3, :3].T) @ mesh_inverse[:3, :3].T
                    elif semantic == 'NORMAL':
                        changed = (old_normal + delta) @ np.linalg.inv(mesh_world[:3, :3])
                        changed = np.einsum('ni,nij->nj', changed, inverse_jac) @ mesh_world[:3, :3]
                        changed /= np.linalg.norm(changed, axis=1, keepdims=True)
                        delta = changed - normal
                    elif semantic == 'TANGENT':
                        # glTF guarda deltas VEC3 para tangentes de morph.
                        base = glb.array(attrs['TANGENT'])[:, :3]
                        changed = np.einsum('nij,nj->ni', jac, (base + delta) @ mesh_world[:3, :3].T)
                        changed = changed @ mesh_inverse[:3, :3].T
                        changed /= np.linalg.norm(changed, axis=1, keepdims=True)
                        delta = changed - vec
                    target[semantic] = glb.append(delta, doc['accessors'][index], sparse=True)
            cache[signature] = replacement
            attrs.update(replacement)
            bounds_old.append(p)
            bounds_new.append(result)
            vertex_count += len(pos)

    translated_channels = 0
    for animation in doc.get('animations', []):
        for channel in animation['channels']:
            target = channel['target']
            if target['path'] != 'translation' or target['node'] not in joints:
                continue
            i = target['node']
            sampler = copy.deepcopy(animation['samplers'][channel['sampler']])
            values = glb.array(sampler['output']).astype(float)
            old_t = np.array(original['nodes'][i].get('translation', [0, 0, 0]))
            new_t = np.array(nodes[i]['translation'])
            parent_linear = old_world[parents[i]][:3, :3] if i in parents else np.eye(3)
            linear = warp.apply(warp.groups[i], old_world[i][None, :3, 3])[1][0]
            if i in {names['Root'], names.get('Bip001')}:
                linear = np.diag([1., warp.new_hip_y / warp.hip_y, 1.])
            correction = np.linalg.inv(parent_linear) @ linear @ parent_linear
            if sampler.get('interpolation') == 'CUBICSPLINE':
                values = values.reshape(-1, 3, 3)
                values[:, 0] = values[:, 0] @ correction.T
                values[:, 2] = values[:, 2] @ correction.T
                values[:, 1] = (values[:, 1]-old_t) @ correction.T + new_t
                values = values.reshape(-1, 3)
            else:
                values = (values-old_t) @ correction.T + new_t
            sampler['output'] = glb.append(values, doc['accessors'][sampler['output']])
            channel['sampler'] = len(animation['samplers'])
            animation['samplers'].append(sampler)
            translated_channels += 1

    old_points = np.concatenate(bounds_old)
    new_points = np.concatenate(bounds_new)
    report = {
        'source': str(Path(source).resolve()), 'output': str(Path(destination).resolve()),
        'headScale': head_scale, 'legVerticalScale': leg_scale,
        'torsoScale': torso_scale, 'shoulderScale': shoulder_scale, 'hipScale': hip_scale,
        'armScale': arm_scale, 'thighScale': thigh_scale, 'calfScale': calf_scale,
        'joints': len(joints), 'clips': len(doc.get('animations', [])),
        'clipNames': [a.get('name') for a in doc.get('animations', [])],
        'translationChannelsAdjusted': translated_channels, 'verticesProcessed': vertex_count,
        'originalBindMaxError': bind_error,
        'originalHeight': float(np.ptp(old_points[:, 1])),
        'testHeight': float(np.ptp(new_points[:, 1])),
        'notes': [f'Prueba artística: cabeza {head_scale * 100:g} %, piernas {leg_scale * 100:g} % en vertical respecto a la base.',
                  f'Torso {torso_scale * 100:g} %, hombros {shoulder_scale * 100:g} %, caderas {hip_scale * 100:g} %, brazos {arm_scale * 100:g} %.',
                  f'Muslos {thigh_scale * 100:g} %, pantorrillas {calf_scale * 100:g} % (multiplican piernas global).',
                  'Rotaciones, escalas animadas, tiempos, texturas y pesos conservados.',
                  'Los contactos mano/cuerpo y pie/suelo requieren revisión visual por clip.'],
    }
    Path(destination).parent.mkdir(parents=True, exist_ok=True)
    glb.save(destination)
    report_path = Path(destination).with_suffix('.report.json')
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    return report


def prepare_blender_materials():
    """Adaptar máscaras de vértices/reflejos de Unreal a materiales Blender."""
    import bpy

    fixed = []
    for mat in bpy.data.materials:
        if not (mat.name.startswith('MI_R2T1Zhezhi') or mat.name == 'MI_5XingStar'):
            continue
        mat.use_nodes = True
        shader = next((n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
        if not shader:
            continue
        if not mat.name.endswith('Glass'):
            # COLOR_0 del export del juego contiene máscaras, no un tinte PBR.
            # El importador glTF las multiplica por la difusa y en Cycles puede
            # ennegrecer ropa y piel, aunque Workbench muestre bien la textura.
            texture = next((n for n in mat.node_tree.nodes if n.type == 'TEX_IMAGE'
                            and n.image and n.image.name.endswith('_D')), None)
            if texture:
                for link in list(shader.inputs['Base Color'].links):
                    mat.node_tree.links.remove(link)
                mat.node_tree.links.new(texture.outputs['Color'], shader.inputs['Base Color'])
                mat['wuwa_blender_diffuse_fix'] = True
                fixed.append(mat.name)
            if mat.name.endswith(('Up', 'Down')):
                # Estos _N empaquetan normales RG y datos de superficie en B.
                # Usarlos como normales RGB invierte la normal y ennegrece el
                # cuerpo en Cycles. Para esta vista de proporciones se omiten.
                for link in list(shader.inputs['Normal'].links):
                    mat.node_tree.links.remove(link)
                mat['wuwa_blender_packed_normal_ignored'] = True
            continue
        for key in ['Base Color', 'Alpha']:
            for link in list(shader.inputs[key].links):
                mat.node_tree.links.remove(link)
        # El mapa negro/blanco es un reflejo horneado de Unreal. Conservarlo
        # en Base Color y alfa 1 produce los «ojos negros» vistos en Blender.
        shader.inputs['Base Color'].default_value = (.92, .97, 1., 1.)
        shader.inputs['Alpha'].default_value = .06
        shader.inputs['Metallic'].default_value = 0.
        shader.inputs['Roughness'].default_value = .08
        mat.diffuse_color = (.92, .97, 1., .06)
        if hasattr(mat, 'surface_render_method'):
            mat.surface_render_method = 'DITHERED'
        elif hasattr(mat, 'blend_method'):
            mat.blend_method = 'BLEND'
        mat['wuwa_blender_glass_fix'] = True
        fixed.append(mat.name)
    return fixed


def pose_reference_front(armature):
    """Brazos relajados para comparar; no modifica reposo ni acciones del juego."""
    import bpy
    from mathutils import Matrix, Vector

    for side, sign in [('L', 1), ('R', -1)]:
        target_world = Vector((sign*.20, -.05, -1)).normalized()
        target = armature.matrix_world.inverted().to_3x3() @ target_world
        for part, child_part in [('UpperArm', 'Forearm'), ('Forearm', 'Hand')]:
            bone = armature.pose.bones.get(f'Bip001{side}{part}')
            child = armature.pose.bones.get(f'Bip001{side}{child_part}')
            if bone is None or child is None:
                continue
            bpy.context.view_layer.update()
            direction = child.head - bone.head
            if direction.length < 1e-6:
                continue
            rotation = direction.normalized().rotation_difference(target).to_matrix().to_4x4()
            pivot = bone.head.copy()
            bone.matrix = Matrix.Translation(pivot) @ rotation @ Matrix.Translation(-pivot) @ bone.matrix
            bpy.context.view_layer.update()


def save_blend(glb_path, blend_path, reference_pose=False):
    """Blender incluye numpy: el panel no necesita Python ni addons aparte."""
    import bpy
    from mathutils import Quaternion

    destination = Path(blend_path).resolve()
    if destination.exists():
        raise FileExistsError(f'No se sobrescribe un .blend existente: {destination}')
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(Path(glb_path).resolve()))
    fixed_materials = prepare_blender_materials()
    armatures = [obj for obj in bpy.context.scene.objects if obj.type == 'ARMATURE']
    if not armatures:
        raise ValueError('El GLB de prueba no contiene armadura')
    for arm in armatures:
        if arm.animation_data:
            arm.animation_data.action = None
            for track in arm.animation_data.nla_tracks:
                track.mute = True
        for bone in arm.pose.bones:
            bone.matrix_basis.identity()
        arm.show_in_front = True
    for action in bpy.data.actions:
        action.use_fake_user = True
    bpy.context.scene.frame_set(0)
    if reference_pose:
        for arm in armatures:
            pose_reference_front(arm)
    bpy.ops.object.select_all(action='DESELECT')
    armatures[0].select_set(True)
    bpy.context.view_layer.objects.active = armatures[0]
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == 'VIEW_3D':
                area.spaces.active.shading.type = 'MATERIAL'
                view = area.spaces.active.region_3d
                view.view_rotation = Quaternion((1, 0, 0), 1.57079632679)
                view.view_distance = 2.8
                view.view_location = (0, 0, .75)
                view.view_perspective = 'ORTHO'
    note = bpy.data.texts.new('LEEME - variante de proporciones')
    note.write('Variante local. Los originales no se modificaron.\n'
               'Selecciona una acción en el Editor de acciones para reproducirla.\n'
               'Las pistas NLA están silenciadas para evitar superposiciones.\n'
               'Revisa los contactos de manos/pies por clip.\n')
    if fixed_materials:
        note.write('Materiales de Zhezhi adaptados: difusa sin máscaras de vértices, normales empaquetadas de cuerpo omitidas y cristales transparentes sin el reflejo negro del juego.\n')
    if reference_pose:
        note.write('Vista de comparación: brazos relajados. No se cambió el reposo ni se añadieron acciones. Seleccionar una acción restaura la pose del clip.\n')
    destination.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=str(destination), compress=True, check_existing=False)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', required=True)
    parser.add_argument('--out', required=True)
    parser.add_argument('--head-scale', type=float, default=1.10)
    parser.add_argument('--leg-scale', type=float, default=0.92)
    for name in ['torso', 'shoulder', 'hip', 'arm', 'thigh', 'calf']:
        parser.add_argument(f'--{name}-scale', type=float, default=1)
    parser.add_argument('--blend', help='Guardar también un .blend (requiere ejecutar con Blender)')
    parser.add_argument('--reference-pose', action='store_true', help='Dejar los brazos relajados en el .blend para comparar una referencia frontal')
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    args = parser.parse_args(argv)
    scales = [args.head_scale, args.leg_scale, args.torso_scale, args.shoulder_scale,
              args.hip_scale, args.arm_scale, args.thigh_scale, args.calf_scale]
    if not all(0.5 <= value <= 1.5 for value in scales):
        parser.error('Las escalas deben estar entre 0.5 y 1.5')
    if args.blend and Path(args.blend).exists():
        parser.error('El .blend de destino ya existe; usa otro nombre')
    report = make_variant(args.source, args.out, *scales)
    if args.blend:
        save_blend(args.out, args.blend, reference_pose=args.reference_pose)
    print(json.dumps(report, ensure_ascii=False, indent=2))
