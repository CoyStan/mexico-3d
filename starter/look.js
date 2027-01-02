/**
 * Le da a las cajas de los edificios el aspecto de una ciudad: ventanas, puertas, techos, sombras y calles.
 * Todo sale de las teselas. No descarga texturas ni modelos.
 *
 *   const setPower = addLook(map, {
 *     buildings: { source: 'edificios', layer: 'buildings' },
 *     streets: { source: 'calles', layer: 'calles' },
 *     power: 'full',
 *   })
 *
 * `streets` es opcional. `power` puede ser 'full', 'phone' o 'low', y setPower lo cambia después.
 * Con las versiones ligeras de far.py, la ciudad se ve desde el zoom 13 y de lejos cuesta mucho menos.
 *
 * Necesita exactamente MapLibre 6.23.1, porque agrega líneas a su shader. Si otra versión trae un texto
 * distinto, o un equipo no acepta las líneas, quedan las cajas lisas de siempre y la consola lo dice.
 * El mapa se crea con estas opciones:
 *
 *   canvasContextAttributes: { antialias: true }   Sin esto los bordes se ven dentados.
 *   zoomLevelsToOverscale: undefined               Sin esto MapLibre corta los muros al acercarse.
 *
 * Llama a addLook en el evento `load`, antes de agregar otras capas de edificios. El relieve puede ponerse
 * antes o después.
 */

// La vuelta al mundo, con el radio que usa MapLibre. Así un muro mide lo mismo en la caja y en su modelo.
const EARTH = 2 * Math.PI * 6371008.8
const RADIANS = Math.PI / 180

// El sol de la tarde, en grados: desde qué dirección alumbra y qué tan alto está.
export const SUN = { azimuth: 221, altitude: 35 }
// Hacia dónde se alarga la sombra de cada metro de altura, en metros al este y al sur.
const SHADOW = [-Math.sin(SUN.azimuth * RADIANS), Math.cos(SUN.azimuth * RADIANS)]
  .map(part => (part / Math.tan(SUN.altitude * RADIANS)).toFixed(4))
// Qué tan oscura es una sombra, de 0 a 1.
const SHADE = 0.4
// El color en el que se pierde lo que está lejos.
export const AIR = [220, 216, 203]
// La luz del sol y la del cielo. block-look.js alumbra los modelos con los mismos números.
export const LIGHT = { sun: '#fff0d8', sunlight: 0.58, sky: '#c8d6ee', skylight: 0.66 }
// Cerca del suelo, un muro recibe menos cielo: cuánto menos, y hasta cuántos metros de altura.
export const FOOT = { shade: 0.14, height: 2.6 }

const LAND = '#c2b99c'
const CURB = '#8d877e'
// Los colores de cada `tipo` de calles.geojson, del que va hasta abajo al que va hasta arriba.
const STREETS = {
  monte: '#a3aa80',
  agua: '#7d9dad',
  calle: '#a29d96',
  piso: ['match', ['get', 'piso'], 'tierra', '#b7a283', '#b0a698'],
  cebra: '#e6e2d9',
  camellon: '#94a078',
  banqueta: '#cdc5b6',
  jardin: '#9cab7f',
}

/** Cuántos píxeles mide un metro en el centro del mapa. */
function pixelsPerMeter(map, zoom = map.getZoom()) {
  return 512 * 2 ** zoom / (EARTH * Math.cos(map.getCenter().lat * RADIANS))
}

/** El ancho de una línea en metros. MapLibre lo pide en píxeles, que se duplican con cada zoom. */
function meters(map, width) {
  const at = zoom => [zoom, width * pixelsPerMeter(map, zoom)]
  return ['interpolate', ['exponential', 2], ['zoom'], ...at(13), ...at(24)]
}

