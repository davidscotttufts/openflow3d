# Builds an original humanoid robot (openflow3d, CC0) on the MakeHuman game_engine rig, so it
# plays the people's Idle, Walk and Work clips. Every part is a rigid shell bound to one bone:
# white shell panels, graphite joints, a dark visor with a light strip, a battery pack.
# Usage: blender -b --python build_robot.py -- <human-male.glb (unpacked, with clips)> <out.glb>
import bpy, bmesh, sys, math
from mathutils import Vector, Matrix

argv = sys.argv[sys.argv.index('--') + 1:]
src, out = argv[0], argv[1]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
rig = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
for o in [o for o in bpy.data.objects if o.type == 'MESH']:
    bpy.data.objects.remove(o, do_unlink=True)
rig.name = 'robot'
# Rest pose, world space.
mw = rig.matrix_world
B = {b.name: (mw @ b.head_local, mw @ b.tail_local) for b in rig.data.bones}

def mat(name, rgb, rough, metal=0.0, emit=None):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes['Principled BSDF']
    p.inputs['Base Color'].default_value = (*rgb, 1)
    p.inputs['Roughness'].default_value = rough
    p.inputs['Metallic'].default_value = metal
    if emit:
        p.inputs['Emission Color'].default_value = (*emit, 1)
        p.inputs['Emission Strength'].default_value = 2.0
    return m

M = {
    'shell': mat('shell', (0.86, 0.87, 0.88), 0.35),
    'joint': mat('joint', (0.07, 0.075, 0.08), 0.55, 0.3),
    'visor': mat('visor', (0.01, 0.012, 0.015), 0.08, 0.2),
    'light': mat('light', (0.2, 0.75, 1.0), 0.3, 0, (0.2, 0.75, 1.0)),
    'accent': mat('accent', (0.15, 0.36, 0.85), 0.4),
}
parts = []

def frame(a, b, up=Vector((0, -1, 0))):
    """A matrix whose Z runs from a to b, centred at a, X roughly sideways."""
    z = (b - a).normalized()
    x = up.cross(z)
    if x.length < 1e-4:
        x = Vector((1, 0, 0)).cross(z)
    x.normalize()
    y = z.cross(x)
    m = Matrix((x, y, z)).transposed().to_4x4()
    m.translation = a
    return m

def finish(obj, bone, material, bevel=0.0, smooth=True):
    if bevel > 0:
        mod = obj.modifiers.new('bevel', 'BEVEL')
        mod.width = bevel
        mod.segments = 3
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier='bevel')
    obj.data.materials.append(M[material])
    if smooth:
        for p in obj.data.polygons:
            p.use_smooth = True
    vg = obj.vertex_groups.new(name=bone)
    vg.add(list(range(len(obj.data.vertices))), 1.0, 'REPLACE')
    parts.append(obj)
    return obj

def box(bone, centre, size, material='shell', bevel=0.012, m=None):
    bpy.ops.mesh.primitive_cube_add(size=1)
    o = bpy.context.object
    o.scale = size
    bpy.ops.object.transform_apply(scale=True)
    o.matrix_world = (m or Matrix.Identity(4)) @ Matrix.Translation(centre)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    return finish(o, bone, material, bevel)

def limb(bone, a, b, r0, r1, material='shell', pad=0.0, verts=20):
    """A tapered cylinder from a to b (radii r0, r1), its ends pulled in by pad."""
    d = (b - a).normalized()
    a2, b2 = a + d * pad, b - d * pad
    L = (b2 - a2).length
    bpy.ops.mesh.primitive_cone_add(vertices=verts, radius1=r0, radius2=r1, depth=L)
    o = bpy.context.object
    o.matrix_world = frame(a2, b2) @ Matrix.Translation((0, 0, L / 2))
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    mod = o.modifiers.new('bevel', 'BEVEL'); mod.width = min(r0, r1) * 0.35; mod.segments = 3
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.modifier_apply(modifier='bevel')
    return finish(o, bone, material)

def ball(bone, c, r, material='joint', seg=16):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=seg, ring_count=seg // 2, radius=r, location=c)
    o = bpy.context.object
    bpy.ops.object.transform_apply(location=True)
    return finish(o, bone, material)

h = lambda n: B[n][0]
t = lambda n: B[n][1]
V = Vector

