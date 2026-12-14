//
//  VoxelGrid.ts
//
//  Port of WillBirthCake/Voxel/VoxelGrid.swift. The authoritative runtime state of
//  the cake: which voxel sits where, and which chunk each belongs to.
//
//  Engine-free on purpose, like the Swift original: nothing here imports Three.js or
//  Mattercraft, so `web/tools/verify.ts` can run it under plain Node.
//
//  Hit testing deliberately does NOT go through the renderer's raycaster. The cake's
//  meshes are rebuilt after every explosion; marching the ray through this grid is
//  exact and needs no collision geometry. See `firstSolidVoxel`.
//

export type Vec3 = readonly [number, number, number];

export interface VoxelCoord {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/// Chunk-space coordinate. Same shape as `VoxelCoord`; the brand keeps the two from
/// being mixed up at a call site, which plain structural typing would allow.
export interface ChunkCoord {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly __chunk: true;
}

export interface Voxel {
  readonly coord: VoxelCoord;
  readonly materialID: number;
}

export function coord(x: number, y: number, z: number): VoxelCoord {
  return { x, y, z };
}

// Coordinates are packed into one number so they can key a Map. The Swift version
// hashes a struct; JS has no value-type keys, and string keys are several times
// slower on the hot paths (meshing and ray marching).
//
// The range has to cover more than the model: a ray marched from 10 m away starts
// ~1500 voxels outside it. 2^17 per axis leaves the packed key under 2^51, inside
// the range where doubles are exact integers.
const KEY_SPAN = 131072; // 2^17
const KEY_BIAS = KEY_SPAN / 2;

export function coordKey(c: { x: number; y: number; z: number }): number {
  return (c.x + KEY_BIAS) + (c.y + KEY_BIAS) * KEY_SPAN + (c.z + KEY_BIAS) * KEY_SPAN * KEY_SPAN;
}

/// The six axis-aligned neighbours, in the same order as `FACES` in VoxelMeshBuilder.
export function neighbours(c: VoxelCoord): VoxelCoord[] {
  return [
    coord(c.x + 1, c.y, c.z), coord(c.x - 1, c.y, c.z),
    coord(c.x, c.y + 1, c.z), coord(c.x, c.y - 1, c.z),
    coord(c.x, c.y, c.z + 1), coord(c.x, c.y, c.z - 1),
  ];
}

export class VoxelGrid {
  /// Voxels per chunk edge. Chunks are the unit of mesh rebuilding, so this trades
  /// rebuild cost (smaller is cheaper) against draw calls (larger is fewer).
  static readonly chunkSize = 8;

  private readonly table = new Map<number, Voxel>();
  readonly minCoord: VoxelCoord;
  readonly maxCoord: VoxelCoord;
  readonly voxelSize: number;

  constructor(voxels: readonly Voxel[], voxelSize: number) {
    // Layers overlap — the candle bases sink into the tiers above — so something
    // has to win each shared coordinate. Later layers do; the choice is purely
    // which material shows, since every voxel here is destructible.
    for (const voxel of voxels) {
      this.table.set(coordKey(voxel.coord), voxel);
    }
    this.voxelSize = voxelSize;

    let minX = 0, minY = 0, minZ = 0, maxX = 0, maxY = 0, maxZ = 0;
    if (voxels.length > 0) {
      minX = minY = minZ = Infinity;
      maxX = maxY = maxZ = -Infinity;
      for (const { coord: c } of voxels) {
        if (c.x < minX) minX = c.x;
        if (c.y < minY) minY = c.y;
        if (c.z < minZ) minZ = c.z;
        if (c.x > maxX) maxX = c.x;
        if (c.y > maxY) maxY = c.y;
        if (c.z > maxZ) maxZ = c.z;
      }
    }
    // Fixed at construction, like the Swift version: the model's frame of reference
    // must not shift as voxels are blasted away, or every mesh would have to move.
    this.minCoord = coord(minX, minY, minZ);
    this.maxCoord = coord(maxX, maxY, maxZ);
  }

  // MARK: Queries

  get count(): number {
    return this.table.size;
  }

  /// Current voxels, in insertion order.
  voxels(): IterableIterator<Voxel> {
    return this.table.values();
  }

  isOccupied(c: VoxelCoord): boolean {
    return this.table.has(coordKey(c));
  }

