/**
 * Revisa tres cosas que se notan al visitar una ciudad con el celular. La usa check_city.mjs.
 *
 * Mira la pantalla y toca los botones, como lo haría una persona. Por eso sirve con cualquier motor.
 * Como no sabe qué hace cada botón, antes de tocarlos impide que la ciudad envíe algo, descargue o cambie de página.
 * Son sugerencias: a una ciudad sin fichas o sin enlaces para compartir no le falta nada.
 */
import { setTimeout as sleep } from 'node:timers/promises'

const FIX = 'https://github.com/CoyStan/mexico-3d/blob/main/starter/visit.js'
const ADVICE = {
  graphics: {
    label: 'Perder los gráficos',
    yes: 'La ciudad vuelve si el celular le quita los gráficos un momento.',
    no: 'La ciudad no vuelve si el celular le quita los gráficos un momento, como puede pasar al cambiar de app. ' +
      'Con volver a abrir la página en la misma vista basta, como hace keepGraphics: ' + FIX,
  },
  address: {
    label: 'Compartir la vista',
    yes: 'La dirección que se comparte abre la misma vista.',
    no: 'La dirección que se comparte no abre la misma vista. En MapLibre, la opción hash la guarda sola.',
  },
  back: {
    label: 'Atrás',
    yes: 'Atrás cierra lo que está abierto.',
    no: 'Con una ficha o un panel abierto, Atrás saca de la ciudad. ' +
      'closeWithBack hace que lo cierre: ' + FIX,
  },
}
// Un píxel cambió si la suma de sus tres colores se movió más que esto.
const CHANGED = 60
// Una ciudad con tráfico o nubes nunca se ve dos veces igual. Lo que se mueve sola no cuenta, y esto de margen tampoco.
const SAME = 0.08
const MOVED = 0.15

/** Las tres revisiones. Perder los gráficos puede dejar la ciudad en blanco, así que va en una ventana aparte. */
export async function checkVisit(url, tab, openTab) {
  await waitForCity(tab)
  const desk = await openTab()
  const compare = (one, other, columns = 130) => run(desk, difference, one, other, CHANGED, columns)
  const tools = { openTab, compare, opening: await photo(tab) }
  const results = {}
  const check = async (name, look, ...rest) => {
    const { label, yes, no } = ADVICE[name]
    // Una revisión que falla no quita el resto del informe.
    const { ok, reason } = await look(...rest, tools).catch(({ message }) => ({ ok: null, reason: `sin revisar. ${message}` }))
    results[name] = { ok, message: ok === null ? `${label}: ${reason}` : ok ? yes : no }
  }
  await Promise.all([
    check('graphics', checkGraphics, url),
    check('address', checkAddress, tab).then(() => check('back', checkBack, tab)),
  ])
  return { graphics: results.graphics, address: results.address, back: results.back }
}

/** Espera hasta 20 s a que se quite la pantalla de carga, que a veces tapa la ciudad un rato más que las descargas. */
async function waitForCity(tab) {
  const isShown = () => [[0.5, 0.35], [0.5, 0.5], [0.3, 0.6], [0.7, 0.3]]
    .some(([x, y]) => document.elementFromPoint(innerWidth * x, innerHeight * y)?.matches('canvas'))
  for (let second = 0; second < 20 && !await run(tab, isShown); second++) await sleep(1000)
  await sleep(1000)
}

/** Mueve la vista, toma la dirección que ofrece la ciudad y la abre como la abriría otra persona. */
async function checkAddress(tab, { compare, opening, openTab }) {
  const first = await run(tab, () => location.href)
  await swipe(tab)
  const wanted = await photo(tab)
  if (await compare(opening, wanted) < MOVED) return { ok: null, reason: 'no aplica, un dedo no la mueve.' }

  let address = await run(tab, () => location.href)
  if (address === first) address = await share(tab)
  if (!address) return { ok: null, reason: 'no aplica, no encontré un enlace para eso.' }

  const visitor = await openTab({ alone: true })
  await visitor.send('Page.navigate', { url: address })
  let ok = null
  for (let second = 0, usual = 0; second < 45 && ok === null; second++) {
    await sleep(1000)
    const seen = await photo(visitor)
    const [away, still] = [await compare(seen, wanted), await compare(seen, opening)]
    // Basta con que se parezca mucho más a la vista compartida que a la de siempre: puede traer un aviso encima.
    if (away < SAME || away < still / 2) ok = true
    // Solo dice que no si se queda en la vista de siempre. Mientras carga, no se sabe.
    usual = still < SAME || still < away / 2 ? usual + 1 : 0
    if (usual === 8) ok = false
  }
  await visitor.send('Page.close')
  return { ok, reason: 'sin revisar, el enlace no terminó de abrir o muestra otra cosa.' }
}

