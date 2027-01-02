/**
 * Dibuja los árboles que encontró trees.py. Una copa es un montón de ramas pintadas en tarjetas que miran a
 * la cámara. Las hojas se pintan al abrir la página, así que no descarga modelos ni texturas.
 *
 *   const trees = await (await fetch('arboles/arboles.json')).json()
 *   const setPower = addTrees(map, { folder: 'arboles/', tiles: trees.tiles, power: 'full' })
 *
 * Llámala después de addLook. `power` puede ser 'full', 'phone' o 'low', y setPower lo cambia después.
 */
import { AIR, SUN } from './look.js'

// Cuántas ramas lleva una copa de cerca, desde cuántos píxeles de altura del árbol se agrega cada una, si da
// sombra, y hasta cuántos metros se descargan los árboles.
const LEVELS = {
  full: { boughs: 20, each: 9, shade: true, reach: 4000 },
  phone: { boughs: 12, each: 9, shade: true, reach: 2000 },
  low: { boughs: 3, each: 100, shade: false, reach: 1000 },
}
// Desde más lejos un árbol mide menos de 4 píxeles.
const MINZOOM = 14.5
// Como en trees.py: teselas del zoom 15, cada una con 8 x 8 cuadros.
const ZOOM = 15
const CELLS = 8
// Los árboles de toda la ciudad van en una textura, en renglones de 1024, y se dibujan en bloques de 16. Así
// bastan unas cuantas llamadas de dibujo, sin importar cuántos árboles haya a la vista.
const ROW = 1024
const BLOCK = 16
// Desde qué altura en la pantalla, en píxeles, se distingue el tronco, y desde cuál sus ramas.
const TRUNK = 30
const BRANCHES = 130
// Los bloques se acomodan por lo que mide en la pantalla su árbol más alto, de 3 en 3 píxeles. Los que pasan del
// último tamaño llevan todas sus ramas.
const STEP = 3
const STEPS = 60

const EARTH = 2 * Math.PI * 6371008.8
const RADIANS = Math.PI / 180

/** Una coordenada en las unidades de MapLibre, de 0 a 1. `meter` es lo que mide ahí un metro. */
function mercator({ lng, lat }) {
  return {
    x: 0.5 + lng / 360,
    y: 0.5 - Math.log(Math.tan(Math.PI / 4 + lat * RADIANS / 2)) / (2 * Math.PI),
    meter: 1 / (EARTH * Math.cos(lat * RADIANS)),
  }
}

// ---- Las hojas. En gris: 0 es un hueco, y lo demás es cuánta luz le toca.

const PRINTS = 4
const [WIDE, HIGH] = [512, 384]
const LEAF = 33
const LIGHTS = [0.14, 0.24, 0.36, 0.5, 0.66, 0.84]

/**
 * Números al azar, siempre los mismos. Las dos cifras son las de Numerical Recipes:
 * https://en.wikipedia.org/wiki/Linear_congruential_generator
 */
function startLottery(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2 ** 32
  }
}

/** Una hoja desde su tallo, con una mitad más oscura y una orilla que la separa de lo que tiene atrás. */
function paintLeaf(c, y, turn, long, light) {
  const wide = 0.32 * long
  const fill = (tone, sides, edge = 0) => {
    const gray = Math.round(255 * (0.25 + 0.75 * Math.min(1, tone)))
    c.fillStyle = `rgb(${gray}, ${gray}, ${gray})`
    c.beginPath()
    for (const side of sides) {
      const belly = side * (wide + edge)
      c.moveTo(0, -edge)
      c.bezierCurveTo(belly, 0.05 * long, belly, 0.55 * long, side * (0.2 * wide + 0.6 * edge), 0.84 * long)
      c.quadraticCurveTo(0, 0.95 * long, 0, long + edge)
    }
    c.fill()
  }
  c.save()
  c.translate(0, y)
  c.rotate(turn)
  fill(light / 4, [1, -1], 1.4)
  fill(light, [1, -1])
  fill(0.62 * light, [turn > 0 ? 1 : -1])
  c.restore()
}

/** Una ramita: hojas a los dos lados y una en la punta. */
function paintTwig(light, random) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 5 * LEAF
  const c = canvas.getContext('2d')
  c.translate(2.5 * LEAF, LEAF)
  for (let i = 0; i < 6; i++) {
    const side = i === 5 ? 0 : i % 2 ? 1 : -1
    const turn = side * (0.7 + 0.5 * random())
    paintLeaf(c, 0.36 * i * LEAF, turn, LEAF * (0.85 + 0.3 * random()), light * (0.88 + 0.24 * random()))
  }
  return canvas
}

