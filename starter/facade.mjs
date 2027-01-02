/**
 * Dibuja una fachada de verdad con las piezas que explica docs/fachadas.md. También trae la malla y las
 * herramientas que block.mjs usa para lo demás.
 *
 * Todo va en metros: x desde la izquierda de la fachada vista desde la calle, y desde el pie de la puerta,
 * z desde el muro hacia la calle.
 */
import { createRequire } from 'node:module'
import { Color, ShapeUtils, Vector2 } from 'three'
import { FontLoader } from 'three/addons/loaders/FontLoader.js'

// Los materiales, en el orden de _PANEL.
export const MATERIALS = [
  'muro', 'azotea', 'piedra', 'vidrio', 'madera', 'metal', 'cortina', 'plastico', 'tela', 'teja',
]

export const range = (count, make) => Array.from({ length: count }, (_, i) => make(i))
const round = value => Math.round(value * 1e4) / 1e4
const mix = (a, b, share) => a.map((value, i) => round(value + (b[i] - value) * share))

/** Aclara u oscurece un color. */
export function shade(color, factor) {
  const parts = [1, 3, 5].map(i => Math.min(255, Math.round(parseInt(color.slice(i, i + 2), 16) * factor)))
  return '#' + parts.map(part => part.toString(16).padStart(2, '0')).join('')
}

/** La mitad de la suma de sus productos cruzados: positiva si los puntos van contra el reloj. */
const area = points => points.reduce((sum, [x, y], i) => {
  const [u, v] = points[(i + 1) % points.length]
  return sum + (x * v - u * y) / 2
}, 0)
const counterclockwise = points => area(points) < 0 ? [...points].reverse() : points

/** Parte una figura plana en triángulos que van contra el reloj. */
function triangles(outline, holes = []) {
  const [edge, ...inner] = [outline, ...holes].map(points => points.map(([x, y]) => new Vector2(x, y)))
  const faces = ShapeUtils.triangulateShape(edge, inner)
  // Three.js quita de estas listas los puntos repetidos, así que los números valen después de llamarla.
  const points = [edge, ...inner].flat().map(({ x, y }) => [x, y])
  return faces.map(corners => counterclockwise(corners.map(i => points[i])))
}

/** Junta triángulos. Cada uno recuerda su material, su color, su casa y su pieza, si es de una fachada. */
export class Mesh {
  positions = []
  normals = []
  colors = []
  panels = []
  houses = []
  parts = []
  house = 0
  part
  // Lleva un punto del muro a su lugar en la manzana.
  place = point => point

  /** Dibuja algo con sus puntos corridos. */
  moved([x, y, z], draw) {
    const before = this.place
    this.place = point => before([point[0] + x, point[1] + y, point[2] + z])
    draw()
    this.place = before
  }

  triangle([material, color], corners) {
    const [a, b, c] = corners.map(this.place)
    const u = b.map((value, i) => value - a[i])
    const v = c.map((value, i) => value - a[i])
    const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    const size = Math.hypot(...normal)
    if (size < 1e-6) return
    // glTF guarda los colores en luz lineal. El cuarto número lo pone después bake.mjs.
    const paint = [...new Color(color).toArray().map(part => Math.round(part * 255)), 255]
    this.parts.push(this.part)
    for (const corner of [a, b, c]) {
      this.positions.push(...corner)
      this.normals.push(...normal.map(part => part / size))
      this.colors.push(...paint)
      this.panels.push(MATERIALS.indexOf(material))
      this.houses.push(this.house)
    }
  }

  /** Un polígono plano y sin entradas. Sus puntos van contra el reloj, vistos desde afuera. */
  face(paint, ...points) {
    for (let i = 2; i < points.length; i++) this.triangle(paint, [points[0], points[i - 1], points[i]])
  }

  /** Un rectángulo pegado al muro. */
  panel(paint, x0, y0, x1, y1, z) {
    this.face(paint, [x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z])
  }

  /** Cualquier figura paralela al muro, con huecos. */
  figure(paint, outline, z, holes) {
    for (const corners of triangles(outline, holes)) this.triangle(paint, corners.map(([x, y]) => [x, y, z]))
  }

