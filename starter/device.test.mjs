/**
 * Prueba device.js con los nombres y las respuestas que dan equipos de verdad. No necesita navegador.
 *
 *   node --test starter/device.test.mjs
 */
import assert from 'node:assert/strict'
import { beforeEach, it, mock } from 'node:test'
import { keepPace, savingPower, slowDevice, weakGpu } from './device.js'

function pretend(values) {
  for (const [name, value] of Object.entries(values)) Object.defineProperty(globalThis, name, { value, configurable: true })
}
/** Un iPhone, y qué tipos de medios deja iniciar. */
function iphone({ video = true, audio = true, visible = true, ...navigator } = {}) {
  pretend({
    navigator: { platform: 'iPhone', maxTouchPoints: 5, userAgent: 'Mozilla/5.0 (iPhone) Version/26.0 Mobile/15E148 Safari/604.1', ...navigator },
    document: {
      visibilityState: visible ? 'visible' : 'hidden',
      createElement: type => ({
        paused: true, attributes: [], setAttribute(name) { this.attributes.push(name) },
        play() {
          assert.ok(this.muted && this.attributes.includes('playsinline'), 'nunca suena ni ocupa la pantalla')
          this.paused = !(type === 'video' ? video : audio)
          return this.paused ? Promise.reject(new Error('NotAllowedError')) : new Promise(() => {})
        },
        pause() { this.paused = true },
      }),
    },
  })
}

it('reconoce que dibuja el procesador en cualquier sistema', () => {
  for (const name of ['ANGLE (Google, Vulkan SwiftShader)', 'llvmpipe', 'Microsoft Basic Render Driver']) assert.equal(weakGpu(name, false, 16), true)
  assert.equal(weakGpu('Apple GPU', false), false)
  assert.equal(weakGpu('ANGLE (Intel, Intel(R) UHD Graphics 620)', false, 4), false)
})

it('en Android decide el nombre antes que la memoria', () => {
  for (const name of ['Adreno (TM) 610', 'Adreno (TM) 540', 'Adreno (TM) 702', 'Mali-T880', 'Mali-G52 MC2', 'Mali-G57 MC2', 'Mali-G68', 'PowerVR Rogue GE8320', 'ANGLE (ARM, Mali-G52 MC2, OpenGL ES 3.2)']) assert.equal(weakGpu(name, true, 8), true, name)
  for (const name of ['Adreno 618', 'Adreno (TM) 630', 'Adreno 720', 'Adreno 830', 'Mali-G68 MC4', 'Mali-G710', 'Mali-G78 MP20', 'Immortalis-G715', 'Xclipse 940', 'PowerVR D-Series', 'ANGLE (Qualcomm, Vulkan 1.1.128 (Adreno (TM) 619 (0x6010901)))']) assert.equal(weakGpu(name, true, 4), false, name)
  for (const name of ['WebKit WebGL', 'Mali-G610 MC6', 'Adreno 710', '']) assert.deepEqual([4, 8, undefined].map(memory => weakGpu(name, true, memory)), [true, false, false], name)
})

it('lee el nombre del canvas del mapa', () => {
  const canvas = name => ({ getContext: () => ({ RENDERER: 1, getExtension: () => ({ UNMASKED_RENDERER_WEBGL: 2 }), getParameter: key => (key === 2 ? name : 'WebKit WebGL') }) })
  pretend({ navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 10; K) Chrome/159 Mobile Safari/537.36', deviceMemory: 8 } })
  assert.equal(slowDevice(canvas('Mali-G52 MC2')), true)
  assert.equal(slowDevice(canvas('Mali-G715')), false)
  assert.equal(slowDevice({ getContext: () => null }), false)
})

it('nota el ahorro de batería de un iPhone o iPad', () => {
  iphone({ video: false })
  assert.equal(savingPower(), true)
  iphone({ video: false, platform: 'MacIntel' })
  assert.equal(savingPower(), true, 'un iPad se presenta como Mac')
  iphone()
  assert.equal(savingPower(), false)
})

it('no responde cuando el video se niega por otra razón', () => {
  for (const other of [{ audio: false }, { visible: false }, { userAgent: 'Mozilla/5.0 (iPhone) Mobile/15E148 Instagram' }, { platform: 'MacIntel', maxTouchPoints: 0 }, { platform: 'Linux armv81' }]) {
    iphone({ video: false, ...other })
    assert.equal(savingPower(), undefined, JSON.stringify(other))
  }
})

// Lo que sigue usa un mapa de mentiras: cada cuadro tarda lo que se le pida, y el reloj avanza solo con eso.
const fast = { getContext: () => ({ getExtension: () => null, getParameter: () => 'Apple GPU' }) }
const day = 86400000
let saved
let frames

function fakeMap(ratio) {
  const listeners = {}
  return {
    changes: [],
    on(name, run) { (listeners[name] ??= []).push(run) },
    fire(name, event = {}) { for (const run of listeners[name] ?? []) run(event) },
    isMoving() { return Boolean(this.moving) },
    getPixelRatio: () => ratio,
    setPixelRatio(next) {
      assert.ok(!this.moving, 'nunca cambia la resolución a medio movimiento')
      this.changes.push(next)
      // MapLibre avisa de un movimiento cada vez que cambia de tamaño.
      for (const name of ['movestart', 'moveend']) this.fire(name)
    },
    redraw() {},
    /** Mueve el mapa con cuadros que tardan eso, por poco más de un segundo, y lo deja quieto. */
    drag(milliseconds, count = Math.ceil(1100 / milliseconds), rest = 1000) {
      return this.move(Array(count).fill(milliseconds), rest)
    },
    move(milliseconds, rest) {
      this.moving = true
      this.fire('movestart')
      for (const wait of milliseconds) {
        this.fire('render')
        document.timeline.currentTime += wait
        for (const run of frames.splice(0)) run(document.timeline.currentTime)
      }
      this.moving = false
      this.fire('moveend')
      mock.timers.tick(rest)
      return this
    },
  }
}
/** Abre la ciudad otra vez: la misma memoria y un mapa nuevo. */
function visit(ratio) {
  const map = fakeMap(ratio)
  keepPace(map)
  return map
}
const times = (count, run) => Array.from({ length: count }, run)

beforeEach(() => {
  mock.timers.reset()
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100 * day })
  saved = {}
  frames = []
  pretend({
    navigator: { userAgent: 'iPhone' },
    document: { timeline: { currentTime: 0 } },
    requestAnimationFrame: run => frames.push(run),
    localStorage: { getItem: key => saved[key] ?? null, setItem: (key, value) => { saved[key] = value } },
  })
})