/** Una rama entera, vista de lado: ramitas oscuras atrás y abajo, y con luz adelante y arriba. */
function paintBough(c, twigs, random) {
  // Lo que se alcanza a ver entre las hojas.
  c.fillStyle = 'rgb(76, 76, 76)'
  c.beginPath()
  c.ellipse(WIDE / 2, 0.5 * HIGH, 0.3 * WIDE, 0.28 * HIGH, 0, 0, 2 * Math.PI)
  c.fill()
  const [first, second] = [6.3 * random(), 6.3 * random()]
  // De atrás para adelante: cuántas ramitas, hasta dónde llegan, qué tan abajo van y cuánta luz tienen.
  // Las últimas tapan el centro, de donde salen todas.
  for (const [count, reach, down, light] of [
    [46, 1, 0.02, 0.26], [44, 0.95, 0, 0.42], [40, 0.84, -0.04, 0.6], [34, 0.68, -0.11, 0.82],
    [6, 0.3, -0.08, 0.7],
  ]) {
    for (let i = 0; i < count; i++) {
      const angle = 2 * Math.PI * (i + random()) / count
      // La orilla entra y sale, o cada rama parecería una pelota.
      const bay = 0.86 + 0.13 * Math.sin(2 * angle + first) + 0.11 * Math.sin(3 * angle + second)
      const far = reach * bay * Math.sqrt(0.08 + 0.92 * random())
      const x = WIDE * (0.5 + 0.37 * far * Math.cos(angle))
      const y = HIGH * (0.49 + down + 0.36 * far * Math.sin(angle))
      const tone = light * (1.17 - 0.55 * (y / HIGH - 0.12) / 0.76)
      const step = LIGHTS.findIndex(one => one > tone)
      c.save()
      c.translate(x, y - LEAF)
      // Apunta hacia afuera y cuelga un poco.
      c.rotate(Math.atan2(WIDE / 2 - x, y - 0.15 * HIGH) + 0.8 * (random() - 0.5))
      if (random() < 0.5) c.scale(-1, 1)
      c.drawImage(twigs[step < 0 ? LIGHTS.length - 1 : step], -2.5 * LEAF, -LEAF)
      c.restore()
    }
  }
}

function paintLeaves() {
  const random = startLottery(71)
  const twigs = LIGHTS.map(light => paintTwig(light, random))
  const canvas = document.createElement('canvas')
  canvas.width = WIDE * PRINTS
  canvas.height = HIGH
  const c = canvas.getContext('2d')
  c.fillRect(0, 0, canvas.width, HIGH)
  for (let i = 0; i < PRINTS; i++) {
    c.save()
    c.beginPath()
    c.rect(i * WIDE, 0, WIDE, HIGH)
    c.clip()
    c.translate(i * WIDE, 0)
    paintBough(c, twigs, random)
    c.restore()
  }
  return canvas
}

// ---- Los shaders. Todo va en metros desde el centro del mapa: al este, al sur y hacia arriba.

const [azimuth, altitude] = [SUN.azimuth * RADIANS, SUN.altitude * RADIANS]
const flat = Math.cos(altitude)
const SUNWARD = [Math.sin(azimuth) * flat, -Math.cos(azimuth) * flat, Math.sin(altitude)]
const vec3 = parts => `vec3(${parts.map(part => part.toFixed(4))})`

const TREE = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec3 block; // de cada bloque: la esquina de su tesela y el número de su primer árbol
uniform highp usampler2D trees;    // un árbol por punto: x, y, tamaño y suelo
uniform float scale;               // cuánto mide una unidad de la tesela
uniform mat4 matrix;
uniform vec3 back;                 // hacia la cámara
uniform float middle;              // qué tan lejos queda el centro del mapa
const vec3 SUN = ${vec3(SUNWARD)};
vec3 foot;
float height;
float radius;
uint tag;

// Un número al azar de este árbol, siempre el mismo. Revuelve los bits como el final de xxHash,
// © Yann Collet, BSD 2-Clause: https://github.com/Cyan4973/xxHash
float dice(int which) {
  uint n = (tag + uint(which) * 7919u) * 2246822519u;
  n = (n ^ (n >> 15)) * 3266489917u;
  n ^= n >> 13;
  return float(n >> 8) / 16777216.;
}

