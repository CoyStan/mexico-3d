/**
 * Dice, antes de cargar más detalle, si este equipo está para eso.
 *
 * Al abrir la página no cuenta cuadros por segundo. Sin nada que mover, un celular lento también dibuja 60. Un
 * iPhone que ahorra batería baja a 30 aunque sea rápido. Y cuando el detalle ya se trabó, es tarde para decidir.
 *
 * Los cuenta después, solo mientras el mapa se mueve. Si no alcanza, keepPace baja la resolución y lo recuerda,
 * para que la próxima visita empiece ligera.
 */

/** Las tarjetas gráficas lentas, por su nombre. Solo Android y ChromeOS dicen el modelo. */
export function weakGpu(name, android, memory) {
  // Sin tarjeta gráfica dibuja el procesador, en cualquier sistema.
  if (/SwiftShader|llvmpipe|softpipe|Basic Render|Software/i.test(name)) return true
  if (!android) return false
  const adreno = Number(/Adreno\D*(\d{3})/i.exec(name)?.[1])
  if (adreno < 615 || (adreno >= 700 && adreno < 710)) return true
  if (adreno < 700 || adreno >= 720) return false
  if (/Immortalis|Mali-G7[12]\d\b|Mali-G9\d\d|Xclipse\s*9\d\d|PowerVR\s*D-Series|\bDXT/i.test(name)) return false
  // Los mismos Mali-G68 y G7x son lentos o rápidos según cuántos núcleos traen.
  const [, family, model, cores = 0] = /Mali-G([67])(\d)\b\D*(\d+)?/i.exec(name) ?? []
  if (family + model >= '68' && cores >= (family === '6' ? 4 : 10)) return false
  if (/Mali-(T\d|G[3-6]\d\b)|PowerVR|\bBXM|\bGE8\d{3}/i.test(name)) return true
  // De un modelo desconocido decide la memoria. Chrome la redondea y otros navegadores no la dicen.
  return memory <= 4
}

// Dónde queda anotado que este equipo resultó lento, y por cuántos días.
const NOTE = 'mexico-3d-lento'
const DAYS = 14

function readNote() {
  try {
    return JSON.parse(localStorage.getItem(NOTE)) ?? {}
  } catch {
    return {}
  }
}

function writeNote(note) {
  try {
    localStorage.setItem(NOTE, JSON.stringify(note))
  } catch {
    // Hay quien no deja guardar nada. Entonces cada visita empieza sin saberlo.
  }
}

/** Si la tarjeta gráfica que dibuja este canvas es lenta, por su nombre o por cómo le fue en otra visita. */
export function slowDevice(canvas) {
  if (Date.now() - (readNote().slow ?? 0) < DAYS * 86400000) return true
  const gl = canvas.getContext('webgl2')
  const info = gl?.getExtension('WEBGL_debug_renderer_info')
  const name = String(gl?.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) || '')
  return weakGpu(name, /Android|CrOS/i.test(navigator.userAgent), navigator.deviceMemory)
}

/**
 * Si un iPhone o iPad ahorra batería o está muy caliente. En esos casos WebKit no deja que la página
 * inicie un video, ni siquiera mudo. Se le pide a uno sin archivo, así que no descarga nada, y se pausa
 * enseguida. Un audio mudo sí puede iniciar: si tampoco lo hace, el motivo es otro y no hay respuesta.
 * Tampoco la hay en Android, en una página oculta ni dentro de otra app.
 */
export function savingPower() {
  const { platform, maxTouchPoints, userAgent } = navigator
  const apple = /iPad|iPhone|iPod/.test(platform) || (platform === 'MacIntel' && maxTouchPoints > 1)
  if (!apple || !/Safari\//.test(userAgent) || document.visibilityState !== 'visible') return
  const starts = type => {
    const media = document.createElement(type)
    media.muted = true
    media.setAttribute('playsinline', '')
    const playing = media.play()
    const started = !media.paused
    playing?.catch(() => {})
    media.pause()
    return started
  }
  if (starts('video')) return false
  if (starts('audio')) return true
}

// Cuántos milisegundos tarda un cuadro que ya se ve trabado, y uno que va parejo. En medio queda el iPhone que
// ahorra batería, con 33.
const SLOW = 40
const SMOOTH = 24
// Decide con un segundo de movimiento y no menos de 8 cuadros. Para subir hacen falta cinco segundos parejos.
const ENOUGH = { milliseconds: 1000, frames: 8 }
const PATIENCE = 5

/**
 * Cuida que el mapa se mueva parejo. Llámala una vez, cuando la ciudad ya cargó.
 *
 * Si va trabado baja la resolución un paso, y después otro. De 2 píxeles por punto llega hasta 1.25, y de 1.5
 * hasta 1. Si después va parejo un buen rato, la sube otra vez. Si al subir se traba de nuevo, la baja y ahí se
 * queda, para no ir y venir.
 */
export function keepPace(map) {
  const most = map.getPixelRatio()
  const least = most > 1.5 ? 1.25 : 1
  const ratios = [most, ...[1.5, 1.25, 1].filter(ratio => ratio < most && ratio >= least)]
  let now = 0
  let wanted = 0
  let waits = []
  let smooth = 0
  let rose = false
  let noted = false
  let timer

  // Lo que tarda en llegar el siguiente cuadro. Medir de un dibujo al otro haría lento a quien mueve el dedo
  // despacio.
  map.on('render', () => {
    if (!map.isMoving()) return
    const start = document.timeline?.currentTime ?? performance.now()
    requestAnimationFrame(next => waits.push(next - start))
  })

  function judge() {
    const total = waits.reduce((sum, wait) => sum + wait, 0)
    if (total < ENOUGH.milliseconds || waits.length < ENOUGH.frames) return
    const typical = waits.sort((a, b) => a - b)[waits.length >> 1]
    waits = []
    // Iba a bajar, pero no hubo un momento quieto. Cuenta lo más reciente.
    if (wanted > now) wanted = now
    if (typical > SLOW) {
      smooth = 0
      // Con menos resolución sigue trabado, o ya no hay más que bajar: le sobra detalle.
      if ((now > 0 || ratios.length === 1) && !noted) {
        noted = true
        writeNote({ slow: Date.now(), times: (readNote().times ?? 0) + 1 })
      }
      if (now < ratios.length - 1) wanted = now + 1
    } else if (typical > SMOOTH) {
      smooth = 0
    } else if (++smooth === PATIENCE) {
      smooth = 0
      if (now > 0 && !rose) wanted = now - 1
      // Anotado como lento, va parejo. Pudo ser el calor u otra app, así que se le da otra oportunidad. Solo una.
      if (now === 0 && !noted && readNote().times === 1) writeNote({ times: 1 })
    }
  }

  // Cambiar la resolución interrumpe un arrastre, así que espera a que el mapa lleve un momento quieto.
  function settle({ originalEvent } = {}) {
    clearTimeout(timer)
    if (originalEvent?.touches?.length) return
    timer = setTimeout(() => {
      if (wanted === now || map.isMoving()) return
      if (wanted < now) rose = true
      now = wanted
      map.setPixelRatio(ratios[now])
      map.redraw()
    }, 400)
  }
  for (const start of ['movestart', 'touchstart', 'mousedown']) map.on(start, () => clearTimeout(timer))
  for (const end of ['touchend', 'mouseup']) map.on(end, settle)
  map.on('moveend', event => {
    judge()
    settle(event)
  })
}
