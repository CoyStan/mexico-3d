/**
 * Dibuja una fachada para compararla con su foto. Arriba va de frente, con la misma cuadrícula y la misma
 * escala que photo.py, y abajo desde la banqueta de enfrente. Es opcional y usa el Chrome que ya tienes. Si
 * está en otro lugar, dilo con CHROME_PATH.
 *
 *   node starter/preview.mjs work/acapulco/manzanas/1200100012844022 5 0 fachada.png
 *
 * Los números son la casa y su lado, como en plano.svg. Con `lod0` al final dibuja la versión para celular.
 */
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { isAbsolute, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const [folder, number, side, picture, level = 'lod1'] = process.argv.slice(2)
if (!picture) {
  console.error('Uso: node starter/preview.mjs carpeta casa lado imagen.png [lod0]')
  process.exit(1)
}
const [description, model] = ['manzana.json', `${level}.glb`].map(name => join(folder, name))
if (!existsSync(model) || statSync(description).mtimeMs > statSync(model).mtimeMs) {
  console.error('manzana.json cambió después que su modelo. Corre antes block.py')
  process.exit(1)
}
const { edificios } = JSON.parse(readFileSync(description, 'utf8'))
const house = edificios[number - 1]
const [a, b] = [house?.planta[side], house?.planta[(Number(side) + 1) % house.planta.length]]
if (!a) {
  console.error(`No hay una casa ${number} con un lado ${side}`)
  process.exit(1)
}
// Si el muro tiene una fachada de verdad, solo esa. Si no, todo el muro.
const wall = Math.hypot(b[0] - a[0], b[1] - a[1])
const front = house.frentes.find(({ patio, lado, partes }) => !patio && lado === Number(side) && partes)
const { de: from, a: to, suelo: door = 0 } = front ?? { de: 0, a: wall }
// En el modelo, el norte va hacia -z.
const corner = along => [a[0] + (b[0] - a[0]) * along / wall, -a[1] - (b[1] - a[1]) * along / wall]
const [start, end, long, floor] = [corner(from), corner(to), to - from, (house.pie ?? 0) + door]

// Estos números son los de photo.py: metros de orilla, metros debajo de la puerta y pixeles por metro.
const [margin, below, scale] = [0.6, 1, Math.min(110, 1400 / long)]
const tall = Math.ceil(house.h - door) + 1
const [width, heights] = [Math.trunc((long + 2 * margin) * scale), [Math.trunc((tall + below) * scale), 520]]
const view = { start, end, floor, long, tall, below, scale, width, heights }

/** Una línea cada medio metro, con número en las de cada metro. */
function drawGrid() {
  const line = (half, x0, y0, x1, y1, x, y) => {
    const whole = half % 2 === 0
    const stroke = `stroke="yellow" stroke-width="${whole ? 2 : 1}" opacity="${whole ? 0.6 : 0.3}"`
    const label = `<text x="${x}" y="${y}" fill="yellow" stroke="black" stroke-width="4">${half / 2}</text>`
    return `<path d="M${x0} ${y0}L${x1} ${y1}" ${stroke}/>${whole ? label : ''}`
  }
  const lines = []
  for (let i = 0; i <= 2 * long; i++) {
    const x = (margin + i / 2) * scale
    lines.push(line(i, x, 0, x, heights[0], x + 3, heights[0] - 5))
  }
  for (let i = -2 * below; i < 2 * tall; i++) {
    const y = (tall - i / 2) * scale
    lines.push(line(i, 0, y, width, y, 4, y - 4))
  }
  return `<svg width="${width}" height="${heights[0]}">${lines.join('')}</svg>`
}

/** Esto corre en el navegador. */
async function draw({ start, end, floor, long, tall, below, scale, width, heights }) {
  const THREE = await import('three')
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js')
  const { MeshoptDecoder } = await import('three/addons/libs/meshopt_decoder.module.js')
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
  renderer.setSize(width, heights[0] + heights[1])
  renderer.setScissorTest(true)
  renderer.shadowMap.enabled = true
  document.body.append(renderer.domElement)

  const model = (await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync('/modelo.glb')).scene
  model.traverse(part => {
    part.castShadow = part.receiveShadow = true
    if (part.isMesh) part.material = new THREE.MeshLambertMaterial({ vertexColors: true })
  })
  const asphalt = new THREE.MeshStandardMaterial({ color: '#a29d96' })
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), asphalt)
  ground.rotation.x = -Math.PI / 2
  ground.position.y = floor - 0.02
  ground.receiveShadow = true

  const along = [(end[0] - start[0]) / long, (end[1] - start[1]) / long]
  // Un punto a `out` metros del muro, a `right` metros de su centro y a `up` metros de la banqueta.
  const at = (out, right, up) => new THREE.Vector3(
    (start[0] + end[0]) / 2 - along[1] * out + along[0] * right,
    floor + up,
    (start[1] + end[1]) / 2 + along[0] * out + along[1] * right,
  )
  const reach = Math.max(18, long / 2 + 6)
  const sun = new THREE.DirectionalLight('#ffffff', 2.6)
  sun.position.copy(at(14, -9, 16))
  sun.target.position.copy(at(0, 0, 2))
  // Con este cielo, un muro al sol se ve justo del color que dice manzana.json.
  const sky = new THREE.HemisphereLight('#ffffff', '#ffffff', Math.PI - 2.6 * 14 / Math.hypot(14, 9, 14))
  sun.castShadow = true
  sun.shadow.mapSize.set(4096, 4096)
  sun.shadow.normalBias = 0.02
  Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, far: 90 })
  const scene = new THREE.Scene().add(model, ground, sun, sun.target, sky)
  scene.background = new THREE.Color('#bcd3e6')

  const [w, h] = [width / scale / 2, heights[0] / scale / 2]
  const straight = new THREE.OrthographicCamera(-w, w, h, -h, 0.01, 30)
  straight.position.copy(at(4, 0, (tall - below) / 2))
  straight.lookAt(at(0, 0, (tall - below) / 2))
  const across = new THREE.PerspectiveCamera(60, width / heights[1], 0.1, 300)
  across.position.copy(at(8.5, -4, 1.6))
  across.lookAt(at(0, 0, 2.6))
  for (const [camera, bottom, height] of [[straight, heights[1], heights[0]], [across, 0, heights[1]]]) {
    renderer.setViewport(0, bottom, width, height)
    renderer.setScissor(0, bottom, width, height)
    renderer.render(scene, camera)
  }
}

