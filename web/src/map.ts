import { Map as Atlas, Marker, NavigationControl, Popup, ScaleControl } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import type { City } from './main'
import { cityText, getDict } from './i18n'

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

interface Box { left: number, right: number, top: number, bottom: number }
interface Pin {
  element: HTMLElement
  center: [number, number]
  group: City[]
  /** Proyectos de marcadores que en este zoom caen casi en el mismo punto. */
  nearby: City[]
  width: number
  height: number
  side: '' | 'right' | 'left' | 'dot'
}

export function renderMap(container: HTMLElement, cities: City[]) {
  // 512 pixels per world at zoom zero. Allow for latitude in Web Mercator.
  const overview = () => Math.log2(Math.max(1, Math.min(container.clientWidth / 35, container.clientHeight / 23.5)) * 360 / 512)
  const center: [number, number] = [-102.5, 23.2]
  const map = new Atlas({
    container, center, zoom: overview(), minZoom: overview(), maxZoom: 6.3,
    trackResize: false, dragRotate: false, pitchWithRotate: false, touchPitch: false, attributionControl: false,
    maxBounds: [[-140, 0], [-65, 45]],
    style: {
      version: 8,
      sources: {
        earth: { type: 'image', url: './mexico.webp', coordinates: [[-140, 45], [-65, 45], [-65, 0], [-140, 0]] },
      },
      layers: [{ id: 'relieve', type: 'raster', source: 'earth', paint: { 'raster-fade-duration': 0 } }],
    },
  })
  map.touchZoomRotate.disableRotation()
  map.addControl(new NavigationControl({ showCompass: false }), 'top-left')
  map.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left')
  const popup = new Popup({ anchor: 'bottom', offset: 23, maxWidth: '260px', focusAfterOpen: false, className: 'projects' })
  // A hidden container would make MapLibre substitute its default 400 px canvas.
  const observer = new ResizeObserver(() => {
    if (!container.clientWidth || !container.clientHeight) return
    const national = map.getZoom() <= map.getMinZoom() + 0.01
    map.resize()
    map.setMinZoom(overview())
    if (national) map.jumpTo({ center, zoom: overview() })
    measure()
  })
  observer.observe(container)
  map.on('remove', () => observer.disconnect())
  document.querySelector<HTMLElement>('#reset')!.onclick = () => {
    popup.remove()
    map.flyTo({ center, zoom: overview(), duration: 850 })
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
    const pin: Pin = { element: button, center: city.center, group, nearby: [], width: 0, height: 0, side: '' }
    button.onclick = event => {
      event.stopPropagation()
      const list = document.createElement('div')
      for (const item of [...group, ...pin.nearby]) {
        const a = document.createElement('a')
        a.href = '#proyecto-' + item.id
        a.textContent = cityText(item).name + ' ↓'
        a.onclick = () => popup.remove()
        list.append(a)
      }
      map.flyTo({ center: city.center, zoom: 5.65, offset: [0, 50], duration: 950 })
      popup.setLngLat(city.center).setDOMContent(list).addTo(map)
    }
    new Marker({ element: button, anchor: 'left', offset: [-11, 0] }).setLngLat(city.center).addTo(map)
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
    element.textContent = sea ? seaText(name) : name
    element.className = sea ? 'sea' : 'town'
    container.append(element)
    return { element, rawName: name, sea, lng, lat, zoom, width: 0, height: 0 }
  })
  let width = 0
  let height = 0
  let controls: Box[] = []
  // Lee tamaños solo al cargar, al cambiar de fuente o de ventana. Al mover el mapa no se consulta el DOM.
  function measure() {
    for (const pin of pins) {
      pin.element.hidden = false
      pin.element.className = pin.element.className.replace(/ (left|dot)\b/g, '')
      pin.side = 'right'
    }
    const origin = container.getBoundingClientRect()
    width = origin.width
    height = origin.height
    for (const item of [...pins, ...names]) {
      item.width = item.element.offsetWidth
      item.height = item.element.offsetHeight
    }
    controls = [...document.querySelectorAll('#reset, .maplibregl-ctrl-group, .maplibregl-ctrl-scale')].map(element => {
      const box = element.getBoundingClientRect()
      const left = box.left - origin.left
      // La escala cambia de ancho con el zoom; mide 100 px como máximo.
      const right = element.classList.contains('maplibregl-ctrl-scale') ? left + 100 : box.right - origin.left
      return { left, right, top: box.top - origin.top, bottom: box.bottom - origin.top }
    })
    place()
  }
  function place() {
    const zoom = map.getZoom()
    const taken = [...controls]
    const fits = (box: Box) => box.left > 0 && box.right < width && box.top > 0 && box.bottom < height &&
      !taken.some(other => box.right > other.left && box.left < other.right && box.top < other.bottom && box.bottom > other.top)

    const shown: { pin: Pin, x: number, y: number }[] = []
    for (const pin of pins) {
      const { x, y } = map.project(pin.center)
      pin.nearby = []
      const same = shown.find(other => Math.hypot(other.x - x, other.y - y) < 10)
      if (same) same.pin.nearby.push(...pin.group)
      else shown.push({ pin, x, y })
      if (pin.element.hidden !== Boolean(same)) pin.element.hidden = Boolean(same)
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
      if (side !== pin.side) {
        pin.element.classList.toggle('left', side === 'left')
        pin.element.classList.toggle('dot', side === 'dot')
        pin.side = side
      }
      const label = getDict().map.viewProjects + [...pin.group, ...pin.nearby].map(item => cityText(item).name).join(', ')
      if (pin.element.title !== label) {
        pin.element.title = label
        pin.element.setAttribute('aria-label', label)
      }
    }

    for (const name of names) {
      const { x, y } = map.project([name.lng, name.lat])
      const box = { left: x - name.width / 2, right: x + name.width / 2, top: y - name.height, bottom: y }
      const visible = zoom >= name.zoom && fits({ left: box.left - 6, right: box.right + 6, top: box.top - 5, bottom: box.bottom + 5 })
      const visibility = visible ? 'visible' : 'hidden'
      if (name.element.style.visibility !== visibility) name.element.style.visibility = visibility
      if (visible) {
        name.element.style.transform = 'translate(' + Math.round(box.left) + 'px,' + Math.round(box.top) + 'px)'
        taken.push(box)
      }
    }
  }
  map.on('move', place)
  map.on('load', measure)
  document.fonts.ready.then(measure)

  return {
    updateLocale() {
      popup.remove()
      for (const item of names) {
        if (item.sea) item.element.textContent = seaText(item.rawName)
      }
      measure()
    },
  }
}
