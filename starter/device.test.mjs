/**
 * Prueba device.js con los nombres y las respuestas que dan equipos de verdad. No necesita navegador.
 *
 *   node --test starter/device.test.mjs
 */
import assert from 'node:assert/strict'
import { it } from 'node:test'
import { savingPower, slowDevice, weakGpu } from './device.js'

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