  /** Una caja. `faces` dice cuáles caras: frente F, atrás K, izquierda L, derecha R, arriba T y abajo B. */
  box(paint, [x0, x1], [y0, y1], [z0, z1], faces = 'FLRTB') {
    const [a, b, c, d] = [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]
    const [e, f, g, h] = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]]
    const all = {
      F: [a, b, c, d], K: [f, e, h, g], L: [e, a, d, h], R: [b, f, g, c], T: [d, c, g, h], B: [e, f, b, a],
    }
    for (const name of faces) this.face(paint, ...all[name])
  }

  /** Una figura con grueso, sin la cara de atrás. */
  solid(paint, outline, back, front, hole) {
    this.figure(paint, outline, front, hole && [hole])
    for (const ring of [counterclockwise(outline), hole && [...counterclockwise(hole)].reverse()]) {
      ring?.forEach(([x, y], i) => {
        const [u, v] = ring[(i + 1) % ring.length]
        this.face(paint, [x, y, back], [u, v, back], [u, v, front], [x, y, front])
      })
    }
  }

  /** Un perfil de puntos [z, y] que corre a lo largo del muro, como una cornisa. */
  beam(paint, profile, x0, x1) {
    const ring = counterclockwise(profile)
    ring.forEach(([z, y], i) => {
      const [w, v] = ring[(i + 1) % ring.length]
      this.face(paint, [x0, y, z], [x1, y, z], [x1, v, w], [x0, v, w])
    })
    for (const corners of triangles(profile)) {
      this.triangle(paint, corners.map(([z, y]) => [x0, y, z]))
      this.triangle(paint, corners.map(([z, y]) => [x1, y, z]).reverse())
    }
  }

  /** Una barra entre dos puntos del muro. Con `flat`, solo su frente. */
  bar(paint, [x0, y0], [x1, y1], width, back, front, flat) {
    const length = Math.hypot(x1 - x0, y1 - y0) || 1
    const [i, j] = [(y0 - y1) / length * width / 2, (x1 - x0) / length * width / 2]
    const [a, b, c, d] = [[x0 - i, y0 - j], [x1 - i, y1 - j], [x1 + i, y1 + j], [x0 + i, y0 + j]]
    this.face(paint, [...a, front], [...b, front], [...c, front], [...d, front])
    if (flat || front <= back) return
    this.face(paint, [...a, back], [...b, back], [...b, front], [...a, front])
    this.face(paint, [...c, back], [...d, back], [...d, front], [...c, front])
  }

  /** Un cilindro, o un cono si `tip` es otro radio. Sale del centro de su base a lo largo de un eje. */
  cylinder(paint, [x, y, z], radius, tip, length, axis, sides) {
    const at = (i, size, along) => {
      const [far, near] = [Math.cos(i / sides * 2 * Math.PI) * size, Math.sin(i / sides * 2 * Math.PI) * size]
      if (axis === 'x') return [x + along, y + far, z + near]
      return axis === 'y' ? [x + near, y + along, z + far] : [x + far, y + near, z + along]
    }
    for (let i = 0; i < sides; i++) {
      this.face(paint, at(i, radius, 0), at(i + 1, radius, 0), at(i + 1, tip, length), at(i, tip, length))
      this.face(paint, at(0, 0, 0), at(i + 1, radius, 0), at(i, radius, 0))
      this.face(paint, at(0, 0, length), at(i, tip, length), at(i + 1, tip, length))
    }
  }
}

// ---- El vocabulario. Cada pieza con sus campos y el valor que llevan si no se dice otra cosa.

const NEEDED = Symbol()
const WHITE = '#f2efe6'
const BLACK = '#22201e'
const IRON = { paso: 0.12, travesanos: null, color: BLACK, adorno: 'recto' }
const SUBPARTS = {
  marco: { ancho: 0.15, vuelo: 0.04, color: WHITE, piezas: 0 },
  reja: { vuelo: 0.12, orilla: 0.05, ...IRON },
  balcon: { ancho: null, vuelo: 0.4, alto: 0.95, grueso: 0.12, losa: WHITE, ...IRON },
}
const OPENING = {
  x: NEEDED, y: 0, ancho: NEEDED, alto: NEEDED, arco: 0, hundido: 0.18, marco: null, reja: null, balcon: null,
}
const LEAVES = {
  hojas: null, cuadros: [1, 1], vidrio: '#3a4a54', vidrio_desde: 0, montante: null, paneles: null,
  material: 'madera',
}
const PLACED = { x: NEEDED, y: NEEDED, z: 0, solo: null }
const LOOSE = { color: NEEDED, material: 'muro' }
const PARTS = {
  puerta: { ...OPENING, ...LEAVES, color: '#5b3a24', vidrio_desde: 40 },
  ventana: { ...OPENING, ...LEAVES, color: '#e9e6de' },
  puertaventana: { ...OPENING, ...LEAVES, color: '#5b3a24', vidrio_desde: 0.7 },
  porton: { ...OPENING, ...LEAVES, color: '#55585a', vidrio_desde: 40, material: 'metal' },
  cortina: { ...OPENING, color: '#9aa0a3', hundido: 0.12 },
  nicho: { ...OPENING, color: null, hundido: 0.4, abierto: 'no' },
  banda: { x: 0, y: 0, ancho: null, alto: NEEDED, color: NEEDED },
  cornisa: { ...PLACED, x: 0, y: null, ancho: null, alto: 0.3, vuelo: 0.2, color: WHITE },
  alero: {
    ...PLACED, x: 0, y: null, ancho: null, vuelo: 0.6, fondo: 1.2, pendiente: 0.35, canes: 0, teja: 0.19,
    color: '#8f4f3a', madera: '#6b4a33',
  },
  balcon: { ...PLACED, ...SUBPARTS.balcon, ancho: NEEDED },
  reja: { ...PLACED, vuelo: 0.12, ...IRON, ancho: NEEDED, alto: NEEDED },
  farol: { ...PLACED, alto: 0.42, vuelo: 0.3, color: BLACK, luz: '#c9c5b6', colgado: false },
  letrero: { ...PLACED, ancho: NEEDED, alto: NEEDED, texto: NEEDED, letra: BLACK, color: null, vuelo: 0.04 },
  caja: { ...PLACED, ...LOOSE, ancho: NEEDED, alto: NEEDED, vuelo: NEEDED },
  cilindro: { ...PLACED, ...LOOSE, radio: NEEDED, punta: null, largo: NEEDED, eje: 'y' },
  poligono: { ...LOOSE, puntos: NEEDED, vuelo: 0.05, z: 0, solo: null },
}
const CHOICES = {
  material: ['muro', 'piedra', 'madera', 'metal', 'vidrio', 'tela', 'teja'],
  eje: ['x', 'y', 'z'],
  adorno: ['recto', 'rizos', 'rombos'],
  abierto: ['no', 'izquierda', 'derecha', 'ambos'],
  solo: ['lod0', 'lod1'],
}
const COLORS = ['color', 'vidrio', 'losa', 'madera', 'letra', 'luz']

