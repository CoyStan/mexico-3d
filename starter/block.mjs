/**
 * Hace los dos modelos de una manzana y su manifest.json, a partir de manzana.json. Lo llama block.py.
 *
 *   node starter/block.mjs work/acapulco/manzanas/1200100012844022
 *
 * Toda la manzana es una sola malla con un solo material, para que se dibuje de una vez. Cada casa se apoya
 * en su lugar más bajo, porque un modelo no puede llevar nada debajo de su base.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Document, Logger, NodeIO } from '@gltf-transform/core'
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions'
import { quantize, reorder, weld } from '@gltf-transform/functions'
import { MeshoptEncoder } from 'meshoptimizer'
import { skyShare } from './bake.mjs'
import { drawFront, MATERIALS, Mesh, range, shade } from './facade.mjs'
import { findFlicker } from './flicker.mjs'

// lod0.glb tiene que pesar menos de 300,000 bytes, según el estándar de monumentos.
const LIGHT = 300_000
// Qué tan adentro del muro quedan las puertas y ventanas generadas.
const DEEP = 0.2
const WOOD = '#5d3c25'
const GLASS = '#27323a'
const IRON = ['metal', '#26282b']
const LEAF = {
  puerta: ['madera', WOOD],
  porton: ['madera', WOOD],
  cortina: ['cortina', '#a9adae'],
  hueco: ['muro', '#414243'],
  ventana: ['vidrio', GLASS],
  balcon: ['vidrio', GLASS],
  escaparate: ['vidrio', GLASS],
  banda: ['vidrio', GLASS],
}
const PLASTIC = ['plastico', '#2b2d30']
const CONCRETE = ['muro', '#b5afa5']
// ---- Fachadas generadas. `detail` dice qué lleva el modelo.

/** Lo que va dentro de un hueco: vidrios, tableros o láminas. */
function fillOpening(mesh, kind, [left, low, right, high], detail) {
  const [material, color] = LEAF[kind]
  mesh.panel(LEAF[kind], left, low, right, high, -DEEP)
  const line = (x0, y0, x1, y1, paint = ['madera', WOOD]) => mesh.panel(paint, x0, y0, x1, y1, 0.03 - DEEP)
  const [width, tall] = [right - left, high - low]
  if (kind === 'banda') {
    const joint = ['metal', '#a9adae']
    if (!detail.fine) return
    for (let x = left + 1.5; x < right - 0.5; x += 1.5) line(x - 0.03, low, x + 0.03, high, joint)
  } else if (material === 'vidrio') {
    const panes = Math.max(1, Math.round(width / 0.7))
    for (let i = 1; i < panes && detail.mullions; i++) {
      const x = left + width * i / panes
      line(x - 0.03, low, x + 0.03, high)
    }
    if (!detail.fine) return
    line(left, low, right, low + 0.06)
    line(left, high - 0.06, right, high)
    line(left, low, left + 0.06, high)
    line(right - 0.06, low, right, high)
    if (tall > 1.8) line(left, low + tall * 0.74, right, low + tall * 0.74 + 0.05)
  } else if (detail.fine && kind === 'cortina') {
    const joint = [material, shade(color, 0.72)]
    for (let y = low + 0.3; y < high - 0.1; y += 0.3) line(left, y, right, y + 0.03, joint)
  } else if (detail.fine && kind === 'porton') {
    const joint = [material, shade(color, 0.6)]
    for (let x = left + 0.3; x < right - 0.1; x += 0.3) line(x, low, x + 0.025, high, joint)
  } else if (detail.fine && kind === 'puerta') {
    const middle = (left + right) / 2
    line(middle - 0.012, low, middle + 0.012, high, [material, shade(color, 0.55)])
    for (const [x0, x1] of [[left + 0.1, middle - 0.08], [middle + 0.08, right - 0.1]]) {
      for (const [from, to] of [[0.12, 0.42], [0.5, 0.9]]) {
        line(x0, low + tall * from, x1, low + tall * to, [material, shade(color, 1.18)])
      }
    }
  }
}

function drawBalcony(mesh, [left, low, right], trim, { fine, bars }) {
  const [x0, x1, top, out] = [left - 0.28, right + 0.28, low + 0.98, 0.62]
  mesh.box(['piedra', trim], [x0, x1], [low - 0.16, low - 0.02], [0, out])
  mesh.box(IRON, [x0, x1], [top, top + 0.04], [out - 0.06, out - 0.02])
  for (const x of [x0 + 0.02, x1 - 0.02]) mesh.box(IRON, [x - 0.02, x + 0.02], [top, top], [0.02, out], 'T')
  const count = Math.round((x1 - x0) / (fine ? 0.12 : bars ? 0.3 : 9))
  for (let i = 0; i <= count; i++) {
    const x = x0 + (x1 - x0) * i / Math.max(1, count)
    mesh.panel(IRON, x - 0.011, low - 0.02, x + 0.011, top, out - 0.03)
  }
  if (!fine) return
  for (let z = 0.1; z < out - 0.05; z += 0.13) {
    mesh.box(IRON, [x0, x1], [low - 0.02, top], [z - 0.011, z + 0.011], 'LR')
  }
}