// Sin altura, tres metros por piso. Sin pisos, los que caben en la altura.
const HEIGHT = ['coalesce', ['get', 'height'], ['*', 3, ['coalesce', ['get', 'num_floors'], 1]]]
const FLOORS = ['coalesce', ['get', 'num_floors'], ['max', 1, ['floor', ['+', ['/', HEIGHT, 3.1], 0.35]]]]

/**
 * MapLibre ya le manda al shader un color y una altura de techo de cada edificio, aunque todavía no dibuja
 * nada con ellos. El color va tal cual. En la altura va este número, que junta los pisos, el tipo de fachada
 * y desde qué piso tiene ventanas cada lado.
 */
function describeHouse() {
  const free = ['coalesce', ['get', 'free_sides'], 15]
  const from = ['coalesce', ['get', 'free_from'], 0]
  // Un dígito por lado, del norte al oeste: 0 es desde la calle, 1 a 3 desde más arriba y 4 ninguna.
  const sides = [0, 1, 2, 3].map(side => {
    const isFree = ['%', ['floor', ['/', free, 2 ** side]], 2]
    const rises = ['%', ['floor', ['/', from, 5 ** side]], 5]
    return ['*', 5 ** side, ['case', ['==', isFree, 1], 0, ['==', rises, 0], 4, rises]]
  })
  const facade = ['coalesce', ['get', 'facade_type'], 0]
  return ['+', ['min', FLOORS, 127], ['*', 128, facade], ['*', 512, ['+', ...sides]]]
}

// MapLibre arma un shader para cada capa y ahí anota qué valores son iguales para todos los edificios.
// Con eso se sabe de quién es. Las casas traen un color de techo y un número distintos, o en 'low' solo el
// color. Las sombras traen solo un número. Una capa que no trae nada de esto se queda como estaba.
const KINDS = `
#ifndef HAS_UNIFORM_u_roof_color
  #define ROOF
#endif
#if !defined(HAS_UNIFORM_u_roof_height) && defined(ROOF)
  #define HOUSE
#endif
#if !defined(HAS_UNIFORM_u_roof_height) && !defined(ROOF)
  #define SHADOW
#endif
`

const VERTEX_INPUTS = `
// Una casa en la orilla de dos teselas se dibuja dos veces. Con esto cae justo en el mismo lugar.
invariant gl_Position;
#ifdef ROOF
  in highp vec4 a_roof_color;
#endif
#ifdef HOUSE
  in highp vec2 a_roof_height;
  flat out highp vec4 v_house;
  flat out highp vec2 v_seed;
  flat out highp float v_corner;
  flat out highp float v_unit;
  out highp float v_along;
  out highp float v_square;
  out highp float v_up;
  out highp float v_ground;
  out highp float v_haze;
  const int FIVES[4] = int[](1, 5, 25, 125);
#endif
`

const VERTEX_COLOR = `
#ifdef HOUSE
  // Cada casa tira los dados con el color de su muro.
  v_seed = floor(color.rg * 91.);
#endif
#ifdef ROOF
  if (normal.z > 0.) color = unpack_mix_color(a_roof_color, 0.);
#endif
`

