import type { City } from './main'
import { createCamera, loadMotion } from './camera'
import { listenGestures } from './gestures'
import { cityText, getDict } from './i18n'
import { mercator, NATIONAL, OPENING, pixelsPerDegree, WHOLE } from './view'

const labels: [string, number, number, number?][] = [
  ['Monterrey', -100.31, 25.69], ['Guadalajara', -103.35, 20.67],
  ['Mérida', -89.62, 20.97], ['Chihuahua', -106.07, 28.63],
  ['Tijuana', -117.04, 32.51], ['Hermosillo', -110.96, 29.07],
  ['Oaxaca', -96.73, 17.07], ['Morelia', -101.19, 19.7, 3.7],
  ['Veracruz', -96.14, 19.17, 3.7], ['Acapulco', -99.89, 16.85, 3.7],
  ['La Paz', -110.31, 24.14, 3.6], ['Ciudad Juárez', -106.48, 31.74, 3.6],
  ['Culiacán', -107.39, 24.81, 3.7], ['Durango', -104.65, 24.03, 3.7],
  ['Tampico', -97.86, 22.23, 3.7], ['Cancún', -86.85, 21.16, 3.7],
  ['Tuxtla Gutiérrez', -93.12, 16.75, 3.7], ['León', -101.68, 21.12, 3.7],
  ['Torreón', -103.43, 25.54, 3.6], ['Puebla', -98.21, 19.04, 6],
  ['Golfo de México', -92.2, 24.8], ['Océano Pacífico', -111, 18.5],
]
/** Píxeles por grado al volar a una ciudad. */
const CITY_SCALE = pixelsPerDegree(5.65)

interface Box { left: number, right: number, top: number, bottom: number }
interface Pin {
  element: HTMLElement
  /** En grados, como en view.ts. */
  x: number
  y: number
  group: City[]
  /** Proyectos de marcadores que en este zoom caen casi en el mismo punto. */
  nearby: City[]
  width: number
  height: number
  side: 'right' | 'left' | 'dot' | 'hidden'
  label: string
}

/** El nombre que muestra el cursor y el que leen los lectores de pantalla. */
function describe(element: HTMLElement, text: string) {
  element.title = text
  element.setAttribute('aria-label', text)
}

