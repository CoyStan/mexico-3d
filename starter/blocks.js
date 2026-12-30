/**
 * Cambia las cajas de una manzana por su modelo cuando alguien se acerca y las regresa cuando se aleja.
 * Es opcional. Necesita MapLibre 5, Three.js y teselas hechas con city_starter.py --blocks.
 */
import { savingPower, slowDevice } from './device.js'

// En un celular, una ventana de un metro mide unos 5 píxeles a 250 m de la cámara, cerca del zoom 18.
// De ahí en adelante, un modelo y una caja casi se ven igual.
const ZOOM = 18
const METERS = 250

/** Prepara Three.js para dibujar sobre el mapa. Devuelve una función que carga un modelo con su luz. */
async function createStage(map, shown) {
  const [THREE, { GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
    import('three'),
    import('three/addons/loaders/GLTFLoader.js'),
    import('three/addons/libs/meshopt_decoder.module.js'),
  ])
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
  const camera = new THREE.Camera()
  let renderer

  /** Lleva metros con +Y arriba y -Z al norte a las unidades de MapLibre. */
  function place([lng, lat], altitude) {
    const radians = Math.PI / 180
    const scale = 1 / (2 * Math.PI * 6371008.8 * Math.cos(lat * radians))
    const y = 0.5 - Math.log(Math.tan(Math.PI / 4 + lat * radians / 2)) / (2 * Math.PI)
    return new THREE.Matrix4().makeTranslation(0.5 + lng / 360, y, altitude * scale)
      .scale(new THREE.Vector3(scale, -scale, scale))
      .multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2))
  }
  map.addLayer({
    id: 'manzanas', type: 'custom', renderingMode: '3d',
    onAdd(_, gl) {
      renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl })
      renderer.autoClear = false
    },
    render(_, { defaultProjectionData }) {
      for (const { scene, centro } of shown.values()) {
        // El relieve puede llegar después que el modelo.
        const ground = map.queryTerrainElevation(centro) ?? 0
        camera.projectionMatrix.fromArray(defaultProjectionData.mainMatrix).multiply(place(centro, ground))
        renderer.resetState()
        renderer.render(scene, camera)
      }
    },
  })
  return async url => {
    const { scene: model } = await loader.loadAsync(url)
    const sun = new THREE.DirectionalLight('#fff', 2.5)
    sun.position.set(-1, 2, 1.5)
    return new THREE.Scene().add(model, sun, new THREE.HemisphereLight('#fff', '#c9b79c', 1.5))
  }
}

function dispose(scene) {
  scene.traverse(({ geometry, material }) => {
    geometry?.dispose()
    for (const one of [material ?? []].flat()) {
      for (const value of Object.values(one)) if (value?.isTexture) value.dispose()
      one.dispose()
    }
  })
}

export async function addBlocks(map, layer, { list = './manzanas.json', folder = './manzanas/' } = {}) {
  const blocks = Object.entries(await (await fetch(list)).json()).filter(([, { nivel }]) => nivel > 1)
  // Con una tarjeta gráfica lenta se quedan las cajas.
  if (!blocks.length || slowDevice(map.getCanvas())) return
  // Los celulares y las tabletas cargan el nivel ligero de cada modelo.
  const file = matchMedia('(any-pointer: coarse)').matches ? 'lod0.glb' : 'lod1.glb'
  const filter = map.getFilter(layer)
  const near = new Set()
  const shown = new Map()
  let saving = savingPower()
  let stage

  /** Quita del mapa las cajas de las manzanas que ya muestran su modelo. */
  function hideBoxes() {
    const boxes = ['!', ['in', ['get', 'cvegeo'], ['literal', [...shown.keys()]]]]
    map.setFilter(layer, filter ? ['all', filter, boxes] : boxes)
    map.triggerRepaint()
  }
  async function show(key, centro) {
    // Three.js llega con la primera manzana y no al abrir la página.
    stage ??= createStage(map, shown)
    const load = await stage
    const scene = await load(`${folder}${key}/${file}`)
    // Mientras llegaba, alguien pudo alejarse, o irse y volver.
    if (!near.has(key) || shown.has(key)) return dispose(scene)
    shown.set(key, { scene, centro })
    hideBoxes()
  }
  function hide(key) {
    if (!shown.has(key)) return
    dispose(shown.get(key).scene)
    shown.delete(key)
    hideBoxes()
  }
  function update() {
    const close = !saving && map.getZoom() >= ZOOM
    for (const [key, { centro }] of blocks) {
      const inside = close && map.getCenter().distanceTo({ lng: centro[0], lat: centro[1] }) < METERS
      if (inside && !near.has(key)) {
        near.add(key)
        show(key, centro).catch(error => console.warn(`La manzana ${key} se queda como caja:`, error))
      } else if (!inside && near.delete(key)) hide(key)
    }
  }

  // El ahorro de batería va y viene. Se pregunta otra vez cuando alguien regresa a la página.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    saving = savingPower()
    update()
  })
  map.on('moveend', update)
  update()
}