/** Toca el botón para compartir y devuelve la dirección que daría a otra app. */
async function share(tab) {
  await run(tab, () => {
    const keep = text => { globalThis.__shared = String(text).match(/https?:\S+/)?.[0] }
    navigator.share = async ({ url, text }) => keep(url ?? text)
    navigator.canShare = () => true
    if (navigator.clipboard) navigator.clipboard.writeText = async text => keep(text)
  })
  await isolate(tab)
  // En algunas ciudades el primer botón abre un menú con «Copiar enlace», pero solo cuando el mapa terminó de cargar.
  for (let turn = 0; turn < 12; turn++) {
    const button = await run(tab, findButton, 'compart|share|copiar (el )?(enlace|link|liga)')
    if (button) await tap(tab, button)
    else if (turn === 0) return
    await sleep(800)
    const address = await run(tab, () => globalThis.__shared)
    if (address) return address
  }
}

/** Abre fichas y paneles, y revisa si Atrás los cierra. Con uno que se quede abierto basta para saberlo. */
async function checkBack(tab) {
  await isolate(tab)
  const history = () => tab.send('Page.getNavigationHistory')
  // Primero toca el mapa, donde casi siempre hay un edificio, y después los botones.
  const { width, height } = tab.screen
  const map = [[0.5, 0.5], [0.35, 0.4], [0.65, 0.6]].map(([x, y]) => ({ x: x * width, y: y * height }))
  // Una ficha puede tomar el lugar de un panel que ya tenía su paso. Importa que haya uno, no que sea nuevo.
  const { currentIndex: first } = await history()
  let ok = null
  for (let turn = 0; turn < 15; turn++) {
    const closers = await run(tab, countClosers)
    const spot = map[turn] ?? await run(tab, findButton)
    if (!spot) break
    await tap(tab, spot)
    await sleep(700)
    if (await run(tab, countClosers) <= closers) continue

    // En Android, Atrás cierra sin ayuda un <dialog> modal y lo que usa popover. Escape hace lo mismo aquí.
    if (await run(tab, () => Boolean(document.querySelector('dialog:modal, [popover]:popover-open')))) {
      for (const type of ['keyDown', 'keyUp']) await tab.send('Input.dispatchKeyEvent', { type, key: 'Escape', windowsVirtualKeyCode: 27 })
    } else {
      const { entries, currentIndex } = await history()
      if (currentIndex === first) return { ok: false }
      await tab.send('Page.navigateToHistoryEntry', { entryId: entries[currentIndex - 1].id })
    }
    await sleep(800)
    if (await run(tab, countClosers) > closers) return { ok: false }
    ok = true
  }
  return { ok, reason: 'no aplica, no encontré una ficha ni un panel que abrir.' }
}

/** Quita los gráficos por un segundo, como un celular con poca memoria, y espera a que la ciudad vuelva. */
async function checkGraphics(url, { compare, opening, openTab }) {
  const tab = await openTab({ alone: true })
  await tab.send('Page.navigate', { url })
  // Está lista cuando pasa seis segundos casi quieta y ya se parece a la ciudad, no a la pantalla de carga. Con
  // menos, no da tiempo de que se quite un aviso o se plieguen los créditos, y parecería que la ciudad volvió distinta.
  // Eso lo ve de lejos, con 13 columnas: así no estorban un aviso abierto ni una vista un poco movida.
  let before = await photo(tab)
  let recent = []
  for (let second = 0; ; second++) {
    if (second === 40) return { ok: null, reason: 'sin revisar, la vista no se quedó quieta.' }
    await sleep(1000)
    const now = await photo(tab)
    recent = [...recent, await compare(before, now)].slice(-6)
    before = now
    if (recent.length === 6 && Math.max(...recent) < 0.1 && await compare(now, opening, 13) < 0.25) break
  }
  const lost = await run(tab, () => {
    const switches = [...document.querySelectorAll('canvas')].map(canvas => {
      try {
        return (canvas.getContext('webgl2') ?? canvas.getContext('webgl'))?.getExtension('WEBGL_lose_context')
      } catch {
        // La dibuja un worker.
      }
    }).filter(Boolean)
    for (const graphics of switches) graphics.loseContext()
    setTimeout(() => {
      for (const graphics of switches) graphics.restoreContext()
      // Así se entera una ciudad de que alguien volvió a ella desde otra app.
      document.dispatchEvent(new Event('visibilitychange'))
    }, 1000)
    return switches.length
  })
  if (!lost) return { ok: null, reason: 'no aplica, la ciudad no dibuja con WebGL en la página.' }
  await sleep(300)
  // Cuánto cambia la pantalla cuando falta la ciudad. En una escena oscura o chica es menos que el margen de siempre,
  // y parecería que volvió.
  const gone = await compare(before, await photo(tab))
  const moves = Math.max(...recent)
  if (gone < 2 * moves + 0.01) return { ok: null, reason: 'sin revisar, casi no se nota cuando falta la ciudad.' }
  await sleep(1200)
  for (let second = 0; second < 15; second++) {
    await sleep(1000)
    if (await compare(before, await photo(tab)) < Math.min(moves + SAME, gone / 2)) return { ok: true }
  }
  return { ok: false }
}

