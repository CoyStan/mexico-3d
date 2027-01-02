/**
 * Cambia las cajas de una manzana por su modelo cuando alguien se acerca y las regresa cuando se aleja.
 * Es opcional. Necesita MapLibre 5 o 6, Three.js y teselas hechas con city_starter.py --blocks.
 * La fuente de los edificios lleva `promoteId: 'cvegeo'`.
 */
import { savingPower, slowDevice } from './device.js'

// En un celular, una ventana de un metro mide unos 5 píxeles a 250 m de la cámara, cerca del zoom 18.
// De ahí en adelante, un modelo y una caja casi se ven igual.
const SHOW = { zoom: 18, meters: 250 }
// El modelo se descarga un poco antes y se va un poco después, para que esté listo y nada parpadee en el límite.
const KEEP = { zoom: 17, meters: 350 }
// En una zona con mucho detalle solo se conservan las más cercanas.
const MOST = 16
const DOWNLOADS = 2
// Una descarga que falla se intenta otra vez a los 4 y a los 15 segundos.
const RETRIES = [4000, 15000]
// Con relieve, cada muro sigue 10 m bajo el suelo, como las cajas de MapLibre. Así ninguna esquina queda en el aire.
const BURIED = 10
// Una sola caja no se puede volver transparente. La que cede su lugar sube 1,000 km, detrás de la cámara.
const AWAY = 1e6

const EARTH = 2 * Math.PI * 6371008.8
const RADIANS = Math.PI / 180

/** Pasa una coordenada a las unidades de MapLibre. `meter` es lo que mide ahí un metro. */
function mercator([lng, lat]) {
  return {
    x: 0.5 + lng / 360,
    y: 0.5 - Math.log(Math.tan(Math.PI / 4 + lat * RADIANS / 2)) / (2 * Math.PI),
    meter: 1 / (EARTH * Math.cos(lat * RADIANS)),
  }
}

/** Mueve una coordenada `x` metros al este y `z` metros al sur. */
function offset([lng, lat], [x, z]) {
  return [lng + x * 360 / (EARTH * Math.cos(lat * RADIANS)), lat - z * 360 / EARTH]
}

/**
 * Hace la franja que sigue bajo el suelo, a partir de los lados de cada muro que se apoyan en él.
 * Bajar las esquinas del muro no sirve: sus triángulos se tuercen y tapan las puertas.
 */
function hangStrip(THREE, { index, attributes }) {
  const { position } = attributes
  const corner = i => index ? index.getX(i) : i
  const low = i => position.getY(i) < 0.01
  const edges = []
  for (let i = 0; i < (index ?? position).count; i += 3) {
    const [a, b, c] = [corner(i), corner(i + 1), corner(i + 2)]
    if (low(a) + low(b) + low(c) === 2) edges.push(...!low(a) ? [b, c] : !low(b) ? [c, a] : [a, b])
  }
  if (!edges.length) return
  const strip = new THREE.BufferGeometry()
  for (const [name, source] of Object.entries(attributes)) {
    const copy = new THREE.BufferAttribute(new Float32Array(edges.length * 2 * source.itemSize), source.itemSize)
    edges.forEach((from, i) => {
      for (let part = 0; part < source.itemSize; part++) {
        const value = source.getComponent(from, part)
        copy.setComponent(i, part, value)
        copy.setComponent(i + edges.length, part, name === 'position' && part === 1 ? value - BURIED : value)
      }
    })
    strip.setAttribute(name, copy)
  }
  const faces = []
  for (let top = 0; top < edges.length; top += 2) {
    const bottom = top + edges.length
    faces.push(top + 1, top, bottom, top + 1, bottom, bottom + 1)
  }
  return strip.setIndex(faces)
}

/**
 * Prepara Three.js para dibujar sobre el mapa. Todas las manzanas comparten escena, en metros desde `origin`.
 * `current` dice si todavía hace falta cuando Three.js termina de llegar.
 */
