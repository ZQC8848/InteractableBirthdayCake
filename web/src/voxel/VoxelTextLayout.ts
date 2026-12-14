//
//  VoxelTextLayout.ts
//
//  Port of WillBirthCake/Cake/VoxelTextLayout.swift. The message hidden inside the
//  cake, as a grid of lit cells.
//
//  ## Why the text is not on the cake's voxel grid
//
//  "BIRTHDAY" is eight letters; at three-voxel glyphs with a one-voxel gap that is
//  31 columns. The cake's widest fully-enclosed interior is 23. Measured against the
//  real model, a grid-aligned vertical layout leaves 50 of 152 cells exposed and a
//  flat one leaves 22 — the word is simply wider than the cake, in any orientation.
//
//  So the text lives on its own finer grid, `scale` cake-voxels per cell. The text
//  is not a set of voxels flagged indestructible; it is a separate mesh the
//  explosion has no way to reach at all.
//
//  ## Why the arithmetic goes through Math.fround
//
//  Swift computes these positions in 32-bit floats; JS numbers are 64-bit. With a
//  scale of 0.6, the centre of every fifth column lands *exactly* on a voxel
//  boundary in real arithmetic (column 15 sits at x = 0), so which voxel it floors
//  into is decided by rounding error alone. For the current text and scale both
//  widths happen to floor every cell the same way (checked 2026-12-13), but nothing
//  guarantees that for another wording or scale. Rounding each step to 32 bits
//  keeps this port on Swift's side of those ties, so the containment and exposure
//  numbers stay comparable between the two builds. `web/tools/verify.ts` prints
//  them in the Swift tool's format so they can be diffed.
//

import { coord } from './VoxelGrid.ts';
import type { Vec3, VoxelGrid } from './VoxelGrid.ts';

const f = Math.fround;

// MARK: - Content and placement

export const lines: readonly string[] = ['HAPPY', 'BIRTHDAY', 'CHELSEA'];

/// Cake voxels per text cell. 0.65 is the largest that still fits; 0.6 keeps a
/// margin so a small nudge to the placement does not push letters through the
/// surface.
export const scale = f(0.6);

/// Grid Y of the top edge of the block. Chosen so the widest line lands at the
/// cake's widest height: BIRTHDAY ends up spanning y 5–8, where 23 columns are
/// available and it needs 19, while the short top line sits in the narrower tier
/// above.
export const topY = 12.0;

/// Grid Z of the slab. Centred, so the yaw applied when the cake is placed can turn
/// this face toward the viewer.
export const planeZ = 0;

/// Warm white rather than gold. The text is emissive and seen against pink cake
/// from inside a dark cavity, where a near-white glow separates far harder than a
/// saturated colour does.
export const colour: Vec3 = [1.0, 0.94, 0.82];

// MARK: - Font

const glyphWidth = 3;
const glyphHeight = 5;
/// Glyph width plus a one-column gap.
const advance = 4;
const lineGap = 1;

/// 3×5 pixel glyphs. Only the letters used by `lines` are defined — an unknown
/// character is a programming error, not something to render as a blank.
const font: Readonly<Record<string, readonly string[]>> = {
  H: ['#.#', '#.#', '###', '#.#', '#.#'],
  A: ['.#.', '#.#', '###', '#.#', '#.#'],
  P: ['##.', '#.#', '##.', '#..', '#..'],
  Y: ['#.#', '#.#', '.#.', '.#.', '.#.'],
  B: ['##.', '#.#', '##.', '#.#', '##.'],
  I: ['###', '.#.', '.#.', '.#.', '###'],
  R: ['##.', '#.#', '##.', '#.#', '#.#'],
  T: ['###', '.#.', '.#.', '.#.', '.#.'],
  D: ['##.', '#.#', '#.#', '#.#', '##.'],
  W: ['#.#', '#.#', '#.#', '###', '#.#'],
  L: ['#..', '#..', '#..', '#..', '###'],
  C: ['###', '#..', '#..', '#..', '###'],
  E: ['###', '#..', '##.', '#..', '###'],
  // At three columns an S is the same shape as a 5; in a word it reads as S.
  S: ['###', '#..', '###', '..#', '###'],
};

// MARK: - Layout

/// One lit pixel. `u` runs right, `v` runs *down* from the top of the block.
export interface Cell {
  readonly u: number;
  readonly v: number;
}

export function lineWidth(line: string): number {
  return Math.max(line.length * advance - 1, 0);
}

export const blockWidth = Math.max(0, ...lines.map(lineWidth));

export const blockHeight = lines.length * glyphHeight + (lines.length - 1) * lineGap;

/// Every lit cell in the block, with each line centred against the widest one.
export const cells: readonly Cell[] = (() => {
  const result: Cell[] = [];
  lines.forEach((line, lineIndex) => {
    const rowTop = lineIndex * (glyphHeight + lineGap);
    const leftPad = Math.trunc((blockWidth - lineWidth(line)) / 2);
    [...line].forEach((character, charIndex) => {
      const glyph = font[character];
      if (!glyph) throw new Error(`No glyph for '${character}' — add it to \`font\`.`);
      for (let row = 0; row < glyphHeight; row++) {
        for (let column = 0; column < glyphWidth; column++) {
          if (glyph[row][column] === '#') {
            result.push({ u: leftPad + charIndex * advance + column, v: rowTop + row });
          }
        }
      }
    });
  });
  return result;
})();

// MARK: - Placement in the cake's grid

/// Left edge of the block, in the cake's (continuous) grid units, centred on x = 0.
export const originX = f(f(-blockWidth * scale) / 2);

/// Where the glow light sits, in the cake's continuous grid coordinates: the middle
/// of the block, on its plane.
export const glowCentre: Vec3 = [0, f(topY - f(f(blockHeight * scale) / 2)), planeZ + 0.5];

/// Centre of a cell, in the cake's continuous grid coordinates. This is the bridge
/// between text space and cake space, and the one thing the containment check in
/// `web/tools/verify.ts` exercises.
export function gridCentre(cell: Cell): Vec3 {
  return [
    f(originX + f(f(cell.u + 0.5) * scale)),
    f(topY - f(f(cell.v + 0.5) * scale)),
    planeZ + 0.5,
  ];
}

/// Fraction of the message that can be seen from outside the cake, 0...1.
///
/// Lives here rather than on the grid because the grid has no idea the text exists
/// — the text is not made of its voxels.
export function exposedFraction(grid: VoxelGrid): number {
  if (cells.length === 0) return 0;
  let exposed = 0;
  for (const cell of cells) {
    const centre = gridCentre(cell);
    if (grid.isExposedAlongZ(
      coord(Math.floor(centre[0]), Math.floor(centre[1]), Math.floor(centre[2])),
    )) {
      exposed += 1;
    }
  }
  return exposed / cells.length;
}