const run = (tab, code, ...values) => tab.evaluate(`(${code})(${values.map(value => JSON.stringify(value)).join(', ')})`)

/** Una foto de la pantalla, a un píxel por punto. */
async function photo(tab) {
  const { width, height, deviceScaleFactor } = tab.screen
  const clip = { x: 0, y: 0, width, height, scale: 1 / deviceScaleFactor }
  for (let turn = 0; ; turn++) {
    try {
      return (await tab.send('Page.captureScreenshot', { format: 'jpeg', quality: 80, clip })).data
    } catch (error) {
      // Mientras una página se cambia por otra no hay nada que fotografiar.
      if (turn === 10) throw error
      await sleep(300)
    }
  }
}

/** Corre en una pestaña vacía. Dice qué parte de la pantalla cambió entre dos fotos, de 0 a 1. */
async function difference(one, other, limit, width) {
  const height = Math.round(width * innerHeight / innerWidth)
  const [a, b] = await Promise.all([one, other].map(async data => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), letter => letter.charCodeAt())]))
    const context = new OffscreenCanvas(width, height).getContext('2d')
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, 0, 0, width, height)
    return context.getImageData(0, 0, width, height).data
  }))
  let changed = 0
  for (let i = 0; i < a.length; i += 4) {
    if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > limit) changed++
  }
  return changed / (width * height)
}

/** Corre en la ciudad. Busca un botón que se vea, empezando por el texto más largo: casi siempre es un lugar. */
function findButton(words) {
  // Lo que ya tocó. Hay botones que cambian de nombre con cada toque y otros que se vuelven a crear con el mismo.
  const tried = globalThis.__tried ??= new Set()
  const buttons = document.querySelectorAll('button, [role=button], summary, .maplibregl-marker, a[href^="#"], li')
  const [found] = [...buttons].map(item => {
    const { left, top, width, height } = item.getBoundingClientRect()
    // Un botón dibujado en SVG no tiene innerText.
    const text = (item.innerText ?? '').trim().replace(/\s+/g, ' ')
    const name = [text, item.ariaLabel, item.title].filter(Boolean).join(' · ')
    return { item, text, name, left, top, width, height, x: left + width / 2, y: top + height / 2 }
  }).filter(({ item, text, name, left, top, width, height, x, y }) => {
    const fits = width > 8 && height > 8 && left >= 0 && top >= 0 && left + width <= innerWidth && top + height <= innerHeight
    // Solo cuenta lo que de verdad recibe el toque, no lo que está tapado.
    const onTop = fits && item.contains(document.elementFromPoint(x, y))
    return onTop && !item.closest('form') && !tried.has(item) && !tried.has(name) &&
      (words ? new RegExp(words, 'i').test(name) : text.length < 40 && !/^[×✕✖x]\b|cerrar|close|compart|share/i.test(name))
  }).sort((a, b) => b.text.length - a.text.length)
  if (!found) return
  tried.add(found.item)
  if (found.name) tried.add(found.name)
  return { x: found.x, y: found.y }
}

/** Corre en la ciudad. Cuántos botones para cerrar algo se ven. */
function countClosers() {
  return [...document.querySelectorAll('button, [role=button], a')].filter(item => {
    const { width, height, left, top } = item.getBoundingClientRect()
    return width && height && left < innerWidth && top < innerHeight && left + width > 0 && top + height > 0 &&
      item.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      /^\s*[×✕✖x]\s*$|cerrar|close/i.test([item.ariaLabel, item.title, item.innerText].find(Boolean) ?? '')
  }).length
}

/** Desde aquí, nada de lo que toque puede enviar algo ni salir de la ciudad. Leer sí, porque muchas fichas se descargan. */
async function isolate(tab) {
  await tab.send('Fetch.enable')
  // Eso no alcanza a los WebSocket ni a las ventanas nuevas.
  await run(tab, () => { WebSocket.prototype.send = window.open = () => null })
}

async function tap({ send }, { x, y }) {
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await sleep(60)
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

/** Arrastra con un dedo y lo deja quieto antes de soltarlo, para que la vista no siga de largo. */
async function swipe({ send, screen }) {
  const [x, y] = [screen.width * 0.7, screen.height * 0.55]
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  for (let step = 1; step <= 25; step++) {
    await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - step * 7, y: y - step * 5 }] })
    await sleep(16)
  }
  await sleep(300)
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await sleep(2500)
}
