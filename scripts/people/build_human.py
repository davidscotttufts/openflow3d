# Builds one warehouse worker with MPFB (MakeHuman, CC0 assets), adds three motion clips
# written here (Idle, Walk, Work) on the game_engine rig, and exports a glTF.
# Usage: blender -b --python build_human.py -- <male|female> <out.glb>
import bpy, sys, math
from mathutils import Vector, Quaternion

argv = sys.argv[sys.argv.index('--') + 1:]
sex, out = argv[0], argv[1]
male = sex == 'male'
from bl_ext.user_default.mpfb.services.humanservice import HumanService

bpy.ops.wm.read_factory_settings(use_empty=True)
info = HumanService._create_default_human_info_dict()
info.update({
    'phenotype': {'gender': 1.0 if male else 0.0, 'age': 0.45, 'muscle': 0.55, 'weight': 0.5, 'proportions': 0.6, 'height': 0.5,
                  'cupsize': 0.5, 'firmness': 0.5, 'race': {'african': 0.34, 'asian': 0.33, 'caucasian': 0.33}},
    'rig': 'game_engine',
    'proxy': 'male_generic/male_generic.proxy' if male else 'female_generic/female_generic.proxy',
    'eyes': 'low-poly/low-poly.mhclo', 'eyebrows': 'eyebrow001/eyebrow001.mhclo', 'eyelashes': '',
    'hair': 'short02/short02.mhclo' if male else 'ponytail01/ponytail01.mhclo',
    'clothes': ['male_worksuit01/male_worksuit01.mhclo' if male else 'female_casualsuit01/female_casualsuit01.mhclo', 'shoes02/shoes02.mhclo'],
    'skin_mhmat': ('young_caucasian_male/young_caucasian_male.mhmat' if male else 'young_caucasian_female/young_caucasian_female.mhmat'),
    'skin_material_type': 'MAKESKIN', 'clothes_material_type': 'MAKESKIN', 'eyes_material_type': 'MAKESKIN',
})
settings = HumanService.get_default_deserialization_settings()
settings.update({'subdiv_levels': 0, 'override_skin_model': 'MAKESKIN', 'override_rig': 'game_engine'})
basemesh = HumanService.deserialize_from_dict(info, settings)
rig = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
rig.name = 'human'

# Name the materials by role, so the app can swap the skin and tint clothes and hair.
for o in bpy.data.objects:
    if o.type != 'MESH' or o == basemesh:
        continue
    for slot in o.material_slots:
        m = slot.material
        if not m:
            continue
        n = o.name.lower()
        role = 'skin' if ('generic' in n or 'body' in n) else 'hair' if ('short' in n or 'ponytail' in n) else 'eyes' if 'low-poly' in n else 'brows' if 'eyebrow' in n else 'shoes' if 'shoes' in n else 'clothes'
        m.name = role

# ------------------------------------------------------------------ motion clips
# Each key gives world directions (armature space: +X the figure's left, −Y forward, +Z up)
# for some bones; a bone without one keeps its parent's turn. Local rotations follow.
pb = rig.pose.bones
order = [b.name for b in rig.data.bones]  # parents before children
rest_q = {b.name: b.matrix_local.to_quaternion() for b in rig.data.bones}
rest_dir = {b.name: (b.tail_local - b.head_local).normalized() for b in rig.data.bones}
parent = {b.name: (b.parent.name if b.parent else None) for b in rig.data.bones}

def d(x, y, z):
    return Vector((x, y, z)).normalized()

def sag(angle_deg, side=0.0, down=True):
    """A limb direction in the sagittal plane: angle forward of straight down (degrees)."""
    a = math.radians(angle_deg)
    return d(side, -math.sin(a), -math.cos(a))

def pose_key(dirs, frame):
    world = {}
    for name in order:
        p = parent[name]
        wp = world[p] if p else Quaternion()
        cur = wp @ rest_dir[name]
        if name in dirs:
            delta = cur.rotation_difference(dirs[name])
        else:
            delta = Quaternion()
        wb = delta @ wp
        world[name] = wb
        local = rest_q[name].inverted() @ wp.inverted() @ wb @ rest_q[name]
        bone = pb[name]
        bone.rotation_mode = 'QUATERNION'
        bone.rotation_quaternion = local
        bone.keyframe_insert('rotation_quaternion', frame=frame)