void readTree() {
  int index = int(block.z) + gl_InstanceID % ${BLOCK};
  uvec4 tree = texelFetch(trees, ivec2(index % ${ROW}, index / ${ROW}), 0);
  foot = vec3(block.xy + vec2(tree.xy) * scale, float(tree.w) / 10. - 100.);
  height = float(tree.z >> 8) / 4.;
  radius = float(tree.z & 255u) / 10.;
  tag = tree.x + tree.y * 65536u;
}

float haze() {
  return .75 * (1. - exp(-.33 * max(0., gl_Position.w / middle - .9)));
}
`

const CROWN_VERTEX = `${TREE}
uniform vec3 eye;
uniform vec3 aside;                // hacia la derecha y hacia arriba de cada tarjeta
uniform vec3 rise;
uniform float pixels;              // cuántos píxeles mide un metro que está a un metro de la cámara
uniform float boughs;              // cuántas ramas lleva una copa como máximo
uniform float each;                // cada cuántos píxeles de altura se agrega una
uniform bool shade;                // si se dibuja la sombra
out vec2 v_print;
out float v_tone;
out float v_haze;
flat out float v_green;
void main() {
  readTree();
  // Una copa lejana lleva pocas ramas grandes. Al acercarse salen más, poco a poco, y todas se hacen chicas.
  float seen = height * pixels / max(dot(eye - foot, back), .1);
  float cards = clamp(seen / each, 1., boughs);
  int rank = gl_VertexID >> 2;
  // Lo que sobra se va fuera de la pantalla: las ramas que no le tocan, y el lugar sin árbol de un bloque.
  gl_Position = vec4(2., 2., 2., 1.);
  if (height == 0. || float(rank) >= cards) return;
  float grown = clamp(cards - float(rank), 0., 1.);
  float part = min(1., 1.2 / sqrt(cards) + .17);

  // Las ramas se reparten sobre un huevo. Cualquier número de ellas queda parejo con la sucesión R2 de Martin
  // Roberts: https://en.wikipedia.org/wiki/Low-discrepancy_sequence#Additive_recurrence
  float turn = 6.2832 * fract(dice(0) + float(rank) * .5698403);
  float up = mix(-.72, 1., fract(.55 + float(rank) * .7548777));
  vec3 way = vec3(sqrt(1. - up * up) * vec2(cos(turn), sin(turn)), up);
  float wide = 1.12 * radius;
  float tall = min(.42 * height, max(1.15 * wide, .3 * height));
  vec3 heart = foot + vec3(0., 0., height - tall);
  vec3 spot = heart + way * vec3(wide, wide, tall) * (1. - .8 * part);

  float lot = dice(rank + 1);
  float size = wide * part * grown * (.9 + .25 * lot);
  vec2 edge = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1) * 2. - 1.;
  float tilt = .5 * (lot - .5);
  vec2 on = mat2(cos(tilt), sin(tilt), -sin(tilt), cos(tilt)) * (edge * vec2(size, .75 * size));
  vec3 place = spot + on.x * aside + on.y * rise;
  // La sombra es la misma copa, acostada en el suelo.
  if (shade) place = vec3(place.xy - SUN.xy / SUN.z * (place.z - foot.z), foot.z);
  gl_Position = matrix * vec4(place, 1.);

  float print = floor(${PRINTS}. * dice(rank + 101));
  float side = lot > .5 ? edge.x : -edge.x;
  // Sin llegar a la orilla, para que no se asome la de junto.
  v_print = vec2((print + .5 + .49 * side) / ${PRINTS}., .5 - .49 * edge.y);
  // La luz ve cada rama como una bola, y como una parte de la copa.
  vec3 round = normalize(way * vec3(1., 1., 1.2) + .8 * (edge.x * aside + edge.y * rise + .7 * back));
  float sunny = smoothstep(-.4, .9, dot(round, SUN));
  v_tone = .24 + .12 * round.z + .42 * sunny + .1 * (dice(201) - .5);
  v_green = dice(202);
  v_haze = haze();
}
`

const CROWN_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D leaves;
uniform bool shade;
in vec2 v_print;
in float v_tone;
in float v_haze;
flat in float v_green;
out vec4 color;
const vec3 DEEP = vec3(.14, .22, .175);
const vec3 MIDDLE = vec3(.345, .455, .265);
const vec3 SUNNY = vec3(.665, .735, .435);
void main() {
  float ink = texture(leaves, v_print).r;
  // Así la orilla de cada hoja mide un pixel, de cerca y de lejos. Es la fórmula de Ben Golus:
  // https://bgolus.medium.com/anti-aliased-alpha-test-the-esoteric-alpha-to-coverage-8b177335ae4f
  float cover = clamp((ink - .16) / max(fwidth(ink), .02) + .5, 0., 1.);
  if (cover < .12) discard;
  if (shade) {
    color = vec4(${vec3([0x37 / 255, 0x38 / 255, 0x4f / 255])}, .4);
    return;
  }
  float tone = clamp(v_tone + .95 * (ink - .52), 0., 1.);
  vec3 leaf = tone < .5 ? mix(DEEP, MIDDLE, 2. * tone) : mix(MIDDLE, SUNNY, 2. * tone - 1.);
  // Unos árboles son más azules y otros más amarillos.
  leaf *= mix(vec3(.86, .97, 1.04), vec3(1.13, 1.02, .84), v_green);
  color = vec4(mix(leaf, ${vec3(AIR.map(part => part / 255))}, v_haze), cover);
}
`