const VERTEX_END = `
  // Cuántos metros mide aquí una unidad de la tesela.
  float mercatorY = u_projection_tile_mercator_coords.y + a_pos.y * u_projection_tile_mercator_coords.w;
  float unit = u_projection_tile_mercator_coords.z * ${EARTH} / cosh(3.14159265 * (1. - 2. * mercatorY));

#ifdef SHADOW
  // La sombra es la misma caja, acostada en el suelo del lado contrario al sol.
  vec2 spot = a_pos + vec2(${SHADOW}) * (t > 0. ? gradient_height : gradient_base) / unit;
  gl_Position = u_projection_matrix * vec4(spot, get_elevation(spot), 1.);
  v_color = (color - ambientlight) * opacity;
#endif

#ifdef HOUSE
  int number = int(a_roof_height.x + .5);
  float facade = float(number / 128 % 4);
  float floors = facade > 1. ? 1. : float(number % 128);
  // Las normales de MapLibre apuntan hacia adentro de la casa, y la tesela cuenta hacia el sur.
  int side = abs(normal.x) > abs(normal.y) ? (normal.x < 0. ? 1 : 3) : (normal.y < 0. ? 2 : 0);
  int from = number / 512 / FIVES[side] % 5;
  // El primer piso con ventanas: desde la mitad, dos tercios o cinco sextos de la altura.
  float first = from == 0 ? 0. : from == 4 ? 999. : ceil(floors * (2. + float(from)) / 6. - .01);
  v_house = vec4(normal.z > 0. ? 0. : floors, gradient_height, facade, first);
  v_along = float(a_normal_ed.w);
  v_unit = unit;
  v_square = v_along * v_along;
  v_corner = v_along;
  v_up = elevation - height_terrain3d_offset;
  v_ground = get_elevation(a_pos) - height_terrain3d_offset;
  float away = gl_Position.w / u_camera_to_center_distance;
  v_haze = .75 * (1. - exp(-.33 * max(0., away - .9)));
#endif
`

// El aplanado de los muros. `spot` es el lugar en el muro, en metros.
export const PLASTER = `
// Un número al azar, siempre el mismo para el mismo lugar. El crédito está al final del archivo.
float dice(vec2 p) {
  vec3 q = fract(p.xyx * .1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

// Manchas al azar que se funden unas con otras.
float noise(vec2 p) {
  vec2 cell = floor(p);
  vec2 blend = smoothstep(0., 1., fract(p));
  float north = mix(dice(cell), dice(cell + vec2(1, 0)), blend.x);
  float south = mix(dice(cell + vec2(0, 1)), dice(cell + vec2(1, 1)), blend.x);
  return mix(north, south, blend.y);
}

// De cerca se distingue el grano del aplanado. De lejos nadie lo vería, y calcularlo toma tiempo.
vec3 drawPlaster(vec3 wall, vec2 spot) {
  float near = 1. - smoothstep(.01, .035, max(fwidth(spot.x), fwidth(spot.y)));
  if (near == 0.) return wall;
  float grain = noise(mat2(10.4, 7.8, -7.8, 10.4) * spot);
  return wall * (1. + .06 * near * (grain - .5));
}

// El pie del muro está un poco sucio.
vec3 drawDirt(vec3 wall, float height) {
  return wall * (.95 + .05 * smoothstep(.1, 1.1, height));
}
`

