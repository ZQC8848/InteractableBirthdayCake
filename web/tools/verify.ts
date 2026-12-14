//
//  verify.ts
//
//  Port of Tools/VerifyVoxelLogic/main.swift, plus checks for the parts that only
//  exist on the web side (vertex-array meshing, CakeModel).
//
//  Everything up to the "web only" banner prints the same lines as the Swift tool,
//  in the same format, so the two outputs can be diffed:
//
//      ./Tools/VerifyVoxelLogic/run.sh > /tmp/swift.txt
//      node web/tools/verify.ts        > /tmp/web.txt
//      diff /tmp/swift.txt <(sed '/web only/,$d' /tmp/web.txt)
//
//  The only expected difference is the final verdict line, which the web run prints
//  after its extra sections. A difference anywhere else means the port has drifted.
//
//  Needs Node 23.6 or later, which runs TypeScript directly. No dependencies.
//

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CakeModel, Explosion, FACES, TextLayout, VoxelGrid, coord, coordKey, flattenVoxels,
  materialsByID, neighbours, packScene, parseVoxelScene, unpackScene,
} from '../src/voxel/index.ts';
import type { Vec3, VoxelCoord, VoxelGeometry } from '../src/voxel/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const jsonPath = process.argv[2]
  ?? resolve(here, '../../WillBirthCake/Resources/cake_voxels.json');
const scene = parseVoxelScene(JSON.parse(readFileSync(jsonPath, 'utf8')));

let failures = 0;
function check(label: string, condition: boolean, detail = ''): void {
  console.log(`  ${condition ? 'PASS' : 'FAIL'}  ${label} ${detail}`);
  if (!condition) failures += 1;
}

// Formatting helpers that mimic how Swift prints these values.
const show = (c: VoxelCoord | null) =>
  c ? `VoxelCoord(x: ${c.x}, y: ${c.y}, z: ${c.z})` : 'nil';
const optional = (c: VoxelCoord | null) => (c ? `Optional(${show(c)})` : 'nil');
const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

console.log('== decoding ==');
check('models', scene.models.length === 6, `got ${scene.models.length}`);
check('materials array has duplicates', scene.materials.length === 16, `got ${scene.materials.length}`);
const byID = materialsByID(scene);
check('materialsByID collapses duplicates', byID.size === 13, `got ${byID.size}`);
check('id 1 resolves to cake_pink (last wins)', byID.get(1)?.name === 'cake_pink', `got ${byID.get(1)?.name ?? 'nil'}`);
check('id 2 resolves to frosting_white', byID.get(2)?.name === 'frosting_white', `got ${byID.get(2)?.name ?? 'nil'}`);
check('id 3 resolves to frosting_pink', byID.get(3)?.name === 'frosting_pink', `got ${byID.get(3)?.name ?? 'nil'}`);

// Build the grid exactly the way CakeModel does.
const voxelSize = 0.0065;
const allVoxels = flattenVoxels(scene);
const newGrid = () => new VoxelGrid(allVoxels, voxelSize);
const grid = newGrid();

console.log('\n== grid ==');
// 6847 records collapse to 6805 distinct coordinates: 42 candle voxels sink into
// the tiers above them.
check('total voxels', grid.count === 6805, `got ${grid.count}`);
console.log(`  info  bbox ${show(grid.minCoord)} .. ${show(grid.maxCoord)}`);
const extent = [
  (grid.maxCoord.x - grid.minCoord.x + 1) * voxelSize,
  (grid.maxCoord.y - grid.minCoord.y + 1) * voxelSize,
  (grid.maxCoord.z - grid.minCoord.z + 1) * voxelSize,
];
console.log(`  info  physical size ${extent.map((v) => v.toFixed(3)).join(' x ')} m`);

// Face culling: how many faces actually survive versus the naive all-faces count.
function countVisibleFaces(g: VoxelGrid): number {
  let visible = 0;
  for (const voxel of g.voxels()) {
    for (const neighbour of neighbours(voxel.coord)) {
      if (!g.isOccupied(neighbour)) visible += 1;
    }
  }
  return visible;
}
const visibleFaces = countVisibleFaces(grid);
console.log('\n== face culling ==');
console.log(`  info  naive faces  ${grid.count * 6}`);
console.log(`  info  culled faces ${visibleFaces}  (${visibleFaces * 2} triangles)`);
check('culling removes >80% of faces', visibleFaces / (grid.count * 6) < 0.2);