it('si el mapa se mueve trabado, baja la resolución paso por paso', () => {
  const map = visit(2).drag(60)
  assert.deepEqual(map.changes, [1.5])
  assert.deepEqual(map.drag(60).drag(60).drag(60).changes, [1.5, 1.25], 'de 2 no baja a menos de 1.25')
  const light = visit(1.5)
  times(4, () => light.drag(60))
  assert.deepEqual(light.changes, [1.25, 1])
  const sharp = visit(1)
  assert.deepEqual(sharp.drag(60).changes, [], 'una pantalla común ya no tiene qué bajar')
})

it('no se confunde con lo que no es lento', () => {
  const map = visit(2)
  times(6, () => map.drag(33))
  assert.deepEqual(map.changes, [], 'un iPhone que ahorra batería')
  map.drag(60, 12)
  assert.deepEqual(map.changes, [], 'todavía es muy poco para decidir')
  assert.deepEqual(map.drag(60, 12).changes, [1.5], 'dos movimientos cortos se suman')
  const loading = visit(2).move([...Array(20).fill(16), 900], 1000)
  assert.deepEqual(loading.changes, [], 'un solo cuadro que tardó porque llegó una tesela')
  const warming = visit(2).drag(60, 20, 100).drag(16)
  assert.deepEqual(warming.changes, [], 'se trabó y enseguida se compuso')
  const still = visit(2)
  times(99, () => {
    still.fire('render')
    document.timeline.currentTime += 500
    for (const run of frames.splice(0)) run(document.timeline.currentTime)
  })
  still.fire('moveend')
  mock.timers.tick(1000)
  assert.deepEqual(still.changes, [], 'quieto no mide')
})

it('espera a que nadie toque el mapa', () => {
  const map = visit(2)
  map.fire('touchstart')
  map.moving = true
  times(30, () => map.fire('render'))
  for (const run of frames.splice(0)) run(60)
  map.moving = false
  map.fire('moveend', { originalEvent: { touches: [{}] } })
  mock.timers.tick(5000)
  assert.deepEqual(map.changes, [], 'todavía hay un dedo en la pantalla')
  map.fire('touchend', { originalEvent: { touches: [] } })
  mock.timers.tick(200)
  map.fire('touchstart')
  mock.timers.tick(5000)
  assert.deepEqual(map.changes, [], 'volvió a tocarlo enseguida')
  map.fire('touchend', { originalEvent: { touches: [] } })
  mock.timers.tick(500)
  assert.deepEqual(map.changes, [1.5])
})

it('sube la resolución una sola vez, para no ir y venir', () => {
  const map = visit(2).drag(60)
  times(4, () => map.drag(16))
  assert.deepEqual(map.changes, [1.5], 'todavía no')
  assert.deepEqual(map.drag(16).changes, [1.5, 2])
  map.drag(60)
  times(20, () => map.drag(16))
  assert.deepEqual(map.changes, [1.5, 2, 1.5])
})

it('recuerda dos semanas a un equipo que resultó lento', () => {
  visit(2).drag(60)
  assert.equal(slowDevice(fast), false, 'le bastó con bajar la resolución')
  visit(2).drag(60).drag(60)
  assert.equal(slowDevice(fast), true)
  mock.timers.tick(13 * day)
  assert.equal(slowDevice(fast), true)
  mock.timers.tick(2 * day)
  assert.equal(slowDevice(fast), false)
})

it('cambia de opinión, pero una sola vez', () => {
  const smooth = () => { const map = visit(1.5); times(5, () => map.drag(16)) }
  visit(2).drag(60).drag(60)
  smooth()
  assert.equal(slowDevice(fast), false, 'la visita ligera fue bien, así que se le da otra oportunidad')
  visit(2).drag(60).drag(60)
  smooth()
  assert.equal(slowDevice(fast), true, 'la segunda vez ya no')
})

it('funciona aunque el navegador no deje guardar', () => {
  const deny = () => { throw new Error('SecurityError') }
  pretend({ localStorage: { getItem: deny, setItem: deny } })
  assert.deepEqual(visit(2).drag(60).drag(60).changes, [1.5, 1.25])
  assert.equal(slowDevice(fast), false)
})