def mirror(v):
    return Vector((-v.x, v.y, v.z))

def stand(extra=None):
    """Relaxed standing: arms hang by the sides, elbows a little bent, legs straight."""
    dirs = {
        'upperarm_l': d(0.12, 0.02, -1), 'lowerarm_l': d(0.06, -0.25, -1), 'hand_l': d(0.04, -0.2, -1),
        'thigh_l': d(0.03, 0.0, -1), 'calf_l': d(0.03, 0.02, -1),
    }
    for k in list(dirs):
        dirs[k.replace('_l', '_r')] = mirror(dirs[k])
    if extra:
        dirs.update(extra)
    return dirs

FPS = 24
bpy.context.scene.render.fps = FPS

def clip(name, seconds, keys):
    """keys: list of (phase 0..1, dirs)."""
    act = bpy.data.actions.new(name)
    rig.animation_data_create()
    rig.animation_data.action = act
    for ph, dirs in keys:
        pose_key(dirs, 1 + round(ph * seconds * FPS))
    track = rig.animation_data.nla_tracks.new()
    track.name = name
    track.strips.new(name, 1, act)
    rig.animation_data.action = None

# Idle: weight shift and breathing over 4 s.
idle = []
for i in range(5):
    ph = i / 4
    s = math.sin(2 * math.pi * ph)
    idle.append((ph, stand({'spine_03': d(0, 0.02 * s - 0.03, 1), 'head': d(0.03 * s, -0.12, 1)})))
clip('Idle', 4.0, idle)

# Walk: a 1.1 s stride; legs swing ±24°, knees bend in swing, arms counter-swing.
walk = []
for i in range(9):
    ph = i / 8
    def leg(off):
        w = 2 * math.pi * (ph + off)
        th = 24 * math.sin(w)
        bend = 50 * max(0.0, math.cos(w)) ** 2 + 5
        return sag(th, 0.03), sag(th - bend, 0.03)
    tl, cl = leg(0.0)
    tr, cr = leg(0.5)
    arm_l = -16 * math.sin(2 * math.pi * ph)
    extra = {
        'thigh_l': tl, 'calf_l': cl, 'thigh_r': mirror(tr), 'calf_r': mirror(cr),
        'upperarm_l': sag(arm_l, 0.12), 'lowerarm_l': sag(arm_l + 25, 0.06), 'hand_l': sag(arm_l + 22, 0.04),
        'upperarm_r': mirror(sag(-arm_l, 0.12)), 'lowerarm_r': mirror(sag(-arm_l + 25, 0.06)), 'hand_r': mirror(sag(-arm_l + 22, 0.04)),
        'spine_03': d(0, -0.06, 1), 'head': d(0, -0.1, 1),
    }
    walk.append((ph, stand(extra)))
clip('Walk', 1.1, walk)

# Work: lean in over a table at about 0.95 m and move items across with both hands, 2.4 s.
work = []
for i in range(9):
    ph = i / 8
    s = math.sin(2 * math.pi * ph)
    extra = {
        'spine_01': d(0, -0.12, 1), 'spine_03': d(0, -0.32, 1), 'head': d(0.1 * s, -0.75, 1),
        'upperarm_l': d(0.2 + 0.15 * s, -0.75, -0.75), 'lowerarm_l': d(-0.15 + 0.25 * s, -1, -0.15), 'hand_l': d(-0.1 + 0.2 * s, -1, -0.45),
        'upperarm_r': d(-0.2 + 0.15 * s, -0.75, -0.75), 'lowerarm_r': d(0.15 + 0.25 * s, -1, -0.15), 'hand_r': d(0.1 + 0.2 * s, -1, -0.45),
    }
    work.append((ph, stand(extra)))
clip('Work', 2.4, work)

# ------------------------------------------------------------------ export (the proxy body replaces the basemesh)
bpy.data.objects.remove(basemesh, do_unlink=True)
bpy.ops.object.select_all(action='SELECT')
bpy.ops.export_scene.gltf(filepath=out, use_selection=True, export_apply=True, export_animations=True, export_animation_mode='NLA_TRACKS',
                          export_image_format='JPEG', export_jpeg_quality=85, export_force_sampling=True, export_optimize_animation_size=True)
print('DONE', out, [(o.name, o.type) for o in bpy.data.objects])