/** El color de abajo del muro. Sigue la inclinación de la calle y se interrumpe en puertas y negocios. */
function drawBase(mesh, front, holes, bottom, fine) {
  const { de: start, a: end, guardapolvo: [atStart, atEnd] } = front
  const paint = ['muro', shade(front.muro, 0.66)]
  const heightAt = x => atStart + (atEnd - atStart) * (x - start) / (end - start)
  const strip = (x0, x1, limit = Infinity) => {
    const [y0, y1] = [x0, x1].map(x => Math.min(limit, heightAt(x)))
    if (x1 - x0 < 0.05 || Math.min(y0, y1) < bottom + 0.05) return
    mesh.face(paint, [x0, bottom, 0.02], [x1, bottom, 0.02], [x1, y1, 0.02], [x0, y0, 0.02])
    if (fine && limit === Infinity) mesh.face(paint, [x0, y0, 0.02], [x1, y1, 0.02], [x1, y1, 0], [x0, y0, 0])
  }
  let x = start
  for (const [left, low, right] of [...holes].sort((a, b) => a[0] - b[0])) {
    if (low > Math.max(heightAt(left), heightAt(right))) continue
    strip(x, left)
    // Debajo de una ventana sigue, hasta donde empieza.
    strip(Math.max(x, left), right, low)
    x = Math.max(x, right)
  }
  strip(x, end)
}

/** Una fachada generada, de `bottom` a `top`. */
function drawGenerated(mesh, front, bottom, top, detail) {
  const { de: start, a: end, muro } = front
  const trim = front.marco ? '#efe9dc' : shade(muro, 0.82)
  const holes = []
  const outlines = []
  for (const [kind, middle, y, width, tall, extra] of front.vanos) {
    const left = Math.max(start + 0.06, start + middle - width / 2)
    const right = Math.min(end - 0.06, start + middle + width / 2)
    const low = Math.max(bottom + 0.02, y)
    const high = Math.min(top - 0.25, y + tall)
    if (right - left < 0.3 || high - low < 0.3) continue
    // De lejos, una ventana en un muro de atrás no necesita estar hundida.
    if (!detail.fine && !(front.calle && detail.depth)) {
      mesh.panel(LEAF[kind], left, low, right, high, 0.03)
      continue
    }
    const hole = [left, low, right, high]
    const corners = [[left, low], [right, low], [right, high], [left, high]]
    const sill = kind === 'ventana' && front.calle && [left - 0.1, low - 0.09, right + 0.1]
    // El guardapolvo termina debajo de la repisa. A la misma altura, los dos parpadearían.
    holes.push(sill || hole)
    outlines.push(corners)
    corners.forEach((a, i) => {
      const b = corners[(i + 1) % 4]
      mesh.face(['muro', shade(muro, 0.9)], [...a, 0], [...b, 0], [...b, -DEEP], [...a, -DEEP])
    })
    fillOpening(mesh, kind, hole, detail)
    const piece = (x0, y0, x1, y1, out) => detail.fine
      ? mesh.box(['piedra', trim], [x0, x1], [y0, y1], [0, out])
      : mesh.panel(['piedra', trim], x0, y0, x1, y1, 0.03)
    if (front.marco && detail.frames && kind !== 'cortina' && kind !== 'banda') {
      piece(left - 0.14, low, left, high, 0.035)
      piece(right, low, right + 0.14, high, 0.035)
      piece(left - 0.14, high, right + 0.14, high + 0.18, 0.035)
    }
    if (sill) piece(...sill, low, 0.07)
    if (kind === 'balcon') drawBalcony(mesh, hole, trim, detail)
    if (extra === 'reja' && detail.fine) {
      const count = Math.max(3, Math.round((right - left) / 0.13))
      for (let i = 0; i <= count; i++) {
        const x = left + (right - left) * i / count
        mesh.panel(IRON, x - 0.009, low - 0.04, x + 0.009, high + 0.04, 0.06)
      }
      for (const rail of [low + 0.15, high - 0.15]) {
        mesh.box(IRON, [left - 0.03, right + 0.03], [rail - 0.012, rail + 0.012], [0, 0.065], 'FTB')
      }
    }
  }
  mesh.figure(['muro', muro], [[start, bottom], [end, bottom], [end, top], [start, top]], 0, outlines)
  if (front.guardapolvo) drawBase(mesh, front, holes, bottom, detail.fine)
  if (front.cornisa) {
    // Un poco más corta que el muro, para que su punta no quede en el plano del muro de la vuelta.
    const across = [start + 0.01, end - 0.01]
    mesh.box(['piedra', trim], across, [top - 0.34, top - 0.2], [0, 0.16])
    if (detail.fine) mesh.box(['piedra', trim], across, [top - 0.2, top - 0.1], [0, 0.24])
  }
}

