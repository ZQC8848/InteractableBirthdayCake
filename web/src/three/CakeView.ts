//
//  CakeView.ts
//
//  The Three.js half of the cake: turns CakeModel's vertex arrays into meshes, keeps
//  them in step as the cake is blasted, and animates the debris.
//
//  Depends on Three.js only — not on Mattercraft — so the same class runs in the
//  local preview page (web/preview) and inside the Mattercraft component
//  (web/src/mattercraft/VoxelCake.ts). The host owns the render loop, the camera and
//  the input; it adds `root` to its scene, calls `update` every frame and
//  `blastAlongRay` on a tap.
//
//  ## Deliberate differences from the iOS build
//
//  * **Everything is unlit.** The face-direction shading baked into the vertex
//    colours is the whole lighting model. The iOS build layers a spot light and an
//    interior point light on top; here those are left out so the cake looks the same
//    whatever lights the host scene does or does not have. The cost is that the
//    blasted cavity is not lit by the message.
//  * **Debris is not rigid-body physics.** Fragments follow a ballistic arc and
//    bounce on the ground plane, but do not collide with each other. One instanced
//    draw call instead of 160 physics bodies — see `.ai/decisions/
//    explosion-physics-real.md` for what the iOS build chose and why; that reasoning
//    assumed a native physics engine.
//

import * as THREE from 'three';

import { CakeModel, defaultVoxelSize } from '../voxel/CakeModel.ts';
import * as Explosion from '../voxel/Explosion.ts';
import { TIER_BRIGHTNESS, srgbToLinear } from '../voxel/VoxelMeshBuilder.ts';
import type { VoxelGeometry } from '../voxel/VoxelMeshBuilder.ts';
import { coordKey } from '../voxel/VoxelGrid.ts';
import type { ChunkCoord, Vec3 } from '../voxel/VoxelGrid.ts';
import { flattenVoxels } from '../voxel/VoxelSceneData.ts';
import type { VoxelSceneData } from '../voxel/VoxelSceneData.ts';

export interface CakeViewOptions {
  /// Edge length of one voxel, in metres. The cake is 25 voxels across.
  voxelSize?: number;
  /// Replace Math.random, for reproducible debris.
  random?: Explosion.Random;
}

export interface CakeState {
  readonly remainingVoxels: number;
  /// Fraction of the hidden message visible from outside, 0...1.
  readonly textExposure: number;
}

const spawnDuration = 0.55;

export class CakeView {
  /// Add this to the scene. Its origin is the middle of the cake's base; +Y is up
  /// and +Z is the side the hidden message faces.
  readonly root = new THREE.Group();

  /// Called after every blast that removed something, and after `reset`.
  onChange: ((state: CakeState) => void) | null = null;

  private readonly scene: VoxelSceneData;
  private readonly voxelSize: number;
  private readonly random: Explosion.Random;

  private model: CakeModel;

  /// Chunks and text. Separate from `root` so the spawn animation can scale the
  /// cake without dragging debris along with it.
  private readonly body = new THREE.Group();
  private readonly chunkMeshes = new Map<number, THREE.Mesh[]>();
  private textMesh: THREE.Mesh | null = null;

  /// One material for the cake, the flames and the text: all three are unlit and
  /// carry their shading in vertex colours.
  private readonly material = new THREE.MeshBasicMaterial({ vertexColors: true });

  private readonly debris: DebrisPool;
  private spawnElapsed = spawnDuration;

  private readonly inverse = new THREE.Matrix4();
  private readonly tip = new THREE.Vector3();
  private readonly start = new THREE.Vector3();

  constructor(scene: VoxelSceneData, options: CakeViewOptions = {}) {
    this.scene = scene;
    this.voxelSize = options.voxelSize ?? defaultVoxelSize;
    this.random = options.random ?? Math.random;

    this.model = new CakeModel(scene, this.voxelSize);
    this.debris = new DebrisPool(this.voxelSize, this.random);

    this.root.add(this.body);
    this.root.add(this.debris.mesh);
    this.buildAll();
  }