export function renderMap(container: HTMLElement, cities: City[]) {
  const camera = createCamera(draw)
  const { size } = camera

  // El HTML ya muestra la vista nacional. El lienzo la cubre la primera vez que el mapa se mueve.
  const opening = container.querySelector('img')!
  const canvas = document.createElement('canvas')
  const pen = canvas.getContext('2d')!
  canvas.tabIndex = 0
  canvas.setAttribute('role', 'region')
  container.append(canvas)
  let moved = false
  let whole: ImageBitmap | undefined
  let loading: Promise<void> | undefined
  /** Pide lo que hace falta para moverse: primero GSAP, que un vuelo espera, y luego la imagen completa. */
  function prepare() {
    loading ??= loadMotion().catch(() => {})
      .then(() => fetch('./mexico.webp'))
      .then(response => response.blob())
      .then(blob => createImageBitmap(blob))
      .then(image => {
        whole = image
        camera.redraw()
      })
      .catch(() => { loading = undefined })
  }

  const area = container.parentElement!
  const reset = area.querySelector<HTMLElement>('#reset')!
  const controls = area.querySelector<HTMLElement>('.zoom')!
  const [zoomIn, zoomOut] = controls.querySelectorAll('button')
  const ruler = area.querySelector<HTMLElement>('.scale')!
  const popup = area.querySelector<HTMLElement>('.projects')!
  const links = popup.querySelector('div')!
  const close = popup.querySelector('button')!
  let distance = ''
  let selected: Pin | undefined
  function select(pin?: Pin) {
    selected = pin
    popup.hidden = !pin
    camera.redraw()
  }
  zoomIn.onclick = () => camera.zoom(1, .5)
  zoomOut.onclick = () => camera.zoom(-1, .5)
  close.onclick = container.onclick = () => select()
  reset.onclick = () => {
    select()
    camera.fly(camera.national(), .85, 'sine.inOut')
  }

  const groups = new Map<string, City[]>()
  for (const city of cities) {
    const key = city.center.join(',')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(city)
  }
  // Primero las ciudades con más proyectos: su nombre gana el espacio.
  const pins: Pin[] = []
  for (const group of [...groups.values()].sort((a, b) => b.length - a.length)) {
    const city = group[0]
    const button = document.createElement('button')
    button.className = 'pin'
    button.textContent = city.state === 'Ciudad de México' ? 'CDMX' : city.name.split(/ · |: /)[0].replace(/( en)? 3D$/, '')
    const pin: Pin = {
      element: button, x: city.center[0], y: mercator(city.center[1]), group, nearby: [],
      width: 0, height: 0, side: 'right', label: '',
    }
    button.onclick = event => {
      event.stopPropagation()
      links.replaceChildren(...[...group, ...pin.nearby].map(item => {
        const a = document.createElement('a')
        a.href = '#proyecto-' + item.id
        a.textContent = cityText(item).name + ' ↓'
        a.onclick = () => select()
        return a
      }))
      select(pin)
      links.scrollTop = 0
      // La ciudad queda 50 px abajo del centro, para que arriba quepa la lista.
      camera.fly({ x: pin.x, y: pin.y + 50 / CITY_SCALE, span: size.width / CITY_SCALE }, .95)
    }
    container.append(button)
    pins.push(pin)
  }

  const seaText = (name: string) => {
    const dict = getDict()
    if (name === 'Golfo de México') return dict.map.gulf
    if (name === 'Océano Pacífico') return dict.map.pacific
    return name
  }
  const names = labels.map(([name, lng, lat, zoom = 0]) => {
    const element = document.createElement('span')
    const sea = name.includes(' ') && /^(Océano|Golfo)/.test(name)
    element.textContent = name
    element.className = sea ? 'sea' : 'town'
    element.style.visibility = 'hidden'
    container.append(element)
    return { element, rawName: name, sea, x: lng, y: mercator(lat), scale: pixelsPerDegree(zoom), width: 0, height: 0, visible: false }
  })

  let fixed: Box[] = []
  // Lee tamaños solo al cargar, al cambiar de fuente, de idioma o de ventana. Al mover el mapa no se consulta el DOM.
  function measure() {
    const origin = container.getBoundingClientRect()
    if (!origin.width || !origin.height) return
    for (const pin of pins) setSide(pin, 'right')
    for (const item of [...pins, ...names]) {
      item.width = item.element.offsetWidth
      item.height = item.element.offsetHeight
    }
    fixed = [reset, controls, ruler].map(element => {
      const box = element.getBoundingClientRect()
      const left = box.left - origin.left
      // La escala cambia de ancho con el zoom; mide 100 px como máximo.
      const right = element === ruler ? left + 100 : box.right - origin.left
      return { left, right, top: box.top - origin.top, bottom: box.bottom - origin.top }
    })
    if (origin.width !== size.width || origin.height !== size.height) camera.resize(origin.width, origin.height)
    canvas.width = Math.ceil(size.width * devicePixelRatio)
    canvas.height = Math.ceil(size.height * devicePixelRatio)
    canvas.style.width = canvas.width / devicePixelRatio + 'px'
    canvas.style.height = canvas.height / devicePixelRatio + 'px'
    // Sin unidades cqw, como en Safari 15, la imagen del HTML se queda sin su ancho.
    if (!CSS.supports('width: 1cqw')) opening.style.width = OPENING * camera.scale() + 'px'
    pen.scale(devicePixelRatio, devicePixelRatio)
    // Sin esto, las fronteras se ven ásperas al achicar la imagen.
    pen.imageSmoothingQuality = 'medium'
    draw()
  }

  /** Dibuja el mapa y todo lo que lleva encima. No consulta el DOM. */
  function draw(moving = false) {
    drawPicture()
    // En reposo todo queda en píxeles enteros, para que el texto se vea nítido.
    placeLabels(moving ? value => value : Math.round)
    drawRuler()
    zoomIn.disabled = camera.isClosest()
    zoomOut.disabled = camera.isWidest()
  }
  function drawPicture() {
    if (!moved) {
      if (camera.isNational()) return
      moved = true
      opening.style.visibility = 'hidden'
      prepare()
    }
    const scale = camera.scale()
    pen.clearRect(0, 0, size.width, size.height)
    if (whole) {
      const corner = camera.project({ x: WHOLE.west, y: WHOLE.north })
      pen.drawImage(whole, corner.x, corner.y, (WHOLE.east - WHOLE.west) * scale, (WHOLE.north - WHOLE.south) * scale)
    } else if (opening.naturalWidth) {
      const middle = camera.project(NATIONAL)
      const width = OPENING * scale
      const height = width * opening.naturalHeight / opening.naturalWidth
      pen.drawImage(opening, middle.x - width / 2, middle.y - height / 2, width, height)
    }
  }
  function placeLabels(snap: (value: number) => number) {
    const taken = [...fixed]
    const fits = (box: Box) => box.left > 0 && box.right < size.width && box.top > 0 && box.bottom < size.height &&
      !taken.some(other => box.right > other.left && box.left < other.right && box.top < other.bottom && box.bottom > other.top)

    const shown: { pin: Pin, x: number, y: number }[] = []
    for (const pin of pins) {
      const { x, y } = camera.project(pin)
      pin.nearby = []
      const same = shown.find(other => Math.hypot(other.x - x, other.y - y) < 22)
      if (same) {
        same.pin.nearby.push(...pin.group)
        setSide(pin, 'hidden')
      } else shown.push({ pin, x, y })
    }
    for (const { x, y } of shown) taken.push({ left: x - 15, right: x + 15, top: y - 15, bottom: y + 15 })
    for (const { pin, x, y } of shown) {
      // Dos etiquetas pueden rozarse 3 px arriba y abajo sin taparse el texto.
      const top = y - pin.height / 2 + 3
      const bottom = y + pin.height / 2 - 3
      const right = { left: x + 15, right: x - 11 + pin.width, top, bottom }
      const left = { left: x + 11 - pin.width, right: x - 15, top, bottom }
      const side = fits(right) ? 'right' : fits(left) ? 'left' : 'dot'
      if (side !== 'dot') taken.push(side === 'right' ? right : left)
      setSide(pin, side)
      pin.element.style.transform = 'translate(0, -50%) translate(' + snap(x - 11) + 'px,' + snap(y) + 'px)'
      const label = getDict().map.viewProjects + [...pin.group, ...pin.nearby].map(item => cityText(item).name).join(', ')
      if (pin.label !== label) describe(pin.element, pin.label = label)
    }

    for (const name of names) {
      const { x, y } = camera.project(name)
      const box = { left: x - name.width / 2, right: x + name.width / 2, top: y - name.height, bottom: y }
      const visible = camera.scale() >= name.scale && fits({ left: box.left - 6, right: box.right + 6, top: box.top - 5, bottom: box.bottom + 5 })
      if (name.visible !== visible) name.element.style.visibility = visible ? 'visible' : 'hidden'
      name.visible = visible
      if (visible) {
        name.element.style.transform = 'translate(' + snap(box.left) + 'px,' + snap(box.top) + 'px)'
        taken.push(box)
      }
    }

    if (selected) {
      const { x, y } = camera.project(selected)
      popup.style.transform = 'translate(-50%, -100%) translate(' + snap(x) + 'px,' + snap(y - 33) + 'px)'
    }
  }
  function setSide(pin: Pin, side: Pin['side']) {
    if (pin.side !== side) pin.element.className = 'pin ' + side
    pin.side = side
  }
  /** La escala: la distancia redonda más grande que cabe en 100 px a la mitad del mapa. */
  function drawRuler() {
    const km = camera.kilometers(100)
    const power = 10 ** Math.floor(Math.log10(km))
    const round = power * [5, 3, 2, 1].find(digit => digit * power <= km)!
    ruler.style.width = Math.round(100 * round / km) + 'px'
    if (distance !== round + ' km') ruler.textContent = distance = round + ' km'
  }
  function writeTexts() {
    const { map } = getDict()
    canvas.setAttribute('aria-label', map.aria)
    describe(zoomIn, map.zoomIn)
    describe(zoomOut, map.zoomOut)
    close.setAttribute('aria-label', map.close)
    for (const item of names) {
      if (item.sea) item.element.textContent = seaText(item.rawName)
    }
  }

  writeTexts()
  measure()
  listenGestures(container, camera)
  area.addEventListener('pointerenter', prepare)
  area.addEventListener('focusin', prepare)
  // Si el foco llega a un marcador fuera de la vista, el navegador recorre el recuadro para mostrarlo.
  area.addEventListener('scroll', () => area.scrollTo(0, 0))
  canvas.addEventListener('contextrestored', measure)
  opening.addEventListener('load', camera.redraw)
  // La primera medida ya pidió las fuentes; cuando llegan, los nombres cambian de tamaño.
  document.fonts.ready.then(measure)
  new ResizeObserver(([{ contentRect }]) => {
    if (contentRect.width !== size.width || contentRect.height !== size.height) measure()
  }).observe(container)

  return {
    updateLocale() {
      select()
      writeTexts()
      measure()
    },
  }
}
