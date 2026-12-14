//
//  CakeModel.ts
//
//  The engine-free half of WillBirthCake/Cake/CakeEntity.swift: everything that
//  class decides (which chunks exist, what a blast removes, where the text sits)
//  without the RealityKit entities it decides it for.
//
//  A renderer drives it like this:
//
//  1. `chunks()` + `buildChunk()` once, to create a mesh per chunk.
//  2. `buildText()` once. The text is never rebuilt.
//  3. On a tap, `blast()`; then `buildChunk()` again for each chunk it reports dirty,
//     replacing that chunk's mesh (or removing it when the result is empty).
//
//  All positions are in the cake's local space, in metres: centred on x/z, base on
//  y = 0, +Z the face the hidden message looks out of.
//

import { VoxelGrid, coord } from './VoxelGrid.ts';
import type { ChunkCoord, Vec3, Voxel, VoxelCoord } from './VoxelGrid.ts';
import { flattenVoxels, materialsByID } from './VoxelSceneData.ts';
import type { VoxelMaterialRecord, VoxelSceneData } from './VoxelSceneData.ts';
import { TIER_BRIGHTNESS, buildGeometry, shadedColour, srgbToLinear } from './VoxelMeshBuilder.ts';
import type { FaceShadingTier, VoxelGeometry } from './VoxelMeshBuilder.ts';
import * as TextLayout from './VoxelTextLayout.ts';

/// Edge length of one voxel in metres. 25 voxels across × 0.0065 m ≈ 16 cm wide,
/// sized for a cake sitting in an open palm. A cake placed on a table or the floor
/// probably wants to be bigger; pass a different size to the constructor rather than
/// scaling the meshes, so ray marching and debris stay in the same units.
export const defaultVoxelSize = 0.0065;

/// Geometry for one chunk, split by whether the material lights itself.
///
/// Two meshes rather than one because a vertex buffer carries no emissive channel:
/// the candle flames need a material that ignores scene lighting, the rest of the
/// cake needs one that responds to it. Either half is `null` when it has no visible
/// faces, which for `emissive` is almost every chunk.
export interface ChunkGeometry {
  readonly lit: VoxelGeometry | null;
  readonly emissive: VoxelGeometry | null;
}

export interface BlastResult {
  readonly removed: readonly Voxel[];
  /// Blast centre in local space, used to aim the debris outward.
  readonly localCentre: Vec3;
  /// Chunks whose meshes are now stale. Includes neighbours of the carved region.
  readonly dirtyChunks: readonly ChunkCoord[];
}

export class CakeModel {
  readonly grid: VoxelGrid;
  readonly voxelSize: number;
  private readonly palette: Map<number, VoxelMaterialRecord>;

  constructor(scene: VoxelSceneData, voxelSize: number = defaultVoxelSize) {
    this.voxelSize = voxelSize;
    this.grid = new VoxelGrid(flattenVoxels(scene), voxelSize);
    this.palette = materialsByID(scene);
  }

  // MARK: - Cake geometry

  /// Chunks that currently hold voxels. Call once at start-up; afterwards `blast()`
  /// says which ones changed.
  chunks(): ChunkCoord[] {
    return this.grid.occupiedChunks();
  }

  /// Builds one chunk's geometry from the current grid state.
  buildChunk(chunk: ChunkCoord): ChunkGeometry {
    const lit: Voxel[] = [];
    const emissive: Voxel[] = [];
    for (const voxel of this.grid.voxelsInChunk(chunk)) {
      (this.isEmissive(voxel.materialID) ? emissive : lit).push(voxel);
    }

    // Both halves are culled against the whole grid, not against their own half: a
    // flame voxel sitting on a candle hides the candle's top face and vice versa.
    const shared = {
      voxelSize: this.voxelSize,
      originOffset: this.grid.localOriginOffset,
      occluder: (c: VoxelCoord) => this.grid.isOccupied(c),
    };

    return {
      lit: buildGeometry({
        ...shared,
        voxels: lit,
        colourOf: (id, tier) => shadedColour(this.rgb(id), tier),
      }),
      emissive: buildGeometry({
        ...shared,
        voxels: emissive,
        // Left at full strength on every face: a candle flame is its own light
        // source, so the direction a face happens to point should not dim it.
        colourOf: (id) => {
          const [r, g, b] = this.rgb(id);
          return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
        },
      }),
    };
  }

  /// How strongly an emissive material should glow, from the JSON's `emissive ×
  /// emissiveIntensity`. Zero for ordinary materials.
  emissiveStrength(materialID: number): number {
    const record = this.palette.get(materialID);
    return record ? record.emissive * record.emissiveIntensity : 0;
  }

  // MARK: - Hidden message

