/**
 * Calcula cuánto cielo ve cada esquina de un modelo. Un rincón ve menos que un muro abierto, y por eso es más
 * oscuro. block.mjs lo llama antes de comprimir. No necesita navegador ni paquetes.
 */

// Todo va en metros. Lo que queda más lejos que esto casi no quita luz.
const REACH = 2.5
// Una esquina toca lo que tiene al lado. Se mide un poco hacia el centro de su cara y separada de ella.
const INWARD = 0.35
const LIFT = 0.06
// Lo que mira hacia abajo no ve cielo, pero recibe la luz que rebota en la calle.
const BOUNCED = 0.4
// Un barrote no le quita cielo a nadie, y un balcón tiene cientos.
const THIN = 0.06
// La sombra es tan fina como las esquinas que la llevan. En una cara grande se vería como una mancha, así que
// se desvanece entre estos dos tamaños, en metros cuadrados.
const SMALL = 1
const LARGE = 3
// Una esquina metida dentro de otra pieza no ve casi nada, pero tampoco se ve.
const HIDDEN = 0.08

// Direcciones repartidas parejo en el medio cielo que está arriba del suelo. Van en una espiral de Fibonacci,
// como en https://doi.org/10.1007/s11004-009-9257-x
const RAYS = 96
const SKY = Array.from({ length: RAYS }, (_, i) => {
  const y = (i + 0.5) / RAYS
  const flat = Math.sqrt(1 - y * y)
  const turn = i * Math.PI * (3 - Math.sqrt(5))
  return { x: flat * Math.cos(turn), y, z: flat * Math.sin(turn) }
})

const pointAt = (values, i) => ({ x: values[3 * i], y: values[3 * i + 1], z: values[3 * i + 2] })
const minus = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z })
const add = (a, b, times = 1) => ({ x: a.x + b.x * times, y: a.y + b.y * times, z: a.z + b.z * times })
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z
const cross = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x })
const size = a => Math.hypot(a.x, a.y, a.z)

/** Las esquinas que están en el mismo lugar y miran hacia el mismo lado ven lo mismo. Se calculan una vez. */
function findSpots(positions, normals) {
  const spots = []
  const known = new Map()
  const spotOf = Array.from({ length: positions.length / 3 }, (_, i) => {
    const place = pointAt(positions, i)
    const raw = pointAt(normals, i)
    const normal = add({ x: 0, y: 0, z: 0 }, raw, 1 / (size(raw) || 1))
    const key = [place.x * 200, place.y * 200, place.z * 200, normal.x * 9, normal.y * 9, normal.z * 9]
      .map(Math.round).join()
    if (!known.has(key)) {
      const spot = { place, normal, triangles: [], sky: 1, area: 0 }
      spot.face = spot
      known.set(key, spot)
      spots.push(spot)
    }
    return known.get(key)
  })
  return { spots, spotOf }
}

/** La cara de una esquina: todo lo que está unido por triángulos y mira hacia el mismo lado. */
function faceOf(spot) {
  while (spot.face !== spot) spot = spot.face = spot.face.face
  return spot
}

function readTriangles(positions, indices, spotOf) {
  const triangles = []
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map(corner => pointAt(positions, indices[i + corner]))
    const [ab, ac] = [minus(b, a), minus(c, a)]
    const edge = Math.max(size(ab), size(ac), size(minus(c, b)))
    const middle = add(a, add(ab, ac), 1 / 3)
    const spots = [0, 1, 2].map(corner => spotOf[indices[i + corner]])
    const triangle = { a, ab, ac, edge, middle, spots, area: size(cross(ab, ac)) / 2 }
    triangles.push(triangle)
    for (const spot of spots) {
      spot.triangles.push(triangle)
      faceOf(spot).face = faceOf(spots[0])
    }
  }
  for (const { spots, area } of triangles) faceOf(spots[0]).area += area
  return triangles
}

const cellOf = ({ x, y, z }) => [x, y, z].map(value => Math.floor(value / REACH))

