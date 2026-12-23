/* The drawing code for index.html.
   Photo, blocks or scene -> grid of light, from 0 (empty) to 1 (bright) -> symbols -> text, SVG or canvas */

// ---------- config ----------

const CELL_WIDTH = 7;       // px
const CELL_HEIGHT = 11;     // px. Changing only one side stretches the image
const FONT_SIZE = 12;       // px
const FONT_FAMILY = 'Consolas,"Cascadia Mono",Menlo,monospace';
const BASELINE_OFFSET = 4;  // px from the cell centre to the text baseline in SVG
const ZOOM = 3;             // canvas pixels per px
const SAMPLE_SIZE = 1000;   // px on the longer side of a photo. Enough for 220 columns

const COLORS = { black: '#0C0E0D', white: '#F1F1EC', orange: '#E8743A' };
const BACKGROUNDS = { duo: COLORS.black, orange: COLORS.black, white: COLORS.black, black: '#FFFFFF' };  // one per ink
const DUO_THRESHOLD = 0.42;  // light below this is orange, above is white

// % of the cell each symbol covers, measured in Consolas bold. - and = stay out because a run of them reads as stripes
const INK_COVERAGE = { ' ': 0, '·': 5.3, '.': 5.4, ':': 9.1, ';': 13.7, '+': 16.7, '*': 16.8, 'x': 23.8, '%': 32.5, '#': 32.9, '&': 38.7, '@': 50 };

const LEVELS_CLIP = 0.02;          // part of each end that levels ignores
const LEVELS_CLIP_DETAIL = 0.001;  // with detail on, a small highlight such as the sun must survive levels
const FLAT_IMAGE_RANGE = 0.02;     // below this range, stretching the contrast would only amplify noise
const DETAIL_WINDOW = 1 / 8;       // part of the shorter side
const DETAIL_EDGE = 0.04;          // variance above this counts as a strong edge and gets no halo

const SCENE_CELL = 8;  // width of a cell in scene points
const MAX_SPILL = 2;   // symbols a scene row may escape on each side

const SIZE = 14;         // blocks on each side of the work cube
const ISO = Math.sqrt(3) / 2;
const UNIT = 24;         // px per block
const LINE_WIDTH = 1.5;  // px
const FACES = { top: ['#', 1], left: ['+', .3], right: ['.', .5] };  // [symbol, light]
const ACCENT_LIGHT = 0.3;  // below DUO_THRESHOLD, so an accent block is all orange

const clamp = value => Math.max(0, Math.min(1, value));

// ---------- symbols ----------

function buildScale(coverage) {
  const fullest = Math.max(...Object.values(coverage));
  return Object.entries(coverage).map(([symbol, ink]) => ({ light: ink / fullest, symbol })).sort((a, b) => a.light - b.light);
}

let scale = buildScale(INK_COVERAGE);

function setFont(context) {
  context.font = `700 ${FONT_SIZE}px ${FONT_FAMILY}`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
}

// measures the ink again, in the font this browser really uses
function calibrate() {
  const zoom = 8;
  const canvas = document.createElement('canvas');
  canvas.width = CELL_WIDTH * 3 * zoom;
  canvas.height = CELL_HEIGHT * 2 * zoom;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.scale(zoom, zoom);
  setFont(context);
  const coverage = {};
  for (const symbol in INK_COVERAGE) {
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.fillText(symbol, CELL_WIDTH * 1.5, CELL_HEIGHT);
    coverage[symbol] = context.getImageData(0, 0, canvas.width, canvas.height).data.reduce((sum, value, index) => index % 4 === 3 ? sum + value : sum, 0);
  }
  scale = buildScale(coverage);
}

function findNearestLevel(light) {
  let nearest = scale[0];
  for (const level of scale) if (Math.abs(level.light - light) < Math.abs(nearest.light - light)) nearest = level;
  return nearest;
}

// a scene may choose a symbol outside the scale, such as ~ on the crest of a wave
const symbolAt = (grid, index) => grid.symbols?.[index] || findNearestLevel(grid.light[index]).symbol;

// ---------- photo ----------

const rowsFor = (columns, width, height) => Math.max(1, Math.round(columns * height / width * CELL_WIDTH / CELL_HEIGHT));