# ---- torso: pelvis block, waist joint, abdomen, chest shell, battery pack on the back
box('pelvis', V((0, 0.0, 0.93)), (0.30, 0.19, 0.13), 'joint', 0.03)
box('pelvis', V((0, -0.002, 0.95)), (0.27, 0.2, 0.07), 'shell', 0.025)
limb('spine_01', V((0, 0.02, 0.97)), V((0, 0.02, 1.07)), 0.085, 0.085, 'joint')
box('spine_02', V((0, 0.025, 1.09)), (0.24, 0.16, 0.08), 'shell', 0.03)
box('spine_03', V((0, 0.03, 1.25)), (0.36, 0.22, 0.24), 'shell', 0.05)
box('spine_03', V((0, -0.08, 1.27)), (0.15, 0.02, 0.09), 'accent', 0.01)          # chest plate
box('spine_03', V((0, -0.093, 1.29)), (0.08, 0.01, 0.012), 'light', 0.003)          # status strip
box('spine_03', V((0, 0.16, 1.22)), (0.24, 0.08, 0.26), 'joint', 0.03)              # battery
box('spine_03', V((0, 0.2, 1.24)), (0.16, 0.01, 0.012), 'light', 0.003)             # charge strip
box('spine_03', V((0, 0.03, 1.38)), (0.24, 0.17, 0.05), 'shell', 0.02)              # collar
# ---- neck and head: rounded head, visor wrapping the front, light strip, ear pods
limb('neck_01', h('neck_01'), t('neck_01') + V((0, 0, 0.03)), 0.052, 0.045, 'joint', 0.0, 16)
hc = t('neck_01') + V((0, 0.01, 0.085))
head = box('head', hc, (0.18, 0.21, 0.21), 'shell', 0.06)
box('head', hc + V((0, -0.09, 0.015)), (0.165, 0.05, 0.075), 'visor', 0.022)
box('head', hc + V((0, -0.114, 0.02)), (0.1, 0.004, 0.01), 'light', 0.002)
for s in (1, -1):
    limb('head', hc + V((0.085 * s, 0, 0)), hc + V((0.105 * s, 0, 0)), 0.04, 0.035, 'accent', 0, 16)

for side, s in (('l', 1), ('r', -1)):
    # ---- arms: shoulder ball and cap, upper arm, elbow, forearm, wrist, palm, fingers
    sh = h(f'upperarm_{side}')
    ball(f'clavicle_{side}', h(f'clavicle_{side}').lerp(sh, 0.55), 0.045)
    ball(f'upperarm_{side}', sh, 0.058)
    limb(f'upperarm_{side}', sh, t(f'upperarm_{side}'), 0.05, 0.043, 'shell', 0.045)
    ball(f'lowerarm_{side}', h(f'lowerarm_{side}'), 0.042)
    limb(f'lowerarm_{side}', h(f'lowerarm_{side}'), t(f'lowerarm_{side}'), 0.042, 0.033, 'shell', 0.035)
    ball(f'hand_{side}', h(f'hand_{side}'), 0.028)
    # Palm: from the wrist to the knuckles, flat across the hand.
    wrist, knuckles = h(f'hand_{side}'), (h(f'index_01_{side}') + h(f'pinky_01_{side}')) / 2
    m = frame(wrist, knuckles, up=(h(f'index_01_{side}') - h(f'pinky_01_{side}')).cross(knuckles - wrist).normalized())
    L = (knuckles - wrist).length
    box(f'hand_{side}', V((0, 0, L * 0.55)), (0.08, 0.03, L * 0.95), 'joint', 0.01, m)
    for f in ('index', 'middle', 'ring', 'pinky', 'thumb'):
        for i in (1, 2, 3):
            n = f'{f}_0{i}_{side}'
            r = 0.0085 if f != 'thumb' else 0.0095
            limb(n, h(n), t(n) + (t(n) - h(n)).normalized() * 0.004, r, r * 0.9, 'joint' if i < 3 else 'shell', 0, 10)
    # ---- legs: hip ball, thigh, knee, shin, ankle, foot and toe
    ball(f'thigh_{side}', h(f'thigh_{side}'), 0.07)
    limb(f'thigh_{side}', h(f'thigh_{side}'), t(f'thigh_{side}'), 0.075, 0.058, 'shell', 0.05)
    ball(f'calf_{side}', h(f'calf_{side}'), 0.055)
    box(f'calf_{side}', h(f'calf_{side}') + V((0, -0.06, 0)), (0.08, 0.03, 0.09), 'accent', 0.012)   # knee cap
    limb(f'calf_{side}', h(f'calf_{side}'), t(f'calf_{side}'), 0.058, 0.045, 'shell', 0.05)
    ball(f'foot_{side}', h(f'foot_{side}'), 0.042)
    fc = h(f'foot_{side}')
    box(f'foot_{side}', V((fc.x, -0.07, 0.035)), (0.1, 0.17, 0.06), 'joint', 0.015)
    box(f'ball_{side}', V((t(f'ball_{side}').x, -0.21, 0.025)), (0.095, 0.1, 0.045), 'shell', 0.015)

# ---- one mesh, skinned to the rig
bpy.ops.object.select_all(action='DESELECT')
for o in parts:
    o.select_set(True)
bpy.context.view_layer.objects.active = parts[0]
bpy.ops.object.join()
body = bpy.context.object
body.name = 'robot-body'
body.parent = rig
mod = body.modifiers.new('rig', 'ARMATURE')
mod.object = rig
print('TRIS', sum(len(p.vertices) - 2 for p in body.data.polygons), 'TOP', max((body.matrix_world @ v.co).z for v in body.data.vertices))

for a in bpy.data.actions:
    a.name = a.name.split('_')[0]  # Idle_human -> Idle
bpy.ops.object.select_all(action='SELECT')
bpy.ops.export_scene.gltf(filepath=out, use_selection=True, export_animations=True, export_animation_mode='ACTIONS',
                          export_force_sampling=True, export_optimize_animation_size=True)
print('DONE', out, [a.name for a in bpy.data.actions])