  /// The voxel size that makes this scene's cake `width` metres across. Hosts think
  /// in "how big should the cake be", not in voxel edge lengths.
  static voxelSizeForWidth(scene: VoxelSceneData, width: number): number {
    let min = Infinity;
    let max = -Infinity;
    for (const voxel of flattenVoxels(scene)) {
      if (voxel.coord.x < min) min = voxel.coord.x;
      if (voxel.coord.x > max) max = voxel.coord.x;
    }
    return max >= min ? width / (max - min + 1) : defaultVoxelSize;
  }

  get state(): CakeState {
    return {
      remainingVoxels: this.model.remainingVoxelCount,
      textExposure: this.model.textExposure,
    };
  }

  // MARK: - Host API

  /// Advances the spawn animation and the debris. Call once per frame.
  update(deltaSeconds: number): void {
    // A backgrounded tab resumes with one enormous delta; integrating that in a
    // single step would fire every fragment through the floor.
    const dt = Math.min(Math.max(deltaSeconds, 0), 0.05);

    if (this.spawnElapsed < spawnDuration) {
      this.spawnElapsed = Math.min(this.spawnElapsed + dt, spawnDuration);
      this.body.scale.setScalar(easeOutBack(this.spawnElapsed / spawnDuration));
    }
    this.debris.update(dt);
  }

  /// Pops the cake in from nothing, overshooting slightly before it settles.
  playSpawn(): void {
    this.spawnElapsed = 0;
    this.body.scale.setScalar(0);
  }

  /// Fires a world-space ray at the cake and blasts whatever voxel it hits first.
  /// Returns how many voxels were destroyed; 0 when the ray missed.
  blastAlongRay(worldOrigin: THREE.Vector3, worldDirection: THREE.Vector3): number {
    // The grid works in the cake's local space, so the ray has to come along.
    // Direction is converted as a difference of two points rather than as a vector,
    // so translation drops out and only rotation and scale apply.
    this.body.updateWorldMatrix(true, false);
    this.inverse.copy(this.body.matrixWorld).invert();
    this.start.copy(worldOrigin).applyMatrix4(this.inverse);
    this.tip.copy(worldOrigin).add(worldDirection).applyMatrix4(this.inverse);

    const result = this.model.blast(
      [this.start.x, this.start.y, this.start.z],
      [this.tip.x - this.start.x, this.tip.y - this.start.y, this.tip.z - this.start.z],
      Explosion.Tuning.blastRadius,
    );
    if (!result) return 0;

    for (const chunk of result.dirtyChunks) this.rebuildChunk(chunk);

    for (const voxel of Explosion.pickDebris(result.removed, this.random)) {
      const position = this.model.localCentre(voxel.coord);
      this.debris.spawn(
        position,
        Explosion.launchVelocity(result.localCentre, position, this.voxelSize, this.random),
        this.model.linearColour(voxel.materialID),
      );
    }

    this.onChange?.(this.state);
    return result.removed.length;
  }

  /// For hosts that know *where* a tap landed but not the ray behind it: fires from
  /// `worldEye` through `worldPoint`.
  blastToward(worldEye: THREE.Vector3, worldPoint: THREE.Vector3): number {
    return this.blastAlongRay(worldEye, new THREE.Vector3().subVectors(worldPoint, worldEye));
  }

  /// Puts back a whole cake. The grid is mutated in place by blasts, so the model
  /// is rebuilt from the scene data rather than repaired.
  reset(): void {
    this.clearMeshes();
    this.debris.clear();
    this.model = new CakeModel(this.scene, this.voxelSize);
    this.buildAll();
    this.onChange?.(this.state);
  }

  dispose(): void {
    this.clearMeshes();
    this.debris.dispose();
    this.material.dispose();
    this.root.removeFromParent();
  }

  // MARK: - Meshes

  private buildAll(): void {
    for (const chunk of this.model.chunks()) this.rebuildChunk(chunk);

    const text = this.model.buildText();
    if (text) {
      this.textMesh = new THREE.Mesh(toBufferGeometry(text), this.material);
      this.body.add(this.textMesh);
    }
  }