const packages = fileURLToPath(new URL('node_modules/', import.meta.url))
const page = `<!doctype html>
<style>
  body { margin: 0; font: 13px sans-serif }
  canvas { display: block }
  svg { position: absolute; top: 0; left: 0; paint-order: stroke }
</style>
${drawGrid()}
<script type="importmap">
{"imports": {"three": "/three/build/three.module.js", "three/addons/": "/three/examples/jsm/"}}
</script>`
const server = createServer((request, response) => {
  const path = decodeURIComponent(request.url.split('?')[0])
  if (path === '/') return response.setHeader('content-type', 'text/html').end(page)
  const file = path === '/modelo.glb' ? model : join(packages, normalize(path))
  if (!existsSync(file)) return response.writeHead(404).end()
  response.setHeader('content-type', file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream')
  createReadStream(file).pipe(response)
})
await new Promise(ready => server.listen(0, '127.0.0.1', ready))
let browser
try {
  const { CHROME_PATH } = process.env
  if (CHROME_PATH && !isAbsolute(CHROME_PATH)) throw new Error('CHROME_PATH debe ser una ruta absoluta')
  browser = await puppeteer.launch({
    ...(CHROME_PATH ? { executablePath: CHROME_PATH } : { channel: 'chrome' }),
    args: ['--hide-scrollbars', '--enable-gpu', '--ignore-gpu-blocklist'],
  })
  const tab = await browser.newPage()
  await tab.setViewport({ width, height: heights[0] + heights[1] })
  await tab.goto(`http://127.0.0.1:${server.address().port}/`)
  await tab.evaluate(draw, view)
  await tab.screenshot({ path: picture })
  console.log(picture)
} catch (error) {
  console.error(`No se pudo dibujar: ${error.message}`)
  process.exitCode = 1
} finally {
  await browser?.close()
  server.close()
}