// ---- Azoteas

/** Mueve cada lado de un contorno hacia adentro de la casa. No regresa nada si la figura es muy angosta. */
function inset(ring, distance) {
  const inward = (a, b) => {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1])
    return [(a[1] - b[1]) / length, (b[0] - a[0]) / length]
  }
  const moved = ring.map((point, i) => {
    const [a, b] = [inward(ring.at(i - 1), point), inward(point, ring[(i + 1) % ring.length])]
    const size = 1 + a[0] * b[0] + a[1] * b[1]
    return size < 0.3 ? null : [0, 1].map(k => point[k] + (a[k] + b[k]) * distance / size)
  })
  if (moved.includes(null)) return
  // Un lado que ahora corre al revés dice que la casa era más angosta que sus pretiles.
  const flipped = moved.some((point, i) => {
    const j = (i + 1) % ring.length
    return [0, 1].reduce((sum, k) => sum + (moved[j][k] - point[k]) * (ring[j][k] - ring[i][k]), 0) <= 0
  })
  return flipped ? undefined : moved
}

/** Los lugares de una azotea, del más lejano de sus orillas al más cercano, con esa distancia. */
function roofSpots(rings) {
  const edges = rings.flatMap(ring => ring.map((a, i) => [a, ring[(i + 1) % ring.length]]))
  const inside = ([x, y]) => edges.filter(([a, b]) => (a[1] > y) !== (b[1] > y)
    && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]).length % 2 === 1
  const distance = ([x, y]) => Math.min(...edges.map(([a, b]) => {
    const [u, v] = [b[0] - a[0], b[1] - a[1]]
    const share = Math.max(0, Math.min(1, ((x - a[0]) * u + (y - a[1]) * v) / (u * u + v * v || 1)))
    return Math.hypot(x - a[0] - share * u, y - a[1] - share * v)
  }))
  const [xs, ys] = [0, 1].map(k => rings[0].map(point => point[k]))
  const at = (values, i) => Math.min(...values) + (Math.max(...values) - Math.min(...values)) * i / 12
  return range(121, i => [at(xs, i % 11 + 1), at(ys, Math.floor(i / 11) + 1)]).filter(inside)
    .map(point => ({ point, room: distance(point) })).sort((a, b) => b.room - a.room)
}

function drawRoof(mesh, house, { fine, parapets }) {
  const { h: top, muro, azotea } = house
  const rings = [house.planta, ...house.patios ?? []]
  const inner = rings.map(ring => inset(ring, 0.18))
  const narrow = inner.includes(undefined)
  const flat = narrow || !parapets
  // Los tinacos quedan a la misma altura aunque la versión ligera no lleve pretiles.
  const base = narrow ? top : top - Math.min(0.55, top * 0.1)
  const floor = flat ? top : base
  const edges = flat ? rings : inner
  mesh.figure(['azotea', azotea], edges[0], floor, edges.slice(1))
  if (!flat) {
    rings.forEach((ring, k) => ring.forEach((a, i) => {
      const j = (i + 1) % ring.length
      const [b, c, d] = [ring[j], inner[k][j], inner[k][i]]
      mesh.face(['muro', shade(muro, 0.96)], [...a, top], [...b, top], [...c, top], [...d, top])
      mesh.face(['muro', shade(muro, 0.85)], [...d, top], [...c, top], [...c, floor], [...d, floor])
    }))
  }
  // Un cuarto de servicio y tinacos, lejos de las orillas y sin encimarse.
  const taken = []
  const spots = roofSpots(edges)
  const place = radius => {
    const spot = spots.find(({ point, room }) => room > radius + 0.1
      && taken.every(([other, size]) => Math.hypot(point[0] - other[0], point[1] - other[1]) > radius + size))
    if (spot) taken.push([spot.point, radius])
    return spot?.point
  }
  const block = (paint, [x, y], width, depth, height) => (
    mesh.box(paint, [x - width / 2, x + width / 2], [y - depth / 2, y + depth / 2], [base, base + height]))
  const tank = ([x, y], height) => {
    const sides = fine ? 10 : 6
    mesh.cylinder(PLASTIC, [x, y, base + height], 0.55, 0.55, 1.2, 'z', sides)
    mesh.cylinder(PLASTIC, [x, y, base + height + 1.2], 0.55, 0, 0.2, 'z', sides)
  }
  let tanks = house.tinacos ?? 0
  const room = house.cuarto && place(1.9)
  if (room) {
    block(['muro', shade(muro, 0.98)], room, 2.6, 2.4, 2.3)
    if (tanks) tank(room, 2.3)
    tanks--
  }
  for (; tanks > 0; tanks--) {
    const spot = place(0.9)
    if (!spot) return
    block(CONCRETE, spot, 1.1, 1.1, 0.9)
    tank(spot, 0.9)
  }
}

