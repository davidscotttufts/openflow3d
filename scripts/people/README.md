# People and the humanoid robot

How `examples/assets/human-male.glb`, `human-female.glb`, `robot.glb` and the `skin-*.webp`
textures are made. They are CC0: MakeHuman's system assets are CC0, and the motions, the robot and
these scripts are openflow3d's own. `peopleSlot` (openflow3d/three) uses them; see
[docs/assets.md](../../docs/assets.md#varied-models-people).

These are not part of `npm run models`: they need Blender and the MPFB extension, so the packed
files are committed and these scripts are only for changing them.

## You need

- Blender 4.2 LTS with the [MPFB 2](https://static.makehumancommunity.org/mpfb.html) extension and
  its system assets installed (Blender's preferences, Extensions).
- For packing: `npm i --no-save @gltf-transform/core @gltf-transform/extensions @gltf-transform/functions meshoptimizer sharp`

## Steps

```sh
B=/Applications/Blender.app/Contents/MacOS/Blender
mkdir -p /tmp/people
# 1. The two people: MPFB figure, game_engine rig, the Idle, Walk and Work clips.
$B -b --python scripts/people/build_human.py -- male   /tmp/people/human-male.glb
$B -b --python scripts/people/build_human.py -- female /tmp/people/human-female.glb
# 2. The robot, on the man's rig and clips.
$B -b --factory-startup --python scripts/people/build_robot.py -- /tmp/people/human-male.glb /tmp/people/robot.glb
# 3. Pack into examples/assets (MPFB's skins folder is in Blender's extension data).
node scripts/people/pack.mjs /tmp/people "<blender user resources>/extensions/.user/user_default/mpfb/data/skins"
# 4. Erase the MakeHuman logos from the white T-shirt.
node scripts/people/no-logo.mjs examples/assets/human-male.glb examples/assets/human-female.glb
```

Run the MPFB steps without `--factory-startup`: the extension and its asset path come from your
saved preferences.

## What the scripts do

- `build_human.py` builds one figure (phenotype, four outfits and four hairstyles as separate
  meshes `outfit_<n>` and `hair_<n>`, the CC0 skin), hides the body only where every outfit covers
  it, names the materials by role (`skin`, `hair`, `brows`, `clothes`, `eyes`, `shoes`) so `peopleSlot` can swap
  skins and tint hair and clothes, and writes the clips from bone directions in the armature's
  frame (+X the figure's left, −Y forward, +Z up).
- `build_robot.py` keeps the man's rig and clips and replaces the body with rigid shells, each bound
  to one bone: shell, joints, visor, a light strip and an `accent` material that `peopleSlot` tints.
- `pack.mjs` keeps rotation channels only, simplifies the people, writes WebP textures and the four
  skins per sex (the medium skin is the European skin darkened), and compresses with meshopt.
- `no-logo.mjs` paints the MakeHuman logos on the white T-shirt (`male_casualsuit06`) out with the
  fabric around them, so the people wear plain clothes.