const FRAGMENT_INPUTS = `
#ifdef HOUSE
precision highp float;
flat in highp vec4 v_house;        // pisos, altura, tipo de fachada y primer piso con ventanas
flat in highp vec2 v_seed;
flat in highp float v_corner;
flat in highp float v_unit;        // metros por unidad de la tesela
in highp float v_along;            // unidades a lo largo del muro
in highp float v_square;
in highp float v_up;               // metros sobre el suelo del centro de la casa
in highp float v_ground;           // a qué altura queda la calle junto al muro
in highp float v_haze;

// Los valores de facade_type. Con 0 son ventanas y puertas.
const float DECKS = 1.;            // los pisos abiertos de un estacionamiento
const float POSTS = 2.;            // un techo sobre postes
const float HALL = 3.;             // una nave, con una franja de vidrio en lo alto

// Las ventanas: la mitad de su ancho en metros, y en qué parte de su piso empiezan y terminan.
const vec3 NARROW = vec3(.43, .16, .78);
const vec3 SQUARE = vec3(.57, .30, .76);
const vec3 BROAD = vec3(.75, .36, .76);
const vec3 SMALL = vec3(.30, .46, .76);

const vec3 DARK_GLASS = vec3(.17, .21, .24);
const vec3 SKY_GLASS = vec3(.52, .62, .70);
const vec3 WOOD = vec3(.27, .19, .14);
const vec3 METAL = vec3(.36, .33, .29);
const vec3 INDOORS = vec3(.31);
const vec3 WOODEN_BAR = vec3(.30, .25, .21);
const vec3 METAL_BAR = vec3(.60, .62, .62);
${PLASTER}
// Qué parte del pixel cae entre dos medidas. Así los bordes de una ventana no se ven dentados.
float between(float x, float from, float to, float pixel) {
  return clamp((x - from) / pixel + .5, 0., 1.) * clamp((to - x) / pixel + .5, 0., 1.);
}

vec3 drawFacade(vec3 wall) {
  float along = v_along * v_unit;
  float pixelX = fwidth(along);
  float pixelY = fwidth(v_up);
  // En una calle inclinada, el suelo sube o baja parejo de una esquina del muro a la otra.
  vec2 turn = vec2(dFdx(along), dFdy(along));
  float slope = dot(turn, vec2(dFdx(v_ground), dFdy(v_ground))) / max(dot(turn, turn), 1e-10);

  float floors = v_house.x;
  float facade = v_house.z;
  float firstFloor = v_house.w;

  // Dónde empieza y dónde termina este muro. Cada triángulo conoce una sola esquina. La otra sale de
  // v_square, el cuadrado de la distancia, que entre las esquinas ya no es igual a v_along * v_along.
  // Las esquinas caen en unidades enteras. Al redondear, todos los pixeles ven un muro del mismo largo.
  float gap = v_along - v_corner;
  float other = round((v_square - v_corner * v_corner) / (abs(gap) < .001 ? .001 : gap) - v_corner);
  float start = min(v_corner, other) * v_unit;
  float width = abs(other - v_corner) * v_unit;
  if (width < 2.95) return wall;

  // Las ventanas de un muro en sombra también son más oscuras.
  float light = .55 + .2 * (wall.r + wall.g + wall.b);
  // De lejos una ventana mide menos de un pixel. Basta con oscurecer el muro.
  if (pixelX > 1.) return mix(wall, vec3(.27, .31, .34) * light, .17);

  float storey = v_house.y / floors;
  float level = floor(v_up / storey);
  // Una sola abertura a todo lo largo: el vidrio de una torre o de una nave, o un piso de estacionamiento.
  bool wide = facade == DECKS || facade == HALL || (floors > 8. && level > 0.);
  bool open = facade == DECKS || facade == POSTS;

  // El muro se reparte en tramos de unos tres metros. En medio de cada uno va una ventana o una puerta.
  float bays = wide ? 1. : max(1., floor(width / (facade == POSTS ? 4.5 : 3.)));
  float bayWidth = width / bays;
  float bay = clamp(floor((along - start) / bayWidth), 0., bays - 1.);
  float x = along - start - (bay + .5) * bayWidth;
  float street = v_ground - slope * x;
  float trio = floor(bay / 3.);
  float place = bay - 3. * trio;

  // Todas las ventanas de una casa son del mismo tipo.
  float style = dice(vec2(3., 9.) + v_seed);
  vec3 shape = style < .3 ? NARROW : style < .75 ? SQUARE : BROAD;
  // En una fila larga una de cada tres es chica, o la fachada parece un cuartel.
  if (bays > 5. && place == floor(3. * dice(vec2(5., 9.) + v_seed))) shape = SMALL;
  if (wide) shape = vec3(bayWidth / 2. - .5, .9 / storey, .9 / storey + .55);
  if (facade == HALL) shape.yz = vec2(.72, .88);
  if (facade == DECKS) shape.yz = vec2(1. / storey, 1. - .35 / storey);
  if (facade == POSTS) shape = vec3(bayWidth / 2. - .3, 0., 1. - .7 / storey);

  // Hay una puerta en cada tres tramos, parada en la calle. La ventana que le estorba se quita.
  bool doorHere = !wide && !open && firstFloor < 1. && place == floor(3. * dice(vec2(trio, 7.) + v_seed));
  float doorTop = street + .72 * storey;
  bool door = doorHere && v_up < doorTop + .1;
  float clear = facade == POSTS ? 0. : abs(slope) * shape.x + .45;
  float bottom = max((level + shape.y) * storey, street + clear);
  float top = (level + shape.z) * storey;
  if (door) {
    shape.x = .62;
    bottom = street;
    top = doorTop;
  } else if (level < firstFloor || top - bottom < .4 || (doorHere && bottom < doorTop + .3)) {
    return wall;
  }

  float luck = dice(vec2(bay, door ? 0. : level) + v_seed);
  // Una que otra ventana falta.
  if (bays > 2. && luck < .05) return wall;
  // Mientras más arriba, más cielo refleja el vidrio. En una casa además varía de una ventana a otra.
  float sky = .2 * min(v_up / 12., 1.) + (wide ? .12 : .16 + .28 * luck);
  vec3 inside = mix(DARK_GLASS, SKY_GLASS, sky);
  if (door) inside = mix(WOOD, METAL, luck);
  if (open) inside = INDOORS;
  inside *= light;
  // El dintel le da sombra al vidrio. Las puertas van al ras del muro.
  if (!door) inside *= 1. - .45 * smoothstep(top - .4, top, v_up);
  // De lejos, una ventana se pierde en el muro si no es más oscura.
  if (!door && !open && !wide) inside *= mix(1., .66, smoothstep(.02, .08, pixelX));

  float pane = between(x, -shape.x, shape.x, pixelX) * between(v_up, bottom, top, pixelY);
  float frame = between(x, -shape.x - .1, shape.x + .1, pixelX)
    * between(v_up, bottom - .1, top + .1, pixelY);
  if (!wide && !open) wall = mix(wall, min(wall * 1.12 + .02, 1.), .8 * frame);
  wall = mix(wall, inside, pane);
  if (open) return wall;
  // Una división en medio, o cada metro y medio en los vidrios largos.
  float bar = wide ? abs(mod(x + .75, 1.5) - .75) : abs(x);
  vec3 color = door ? inside * .6 : (wide ? METAL_BAR : WOODEN_BAR) * light;
  return mix(wall, color, .8 * pane * between(bar, -1., .03, pixelX));
}

// La orilla de arriba recibe más luz.
vec3 drawEdges(vec3 wall) {
  float pixel = fwidth(v_up);
  float top = v_house.y;
  float edge = smoothstep(top - .16, top - .1, v_up) * (1. - smoothstep(.1, .4, pixel));
  wall = mix(wall, min(wall * 1.1 + .03, 1.), edge);
  return drawDirt(wall, v_up - v_ground);
}
#endif
`