// Ray marching. Fire from outside the cake, straight at the middle, and check we
// land on a real voxel near the surface rather than sailing through.
console.log('\n== ray marching ==');
const centreCoord = coord(
  Math.trunc((grid.minCoord.x + grid.maxCoord.x) / 2),
  Math.trunc((grid.minCoord.y + grid.maxCoord.y) / 2),
  Math.trunc((grid.minCoord.z + grid.maxCoord.z) / 2),
);
const centreLocal = grid.localCentre(centreCoord);
const cameraLocal = add(centreLocal, [0, 0, 0.5]);
const towardCentre = sub(centreLocal, cameraLocal);
{
  const hit = grid.firstSolidVoxel(cameraLocal, towardCentre);
  if (hit) {
    check('ray from +Z hits the cake', true, `at ${show(hit)}`);
    check('hit is a real voxel', grid.isOccupied(hit));
    check('hit is on the near side (z > centre)', hit.z > centreCoord.z, `hit.z=${hit.z} centre.z=${centreCoord.z}`);
  } else {
    check('ray from +Z hits the cake', false, 'returned nil');
  }
}

// From above, aimed down through the candles.
{
  const above = grid.localCentre(coord(centreCoord.x, grid.maxCoord.y + 20, centreCoord.z));
  const hit = grid.firstSolidVoxel(above, [0, -1, 0]);
  if (hit) {
    check('ray from above hits', true, `at ${show(hit)}`);
    check('hit is topmost occupied in that column', !grid.isOccupied(coord(hit.x, hit.y + 1, hit.z)));
  } else {
    check('ray from above hits', false, 'returned nil');
  }
}

// A ray pointing away from the model must miss.
const awayHit = grid.firstSolidVoxel(cameraLocal, [0, 0, 1]);
check('ray pointing away misses', awayHit === null, `got ${optional(awayHit)}`);

// A ray parallel to the model but offset well clear of it must miss.
const besideHit = grid.firstSolidVoxel(add(centreLocal, [0.5, 0, 0.5]), [0, 0, -1]);
check('ray beside the cake misses', besideHit === null, `got ${optional(besideHit)}`);

// Sphere removal. The blast radius is the size of the *hole*; the debris budget is
// a separate concern that lives in Explosion.ts and must not shrink it.
console.log('\n== blast ==');
const blastRadius = 6.4;

// Guard the trap that motivated decoupling the two: with a nearest-N cap on removal,
// doubling the radius would carve an identical hole and look like nothing happened.
const probe = newGrid();
const probeHit = probe.firstSolidVoxel(cameraLocal, towardCentre)!;
const smallBlast = probe.removeSphere(probeHit, 3.2).removed.length;
const bigBlast = newGrid().removeSphere(probeHit, blastRadius).removed.length;
console.log(`  info  radius 3.2 clears ${smallBlast} voxels, radius ${blastRadius} clears ${bigBlast}`);
check('doubling the radius actually enlarges the hole', bigBlast > smallBlast * 3, `${smallBlast} -> ${bigBlast}`);

const before = grid.count;
const surfaceHit = grid.firstSolidVoxel(cameraLocal, towardCentre)!;
const { removed, dirtyChunks: dirty } = grid.removeSphere(surfaceHit, blastRadius);
check('removed something', removed.length > 0, `removed ${removed.length}`);
check('grid shrank by exactly that many', grid.count === before - removed.length);
check('removed voxels are gone', removed.every((v) => !grid.isOccupied(v.coord)));
check('nothing outside the radius was touched', removed.every((v) =>
  Math.hypot(v.coord.x - surfaceHit.x, v.coord.y - surfaceHit.y, v.coord.z - surfaceHit.z)
    <= blastRadius + 0.001));
console.log(`  info  dirty chunks ${dirty.length}`);
const dirtyKeys = new Set(dirty.map(coordKey));
check('dirty set covers every removed voxel\'s chunk',
  removed.every((v) => dirtyKeys.has(coordKey(VoxelGrid.chunkContaining(v.coord)))));

// The hidden message. It is on its own finer grid, so the thing worth checking is
// "is every cell actually buried". A cell that lands outside solid cake is visible
// from the outside before the cake is ever hit — which is exactly the failure that
// ruled out the grid-aligned layouts, and exactly what silently comes back if the
// wording changes.
console.log('\n== hidden text containment ==');

const freshGrid = newGrid();
const isInterior = (c: VoxelCoord) =>
  freshGrid.isOccupied(c) && neighbours(c).every((n) => freshGrid.isOccupied(n));
const floorCoord = (p: Vec3) => coord(Math.floor(p[0]), Math.floor(p[1]), Math.floor(p[2]));