  voxelAt(c: VoxelCoord): Voxel | undefined {
    return this.table.get(coordKey(c));
  }

  static chunkContaining(c: VoxelCoord): ChunkCoord {
    const size = VoxelGrid.chunkSize;
    return {
      x: Math.floor(c.x / size),
      y: Math.floor(c.y / size),
      z: Math.floor(c.z / size),
    } as ChunkCoord;
  }

  /// Every chunk that currently holds at least one voxel.
  occupiedChunks(): ChunkCoord[] {
    const seen = new Map<number, ChunkCoord>();
    for (const voxel of this.table.values()) {
      const chunk = VoxelGrid.chunkContaining(voxel.coord);
      seen.set(coordKey(chunk), chunk);
    }
    return [...seen.values()];
  }

  voxelsInChunk(chunk: ChunkCoord): Voxel[] {
    const size = VoxelGrid.chunkSize;
    const result: Voxel[] = [];
    for (let x = chunk.x * size; x < (chunk.x + 1) * size; x++) {
      for (let y = chunk.y * size; y < (chunk.y + 1) * size; y++) {
        for (let z = chunk.z * size; z < (chunk.z + 1) * size; z++) {
          const voxel = this.table.get(coordKey({ x, y, z }));
          if (voxel) result.push(voxel);
        }
      }
    }
    return result;
  }

  // MARK: Mutation