  /// Builds the hidden message. Call once.
  ///
  /// The text has its own grid, `TextLayout.scale` cake-voxels per cell, so it is
  /// meshed in its own coordinate space and mapped into the cake's by the offset
  /// below rather than by a transform on the mesh — the returned geometry is already
  /// correctly sized and positioned, with no scale factor for later code to trip
  /// over.
  ///
  /// Its faces are hidden only by *other text cells*, never by cake, so it carries a
  /// complete outer surface from the start and is simply uncovered as the cake
  /// around it is destroyed.
  ///
  /// The colours are meant for an unlit material (`MeshBasicMaterial` with
  /// `vertexColors`): the message has to stay bright inside a cavity that scene
  /// lighting barely reaches. Face tiers are compressed to a quarter of their
  /// strength — a self-luminous surface really is flatter than a reflective one, but
  /// flattening it completely loses the block edges that make the letters read as
  /// voxels.
  buildText(): VoxelGeometry | null {
    const coords = TextLayout.cells.map((cell) => coord(cell.u, -cell.v, 0));
    const occupied = new Set(coords.map((c) => `${c.x},${c.y}`));
    const origin = this.grid.localOriginOffset;
    const scale = TextLayout.scale;

    // Chosen so text space maps onto the cake's grid: the block centres on x = 0,
    // its top edge lands on `topY`, and the slab sits on `planeZ`.
    const textOffset: Vec3 = [
      TextLayout.blockWidth / 2 + origin[0] / scale,
      1 - (TextLayout.topY - origin[1]) / scale,
      0.5 - (TextLayout.planeZ + 0.5 - origin[2]) / scale,
    ];

    return buildGeometry({
      voxels: coords.map((c) => ({ coord: c, materialID: 0 })),
      voxelSize: scale * this.voxelSize,
      originOffset: textOffset,
      occluder: (c) => c.z === 0 && occupied.has(`${c.x},${c.y}`),
      colourOf: (_id, tier) => {
        const glow = 1 - (1 - TIER_BRIGHTNESS[tier]) * 0.25;
        return [
          srgbToLinear(TextLayout.colour[0] * glow),
          srgbToLinear(TextLayout.colour[1] * glow),
          srgbToLinear(TextLayout.colour[2] * glow),
        ];
      },
    });
  }

  /// Where a small point light belongs to make the message read as glowing: the
  /// middle of the text block. It works because of how the text is seen — through a
  /// blasted cavity whose walls face inward and catch the light, while the cake's
  /// outer shell faces away from it and stays unlit.
  get glowLightPosition(): Vec3 {
    const origin = this.grid.localOriginOffset;
    const centre = TextLayout.glowCentre;
    return [
      (centre[0] - origin[0]) * this.voxelSize,
      (centre[1] - origin[1]) * this.voxelSize,
      (centre[2] - origin[2]) * this.voxelSize,
    ];
  }

  /// Fraction of the hidden message now visible from outside, 0...1.
  get textExposure(): number {
    return TextLayout.exposedFraction(this.grid);
  }

  // MARK: - Interaction

  /// Finds the first solid voxel along a ray and carves a sphere around it.
  ///
  /// `rayOrigin` and `rayDirection` are in the cake's **local space** — transform a
  /// world-space ray by the inverse of the cake's world matrix first. `radius` is in
  /// voxels. Returns `null` when the ray misses the cake.
  blast(rayOrigin: Vec3, rayDirection: Vec3, radius: number): BlastResult | null {
    const hit = this.grid.firstSolidVoxel(rayOrigin, rayDirection);
    if (!hit) return null;

    const { removed, dirtyChunks } = this.grid.removeSphere(hit, radius);
    if (removed.length === 0) return null;

    return { removed, localCentre: this.grid.localCentre(hit), dirtyChunks };
  }

  localCentre(c: VoxelCoord): Vec3 {
    return this.grid.localCentre(c);
  }

  get remainingVoxelCount(): number {
    return this.grid.count;
  }

  /// Colour for a debris cube. It is one solid colour on all six sides, so it cannot
  /// use the per-face tiers; the mid tier reads as neither a lit top nor a shadowed
  /// underside as it tumbles.
  debrisColour(materialID: number): Vec3 {
    const midTier: FaceShadingTier = 'sideX';
    return shadedColour(this.rgb(materialID), midTier);
  }

  /// A material's unshaded colour, linear. For renderers that apply the face tiers
  /// themselves — instanced debris multiplies this by a per-face tint.
  linearColour(materialID: number): Vec3 {
    const [r, g, b] = this.rgb(materialID);
    return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
  }

  // MARK: - Palette

  private rgb(materialID: number): Vec3 {
    const record = this.palette.get(materialID);
    // Magenta, not a quiet grey: a voxel pointing at a material the file does not
    // define is a data error and should be impossible to miss.
    return record ? [record.r, record.g, record.b] : [1, 0, 1];
  }

  private isEmissive(materialID: number): boolean {
    return (this.palette.get(materialID)?.emissive ?? 0) > 0;
  }
}