// each cell is the average of the area it covers. alpha goes from 0 (transparent) to 1 (opaque)
function gridFromImage({ data, width, height }, wantedColumns) {
  const columns = Math.min(wantedColumns, width);
  const rows = Math.min(height, rowsFor(columns, width, height));
  const light = new Float32Array(columns * rows);
  const alpha = new Float32Array(columns * rows);
  for (let index = 0; index < light.length; index++) {
    const column = index % columns;
    const row = (index - column) / columns;
    const left = Math.floor(column * width / columns), right = Math.floor((column + 1) * width / columns);
    const top = Math.floor(row * height / rows), bottom = Math.floor((row + 1) * height / rows);
    let lightSum = 0, alphaSum = 0;
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
      const pixel = (y * width + x) * 4;
      const luminance = data[pixel] * .299 + data[pixel + 1] * .587 + data[pixel + 2] * .114;
      lightSum += luminance * data[pixel + 3] / 65025;  // 255 * 255
      alphaSum += data[pixel + 3] / 255;
    }
    const area = (right - left) * (bottom - top);
    light[index] = lightSum / area;
    alpha[index] = alphaSum / area;
  }
  return { columns, rows, light, alpha };
}

function stretchLevels(light, clip) {
  const sorted = light.toSorted();
  const low = sorted[Math.floor((sorted.length - 1) * clip)];
  const high = sorted[Math.ceil((sorted.length - 1) * (1 - clip))];
  return high - low <= FLAT_IMAGE_RANGE ? light : light.map(value => clamp((value - low) / (high - low)));
}

// average in a square window, from running sums: the cost does not depend on the radius
function averageAround(light, columns, rows, radius) {
  const stride = columns + 1;
  const sums = new Float64Array(stride * (rows + 1));
  for (let row = 0; row < rows; row++) {
    let rowSum = 0;
    for (let column = 0; column < columns; column++) {
      rowSum += light[row * columns + column];
      sums[(row + 1) * stride + column + 1] = sums[row * stride + column + 1] + rowSum;
    }
  }
  return light.map((_, index) => {
    const column = index % columns;
    const row = (index - column) / columns;
    const left = Math.max(0, column - radius), right = Math.min(columns, column + radius + 1);
    const top = Math.max(0, row - radius), bottom = Math.min(rows, row + radius + 1);
    const sum = sums[bottom * stride + right] - sums[top * stride + right] - sums[bottom * stride + left] + sums[top * stride + left];
    return sum / ((right - left) * (bottom - top));
  });
}

// Guided filter (He et al.): lowers the large areas and raises the detail.
// The areas follow strong edges, so edges get no halo. Black stays black
function raiseDetail(light, columns, rows, strength) {
  const radius = Math.max(2, Math.round(Math.min(columns, rows) * DETAIL_WINDOW));
  const average = values => averageAround(values, columns, rows, radius);
  const mean = average(light);
  const meanOfSquares = average(light.map(value => value * value));
  const edge = mean.map((value, index) => {
    const variance = Math.max(0, meanOfSquares[index] - value * value);
    return variance / (variance + DETAIL_EDGE);
  });
  const slope = average(edge);
  const offset = average(mean.map((value, index) => value * (1 - edge[index])));
  return light.map((value, index) => {
    const area = slope[index] * value + offset[index];
    return clamp(area * (1 - .4 * strength) + (value - area) * (1 + 2 * strength));
  });
}

// Sobel: adds light where the light changes fast
function addOutline(light, columns, rows, strength) {
  const at = (column, row) => light[Math.max(0, Math.min(rows - 1, row)) * columns + Math.max(0, Math.min(columns - 1, column))];
  return light.map((value, index) => {
    const x = index % columns;
    const y = (index - x) / columns;
    const horizontal = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
    const vertical = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
    return clamp(value + strength * Math.hypot(horizontal, vertical) / 4);
  });
}

// Floyd-Steinberg: spreads the rounding error, so a gradient has no bands. Empty cells stay empty
function ditherLight(light, columns, rows) {
  const result = light.slice();
  const spread = (column, row, error) => {
    const index = row * columns + column;
    if (column >= 0 && column < columns && row < rows && light[index]) result[index] += error;
  };
  for (let index = 0; index < light.length; index++) {
    if (!light[index]) continue;
    const column = index % columns;
    const row = (index - column) / columns;
    const wanted = result[index];
    const level = findNearestLevel(wanted).light;
    result[index] = level;
    const error = wanted - level;
    spread(column + 1, row, error * 7 / 16);
    spread(column - 1, row + 1, error * 3 / 16);
    spread(column, row + 1, error * 5 / 16);
    spread(column + 1, row + 1, error / 16);
  }
  return result;
}