/** Qué debería ser un campo, si lo que dice no sirve. */
function mistake(field, value) {
  if (CHOICES[field]) return !CHOICES[field].includes(value) && `uno de ${CHOICES[field].join(', ')}`
  if (COLORS.includes(field)) return !/^#[0-9a-f]{6}$/i.test(value) && 'un color "#rrggbb"'
  if (field === 'texto') return (typeof value !== 'string' || !value.trim()) && 'un texto no vacío'
  if (field === 'colgado') return typeof value !== 'boolean' && 'true o false'
  if (field === 'puntos') return !(value?.length > 2) && 'una lista de tres o más puntos [x, y] o [x, y, z]'
  if (field === 'cuadros' || field === 'paneles') return value?.length !== 2 && '[columnas, filas]'
  if (field === 'travesanos') return !Array.isArray(value) && 'una lista de alturas, como [0.5, 1.2]'
  if (field === 'arco' && value === 'circulo') return false
  return !Number.isFinite(value) && 'un número'
}

function readFields(table, given, where, errors) {
  const known = Object.keys(table)
  for (const field of Object.keys(given)) {
    if (!known.includes(field)) errors.push(`${where}: no existe "${field}". Hay ${known.join(', ')}.`)
  }
  return Object.fromEntries(Object.entries(table).map(([field, usual]) => {
    let value = given[field] ?? usual
    if (value === NEEDED) errors.push(`${where}: falta "${field}".`)
    else if (SUBPARTS[field] && value) {
      // `true` pone la pieza de costumbre, y un color solo le cambia el color.
      if (typeof value === 'string') value = { color: value }
      value = readFields(SUBPARTS[field], value === true ? {} : value, `${where}, ${field}`, errors)
    } else if (value !== usual && (!SUBPARTS[field] || value !== false) && mistake(field, value)) {
      errors.push(`${where}: "${field}" debe ser ${mistake(field, value)}, y dice ${JSON.stringify(value)}.`)
    }
    return [field, value || (value === 0 ? 0 : null)]
  }))
}

const isOpening = ({ tipo }) => 'hundido' in PARTS[tipo]
/** Cuántos metros comparten dos piezas a lo ancho (`x`, `ancho`) o a lo alto (`y`, `alto`). */
function shared(a, b, from, size) {
  return Math.min(a[from] + a[size], b[from] + b[size]) - Math.max(a[from], b[from])
}

/** Lee las piezas de una fachada. Junta todos los errores para decirlos de una vez. */
function readParts(front, width, height, below) {
  const errors = []
  const parts = front.partes.flatMap((given, i) => {
    const { tipo, ...fields } = given
    if (!PARTS[tipo]) {
      errors.push(`Pieza ${i + 1}: no existe el tipo "${tipo}". Hay ${Object.keys(PARTS).join(', ')}.`)
      return []
    }
    // Una lista en `x` repite la pieza.
    const places = Array.isArray(fields.x) ? fields.x.map(x => ({ ...fields, x })) : [fields]
    return places.map(one => {
      const where = `Pieza ${i + 1}, ${tipo}${'x' in one ? ` en x ${one.x}` : ''}`
      const name = `lado ${front.lado}${front.de ? ` desde ${front.de}` : ''}, pieza ${i + 1} (${tipo})`
      return { tipo, name, where, foot: below, ...readFields(PARTS[tipo], one, where, errors) }
    })
  })
  const stop = () => {
    if (errors.length) throw new Error(errors.join('\n'))
  }
  stop()
  const openings = parts.filter(isOpening)
  // Donde la calle baja, el muro sigue debajo del pie de la puerta, y ahí también puede haber huecos.
  const low = Math.min(0, -below, ...openings.map(({ y }) => y))
  const wall = { x: 0, y: low, z: 0, ancho: width, alto: height - low, hundido: 0, color: front.muro }
  // Cada hueco se abre en el muro o en el fondo del nicho más chico donde cabe.
  const walls = [wall, ...openings.filter(({ tipo }) => tipo === 'nicho')]
    .sort((a, b) => a.ancho * a.alto - b.ancho * b.alto)
  const fits = (part, one) => shared(one, part, 'x', 'ancho') > part.ancho - 1e-6
    && shared(one, part, 'y', 'alto') > part.alto - 1e-6
  for (const opening of [...openings].sort((a, b) => b.ancho * b.alto - a.ancho * a.alto)) {
    opening.wall = walls.find(one => one !== opening && fits(opening, one))
    if (!opening.wall) errors.push(`${opening.where}: se sale del muro, que mide ${width} por ${height} m.`)
    else opening.z = opening.wall.z - opening.wall.hundido
    opening.color ??= front.muro
    if (opening.arco > Math.min(opening.ancho / 2, opening.alto) + 1e-6) {
      errors.push(`${opening.where}: "arco" pasa de la mitad de su ancho o de su alto.`)
    }
  }
  openings.forEach((a, i) => openings.slice(i + 1).forEach(b => {
    if (a.wall === b.wall && shared(a, b, 'x', 'ancho') > 1e-6 && shared(a, b, 'y', 'alto') > 1e-6) {
      errors.push(`${a.where} y ${b.where} se enciman.`)
    }
  }))
  stop()
  // Dos huecos igual de hondos que se tocan son uno solo, como los arcos de un portal sobre sus columnas.
  const meet = (low, high) => low.wall === high.wall && Math.abs(low.hundido - high.hundido) < 1e-4
    && Math.abs(low.y - high.y - high.alto) < 1e-4 && !high.arco && shared(low, high, 'x', 'ancho') > 1e-4
  for (const opening of openings) {
    opening.below = openings.filter(other => meet(opening, other))
    opening.above = openings.filter(other => meet(other, opening))
  }
  return { parts, openings, wall, walls }
}