const WOOD_VERTEX = `${TREE}
out vec3 v_color;
void main() {
  readTree();
  gl_Position = vec4(2., 2., 2., 1.);
  if (height == 0.) return;
  // El tronco hasta la horqueta, lo que sigue de él, y tres ramas. Cada uno es un tubo de cinco lados.
  int tube = gl_VertexID / 30;
  int point = gl_VertexID % 6;
  int around = gl_VertexID % 30 / 6 + int(point == 1 || point == 2 || point == 4);
  bool end = point == 2 || point == 4 || point == 5;
  float thick = .05 + .02 * height;
  vec3 fork = foot + height * vec3(.05 * (vec2(dice(1), dice(2)) - .5), .33);
  vec3 from = foot - vec3(0., 0., .3);
  vec3 to = fork;
  vec2 widths = thick * vec2(1.3, .85);
  if (tube == 1) {
    from = fork;
    to = fork + height * vec3(.06 * (vec2(dice(3), dice(4)) - .5), .42);
    widths = thick * vec2(.85, .25);
  } else if (tube > 1) {
    float turn = 6.2832 * (float(tube) / 3. + dice(0));
    from = fork + vec3(0., 0., .015 * height * float(tube - 2));
    to = foot + vec3(.5 * radius * vec2(cos(turn), sin(turn)), height * (.6 + .1 * dice(tube + 4)));
    widths = thick * vec2(.55, .2);
  }
  float angle = 6.2832 * float(around) / 5.;
  vec3 along = normalize(to - from);
  vec3 left = normalize(cross(along, vec3(.3, .9, .1)));
  vec3 outward = cos(angle) * left + sin(angle) * cross(along, left);
  vec3 place = (end ? to : from) + outward * (end ? widths.y : widths.x);
  gl_Position = matrix * vec4(place, 1.);
  // Arriba de la horqueta la madera pasa por detrás de las hojas de su copa, o se ve como un palo encima.
  float inside = max(0., (place.z - fork.z) / (.42 * height));
  vec4 deep = matrix * vec4(place - back * radius * inside, 1.);
  gl_Position.z = deep.z / deep.w * gl_Position.w;
  vec3 bark = mix(vec3(.27, .24, .23), vec3(.60, .53, .45), smoothstep(-.5, 1., dot(outward, SUN)));
  bark *= mix(1., .62, smoothstep(.25, .6, (place.z - foot.z) / height));
  v_color = mix(bark, ${vec3(AIR.map(part => part / 255))}, haze());
}
`

const WOOD_FRAGMENT = `#version 300 es
precision highp float;
in vec3 v_color;
out vec4 color;
void main() {
  color = vec4(v_color, 1.);
}
`

function compile(gl, vertex, fragment) {
  const program = gl.createProgram()
  for (const [type, text] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, text)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const reasons = gl.getAttachedShaders(program).map(shader => gl.getShaderInfoLog(shader))
    throw new Error(reasons.join(' '))
  }
  const at = {}
  for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
    const { name } = gl.getActiveUniform(program, i)
    at[name] = gl.getUniformLocation(program, name)
  }
  return { program, at }
}

function setFilters(gl, minify, magnify) {
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minify)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, magnify)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
}