const FRAGMENT_END = `
#ifdef HOUSE
  // Un techo no tiene pisos.
  if (v_house.x > 0.) {
    fragColor.rgb = drawPlaster(fragColor.rgb, vec2(v_along * v_unit, v_up));
    fragColor.rgb = drawEdges(drawFacade(fragColor.rgb));
  }
  fragColor.rgb = mix(fragColor.rgb, vec3(${AIR}) / 255., v_haze);
#endif
`

// En qué parte del texto de MapLibre va cada cosa.
const VERTEX = [
  ['out vec4 v_color;', `out vec4 v_color;${KINDS}${VERTEX_INPUTS}`],
  ['float colorvalue=', `${VERTEX_COLOR}float colorvalue=`],
  ['v_color*=opacity;', `v_color*=opacity;${VERTEX_END}`],
]
const FRAGMENT = [
  ['in vec4 v_color;', `in vec4 v_color;${KINDS}${FRAGMENT_INPUTS}`],
  ['#ifdef OVERDRAW_INSPECTOR', `${FRAGMENT_END}#ifdef OVERDRAW_INSPECTOR`],
]

/** Agrega las líneas en su lugar. No regresa nada si el texto no es el que se espera. */
function dress(text, changes) {
  if (!changes.every(([place]) => text.includes(place))) return
  return changes.reduce((result, [place, lines]) => result.replace(place, () => lines), text)
}