const cells = TextLayout.cells;
// Swift prints a Float 0.6 as "0.6"; the 32-bit value has more digits as a double.
const scaleLabel = Number(TextLayout.scale.toPrecision(7));
console.log(`  info  lines [${TextLayout.lines.map((l) => `"${l}"`).join(', ')}] at scale ${scaleLabel}`);
console.log(`  info  block ${TextLayout.blockWidth} x ${TextLayout.blockHeight} cells, ${cells.length} lit`);
check('text has cells', cells.length > 0);

let buried = 0;
const exposed: VoxelCoord[] = [];
for (const cell of cells) {
  const c = floorCoord(TextLayout.gridCentre(cell));
  if (isInterior(c)) buried += 1; else exposed.push(c);
}
check('every text cell is buried inside solid cake', exposed.length === 0,
  `${buried}/${cells.length} buried${exposed.length === 0 ? '' : `, first exposed at ${show(exposed[0])}`}`);

// The measurement behind rejecting the grid-aligned layouts. If a future change
// makes native scale viable, this is the check that would start failing.
let nativeBuried = 0;
for (const cell of cells) {
  const c = coord(
    cell.u - Math.trunc(TextLayout.blockWidth / 2),
    Math.trunc(TextLayout.topY) - cell.v,
    Math.trunc(TextLayout.planeZ),
  );
  if (isInterior(c)) nativeBuried += 1;
}
console.log(`  info  same text at native 1:1 scale would bury only ${nativeBuried}/${cells.length}`);
check('scaling is still necessary', nativeBuried < cells.length, `native fits ${nativeBuried}/${cells.length}`);

// The text is not in the voxel grid at all, so no blast can touch it.
const sweep = newGrid();
sweep.removeSphere(sweep.voxels().next().value!.coord, 100);
check('a blast large enough to clear the whole cake leaves no voxels', sweep.count === 0, `${sweep.count} left`);
check('...and the text is untouched because it was never in the grid', TextLayout.cells.length === cells.length);

// Exposure drives the celebration message, so it has to mean "readable", not "the
// voxel at that spot is gone". A cell whose own voxel was blasted away can still
// sit behind untouched cake.
console.log('\n== text exposure ==');

const sealed = TextLayout.exposedFraction(newGrid());
check('an untouched cake exposes nothing', sealed === 0, percent(sealed));

// Simulating what a player actually does matters here. The ray stops at the first
// solid voxel, i.e. the surface, so reaching the message takes repeated taps, each
// starting from the new surface the last one left behind.
const textPlane = Math.trunc(TextLayout.planeZ);
const aimHeight = Math.fround(
  TextLayout.topY - Math.fround(Math.fround(TextLayout.blockHeight * TextLayout.scale) / 2),
);
const sim = newGrid();

// Aim points spread over the text block, the way someone would work across it.
const aimPoints: [number, number][] = [
  [0, aimHeight], [0, aimHeight], [0, aimHeight],
  [-5, aimHeight], [5, aimHeight],
  [-5, aimHeight - 3], [5, aimHeight - 3],
  [0, aimHeight + 3], [-7, aimHeight], [7, aimHeight],
  [0, aimHeight - 4], [0, aimHeight + 4],
];

let exposure = 0;
let tapsToThreshold: number | null = null;
let neverDropped = true;
aimPoints.forEach((aim, index) => {
  const target = sim.localCentre(coord(Math.trunc(aim[0]), Math.trunc(aim[1]), textPlane));
  // From well in front of the cake — its +Z is yawed toward the viewer.
  const eye = add(target, [0, 0, 0.4]);
  const hit = sim.firstSolidVoxel(eye, sub(target, eye));
  if (!hit) return;
  sim.removeSphere(hit, 6.4);

  const now = TextLayout.exposedFraction(sim);
  if (now < exposure) neverDropped = false;
  exposure = now;
  console.log(`  info  tap ${String(index + 1).padStart(2)} at (${aim[0].toFixed(0)}, ${aim[1].toFixed(0)}): ${percent(exposure)} exposed`);
  if (exposure >= 0.8 && tapsToThreshold === null) tapsToThreshold = index + 1;
});

check('blasting never reduces exposure', neverDropped);
check('repeated taps reach the 80% celebration threshold', tapsToThreshold !== null,
  tapsToThreshold !== null ? `took ${tapsToThreshold} taps` : `never reached, peaked at ${Math.trunc(exposure * 100)}%`);

const cleared = newGrid();
cleared.removeSphere(coord(0, 10, 0), 100);
check('a cleared cake exposes everything', TextLayout.exposedFraction(cleared) === 1.0,
  percent(TextLayout.exposedFraction(cleared)));