/** Lo que se queda en la tarjeta gráfica. Se hace al dibujar por primera vez. */
function createKit(gl) {
  for (const flag of [gl.UNPACK_FLIP_Y_WEBGL, gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL]) gl.pixelStorei(flag, false)
  const crown = compile(gl, CROWN_VERTEX, CROWN_FRAGMENT)
  const wood = compile(gl, WOOD_VERTEX, WOOD_FRAGMENT)
  const leaves = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, leaves)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, paintLeaves())
  gl.generateMipmap(gl.TEXTURE_2D)
  setFilters(gl, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR)
  // Los vértices no guardan nada: el shader sabe por su número qué esquina de qué tarjeta es cada uno.
  const vertices = gl.createVertexArray()
  gl.bindVertexArray(vertices)
  // Solo el bloque llega como dato, y cambia cada 16 árboles.
  gl.enableVertexAttribArray(0)
  gl.vertexAttribDivisor(0, BLOCK)
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer())
  const corners = Uint8Array.from({ length: 6 * LEVELS.full.boughs }, (_, i) => {
    return 4 * Math.floor(i / 6) + [0, 1, 2, 2, 1, 3][i % 6]
  })
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, corners, gl.STATIC_DRAW)
  gl.bindVertexArray(null)
  return { crown, wood, leaves, vertices, blocks: gl.createBuffer(), rows: 0 }
}

// ---- Las teselas.

/**
 * Lee una tesela de trees.py. En el cuarto número de cada árbol va la altura del suelo. Cada cuadro empieza
 * en un bloque nuevo, y lo que sobra del último se queda en ceros.
 */
function readTile(name, buffer) {
  const [x, y] = name.split('-').map(Number)
  const numbers = new Uint16Array(buffer)
  const blocks = Array.from(numbers.subarray(0, CELLS * CELLS), count => Math.ceil(count / BLOCK))
  const high = Math.ceil(blocks.reduce((sum, one) => sum + one) * BLOCK / ROW)
  const trees = new Uint16Array(4 * ROW * high)
  const cells = []
  let first = 0
  let next = CELLS * CELLS
  for (let i = 0; i < CELLS * CELLS; i++) {
    const cell = {
      first,
      count: numbers[i],
      blocks: blocks[i],
      tallest: 0,
      x: (x + (i % CELLS + 0.5) / CELLS) / 2 ** ZOOM,
      y: (y + (Math.floor(i / CELLS) + 0.5) / CELLS) / 2 ** ZOOM,
    }
    // Del más alto al más bajo, para que cada bloque junte árboles parecidos. El byte de arriba es la altura.
    const order = Array.from({ length: cell.count }, (_, tree) => next + 3 * tree)
      .sort((a, b) => numbers[b + 2] - numbers[a + 2])
    order.forEach((from, tree) => {
      trees.set([numbers[from], numbers[from + 1], numbers[from + 2], 1000], 4 * (first + tree))
    })
    cell.tallest = (trees[4 * first + 2] >> 8) / 4
    next += 3 * cell.count
    first += BLOCK * cell.blocks
    if (cell.count) cells.push(cell)
  }
  return { x: x / 2 ** ZOOM, y: y / 2 ** ZOOM, high, trees, cells }
}