// Los shaders de edificios, con el texto original de MapLibre, y los programas que dibujan sombras.
const buildings = new WeakMap()
const shadows = new WeakSet()

/** Si las dos mitades del shader llevan sus líneas y el equipo las aceptó. */
function isDressed(gl, program, shaders) {
  const complete = shaders.every(shader => buildings.get(shader).dressed)
  return complete && gl.getProgramParameter(program, gl.LINK_STATUS)
}

/** Cambia el shader de los edificios justo cuando MapLibre se lo entrega a la tarjeta gráfica. */
function dressShaders(map, onFailure) {
  const gl = map.getCanvas().getContext('webgl2')
  const { shaderSource, linkProgram, useProgram, colorMask, drawElements } = WebGL2RenderingContext.prototype
  let room = 0
  let paints = true

  gl.shaderSource = (shader, text) => {
    let changes
    if (text.includes('a_normal_ed')) changes = VERTEX
    if (text.includes('u_ao_wall_intensity')) changes = FRAGMENT
    // Los edificios con textura usan otro shader, que no se toca.
    if (!changes || text.includes('u_texsize')) return shaderSource.call(gl, shader, text)
    const dressed = dress(text, changes)
    buildings.set(shader, { text, dressed })
    shaderSource.call(gl, shader, dressed ?? text)
  }

  gl.linkProgram = program => {
    linkProgram.call(gl, program)
    const shaders = gl.getAttachedShaders(program).filter(shader => buildings.has(shader))
    if (!shaders.length) return
    if (isDressed(gl, program, shaders)) {
      const { text } = buildings.get(shaders[0])
      const varies = name => !text.includes(`#define HAS_UNIFORM_u_${name}`)
      if (varies('roof_height') && !varies('roof_color')) shadows.add(program)
      return
    }
    onFailure(shaders.map(shader => gl.getShaderInfoLog(shader)).join(' ').trim())
    for (const shader of shaders) {
      shaderSource.call(gl, shader, buildings.get(shader).text)
      gl.compileShader(shader)
    }
    linkProgram.call(gl, program)
  }

  // La sombra es pintura sobre el suelo. MapLibre la dibuja como un cuerpo más, que taparía el pie de los
  // muros y tendría hoyos donde el suelo es disparejo.
  gl.useProgram = program => {
    // Se ve aunque quede hasta 90 cm debajo del suelo. Con mucho más se vería a través de los cerros.
    room = shadows.has(program) ? Math.max(16, 0.9 * pixelsPerMeter(map) * map.getPixelRatio()) : 0
    useProgram.call(gl, program)
  }
  gl.colorMask = (...mask) => {
    paints = mask[0]
    colorMask.call(gl, ...mask)
  }
  gl.drawElements = (mode, count, type, offset) => {
    if (!room) return drawElements.call(gl, mode, count, type, offset)
    // MapLibre dibuja dos veces lo transparente: una para la profundidad y otra para el color. De una sombra
    // no se guarda la profundidad, así que la primera no deja nada y cuesta lo mismo.
    if (!paints) return
    // No deja registro de su profundidad, así que todo lo que se dibuja después la tapa.
    gl.depthMask(false)
    gl.enable(gl.POLYGON_OFFSET_FILL)
    gl.polygonOffset(-room, 0)
    drawElements.call(gl, mode, count, type, offset)
    gl.disable(gl.POLYGON_OFFSET_FILL)
    gl.depthMask(true)
  }
}