// The order is fixed. In the black ink the symbols are the shadow, so the photo is inverted
function adjust({ columns, rows, light, alpha }, { ink = 'duo', detail = .5, gamma = 1, outline = .4, cutoff = .06, invert = false, dither = false } = {}) {
  light = stretchLevels(light, detail ? LEVELS_CLIP_DETAIL : LEVELS_CLIP);
  if (detail) light = stretchLevels(raiseDetail(light, columns, rows, detail), LEVELS_CLIP_DETAIL);
  if (invert !== (ink === 'black')) light = light.map((value, index) => (1 - value) * alpha[index]);  // transparent stays empty
  light = addOutline(light.map(value => value ** gamma), columns, rows, outline).map(value => value < cutoff ? 0 : value);
  return { columns, rows, light: dither ? ditherLight(light, columns, rows) : light };
}

// ---------- scenes ----------
// Each one takes {width, height, noise, random, level} and returns cellAt({x, y, column, row}) -> [light, symbol].
// random(a, b) and noise(x, y) depend only on the seed and the position, so nothing jumps between redraws

function createRandom(seed) {
  let hash = 2166136261;
  for (const character of String(seed)) hash = Math.imul(hash ^ character.codePointAt(0), 16777619);
  return (a, b) => {
    let mixed = Math.imul(a, 374761393) ^ Math.imul(b, 668265263) ^ hash;
    mixed = Math.imul(mixed ^ mixed >>> 13, 1274126177);
    return ((mixed ^ mixed >>> 16) >>> 0) / 4294967295;
  };
}

// smooth noise from 0 to 1, in two layers
function createNoise(random) {
  const smooth = part => part * part * (3 - 2 * part);
  const mix = (from, to, part) => from * (1 - part) + to * part;
  const layer = (x, y) => {
    const left = Math.floor(x), top = Math.floor(y);
    const across = smooth(x - left);
    return mix(mix(random(left, top), random(left + 1, top), across), mix(random(left, top + 1), random(left + 1, top + 1), across), smooth(y - top));
  };
  return (x, y) => layer(x, y) * .68 + layer(x * 2.1 + 9, y * 2.1 + 4) * .32;
}

const SCENES = {
  // level is the height of the flames
  fire: ({ height, noise, level }) => ({ x, y }) => {
    const rise = clamp((height - y) / height * 1.6);
    const swayedX = x + (noise(x / 90, y / 46) - .5) * 80 * rise;  // the tip sways more than the base
    const reach = clamp((noise(swayedX / 24, 7) - .22) * 1.75);
    const flameHeight = Math.max(1, height * level * (.3 + .7 * reach));
    const depth = (y - height + flameHeight) / flameHeight;
    if (depth <= 0) return [0];
    return [.07 + .93 * clamp(depth * (.5 + .8 * noise(swayedX / 17, y / 34))) ** 1.9];  // the power keeps the white for the bottom
  },

  // level is the height of the water
  water({ width, height, noise, random, level }) {
    const horizon = height * (1 - level);
    const reflectionX = width * (.25 + .5 * random(1, 1));
    return ({ x, y, row }) => {
      const nearness = (y - horizon) / (height - horizon || 1);
      if (nearness < 0) return [0];
      const wave = noise((x - reflectionX) / (12 + 46 * nearness) + row * 3.7, row * .83);
      // each row breaks the light in its own way, so the reflection does not become a cone
      const spread = width * (.035 + .05 * nearness) * (.3 + 1.6 * random(row, 9));
      const centre = reflectionX + (random(row, 13) - .5) * width * .07 * nearness;
      const reflection = Math.exp(-(((x - centre) / spread) ** 2)) * (wave > .36 ? 1 : .1);
      const light = clamp((wave - .42) * (.7 + .5 * nearness) + reflection * .9);
      return light < .06 ? [0] : [light, wave > .68 && reflection < .3 && '~'];
    };
  },

  // level is how many stars and how much mist appear
  sky({ width, height, noise, random, level }) {
    const tilt = (random(2, 2) - .5) * 1.2;
    const middle = height * (.35 + .3 * random(3, 3));
    return ({ x, y, column, row }) => {
      const band = Math.exp(-(((y - middle - (x - width / 2) * tilt) / (height * .24)) ** 2));
      if (random(column + 7, row + 7) > 1 - level * (.02 + .07 * band)) {
        const power = random(row + 31, column + 31);
        return [.45 + .55 * power, power > .93 ? '@' : power > .5 ? '*' : '+'];
      }
      const mist = band * (noise(x / 46, y / 46) - .3) * 1.1 * level;
      return [mist < .06 ? 0 : mist];
    };
  },

  // level is the radius of the glow
  glow({ width, height, noise, random, level }) {
    const centreX = width * (.3 + .4 * random(4, 4));
    const centreY = height * (.35 + .3 * random(5, 5));
    const radius = Math.sqrt(width * height) * .8 * level || 1;
    return ({ x, y }) => {
      const light = Math.max(0, 1 - Math.hypot(x - centreX, y - centreY) / radius) * (.35 + 1.1 * noise(x / 30, y / 44));
      return [light < .05 ? 0 : clamp(light) ** 1.35];
    };
  },
};