async function createStage(map, origin, current, material) {
  const [THREE, { GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
    import('three'),
    import('three/addons/loaders/GLTFLoader.js'),
    import('three/addons/libs/meshopt_decoder.module.js'),
  ])
  if (!current()) throw new Error('La página perdió los gráficos mientras llegaba Three.js')
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
  const camera = new THREE.Camera()
  const models = new THREE.Group()
  const sun = new THREE.DirectionalLight('#fff', 2.5)
  sun.position.set(-1, 2, 1.5)
  const scene = new THREE.Scene().add(models, sun, new THREE.HemisphereLight('#fff', '#c9b79c', 1.5))
  const from = mercator(origin)
  // Lleva metros con +Y arriba y -Z al norte a las unidades de MapLibre.
  const toMap = new THREE.Matrix4().makeTranslation(from.x, from.y, 0)
    .scale(new THREE.Vector3(from.meter, -from.meter, from.meter))
    .multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2))
  const eye = new THREE.Vector4()
  const move = new THREE.Matrix4()
  const compiling = []
  const shared = material?.(THREE)
  if (shared) shared.userData.shared = true
  let renderer

  map.addLayer({
    id: 'manzanas', type: 'custom', renderingMode: '3d',
    onAdd(_, gl) {
      renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl })
      renderer.autoClear = false
    },
    onRemove() {
      renderer.dispose()
    },
    render(_, { defaultProjectionData }) {
      if (!models.children.length && !compiling.length) return
      const matrix = camera.projectionMatrix.fromArray(defaultProjectionData.mainMatrix).multiply(toMap)
      // MapLibre junta la lente con el lugar de la cámara. Three.js los pide aparte, o los brillos caen donde no son.
      eye.set(0, 0, 1, 0).applyMatrix4(move.copy(matrix).invert())
      camera.position.copy(eye).divideScalar(eye.w)
      matrix.multiply(move.makeTranslation(camera.position))
      renderer.resetState()
      for (const { root, done } of compiling.splice(0)) renderer.compileAsync(root, camera, scene).then(done, done)
      renderer.render(scene, camera)
    },
  })

  return {
    models,
    /** Lee un modelo y pasa sus vértices a metros, para poder subir o bajar cada edificio. */
    async read(data) {
      const { scene: root } = await loader.parseAsync(data, '')
      const meshes = []
      let anchors = []
      root.updateMatrixWorld(true)
      root.traverse(mesh => {
        anchors = mesh.userData.anchors ?? anchors
        if (!mesh.isMesh) return
        // Solo block.mjs usa el cuarto canal como luz del cielo y este diccionario de paneles.
        const { color, _panel } = mesh.geometry.attributes
        if (shared && mesh.userData.blockLook === 1 && _panel && color?.itemSize === 4 && !mesh.material.map) {
          mesh.material = shared
        }
        const geometry = mesh.geometry.clone()
        const packed = geometry.attributes.position
        const position = new THREE.BufferAttribute(new Float32Array(packed.count * 3), 3)
        for (let i = 0; i < packed.count; i++) position.setXYZ(i, packed.getX(i), packed.getY(i), packed.getZ(i))
        geometry.setAttribute('position', position).applyMatrix4(mesh.matrixWorld)
        mesh.geometry = geometry
        meshes.push({ mesh, strip: false })
        const strip = hangStrip(THREE, geometry)
        if (strip) meshes.push({ mesh: new THREE.Mesh(strip, mesh.material), strip: true })
      })
      const flat = new THREE.Group()
      const parts = meshes.map(({ mesh, strip }) => {
        const { position, _feature_id_0: building } = mesh.geometry.attributes
        const heights = Float32Array.from({ length: position.count }, (_, i) => position.getY(i))
        // Con relieve, los vértices suben. El material necesita saber a qué altura del suelo está cada uno.
        if (mesh.material === shared) mesh.geometry.setAttribute('height', new THREE.BufferAttribute(heights, 1))
        mesh.matrix.identity().decompose(mesh.position, mesh.quaternion, mesh.scale)
        flat.add(mesh)
        return { mesh, strip, position, heights, building }
      })
      return { root: flat, parts, anchors }
    },
    /** Prepara los shaders dentro de un cuadro del mapa, para que no se trabe al mostrar el modelo. */
    prepare: ({ root }) => new Promise(done => {
      compiling.push({ root, done })
      map.triggerRepaint()
    }),
    /** Suelta a quien esperaba un cuadro que ya no va a llegar. */
    release() {
      for (const { done } of compiling.splice(0)) done()
    },
    /** Apoya cada edificio en su propio suelo. Sin `anchors`, toda la manzana va a la altura de su centro. */
    settle({ centro, model }) {
      const ground = point => map.queryTerrainElevation(point) ?? 0
      const middle = ground(centro)
      const lift = model.anchors.map(anchor => ground(offset(centro, anchor)) - middle)
      const relief = Boolean(map.getTerrain())
      const settled = [relief, ...[middle, ...lift].map(height => height.toFixed(1))].join()
      if (settled === model.settled) return
      model.settled = settled
      const at = mercator(centro)
      model.root.position.set(at.x - from.x, middle * at.meter, at.y - from.y).divideScalar(from.meter)
      model.root.scale.setScalar(at.meter / from.meter)
      for (const { mesh, strip, position, heights, building } of model.parts) {
        // Un mapa plano no tapa nada bajo el suelo, así que ahí la franja no se dibuja.
        mesh.visible = relief || !strip
        for (let i = 0; i < position.count; i++) {
          position.setY(i, heights[i] + (building ? lift[building.getX(i)] ?? 0 : 0))
        }
        position.needsUpdate = true
        mesh.geometry.computeBoundingSphere()
      }
      map.triggerRepaint()
    },
  }
}