/** Por cada cubo de 2.5 m, los triángulos que pueden taparle el cielo a quien esté adentro. */
function sortBlockers(triangles) {
  const cells = new Map()
  for (const triangle of triangles) {
    const { a, ab, ac, edge, area } = triangle
    if (2 * area / edge < THIN) continue
    const corners = [a, add(a, ab), add(a, ac)]
    const range = pick => cellOf({
      x: pick(...corners.map(({ x }) => x)),
      y: pick(...corners.map(({ y }) => y)),
      z: pick(...corners.map(({ z }) => z)),
    })
    const [from, to] = [range(Math.min), range(Math.max)]
    // Un cubo de más por lado, porque desde el borde se alcanza a ver el siguiente.
    for (let x = from[0] - 1; x <= to[0] + 1; x++) {
      for (let y = from[1] - 1; y <= to[1] + 1; y++) {
        for (let z = from[2] - 1; z <= to[2] + 1; z++) {
          const key = `${x},${y},${z}`
          if (!cells.has(key)) cells.set(key, [])
          cells.get(key).push(triangle)
        }
      }
    }
  }
  return cells
}

/**
 * Si un rayo topa con un triángulo antes de 2.5 m. Es la prueba de Möller y Trumbore, de 1997:
 * https://doi.org/10.1080/10867651.1997.10487468
 */
function isHit(from, ray, { a, ab, ac }) {
  const across = cross(ray, ac)
  const scale = dot(ab, across)
  if (Math.abs(scale) < 1e-9) return false
  const offset = minus(from, a)
  const u = dot(offset, across) / scale
  if (u < 0 || u > 1) return false
  const other = cross(offset, ab)
  const v = dot(ray, other) / scale
  if (v < 0 || u + v > 1) return false
  const distance = dot(ac, other) / scale
  return distance > LIFT && distance < REACH
}

/** Qué parte del cielo de enfrente queda libre, de 0 a 1. */
function lookUp({ place, normal, triangles }, cells) {
  let inward = { x: 0, y: 0, z: 0 }
  for (const { middle } of triangles) inward = add(inward, minus(middle, place), 1 / triangles.length)
  const step = Math.min(INWARD / (size(inward) || 1), 0.4)
  const from = add(add(place, inward, step), normal, LIFT)
  // Lo que está lejos, detrás de la cara o más abajo no tapa nada.
  const blockers = (cells.get(cellOf(from).join()) ?? []).filter(triangle => {
    const away = minus(triangle.middle, from)
    const reach = REACH + triangle.edge
    if (dot(away, away) > reach * reach) return false
    const corners = [minus(triangle.a, from)]
    corners.push(add(corners[0], triangle.ab), add(corners[0], triangle.ac))
    return corners.some(corner => corner.y > 0.01) && corners.some(corner => dot(corner, normal) > 0.01)
  })
  let open = 0
  let all = 0
  for (const ray of SKY) {
    const share = dot(ray, normal)
    if (share <= 0) continue
    all += share
    if (!blockers.some(triangle => isHit(from, ray, triangle))) open += share
  }
  return all ? open / all : BOUNCED
}

/**
 * Regresa un byte por esquina, para el cuarto byte de COLOR_0: 255 ve todo su cielo y 0 no ve nada.
 * `positions` va en metros, con +Y arriba y el suelo en 0. `indices` dice qué esquinas forman cada triángulo.
 */
export function skyShare(positions, normals, indices) {
  const { spots, spotOf } = findSpots(positions, normals)
  const cells = sortBlockers(readTriangles(positions, indices, spotOf))
  for (const spot of spots) {
    spot.weight = Math.min(1, Math.max(0, (LARGE - faceOf(spot).area) / (LARGE - SMALL)))
    if (spot.weight && spot.triangles.length) spot.sky = lookUp(spot, cells)
  }
  for (const spot of spots) {
    // Una esquina escondida toma el valor de sus vecinas, o le quitaría luz a toda la cara.
    const near = spot.triangles.flatMap(({ spots }) => spots).filter(({ sky }) => sky >= HIDDEN)
    const hidden = spot.sky < HIDDEN && near.length
    const sky = hidden ? near.reduce((sum, { sky }) => sum + sky, 0) / near.length : spot.sky
    spot.share = Math.round(255 * (1 - spot.weight * (1 - sky)))
  }
  return Uint8Array.from(spotOf, ({ share }) => share)
}