export function addTrees(map, { folder = 'arboles/', tiles: names, power = 'full' }) {
  const tiles = names.map(name => ({ name }))
  let level = LEVELS[power]
  let kit
  let view
  let timer
  let rows = 0
  let list
  // Cuántos bloques a la vista pasan de cada tamaño, y dónde va el siguiente de cada uno.
  const ends = new Uint32Array(STEPS + 1)
  const places = new Uint32Array(STEPS + 1)

  /** Descarga las teselas cercanas. Cada árbol ocupa seis bytes, así que las que ya llegaron se quedan. */
  function load() {
    if (map.getZoom() < MINZOOM) return
    const center = mercator(map.getCenter())
    const side = 1 / 2 ** ZOOM / center.meter
    for (const tile of tiles) {
      const [x, y] = tile.name.split('-').map(part => (Number(part) + 0.5) / 2 ** ZOOM)
      const away = Math.hypot(x - center.x, y - center.y) / center.meter - 0.7 * side
      if (tile.asked > Date.now() || away > level.reach) continue
      // Si falla, se pide otra vez a los diez segundos.
      tile.asked = Date.now() + 10000
      fetch(`${folder}${tile.name}.bin`).then(async answer => {
        if (!answer.ok) throw new Error(`${tile.name}.bin respondió ${answer.status}`)
        Object.assign(tile, readTile(tile.name, await answer.arrayBuffer()), { asked: Infinity, row: rows })
        rows += tile.high
        list = new Float32Array(3 * rows * ROW / BLOCK)
        settle(tile)
        map.triggerRepaint()
      }).catch(error => console.warn('Faltan árboles:', error))
    }
  }

  /** Apoya cada árbol en el suelo. Con relieve, la altura cambia cuando llega un pedazo más fino. */
  function settle(tile) {
    const { trees, cells } = tile
    const ground = i => {
      const y = Math.PI * (1 - 2 * (tile.y + trees[4 * i + 1] / 65536 / 2 ** ZOOM))
      const lng = 360 * (tile.x + trees[4 * i] / 65536 / 2 ** ZOOM - 0.5)
      const height = map.queryTerrainElevation([lng, Math.atan(Math.sinh(y)) / RADIANS]) ?? 0
      return Math.round(10 * (Math.max(-100, height) + 100))
    }
    // Basta con ver si cambió el primero de cada cuadro.
    if (cells.every(({ first }) => ground(first) === trees[4 * first + 3])) return
    for (const { first, count } of cells) {
      for (let i = first; i < first + count; i++) trees[4 * i + 3] = ground(i)
    }
    tile.sent = false
    map.triggerRepaint()
  }

  /** Dónde está la cámara, hacia dónde mira, y qué cuadros alcanza a ver. */
  function look(matrix) {
    const canvas = map.getCanvas()
    const center = mercator(map.getCenter())
    const pitch = map.getPitch() * RADIANS
    const bearing = map.getBearing() * RADIANS
    const lens = Math.tan(map.getVerticalFieldOfView() * RADIANS / 2)
    const along = (way, x, y, z) => way[0] * x + way[1] * y + way[2] * z
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
    const unit = a => a.map(part => part / Math.hypot(...a))
    const right = [Math.cos(bearing), Math.sin(bearing), 0]
    const back = [-Math.sin(pitch) * Math.sin(bearing), Math.sin(pitch) * Math.cos(bearing), Math.cos(pitch)]
    const up = cross(right, back).map(part => -part)
    const floor = map.getCenterElevation()
    const far = canvas.clientHeight / 2 / lens / (512 * 2 ** map.getZoom()) / center.meter
    const eye = [far * back[0], far * back[1], floor + far * back[2]]

    // Cada rama tiene su lado claro hacia el cielo y un poco hacia el sol.
    const light = SUNWARD.map((part, axis) => 0.6 * part + (axis === 2 ? 0.55 : 0))
    // Al mirar en la dirección de la luz, su proyección se anula y la copa daría media vuelta.
    const across = along(light, ...right)
    const sky = Math.max(0.12, -along(light, ...up))
    const rise = unit(right.map((part, i) => across * part - sky * up[i]))
    const aside = unit(cross(rise, back))

    // De metros desde el centro a la pantalla.
    const move = new Float32Array(16)
    for (let i = 0; i < 4; i++) {
      for (let axis = 0; axis < 3; axis++) move[4 * axis + i] = matrix[4 * axis + i] * center.meter
      move[12 + i] = matrix[i] * center.x + matrix[4 + i] * center.y + matrix[12 + i]
    }
    const pixels = canvas.height / 2 / lens
    const wide = Math.max(1, canvas.width / canvas.height)
    const room = 0.75 / CELLS / 2 ** ZOOM / center.meter + 15
    const cells = []
    // En una ciudad grande son miles de cuadros por imagen, así que aquí no se crean listas.
    for (const tile of tiles) {
      for (const cell of tile.cells ?? []) {
        const x = (cell.x - center.x) / center.meter - eye[0]
        const y = (cell.y - center.y) / center.meter - eye[1]
        const z = tile.trees[4 * cell.first + 3] / 10 - 100 - eye[2]
        const ahead = -along(back, x, y, z)
        const half = Math.max(ahead, 0) * lens + 1.3 * room
        if (ahead < -room || Math.abs(along(up, x, y, z)) > half) continue
        if (Math.abs(along(right, x, y, z)) > half * wide) continue
        cell.tile = tile
        // Lo más que puede medir ahí un metro, en píxeles.
        cell.meter = pixels / Math.max(1, ahead - room)
        if (cell.tallest * cell.meter > 2) cells.push(cell)
      }
    }
    // Primero los bloques que más se ven: lo de atrás, que casi no se asoma, así casi no cuesta. Cuenta cuántos
    // hay de cada tamaño y luego pone cada uno en su lugar, que es más rápido que ordenarlos.
    const stepOf = (cell, i) => {
      const height = (cell.tile.trees[4 * (cell.first + i * BLOCK) + 2] >> 8) / 4
      return Math.min(STEPS, Math.ceil(height * cell.meter / STEP) || 1)
    }
    ends.fill(0)
    for (const cell of cells) for (let i = 0; i < cell.blocks; i++) ends[stepOf(cell, i) - 1]++
    for (let step = STEPS - 1; step >= 0; step--) ends[step] += ends[step + 1]
    places.set(ends)
    for (const cell of cells) {
      const { tile } = cell
      for (let i = 0; i < cell.blocks; i++) {
        const at = 3 * places[stepOf(cell, i)]++
        list[at] = (tile.x - center.x) / center.meter
        list[at + 1] = (tile.y - center.y) / center.meter
        list[at + 2] = tile.row * ROW + cell.first + i * BLOCK
      }
    }
    const middle = move[15] + move[11] * floor
    const scale = 1 / 65536 / 2 ** ZOOM / center.meter
    const perMeter = pixels / far
    return { matrix: move, eye, back, rise, aside, pixels, perMeter, middle, scale, blocks: ends[0] }
  }

  /** Manda a la tarjeta gráfica la lista de bloques, y los árboles que llegaron o cambiaron de altura. */
  function send(gl) {
    gl.bindBuffer(gl.ARRAY_BUFFER, kit.blocks)
    gl.bufferData(gl.ARRAY_BUFFER, list, gl.STREAM_DRAW, 0, 3 * view.blocks)
    gl.activeTexture(gl.TEXTURE0)
    if (rows > kit.rows) {
      // Ya no caben. Todos se mudan a una textura de por lo menos el doble.
      gl.deleteTexture(kit.trees)
      kit.trees = gl.createTexture()
      kit.rows = Math.max(64, 2 ** Math.ceil(Math.log2(rows)))
      gl.bindTexture(gl.TEXTURE_2D, kit.trees)
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16UI, ROW, kit.rows)
      setFilters(gl, gl.NEAREST, gl.NEAREST)
      for (const tile of tiles) tile.sent = false
    }
    gl.bindTexture(gl.TEXTURE_2D, kit.trees)
    for (const tile of tiles) {
      if (tile.sent || !tile.cells) continue
      const { row, high, trees } = tile
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, row, ROW, high, gl.RGBA_INTEGER, gl.UNSIGNED_SHORT, trees)
      tile.sent = true
    }
  }

  function prepare(gl, { program, at }, settings) {
    const values = { ...view, ...settings }
    gl.useProgram(program)
    gl.bindVertexArray(kit.vertices)
    gl.bindBuffer(gl.ARRAY_BUFFER, kit.blocks)
    gl.uniformMatrix4fv(at.matrix, false, view.matrix)
    for (const name of ['back', 'eye', 'aside', 'rise']) if (at[name]) gl.uniform3fv(at[name], values[name])
    for (const name of ['pixels', 'middle', 'scale', 'boughs', 'each']) {
      if (at[name]) gl.uniform1f(at[name], values[name])
    }
    if (at.shade) gl.uniform1i(at.shade, values.shade)
    if (at.leaves) {
      gl.uniform1i(at.leaves, 1)
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, kit.leaves)
    }
    gl.uniform1i(at.trees, 0)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, kit.trees)
  }

  /** Cuántos bloques de la lista, desde el primero, tienen un árbol de más de esos píxeles. */
  const upTo = size => ends[Math.min(STEPS - 1, Math.floor(size / STEP))]

  /** Apunta la lista al bloque `from`. Regresa cuántos árboles hay de ahí hasta antes del bloque `to`. */
  function aim(gl, from, to) {
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 12 * from)
    return BLOCK * (to - from)
  }

  function drawCrowns(gl, values) {
    prepare(gl, kit.crown, values)
    // Cada grupo lleva justo las ramas que pide su árbol más alto.
    for (let most = values.boughs, from = 0; most > 0; most--) {
      const to = upTo((most - 1) * values.each)
      if (to === from) continue
      gl.drawElementsInstanced(gl.TRIANGLES, 6 * most, gl.UNSIGNED_BYTE, 0, aim(gl, from, to))
      from = to
    }
  }

  function drawShade(gl) {
    // Se pinta sobre el suelo sin dejar registro de su profundidad, como la de las casas en look.js.
    gl.enable(gl.POLYGON_OFFSET_FILL)
    gl.polygonOffset(-Math.max(16, 0.9 * view.perMeter), 0)
    gl.enable(gl.BLEND)
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE)
    // Donde una casa ya hizo sombra no se oscurece más. MapLibre marca ahí la pantalla con un número, que
    // sigue puesto si las casas fueron lo último que dibujó. Si no, sirve uno que no usa nadie. El número
    // lo sabe MapLibre. Preguntárselo a la tarjeta gráfica detiene la página hasta que ella conteste.
    const { func, ref } = map.painter?.context?.stencilFunc?.current ?? {}
    gl.enable(gl.STENCIL_TEST)
    gl.stencilFunc(gl.NOTEQUAL, func === gl.NOTEQUAL ? ref : 255, 0xff)
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE)
    gl.stencilMask(0xff)
    gl.depthMask(false)
    // Las tarjetas miran al sol. Bastan una tercera parte de las ramas.
    const [east, south, up] = SUNWARD
    const aside = [-south / flat, east / flat, 0]
    const rise = [-east * up / flat, -south * up / flat, flat]
    drawCrowns(gl, { boughs: level.boughs, each: 3 * level.each, shade: 1, aside, rise })
    gl.depthMask(true)
    gl.disable(gl.STENCIL_TEST)
    gl.disable(gl.POLYGON_OFFSET_FILL)
  }

  function drawTrees(gl) {
    gl.disable(gl.BLEND)
    gl.disable(gl.STENCIL_TEST)
    gl.depthMask(true)
    // Los de cerca llevan tronco y ramas. Los que siguen, solo tronco.
    const [branches, trunks] = [upTo(BRANCHES), upTo(TRUNK)]
    prepare(gl, kit.wood)
    if (branches > 0) gl.drawArraysInstanced(gl.TRIANGLES, 0, 150, aim(gl, 0, branches))
    if (trunks > branches) gl.drawArraysInstanced(gl.TRIANGLES, 0, 30, aim(gl, branches, trunks))
    // Cada pixel se pinta en parte, según cuánto de él es hoja. Así las orillas no se ven dentadas.
    gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE)
    gl.colorMask(true, true, true, false)
    drawCrowns(gl, { boughs: level.boughs, each: level.each, shade: 0 })
    gl.colorMask(true, true, true, true)
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE)
  }

  function addLayers() {
    const layer = (id, render) => ({ id, type: 'custom', renderingMode: '3d', minzoom: MINZOOM, render })
    map.addLayer(layer('sombras-arboles', (gl, { defaultProjectionData }) => {
      if (kit === undefined) {
        kit = null
        try {
          kit = createKit(gl)
        } catch (error) {
          console.warn('La ciudad se queda sin árboles:', error)
        }
      }
      if (!kit) return
      view = look(defaultProjectionData.mainMatrix)
      if (!view.blocks) return
      send(gl)
      if (level.shade && (map.getZoom() >= 15 || map.getPitch() <= 30)) {
        gl.disable(gl.CULL_FACE)
        gl.enable(gl.DEPTH_TEST)
        drawShade(gl)
        gl.bindVertexArray(null)
      }
    }), map.getLayer('volumen') && 'volumen')
    map.addLayer(layer('arboles', gl => {
      if (!kit || !view?.blocks) return
      gl.disable(gl.CULL_FACE)
      gl.enable(gl.DEPTH_TEST)
      drawTrees(gl)
      gl.bindVertexArray(null)
    }))
  }

  map.on('move', () => {
    timer ??= setTimeout(() => {
      timer = undefined
      load()
    }, 200)
  })
  map.on('idle', () => {
    load()
    for (const tile of tiles) if (tile.cells) settle(tile)
  })
  // Un celular puede quitarle los gráficos a la página mientras está en segundo plano. MapLibre recupera sus
  // capas, pero no las de otros.
  map.on('webglcontextlost', () => { kit = undefined })
  map.on('webglcontextrestored', () => map.once('idle', () => {
    for (const id of ['sombras-arboles', 'arboles']) if (map.getLayer(id)) map.removeLayer(id)
    addLayers()
  }))
  addLayers()
  load()
  return function setPower(power) {
    level = LEVELS[power]
    load()
    map.triggerRepaint()
  }
}
