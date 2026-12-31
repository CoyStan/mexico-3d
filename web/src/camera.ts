import { CLOSEST, NATIONAL, WHOLE } from './view'

/** Lo que se ve: el centro y cuántos grados caben a lo ancho. */
interface View { x: number, y: number, span: number }
export type Camera = ReturnType<typeof createCamera>

const clamp = (min: number, value: number, max: number) => Math.min(max, Math.max(min, value))
export const lessMotion = matchMedia('(prefers-reduced-motion: reduce)')
let gsap: typeof import('gsap/gsap-core').gsap | undefined
/** GSAP llega cuando alguien se acerca al mapa, no al abrir la página. */
export async function loadMotion() {
  gsap ??= (await import('gsap/gsap-core')).gsap
}

/** Sabe qué parte del mapa se ve y la mueve. Cada cambio llama a draw, una vez por cuadro. */
export function createCamera(draw: (moving: boolean) => void) {
  // 1 × 1 hasta que se mida el mapa.
  const size = { width: 1, height: 1 }
  const view: View = { x: NATIONAL.x, y: NATIONAL.y, span: NATIONAL.width }
  /** A dónde va la vista. Si está quieta, es ella misma. */
  let goal = view
  let zooming = false
  let tween: { kill(): void } | undefined
  let flight = 0
  let frame = 0
  let moving = false

  const narrowest = () => size.width / CLOSEST
  const widest = () => Math.max(NATIONAL.width, NATIONAL.height * size.width / size.height)
  const national = (): View => ({ x: NATIONAL.x, y: NATIONAL.y, span: widest() })
  /** La misma vista, sin pasarse de los zooms permitidos ni de las orillas de la imagen. */
  function within({ x, y, span }: View): View {
    span = clamp(narrowest(), span, widest())
    const halfWidth = span / 2
    const halfHeight = halfWidth * size.height / size.width
    return {
      x: clamp(WHOLE.west + halfWidth, x, WHOLE.east - halfWidth),
      y: clamp(WHOLE.south + halfHeight, y, WHOLE.north - halfHeight),
      span,
    }
  }
  /** La vista de ahora, recorrida unos píxeles. */
  function shifted(right: number, down: number): View {
    const degrees = view.span / size.width
    return { x: view.x - right * degrees, y: view.y + down * degrees, span: view.span }
  }
  /** La vista de ahora con otro zoom, sin que se mueva lo que está en el píxel (x, y). */
  function zoomed(span: number, x = size.width / 2, y = size.height / 2): View {
    span = clamp(narrowest(), span, widest())
    const change = (view.span - span) / size.width
    return { x: view.x + (x - size.width / 2) * change, y: view.y - (y - size.height / 2) * change, span }
  }

  /** De qué ancho parte un zoom: los pasos seguidos se suman; en cualquier otro vuelo cuenta lo que se ve. */
  const base = () => (zooming ? goal : view).span

  function redraw() {
    frame ||= requestAnimationFrame(() => {
      frame = 0
      draw(moving)
    })
  }
  function rest() {
    moving = false
    redraw()
  }
  function stop() {
    flight++
    tween?.kill()
    goal = view
    zooming = false
  }
  function move(next: View) {
    stop()
    Object.assign(view, within(next))
    moving = true
    redraw()
  }
  /**
   * Vuela a otra vista. Como x, y y span avanzan juntos, el punto que ambas vistas tienen
   * en el mismo lugar no se mueve en todo el camino: así se acerca hacia el cursor.
   */
  async function fly(target: View, duration: number, ease = 'power2.out') {
    stop()
    goal = within(target)
    if (!gsap && !lessMotion.matches) {
      const mine = flight
      await loadMotion().catch(() => {})
      // Mientras llegaba GSAP, alguien pudo mover el mapa a otro lado.
      if (mine !== flight) return
    }
    const arrive = () => {
      Object.assign(view, goal)
      goal = view
      rest()
    }
    if (!gsap || lessMotion.matches) return arrive()
    moving = true
    tween = gsap.to(view, { ...goal, duration, ease, lazy: false, onUpdate: draw, onUpdateParams: [true], onComplete: arrive })
  }

  return {
    size, national, redraw, rest, stop, fly,
    isNational: () => view.x === NATIONAL.x && view.y === NATIONAL.y && view.span === widest(),
    isClosest: () => view.span <= narrowest(),
    isWidest: () => view.span >= widest(),
    /** Píxeles por grado. */
    scale: () => size.width / view.span,
    /** En qué píxel queda un punto del mapa. */
    project: ({ x, y }: { x: number, y: number }) => ({
      x: size.width / 2 + (x - view.x) * size.width / view.span,
      y: size.height / 2 - (y - view.y) * size.width / view.span,
    }),
    /** Cuántos kilómetros miden esos píxeles a la mitad del mapa. */
    kilometers(pixels: number) {
      const radians = Math.PI / 180
      const latitude = Math.PI / 2 - 2 * Math.atan(Math.exp(-view.y * radians))
      return 2 * 6371 * Math.asin(Math.cos(latitude) * Math.sin(pixels * view.span / size.width * radians / 2))
    },
    pan: (right: number, down: number) => move(shifted(right, down)),
    pinch: (ratio: number, x?: number, y?: number) => move(zoomed(base() / ratio, x, y)),
    glide: (right: number, down: number, duration: number) => fly(shifted(right, down), duration),
    zoom(levels: number, duration: number, x?: number, y?: number) {
      // Al alejarse, con la misma curva el mapa daría un salto al principio.
      fly(zoomed(base() / 2 ** levels, x, y), duration, levels > 0 ? 'power2.out' : 'sine.out')
      zooming = true
    },
    /** Si se veía la vista nacional, se sigue viendo. Si no, se conservan el centro y el zoom. */
    resize(width: number, height: number) {
      const wasNational = goal.span === widest()
      const { x, y } = goal
      const span = goal.span * width / size.width
      stop()
      moving = false
      size.width = width
      size.height = height
      Object.assign(view, wasNational ? national() : within({ x, y, span }))
    },
  }
}
