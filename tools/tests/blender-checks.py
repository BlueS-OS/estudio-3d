"""Regresiones de materiales y pose; solo crea datos sintéticos en memoria."""
import bpy
import importlib.util
from pathlib import Path
from mathutils import Vector

spec = importlib.util.spec_from_file_location('manga', Path(__file__).resolve().parents[1] / 'manga-proportions.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
bpy.ops.wm.read_factory_settings(use_empty=True)

def material(name):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    return mat, next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')

up, shader = material('MI_R2T1ZhezhiMd10011Up')
tex = up.node_tree.nodes.new('ShaderNodeTexImage')
tex.image = bpy.data.images.new('T_TestUp_D', width=1, height=1)
mask = up.node_tree.nodes.new('ShaderNodeVertexColor')
normal = up.node_tree.nodes.new('ShaderNodeNormalMap')
up.node_tree.links.new(mask.outputs['Color'], shader.inputs['Base Color'])
up.node_tree.links.new(normal.outputs['Normal'], shader.inputs['Normal'])
glass, lens = material('MI_R2T1ZhezhiMd10011Glass')
image = glass.node_tree.nodes.new('ShaderNodeTexImage')
glass.node_tree.links.new(image.outputs['Color'], lens.inputs['Base Color'])
other, other_shader = material('Material del usuario')
other_color = list(other_shader.inputs['Base Color'].default_value)
module.prepare_blender_materials()
assert shader.inputs['Base Color'].links[0].from_node == tex
assert not shader.inputs['Normal'].is_linked
assert not lens.inputs['Base Color'].is_linked
assert lens.inputs['Alpha'].default_value < .1
assert list(other_shader.inputs['Base Color'].default_value) == other_color

data = bpy.data.armatures.new('Prueba')
arm = bpy.data.objects.new('Prueba', data)
bpy.context.scene.collection.objects.link(arm)
bpy.context.view_layer.objects.active = arm
arm.select_set(True)
bpy.ops.object.mode_set(mode='EDIT')
for side, sign in [('L', 1), ('R', -1)]:
    previous = None
    for part, head, tail in [('UpperArm', (sign*.1, 0, 1.2), (sign*.25, 0, 1)),
                             ('Forearm', (sign*.25, 0, 1), (sign*.4, -.03, .85)),
                             ('Hand', (sign*.4, -.03, .85), (sign*.45, -.03, .8))]:
        bone = data.edit_bones.new(f'Bip001{side}{part}')
        bone.head = head
        bone.tail = tail
        bone.parent = previous
        previous = bone
bpy.ops.object.mode_set(mode='OBJECT')
bpy.context.view_layer.update()
lengths = {bone.name: (bone.tail-bone.head).length for bone in arm.pose.bones}
module.pose_reference_front(arm)
for bone in arm.pose.bones:
    assert abs((bone.tail-bone.head).length - lengths[bone.name]) < 1e-6
for side in ['L', 'R']:
    for parent, child in [('UpperArm', 'Forearm'), ('Forearm', 'Hand')]:
        direction = (arm.pose.bones[f'Bip001{side}{child}'].head - arm.pose.bones[f'Bip001{side}{parent}'].head).normalized()
        assert direction.dot(Vector((0, 0, -1))) > .97
assert len(bpy.data.actions) == 0
print('OK: materiales claros, normales empaquetadas omitidas, otros materiales intactos; pose sin alargar huesos ni añadir clips.')
