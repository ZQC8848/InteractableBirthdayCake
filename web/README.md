# web/ — voxel core in TypeScript

The engine-free half of the iOS app, ported so the cake can run in a WebAR project
(Mattercraft / Three.js) without an Apple developer account. Started 2026-12-13.

Nothing here imports Three.js or Mattercraft. A renderer consumes the vertex arrays
and calls back into `CakeModel`; that glue is not written yet.

## What was ported

| Swift | TypeScript | Notes |
|---|---|---|
| `Voxel/VoxelSceneData.swift` | `src/voxel/VoxelSceneData.ts` | Same last-definition-wins rule for duplicate material ids |
| `Voxel/VoxelGrid.swift` | `src/voxel/VoxelGrid.ts` | `localOriginOffset` is public here, so there is one copy of that formula instead of two |
| `Voxel/VoxelMeshBuilder.swift` | `src/voxel/VoxelMeshBuilder.ts` | Emits flat vertex arrays; face shading is a vertex colour, not a material slot |
| `Cake/VoxelTextLayout.swift` | `src/voxel/VoxelTextLayout.ts` | Arithmetic rounded to 32-bit to match Swift |
| `Cake/CakeEntity.swift` (logic only) | `src/voxel/CakeModel.ts` | Chunk building, blast, text placement, glow position |
| `Cake/ExplosionController.swift` (logic only) | `src/voxel/Explosion.ts` | Debris sampling and launch velocity; no physics |

Not ported, on purpose: hand detection and depth (`Hand/`), the AR session
(`AR/`), and anything that creates RealityKit entities.

The voxel data is not duplicated. Both builds read
`WillBirthCake/Resources/cake_voxels.json`.

## Verifying

```bash
node web/tools/verify.ts
```

Needs Node 23.6 or later (it runs TypeScript directly; there are no dependencies to
install). The first part prints the same lines as `./Tools/VerifyVoxelLogic/run.sh`,
so the two can be diffed — see the header of `tools/verify.ts`. The "web only"
sections cover what the Swift tool cannot reach: the mesh builder, `CakeModel`, and
debris.

Run it after changing anything under `src/voxel/`, and run both tools after changing
the text or the JSON.

## Things to know before wiring this into a renderer

- **Imports end in `.ts`.** Node requires that to run the files unbuilt. If the
  bundler in the target project rejects it, strip the suffix from the relative
  imports; nothing else depends on it.
- **Vertex colours are linear.** They are converted from the JSON's sRGB values
  after the face shading is applied, which is what Three.js expects with
  `vertexColors: true`. Do not convert them again.
- **Each chunk can yield two meshes**, `lit` and `emissive`. The candle flames need
  a material that ignores scene lighting.
- **The text mesh wants an unlit material.** See `CakeModel.buildText`.
- **`defaultVoxelSize` is sized for a palm** (cake ≈ 16 cm). Pass a larger size to
  `new CakeModel(scene, size)` for a table or floor; do not scale the meshes, or the
  ray marching will be in different units from what is drawn.
- **`maxDebrisPerBlast = 160` was measured on an iPhone with RealityKit physics.**
  It has not been measured in a browser.
