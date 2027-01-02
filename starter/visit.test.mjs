/**
 * Prueba visit.js con un navegador de mentiras, que solo tiene historial, eventos y dónde guardar.
 *
 *   node --test starter/visit.test.mjs
 */
import assert from 'node:assert/strict'
import { it } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

let copies = 0
/** Abre una página nueva con su propia copia de visit.js. `storage` y `entries` son lo que dejó la anterior. */
async function openPage({ storage = new Map(), entries = [{ state: null, url: 'https://ciudad/#v=1' }], hidden = false } = {}) {
  const page = { storage, entries, at: entries.length - 1, reloads: 0, notice: null, heard: [] }
  const listeners = { window: [], document: [] }
  const listen = list => (type, run) => list.push({ type, run })
  const fire = (list, type, event = {}) => {
    let stopped = false
    // En window, Chrome avisa en el orden en que se apuntaron.
    for (const { run } of list.filter(one => one.type === type)) {
      if (!stopped) run({ ...event, preventDefault() {}, stopImmediatePropagation() { stopped = true } })
    }
  }
  // Como en un navegador, moverse por el historial toma un momento y avisa primero con popstate.
  const move = by => setTimeout(() => {
    const [old, next] = [page.entries[page.at], page.entries[page.at + by]]
    if (!next) return
    page.at += by
    fire(listeners.window, 'popstate', { state: next.state })
    if (next.url !== old.url) setTimeout(() => fire(listeners.window, 'hashchange', { oldURL: old.url, newURL: next.url }))
  })
  const add = (state, url) => {
    page.entries.splice(page.at + 1, Infinity, { state: structuredClone(state), url: url ?? page.entries[page.at].url })
    page.at++
  }
  const values = {
    addEventListener: listen(listeners.window),
    history: {
      get state() { return page.entries[page.at].state },
      get length() { return page.entries.length },
      pushState: (state, _, url) => add(state, url),
      // Como en un navegador, lo que se guarda es una copia.
      replaceState: (state, _, url) => {
        page.entries[page.at] = { state: structuredClone(state), url: url ?? page.entries[page.at].url }
      },
      go: by => move(by),
    },
    location: { get href() { return page.entries[page.at].url }, reload() { page.reloads++ } },
    sessionStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value) },
    },
    document: {
      hidden,
      documentElement: { lang: 'es-MX' },
      addEventListener: listen(listeners.document),
      getElementById: () => page.notice,
      createElement: () => ({
        style: {}, setAttribute() {}, append(...parts) { this.parts = parts }, focus() {},
        addEventListener(_, run) { this.click = run },
      }),
      body: { append(notice) { page.notice = notice } },
    },
  }
  for (const [name, value] of Object.entries(values)) Object.defineProperty(globalThis, name, { value, configurable: true })
  // MapLibre mueve el mapa cuando cambia la dirección.
  return Object.assign(page, await import(`./visit.js?${copies++}`), {
    back: async () => { move(-1); await sleep(20) },
    follow: url => { add(null, url); fire(listeners.window, 'popstate', { state: null }) },
    hearHash() { listeners.window.push({ type: 'hashchange', run: ({ newURL }) => page.heard.push(newURL) }) },
    show() { values.document.hidden = false; fire(listeners.document, 'visibilitychange') },
    address: () => page.entries[page.at].url,
  })
}

/** Una ficha como la de cualquier ciudad, que avisa cada vez que se esconde. */
function makeCard(page) {
  const card = { open: false }
  const back = page.closeWithBack(() => card.hide())
  card.show = () => { card.open = true; back(true) }
  card.hide = () => { card.open = false; back(false) }
  return card
}

/** Un mapa de MapLibre, con lo que usa visit.js. */
function makeMap() {
  const events = {}
  const map = {
    view: null,
    jumpTo(view) { map.view = view },
    getCenter: () => ({ toArray: () => [-99, 19] }),
    getZoom: () => 16, getPitch: () => 60, getBearing: () => 30,
    getCanvas: () => ({}),
    on(type, run) { events[type] = run },
    lose() { events.webglcontextlost({}) },
    regain: () => events.webglcontextrestored(),
  }
  return map
}

it('Atrás cierra la ficha y no mueve el mapa', async () => {
  const page = await openPage()
  page.hearHash()
  const card = makeCard(page)
  card.show()
  await sleep(1)
  // El mapa vuela hacia el lugar y su vista queda en la dirección.
  history.replaceState(history.state, '', 'https://ciudad/#v=2')
  await page.back()
  assert.equal(card.open, false)
  assert.deepEqual([page.at, page.address()], [0, 'https://ciudad/#v=2'])
  assert.deepEqual(page.heard, [], 'MapLibre no se entera')
})

