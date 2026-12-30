/**
 * Dice, antes de cargar más detalle, si este equipo está para eso.
 *
 * No cuenta cuadros por segundo. Sin nada que mover, un celular lento también dibuja 60. Un iPhone que
 * ahorra batería baja a 30 aunque sea rápido. Y cuando el detalle ya se trabó, es tarde para decidir.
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

/** Si la tarjeta gráfica que dibuja este canvas es lenta. */
export function slowDevice(canvas) {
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
