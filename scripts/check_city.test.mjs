/**
 * Prueba check_city.mjs con páginas pequeñas de cifras conocidas. Necesita Chrome y tarda menos de un minuto.
 *
 *   node --test scripts/check_city.test.mjs
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, rmdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const SCRIPT = fileURLToPath(new URL('check_city.mjs', import.meta.url))

// Pinta un punto de verdad: sin un programa válido, Chrome no presenta el cuadro.
const PAINT = `
  function paint(canvas, kind, width, height) {
    canvas.width = width
    canvas.height = height
    const gl = canvas.getContext(kind)
    const program = gl.createProgram()
    for (const [type, source] of [
      [gl.VERTEX_SHADER, 'void main() { gl_Position = vec4(0, 0, 0, 1); gl_PointSize = 9.; }'],
      [gl.FRAGMENT_SHADER, 'void main() { gl_FragColor = vec4(1, 0, 0, 1); }'],
    ]) {
      const shader = gl.createShader(type)
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
    }
    gl.linkProgram(program)
    gl.useProgram(program)
    return gl
  }
  const points = (gl, count) => { for (let i = 0; i < count; i++) gl.drawArrays(gl.POINTS, 0, 1) }
  const everyFrame = draw => requestAnimationFrame(function loop() { requestAnimationFrame(loop); draw() })
`
const page = script => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
  <link rel="icon" href="data:,"><canvas id="city" style="position:fixed;inset:0;width:390px;height:844px"></canvas>
  <script type="module">${PAINT}${script}</script>`
const gzip = body => ({ body: gzipSync(body), headers: { 'content-encoding': 'gzip' } })

/** Sirve los archivos, revisa la página y devuelve el informe con los bytes que salieron del servidor. */
async function check(files, { args = ['--json'], stopAfter } = {}) {
  const sockets = []
  const server = createServer((request, response) => {
    const file = files[new URL(request.url, 'http://localhost').pathname]
    if (typeof file === 'function') return file(response)
    const { body = file ?? '', headers = {} } = file?.body ? file : {}
    const [, from, to] = request.headers.range?.match(/bytes=(\d+)-(\d+)/) ?? []
    const part = from ? body.subarray(Number(from), Number(to) + 1) : Buffer.from(body)
    response.writeHead(!file ? 404 : from ? 206 : 200, {
      'content-type': file?.body ? 'application/octet-stream' : 'text/html',
      'content-length': part.length, 'cache-control': 'max-age=600', ...headers,
    }).end(part)
  }).on('connection', socket => sockets.push(socket))
  await once(server.listen(0, '127.0.0.1'), 'listening')

  const temp = mkdtempSync(join(tmpdir(), 'check-city-test-'))
  const child = spawn(process.execPath, [SCRIPT, ...args, `http://127.0.0.1:${server.address().port}/`], {
    env: { ...process.env, TMPDIR: temp, TEMP: temp },
  })
  let text = ''
  let errors = ''
  child.stdout.on('data', chunk => { text += chunk })
  child.stderr.on('data', chunk => { errors += chunk })
  if (stopAfter) setTimeout(() => child.kill('SIGINT'), stopAfter)
  const [code] = await once(child, 'close')
  assert.deepEqual(readdirSync(temp), [], 'borra su perfil temporal')
  rmdirSync(temp)
  const sent = sockets.reduce((sum, socket) => sum + socket.bytesWritten, 0)
  const open = sockets.filter(socket => !socket.destroyed).length
  server.closeAllConnections()
  server.close()
  const report = args.includes('--json') && text ? JSON.parse(text) : {}
  return { ...report, code, text, errors, sent, open }
}
const verdicts = checks => Object.values(checks).map(({ pass }) => pass)