// ---- Contornos: listas de puntos que giran como el reloj, vistas desde la calle

const rise = ({ arco, alto }) => arco === 'circulo' ? alto : arco

/** El contorno de un hueco, desde abajo a la izquierda. `steps` son los tramos de su curva. */
function outlineOf({ x, y, ancho, alto, arco }, steps) {
  const middle = x + ancho / 2
  if (arco === 'circulo') {
    return range(2 * steps, i => (i + 0.5) * Math.PI / steps)
      .map(turn => [middle - ancho / 2 * Math.sin(turn), y + alto / 2 - alto / 2 * Math.cos(turn)].map(round))
  }
  let top = [[x, y + alto], [x + ancho, y + alto]]
  if (arco) {
    const radius = (ancho * ancho / 4 + arco * arco) / (2 * arco)
    const half = Math.asin(Math.min(1, ancho / 2 / radius))
    top = range(steps + 1, i => half * (2 * i / steps - 1))
      .map(turn => [middle + radius * Math.sin(turn), y + alto - radius + radius * Math.cos(turn)])
  }
  return [[x, y], ...top, [x + ancho, y]].map(point => point.map(round))
}

/** Agrega puntos a cada lado de un contorno, donde diga `cuts` con números de 0 a 1. */
const split = (points, cuts) => points.flatMap((point, i) => {
  const next = points[(i + 1) % points.length]
  const shares = cuts(point, next).filter(share => share > 0 && share < 1).sort((a, b) => a - b)
  return [point, ...shares.map(share => mix(point, next, share))]
})

/** Agranda un contorno, o lo encoge si `distance` es negativa. */
function offset(points, distance) {
  const out = ([x, y], [u, v]) => {
    const length = Math.hypot(u - x, v - y) || 1
    return [(y - v) / length, (u - x) / length]
  }
  return points.map((point, i) => {
    const a = out(points.at(i - 1), point)
    const b = out(point, points[(i + 1) % points.length])
    const size = distance / Math.max(0.3, 1 + a[0] * b[0] + a[1] * b[1])
    return [point[0] + (a[0] + b[0]) * size, point[1] + (a[1] + b[1]) * size]
  })
}

// ---- Muros y huecos

/** La pintura del muro en un punto: la de la última banda que lo cubre. */
function paintAt({ bands = [], color }, x, y) {
  const band = bands.findLast(one => x > one.x && x < one.x + one.ancho && y > one.y && y < one.y + one.alto)
  return ['muro', band?.color ?? color]
}

/**
 * Un muro con sus huecos. Se corta en tiras verticales, y todas a las mismas alturas, para que las esquinas
 * de una coincidan con las de la otra y no quede ninguna rendija.
 */
function drawWall(mesh, wall, holes) {
  const { bands = [] } = wall
  const cuts = (values, low, size) => [...new Set([low, low + size, ...values].map(round))]
    .filter(value => value >= round(low) && value <= round(low + size)).sort((a, b) => a - b)
  const after = (points, i) => points[(i + 1) % points.length]
  const uprights = holes.flatMap(({ outline }) => outline
    .filter((point, i) => point[0] === after(outline, i)[0] || point[0] === outline.at(i - 1)[0]))
  const levels = [...bands.flatMap(({ y, alto }) => [y, y + alto]), ...uprights.map(([, y]) => y)]
  const rows = cuts(levels, wall.y, wall.alto)
  for (const hole of holes) {
    hole.outline = split(hole.outline, (a, b) => rows.map(y => (y - a[1]) / (b[1] - a[1])))
  }
  const columns = cuts([...bands.flatMap(({ x, ancho }) => [x, x + ancho]),
    ...holes.flatMap(({ outline }) => outline.map(([x]) => x))], wall.x, wall.ancho)
  // Desde dónde y hasta dónde está abierto un hueco en una vertical.
  const span = (outline, x) => {
    const heights = outline.flatMap((a, i) => {
      const b = after(outline, i)
      const share = (x - a[0]) / (b[0] - a[0])
      if (a[0] === x) return [a[1]]
      return share > 0 && share < 1 ? [mix(a, b, share)[1]] : []
    })
    return [Math.min(...heights), Math.max(...heights)]
  }
  columns.slice(1).forEach((right, i) => {
    const left = columns[i]
    const gaps = holes.map(({ outline }) => [(left + right) / 2, left, right].map(x => span(outline, x)))
      .filter(([middle]) => middle[1] > middle[0]).sort((a, b) => a[0][0] - b[0][0])
    let [a, b] = [rows[0], rows[0]]
    for (const [, atLeft, atRight] of [...gaps, [0, [Infinity], [Infinity]]]) {
      for (const y of rows) {
        const c = Math.min(Math.max(y, b), atRight[0])
        const d = Math.min(Math.max(y, a), atLeft[0])
        const paint = paintAt(wall, (left + right) / 2, (a + b + c + d) / 4)
        mesh.face(paint, [left, a, 0], [right, b, 0], [right, c, 0], [left, d, 0])
        a = d
        b = c
      }
      a = atLeft[1]
      b = atRight[1]
    }
  })
}

/** Si un nicho sigue en la casa de al lado, de ese lado no lleva pared. */
const isOpen = ({ abierto }, side) => abierto === side || abierto === 'ambos'

