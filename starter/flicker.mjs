/**
 * Busca las piezas de una fachada que van a parpadear: dos caras de distinto color en el mismo plano. Al moverse
 * la cámara se ve a veces una y a veces la otra. En una imagen fija no se nota.
 */
import {
  Box3, BufferGeometry, DoubleSide, Line3, Mesh, MeshBasicMaterial, Plane, Raycaster, Triangle, Vector3,
} from 'three'

// A menos de 5 mm, dos caras pueden quedar en el mismo plano, porque al comprimir el modelo se mueven un poco.
const NEAR = 0.005

/** Quita de una figura lo que queda detrás de un plano. */
const cut = (shape, plane) => shape.flatMap((from, i) => {
  const crossing = plane.intersectLine(new Line3(from, shape[(i + 1) % shape.length]), new Vector3())
  return [plane.distanceToPoint(from) > 0 && from, crossing].filter(Boolean)
})

/** Los pares de piezas de una casa a los que les pasa, empezando por el que más se nota. */
export function findFlicker({ positions, colors, houses, parts }, house) {
  const faces = parts.flatMap((part, i) => {
    if (houses[3 * i] !== house) return []
    const corners = [0, 3, 6].map(k => new Vector3().fromArray(positions, 9 * i + k))
    const plane = new Plane().setFromCoplanarPoints(...corners)
    const box = new Box3().setFromPoints(corners).expandByScalar(NEAR / 2)
    // Las orillas van 4 mm hacia adentro. Así no cuenta lo que mide menos de 8 mm de ancho.
    const edges = corners.map((a, k) => {
      const inward = plane.normal.clone().cross(corners[(k + 1) % 3].clone().sub(a)).normalize()
      return new Plane(inward, -inward.dot(a) - 0.004)
    })
    // La raíz acerca la luz de un color a lo que ve el ojo.
    const paint = colors.slice(12 * i, 12 * i + 3).map(Math.sqrt)
    return [{ part, corners, plane, box, edges, paint }]
  })
  const surface = new Mesh(new BufferGeometry().setFromPoints(faces.flatMap(({ corners }) => corners)),
    new MeshBasicMaterial({ side: DoubleSide }))
  const pairs = {}
  const compare = (a, b) => {
    if (a.part === b.part || !a.box.intersectsBox(b.box)) return
    if (a.paint.every((value, k) => Math.abs(value - b.paint[k]) < 0.8)) return
    const shape = [...a.edges, ...b.edges].reduce(cut, a.corners)
    const middle = shape.reduce((sum, point) => sum.addScaledVector(point, 1 / shape.length), new Vector3())
    if (!shape.length || Math.abs(b.plane.distanceToPoint(middle)) > NEAR) return
    // Nadie ve por abajo lo que está a menos de 1.5 m de la banqueta.
    const { normal } = a.plane
    if (normal.y < -0.9 && middle.y < (a.part ?? b.part).foot + 1.5) return
    // Si lo primero que hay enfrente es un muro visto por detrás, la cara está adentro de la casa.
    const [hit] = new Raycaster(middle, normal, 2 * NEAR).intersectObject(surface)
    if (hit?.face.normal.dot(normal) > 0) return
    const names = [a, b].map(({ part }) => part?.name ?? 'el muro').sort().join(' y ')
    pairs[names] = shape.reduce((sum, point, i) => (
      sum + new Triangle(middle, point, shape[(i + 1) % shape.length]).getArea()), pairs[names] ?? 0)
  }
  // Solo se comparan las que miran hacia el mismo lado.
  const sides = Object.groupBy(faces, ({ plane }) => plane.normal.toArray().map(value => Math.round(value * 40)))
  for (const side of Object.values(sides)) {
    side.forEach((a, i) => {
      for (let j = i + 1; j < side.length; j++) compare(a, side[j])
    })
  }
  return Object.keys(pairs).sort((a, b) => pairs[b] - pairs[a])
}
