# Luz y materiales (opcional) · Light and materials (optional)

[Español](#español) · [English](#english) · [Código / Code](#código--code)

---

## Español

La luz se nota más que el detalle. Una caja bien iluminada ya parece una casa, y un modelo fino con mala luz parece de plástico. Nada de esto es requisito para registrar tu ciudad.

Cada técnica dice qué hacer en tres casos. **Poca potencia** quiere decir una tarjeta gráfica lenta, o un iPhone o iPad que ahorra batería. [`device.js`](../starter/device.js) lo reconoce antes de descargar algo pesado. No lo decidas contando cuadros: en reposo un celular lento también dibuja 60 por segundo, y un iPhone rápido que ahorra batería baja a 30.

No reconoce el ahorro de batería en Android ni dentro de otra app, ni un iPhone viejo que no está ahorrando. Por eso conviene que la versión de celular ya sea ligera. Si de todos modos se mueve trabada, `keepPace` lo nota y lo recuerda para la próxima visita.

| Técnica | Qué aporta | Computadora | Celular | Poca potencia | Costo |
| --- | --- | --- | --- | --- | ---: |
| [Luz de sol y de cielo](#1-sol-cielo-y-oclusión-en-las-cajas) | Volumen, y sombras que no son negras | sí | sí | **sí** | casi nada |
| [Cielo y horizonte](#1-sol-cielo-y-oclusión-en-las-cajas) | Fondo detrás de la ciudad al inclinar la vista 70° o más. Sin él queda un hueco | sí | sí | **sí** | casi nada |
| [Oclusión ambiental](#1-sol-cielo-y-oclusión-en-las-cajas) (*ambient occlusion*) | Asienta las casas en el piso | sí | sí | **sí** | casi nada |
| [Ruido procedural](#2-ruido-procedural) (*procedural noise*) | Muros y azoteas con textura, sin descargar imágenes | sí | sí | **no** | 17 % |
| [Vidrio que refleja el cielo](#3-vidrio-que-refleja-el-cielo), en vez de un mapa de rugosidad (*roughness map*) | Ventanas que se leen como ventanas | sí | sí | **no** | 3 % |
| [Luz a través de hojas y toldos](#4-luz-a-través-de-hojas-y-toldos) (*subsurface scattering*) | Árboles vivos a contraluz | sí | sí | **sí** | 4 % |
| [Neblina según la distancia](#5-neblina-según-la-distancia), en vez de niebla volumétrica (*volumetric fog*) | Profundidad | sí | sí | **no** | 7 % |
| [Discos de luz](#6-discos-de-luz-en-las-lámparas) en las lámparas | Noches con luz | sí | sí | **sí** | casi nada |
| Calles finas sobre el relieve, en MapLibre | Orillas limpias en una ciudad con cerros | sí | sí | **no** | de 70 a 115 MB de memoria |
| Resplandor de toda la imagen (*bloom*) | Ventanas y letreros que brillan. De día no cambia nada | opcional, de noche | no | **no** | 580 % |

El costo es el tiempo de más de la tarjeta gráfica, medido en una Mac con una calle de prueba y una imagen del tamaño de un celular. Sirve para comparar. Todavía no lo hemos medido en un celular.

**Una regla para el celular: nada que repase la imagen ya dibujada.** El resplandor, la oclusión en pantalla y los rayos de luz guardan la imagen completa y vuelven a pasar por cada píxel. En la prueba, solo guardarla costó más que dibujar la calle entera.

Otras cosas que ayudan:

- **En los modelos, hornea la oclusión en los colores.** En Blender: Cycles, *Bake*, *Ambient Occlusion*, con *Target* en *Active Color Attribute*. Multiplícala por el color. No necesita textura y no cuesta nada al dibujar.
- **Dibuja el mapa de sombras una sola vez.** La ciudad y su sol no se mueven. Usa `renderer.shadowMap.autoUpdate = false` y pide otro con `needsUpdate = true` cuando cambie la hora.
- **Deja fuera los mapas de rugosidad y de relieve.** Con esta luz casi no se notan, ocupan mucha memoria y piden coordenadas de textura.
- **Dale nombre a cada material.** Si una función prepara varios con `onBeforeCompile`, Three.js los confunde y usa para todos el primero que compila. Hay árboles que salieron del color de los tinacos por eso. `extend`, más abajo, lo resuelve con `customProgramCacheKey`.
- **Con poca potencia, dibuja 1.5 píxeles por punto en vez de 2.** Son 44 % menos píxeles y los bordes siguen limpios. Quita detalle antes que suavizado.
- **Si el ahorro de batería empieza a media visita, esconde capas o modelos completos.** Un material distinto se tiene que compilar y puede trabar la imagen.
- **Cuenta los cuadros solo mientras el mapa se mueve.** Ahí sí se nota un celular lento. [`keepPace`](../starter/device.js) baja la resolución por pasos, y espera a que el mapa esté quieto porque cambiarla interrumpe un arrastre. La sube una sola vez, para no ir y venir.
- **Con relieve, cuida la memoria del suelo.** MapLibre pinta las calles en una imagen de 1024 píxeles por lado para cada pedazo a la vista, y suelen ser de 12 a 20. Con 512 bajan de 98 a 28 MB, y de cerca las orillas de las calles se ven ásperas. [`look.js`](../starter/look.js) lo hace solo con poca potencia.

### Anota lo que cuesta cada detalle

Cuando agregues algo, apunta estas seis cosas. Quien quiera aligerar tu ciudad después sabrá por dónde empezar:

| Detalle | Cuánto cuesta | En un celular | Con poca potencia | Más ligero todavía | Sin él |
| --- | --- | --- | --- | --- | --- |
| Ruido en los muros | 17 % más de la tarjeta gráfica, medido en una Mac | igual | apagado | leer la textura una vez y no dos | muros lisos |

- **Di si lo mediste o lo estimaste.** Cuenta lo que aplique: llamadas de dibujo, triángulos, memoria y descarga.
- **Si con menos detalle se ve roto, quítalo completo.** Una ventana sin barrotes se ve mejor que una con la mitad.
- **Un detalle sin versión ligera no está terminado.**

Ciudades con código abierto: [Tampico](https://github.com/manuelrdz16/tampico-3d/blob/main/web/src/edificios.js) usa una textura de ruido en muros y azoteas, y [Morelos](https://github.com/LuvazAng/mexico-3d/blob/main/web/public/morelos/ciudad.js) dibuja charcos de luz bajo las lámparas.

---

## English

Light shows more than detail. A well-lit box already looks like a house, and a fine model in poor light looks like plastic. None of this is needed to register your city.

Each technique says what to do in three cases. **Low power** means a slow graphics chip, or an iPhone or iPad that is saving battery. [`device.js`](../starter/device.js) recognizes it before anything heavy downloads. Don't decide it by counting frames: a slow phone at rest also draws 60 a second, and a fast iPhone that is saving battery drops to 30.

It can't tell battery saving on Android or inside another app, or an old iPhone that isn't saving. So the phone version should be light already. If it still moves in jerks, `keepPace` notices and remembers it for the next visit.

| Technique | What it adds | Computer | Phone | Low power | Cost |
| --- | --- | --- | --- | --- | ---: |
| [Sun and sky light](#1-sol-cielo-y-oclusión-en-las-cajas) | Volume, and shadows that aren't black | on | on | **on** | almost nothing |
| [Sky and horizon](#1-sol-cielo-y-oclusión-en-las-cajas) | A backdrop when the view tilts 70° or more. Without it there's a hole | on | on | **on** | almost nothing |
| [Ambient occlusion](#1-sol-cielo-y-oclusión-en-las-cajas) | Houses that stand on the ground | on | on | **on** | almost nothing |
| [Procedural noise](#2-ruido-procedural) | Walls and roofs with texture, without downloading images | on | on | **off** | 17% |
| [Glass that mirrors the sky](#3-vidrio-que-refleja-el-cielo), instead of a roughness map | Windows that read as windows | on | on | **off** | 3% |
| [Light through leaves and awnings](#4-luz-a-través-de-hojas-y-toldos) (subsurface scattering) | Trees that come alive against the sun | on | on | **on** | 4% |
| [Haze by distance](#5-neblina-según-la-distancia), instead of volumetric fog | Depth | on | on | **off** | 7% |
| [Discs of light](#6-discos-de-luz-en-las-lámparas) on lamps | Nights with light in them | on | on | **on** | almost nothing |
| Fine streets over terrain, in MapLibre | Clean street edges in a city with hills | on | on | **off** | 70 to 115 MB of memory |
| Bloom over the whole picture | Windows and signs that glow. By day it changes nothing | optional, at night | off | **off** | 580% |

The cost is extra time on the graphics chip, measured on a Mac with a test street and a picture the size of a phone's. Use it to compare. We haven't measured it on a phone yet.

**One rule for phones: nothing that goes over the finished picture again.** Bloom, screen-space occlusion and light shafts store the whole picture and visit every pixel once more. In the test, storing it alone cost more than drawing the whole street.

Other things that help:

- **In models, bake the occlusion into the colors.** In Blender: Cycles, *Bake*, *Ambient Occlusion*, with *Target* set to *Active Color Attribute*. Multiply it by the color. It needs no texture and costs nothing to draw.
- **Draw the shadow map once.** The city and its sun stand still. Use `renderer.shadowMap.autoUpdate = false`, and ask for a new one with `needsUpdate = true` when the hour changes.
- **Leave out roughness and normal maps.** They hardly show in this light, take a lot of memory and need texture coordinates.
- **Name every material.** If one function prepares several with `onBeforeCompile`, Three.js mixes them up and uses the first one it compiles for all. Some trees came out in the color of the water tanks that way. `extend`, below, solves it with `customProgramCacheKey`.
- **In low power, draw 1.5 pixels per point instead of 2.** That's 44% fewer pixels, and edges stay clean. Give up detail before smoothing.
- **If battery saving starts during a visit, hide whole layers or models.** A different material has to be compiled, and that can make the picture stutter.
- **Count frames only while the map moves.** That's when a slow phone shows. [`keepPace`](../starter/device.js) lowers the resolution in steps, and waits until the map is still because changing it interrupts a drag. It raises it only once, so it never goes back and forth.
- **With terrain, watch the memory the ground takes.** MapLibre paints the streets into one picture of 1024 pixels a side for each piece of ground in view, usually 12 to 20 of them. At 512 they go from 98 to 28 MB, and up close street edges look rough. [`look.js`](../starter/look.js) does it only in low power.

### Write down what each detail costs

When you add something, note these six things. Whoever wants to make your city lighter later will know where to start:

| Detail | What it costs | On a phone | In low power | Lighter still | Without it |
| --- | --- | --- | --- | --- | --- |
| Noise on walls | 17% more graphics time, measured on a Mac | the same | off | read the texture once instead of twice | plain walls |

- **Say whether you measured or estimated it.** Count what applies: draw calls, triangles, memory and download.
- **If it looks broken with less detail, take it out altogether.** A window without bars looks better than one with half of them.
- **A detail without a light version isn't finished.**

Cities with open code: [Tampico](https://github.com/manuelrdz16/tampico-3d/blob/main/web/src/edificios.js) uses a noise texture on walls and roofs, and [Morelos](https://github.com/LuvazAng/mexico-3d/blob/main/web/public/morelos/ciudad.js) draws pools of light under its lamps.

---

## Código / Code

Probado con MapLibre 6.23.1 y Three.js r188. El ejemplo 1 usa las cajas del [starter](../starter/). Los demás suponen una [capa propia de MapLibre](https://maplibre.org/maplibre-gl-js/docs/examples/add-3d-tiles-3d-objects-and-models-using-threejs/) con `scene`, `camera` y los materiales `wall`, `glass` y `leaves`, todos `MeshLambertMaterial`, en metros y con Y hacia arriba.

*Tested with MapLibre 6.23.1 and Three.js r188. Example 1 uses the starter's boxes. The others assume a custom MapLibre layer with `scene`, `camera` and the materials `wall`, `glass` and `leaves`, all `MeshLambertMaterial`, in meters and Y up.*

```js
import { savingPower, slowDevice } from './device.js'

// Decide una sola vez, antes de descargar modelos
const probe = document.createElement('canvas')
const lowPower = slowDevice(probe) || savingPower() === true
probe.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext()

// Agrega líneas a un material. La lista de lo agregado le sirve también de nombre, así Three.js no lo confunde con otro
const added = new WeakMap()
function extend(material, name, change) {
  if (!added.has(material)) added.set(material, [{ name: material.customProgramCacheKey(), change: material.onBeforeCompile }])
  const steps = added.get(material)
  steps.push({ name, change })
  material.onBeforeCompile = function (...shader) { for (const step of steps) step.change.apply(this, shader) }
  material.customProgramCacheKey = () => steps.map(step => step.name).join(' + ')
}

// Dónde está cada punto, en metros. Lo usan el ruido y el vidrio
const place = shader => {
  if (shader.vertexShader.includes('vPlace')) return
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vPlace;')
    .replace('#include <project_vertex>', '#include <project_vertex>\nvPlace = (modelMatrix * vec4(transformed, 1.)).xyz;')
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vPlace;')
}
```

### 1. Sol, cielo y oclusión en las cajas

Sun, sky and occlusion on the boxes. Siempre encendido / always on. De noche, baja las dos intensidades y oscurece el cielo. *At night, lower both intensities and darken the sky.*

```js
map.setLight({
  anchor: 'map', position: [1.5, 221, 55],               // sol al suroeste, a 35° del horizonte
  color: '#fff0d8', intensity: .58,                      // cálido
  'ambient-color': '#c8d6ee', 'ambient-intensity': .66   // la sombra, azulada
})
map.setSky({                                             // se ve desde 70° de inclinación. De fábrica hay 60: sube maxPitch
  'sky-color': '#7fb0dc', 'horizon-color': '#e8e3d6', 'sky-horizon-blend': .7,
  'fog-color': '#dcd8cb', 'horizon-fog-blend': .6, 'fog-ground-blend': .5
})
map.setPaintProperty('volumen', 'fill-extrusion-ambient-occlusion-wall-intensity', .28)  // desde .7 se ve negro
map.setPaintProperty('volumen', 'fill-extrusion-ambient-occlusion-wall-radius', 2.6)     // metros
```

### 2. Ruido procedural

Procedural noise. Una textura de 256 × 256 hecha en la página, leída dos veces: manchas grandes y grano.

```js
const side = 256, noise = new THREE.DataTexture(Uint8Array.from({ length: side * side }, () => 255 * Math.random()), side, side, THREE.RedFormat)
Object.assign(noise, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, needsUpdate: true })

if (!lowPower) extend(wall, 'noise', shader => {
  place(shader); shader.uniforms.noise = { value: noise }
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nuniform sampler2D noise;')
    .replace('#include <color_fragment>', `#include <color_fragment>
      vec3 face = normalize(cross(dFdx(vPlace), dFdy(vPlace)));
      vec2 at = abs(face.y) > .5 ? vPlace.xz : vec2(vPlace.x + vPlace.z, vPlace.y);
      diffuseColor.rgb *= .80 + .26 * texture2D(noise, at / 250.).r + .14 * texture2D(noise, at / 6.).r;`)
})
```

### 3. Vidrio que refleja el cielo

Glass that mirrors the sky. Dos colores, sin imagen del cielo ni mapa de rugosidad. De noche, cámbialos junto con la luz.

```js
const eye = { value: new THREE.Vector3() }, horizon = { value: new THREE.Color('#ece9de') }, zenith = { value: new THREE.Color('#85b0da') }

if (!lowPower) extend(glass, 'sky', shader => {
  place(shader); Object.assign(shader.uniforms, { eye, horizon, zenith })
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nuniform vec3 eye, horizon, zenith;')
    .replace('#include <opaque_fragment>', `
      vec3 facing = normalize(cross(dFdx(vPlace), dFdy(vPlace))), look = normalize(vPlace - eye), bounce = reflect(look, facing);
      vec3 sky = mix(horizon, zenith, 1. - exp(-3. * max(bounce.y, 0.)));
      outgoingLight = mix(outgoingLight, sky, .15 + .85 * pow(1. - abs(dot(look, facing)), 5.));
      #include <opaque_fragment>`)
})

// En cada cuadro, antes de dibujar. En una capa de MapLibre el ojo sale de la matriz del mapa
const findEye = () => {
  const e = new THREE.Vector4(0, 0, 1, 0).applyMatrix4(camera.projectionMatrix.clone().invert())
  eye.value.set(e.x / e.w, e.y / e.w, e.z / e.w)
}
```

### 4. Luz a través de hojas y toldos

Light through leaves and awnings. El lado en sombra toma parte del sol que le pega por detrás.

```js
extend(leaves, 'through', shader => {
  shader.fragmentShader = shader.fragmentShader.replace('#include <aomap_fragment>', `#include <aomap_fragment>
    reflectedLight.directDiffuse += .7 * RECIPROCAL_PI * diffuseColor.rgb * directionalLights[0].color
      * max(0., -dot(normal, directionalLights[0].direction));`)
})
```

### 5. Neblina según la distancia

Haze by distance. Se mide en distancias de la cámara al centro del mapa. En metros, la vista desde arriba se pondría blanca.

```js
const centre = { value: map.getContainer().clientHeight / 2 / Math.tan(map.getVerticalFieldOfView() * Math.PI / 360) }

if (!lowPower) {
  scene.fog = new THREE.Fog('#dcd8cb', .9, 9)   // empieza en .9 y a 9 distancias ya no se ve nada
  for (const material of [wall, glass, leaves]) extend(material, 'haze', shader => {
    shader.uniforms.centre = centre
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float centre;')
      .replace('#include <fog_vertex>', '#ifdef USE_FOG\nvFogDepth = gl_Position.w / centre;\n#endif')
  })
}
```

En una ciudad hecha solo con Three.js basta con `scene.fog.near = .9 * d` y `scene.fog.far = 9 * d`, donde `d` es la distancia de la cámara a lo que mira.
*In a city made with Three.js alone, set `near` and `far` like that, with `d` the distance from the camera to what it looks at.*

### 6. Discos de luz en las lámparas

Discs of light on lamps. `lamps` es una lista de `THREE.Vector3` y `night` dice si es de noche.

```js
const c = document.createElement('canvas').getContext('2d'); c.canvas.width = c.canvas.height = 64
const fade = c.createRadialGradient(32, 32, 0, 32, 32, 32)
for (const [at, colour] of [[0, '#fff'], [.15, '#fff8'], [.45, '#fff2'], [1, '#fff0']]) fade.addColorStop(at, colour)
c.fillStyle = fade; c.fillRect(0, 0, 64, 64)

const discs = new THREE.Points(
  new THREE.BufferGeometry().setFromPoints(lamps),
  new THREE.PointsMaterial({ map: new THREE.CanvasTexture(c.canvas), color: '#ffcf87', blending: THREE.AdditiveBlending, depthWrite: false, transparent: true })
)
discs.frustumCulled = false; discs.visible = night; scene.add(discs)

// Seis metros de ancho a cualquier zoom, y más chicos los que están lejos
const size = { value: 1 }, metres = 6
const fitDiscs = () => { size.value = metres * map.getPixelRatio() * 512 * 2 ** map.getZoom() / (40075016.7 * Math.cos(map.getCenter().lat * Math.PI / 180)) }
extend(discs.material, 'disc', shader => {
  Object.assign(shader.uniforms, { discSize: size, centre: { value: map.getContainer().clientHeight / 2 / Math.tan(map.getVerticalFieldOfView() * Math.PI / 360) } })
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nuniform float discSize, centre;')
    .replace('gl_PointSize = size;', 'gl_PointSize = discSize * centre / gl_Position.w;')
})
fitDiscs(); map.on('zoom', fitDiscs)
```
