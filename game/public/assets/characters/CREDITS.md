# Character asset credits

All files in this folder were produced from the sources below with an offline pipeline
(glTF-Transform 4.5 + meshoptimizer + sharp): animations stripped/resampled, meshes
simplified to ~9k triangles, textures resized and re-encoded as WebP, clothing-region
masks baked into `COLOR_0`, meshopt-compressed.

| File | Source asset | Source URL | Author | Licence |
|---|---|---|---|---|
| `woman.glb` (~175 KB) | `Michelle.glb` (Mixamo character "Michelle", rigged) | https://github.com/mrdoob/three.js/blob/dev/examples/models/gltf/Michelle.glb | Adobe Mixamo, via three.js examples | Mixamo characters/animations: royalty-free for use in games under Adobe's Mixamo terms |
| `officer.glb` (~345 KB, incl. Idle/Walk/Run clips) | `Soldier.glb` (Mixamo "Vanguard" + Mixamo clips) | https://github.com/mrdoob/three.js/blob/dev/examples/models/gltf/Soldier.glb | Adobe Mixamo, via three.js examples | as above |
| `anims.glb` (~240 KB, skeleton + idle/walk/run/agree/headShake/sad_pose/sneak_pose) | `Xbot.glb` (Mixamo X Bot + Mixamo clips; mesh removed) | https://github.com/mrdoob/three.js/blob/dev/examples/models/gltf/Xbot.glb | Adobe Mixamo, via three.js examples | as above |

**Licence caveats (to resolve before a commercial release):**

- Mixamo assets are generally usable royalty-free in games (including commercially) by Adobe account
  holders, but they may not be redistributed as standalone assets. Re-check Adobe's current Mixamo
  terms, and ideally re-download the characters/animations under the project's own Adobe account.
- The male civilian body has no file of its own: `src/player/CharacterAssets.ts` derives it at
  load time from `woman.glb` (Michelle): short hair, flatter chest, narrower hips, a T-shirt mask,
  taller and broader build. The crowd recolours it with civilian clothing, hats and bags. Up close
  it still reads as fairly androgynous (face, arms and trousers come from the woman model).
  (The earlier Ready Player Me avatar, `man.glb`, was removed because its licence was unclear.)
- No CC0 *realistic* rigged humans with Mixamo-compatible skeletons were found during this pass
  (Quaternius / OpenGameArt options are stylised low-poly). The runtime retargeter in
  `src/player/CharacterAssets.ts` accepts any Mixamo-named rig (`mixamorig:Hips` or plain `Hips`),
  so a replacement body is a drop-in: run it through the same pipeline.