// ---- La manzana

function drawHouse(mesh, house, detail) {
  const { h: top, pie: sunk = 0, frentes } = house
  const rings = [house.planta, ...house.patios ?? []]
  rings.forEach((ring, patio) => ring.forEach((a, side) => {
    const b = ring[(side + 1) % ring.length]
    const fronts = frentes.filter(front => (front.patio ?? 0) === patio && front.lado === side
      && (front.calle || front.partes || detail.yards))
    const length = Math.hypot(b[0] - a[0], b[1] - a[1])
    const [east, north] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length]
    // Del muro a la manzana: a lo largo, hacia arriba y hacia la calle.
    mesh.place = ([x, y, z]) => (
      [a[0] + east * x + north * z, Math.max(0, y + sunk), -(a[1] + north * x - east * z)])
    let done = 0
    const plain = until => {
      if (until - done > 0.01) mesh.panel(['muro', shade(house.muro, 0.93)], done, -sunk, until, top, 0)
    }
    for (const front of fronts.sort((one, other) => one.de - other.de)) {
      plain(front.de)
      if (front.partes) {
        // Una fachada de verdad se mide desde el pie de su puerta.
        const { de: x, suelo: y = 0 } = front
        mesh.moved([x, y, 0], () => drawFront(mesh, front, front.a - x, top - y, y + sunk, detail.fine))
      } else drawGenerated(mesh, front, -sunk, top, detail)
      done = front.a
    }
    plain(length)
  }))
  mesh.place = ([x, y, z]) => [x, z + sunk, -y]
  drawRoof(mesh, house, detail)
}

async function buildModel(block, detail) {
  const mesh = new Mesh()
  const flicker = []
  block.edificios.forEach((house, i) => {
    mesh.house = i
    try {
      drawHouse(mesh, house, detail)
    } catch (error) {
      // Los errores de una fachada ya dicen qué corregir. De los demás conviene ver todo.
      if (error.constructor !== Error) throw error
      console.error(`Casa ${house.casa}:\n${error.message}`)
      process.exit(1)
    }
    if (!house.frentes.some(({ partes }) => partes)) return
    flicker.push(...findFlicker(mesh, i).map(pair => `Casa ${house.casa}, ${pair}`))
  })
  const positions = new Float32Array(mesh.positions)
  const normals = new Float32Array(mesh.normals)
  const corners = Uint32Array.from({ length: positions.length / 3 }, (_, i) => i)
  skyShare(positions, normals, corners).forEach((sky, i) => { mesh.colors[4 * i + 3] = sky })
  const model = new Document().setLogger(new Logger(Logger.Verbosity.WARN))
  const buffer = model.createBuffer()
  const fronts = block.edificios.flatMap(({ frentes }) => frentes)
  const credits = fronts.filter(({ fuente }) => fuente !== 'generado')
    .map(({ foto, fuente }) => [foto, fuente].filter(Boolean).join(', '))
  model.getRoot().getAsset().copyright = [...new Set([
    `${block.autor}, CC BY 4.0`,
    'Datos de © OpenStreetMap contributors, Overture Maps, INEGI y Google Open Buildings',
    ...credits,
  ])].join('. ')
  const put = (type, array, normalized = false) => (
    model.createAccessor().setType(type).setArray(array).setNormalized(normalized).setBuffer(buffer))
  const Numbers = block.edificios.length > 256 ? Uint16Array : Uint8Array
  const primitive = model.createPrimitive()
    .setMaterial(model.createMaterial('manzana').setRoughnessFactor(0.9).setMetallicFactor(0))
    .setAttribute('POSITION', put('VEC3', positions))
    .setAttribute('NORMAL', put('VEC3', normals))
    .setAttribute('COLOR_0', put('VEC4', new Uint8Array(mesh.colors), true))
    .setAttribute('_PANEL', put('SCALAR', new Uint8Array(mesh.panels)))
    .setAttribute('_FEATURE_ID_0', put('SCALAR', new Numbers(mesh.houses)))
  // blocks.js apoya cada casa en su punto.
  const anchors = block.edificios.map(({ ancla: [x, y] }) => [x, -y])
  // El punto más alto puede ser un tinaco de otra casa o incluir el desnivel del terreno.
  let peak = 1
  for (let i = 4; i < positions.length; i += 3) if (positions[i] > positions[peak]) peak = i
  const house = block.edificios[mesh.houses[(peak - 1) / 3]]
  const node = model.createNode(block.manzana).setExtras({
    anchors, blockLook: 1, modelHeight: { building: house.id, wall: house.h, source: house.h_fuente },
  })
    .setMesh(model.createMesh(block.manzana).addPrimitive(primitive))
  model.createScene().addChild(node)
  await model.transform(
    weld(),
    reorder({ encoder: MeshoptEncoder, target: 'size' }),
    quantize({ pattern: /^(POSITION|NORMAL)$/, quantizePosition: 16, quantizeNormal: 8 }),
  )
  model.createExtension(EXTMeshoptCompression).setRequired(true)
    .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER })
  return {
    flicker,
    bytes: await io.writeBinary(model),
    triangles: mesh.positions.length / 9,
    height: positions[peak],
  }
}

