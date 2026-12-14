//
//  VoxelSceneData.ts
//
//  Port of WillBirthCake/Voxel/VoxelSceneData.swift. Reads the same
//  `cake_voxels.json` the iOS app bundles — there is one copy of the data, under
//  WillBirthCake/Resources/, and the web build should load that file rather than a
//  duplicate.
//

import { coord } from './VoxelGrid.ts';
import type { Voxel, VoxelCoord } from './VoxelGrid.ts';

/// One voxel as it appears in the JSON: grid coordinates plus a material reference.
export interface VoxelRecord {
  x: number;
  y: number;
  z: number;
  materialId: number;
}

/// One layer of the model. `origin` offsets every voxel in the layer.
export interface VoxelModelRecord {
  id: string;
  name: string;
  visible: boolean;
  origin: number[];
  voxels: VoxelRecord[];
}

export interface VoxelMaterialRecord {
  id: number;
  name: string;
  r: number;
  g: number;
  b: number;
  roughness: number;
  metallic: number;
  emissive: number;
  emissiveIntensity: number;
}

export interface VoxelSceneData {
  version: number;
  projectName: string;
  models: VoxelModelRecord[];
  materials: VoxelMaterialRecord[];
}

/// Checks the shape Swift's `Decodable` would have enforced. JSON.parse accepts
/// anything, and a missing array would otherwise surface much later as an empty
/// cake with no error pointing at the data.
export function parseVoxelScene(json: unknown): VoxelSceneData {
  const scene = json as Partial<VoxelSceneData> | null;
  if (!scene || !Array.isArray(scene.models) || !Array.isArray(scene.materials)) {
    throw new Error('Voxel scene JSON is missing its `models` or `materials` array.');
  }
  for (const model of scene.models) {
    if (!Array.isArray(model.voxels)) {
      throw new Error(`Voxel model "${model.name}" has no \`voxels\` array.`);
    }
  }
  return scene as VoxelSceneData;
}

/// Material lookup with the **last definition winning**.
///
/// The source file carries leftover placeholder materials (`Red`/`Green`/`Blue`)
/// that reuse ids 1/2/3, which the real cake colours (`cake_pink`,
/// `frosting_white`, `frosting_pink`) later redefine. Those three ids cover ~98% of
/// the cake's voxels, so taking the *first* match would render the whole cake in
/// primary colours. Do not "optimise" this into a `find`.
export function materialsByID(scene: VoxelSceneData): Map<number, VoxelMaterialRecord> {
  const table = new Map<number, VoxelMaterialRecord>();
  for (const material of scene.materials) {
    table.set(material.id, material);
  }
  return table;
}

export function originOffset(model: VoxelModelRecord): VoxelCoord {
  // Defensive: the schema always writes three components, but a short array would
  // otherwise turn every coordinate in the layer into NaN.
  if (model.origin.length !== 3) return coord(0, 0, 0);
  return coord(model.origin[0], model.origin[1], model.origin[2]);
}

/// Flattens every visible layer into one voxel list, applying each layer's origin.
export function flattenVoxels(scene: VoxelSceneData): Voxel[] {
  const all: Voxel[] = [];
  for (const model of scene.models) {
    if (!model.visible) continue;
    const offset = originOffset(model);
    for (const record of model.voxels) {
      all.push({
        coord: coord(record.x + offset.x, record.y + offset.y, record.z + offset.z),
        materialID: record.materialId,
      });
    }
  }
  return all;
}

// MARK: - Packed form

/// A scene with each layer's voxels flattened to `[x, y, z, materialId, …]`.
///
/// The JSON spells every voxel out as an object with four named fields, which is
/// about 700 KB for this cake. Packed, the same data is a tenth of that — small
/// enough to embed in a source file, which is how it reaches a Mattercraft project
/// (see tools/build-mattercraft.ts). The JSON stays the source of truth; nothing
/// edits the packed form by hand.
export interface PackedScene {
  version: number;
  projectName: string;
  materials: VoxelMaterialRecord[];
  models: {
    id: string;
    name: string;
    visible: boolean;
    origin: number[];
    packed: number[];
  }[];
}

export function packScene(scene: VoxelSceneData): PackedScene {
  return {
    version: scene.version,
    projectName: scene.projectName,
    materials: scene.materials,
    models: scene.models.map((model) => {
      // A plain loop rather than flatMap: Mattercraft compiles against a `lib`
      // older than ES2019, where flatMap does not exist.
      const packed: number[] = [];
      for (const v of model.voxels) packed.push(v.x, v.y, v.z, v.materialId);
      return { id: model.id, name: model.name, visible: model.visible, origin: model.origin, packed };
    }),
  };
}

export function unpackScene(packed: PackedScene): VoxelSceneData {
  return {
    version: packed.version,
    projectName: packed.projectName,
    materials: packed.materials,
    models: packed.models.map((model) => {
      const voxels: VoxelRecord[] = [];
      for (let i = 0; i + 3 < model.packed.length; i += 4) {
        voxels.push({
          x: model.packed[i],
          y: model.packed[i + 1],
          z: model.packed[i + 2],
          materialId: model.packed[i + 3],
        });
      }
      return { id: model.id, name: model.name, visible: model.visible, origin: model.origin, voxels };
    }),
  };
}