// ---------------------------------------------------------------------------------
console.log('\n== web only: meshing ==');

// The Swift tool counts visible faces from the grid but never runs the mesh builder,
// which needs RealityKit. Here the builder is plain arrays, so it can be held to
// that count directly.
const model = new CakeModel(scene, voxelSize);
const chunkMeshes = new Map<number, number>();
let meshedFaces = 0;
let emissiveFaces = 0;
let wellFormed = true;
let outwardWinding = true;

function inspect(g: VoxelGeometry | null): number {
  if (!g) return 0;
  if (g.positions.length !== g.faceCount * 12 || g.normals.length !== g.faceCount * 12
    || g.colours.length !== g.faceCount * 12 || g.indices.length !== g.faceCount * 6) {
    wellFormed = false;
  }
  if (g.positions.some((v) => !Number.isFinite(v)) || g.colours.some((v) => !(v >= 0 && v <= 1))) {
    wellFormed = false;
  }
  // Each triangle's geometric normal must agree with the stored face normal, or the
  // renderer's back-face culling will hide the outside of the cake.
  for (let t = 0; t < g.indices.length; t += 3) {
    const [a, b, c] = [g.indices[t], g.indices[t + 1], g.indices[t + 2]].map((i) =>
      [g.positions[i * 3], g.positions[i * 3 + 1], g.positions[i * 3 + 2]]);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const i = g.indices[t] * 3;
    const dot = cross[0] * g.normals[i] + cross[1] * g.normals[i + 1] + cross[2] * g.normals[i + 2];
    if (!(dot > 0)) outwardWinding = false;
  }
  return g.faceCount;
}

for (const chunk of model.chunks()) {
  const built = model.buildChunk(chunk);
  const faces = inspect(built.lit) + inspect(built.emissive);
  emissiveFaces += built.emissive?.faceCount ?? 0;
  chunkMeshes.set(coordKey(chunk), faces);
  meshedFaces += faces;
}
console.log(`  info  ${chunkMeshes.size} chunks, ${meshedFaces} faces (${emissiveFaces} emissive)`);
check('meshed face count equals the grid\'s visible-face count', meshedFaces === visibleFaces,
  `${meshedFaces} vs ${visibleFaces}`);
check('vertex arrays are well formed', wellFormed);
check('every triangle winds counter-clockwise seen from outside', outwardWinding);
check('face table order matches neighbours()', FACES.every((face, i) => {
  const n = neighbours(coord(0, 0, 0))[i];
  return face.normal[0] === n.x && face.normal[1] === n.y && face.normal[2] === n.z;
}));
check('the candle flames come out as emissive geometry', emissiveFaces > 0, `${emissiveFaces} faces`);

// A blast must leave the meshes describing exactly the grid: rebuild only what it
// reports dirty, and the total has to match a from-scratch count. If the dirty set
// missed a chunk, that chunk would keep stale faces and the totals would disagree.
const blast = model.blast(cameraLocal, towardCentre, Explosion.Tuning.blastRadius);
check('CakeModel.blast hits', blast !== null, blast ? `removed ${blast.removed.length}` : 'returned null');
if (blast) {
  check('CakeModel.blast removes what the bare grid did', blast.removed.length === removed.length,
    `${blast.removed.length} vs ${removed.length}`);
  for (const chunk of blast.dirtyChunks) {
    const built = model.buildChunk(chunk);
    chunkMeshes.set(coordKey(chunk), inspect(built.lit) + inspect(built.emissive));
  }
  const afterBlast = [...chunkMeshes.values()].reduce((sum, n) => sum + n, 0);
  const expected = countVisibleFaces(model.grid);
  check('rebuilding only the dirty chunks keeps the meshes in step with the grid',
    afterBlast === expected, `${afterBlast} vs ${expected}`);
  check('meshes are still well formed after the rebuild', wellFormed && outwardWinding);
}