  /// Replaces one chunk's meshes with geometry built from the current grid.
  private rebuildChunk(chunk: ChunkCoord): void {
    const key = coordKey(chunk);
    for (const mesh of this.chunkMeshes.get(key) ?? []) {
      this.body.remove(mesh);
      mesh.geometry.dispose();
    }

    const built = this.model.buildChunk(chunk);
    const meshes: THREE.Mesh[] = [];
    for (const geometry of [built.lit, built.emissive]) {
      if (!geometry) continue;
      const mesh = new THREE.Mesh(toBufferGeometry(geometry), this.material);
      this.body.add(mesh);
      meshes.push(mesh);
    }

    // Fully carved away — forget the chunk rather than keeping an empty entry.
    if (meshes.length > 0) this.chunkMeshes.set(key, meshes);
    else this.chunkMeshes.delete(key);
  }

  private clearMeshes(): void {
    for (const meshes of this.chunkMeshes.values()) {
      for (const mesh of meshes) {
        this.body.remove(mesh);
        mesh.geometry.dispose();
      }
    }
    this.chunkMeshes.clear();
    if (this.textMesh) {
      this.body.remove(this.textMesh);
      this.textMesh.geometry.dispose();
      this.textMesh = null;
    }
  }
}

function toBufferGeometry(source: VoxelGeometry): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(source.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(source.normals, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(source.colours, 3));
  geometry.setIndex(new THREE.BufferAttribute(source.indices, 1));
  // Without this the first frustum test computes it lazily, on the frame the chunk
  // first appears — which after a blast is the frame already paying for the rebuild.
  geometry.computeBoundingSphere();
  return geometry;
}

/// 0 → 1 with a single overshoot to about 1.1 on the way.
function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const u = t - 1;
  return 1 + c3 * u * u * u + c1 * u * u;
}

// MARK: - Debris

/// Every flying fragment, drawn as one instanced mesh.
///
/// Sized for three blasts' worth in the air at once: fragments live four seconds and
/// a blast throws at most 160. Past that the oldest are recycled, which nobody
/// watching a cake explode will notice.
class DebrisPool {
  readonly mesh: THREE.InstancedMesh;

  private readonly capacity = Explosion.Tuning.maxDebrisPerBlast * 3;
  private readonly halfSize: number;
  private readonly random: Explosion.Random;

  private count = 0;
  private readonly position: Float32Array;
  private readonly velocity: Float32Array;
  private readonly axis: Float32Array;
  private readonly angle: Float32Array;
  private readonly spin: Float32Array;
  private readonly age: Float32Array;
  private readonly colour: Float32Array;

  private readonly dummy = new THREE.Object3D();
  private readonly tint = new THREE.Color();
  private readonly spinAxis = new THREE.Vector3();