/** Las calles van debajo de lo que el mapa ya tenga. `above` es la primera de esas capas. */
function addStreets(map, { source, layer }, above) {
  const from = { source, 'source-layer': layer }
  const order = Object.keys(STREETS).flatMap((type, i) => [type, i])
  map.addLayer({
    id: 'calles', type: 'fill', ...from,
    layout: { 'fill-sort-key': ['match', ['get', 'tipo'], ...order, 0] },
    paint: { 'fill-color': ['match', ['get', 'tipo'], ...Object.entries(STREETS).flat(), LAND] },
  }, above)
  map.addLayer({
    id: 'guarniciones', type: 'line', ...from, minzoom: 16,
    filter: ['in', ['get', 'tipo'], ['literal', ['banqueta', 'camellon']]],
    paint: { 'line-color': CURB, 'line-width': meters(map, 0.18) },
  }, above)
}

function addBuildings(map, { source, layer }) {
  const from = { source, 'source-layer': layer }
  map.addLayer({
    id: 'contacto', type: 'line', ...from, minzoom: 16, maxzoom: 20.5,
    paint: {
      'line-color': '#2d2a33',
      // Se desvanece antes de llegar a la banqueta, porque de cerca cada rincón se marca dos veces.
      'line-opacity': ['interpolate', ['linear'], ['zoom'], 19, 0.34, 20.5, 0],
      'line-width': meters(map, 1.8),
      'line-blur': meters(map, 0.9),
    },
  })
  map.addLayer({
    id: 'sombras', type: 'fill-extrusion', ...from, minzoom: 13,
    paint: {
      'fill-extrusion-color': '#37384f',
      'fill-extrusion-opacity': SHADE,
      'fill-extrusion-height': HEIGHT,
      // Con un número y sin color de techo, el shader sabe que es una sombra.
      'fill-extrusion-roof-height': HEIGHT,
    },
  })
  map.addLayer({
    id: 'volumen', type: 'fill-extrusion', ...from, minzoom: 13,
    paint: {
      'fill-extrusion-color': ['to-color', ['get', 'facade_color'], '#dccdb2'],
      'fill-extrusion-height': HEIGHT,
      'fill-extrusion-roof-color': ['to-color', ['get', 'roof_color'], '#c2b7a5'],
      'fill-extrusion-ambient-occlusion-wall-intensity': FOOT.shade,
      'fill-extrusion-ambient-occlusion-wall-radius': FOOT.height,
    },
  })
}

/**
 * MapLibre parte el suelo con relieve en cuadros mucho más chicos que los datos de elevación, y desde la
 * banqueta eso es lento. Con 32 por lado se ve igual. Cada relieve nuevo empieza otra vez con 128.
 */
function simplifyTerrain(map) {
  map.on('terrain', () => {
    if (map.terrain) map.terrain.meshSize = 32
  })
  if (map.getTerrain()) map.setTerrain(map.getTerrain())
  // Antes de que MapLibre 6.23.1 descarte el estilo, separa el relieve. De lo contrario el nuevo
  // contexto intenta reutilizar texturas del anterior y deja huecos en el suelo.
  map.getCanvas().addEventListener('webglcontextlost', () => {
    const relief = map.getTerrain()
    if (!relief) return
    map.setTerrain(null)
    map.once('webglcontextrestored', () => map.once('style.load', () => map.setTerrain(relief)))
  }, true)
}

/**
 * A lo lejos, con la vista muy inclinada o con relieve, MapLibre pide teselas con menos detalle. El archivo no
 * las trae, y ahí faltarían las casas. Con esto pide por lo menos el zoom más bajo que sí hay.
 *
 * `more` es cuántos zooms pide de más, mientras el archivo los tenga. Con uno, cada tesela mide la mitad por lado,
 * así que se dibuja menos de lo que queda fuera de la pantalla.
 */
