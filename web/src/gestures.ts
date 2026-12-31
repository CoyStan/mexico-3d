import { lessMotion, type Camera } from './camera'

interface Point { x: number, y: number }
/** Lo que manda un paso de rueda en una Mac. */
const NOTCH = 4.000244140625

/** Arrastrar, lanzar, pellizcar, rueda, doble clic y teclado. Los tiempos y las distancias son los de MapLibre. */
export function listenGestures(map: HTMLElement, camera: Camera) {
  const fingers = new Map<number, Point>()
  let corner: Point = { x: 0, y: 0 }
  let grip = { x: 0, y: 0, spread: 0 }
  /** Por dónde pasó el dedo, para saber con qué impulso suelta el mapa. */
  let trail: (Point & { time: number })[] = []
  let dragged = false
  let tap = { x: 0, y: 0, time: -Infinity }
  let doubleTap = false

  const locate = () => {
    const box = map.getBoundingClientRect()
    corner = { x: box.left, y: box.top }
  }
  const at = (event: MouseEvent): Point => ({ x: event.clientX - corner.x, y: event.clientY - corner.y })
  const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
  /** El punto medio entre los dedos y qué tan separados están. Con uno solo, es ese dedo. */
  const hold = () => {
    const [a, b = a] = [...fingers.values()]
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, spread: Math.max(1, distance(a, b)) }
  }

  map.addEventListener('pointerdown', event => {
    if (event.button) return
    camera.stop()
    if (!fingers.size) {
      locate()
      dragged = false
      doubleTap = event.timeStamp - tap.time < 500 && distance(at(event), tap) < 30
    }
    fingers.set(event.pointerId, at(event))
    grip = hold()
    trail = []
  })
  map.addEventListener('pointermove', event => {
    if (!fingers.has(event.pointerId)) return
    // El botón se soltó fuera de la ventana y nadie avisó.
    if (!event.buttons) return release(event)
    fingers.set(event.pointerId, at(event))
    const next = hold()
    if (!dragged && fingers.size === 1) {
      const mouse = event.pointerType === 'mouse'
      // Un dedo tiembla al tocar: hasta 10 px sigue siendo un toque. De ahí, el arrastre empieza sin dar un salto.
      if (distance(next, grip) < (mouse ? 3 : 10)) return
      if (!mouse) grip = next
    }
    dragged = true
    map.setPointerCapture(event.pointerId)
    // Tocar dos veces y deslizar también acerca, con un solo dedo.
    if (doubleTap && event.pointerType === 'touch') camera.pinch(2 ** ((next.y - grip.y) / 128))
    else {
      trail.push({ x: grip.x, y: grip.y, time: event.timeStamp })
      camera.pan(next.x - grip.x, next.y - grip.y)
      if (fingers.size > 1) camera.pinch(next.spread / grip.spread, next.x, next.y)
    }
    grip = next
  })
  function release(event: PointerEvent) {
    if (!fingers.delete(event.pointerId)) return
    if (fingers.size) {
      grip = hold()
      trail = []
      return
    }
    const point = at(event)
    if (dragged) return toss(event.timeStamp)
    camera.rest()
    if (doubleTap) camera.zoom(1, .3, point.x, point.y)
    tap = { ...point, time: doubleTap ? -Infinity : event.timeStamp }
  }
  /** El mapa sigue un poco con el impulso que llevaba el dedo. */
  function toss(now: number) {
    const first = trail.find(point => now - point.time < 160)
    const last = trail[trail.length - 1]
    const length = first ? distance(grip, first) : 0
    if (!first || first === last || !length || lessMotion.matches) return camera.rest()
    const speed = Math.min(1400, 300 * length / (last.time - first.time))
    const duration = speed / 750
    const reach = speed * duration / 2 / length
    camera.glide((grip.x - first.x) * reach, (grip.y - first.y) * reach, duration)
  }
  map.addEventListener('pointerup', release)
  map.addEventListener('pointercancel', release)
  // Soltar el arrastre sobre un marcador no cuenta como clic.
  map.addEventListener('click', event => {
    if (dragged && event.detail) event.stopImmediatePropagation()
  }, { capture: true })

  let rolled = -Infinity
  let device: 'wheel' | 'trackpad' | undefined
  let settle = 0
  map.addEventListener('wheel', event => {
    event.preventDefault()
    const delta = event.deltaMode ? event.deltaY * 40 : event.deltaY
    if (!delta) return
    const size = Math.abs(delta)
    const pause = event.timeStamp - rolled
    rolled = event.timeStamp
    if (pause > 400) locate()
    // Así distingue MapLibre una rueda de un trackpad. Mientras no se sabe, cuenta como rueda.
    if (delta % NOTCH === 0) device = 'wheel'
    else if (size < 4) device = 'trackpad'
    else if (pause > 400) device = undefined
    else device ??= pause * size < 200 ? 'trackpad' : 'wheel'
    // Y esta es su respuesta: crece cada vez menos, y la rueda pesa menos que lo mismo en un trackpad.
    const rate = device === 'trackpad' || size <= NOTCH ? 1 / 100 : 1 / 450
    const levels = Math.sign(delta) * (Math.log2(1 + Math.exp(-size * rate)) - 1)
    const { x, y } = at(event)
    // La rueda avanza a saltos y hay que suavizarla. El trackpad ya viene suave.
    if (device !== 'trackpad') return camera.zoom(levels, .2, x, y)
    camera.pinch(2 ** levels, x, y)
    clearTimeout(settle)
    settle = setTimeout(camera.rest, 200)
  }, { passive: false })

  map.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === 'ArrowLeft') camera.glide(100, 0, .3)
    else if (event.key === 'ArrowRight') camera.glide(-100, 0, .3)
    else if (event.key === 'ArrowUp') camera.glide(0, 100, .3)
    else if (event.key === 'ArrowDown') camera.glide(0, -100, .3)
    else if (event.key === '+' || event.key === '=') camera.zoom(1, .3)
    else if (event.key === '-') camera.zoom(-1, .3)
    else return
    event.preventDefault()
  })
}