describe('check_city', { concurrency: 5, timeout: 60_000 }, () => {
  it('no aprueba la descarga si la red no se queda quieta', async () => {
    const { code, checks, counted } = await check({
      '/': page(`points(paint(city, 'webgl2', 390, 844), 1); fetch('/live')`),
      '/live': response => {
        const timer = setInterval(() => response.write(randomBytes(20_000)), 400)
        response.on('close', () => clearInterval(timer))
      },
    })
    assert.equal(code, 2)
    assert.deepEqual(verdicts(checks), [null, true, true, true])
    assert.equal(counted.networkQuiet, false)
    assert.ok(checks.downloadMB.value > 0.5, `${checks.downloadMB.value} MB`)
  })

  it('no aprueba una página que espera un clic', async () => {
    const { code, checks } = await check({
      '/': page(`document.body.insertAdjacentHTML('beforeend', '<button>Entrar a la ciudad</button>')
        document.querySelector('button').onclick = () => points(paint(city, 'webgl2', 390, 844), 1)`),
    })
    assert.equal(code, 2)
    assert.deepEqual(verdicts(checks), [null, null, null, null])
    assert.match(checks.drawCallsPerFrame.reason, /clic en «Entrar a la ciudad»/)
  })

  it('no aprueba una página sin WebGL', async () => {
    const { code, checks } = await check({ '/': page(`city.getContext('2d'); city.getContext('webgl2')`) })
    assert.equal(code, 2)
    assert.deepEqual(verdicts(checks), [null, null, null, null])
    assert.match(checks.drawCallsPerFrame.reason, /contexto WebGL/)
  })

  it('rebasa todo, suma las pasadas de la página y del worker, y da las tres pistas', async () => {
    const { code, checks, hints } = await check({
      '/': page(`
        const gl = paint(city, 'webgl2', 1170, 2532)
        const multi = gl.getExtension('WEBGL_multi_draw')
        const small = document.body.appendChild(document.createElement('canvas')).transferControlToOffscreen()
        new Worker('/worker.js').postMessage(small, [small])
        everyFrame(() => {
          points(gl, 200)
          for (let i = 0; i < 60; i++) gl.drawArraysInstanced(gl.POINTS, 0, 1, 50)
          for (let i = 0; i < 30; i++) multi.multiDrawArraysWEBGL(gl.POINTS, [0, 0, 0], 0, [1, 1, 1], 0, 3)
          setTimeout(() => points(gl, 1))
        })
        for (const file of ['/heavy.glb', '/plain.json', '/random.bin']) fetch(file)
        for (const from of [0, 1000, 2000]) fetch('/city.pmtiles', { headers: { range: 'bytes=' + from + '-' + (from + 999) } })
      `),
      '/worker.js': { body: `${PAINT} onmessage = ({ data }) => {
        const gl = paint(data, 'webgl', 300, 150)
        const instanced = gl.getExtension('ANGLE_instanced_arrays')
        everyFrame(() => { for (let i = 0; i < 10; i++) instanced.drawArraysInstancedANGLE(gl.POINTS, 0, 1, 50) })
      }`, headers: { 'content-type': 'text/javascript' } },
      '/heavy.glb': { body: randomBytes(300_001) },
      '/plain.json': { body: JSON.stringify(Array.from({ length: 20_000 }, (_, id) => ({ id }))) },
      '/random.bin': { body: randomBytes(4_600_000) },
      '/city.pmtiles': { body: randomBytes(3000) },
    })
    assert.equal(code, 1)
    assert.deepEqual(verdicts(checks), [false, false, false, false])
    assert.equal(checks.canvasPixelsPerPoint.value, 3)
    assert.equal(checks.drawCallsPerFrame.value, 200 + 60 + 30 + 1 + 10)
    assert.ok(checks.idleFramesPerSecond.value > 45, `${checks.idleFramesPerSecond.value} cuadros por segundo`)
    assert.deepEqual(hints.map(({ id, files }) => [id, files.length]), [['shared-range-address', 1], ['heavy-model', 1], ['uncompressed', 1]])
    assert.match(hints[2].files[0], /plain\.json$/)
  })

  it('no aprueba el reposo si el equipo no alcanza a dibujar', async () => {
    const { code, checks } = await check({
      '/': page(`const gl = paint(city, 'webgl2', 390, 844)
        everyFrame(() => { points(gl, 1); const start = performance.now(); while (performance.now() - start < 80); })`),
    })
    assert.equal(code, 2)
    assert.deepEqual(verdicts(checks), [true, true, true, null])
    assert.match(checks.idleFramesPerSecond.reason, /este equipo no pasó de \d+ cuadros/)
  })

  it('espera a que termine un vuelo de cámara', async () => {
    const { code, checks } = await check({
      '/': page(`const gl = paint(city, 'webgl2', 390, 844), start = performance.now()
        everyFrame(() => { if (performance.now() - start < 7000) points(gl, 3) })`),
    })
    assert.equal(code, 0)
    assert.equal(checks.drawCallsPerFrame.value, 3)
  })

  it('cumple todo, cuenta cada byte y no da pistas', async () => {
    const random = randomBytes(1_000_000)
    const { code, checks, counted, hints, sent, heaviest } = await check({
      '/': page(`
        const gl = paint(city, 'webgl2', 780, 1688)
        const labels = document.body.appendChild(city.cloneNode())
        labels.width = 1170
        labels.height = 2532
        labels.getContext('2d')
        let frames = 0
        requestAnimationFrame(function loop() { points(gl, 5); if (++frames < 20) requestAnimationFrame(loop) })
        addEventListener('touchmove', () => requestAnimationFrame(() => points(gl, 8)))
        for (let i = 0; i < 2; i++) new Worker('/worker.js')
        const load = (...request) => fetch(...request).then(response => response.arrayBuffer())
        await load('/random.bin')
        await load('/random.bin')
        await load('/missing.json')
        await load('/data.json')
        await load('/lod0.glb')
        for (const from of [0, 1000, 2000]) load('/city.pmtiles?r=' + from, { headers: { range: 'bytes=' + from + '-' + (from + 999) } })
        // Un modelo incrustado: Chrome avisa de esta dirección con un mensaje de más de 4 MB.
        await load('data:application/octet-stream;base64,' + btoa('x'.repeat(4e6)))
      `),
      '/worker.js': { ...gzip(`fetch('/random.bin'); // ${randomBytes(9000).toString('hex')}`), headers: { 'content-encoding': 'gzip', 'content-type': 'text/javascript' } },
      // Se atora a la mitad más tiempo del que espera el script para dar la red por quieta.
      '/random.bin': response => {
        response.writeHead(200, { 'content-length': random.length, 'cache-control': 'max-age=600' }).write(random.subarray(0, 500_000))
        setTimeout(() => response.end(random.subarray(500_000)), 3000)
      },
      '/data.json': gzip(JSON.stringify(Array.from({ length: 50_000 }, (_, id) => ({ id })))),
      '/lod0.glb': { body: randomBytes(300_000) },
      '/city.pmtiles': { body: randomBytes(3000) },
    })
    assert.equal(code, 0)
    assert.equal(counted.bytes, sent)
    assert.deepEqual(verdicts(checks), [true, true, true, true])
    assert.equal(checks.canvasPixelsPerPoint.value, 2)
    assert.equal(checks.drawCallsPerFrame.value, 8)
    assert.equal(counted.view, 'dragged')
    assert.equal(checks.idleFramesPerSecond.value, 0)
    assert.deepEqual(hints, [])
    assert.match(heaviest[0].url, /random\.bin$/)
  })

  it('acepta 30 cuadros por segundo dibujados desde un worker', async () => {
    const { code, text } = await check({
      '/': page(`const canvas = city.transferControlToOffscreen(); new Worker('/worker.js').postMessage(canvas, [canvas])`),
      '/worker.js': { body: `${PAINT} onmessage = ({ data }) => {
        const gl = paint(data, 'webgl2', 585, 1266)
        let turn = 0
        everyFrame(() => { if (turn++ % 2) points(gl, 4) })
      }`, headers: { 'content-type': 'text/javascript' } },
    }, { args: [] })
    assert.equal(code, 0, text)
    assert.match(text, /Resolución del mapa +1\.5 px por punto +2 px por punto +✓/)
    assert.match(text, /Llamadas de dibujo por cuadro +4 +300 +✓/)
    assert.match(text, /Dibujo sin tocar la pantalla +(29|30) cuadros\/s +30 cuadros\/s +✓/)
  })

  it('cuenta los bundles de WebGPU o dice que faltó WebGPU', async () => {
    const { code, checks } = await check({
      '/': page(`
        const device = await (await navigator.gpu.requestAdapter()).requestDevice()
        const context = city.getContext('webgpu')
        const format = navigator.gpu.getPreferredCanvasFormat()
        context.configure({ device, format })
        const module = device.createShaderModule({ code: '@vertex fn v() -> @builtin(position) vec4f { return vec4f(0, 0, 0, 1); } @fragment fn f() -> @location(0) vec4f { return vec4f(1); }' })
        const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module }, fragment: { module, targets: [{ format }] }, primitive: { topology: 'point-list' } })
        const encoder = device.createRenderBundleEncoder({ colorFormats: [format] })
        encoder.setPipeline(pipeline)
        for (let i = 0; i < 3; i++) encoder.draw(1)
        const bundle = encoder.finish()
        let turn = 0
        everyFrame(() => {
          if (turn++ % 2) return
          const commands = device.createCommandEncoder()
          const pass = commands.beginRenderPass({ colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] })
          pass.setPipeline(pipeline)
          pass.draw(1)
          pass.draw(1, 50)
          pass.executeBundles([bundle, bundle])
          pass.end()
          device.queue.submit([commands.finish()])
        })
      `),
    })
    if (checks.drawCallsPerFrame.reason) {
      assert.equal(code, 2)
      assert.match(checks.drawCallsPerFrame.reason, /WebGPU/)
    } else {
      assert.equal(checks.drawCallsPerFrame.value, 2 + 3 + 3)
    }
  })

  it('cierra el navegador con Ctrl-C', { skip: process.platform === 'win32' && 'Windows no envía señales' }, async () => {
    const { code, text, open } = await check({ '/': page(`everyFrame(() => points(paint(city, 'webgl2', 390, 844), 1))`) }, { stopAfter: 3000 })
    assert.equal(code, 130)
    assert.equal(text, '')
    assert.equal(open, 0)
  })

  it('avisa si la dirección falla o falta', async () => {
    const missing = await check({})
    assert.equal(missing.code, 2)
    assert.match(missing.errors, /respondió 404/)
    const usage = await check({}, { args: ['--otra'] })
    assert.equal(usage.code, 2)
    assert.match(usage.errors, /^Uso: /)
  })
})