function createScene(name, { seed = 1, level = .7, columns = 110, ratio = 16 / 9 } = {}) {
  const rows = rowsFor(columns, ratio, 1);
  const cellHeight = SCENE_CELL * CELL_HEIGHT / CELL_WIDTH;
  const random = createRandom(seed);
  const cellAt = SCENES[name]({ width: columns * SCENE_CELL, height: rows * cellHeight, noise: createNoise(random), random, level });
  const grid = { columns: columns + 2 * MAX_SPILL, rows, light: new Float32Array((columns + 2 * MAX_SPILL) * rows), symbols: [] };
  for (let row = 0; row < rows; row++) {
    // some rows escape on each side, always the same rows
    const spillLeft = (row * 7 + 3) % 5 % (MAX_SPILL + 1);
    const spillRight = (row * 11 + 1) % 7 % (MAX_SPILL + 1);
    for (let column = -spillLeft; column < columns + spillRight; column++) {
      const index = row * grid.columns + column + MAX_SPILL;
      [grid.light[index], grid.symbols[index]] = cellAt({ x: (column + .5) * SCENE_CELL, y: (row + .5) * cellHeight, column, row });
    }
  }
  return grid;
}

// ---------- blocks ----------
// An object is a list of steps: ['add', 'accent' or 'cut', x, y, z, width, depth, height].
// x and y are on the floor and z points up. Every block stays inside a cube of SIZE

// text from a file -> steps. Throws when the file is not a list of steps
function readSteps(text) {
  return JSON.parse(text).map(([kind, ...box]) => {
    const trimmed = box.length === 6 && box.every(Number.isInteger) && trimBox(box);
    if (!['add', 'accent', 'cut'].includes(kind) || !trimmed) throw new Error('A step must be ["add", x, y, z, width, depth, height].');
    return [kind, ...trimmed];
  });
}

const toKey = (x, y, z) => x + (y + z * SIZE) * SIZE;
const project = (x, y, z) => [(x - y) * ISO * UNIT, ((x + y) / 2 - z) * UNIT];  // blocks -> px on the screen

// steps -> Map of occupied cubes, key -> 'add' or 'accent'
function buildCubes(steps) {
  const cubes = new Map();
  for (const [kind, x, y, z, width, depth, height] of steps) {
    for (let i = x; i < x + width; i++) for (let j = y; j < y + depth; j++) for (let k = z; k < z + height; k++) {
      if (kind === 'cut') cubes.delete(toKey(i, j, k)); else cubes.set(toKey(i, j, k), kind);
    }
  }
  return cubes;
}

// a quarter turn on the floor
const rotate = steps => steps.map(([kind, x, y, z, width, depth, height]) => [kind, y, SIZE - x - width, z, depth, width, height]);