  /// Removes every voxel whose centre lies within `radius` voxels of `centre`, and
  /// reports which chunks now need their mesh rebuilt.
  ///
  /// The hidden message is not reachable from here: it is a separate mesh on its own
  /// finer grid, not voxels in this table. See VoxelTextLayout.
  ///
  /// The dirty set includes the chunks of the *neighbours* of every removed voxel,
  /// not just the chunks the voxels lived in: carving a hole at a chunk boundary
  /// exposes faces belonging to the adjacent chunk, and those would otherwise stay
  /// invisible, leaving a see-through gap in the cake.
  ///
  /// Deliberately uncapped. Limiting the count here to bound how many debris
  /// fragments a blast spawns quietly couples the *size of the hole* to a physics
  /// budget: raising the radius then changes nothing visible, because keeping the
  /// nearest N voxels of a bigger sphere carves exactly the same smaller sphere.
  /// The debris budget belongs in Explosion.ts.
  removeSphere(centre: VoxelCoord, radius: number): { removed: Voxel[]; dirtyChunks: ChunkCoord[] } {
    const r = Math.ceil(radius);
    const radiusSquared = radius * radius;

    const removed: Voxel[] = [];
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dz = -r; dz <= r; dz++) {
          if (dx * dx + dy * dy + dz * dz > radiusSquared) continue;
          const voxel = this.table.get(
            coordKey({ x: centre.x + dx, y: centre.y + dy, z: centre.z + dz }),
          );
          if (voxel) removed.push(voxel);
        }
      }
    }

    const dirty = new Map<number, ChunkCoord>();
    const mark = (c: VoxelCoord) => {
      const chunk = VoxelGrid.chunkContaining(c);
      dirty.set(coordKey(chunk), chunk);
    };
    for (const voxel of removed) {
      this.table.delete(coordKey(voxel.coord));
      mark(voxel.coord);
      for (const neighbour of neighbours(voxel.coord)) mark(neighbour);
    }

    return { removed, dirtyChunks: [...dirty.values()] };
  }

  /// Whether a straight path along +Z or −Z from `c` reaches outside the model
  /// without meeting a voxel.
  ///
  /// This is the test for "could something at this coordinate be seen", as opposed
  /// to the much weaker "is this coordinate empty". A text cell whose own voxel has
  /// been blasted away can still be completely hidden behind cake in front of it,
  /// and counting that as revealed would declare the message readable while it is
  /// still buried.
  ///
  /// ±Z because that is the text slab's normal: the cake is yawed so its +Z faces
  /// the viewer. Both directions count, since a hole punched through the far side
  /// exposes the message just as well to anyone who walks around.
  isExposedAlongZ(c: VoxelCoord): boolean {
    for (const step of [1, -1]) {
      let z = c.z;
      let blocked = false;
      while (z >= this.minCoord.z && z <= this.maxCoord.z) {
        if (this.table.has(coordKey({ x: c.x, y: c.y, z }))) {
          blocked = true;
          break;
        }
        z += step;
      }
      if (!blocked) return true;
    }
    return false;
  }

  // MARK: Ray marching

  /// Offset applied to every voxel so the model is centred horizontally and its
  /// lowest voxel sits on the anchor plane.
  ///
  /// Public, unlike in the Swift version, where CakeEntity recomputes the same
  /// formula on its own and the two copies have to be kept in step by hand. Mesh
  /// building reads this one, so hit testing and rendering cannot drift apart.
  get localOriginOffset(): Vec3 {
    return [
      (this.minCoord.x + this.maxCoord.x + 1) / 2,
      this.minCoord.y,
      (this.minCoord.z + this.maxCoord.z + 1) / 2,
    ];
  }

  /// Local-space centre of a voxel, in metres, with the grid centred on x/z and
  /// resting on y = 0.
  localCentre(c: VoxelCoord): Vec3 {
    const o = this.localOriginOffset;
    return [
      (c.x - o[0] + 0.5) * this.voxelSize,
      (c.y - o[1] + 0.5) * this.voxelSize,
      (c.z - o[2] + 0.5) * this.voxelSize,
    ];
  }

  /// Walks the ray voxel by voxel (Amanatides & Woo) and returns the first solid
  /// voxel it enters. `origin`/`direction` are in the grid's local space, in metres.
  firstSolidVoxel(origin: Vec3, rawDirection: Vec3, maxDistance = 10): VoxelCoord | null {
    const length = Math.hypot(rawDirection[0], rawDirection[1], rawDirection[2]);
    if (!(length > 0) || !Number.isFinite(length)) return null;
    const dx = rawDirection[0] / length;
    const dy = rawDirection[1] / length;
    const dz = rawDirection[2] / length;

    // Grid space: continuous coordinates where voxel (i,j,k) occupies [i,i+1)³.
    const o = this.localOriginOffset;
    const gx = origin[0] / this.voxelSize + o[0];
    const gy = origin[1] / this.voxelSize + o[1];
    const gz = origin[2] / this.voxelSize + o[2];

    let cx = Math.floor(gx);
    let cy = Math.floor(gy);
    let cz = Math.floor(gz);

    const stepX = dx > 0 ? 1 : -1;
    const stepY = dy > 0 ? 1 : -1;
    const stepZ = dz > 0 ? 1 : -1;

    // Distance (in grid units) to advance one full voxel along each axis. A zero
    // direction component yields Infinity, which correctly means "this axis never
    // triggers a step".
    const tDeltaX = dx === 0 ? Infinity : Math.abs(1 / dx);
    const tDeltaY = dy === 0 ? Infinity : Math.abs(1 / dy);
    const tDeltaZ = dz === 0 ? Infinity : Math.abs(1 / dz);

    const initialCrossing = (position: number, cell: number, stepSign: number, delta: number) => {
      if (!Number.isFinite(delta)) return Infinity;
      const boundary = stepSign > 0 ? cell + 1 : cell;
      return Math.abs((boundary - position) * delta);
    };

    let tMaxX = initialCrossing(gx, cx, stepX, tDeltaX);
    let tMaxY = initialCrossing(gy, cy, stepY, tDeltaY);
    let tMaxZ = initialCrossing(gz, cz, stepZ, tDeltaZ);

    const maxGridDistance = maxDistance / this.voxelSize;
    // Bounded so a ray that misses the model entirely cannot spin forever.
    const stepBudget = Math.floor(maxGridDistance) + 3;

    for (let i = 0; i < stepBudget; i++) {
      if (this.table.has(coordKey({ x: cx, y: cy, z: cz }))) return coord(cx, cy, cz);

      if (tMaxX < tMaxY && tMaxX < tMaxZ) {
        if (tMaxX > maxGridDistance) return null;
        cx += stepX;
        tMaxX += tDeltaX;
      } else if (tMaxY < tMaxZ) {
        if (tMaxY > maxGridDistance) return null;
        cy += stepY;
        tMaxY += tDeltaY;
      } else {
        if (tMaxZ > maxGridDistance) return null;
        cz += stepZ;
        tMaxZ += tDeltaZ;
      }
    }
    return null;
  }
}