console.log('\n== web only: text mesh ==');
const text = model.buildText();
check('text mesh builds', text !== null);
if (text) {
  inspect(text);
  check('text mesh is well formed', wellFormed && outwardWinding);

  // The mesh is positioned by a different formula (`textOffset` in CakeModel) from
  // the one the containment check above uses (`gridCentre`). They have to describe
  // the same place, or the letters would render somewhere the checks never looked.
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < text.positions.length; i += 3) {
    minX = Math.min(minX, text.positions[i]); maxX = Math.max(maxX, text.positions[i]);
    minY = Math.min(minY, text.positions[i + 1]); maxY = Math.max(maxY, text.positions[i + 1]);
    minZ = Math.min(minZ, text.positions[i + 2]); maxZ = Math.max(maxZ, text.positions[i + 2]);
  }
  const origin = model.grid.localOriginOffset;
  const half = TextLayout.scale / 2;
  const toLocal = (p: Vec3): Vec3 =>
    [(p[0] - origin[0]) * voxelSize, (p[1] - origin[1]) * voxelSize, (p[2] - origin[2]) * voxelSize];
  let eMinX = Infinity, eMaxX = -Infinity, eMinY = Infinity, eMaxY = -Infinity;
  for (const cell of cells) {
    const centre = TextLayout.gridCentre(cell);
    const lo = toLocal([centre[0] - half, centre[1] - half, 0]);
    const hi = toLocal([centre[0] + half, centre[1] + half, 0]);
    eMinX = Math.min(eMinX, lo[0]); eMaxX = Math.max(eMaxX, hi[0]);
    eMinY = Math.min(eMinY, lo[1]); eMaxY = Math.max(eMaxY, hi[1]);
  }
  const close = (a: number, b: number) => Math.abs(a - b) < voxelSize * 1e-3;
  check('text mesh occupies the cells the containment check measured',
    close(minX, eMinX) && close(maxX, eMaxX) && close(minY, eMinY) && close(maxY, eMaxY),
    `x ${minX.toFixed(4)}..${maxX.toFixed(4)} vs ${eMinX.toFixed(4)}..${eMaxX.toFixed(4)}, `
    + `y ${minY.toFixed(4)}..${maxY.toFixed(4)} vs ${eMinY.toFixed(4)}..${eMaxY.toFixed(4)}`);
  const planeCentre = toLocal([0, 0, TextLayout.planeZ + 0.5])[2];
  check('text slab is centred on its plane', close((minZ + maxZ) / 2, planeCentre),
    `${((minZ + maxZ) / 2).toFixed(5)} vs ${planeCentre.toFixed(5)}`);
}

console.log('\n== web only: debris ==');
{
  // Deterministic stand-in for Math.random so a failure here is reproducible.
  let seed = 12345;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  const picked = Explosion.pickDebris(removed, random);
  check('debris is capped', picked.length === Explosion.Tuning.maxDebrisPerBlast, `${picked.length} of ${removed.length}`);
  check('debris has no duplicates', new Set(picked.map((v) => coordKey(v.coord))).size === picked.length);
  check('a small blast throws everything', Explosion.pickDebris(removed.slice(0, 10), random).length === 10);

  // Nearest-first sampling would never pick from the outer shell. Random sampling
  // should reach it.
  const farthest = Math.max(...picked.map((v) =>
    Math.hypot(v.coord.x - surfaceHit.x, v.coord.y - surfaceHit.y, v.coord.z - surfaceHit.z)));
  check('debris is drawn from the whole blast, not just its core', farthest > blastRadius * 0.8,
    `farthest fragment at ${farthest.toFixed(1)} voxels`);

  const centre = grid.localCentre(surfaceHit);
  let outward = 0;
  let finite = true;
  for (const voxel of picked) {
    const position = grid.localCentre(voxel.coord);
    const velocity = Explosion.launchVelocity(centre, position, voxelSize, random);
    if (!velocity.every(Number.isFinite)) finite = false;
    const away = sub(position, centre);
    if (velocity[0] * away[0] + velocity[1] * away[1] + velocity[2] * away[2] > 0) outward += 1;
  }
  check('launch velocities are finite, including the fragment at the centre', finite);
  check('most fragments leave the blast centre', outward > picked.length * 0.75, `${outward}/${picked.length}`);
}

console.log('\n== web only: packed scene ==');
{
  // The Mattercraft build embeds the packed form, so it has to survive the round
  // trip exactly — a dropped voxel here would be a hole in the shipped cake only.
  const packedText = JSON.stringify(packScene(scene));
  const restored = unpackScene(JSON.parse(packedText));
  // Compared field by field: the source JSON also carries editor-only fields
  // (parentId, layerId, color) that nothing reads and the packed form drops.
  const used = (s: typeof scene) => JSON.stringify({
    version: s.version,
    projectName: s.projectName,
    materials: s.materials,
    models: s.models.map((m) => [m.id, m.name, m.visible, m.origin, m.voxels]),
  });
  check('packing round-trips every field the port reads', used(restored) === used(scene));
  console.log(`  info  packed ${(packedText.length / 1024).toFixed(0)} KB vs ${(JSON.stringify(scene).length / 1024).toFixed(0)} KB minified JSON`);
  check('the unpacked scene builds the same grid',
    new VoxelGrid(flattenVoxels(restored), voxelSize).count === 6805);
}

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