it('cerrarla con su botón no deja un paso de más', async () => {
  const page = await openPage()
  page.hearHash()
  const card = makeCard(page)
  card.show()
  await sleep(1)
  history.replaceState(history.state, '', 'https://ciudad/#v=2')
  card.hide()
  await sleep(20)
  assert.deepEqual([page.at, page.address(), page.heard], [0, 'https://ciudad/#v=2', []])
})

it('si al cerrarse mueve el mapa, la dirección dice la vista nueva', async () => {
  const page = await openPage()
  let back
  const stop = () => {
    back(false)
    history.replaceState(history.state, '', 'https://ciudad/#v=3')
  }
  back = page.closeWithBack(stop)
  back(true)
  await sleep(1)
  history.replaceState(history.state, '', 'https://ciudad/#v=2')
  await page.back()
  assert.equal(page.address(), 'https://ciudad/#v=3')
})

it('también si la vista nueva es la misma de antes de abrirla', async () => {
  const page = await openPage()
  let back
  const stop = () => {
    back(false)
    history.replaceState(history.state, '', 'https://ciudad/#v=1')
  }
  back = page.closeWithBack(stop)
  back(true)
  await sleep(1)
  history.replaceState(history.state, '', 'https://ciudad/#recorrido')
  await page.back()
  assert.equal(page.address(), 'https://ciudad/#v=1')
})

it('mostrar otra cosa en la misma ficha, o cambiarla por otra, no agrega pasos', async () => {
  const page = await openPage()
  const [first, second] = [makeCard(page), makeCard(page)]
  first.show()
  first.show()
  await sleep(1)
  first.hide()
  second.show()
  await sleep(20)
  assert.deepEqual([first.open, second.open, page.at, page.entries.length], [false, true, 1, 2])
  await page.back()
  assert.deepEqual([second.open, page.at], [false, 0])
})

it('una ficha que se abre mientras se quita el paso de otra se queda abierta', async () => {
  const page = await openPage()
  const [first, second] = [makeCard(page), makeCard(page)]
  first.show()
  await sleep(1)
  first.hide()
  // La ciudad esperó un dato, y el navegador todavía no regresa.
  await Promise.resolve()
  second.show()
  await sleep(20)
  assert.deepEqual([second.open, page.at], [true, 1])
  await page.back()
  assert.deepEqual([second.open, page.at], [false, 0])
})

it('cierra de una en una, también si la ciudad borra lo que se anota en el historial', async () => {
  for (const wipes of [false, true]) {
    const page = await openPage()
    const [menu, card] = [makeCard(page), makeCard(page)]
    for (const thing of [menu, card]) {
      thing.show()
      await sleep(1)
      if (wipes) history.replaceState(null, '')
    }
    await page.back()
    assert.deepEqual([menu.open, card.open], [true, false])
    if (wipes) history.replaceState(null, '')
    await page.back()
    assert.deepEqual([menu.open, page.at], [false, 0])
  }
})

it('cerrar dos cosas a la vez quita sus dos pasos', async () => {
  const page = await openPage()
  page.hearHash()
  const [menu, card] = [makeCard(page), makeCard(page)]
  menu.show()
  card.show()
  await sleep(1)
  history.replaceState(history.state, '', 'https://ciudad/#v=2')
  menu.hide()
  card.hide()
  await sleep(20)
  assert.deepEqual([page.at, page.address(), page.heard], [0, 'https://ciudad/#v=2', []])
})

it('después de un enlace de la misma página, Atrás regresa de él y luego cierra la ficha', async () => {
  const page = await openPage({ entries: [{ state: null, url: 'https://otra/' }, { state: null, url: 'https://ciudad/' }] })
  const card = makeCard(page)
  card.show()
  await sleep(1)
  page.follow('https://ciudad/#creditos')
  assert.equal(card.open, true)
  await page.back()
  assert.deepEqual([card.open, page.at], [true, 2])
  await page.back()
  assert.deepEqual([card.open, page.at], [false, 1])

  // Cerrarla con su botón desde ahí tampoco saca a nadie de la ciudad.
  card.show()
  await sleep(1)
  page.follow('https://ciudad/#creditos')
  card.hide()
  await sleep(20)
  assert.ok(page.at > 0, 'sigue en la ciudad')
})

it('sin nada abierto, Atrás es el de siempre', async () => {
  const page = await openPage({ entries: [{ state: null, url: 'https://ciudad/#v=0' }, { state: null, url: 'https://ciudad/#v=1' }] })
  page.hearHash()
  const card = makeCard(page)
  card.show()
  await sleep(1)
  card.hide()
  await sleep(150)
  page.heard.length = 0
  await page.back()
  assert.deepEqual(page.heard, ['https://ciudad/#v=0'])
})

