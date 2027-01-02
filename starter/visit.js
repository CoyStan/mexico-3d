/**
 * Resuelve tres cosas que se notan al visitar una ciudad con el celular. Cambias de app y al regresar la ciudad está
 * vacía, tocas Atrás para cerrar una ficha y te sales, o el celular se calienta aunque no muevas nada. Las dos
 * primeras sirven con cualquier motor, y la última es para MapLibre.
 *
 *   import { calmWhenStill, closeWithBack, keepGraphics } from './visit.js'   // antes de crear el mapa
 *
 *   keepGraphics(map)
 *   calmWhenStill(map)
 *   const card = closeWithBack(hideCard)   // una vez por cada cosa que se abre
 *   card(true)                             // al mostrarla
 *   card(false)                            // al esconderla
 *
 * Para comprobarlo: node scripts/check_city.mjs --visita <la dirección de tu ciudad>
 */

// Cuánto se espera a que los gráficos regresen solos, en milisegundos.
const PATIENCE = 4000
// Si el celular los quita otra vez antes de cinco minutos, no le alcanza la memoria. Abrir la ciudad sin preguntar
// sería no acabar nunca.
const AGAIN = 5 * 60_000
const KEY = 'visita'

const WORDS = {
  es: ['El celular pausó la ciudad para liberar memoria.', 'Abrir de nuevo'],
  en: ['Your phone paused the city to free up memory.', 'Open again'],
}

/** Lo que quedó guardado en esta pestaña. Algunos navegadores no dejan guardar nada. */
function read() {
  try {
    return JSON.parse(sessionStorage.getItem(KEY)) ?? {}
  } catch {
    return {}
  }
}

function write(value) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(value))
    return read().at === value.at
  } catch {
    return false
  }
}