function drawOpening(mesh, opening, fine) {
  const { outline, marco, reja, balcon, hundido, wall, x, y, ancho, alto } = opening
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length]
    const upright = a[0] === b[0]
    if (upright && isOpen(opening, a[0] < x + ancho / 2 ? 'izquierda' : 'derecha')) return
    const inside = [(a[0] + b[0]) / 2 + Math.sign(a[1] - b[1]) * 1e-3, (a[1] + b[1]) / 2]
    const paint = marco ? ['muro', marco.color] : paintAt(wall, ...inside)
    const touching = a[1] !== b[1] ? [] : Math.abs(a[1] - y) < 1e-3 ? opening.below : opening.above
    // Donde se junta con otro hueco no hay piso ni techo.
    const ends = touching.flatMap(other => [other.x, other.x + other.ancho])
      .filter(end => end > Math.min(a[0], b[0]) && end < Math.max(a[0], b[0]))
      .sort((c, d) => (c - d) * Math.sign(b[0] - a[0]))
    const stops = [a[0], ...new Set(ends), b[0]]
    stops.slice(1).forEach((end, k) => {
      const start = stops[k]
      const middle = (start + end) / 2
      if (touching.some(other => middle > other.x && middle < other.x + other.ancho)) return
      mesh.face(paint, [start, a[1], -hundido], [end, b[1], -hundido], [end, b[1], 0], [start, a[1], 0])
    })
  })
  if (marco) drawFrame(mesh, opening, fine)
  if (reja) {
    const extra = reja.vuelo ? reja.orilla : 0
    const size = { ancho: ancho + 2 * extra, alto: alto + 2 * extra }
    DRAW.reja(mesh, { ...reja, ...size, x: x - extra, y: y - extra, vuelo: reja.vuelo || -0.03 }, fine)
  }
  if (balcon) {
    const width = balcon.ancho ?? ancho + (balcon.vuelo < 0.1 ? 0 : 0.4)
    DRAW.balcon(mesh, { ...balcon, x: x + (ancho - width) / 2, ancho: width, y }, fine)
  }
  if (opening.tipo === 'cortina') drawShutter(mesh, opening, fine)
  else if (opening.tipo !== 'nicho') drawLeaves(mesh, opening, fine)
}

/** El marco alrededor de un hueco, pintado o de piedras. */
function drawFrame(mesh, opening, fine) {
  const { x, y, ancho, alto, below, above } = opening
  const { ancho: width, vuelo, color, piezas } = opening.marco
  const paint = [piezas ? 'piedra' : 'muro', color]
  const onFloor = y < 0.05
  const low = onFloor ? Math.min(0, y) : y
  const top = y + alto
  const sides = [
    !isOpen(opening, 'izquierda') && [x - width, x],
    !isOpen(opening, 'derecha') && [x + ancho, x + ancho + width],
  ]
  if (above.length) {
    for (const side of sides) if (side) mesh.box(paint, side, [low, top], [0, vuelo], 'FLR')
    return
  }
  const whole = { ...opening, y: low, alto: top - low }
  const inner = outlineOf(whole, fine ? 24 : 10)
  const limits = [sides[0] ? -Infinity : x, sides[1] ? Infinity : x + ancho]
  const foot = below.length ? y : Math.min(0, low)
  const outer = offset(inner, width)
    .map(([u, v]) => [Math.min(limits[1], Math.max(limits[0], u)), Math.max(foot, v)])
  if (onFloor || foot) mesh.solid(paint, [...outer, ...inner.reverse()], 0, vuelo)
  else mesh.solid(paint, outer, 0, vuelo, inner)
  if (!piezas || !fine) return
  // Las juntas entre una piedra y otra. Las de las esquinas van derechas.
  const steps = length => Math.max(1, Math.round(length / piezas))
  const stones = split(outlineOf(whole, steps(ancho + 1.14 * rise(whole))), (a, b) => {
    const count = steps(Math.hypot(b[0] - a[0], b[1] - a[1]))
    return range(count, i => i / count)
  })
  const joint = ['piedra', shade(color, 0.6)]
  offset(stones, width).forEach(([u, v], i) => {
    const corner = Math.hypot(u - stones[i][0], v - stones[i][1]) > width * 1.2
    const end = [u, corner ? stones[i][1] : v]
    if (v >= foot) mesh.bar(joint, stones[i], end, 0.012, 0, vuelo + 0.008, true)
  })
}

/**
 * Una reja o un barandal. Si sale del muro, da vuelta hasta él. `rails` son las alturas de sus travesaños.
 * De lejos lleva la mitad de los barrotes, sin adornos.
 */