it('si la página se vuelve a cargar con algo abierto, no le sobran pasos ni se mueve el mapa', async () => {
  const first = await openPage()
  const [menu, open] = [makeCard(first), makeCard(first)]
  menu.show()
  open.show()
  await sleep(1)
  history.replaceState(history.state, '', 'https://ciudad/#v=2')

  const page = await openPage({ entries: first.entries })
  page.hearHash()
  await sleep(20)
  assert.deepEqual([page.at, page.address(), page.heard], [0, 'https://ciudad/#v=2', []])
  const card = makeCard(page)
  card.show()
  await sleep(1)
  await page.back()
  assert.deepEqual([card.open, page.at], [false, 0])
})

it('después de volver a cargar la página, Atrás cierra la siguiente ficha', async () => {
  const page = await openPage({ entries: [{ state: { shown: 0 }, url: 'https://ciudad/' }, { state: null, url: 'https://ciudad/' }] })
  const card = makeCard(page)
  card.show()
  await sleep(1)
  await page.back()
  assert.equal(card.open, false)
})

it('abre la ciudad en la misma vista si pierde los gráficos', async () => {
  const page = await openPage()
  const map = makeMap()
  assert.equal(page.keepGraphics(map), false)
  map.lose()
  await sleep(5)
  assert.equal(page.reloads, 1)

  const next = await openPage({ storage: page.storage })
  const again = makeMap()
  assert.equal(next.keepGraphics(again), true)
  assert.deepEqual(again.view, { center: [-99, 19], zoom: 16, pitch: 60, bearing: 30 })
  // La vista se usa una sola vez.
  assert.equal((await openPage({ storage: page.storage })).keepGraphics(makeMap()), false)

  // Si los pierde otra vez enseguida, pregunta.
  again.lose()
  await sleep(5)
  assert.equal(next.reloads, 0)
})

it('pregunta antes de abrirla por segunda vez', async () => {
  const page = await openPage({ storage: new Map([['visita', JSON.stringify({ at: Date.now() - 1000 })]]) })
  const map = makeMap()
  page.keepGraphics(map)
  map.lose()
  await sleep(5)
  assert.equal(page.reloads, 0)
  const [text, button] = page.notice.parts
  assert.match(text, /pausó la ciudad/)
  button.click()
  assert.equal(page.reloads, 1)
})

it('espera a que alguien la vea', async () => {
  const page = await openPage({ hidden: true })
  const map = makeMap()
  page.keepGraphics(map)
  map.lose()
  await sleep(5)
  assert.equal(page.reloads, 0)
  page.show()
  await sleep(5)
  assert.equal(page.reloads, 1)
})

it('una ciudad que se rehace sola solo se abre de nuevo si los gráficos no regresan', async t => {
  const page = await openPage()
  const [good, bad] = [makeMap(), makeMap()]
  t.mock.timers.enable({ apis: ['setTimeout'] })
  page.keepGraphics(good, { recovers: true })
  good.lose()
  good.regain()
  t.mock.timers.tick(10_000)
  assert.equal(page.reloads, 0)
  page.keepGraphics(bad, { recovers: true })
  bad.lose()
  t.mock.timers.tick(10_000)
  assert.equal(page.reloads, 1)
})

it('otro motor dice cómo guardar su vista', async () => {
  const page = await openPage()
  const events = {}
  const canvas = { addEventListener(type, run) { events[type] = run } }
  page.keepGraphics(canvas, { save: () => [1, 2, 3], restore() {} })
  let prevented = false
  events.webglcontextlost({ preventDefault() { prevented = true } })
  await sleep(5)
  assert.deepEqual([prevented, page.reloads], [true, 1])
  let view
  const next = await openPage({ storage: page.storage })
  assert.equal(next.keepGraphics(canvas, { save: () => [], restore: saved => { view = saved } }), true)
  assert.deepEqual(view, [1, 2, 3])
})

it('con la vista quieta dibuja a lo más 30 veces por segundo', async t => {
  const page = await openPage()
  const events = {}
  let moving = false
  let drawn = 0
  const map = {
    triggerRepaint() { drawn++ },
    isMoving: () => moving,
    on(type, run) { events[type] = run },
  }
  let now = 1000
  t.mock.method(performance, 'now', () => now)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  page.calmWhenStill(map)
  // Cada milisegundo pide otro cuadro, y la pantalla dibuja cada 16.
  const run = ms => {
    drawn = 0
    let frames = 0
    for (let i = 0; i < ms; i++) {
      now++
      map.triggerRepaint()
      t.mock.timers.tick(1)
      if (i % 16 === 0 && drawn) {
        frames++
        drawn = 0
        events.render()
      }
    }
    return frames
  }
  const still = run(1000)
  assert.ok(still >= 28 && still <= 32, `${still} cuadros`)
  moving = true
  assert.ok(run(1000) > 60)
  // Al manejar, la vista salta en cada cuadro aunque MapLibre diga que está quieta.
  moving = false
  events.move()
  assert.ok(run(190) > 10)
})
