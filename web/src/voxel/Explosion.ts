//
//  Explosion.ts
//
//  The engine-free half of WillBirthCake/Cake/ExplosionController.swift: which of
//  the removed voxels become debris, and how fast each one leaves.
//
//  What moves the fragments afterwards (a physics engine, or a hand-rolled ballistic
//  update) is the renderer's decision and is not made here.
//

import type { Vec3, Voxel } from './VoxelGrid.ts';

export const Tuning = {
  /// Blast radius, in voxels. The hole is always carved at this full size.
  blastRadius: 6.4,
  /// Cap on *debris*, not on the hole. A radius of 6.4 inside solid cake clears on
  /// the order of 700 voxels; throwing every one would swamp the frame, so a random
  /// sample is thrown and the rest simply vanish with the geometry.
  ///
  /// 160 is what an iPhone held with RealityKit rigid bodies. It has not been
  /// measured in a browser — treat it as a starting point.
  maxDebrisPerBlast: 160,
  /// Outward speed at the blast centre, m/s.
  baseSpeed: 2.4,
  /// Fraction of `baseSpeed` still applied at the very edge of the blast.
  edgeSpeedFalloff: 0.35,
  /// Random sideways scatter so the debris does not fly out in a clean shell.
  scatter: 0.5,
  /// Slight upward bias so the blast reads as bursting open rather than sideways.
  upwardBias: 0.35,
  /// Seconds a fragment survives before it is removed.
  debrisLifetime: 4.0,
} as const;

/// Returns a value in [0, 1). Injectable so tests can be deterministic.
export type Random = () => number;

/// Chooses which removed voxels are thrown as debris.
///
/// Sampled at random rather than nearest-first: taking the closest N would leave
/// the whole outer shell of the blast disappearing with no debris at all, which
/// reads as a rendering glitch rather than an explosion.
export function pickDebris(
  removed: readonly Voxel[],
  random: Random = Math.random,
  limit: number = Tuning.maxDebrisPerBlast,
): Voxel[] {
  if (removed.length <= limit) return [...removed];

  // Partial Fisher–Yates: only the first `limit` slots need settling.
  const pool = [...removed];
  for (let i = 0; i < limit; i++) {
    const j = i + Math.floor(random() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  pool.length = limit;
  return pool;
}

/// Launch velocity for one fragment, in m/s: radial from the blast centre, strongest
/// at the centre and tapering toward the edge, plus scatter and an upward bias.
///
/// `centre` and `position` are in the same space, in metres.
export function launchVelocity(
  centre: Vec3,
  position: Vec3,
  voxelSize: number,
  random: Random = Math.random,
): Vec3 {
  const spread = (amount: number) => (random() * 2 - 1) * amount;

  let dx = position[0] - centre[0];
  let dy = position[1] - centre[1];
  let dz = position[2] - centre[2];
  const distance = Math.hypot(dx, dy, dz);

  if (distance > 1e-5) {
    dx /= distance;
    dy /= distance;
    dz /= distance;
  } else {
    // A voxel sitting exactly on the centre has no outward direction of its own, so
    // give it a random one rather than dividing by zero.
    dx = spread(1);
    dy = spread(1) + 0.01;
    dz = spread(1);
    const length = Math.hypot(dx, dy, dz) || 1;
    dx /= length;
    dy /= length;
    dz /= length;
  }

  const blastExtent = Math.max(Tuning.blastRadius * voxelSize, 1e-5);
  const t = Math.min(distance / blastExtent, 1);
  const falloff = 1 + (Tuning.edgeSpeedFalloff - 1) * t;
  const speed = Tuning.baseSpeed * falloff;

  return [
    (dx + spread(Tuning.scatter)) * speed,
    (dy + spread(Tuning.scatter) + Tuning.upwardBias) * speed,
    (dz + spread(Tuning.scatter)) * speed,
  ];
}
