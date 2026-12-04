/**
 * The windowed shell's shield silhouette.
 *
 * Points are percentages of the window box, shared by the CSS clip path and
 * the SVG border so the frame tracks every resize. Edge-to-edge (maximized,
 * fullscreen, mobile) skips this entirely; the shield is a windowed-window
 * decoration, not a full-bleed layout.
 */
export const SHIELD_POINTS: ReadonlyArray<readonly [number, number]> = [
  // top edge, left to right
  [4, 0],
  [22, 0],
  [24, 2.2],
  [30, 2.2],
  [32, 0],
  [68, 0],
  [70, 2.2],
  [76, 2.2],
  [78, 0],
  [96, 0],
  [100, 4],
  // right edge with two shallow tab notches
  [100, 17],
  [99.2, 18],
  [99.2, 23],
  [100, 24],
  [100, 76],
  [99.2, 77],
  [99.2, 82],
  [100, 83],
  // bottom-right chamfer and the center shield tab
  [100, 93],
  [96.5, 97.5],
  [58, 97.5],
  [54, 100],
  [46, 100],
  [42, 97.5],
  [3.5, 97.5],
  [0, 93],
  // left edge, bottom to top, mirrored
  [0, 83],
  [0.8, 82],
  [0.8, 77],
  [0, 76],
  [0, 24],
  [0.8, 23],
  [0.8, 18],
  [0, 17],
];

export const SHIELD_POLYGON = `polygon(${SHIELD_POINTS.map(
  ([x, y]) => `${x}% ${y}%`,
).join(", ")})`;