// Point on the screen, in px -> the face the person sees there, the floor, or null.
// On a plane where one axis is known, the other two follow from the projection. The face closest to the person wins
function findTarget(cubes, screenX, screenY) {
  const difference = screenX / UNIT / ISO;  // x - y
  const sum = 2 * screenY / UNIT;           // x + y - 2z
  let target = null;
  const consider = (face, plane, x, y, z) => {
    const closeness = x + y + z;
    [x, y, z] = [Math.floor(x), Math.floor(y), Math.floor(z)];
    if (Math.min(x, y, z) < 0 || Math.max(x, y, z) >= SIZE || closeness <= target?.closeness) return;
    const kind = cubes.get(toKey(x, y, z));
    if (kind) target = { face, x, y, z, closeness, surface: face + plane + kind };
  };
  const inside = 1e-6;  // the plane is the far side of the cube, so step back into it
  for (let plane = 1; plane <= SIZE; plane++) {
    const topX = (difference + sum) / 2 + plane;
    consider('top', plane, topX, topX - difference, plane - inside);
    const rightY = plane - difference;
    consider('right', plane, plane - inside, rightY, (plane + rightY - sum) / 2);
    const leftX = plane + difference;
    consider('left', plane, leftX, plane - inside, (leftX + plane - sum) / 2);
  }
  if (target) return target;
  const x = Math.floor((sum + difference) / 2), y = Math.floor((sum - difference) / 2);
  return Math.min(x, y) >= 0 && Math.max(x, y) < SIZE ? { face: 'floor', x, y, z: -1 } : null;
}

// trims what leaves the work cube. Returns null when nothing is left
function trimBox(box) {
  const start = box.slice(0, 3).map(value => Math.max(0, value));
  const size = start.map((value, axis) => Math.min(SIZE, box[axis] + box[axis + 3]) - value);
  return Math.min(...size) > 0 ? [...start, ...size] : null;
}

// a new block sits outside the face. A cut goes in from the face
function placeBox(target, size, isCut) {
  if (!target || isCut && target.face === 'floor') return null;
  const start = [target.x, target.y, target.z];
  const axis = { right: 0, left: 1, top: 2, floor: 2 }[target.face];
  start[axis] += isCut ? 1 - size[axis] : 1;
  return trimBox([...start, ...size]);
}

// SVG path with the visible edges of a box
function boxOutline([x, y, z, width, depth, height]) {
  const right = x + width, front = y + depth, top = z + height;
  const border = [[x, y, top], [right, y, top], [right, y, z], [right, front, z], [x, front, z], [x, front, top]].map(point => project(...point));
  return `M${border.join('L')}Z` + [1, 3, 5].map(index => `M${project(right, front, top)}L${border[index]}`).join('');
}

// a line of the outline runs where the two sides show different surfaces
function findOutline(cubes) {
  const surfaceAt = (x, y) => findTarget(cubes, x, y)?.surface;
  let path = '';
  for (let i = -SIZE; i <= SIZE; i++) for (let j = -SIZE; j <= SIZE; j++) {
    const [x, y] = project(i, j, 0);
    for (const [endX, endY] of [project(i + 1, j, 0), project(i, j + 1, 0), project(i, j, 1)]) {
      const middleX = (x + endX) / 2, middleY = (y + endY) / 2;
      const sideX = (y - endY) / 10, sideY = (endX - x) / 10;
      if (surfaceAt(middleX + sideX, middleY + sideY) !== surfaceAt(middleX - sideX, middleY - sideY)) path += `M${x.toFixed(1)} ${y.toFixed(1)}L${endX.toFixed(1)} ${endY.toFixed(1)}`;
    }
  }
  return path;
}

// the grid covers the object, or the whole work cube when isStage is true or there is no object
function createObject(steps, isStage = false) {
  const cubes = buildCubes(steps);
  let corners = [[SIZE, 0, 0], [0, SIZE, 0], [SIZE, SIZE, 0], [0, 0, SIZE]];
  if (cubes.size && !isStage) {
    corners = [...cubes.keys()].flatMap(key => {
      const x = key % SIZE, y = Math.floor(key / SIZE) % SIZE, z = Math.floor(key / SIZE / SIZE);
      return [[x + 1, y, z], [x, y + 1, z], [x + 1, y + 1, z], [x, y, z + 1]];
    });
  }
  const points = corners.map(corner => project(...corner));
  const [left, top] = [0, 1].map(axis => Math.min(...points.map(point => point[axis])));
  const [right, bottom] = [0, 1].map(axis => Math.max(...points.map(point => point[axis])));
  const columns = Math.ceil((right - left) / CELL_WIDTH), rows = Math.ceil((bottom - top) / CELL_HEIGHT);
  const grid = { columns, rows, left, top, light: new Float32Array(columns * rows), symbols: [], outline: findOutline(cubes) };
  for (let index = 0; index < columns * rows; index++) {
    const column = index % columns;
    const target = findTarget(cubes, left + (column + .5) * CELL_WIDTH, top + ((index - column) / columns + .5) * CELL_HEIGHT);
    if (!target?.surface) continue;
    const [symbol, light] = FACES[target.face];
    grid.symbols[index] = symbol;
    grid.light[index] = target.surface.endsWith('accent') ? ACCENT_LIGHT : light;
  }
  return grid;
}

