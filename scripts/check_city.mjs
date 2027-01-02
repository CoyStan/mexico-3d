/**
 * Abre una ciudad como lo haría un celular y comprueba los cuatro límites de rendimiento.
 *
 *   node scripts/check_city.mjs [--json] [--visita] [--unsafe-gpu] https://ejemplo.github.io/mi-ciudad/
 *
 * Con --visita prueba además lo que hace alguien con el celular en la mano, como explica check_visit.mjs.
 * Termina con 0 si cumple todos, con 1 si rebasa alguno y con 2 si algo no se pudo medir.
 * Necesita Node 22 y Chrome, Chromium o Edge. CHROME_PATH permite elegir el navegador.
 */
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { checkVisit } from './check_visit.mjs'

const CHECKS = {
  downloadMB: { label: 'Descarga hasta ver la ciudad', limit: 5, unit: ' MB' },
  canvasPixelsPerPoint: { label: 'Resolución del mapa', limit: 2, unit: ' px por punto' },
  drawCallsPerFrame: { label: 'Llamadas de dibujo por cuadro', limit: 300, unit: '' },
  idleFramesPerSecond: { label: 'Dibujo sin tocar la pantalla', limit: 30, unit: ' cuadros/s' },
}
const VIEWS = {
  still: '9 de cada 10 cuadros usan esa cantidad o menos, con la vista quieta',
  dragged: '9 de cada 10 cuadros usan esa cantidad o menos, al mover la vista con un dedo porque quieta casi no dibuja',
  'last frame': 'las del último cuadro, porque quieta no dibuja y con un dedo no se movió',
}
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }
const LOAD_MS = 20_000
const QUIET_MS = 2_000
const IDLE_MS = 5_000

/** Corre en la página, en sus iframes y en sus workers antes que el código de la ciudad. */
function probe() {
  const send = globalThis.__checkCity
  if (!send || !globalThis.requestAnimationFrame) return
  delete globalThis.__checkCity
  const report = data => send(JSON.stringify(data))
  const canvases = new Map()
  const hooked = new Set()
  const bundled = new WeakMap()
  let draws = 0
  let frame
  let measured = -Infinity

  const after = (target, name, run) => {
    const original = target?.[name]
    if (!original) return
    target[name] = function (...args) {
      const result = Reflect.apply(original, this, args)
      run(result, args, this)
      return result
    }
  }
  // Incluye instancias, multi-draw y WebGPU, pero no drawBuffers ni drawingBufferStorage.
  const hookDraws = (proto, run = () => draws++) => {
    if (!proto || hooked.has(proto)) return
    hooked.add(proto)
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (/^(d|multiD)raw(?!Buffers|ing)/.test(name)) after(proto, name, run)
    }
  }
  for (const name of ['WebGLRenderingContext', 'WebGL2RenderingContext']) {
    const proto = globalThis[name]?.prototype
    hookDraws(proto)
    after(proto, 'getExtension', extension => extension && hookDraws(Object.getPrototypeOf(extension)))
  }
  const { GPU, GPURenderPassEncoder: Pass, GPURenderBundleEncoder: Bundle } = globalThis
  hookDraws(Pass?.prototype)
  hookDraws(Bundle?.prototype, (_, __, encoder) => bundled.set(encoder, (bundled.get(encoder) ?? 0) + 1))
  after(Bundle?.prototype, 'finish', (bundle, _, encoder) => bundled.set(bundle, bundled.get(encoder) ?? 0))
  after(Pass?.prototype, 'executeBundles', (_, [bundles]) => {
    for (const bundle of bundles) draws += bundled.get(bundle) ?? 0
  })
  after(GPU?.prototype, 'requestAdapter', request => {
    request.then(adapter => adapter || report({ clue: 'webgpu' }), () => report({ clue: 'webgpu' }))
  })

  // Un cuadro dura de un aviso al siguiente: suma todas sus pasadas, vengan o no de requestAnimationFrame.
  const tick = time => {
    report({ time: performance.timeOrigin + frame, draws })
    frame = time
    draws = 0
    if (time - measured > 1000) {
      measured = time
      report({
        canvases: [...canvases].map(([canvas, is3D]) => {
          const { width = 0, height = 0 } = canvas.getBoundingClientRect?.() ?? {}
          return { is3D, area: width * height, scale: Math.sqrt(canvas.width * canvas.height / (width * height)) }
        }),
      })
    }
    requestAnimationFrame(tick)
  }
  const watch = canvas => {
    canvases.set(canvas, true)
    if (frame !== undefined) return
    frame = performance.now()
    requestAnimationFrame(tick)
  }
  for (const Canvas of [globalThis.HTMLCanvasElement, globalThis.OffscreenCanvas]) {
    after(Canvas?.prototype, 'getContext', (context, [kind], canvas) => {
      if (!context) report({ clue: kind })
      else if (kind === '2d') canvases.set(canvas, false)
      else watch(canvas)
    })
  }
  after(globalThis.HTMLCanvasElement?.prototype, 'transferControlToOffscreen', (_, __, canvas) => {
    report({ clue: 'worker' })
    watch(canvas)
  })
}