  constructor(voxelSize: number, random: Explosion.Random) {
    this.halfSize = voxelSize / 2;
    this.random = random;

    const n = this.capacity;
    this.position = new Float32Array(n * 3);
    this.velocity = new Float32Array(n * 3);
    this.axis = new Float32Array(n * 3);
    this.angle = new Float32Array(n);
    this.spin = new Float32Array(n);
    this.age = new Float32Array(n);
    this.colour = new Float32Array(n * 3);

    // A fragment is one flat colour, and unlit, so a tumbling cube would read as a
    // flickering silhouette. Tinting the box's own faces with the same four tiers
    // the cake uses gives it edges; the instance colour multiplies on top.
    const box = new THREE.BoxGeometry(voxelSize, voxelSize, voxelSize);
    const tiers = [
      TIER_BRIGHTNESS.sideX, TIER_BRIGHTNESS.sideX, // +X, −X
      TIER_BRIGHTNESS.top, TIER_BRIGHTNESS.bottom, // +Y, −Y
      TIER_BRIGHTNESS.sideZ, TIER_BRIGHTNESS.sideZ, // +Z, −Z
    ];
    const tints = new Float32Array(6 * 4 * 3);
    tiers.forEach((tier, face) => tints.fill(srgbToLinear(tier), face * 12, face * 12 + 12));
    box.setAttribute('color', new THREE.BufferAttribute(tints, 3));

    this.mesh = new THREE.InstancedMesh(box, new THREE.MeshBasicMaterial({ vertexColors: true }), n);
    this.mesh.count = 0;
    // Instances spread far outside the unit box the mesh's own bounds describe.
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    // Created now, not lazily by the first setColorAt. The mesh is drawn (with no
    // instances) from the first frame, and older Three.js — Mattercraft accepts back
    // to r150 — compiles the shader on that draw without per-instance colour and
    // never recompiles when the attribute turns up later. Every fragment then
    // renders white. Reproduced on r150.1; r164 recompiles and hid the problem.
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3).fill(1), 3);
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  }

  spawn(position: Vec3, velocity: Vec3, colour: Vec3): void {
    // Full: overwrite the oldest fragment, which is the one closest to vanishing
    // anyway.
    const i = this.count < this.capacity ? this.count++ : this.oldest();

    this.position.set(position, i * 3);
    this.velocity.set(velocity, i * 3);
    this.colour.set(colour, i * 3);

    this.spinAxis.set(this.random() - 0.5, this.random() - 0.5, this.random() - 0.5);
    if (this.spinAxis.lengthSq() < 1e-6) this.spinAxis.set(0, 1, 0);
    this.spinAxis.normalize();
    this.axis.set([this.spinAxis.x, this.spinAxis.y, this.spinAxis.z], i * 3);
    this.angle[i] = 0;
    this.spin[i] = (this.random() * 2 - 1) * 12;
    this.age[i] = 0;
  }

  update(dt: number): void {
    const lifetime = Explosion.Tuning.debrisLifetime;
    const fadeTime = 0.3;
    const floor = this.halfSize;

    for (let i = 0; i < this.count; i++) {
      this.age[i] += dt;
      if (this.age[i] >= lifetime) {
        this.removeAt(i);
        i -= 1;
        continue;
      }

      const p = i * 3;
      this.velocity[p + 1] -= 9.8 * dt;
      this.position[p] += this.velocity[p] * dt;
      this.position[p + 1] += this.velocity[p + 1] * dt;
      this.position[p + 2] += this.velocity[p + 2] * dt;

      // The cake's base is on y = 0, which is the surface it was placed on.
      if (this.position[p + 1] < floor && this.velocity[p + 1] < 0) {
        this.position[p + 1] = floor;
        this.velocity[p + 1] *= -0.25;
        this.velocity[p] *= 0.6;
        this.velocity[p + 2] *= 0.6;
        this.spin[i] *= 0.5;
        // Too slow to see another bounce: let it rest instead of jittering.
        if (this.velocity[p + 1] < 0.15) this.velocity[p + 1] = 0;
      }
      this.angle[i] += this.spin[i] * dt;

      this.dummy.position.set(this.position[p], this.position[p + 1], this.position[p + 2]);
      this.spinAxis.set(this.axis[p], this.axis[p + 1], this.axis[p + 2]);
      this.dummy.quaternion.setFromAxisAngle(this.spinAxis, this.angle[i]);
      // Shrinks out over the last moments rather than popping. Fading opacity would
      // need a transparent, sorted material for what is a quarter-second effect.
      this.dummy.scale.setScalar(Math.min((lifetime - this.age[i]) / fadeTime, 1));
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
      this.mesh.setColorAt(i, this.tint.setRGB(this.colour[p], this.colour[p + 1], this.colour[p + 2]));
    }

    this.mesh.count = this.count;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  clear(): void {
    this.count = 0;
    this.mesh.count = 0;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.removeFromParent();
  }

  private oldest(): number {
    let index = 0;
    for (let i = 1; i < this.count; i++) {
      if (this.age[i] > this.age[index]) index = i;
    }
    return index;
  }

  private removeAt(i: number): void {
    const last = this.count - 1;
    if (i !== last) {
      for (const buffer of [this.position, this.velocity, this.axis, this.colour]) {
        buffer.copyWithin(i * 3, last * 3, last * 3 + 3);
      }
      this.angle[i] = this.angle[last];
      this.spin[i] = this.spin[last];
      this.age[i] = this.age[last];
    }
    this.count = last;
  }
}
