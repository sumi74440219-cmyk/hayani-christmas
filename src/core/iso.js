// Isometric grid math shared by the simulation, the renderer and the tests.
// Grid: x grows to screen down-right, y grows to screen down-left (2:1 diamonds).
// Grid point (0,0) is the north corner of cell (0,0) and sits at world pixel (0,0).

/** Direction letters -> grid step. E = +x, S = +y, W = -x, N = -y. */
export const DIRS = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] };
/** Clockwise order on screen (N is up-right). */
export const DIR_ORDER = ['N', 'E', 'S', 'W'];
export const OPPOSITE = { N: 'S', S: 'N', E: 'W', W: 'E' };
export const rotateCW = d => DIR_ORDER[(DIR_ORDER.indexOf(d) + 1) % 4];

/** Grid cell key used by Maps. */
export const key = (x, y) => x + ',' + y;

/**
 * Projection helpers for one tile width (128 or 256).
 * P(x, y)      -> world px of grid point (x, y)
 * toCell(px,py)-> the cell that contains a world pixel
 */
export function makeIso(TW) {
  const TH = TW / 2;
  return {
    TW, TH,
    P: (x, y) => [(x - y) * TW / 2, (x + y) * TH / 2],
    toCell(wx, wy) {
      const a = wx / (TW / 2), b = wy / (TH / 2);
      return [Math.floor((a + b) / 2), Math.floor((b - a) / 2)];
    },
  };
}