function drawIron(mesh, { paso, adorno, color }, [x0, x1], [y0, y1], z, rails, fine) {
  const iron = ['metal', color]
  const count = Math.max(1, Math.round((x1 - x0) / paso))
  const step = (x1 - x0) / count
  const sides = z > 0.05 ? [x0, x1] : []
  for (const y of rails) {
    mesh.box(iron, [x0 - 0.012, x1 + 0.012], [y - 0.03, y], [z - 0.024, z + 0.006], fine ? 'FTBK' : 'FT')
    for (const x of sides) mesh.box(iron, [x - 0.012, x + 0.012], [y - 0.03, y], [0, z], fine ? 'LRTB' : 'LR')
  }
  for (const x of [x0, x1]) {
    mesh.box(iron, [x - 0.012, x + 0.012], [y0, y1], [z - 0.024, z], fine ? 'FLRK' : x === x0 ? 'FL' : 'FR')
  }
  if (!fine) {
    const half = Math.max(1, Math.round(count / 2))
    for (let i = 1; i < half; i++) {
      const x = x0 + (x1 - x0) * i / half
      mesh.bar(iron, [x, y0], [x, y1], 0.022, z, z)
    }
    return
  }
  for (const x of sides) {
    const deep = Math.round(z / paso)
    for (let i = 1; i < deep; i++) {
      mesh.box(iron, [x - 0.008, x + 0.008], [y0, y1], [z * i / deep - 0.008, z * i / deep + 0.008], 'FKLR')
    }
  }
  if (adorno === 'rombos') {
    const columns = Math.max(1, Math.round(count / 2))
    const rows = Math.max(1, Math.round((y1 - y0) / paso / 3))
    const at = (i, j) => [x0 + (x1 - x0) * i / columns, y0 + (y1 - y0) * j / rows]
    for (let i = 0; i < columns; i++) {
      for (let j = 0; j < rows; j++) {
        mesh.bar(iron, at(i, j), at(i + 1, j + 1), 0.016, z - 0.02, z)
        mesh.bar(iron, at(i, j + 1), at(i + 1, j), 0.016, z - 0.02, z - 0.01)
      }
    }
    return
  }
  for (let i = 1; i < count; i++) {
    const x = x0 + step * i
    mesh.bar(iron, [x, y0], [x, y1], 0.015, z - 0.015, z)
  }
  if (adorno !== 'rizos') return
  // Volutas en pares, arriba y abajo.
  for (const y of [y0 + step * 0.6, y1 - step * 0.6]) {
    for (let i = 0; i < count; i++) {
      const middle = x0 + step * (i + 0.5)
      const hand = i % 2 ? -1 : 1
      const at = share => {
        const radius = step * 0.46 * (1 - 0.75 * share)
        const turn = 8.8 * share
        return [middle + hand * radius * Math.cos(turn), y - radius * Math.sin(turn)]
      }
      for (let k = 0; k < 15; k++) mesh.bar(iron, at(k / 15), at((k + 1) / 15), 0.01, z, z)
    }
  }
}

/** Las hojas de una puerta o ventana: macizas abajo, con vidrio arriba y a veces un vidrio fijo encima. */
function drawLeaves(mesh, opening, fine) {
  const { x, y, ancho, alto, arco, hundido, color, material, vidrio, cuadros: [columns, rows] } = opening
  const back = -hundido
  const top = y + alto
  const usual = { puerta: 0.8, ventana: 0.7, puertaventana: 0.6, porton: 1.2 }[opening.tipo]
  const leaves = opening.hojas ?? Math.max(1, Math.round(ancho / usual))
  // Si la puerta tiene arco y vidrio, el arco es un vidrio fijo.
  const fixed = opening.montante ?? (opening.vidrio_desde < 9 && arco > 0 ? arco : 0)
  const ceiling = Math.max(y, top - fixed)
  const solid = Math.min(y + opening.vidrio_desde, ceiling)
  const wood = [material, color]
  const dark = [material, shade(color, 0.68)]
  const outline = outlineOf(opening, fine ? 24 : 10)
  const post = (u, low, high, width, depth = 0.05, paint = wood) => (
    mesh.bar(paint, [u, low], [u, high], width, back, back + depth, !fine))
  const rail = (v, left, right, width, depth = 0.04) => (
    mesh.bar(wood, [left, v], [right, v], width, back, back + depth, !fine))

  if (solid < top) mesh.panel(['vidrio', vidrio], x, solid, x + ancho, top, back)
  if (solid > y) mesh.panel(dark, x, y, x + ancho, solid, back)
  mesh.solid(wood, outline, back, back + 0.05, offset(outline, -0.05))
  if (ceiling < top && ceiling > y) rail(ceiling, x, x + ancho, 0.08, 0.05)
  const width = (ancho - 0.1) / leaves
  for (let i = 0; i < leaves; i++) {
    const left = x + 0.05 + i * width
    if (i) {
      post(left, y, top, 0.1)
      post(left, y, ceiling, 0.014, 0.058, dark)
    }
    if (solid < ceiling) {
      if (solid > y) rail(solid, left, left + width, 0.1)
      for (let k = 1; k < columns; k++) post(left + width * k / columns, solid, ceiling, 0.03, 0.03)
      for (let k = 1; k < rows; k++) {
        rail(solid + (ceiling - solid) * k / rows, left, left + width, 0.03, 0.03)
      }
    }
    // Los tableros de la parte maciza.
    const low = y + 0.09
    const high = Math.min(solid, top - rise(opening)) - 0.07
    if (high - low < 0.1) continue
    const from = left + (i ? 0.08 : 0.04)
    const wide = left + width - (i < leaves - 1 ? 0.08 : 0.04) - from
    const [across, up] = opening.paneles ?? [width > 0.8 ? 2 : 1, Math.max(1, Math.round((high - low) / 0.7))]
    for (let j = 0; j < across; j++) {
      for (let k = 0; k < up; k++) {
        const xs = [from + j * wide / across + 0.025, from + (j + 1) * wide / across - 0.025]
        const ys = [low + k * (high - low) / up + 0.025, low + (k + 1) * (high - low) / up - 0.025]
        mesh.box(wood, xs, ys, [back, back + 0.025], fine ? 'FLRTB' : 'F')
      }
    }
  }
}