function findBrowser() {
  const { CHROME_PATH, PATH = '', PROGRAMFILES = '', 'PROGRAMFILES(X86)': X86 = '', LOCALAPPDATA = '' } = process.env
  if (CHROME_PATH) {
    if (!isAbsolute(CHROME_PATH)) throw new Error('CHROME_PATH debe ser una ruta absoluta al ejecutable del navegador.')
    return CHROME_PATH
  }
  const search = (folders, files) =>
    files.flatMap(file => folders.filter(folder => folder && isAbsolute(folder)).map(folder => join(folder, file)))
  return [
    ...search(['/Applications', join(homedir(), 'Applications')], [
      'Google Chrome.app/Contents/MacOS/Google Chrome',
      'Chromium.app/Contents/MacOS/Chromium',
      'Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ]),
    ...search([PROGRAMFILES, X86, LOCALAPPDATA], [
      'Google/Chrome/Application/chrome.exe',
      'Chromium/Application/chrome.exe',
      'Microsoft/Edge/Application/msedge.exe',
    ]),
    ...search(PATH.split(delimiter), [
      'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable',
    ]),
  ].find(existsSync)
}

/** Abre el navegador con un perfil temporal. Al terminar lo cierra y borra el perfil, también con Ctrl-C. */
function openBrowser({ unsafeGpu = false } = {}) {
  const path = findBrowser()
  if (!path) throw new Error('No encontré Chrome, Chromium ni Edge. Instala uno o indica su ruta en CHROME_PATH.')
  const profile = mkdtempSync(join(tmpdir(), 'check-city-'))
  // Sus errores van a un archivo: en macOS, Chrome abre su actualizador, que lo sobrevive y mantendría abierta una tubería.
  const log = join(profile, 'errors.log')
  const errors = openSync(log, 'w')
  // Habla por una tubería: el WebSocket de Node corta la conexión con mensajes de más de 4 MB,
  // como un modelo incrustado en una dirección data:. Además, Chrome se cierra solo si este proceso muere.
  const chrome = spawn(path, [
    '--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--mute-audio',
    '--no-first-run', '--no-default-browser-check', '--disable-component-update', '--disable-background-networking',
    '--use-mock-keychain', '--password-store=basic',
    '--enable-gpu', '--ignore-gpu-blocklist',
    ...(unsafeGpu ? ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'] : []),
  ], { stdio: ['ignore', 'ignore', errors, 'pipe', 'pipe'], detached: process.platform !== 'win32' })
  closeSync(errors)
  const { 3: input, 4: output } = chrome.stdio
  const exited = new Promise(resolve => chrome.once('exit', resolve).once('error', resolve))
  input.on('error', () => {})

  const events = new EventEmitter()
  const calls = new Map()
  let count = 0
  let rest = ''
  output.setEncoding('utf8').on('data', chunk => {
    const parts = chunk.split('\0')
    parts[0] = rest + parts[0]
    rest = parts.pop()
    for (const { id, method, params, sessionId, result, error } of parts.map(part => JSON.parse(part))) {
      if (id) calls.get(id)(result, error)
      else events.emit(method, params, sessionId)
    }
  })
  const send = (method, params, sessionId) => new Promise((resolve, reject) => {
    const id = ++count
    const timer = setTimeout(() => reject(new Error(`El navegador no respondió en 15 s (${method}).`)), 15_000)
    timer.unref()
    calls.set(id, (result, error) => {
      clearTimeout(timer)
      calls.delete(id)
      if (error) reject(new Error(`${method}: ${error.message}`))
      else resolve(result)
    })
    input.write(JSON.stringify({ id, method, params, sessionId }) + '\0')
  })

  const kill = () => {
    if (!chrome.pid || chrome.exitCode !== null || chrome.signalCode) return
    try {
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(chrome.pid), '/T', '/F'])
      else process.kill(-chrome.pid, 'SIGKILL')
    } catch {
      // Se cerró mientras tanto.
    }
  }
  // Primero pide que cierre, para que no deje archivos en la carpeta temporal.
  const close = async () => {
    send('Browser.close').catch(() => {})
    await Promise.race([exited, sleep(3_000, undefined, { ref: false })])
    kill()
  }
  process.on('exit', () => {
    kill()
    rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => close().then(() => process.exit(130)))

  const ready = Promise.race([
    send('Browser.getVersion'),
    exited.then(() => { throw new Error(`No pude abrir ${path}\n${readFileSync(log, 'utf8')}`.trim()) }),
  ])
  return { send, events, close, ready }
}

/** Anota cada solicitud de la página, sus iframes y sus workers. */
function watchNetwork(events) {
  const network = { requests: new Map(), uncached: new Set(), active: Date.now() }
  events.on('Network.requestWillBeSent', ({ requestId, request: { url, headers } }, session) => {
    if (/^(blob|data):/.test(url)) return
    const range = Object.entries(headers).find(([name]) => name.toLowerCase() === 'range')?.[1]
    network.requests.set(requestId, { id: requestId, url, range, session, waiting: true, bytes: 0, size: 0 })
    network.active = Date.now()
  })
  // Este aviso puede llegar antes que el de arriba.
  events.on('Network.requestWillBeSentExtraInfo', ({ requestId, headers }) => {
    if (headers.Pragma === 'no-cache') network.uncached.add(requestId)
  })
  const on = (name, update) => events.on('Network.' + name, (params, session) => {
    const request = network.requests.get(params.requestId)
    if (!request) return
    network.active = Date.now()
    update(request, params, session)
  })
  on('responseReceived', (request, { type, response }, session) => {
    const headers = Object.fromEntries(Object.entries(response.headers).map(([name, value]) => [name.toLowerCase(), value]))
    const length = Number(headers['content-length'])
    Object.assign(request, {
      session,
      length,
      // Si se conoce su tamaño, espera el archivo completo aunque la conexión se atore. El audio y el video se pausan solos.
      waiting: length > 0 && type !== 'Media',
      status: response.status,
      compressed: Boolean(headers['content-encoding']),
      bytes: response.encodedDataLength,
    })
  })
  // Es lo único que avisa Chrome cuando un worker se cierra antes de recibir su archivo.
  on('responseReceivedExtraInfo', request => { if (!request.status) request.waiting = false })
  on('dataReceived', (request, { dataLength, encodedDataLength }) => {
    request.size += dataLength
    request.bytes += encodedDataLength
  })
  on('loadingFinished', (request, { encodedDataLength }) => {
    request.waiting = false
    request.complete = true
    request.bytes = encodedDataLength
  })
  on('loadingFailed', request => { request.waiting = false })
  events.on('Target.detachedFromTarget', ({ sessionId }) => {
    for (const request of network.requests.values()) if (request.session === sessionId) request.waiting = false
  })
  return network
}

/** Anota los cuadros y los canvas que informa probe(). */
function watchDrawing(events) {
  const drawing = { frames: [], canvases: new Map(), clues: new Set() }
  events.on('Runtime.bindingCalled', ({ payload, executionContextId }, session) => {
    const { time, draws, clue, canvases } = JSON.parse(payload)
    if (clue) drawing.clues.add(clue)
    if (canvases) drawing.canvases.set(session + executionContextId, canvases)
    if (!time) return
    // La página y un worker pueden dibujar partes del mismo cuadro.
    const same = drawing.frames.slice(-8).find(frame => Math.abs(frame.time - time) < 4)
    if (same) same.draws += draws
    else drawing.frames.push({ time, draws })
  })
  return drawing
}

/** Prepara una pestaña con la pantalla táctil y el nombre de un celular. */
async function openPhone({ send, events, ready }) {
  const version = (await ready).product.match(/\/(\d+)/)[1]
  const sessions = new Map()
  const source = `(${probe})()`
  const prepare = (session, target) => {
    sessions.set(session, target)
    const isPage = target.type === 'page' || target.type === 'iframe'
    return Promise.all([
      ['Network.enable'],
      ['Runtime.enable'],
      ['Runtime.addBinding', { name: '__checkCity' }],
      ...isPage
        ? [['Page.enable'], ['Page.addScriptToEvaluateOnNewDocument', { source }]]
        : [['Runtime.evaluate', { expression: source }]],
      ['Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }],
      ['Runtime.runIfWaitingForDebugger'],
    ].map(([method, params]) => send(method, params, session)))
  }
  events.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
    // Un worker puede cerrarse antes de responder.
    if (targetInfo.type !== 'page') prepare(sessionId, targetInfo).catch(() => {})
  })
  events.on('Page.javascriptDialogOpening', (_, session) => {
    send('Page.handleJavaScriptDialog', { accept: true }, session).catch(() => {})
  })
  // La visita usa Fetch.enable antes de tocar botones. Desde entonces la ciudad puede leer archivos, pero no
  // enviar nada ni cambiar de página.
  events.on('Fetch.requestPaused', ({ requestId, request, resourceType }, session) => {
    const reads = request.method === 'GET' && resourceType !== 'Document'
    const answer = reads ? ['Fetch.continueRequest', { requestId }] : ['Fetch.failRequest', { requestId, errorReason: 'Aborted' }]
    send(...answer, session).catch(() => {})
  })

  // Los SharedWorker no dependen de la pestaña, así que se piden aparte.
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'shared_worker' }] })
  // Cada una va en su ventana y se da por visible, porque una pestaña tapada no dibuja.
  // Con alone empieza sin nada guardado, como la de otra persona.
  const openTab = async ({ alone } = {}) => {
    const { browserContextId } = alone ? await send('Target.createBrowserContext') : {}
    // La visita toca botones sin saber qué hacen. Ninguno debe dejar un archivo en este equipo.
    await send('Browser.setDownloadBehavior', { behavior: 'deny', browserContextId })
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId, newWindow: true })
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
    await prepare(sessionId, { type: 'page' })
    await send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId)
    await send('Emulation.setDeviceMetricsOverride', PHONE, sessionId)
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sessionId)
    await send('Emulation.setUserAgentOverride', {
      userAgent: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version}.0.0.0 Mobile Safari/537.36`,
      platform: 'Linux armv81',
      userAgentMetadata: { platform: 'Android', platformVersion: '14', architecture: '', model: 'Pixel 8', mobile: true },
    }, sessionId)
    // Si este equipo pide menos movimiento, la ciudad dibujaría menos que en un celular común.
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] }, sessionId)
    return {
      screen: PHONE,
      send: (method, params) => send(method, params, sessionId),
      evaluate: async expression => {
        const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
        return result.value
      },
    }
  }
  return { sessions, openTab, tab: await openTab() }
}

async function measure(url, browser, withVisit) {
  const network = watchNetwork(browser.events)
  const { frames, canvases, clues } = watchDrawing(browser.events)
  const { sessions, openTab, tab } = await openPhone(browser)
  const { send, evaluate } = tab
  const drawnSince = from => frames.filter(frame => frame.draws && frame.time >= from)

  const start = Date.now()
  const { errorText, loaderId } = await send('Page.navigate', { url })
  const { status } = network.requests.get(loaderId) ?? {}
  if (errorText) throw new Error(`No pude abrir ${url} (${status >= 400 ? `respondió ${status}` : errorText}).`)

  // La ciudad ya se ve cuando dibujó algo y la red lleva un rato quieta.
  const isQuiet = () => Date.now() - network.active >= QUIET_MS && ![...network.requests.values()].some(({ waiting }) => waiting)
  let quiet = false
  while (!quiet && Date.now() - start < LOAD_MS) {
    await sleep(100)
    if (!drawnSince(0).length || !isQuiet()) continue
    // Si la página está ocupada, espera a que termine: puede pedir más archivos.
    await evaluate('0')
    quiet = isQuiet()
  }
  quiet ||= isQuiet()
  const shown = Date.now()
  const seconds = quiet ? (network.active - start) / 1000 : LOAD_MS / 1000
  // Del archivo de un worker, Chrome solo informa los encabezados. Su tamaño lo sabe la página.
  const sizes = new Map(await evaluate(`performance.getEntriesByType('resource').map(file => [file.name, file.encodedBodySize])`))
  // Lo que salió de la caché tiene cero bytes.
  const files = [...network.requests.values()].filter(({ bytes }) => bytes > 0).map(request => {
    const { type, url } = sessions.get(request.session)
    const isScript = type.includes('worker') && url === request.url
    return { ...request, type, bytes: request.bytes + (isScript ? sizes.get(url) || request.length || request.size : 0) }
  })

  const checks = {}
  const check = (id, value = null, reason) => {
    const { limit } = CHECKS[id]
    checks[id] = { value, limit, pass: value > limit ? false : reason ? null : true, reason }
  }
  const blank = drawnSince(0).length ? undefined : await explainBlank(status, clues, evaluate)
  check('downloadMB', Math.round(weigh(files) / 1e4) / 100, blank ?? (quiet ? undefined : `la red seguía activa a los ${LOAD_MS / 1000} s`))

  let sample = []
  let view
  if (blank) {
    for (const id of ['canvasPixelsPerPoint', 'drawCallsPerFrame', 'idleFramesPerSecond']) check(id, null, blank)
  } else {
    // Hasta tres turnos, por si empieza con un vuelo de cámara.
    let idle, reason
    for (let turn = 0; turn < 3; turn++) {
      const from = Date.now()
      await sleep(IDLE_MS)
      const perSecond = list => Math.round(list.length * 1000 / (Date.now() - from))
      const pace = perSecond(frames.filter(({ time }) => time >= from))
      idle = perSecond(drawnSince(from))
      reason = pace < 45 ? `este equipo no pasó de ${pace} cuadros por segundo, así que no se nota si la ciudad dibuja sin parar` : undefined
      if (idle <= CHECKS.idleFramesPerSecond.limit && !reason) break
    }
    // El que ocupa más pantalla. Si uno 2D de etiquetas cubre todo el mapa, decide el del mapa.
    const [canvas] = [...canvases.values()].flat().filter(({ area }) => area).sort((a, b) => b.area - a.area || b.is3D - a.is3D)
    if (canvas) check('canvasPixelsPerPoint', Math.round(canvas.scale * 100) / 100)
    else check('canvasPixelsPerPoint', null, 'no encontré un canvas visible')

    // Muchas ciudades solo dibujan cuando algo cambia. En esas cuenta los cuadros al mover la vista.
    view = idle < 10 ? 'dragged' : 'still'
    sample = drawnSince(view === 'still' ? shown : await dragView(send))
    if (!sample.length) {
      view = 'last frame'
      sample = drawnSince(0).slice(-1)
    }
    // 9 de cada 10 cuadros usan esta cantidad o menos, así que un cuadro aislado no decide el resultado.
    check('drawCallsPerFrame', sample.map(({ draws }) => draws).sort((a, b) => a - b)[Math.floor(sample.length * 0.9)])
    check('idleFramesPerSecond', idle, reason)
  }

  const passes = Object.values(checks).map(({ pass }) => pass)
  const hints = await findHints(files, network.uncached, evaluate)
  return {
    url,
    pass: passes.includes(false) ? false : passes.includes(null) ? null : true,
    checks,
    counted: {
      requests: files.length,
      bytes: weigh(files),
      serviceWorkerBytes: weigh(files.filter(({ type }) => type === 'service_worker')),
      seconds: Math.round(seconds * 10) / 10,
      networkQuiet: quiet,
      frames: sample.length,
      view,
    },
    hints,
    visit: !withVisit ? undefined
      : blank ? { city: { ok: null, message: `Sin revisar: ${blank}.` } }
        : await checkVisit(url, tab, openTab).catch(error => ({
          city: { ok: null, message: `Sin revisar: ${error.message}` },
        })),
    heaviest: [...Map.groupBy(files, ({ url }) => withoutQuery(url))]
      .map(([url, parts]) => ({ url, bytes: weigh(parts), requests: parts.length }))
      .sort((a, b) => b.bytes - a.bytes).slice(0, 5),
  }
}

/** Durante un segundo mueve la vista unos píxeles con un dedo y la regresa. Devuelve cuándo empezó. */
async function dragView(send) {
  const touch = (type, ...touchPoints) => send('Input.dispatchTouchEvent', { type, touchPoints })
  const [x, y] = [PHONE.width / 2, PHONE.height / 2]
  const start = Date.now()
  await touch('touchStart', { x, y })
  for (let passed = 0; passed < 1000; passed = Date.now() - start) {
    await touch('touchMove', { x: x + 30 - Math.abs(500 - passed) * 0.06, y })
    await sleep(16)
  }
  await touch('touchEnd')
  await sleep(500)
  return start
}

/** Dice por qué no hubo nada que medir. */
async function explainBlank(status, clues, evaluate) {
  const time = `${LOAD_MS / 1000} s`
  if (status >= 400) return `la dirección respondió ${status} y no dibujó nada en ${time}`
  if (clues.has('webgpu')) return 'la ciudad pide WebGPU y este navegador no lo ofrece sin ventana; prueba con --unsafe-gpu'
  if (clues.has('webgl2') || clues.has('webgl')) {
    return 'este navegador no pudo crear el contexto WebGL; en un equipo sin tarjeta gráfica hace falta --unsafe-gpu'
  }
  if (clues.has('worker')) return `la ciudad dibuja desde un worker (OffscreenCanvas) y no mostró nada en ${time}`
  const button = await evaluate(`[...document.querySelectorAll('button, [role=button], input[type=button], input[type=submit]')]
    .map(item => ({ text: (item.innerText || item.value || '').trim(), area: item.offsetWidth * item.offsetHeight }))
    .filter(({ text, area }) => text && area).sort((a, b) => b.area - a.area)[0]?.text.split('\\n')[0].slice(0, 40)`)
  return `la página no dibujó nada con WebGL ni WebGPU en ${time}` + (button ? `; parece esperar un clic en «${button}»` : '')
}

const weigh = files => files.reduce((sum, { bytes }) => sum + bytes, 0)
const withoutQuery = address => new URL(address).origin + new URL(address).pathname
const inKB = bytes => `${Math.round(bytes / 1000).toLocaleString('en-US')} KB`

async function findHints(files, uncached, evaluate) {
  const hints = []
  const add = (id, found, describe, problem, fix) => {
    if (!found.length) return
    const list = found.slice(0, 5).map(file => `${withoutQuery(file.url).split('/').pop()} (${describe(file)})`).join(', ')
    const more = found.length > 5 ? ` y ${found.length - 5} más` : ''
    hints.push({ id, files: found.map(({ url }) => withoutQuery(url)), message: `${problem}: ${list}${more}. ${fix}` })
  }

  // Con cache: 'no-store' o 'reload', Chrome los pide a la vez aunque compartan dirección.
  const ranges = files.filter(({ id, url, range }) => range && /\.pmtiles$/i.test(withoutQuery(url)) && !uncached.has(id))
  add('shared-range-address',
    [...Map.groupBy(ranges, ({ url }) => url)]
      .map(([url, list]) => ({ url, count: new Set(list.map(({ range }) => range)).size }))
      .filter(({ count }) => count > 2).sort((a, b) => b.count - a.count),
    ({ count }) => `${count} rangos`,
    'Chrome atiende en fila los rangos de una misma dirección',
    'Dale una dirección a cada rango, como en https://github.com/groobybugs/oaxaca-3d/blob/main/src/archive.ts')

  add('heavy-model',
    files.filter(({ url, size }) => /\.glb$/i.test(withoutQuery(url)) && size > 300_000).sort((a, b) => b.size - a.size),
    ({ size }) => inKB(size),
    'Modelos de más de 300 KB en la primera vista',
    'Comprímelos con Meshopt sin perder sus atributos o muestra primero un lod0 ligero, como pide spec/LANDMARK_SPEC.md.')

  const plain = []
  for (const file of files.filter(({ complete, status, compressed, size }) => complete && status === 200 && !compressed && size > 100_000)) {
    // La página comprime su copia guardada. Las imágenes y lo que ya viene comprimido casi no bajan.
    const packed = await evaluate(`fetch(${JSON.stringify(file.url)}, { cache: 'force-cache' })
      .then(response => new Response(response.body.pipeThrough(new CompressionStream('gzip'))).blob())
      .then(blob => blob.size)`).catch(() => {})
    if (packed < file.size * 0.8) plain.push({ ...file, packed })
  }
  add('uncompressed', plain.sort((a, b) => b.size - a.size), ({ size, packed }) => `${inKB(size)}, con gzip ${inKB(packed)}`,
    'Archivos sin comprimir', 'Activa gzip o brotli en tu servidor para ese tipo de archivo.')
  return hints
}

function format({ url, checks, counted, hints, visit, heaviest }) {
  const rows = [['En un celular', 'Medido', 'Límite', '']]
  for (const [id, { label, limit, unit }] of Object.entries(CHECKS)) {
    const { value, pass } = checks[id]
    rows.push([label, value === null ? 'sin medir' : value + unit, limit + unit, pass === null ? '?' : pass ? '✓' : '✗'])
  }
  const widths = [0, 1, 2].map(column => Math.max(...rows.map(row => row[column].length)) + 3)
  const reasons = new Set(Object.values(checks).filter(({ pass }) => pass === null).map(({ reason }) => reason))
  const base = new URL('.', url).href
  return [
    `${url} en un celular simulado de ${PHONE.width} × ${PHONE.height} a ${PHONE.deviceScaleFactor}x, sin caché`,
    '',
    ...rows.map(row => row.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join('').trimEnd()),
    '',
    ...[...reasons].map(reason => `Sin medir: ${reason}.`),
    ...counted.view ? [
      `Descarga: ${counted.requests} solicitud${counted.requests === 1 ? '' : 'es'} en ${counted.seconds} s, ` +
        (counted.networkQuiet ? `hasta que la red pasó ${QUIET_MS / 1000} s quieta.` : 'con la red todavía activa.') +
        (counted.serviceWorkerBytes ? ` Incluye ${inKB(counted.serviceWorkerBytes)} que guardó el service worker.` : ''),
      `Llamadas de dibujo: ${VIEWS[counted.view]}.`,
    ] : [],
    ...hints.length ? ['', 'Pistas', ...hints.map(({ message }) => `- ${message}`)] : [],
    ...visit ? ['', 'La visita, que no cuenta para los límites', ...Object.values(visit).map(({ message }) => `- ${message}`)]
      : counted.view ? ['', 'Con --visita prueba además qué pasa al cambiar de app, al compartir un enlace y al tocar Atrás.'] : [],
    '',
    'Lo más pesado',
    ...heaviest.map(({ url, bytes, requests }) => {
      const name = url.startsWith(base) ? url.slice(base.length) || 'index.html' : url.replace(/^https?:\/\//, '')
      return `${inKB(bytes).padStart(9)}  ${name}${requests > 1 ? ` (${requests} partes)` : ''}`
    }),
  ].join('\n')
}

const args = process.argv.slice(2)
const options = ['--json', '--visita', '--unsafe-gpu']
const [asJson, withVisit, unsafeGpu] = options.map(option => args.includes(option))
const [address, ...others] = args.filter(arg => !options.includes(arg))
if (others.length || !/^https?:/.test(address) || !URL.canParse(address)) {
  console.error('Uso: node scripts/check_city.mjs [--json] [--visita] [--unsafe-gpu] https://ejemplo.github.io/mi-ciudad/')
  process.exit(2)
}
if (!Map.groupBy) {
  console.error('Este script necesita Node 22 o más reciente.')
  process.exit(2)
}
if (process.stderr.isTTY) console.error(`Abriendo la ciudad. Tarda ${withVisit ? 'alrededor de un minuto' : 'menos de un minuto'}.`)
let browser
try {
  browser = openBrowser({ unsafeGpu })
  const report = await measure(address, browser, withVisit)
  console.log(asJson ? JSON.stringify(report, null, 2) : format(report))
  process.exitCode = report.pass ? 0 : report.pass === false ? 1 : 2
} catch (error) {
  console.error(error.message)
  process.exitCode = 2
} finally {
  await browser?.close()
}