const [folder] = process.argv.slice(2)
const block = JSON.parse(readFileSync(join(folder, 'manzana.json'), 'utf8'))
await MeshoptEncoder.ready
const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization])
  .registerDependencies({ 'meshopt.encoder': MeshoptEncoder })
// Lo que pierde la versión ligera de una manzana muy grande, en este orden: barrotes, divisiones de ventana,
// marcos, pretiles, el fondo de los huecos y las ventanas de atrás.
const lighter = ['bars', 'mullions', 'frames', 'parapets', 'depth', 'yards']
const full = await buildModel(block, { fine: true, ...Object.fromEntries(lighter.map(name => [name, true])) })
let light
for (let less = 0; less <= lighter.length; less++) {
  const detail = Object.fromEntries(lighter.map((name, i) => [name, i >= less]))
  light = await buildModel(block, { fine: false, ...detail })
  // Una manzana sin adornos también tiene que ser más ligera que su versión detallada.
  if (light.bytes.length < Math.min(LIGHT, full.bytes.length) && light.triangles < full.triangles) break
}
if (light.bytes.length >= full.bytes.length || light.triangles >= full.triangles) {
  throw new Error('lod0.glb debe tener menos bytes y triángulos que lod1.glb. Reserva detalles para lod1 con "solo".')
}
if (light.bytes.length >= LIGHT) {
  console.warn(`lod0.glb pesa ${light.bytes.length} bytes y tiene que quedar abajo de ${LIGHT}. `
    + 'Ponles "solo": "lod1" a las piezas chicas de las fachadas')
}
const flicker = [...new Set([...full.flicker, ...light.flicker])]
if (flicker.length) {
  console.warn('Estas piezas quedan en el mismo plano y van a parpadear. Sepáralas al menos 1 cm: con z o '
    + 'vuelo lo de enfrente, con y o alto lo de arriba y abajo, y con x o ancho lo de los lados.')
  for (const pair of flicker.slice(0, 10)) console.warn(`  ${pair}`)
  if (flicker.length > 10) console.warn(`  y ${flicker.length - 10} pares más`)
}
writeFileSync(join(folder, 'lod0.glb'), light.bytes)
writeFileSync(join(folder, 'lod1.glb'), full.bytes)
writeFileSync(join(folder, 'manifest.json'), JSON.stringify({
  version: 1,
  id: block.manzana.toLowerCase(),
  name: `Manzana ${block.manzana}`,
  city_id: block.ciudad,
  center: block.centro,
  height_m: Math.round(full.height * 100) / 100,
  height_source: 'https://github.com/CoyStan/mexico-3d/blob/main/starter/README.md#altura-del-modelo',
  author: block.autor,
  license: 'CC-BY-4.0',
  units: 'm',
  up: 'Y',
  base_y: 0,
  lod0: 'lod0.glb',
  lod1: 'lod1.glb',
  attributes: ['NORMAL', '_PANEL'],
  panels: { ...MATERIALS },
}, null, 2) + '\n')
const size = ({ bytes, triangles }) => `${Math.round(bytes.length / 1000)} KB y ${triangles} triángulos`
console.log(`lod0.glb: ${size(light)}. lod1.glb: ${size(full)}`)