/** Una cortina metálica cerrada, con su tambor arriba. */
function drawShutter(mesh, { x, y, ancho, alto, hundido, color }, fine) {
  const metal = ['cortina', color]
  const edge = ['cortina', shade(color, 0.75)]
  const back = -hundido
  const drum = alto > 1.5 ? 0.3 : 0
  const top = y + alto - drum
  const count = Math.ceil((top - y) / (fine ? 0.09 : 0.18))
  const step = (top - y) / count
  const slat = (low, near, high, far) => (
    mesh.face(metal, [x, low, near], [x + ancho, low, near], [x + ancho, high, far], [x, high, far]))
  for (let i = 0; i < count; i++) {
    const low = y + i * step
    slat(low, back, low + step * 0.65, back + 0.025)
    slat(low + step * 0.65, back + 0.025, low + step, back)
  }
  if (drum) mesh.box(metal, [x, x + ancho], [top, top + drum], [back, back + 0.08], 'FB')
  for (const side of [x + 0.035, x + ancho - 0.035]) {
    mesh.bar(edge, [side, y], [side, top], 0.07, back, back + 0.05)
  }
  mesh.bar(edge, [x, y + 0.05], [x + ancho, y + 0.05], 0.1, back, back + 0.05)
}

// ---- Lo que va sobre el muro

// Droid Sans Bold, © The Android Open Source Project, Apache 2.0. Viene con Three.js:
// https://github.com/mrdoob/three.js/tree/dev/examples/fonts/droid
const font = new FontLoader()
  .parse(createRequire(import.meta.url)('three/examples/fonts/droid/droid_sans_bold.typeface.json'))
const CORNICE = [
  [0, 0], [0.2, 0], [0.2, 0.18], [0.45, 0.3], [0.5, 0.45], [0.78, 0.6], [0.8, 0.72], [1, 0.76], [1, 1],
  [0, 1],
]
const PLAIN_CORNICE = [[0, 0], [0.25, 0], [1, 0.72], [1, 1], [0, 1]]