function keepDistance(map, id, more = 0) {
  // Son los números de fábrica. Al ponerlos, la función que escoge el zoom queda a la vista.
  map.setSourceTileLodParams?.(9.314, 3, id)
  const source = map.getSource(id)
  const usual = source.calculateTileZoom
  if (usual) source.calculateTileZoom = (zoom, ...view) => {
    // Un archivo que empieza en el zoom 14 no trae versiones ligeras. Desde más lejos serían demasiadas casas.
    if (more && zoom < source.minzoom) return 0
    const enough = usual(zoom, ...view)
    return Math.max(source.minzoom, enough, Math.min(enough + more, source.maxzoom))
  }
  if (!more) return
  // Sin relieve y con la vista inclinada hasta 60 grados, MapLibre usa un mismo zoom en toda la pantalla y no
  // llama a esa función. Sí la llama si cree que hay relieve, así que escoge las teselas con uno vacío.
  const tiles = map.style?.tileManagers?.[id]
  const update = tiles?.update
  if (update) tiles.update = (camera, world, terrain) => {
    update.call(tiles, camera, world, terrain ?? { getMinMaxElevation: () => ({}) })
    tiles.terrain = terrain
  }
}

/**
 * De lejos y con la vista inclinada, una sombra mide uno o dos píxeles, y todas juntas serían la mitad de lo
 * que dibuja un celular. Desde arriba sí hacen falta: sin ellas la ciudad parece un mapa plano.
 */
function thinShadows(map) {
  let shown = true
  const check = () => {
    const needed = map.getZoom() >= 15 || map.getPitch() <= 30
    if (needed === shown || !map.getLayer('sombras')) return
    shown = needed
    map.setPaintProperty('sombras', 'fill-extrusion-opacity', shown ? SHADE : 0)
  }
  map.on('move', check)
  check()
}

export function addLook(map, { buildings, streets, power = 'full' }) {
  dressShaders(map, reason => {
    console.warn(`Los edificios se quedan como cajas lisas. ${reason || '¿Es MapLibre 6.23.1?'}`)
    // Sin las líneas del shader, la capa de sombras sería una caja oscura sobre cada casa.
    map.once('render', () => map.getLayer('sombras') && map.removeLayer('sombras'))
  })
  map.setLight({
    anchor: 'map',
    position: [1.5, SUN.azimuth, 90 - SUN.altitude],
    color: LIGHT.sun,
    intensity: LIGHT.sunlight,
    'ambient-color': LIGHT.sky,
    'ambient-intensity': LIGHT.skylight,
  })
  map.setSky({
    'sky-color': '#7fb0dc',
    'horizon-color': '#e8e3d6',
    'fog-color': `rgb(${AIR})`,
    'sky-horizon-blend': 0.7,
    'horizon-fog-blend': 0.6,
    'fog-ground-blend': 0.5,
  })
  simplifyTerrain(map)
  const above = map.getLayersOrder()[0]
  map.addLayer({ id: 'suelo', type: 'background', paint: { 'background-color': LAND } }, above)
  if (streets) addStreets(map, streets, above)
  addBuildings(map, buildings)
  function setDistance() {
    // far.py deja las casas completas en el zoom 16. Con un zoom de más, se ven así desde el 15.
    keepDistance(map, buildings.source, 1)
    if (streets && streets.source !== buildings.source) keepDistance(map, streets.source)
  }
  setDistance()
  // Al recuperar los gráficos MapLibre crea fuentes nuevas, incluso en ciudades sin relieve.
  map.on('webglcontextrestored', () => map.once('style.load', setDistance))
  thinShadows(map)

  /** 'low' es para un equipo lento o que ahorra batería. Quedan los colores, los techos y la luz. */
  function setPower(word) {
    const details = word !== 'low'
    for (const id of ['contacto', 'sombras']) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', details ? 'visible' : 'none')
    }
    // Sin su número, las casas se dibujan con el shader corto de MapLibre.
    map.setPaintProperty('volumen', 'fill-extrusion-roof-height', details ? describeHouse() : 0)
  }
  setPower(power)
  return setPower
}

/*
La función `dice` es "Hash without Sine", de https://www.shadertoy.com/view/4djSRW, con esta licencia:

Copyright (c)2014 David Hoskins.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