// ---------- output ----------

// calls draw({x, y, row, symbol, color}) for every cell that is not empty. x and y are the centre of the cell, in px
function forEachSymbol(grid, ink, draw) {
  grid.light.forEach((light, index) => {
    const symbol = symbolAt(grid, index);
    if (symbol === ' ') return;
    const column = index % grid.columns;
    const row = (index - column) / grid.columns;
    const color = ink === 'duo' ? COLORS[light < DUO_THRESHOLD ? 'orange' : 'white'] : COLORS[ink];
    draw({ x: (column + 1.5) * CELL_WIDTH, y: (row + 1.5) * CELL_HEIGHT, row, symbol, color });
  });
}

function toText(grid) {
  const lines = Array(grid.rows).fill('');
  grid.light.forEach((_, index) => { lines[Math.floor(index / grid.columns)] += symbolAt(grid, index); });
  return lines.map(line => line.trimEnd()).join('\n');
}

// one empty cell around the drawing, so the file edge cuts no symbol
const sizeOf = grid => [(grid.columns + 2) * CELL_WIDTH, (grid.rows + 2) * CELL_HEIGHT];
const lineColor = ink => COLORS[ink === 'duo' ? 'white' : ink];

function toSVG(grid, ink) {
  const [width, height] = sizeOf(grid);
  const runs = {};  // one <text> per row and color
  forEachSymbol(grid, ink, ({ x, y, row, symbol, color }) => {
    const run = runs[row + color] ||= { y, color, xs: [], symbols: '' };
    run.xs.push(x);
    run.symbols += symbol;
  });
  const texts = Object.values(runs).map(({ y, color, xs, symbols }) =>
    `<text fill="${color}" y="${y + BASELINE_OFFSET}" x="${xs.join(' ')}">${symbols.replace(/&/g, '&amp;')}</text>`);
  const outline = grid.outline ? `<path transform="translate(${CELL_WIDTH - grid.left} ${CELL_HEIGHT - grid.top})" d="${grid.outline}" stroke="${lineColor(ink)}" stroke-width="${LINE_WIDTH}" stroke-linecap="round"/>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`
    + `<rect width="${width}" height="${height}" fill="${BACKGROUNDS[ink]}"/>${outline}`
    + `<g font-family='${FONT_FAMILY}' font-weight="700" font-size="${FONT_SIZE}" text-anchor="middle">${texts.join('')}</g></svg>`;
}

// guides: more lines over the drawing, as [SVG path, color]
function toCanvas(grid, ink, canvas = document.createElement('canvas'), guides = []) {
  [canvas.width, canvas.height] = sizeOf(grid).map(length => length * ZOOM);
  const context = canvas.getContext('2d');
  context.scale(ZOOM, ZOOM);
  context.fillStyle = BACKGROUNDS[ink];
  context.fillRect(0, 0, canvas.width, canvas.height);
  setFont(context);
  forEachSymbol(grid, ink, ({ x, y, symbol, color }) => {
    context.fillStyle = color;
    context.fillText(symbol, x, y);
  });
  if (!grid.outline && !guides.length) return canvas;
  context.translate(CELL_WIDTH - grid.left, CELL_HEIGHT - grid.top);
  context.lineWidth = LINE_WIDTH;
  context.lineCap = 'round';
  for (const [path, color] of [[grid.outline, lineColor(ink)], ...guides]) {
    context.strokeStyle = color;
    context.stroke(new Path2D(path));
  }
  return canvas;
}

// ---------- browser ----------

// crop is in parts of the image
function samplePixels(image, crop = { x: 0, y: 0, width: 1, height: 1 }) {
  const width = crop.width * image.width, height = crop.height * image.height;
  const zoom = Math.min(1, SAMPLE_SIZE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * zoom));
  canvas.height = Math.max(1, Math.round(height * zoom));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(image, crop.x * image.width, crop.y * image.height, width, height, 0, 0, canvas.width, canvas.height);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}