const DRAW = {
  cornisa(mesh, { x, y, ancho, alto, vuelo, color }, fine) {
    const profile = (fine ? CORNICE : PLAIN_CORNICE).map(([out, up]) => [out * vuelo, y + up * alto])
    mesh.beam(['muro', color], profile, x, x + ancho)
  },
  /** Un tejado chico: una tabla inclinada con hileras de tejas, y vigas abajo si lleva `canes`. */
  alero(mesh, { x, y, ancho, vuelo, fondo, pendiente, canes, teja, color, madera }, fine) {
    const under = z => y - z * pendiente
    const wood = ['madera', madera]
    mesh.beam(wood, [[vuelo, under(vuelo)], [vuelo, under(vuelo) + 0.08], [-fondo, under(-fondo) + 0.08],
      [-fondo, under(-fondo)]], x, x + ancho)
    const end = vuelo * 0.88
    const tip = under(end)
    const beam = [[0, y], [end, tip], [end, tip - 0.06], [vuelo * 0.7, tip - 0.14], [0, y - 0.15]]
    const beams = canes ? Math.max(1, Math.round(ancho / canes)) : -1
    for (let i = 0; i <= beams; i++) {
      const left = x + (ancho - 0.12) * i / beams
      mesh.beam(wood, beam, left, left + 0.12)
    }
    const slope = Math.hypot(1, pendiente)
    const long = (vuelo + fondo) * slope
    // `up` sube por el tejado y `out` sale de él.
    const at = (across, up, out) => [x + across, under(vuelo) + 0.09 + (up * pendiente + out) / slope,
      vuelo + 0.03 - (up - out * pendiente) / slope]
    mesh.face(['teja', shade(color, 0.6)], at(0, 0, 0), at(ancho, 0, 0), at(ancho, long, 0), at(0, long, 0))
    const columns = Math.max(1, Math.round(ancho / teja))
    const rows = fine ? Math.max(1, Math.round(long / 0.4)) : 1
    const sides = fine ? 6 : 4
    for (let i = 0; i < columns; i++) {
      for (let j = 0; j < rows; j++) {
        const paint = ['teja', shade(color, [1, 0.86, 1.1][(i * 7 + j * 5 + i * j) % 3])]
        // Cada teja es medio tubo, un poco más angosto arriba para que la siguiente la monte.
        const point = (side, up, radius) => {
          const turn = Math.PI * side / sides
          return at((i + 0.5) * ancho / columns + Math.cos(turn) * radius, up, Math.sin(turn) * radius)
        }
        const [low, high] = [long * j / rows, long * (j + 1) / rows + 0.02]
        const [wide, narrow] = [0.4 * ancho / columns, (fine ? 0.3 : 0.36) * ancho / columns]
        for (let side = 0; side < sides; side++) {
          mesh.face(paint, point(side, low, wide), point(side, high, narrow), point(side + 1, high, narrow),
            point(side + 1, low, wide))
        }
      }
    }
  },
  /** Losa y barandal. Sin `vuelo` es solo el barandal, dentro del hueco. */
  balcon(mesh, part, fine) {
    const { x, y, ancho, vuelo, alto, grueso, losa } = part
    const flush = vuelo < 0.1
    const edge = flush ? 0.012 : 0.07
    // La losa queda un centímetro abajo de la puerta que sale a ella.
    const floor = y - 0.01
    const low = y - grueso
    if (!flush) {
      const slab = ['muro', losa]
      mesh.box(slab, [x, x + ancho], [low, floor], [0, vuelo])
      mesh.box(slab, [x + 0.07, x + ancho - 0.07], [low - 0.07, low], [0, vuelo - 0.07], 'FLRB')
    }
    drawIron(mesh, part, [x + edge, x + ancho - edge], [floor, y + alto], flush ? 0.03 : vuelo - edge,
      [y + 0.1, ...part.travesanos ?? [], y + alto], fine)
  },
  /** Lleva un travesaño en cada orilla y, si no dice dónde van los demás, uno cada 60 cm. */
  reja(mesh, part, fine) {
    const { x, y, ancho, alto, vuelo, travesanos } = part
    // Si llega al piso, su travesaño de abajo queda sobre él.
    const low = Math.abs(y) < 0.1 ? Math.max(0.03, y) : y
    const top = y + alto
    const count = fine ? Math.max(1, Math.round((top - low) / 0.6)) : 1
    const middle = travesanos ?? range(count - 1, i => low + (top - low) * (i + 1) / count)
    drawIron(mesh, part, [x, x + ancho], [low, top], vuelo || 0.03, [low, ...middle, top], fine)
  },
  farol(mesh, { x, y, alto, vuelo, color, luz, colgado }, fine) {
    const iron = ['metal', color]
    const tube = (paint, low, high, radius, tip) => {
      const base = [x, y + low * alto, vuelo]
      mesh.cylinder(paint, base, radius * alto, tip * alto, (high - low) * alto, 'y', fine ? 6 : 4)
    }
    tube(iron, 0, 0.09, 0.07, 0.18)
    tube(['vidrio', luz], 0.09, 0.52, 0.17, 0.26)
    tube(iron, 0.52, 0.8, 0.33, 0)
    const arm = y + 0.77 * alto
    if (colgado) mesh.cylinder(iron, [x, arm, vuelo], 0.008, 0.008, 0.83 * alto, 'y', 4)
    else mesh.box(iron, [x - 0.012, x + 0.012], [arm, arm + 0.05 * alto], [0, vuelo])
  },
  /** Cada renglón va centrado, y el conjunto se ajusta a `ancho` y `alto` sin deformar las letras. */
  letrero(mesh, { x, y, ancho, alto, texto, letra, color, vuelo }, fine) {
    if (color) mesh.box(['muro', color], [x, x + ancho], [y, y + alto], [0, vuelo])
    const lines = texto.split('\n').map(line => {
      const shapes = font.generateShapes(line, 1).map(shape => shape.extractPoints(fine ? 4 : 1))
      const xs = shapes.flatMap(({ shape }) => shape.map(point => point.x))
      return { shapes, left: Math.min(...xs), width: Math.max(...xs) - Math.min(...xs) }
    })
    const long = Math.max(...lines.map(({ width }) => width))
    // Una mayúscula mide 1, y de un renglón al siguiente hay 1.6.
    const high = 1 + 1.6 * (lines.length - 1)
    const size = Math.min(ancho * 0.9 / long, alto * (color ? 0.65 : 1) / high)
    lines.forEach(({ shapes, left, width }, i) => {
      const base = y + alto / 2 + size * (high / 2 - 1 - 1.6 * i)
      const start = x + ancho / 2 - size * (left + width / 2)
      const place = points => points.map(point => [start + size * point.x, base + size * point.y])
      for (const { shape, holes } of shapes) {
        mesh.figure(['muro', letra], place(shape), (color ? vuelo : 0) + 0.008, holes.map(place))
      }
    })
  },
  caja(mesh, { x, y, ancho, alto, vuelo, color, material }) {
    mesh.box([material, color], [x, x + ancho], [y, y + alto], [0, vuelo], 'FLRTBK')
  },
  cilindro(mesh, { x, y, radio, punta, largo, eje, color, material }, fine) {
    mesh.cylinder([material, color], [x, y, 0], radio, punta ?? radio, largo, eje, fine ? 20 : 10)
  },
  /** Con puntos [x, y] tiene grueso. Con [x, y, z] es una lámina que se ve por los dos lados: un toldo. */
  poligono(mesh, { puntos, vuelo, color, material }) {
    if (puntos[0].length === 2) return mesh.solid([material, color], puntos, 0, vuelo)
    mesh.face([material, color], ...puntos)
    mesh.face([material, color], ...[...puntos].reverse())
  },
}

/**
 * Una fachada con sus piezas. `below` es cuánto sigue el muro debajo del pie de la puerta, porque la calle
 * baja o la casa se hunde en la ladera.
 */
export function drawFront(mesh, front, width, height, below, fine) {
  const { parts, openings, wall, walls } = readParts(front, width, height, below)
  const filled = part => ({
    ...part,
    ancho: part.ancho ?? width,
    y: part.y ?? (part.tipo === 'cornisa' ? height - part.alto : height),
  })
  wall.bands = parts.filter(({ tipo }) => tipo === 'banda').map(filled)
    // La pintura que llega al piso sigue hasta donde termina el muro.
    .map(band => band.y > 0 ? band : { ...band, y: wall.y, alto: band.y + band.alto - wall.y })
  for (const opening of openings) opening.outline = outlineOf(opening, fine ? 24 : 10)
  for (const one of walls) {
    const holes = openings.filter(opening => opening.wall === one)
    mesh.moved([0, 0, one.z - one.hundido], () => drawWall(mesh, one, holes))
  }
  for (const part of parts) {
    if (part.tipo === 'banda' || (part.solo && part.solo !== (fine ? 'lod1' : 'lod0'))) continue
    mesh.part = part
    mesh.moved([0, 0, part.z], () => {
      if (isOpening(part)) drawOpening(mesh, part, fine)
      else DRAW[part.tipo](mesh, filled(part), fine)
    })
  }
  mesh.part = undefined
}