function dispose({ root }) {
  root.traverse(({ geometry, material }) => {
    geometry?.dispose()
    for (const one of [material ?? []].flat()) {
      if (one.userData.shared) continue
      for (const value of Object.values(one)) if (value?.isTexture) value.dispose()
      one.dispose()
    }
  })
}

async function download(url) {
  // Sin señal, una descarga puede quedarse colgada y ocupar su lugar para siempre.
  const response = await fetch(url, { signal: AbortSignal.timeout?.(30000) })
  if (!response.ok) throw new Error(`${url} respondió ${response.status}`)
  return response.arrayBuffer()
}

/**
 * `material` es opcional: una función que recibe Three.js y regresa un material para todos los modelos.
 * El de block-look.js los alumbra igual que look.js a las cajas.
 */
export async function addBlocks(map, layer, options = {}) {
  const { list = './manzanas.json', folder = './manzanas/', material } = options
  const blocks = Object.entries(await (await fetch(list)).json())
    .filter(([, { nivel }]) => nivel > 1)
    // Las teselas traen la clave en mayúsculas, como el INEGI.
    .map(([key, { centro }]) => ({ key, id: key.toUpperCase(), centro, failures: 0, wait: 0 }))
  // Con una tarjeta gráfica lenta se quedan las cajas.
  if (!blocks.length || slowDevice(map.getCanvas())) return
  const { source, sourceLayer } = map.getLayer(layer)
  if (!map.getSource(source).promoteId) throw new Error(`A la fuente "${source}" le falta promoteId: 'cvegeo'`)
  // Los celulares y las tabletas cargan el nivel ligero de cada modelo.
  const file = matchMedia('(any-pointer: coarse)').matches ? 'lod0.glb' : 'lod1.glb'
  let saving = savingPower()
  let downloads = 0
  let lost = false
  let timer
  let stage
  let ready

  // La caja se va en el mismo cuadro en que llega el modelo. Un filtro rehace las teselas y deja huecos.
  for (const name of ['fill-extrusion-height', 'fill-extrusion-base']) {
    const value = map.getPaintProperty(layer, name) ?? 0
    if (JSON.stringify(value).includes('["zoom"]')) throw new Error(`${name} no puede depender del zoom`)
    map.setPaintProperty(layer, name, ['case', ['boolean', ['feature-state', 'modelo'], false], AWAY, value])
  }
  function swap(block, modelo) {
    block.shown = modelo
    if (modelo) ready.models.add(block.model.root)
    else ready.models.remove(block.model.root)
    map.setFeatureState({ source, sourceLayer, id: block.id }, { modelo })
    map.triggerRepaint()
  }
  function openStage(origin) {
    const opening = createStage(map, origin, () => stage === opening, material)
    // Si Three.js no llegó, la siguiente manzana lo pide de nuevo.
    opening.catch(() => { if (stage === opening) stage = undefined })
    return opening
  }
  async function load(block) {
    // Three.js llega con la primera manzana y no al abrir la página.
    const current = stage ??= openStage(block.centro)
    const [loaded, data] = await Promise.all([current, download(`${folder}${block.key}/${file}`)])
    const model = await loaded.read(data)
    // Mientras llegaba, alguien pudo alejarse, o el celular quitarle los gráficos a la página.
    if (stage === current) await loaded.prepare(model)
    if (stage !== current || !block.near) return dispose(model)
    ready = loaded
    block.model = model
  }
  function update() {
    if (lost) return
    const center = map.getCenter()
    const zoom = map.getZoom()
    const view = map.getBounds()
    const inside = ({ meters }, limit) => !saving && zoom >= limit.zoom && meters < limit.meters
    for (const block of blocks) {
      const point = { lng: block.centro[0], lat: block.centro[1] }
      block.meters = center.distanceTo(point)
      // Primero lo que está a la vista y luego lo más cercano. Las que ya cargaron tienen ventaja.
      block.order = block.meters + (view.contains(point) ? 0 : KEEP.meters) - (block.model ? 60 : 0)
      block.near = false
    }
    const near = blocks.filter(block => inside(block, KEEP)).sort((a, b) => a.order - b.order).slice(0, MOST)
    for (const block of near) block.near = true
    for (const block of blocks) {
      if (!block.near) block.failures = block.wait = 0
      if (!block.model) continue
      if (!block.near) {
        if (block.shown) swap(block, false)
        dispose(block.model)
        block.model = undefined
      } else if (!block.shown && inside(block, SHOW)) {
        ready.settle(block)
        swap(block, true)
      }
    }
    const next = near.filter(({ model, busy, wait }) => !model && !busy && wait <= Date.now())
    for (const block of next.slice(0, DOWNLOADS - downloads)) {
      block.busy = true
      downloads++
      load(block).then(() => { block.failures = 0 }, error => {
        const pause = RETRIES[block.failures++] ?? Infinity
        block.wait = Date.now() + pause
        if (pause < Infinity) setTimeout(update, pause)
        console.warn(`La manzana ${block.key} se queda como caja${pause < Infinity ? ' por ahora' : ''}:`, error)
      }).finally(() => {
        block.busy = false
        downloads--
        update()
      })
    }
  }

  // Carga desde que el mapa se mueve hacia una manzana, y no hasta que llega.
  map.on('move', () => {
    timer ??= setTimeout(() => {
      timer = undefined
      update()
    }, 200)
  })
  map.on('moveend', update)
  // El relieve puede llegar después que el modelo.
  map.on('idle', () => {
    for (const block of blocks) if (block.shown) ready.settle(block)
  })
  // El ahorro de batería va y viene. Se pregunta otra vez cuando alguien regresa a la página.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    saving = savingPower()
    update()
  })
  // Mientras la página está en segundo plano, un celular puede quitarle los gráficos y devolverlos después.
  // MapLibre recupera sus capas, pero no esta, así que los modelos se cargan de nuevo.
  map.on('webglcontextlost', () => {
    lost = true
    stage?.then(({ release }) => release(), () => {})
    stage = ready = undefined
    for (const block of blocks) {
      block.model = undefined
      block.shown = false
    }
  })
  map.on('webglcontextrestored', () => map.once('idle', () => {
    lost = false
    if (map.getLayer('manzanas')) map.removeLayer('manzanas')
    for (const { id } of blocks) map.setFeatureState({ source, sourceLayer, id }, { modelo: false })
    // MapLibre 6.23.1 deja manchas blancas en el suelo con relieve. Se quitan al ponerlo de nuevo.
    const relief = map.getTerrain()
    if (relief) map.setTerrain(null).setTerrain(relief)
    update()
  }))
  update()
  return blocks
}
