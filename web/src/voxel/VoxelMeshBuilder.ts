//
//  VoxelMeshBuilder.ts
//
//  Port of WillBirthCake/Voxel/VoxelMeshBuilder.swift. Turns a set of voxels into
//  flat vertex arrays that drop straight into a Three.js `BufferGeometry`.
//
//  The cake is solid — roughly 7000 voxels — so emitting all six faces of every
//  voxel would produce ~82k triangles, almost all of them buried inside the model
//  and invisible. Faces are therefore emitted only where the neighbouring voxel is
//  absent. That is also why an explosion has to rebuild chunks rather than just
//  delete geometry: carving a hole *exposes* interior faces that were never built.
//
//  ## What differs from the Swift version
//
//  RealityKit has no per-vertex colour on a plain mesh, so the Swift builder bakes
//  face shading by routing each face to one of four tinted copies of every material
//  and emits one mesh part per (material × tier). Three.js does have vertex colours,
//  so here the tint is written per vertex and a whole chunk is a single draw call.
//  The shading values and the reason for baking them are unchanged.
//

import type { Vec3, Voxel, VoxelCoord } from './VoxelGrid.ts';

/// How much a face is darkened, purely by which way it points.
///
/// This is the voxel-rendering idiom (Minecraft does the same thing). Light
/// estimated from a camera feed is soft and close to uniform, so every face of a
/// cube receives almost the same light and the model collapses into a silhouette.
/// Baking the separation into the geometry keeps it *relative*: however bright or
/// dim the room is, the faces stay distinguishable.
///
/// The trade-off is that the shading is fixed to the model's axes, so it does not
/// respond to where the light actually is.
export type FaceShadingTier = 'top' | 'sideX' | 'sideZ' | 'bottom';

/// X and Z sides differ so two perpendicular walls meeting at a corner stay
/// readable as two surfaces. A single shared "sides" value loses that edge.
export const TIER_BRIGHTNESS: Readonly<Record<FaceShadingTier, number>> = {
  top: 1.0,
  sideX: 0.8,
  sideZ: 0.66,
  bottom: 0.5,
};

interface Face {
  readonly normal: Vec3;
  readonly tier: FaceShadingTier;
  /// The four corners, as multiples of the voxel size from the voxel's minimum
  /// corner. Wound counter-clockwise seen from outside, which is the front face in
  /// both RealityKit and Three.js.
  readonly corners: readonly [Vec3, Vec3, Vec3, Vec3];
}

/// Same order as `neighbours()` in VoxelGrid: +X, −X, +Y, −Y, +Z, −Z.
export const FACES: readonly Face[] = [
  { normal: [1, 0, 0], tier: 'sideX', corners: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]] },
  { normal: [-1, 0, 0], tier: 'sideX', corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
  { normal: [0, 1, 0], tier: 'top', corners: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]] },
  { normal: [0, -1, 0], tier: 'bottom', corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
  { normal: [0, 0, 1], tier: 'sideZ', corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
  { normal: [0, 0, -1], tier: 'sideZ', corners: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]] },
];

/// Vertex arrays for one mesh. Four vertices and six indices per face.
///
///     const geometry = new THREE.BufferGeometry();
///     geometry.setAttribute('position', new THREE.BufferAttribute(g.positions, 3));
///     geometry.setAttribute('normal', new THREE.BufferAttribute(g.normals, 3));
///     geometry.setAttribute('color', new THREE.BufferAttribute(g.colours, 3));
///     geometry.setIndex(new THREE.BufferAttribute(g.indices, 1));
///
/// with `vertexColors: true` on the material.
export interface VoxelGeometry {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly colours: Float32Array;
  readonly indices: Uint32Array;
  readonly faceCount: number;
}

export interface BuildGeometryOptions {
  /// The voxels to emit geometry for (typically one chunk).
  voxels: readonly Voxel[];
  /// Edge length of one voxel, in metres.
  voxelSize: number;
  /// Subtracted from every coordinate before scaling; see
  /// `VoxelGrid.localOriginOffset`.
  originOffset: Vec3;
  /// Returns `true` when a neighbouring coordinate hides a face. Cake and text pass
  /// different predicates, so the text keeps a complete outer surface while it is
  /// still buried.
  occluder: (coord: VoxelCoord) => boolean;
  /// Colour of one face. Whatever this returns is written to the vertex buffer
  /// untouched, so it must already be in the colour space the renderer expects —
  /// for Three.js that is linear, see `srgbToLinear`.
  colourOf: (materialID: number, tier: FaceShadingTier) => Vec3;
}

/// Builds one mesh for `voxels`.
///
/// Returns `null` when nothing is visible, so the caller can drop the mesh entirely
/// instead of keeping an empty one.
export function buildGeometry(options: BuildGeometryOptions): VoxelGeometry | null {
  const { voxels, voxelSize, originOffset, occluder, colourOf } = options;

  const positions: number[] = [];
  const normals: number[] = [];
  const colours: number[] = [];
  const indices: number[] = [];
  let faceCount = 0;

  for (const voxel of voxels) {
    const c = voxel.coord;
    const minX = (c.x - originOffset[0]) * voxelSize;
    const minY = (c.y - originOffset[1]) * voxelSize;
    const minZ = (c.z - originOffset[2]) * voxelSize;

    for (const face of FACES) {
      const n = face.normal;
      if (occluder({ x: c.x + n[0], y: c.y + n[1], z: c.z + n[2] })) continue;

      const colour = colourOf(voxel.materialID, face.tier);
      const base = faceCount * 4;
      for (const corner of face.corners) {
        positions.push(
          minX + corner[0] * voxelSize,
          minY + corner[1] * voxelSize,
          minZ + corner[2] * voxelSize,
        );
        normals.push(n[0], n[1], n[2]);
        colours.push(colour[0], colour[1], colour[2]);
      }
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      faceCount += 1;
    }
  }

  if (faceCount === 0) return null;

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colours: new Float32Array(colours),
    indices: new Uint32Array(indices),
    faceCount,
  };
}

/// One sRGB channel to linear. Three.js treats vertex colours as linear, while the
/// JSON palette is authored in sRGB.
export function srgbToLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
}

/// A palette colour darkened for one face tier, ready for a Three.js vertex buffer.
///
/// The brightness is applied in sRGB and only then converted. Physically that
/// overstates the darkening, which is the point: it yields the crisp, slightly
/// graphic face separation the voxel look wants, and it is what the iOS build does.
export function shadedColour(rgb: Vec3, tier: FaceShadingTier): Vec3 {
  const brightness = TIER_BRIGHTNESS[tier];
  return [
    srgbToLinear(rgb[0] * brightness),
    srgbToLinear(rgb[1] * brightness),
    srgbToLinear(rgb[2] * brightness),
  ];
}