const mapView = map => ({
  save: () => ({
    center: map.getCenter().toArray(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(),
  }),
  restore: view => map.jumpTo(view),
})

/**
 * Abre la ciudad de nuevo, en la misma vista, si el celular le quitó los gráficos. Lo hace con poca memoria, casi
 * siempre al cambiar de app. MapLibre rehace sus capas después de eso, pero no las de Three.js.
 *
 * `target` es un mapa de MapLibre, o el canvas de otro motor. Con otro motor hacen falta `save`, que regresa la vista
 * en algo que quepa en JSON, y `restore`, que la pone. Regresa true si acaba de ponerla, para no empezar con un vuelo
 * que la cambie.
 *
 * Con `recovers`, tu ciudad ya se rehace sola. Entonces solo se abre de nuevo si los gráficos no regresan.
 */
export function keepGraphics(target, { save, restore, recovers = false } = {}) {
  const canvas = target.getCanvas?.() ?? target
  const view = target.jumpTo ? mapView(target) : {}
  const [keep, put] = [save ?? view.save, restore ?? view.restore]
  let lost = false
  let timer

  function open() {
    const again = Date.now() - read().at < AGAIN
    const saved = write({ at: Date.now(), view: keep?.() })
    // Sin dónde anotar cuándo fue la última vez, mejor pregunta.
    if (again || !saved) ask(() => location.reload())
    else location.reload()
  }
  function check() {
    clearTimeout(timer)
    // Mientras nadie la ve no hay prisa, y el celular podría quitárselos otra vez.
    if (lost && !document.hidden) timer = setTimeout(() => lost && open(), recovers ? PATIENCE : 0)
  }

  // MapLibre 6 también avisa así cuando un iPhone le cerró sus procesos: rehace el mapa, pero no las capas de Three.js.
  // De eso el canvas no se entera.
  const watch = (type, run) => target.on ? target.on(type, run) : canvas.addEventListener(type, run)
  watch('webglcontextlost', event => {
    // Sin esto el navegador no los regresa. MapLibre ya lo hace.
    event.preventDefault?.()
    lost = true
    check()
  })
  watch('webglcontextrestored', () => {
    if (recovers) lost = false
  })
  document.addEventListener('visibilitychange', check)

  const { at, view: last } = read()
  if (!last) return false
  write({ at })
  put?.(last)
  return true
}

/** Un aviso con un botón, por si abrir la ciudad sin preguntar ya no sirvió. */
function ask(open) {
  if (document.getElementById(KEY)) return
  const [text, label] = WORDS[document.documentElement.lang.slice(0, 2)] ?? WORDS.es
  const notice = document.createElement('div')
  notice.id = KEY
  notice.setAttribute('role', 'alertdialog')
  notice.setAttribute('aria-label', text)
  notice.style.cssText = 'position: fixed; inset: auto 16px 24px; z-index: 2147483647; margin: auto; max-width: 360px; ' +
    'padding: 16px; border-radius: 12px; background: #1d1d1f; color: #fff; font: 16px/1.4 system-ui, sans-serif; ' +
    'text-align: center'
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = label
  button.style.cssText = 'display: block; width: 100%; min-height: 44px; margin-top: 12px; border: 0; ' +
    'border-radius: 8px; background: #fff; color: #1d1d1f; font: inherit; font-weight: 600'
  button.addEventListener('click', open)
  notice.append(text, button)
  document.body.append(notice)
  button.focus()
}

// Lo que está abierto, de abajo hacia arriba, y cuántos pasos lleva agregados al historial. Si la página se volvió a
// cargar, ya no hay nada abierto pero sus pasos siguen ahí.
const shown = []
let steps = globalThis.history?.state?.steps ?? 0
// A cuántos pasos vamos a quedar si estamos quitando alguno, y si falta acomodarlos.
let going
let waiting = false
// Lo que decía el historial al cerrar algo, mientras llega el cambio de dirección que eso provoca.
let noted
let timer
if (steps) queueMicrotask(settle)

/** Agrega o quita los pasos que hagan falta. Lo que cambia en un mismo instante se cuenta junto. */
function settle() {
  waiting = false
  if (going !== undefined) return
  for (; steps < shown.length; steps++) {
    // Cada paso lleva anotado cuántas cosas quedan abiertas al volver a él. Se anota antes de dejarlo, porque hay
    // ciudades que borran lo que dice el paso actual.
    history.replaceState({ ...history.state, shown: steps }, '')
    history.pushState({ steps: steps + 1 }, '')
  }
  if (steps === shown.length) return
  going = shown.length
  history.go(going - steps)
}

function stay() {
  noted = history.state
  clearTimeout(timer)
  timer = setTimeout(() => { noted = undefined }, 100)
}

// Se escucha desde que llega este archivo, y no al abrir algo, para enterarse antes que el mapa.
globalThis.addEventListener?.('popstate', ({ state }) => {
  if (going !== undefined) {
    stay()
    steps = going
    going = undefined
    // Mientras tanto se pudo abrir otra cosa.
    return settle()
  }
  // Un paso sin nota no es de aquí: es un enlace de la página.
  const left = state?.shown ?? shown.length
  if (shown.length <= left) return
  stay()
  steps = left
  for (const close of shown.splice(left).reverse()) close()
})
// Muchas ciudades guardan la vista en la dirección. El paso anterior trae la de antes de abrir la ficha, y MapLibre
// llevaría el mapa hasta allá. Cerrar algo no debe mover a nadie de lugar.
globalThis.addEventListener?.('hashchange', event => {
  if (noted === undefined) return
  event.stopImmediatePropagation()
  // Si al cerrarse movió el mapa, la dirección ya es la buena. Se sabe porque escribirla cambia también este objeto.
  if (history.state === noted) history.replaceState(history.state, '', event.oldURL)
})

/**
 * Hace que Atrás cierre una ficha, un panel o un menú. `close` es la función que lo esconde.
 *
 * Regresa otra función. Llámala con true cada vez que se muestre y con false cada vez que se esconda, sin importar
 * cómo. Repetirla no hace nada, y cambiar una cosa por otra no agrega pasos.
 */
export function closeWithBack(close) {
  return open => {
    const place = shown.indexOf(close)
    if (Boolean(open) === place >= 0) return
    if (open) shown.push(close)
    else shown.splice(place, 1)
    if (!waiting) queueMicrotask(settle)
    waiting = true
  }
}

/**
 * Con la vista quieta, el mapa dibuja a lo más `most` cuadros por segundo. Una ciudad con tráfico o agua suele pedir
 * 30, pero si también tiene letreros, MapLibre 5 pide otro cuadro después de cada uno y salen casi 60. Mientras la
 * vista se mueve, no cambia nada.
 */
export function calmWhenStill(map, most = 30) {
  const draw = map.triggerRepaint.bind(map)
  // Un poco menos de lo que dura un cuadro, contado desde que empezó. Si no, el siguiente pierde su turno.
  const gap = 1000 / most - 5
  let [drawn, moved] = [-Infinity, -Infinity]
  let timer
  map.on('render', () => { drawn = document.timeline?.currentTime ?? performance.now() })
  // Al manejar o caminar, la vista cambia de golpe en cada cuadro y MapLibre no lo cuenta como movimiento.
  map.on('move', () => { moved = performance.now() })
  map.triggerRepaint = () => {
    const now = performance.now()
    const wait = drawn + gap - now
    if (wait <= 0 || map.isMoving() || now - moved < 200) return draw()
    timer ??= setTimeout(() => {
      timer = undefined
      draw()
    }, wait)
  }
}
