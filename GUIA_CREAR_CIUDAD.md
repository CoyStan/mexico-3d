# Cómo construir tu ciudad en 3D (Guía práctica · Español / English)

Esta guía resume el flujo, el software y las herramientas que usamos para construir proyectos como **Atlas CDMX 3D** y **CDMX Time-Travel Eagle**, pensada tanto para personas como para agentes de programación que te ayuden a levantar tu ciudad paso a paso.

---

## Español

### 1. Software y herramientas recomendadas

#### Orquestación y agentes de código
Si quieres construir una ciudad entera (edificios, relieve, transporte y decenas de monumentos 3D) sin tardar meses, trabajar con agentes en paralelo marca toda la diferencia:

- **Una app que maneje varios agentes a la vez:** Muy recomendable para coordinar tareas en paralelo, incluso repartiendo trabajo entre varias computadoras (por ejemplo, un servidor Linux para datos y mapas + una laptop o PC con GPU para modelos 3D, WebGPU o renders). La que ya uses sirve.
- **Modelos recomendados según el rol:**
  - **El más capaz que tengas, con esfuerzo alto:** Para lo pesado: monumentos con piedra labrada, shaders WebGL/WebGPU y lo que ya falló dos veces.
  - **Uno mediano, o uno grande con esfuerzo medio:** Para casi todo lo demás: fachadas comunes, datos y teselas (PMTiles/INEGI), correcciones y verificación visual. En una prueba, la misma fachada costó la quinta parte que con el esfuerzo más alto, y sin etiquetas casi no se distinguían.
  - **Uno chico y rápido:** Para buscar y ordenar. No le pidas medir una foto.
  - **Para coordinar o dirigir:** El que mejor te explique su plan. Planear la arquitectura, redactar guiones, revisar avances y repartir trabajo gasta pocos tokens.
- **Un solo agente para varias fachadas,** no uno por edificio: arrancar también cuesta.

#### Stack geoespacial y 3D (100% open source)
- **Datos y procesamiento:** Python 3.11+, DuckDB / `overturemaps` CLI, GDAL / `rasterio` (para modelos de elevación), `tippecanoe` y `pmtiles` (para generar teselas vectoriales ligeras sin backend).
- **Modelado y compresión 3D:** Blender 4+ / 5+ (scripts en Python para generar monumentos y renders opcionales), `gltf-transform` (para comprimir modelos `.glb` con Meshopt por debajo de 300 KB para web). `gltfpack` también comprime, pero elimina el atributo `_PANEL` que pide el estándar de monumentos.
- **Visor web / juego:** Node.js 22+, Vite + TypeScript + **MapLibre GL JS** + **Three.js** (para mapas urbanos interactivos), o **WebGPU / WGSL** puro (para experiencias de vuelo o videojuegos en navegador).
- **Publicación gratuita:** GitHub Pages (archivos estáticos + soporte de HTTP Range para `.pmtiles`). Cloudflare Pages no sirve rangos: para una ciudad pon ahí los `.pmtiles` en R2. Para un pueblo no hace falta.

### 2. Flujo paso a paso para cualquier ciudad de México

**¿Es un pueblo?** Basta con su nombre, aunque sea un caserío: `python3 starter/city_starter.py --town "Real de Catorce"` prepara sus casas, calles, árboles y relieve, y una carpeta lista para publicar. [Aquí se explica](starter/README.md#un-pueblo-por-su-nombre). Para una ciudad:

1. **Define el polígono (bounding box) y descarga los datos base:**
   - Usa el script en [`starter/`](starter/) para bajar edificios de **Overture Maps**, vialidades y parques de **OpenStreetMap**, y elevación del **Continuo de Elevaciones Mexicano 3.0 (INEGI)** o **Copernicus GLO-30**.
   - Si tu municipio o estado publica catastro abierto, mapas de riesgo, transporte o arbolado, intégralos como capas extra.
2. **Empaqueta teselas estáticas (`.pmtiles`):**
   - Convierte edificios, calles y capas temáticas con `tippecanoe` en archivos `.pmtiles`. Así tu visor corre 100% estático sin pagar servidores de mapas.
3. **Modela los monumentos e hitos locales:**
   - Sigue el [estándar abierto de monumentos 3D](spec/LANDMARK_SPEC.md) (metros reales, base en `y=0`, alturas verificadas, normales suavizadas, clasificación `_PANEL` para materiales y compresión Meshopt `< 300 KB`).
   - Empieza con 5 o 10 lugares icónicos de tu ciudad y crece por lotes.
4. **Publica tu visor y súmalo al mapa nacional:**
   - Publica tu proyecto en GitHub Pages o tu dominio.
   - Haz fork de `CoyStan/mexico-3d`, agrega tu ficha en `cities/<tu-ciudad>.json`, valida con `python3 scripts/validate_registry.py` y abre un PR.

### 3. Que corra fluido en un celular

Mucha gente abrirá tu ciudad desde un celular. Toma estos límites como una meta para la vista inicial. No hace falta cumplirlos para registrar tu ciudad y no le ponen tope a su detalle, que puede cargarse al acercarse:

| En un celular | Límite | Cómo medirlo |
| --- | --- | --- |
| Descarga hasta ver la ciudad | 5 MB | Panel Network de Chrome, con la caché desactivada |
| Resolución del mapa | 2 píxeles por punto | `map.getPixelRatio()` |
| Llamadas de dibujo por cuadro | 300 | Extensión Spector.js, con todas las pasadas |
| Dibujo sin tocar la pantalla | Ninguno, o 30 cuadros por segundo si hay tráfico o agua | Panel Performance de Chrome, 5 segundos sin mover nada |

Lo que más ayuda, con código abierto de ciudades del registro:

- **Pide las teselas a la vez.** Chrome atiende en fila los rangos de una misma dirección. [Oaxaca](https://github.com/groobybugs/oaxaca-3d/blob/main/src/archive.ts) usa una dirección por rango.
- **Carga primero lo cercano y libera lo lejano.** [Oaxaca](https://github.com/groobybugs/oaxaca-3d/blob/main/src/cityChunks.ts) divide la ciudad en bloques y los prepara en un worker.
- **Junta en una malla lo que comparte material** dentro de cada zona y usa instancias para árboles y postes. Menos mallas son menos llamadas de dibujo.
- **Elige el detalle por el tamaño en pantalla.** [Morelos](https://github.com/LuvazAng/mexico-3d/blob/main/web/public/morelos/ciudad.js) cambia al modelo detallado según cuántos píxeles ocupa un metro.
- **Baja la calidad si el equipo no alcanza.** [Tampico](https://github.com/manuelrdz16/tampico-3d/blob/main/web/src/calidad.js) mide los cuadros y reduce primero la resolución.
- **Dibuja solo cuando algo cambia.** En una capa propia de MapLibre, llama a `triggerRepaint` cuando haya un cambio y no en cada cuadro.

Y para que la visita salga bien:

- **Prepárate para perder los gráficos.** Al cambiar de app, un celular puede quitarle WebGL a tu página. MapLibre rehace sus capas, pero no una capa propia de Three.js. [Tampico](https://github.com/manuelrdz16/tampico-3d/blob/main/web/src/resguardo.js) vuelve a abrir la página en la misma vista, a lo más una vez cada cinco minutos.
- **Muestra una imagen mientras carga.** Basta una captura de la vista inicial, de 35 a 100 KB. También sirve cuando el navegador no tiene WebGL.
- **Pide primero el monumento elegido.** Pide su modelo cuando lo tocan, antes del vuelo. En pruebas con 4G, la espera bajó entre 40 y 70 % en cinco ciudades.
- **Llega de frente y por encima de la ficha.** Guarda hacia dónde mira cada fachada y pasa el alto de la ficha a `flyTo` como `padding`.
- **Guarda la vista en la dirección y deja que Atrás cierre la ficha.** Así se puede compartir un lugar, y Atrás no saca a nadie de tu ciudad. En MapLibre, la vista se guarda con la opción `hash: 'v'`.
- **Que los pines no se encimen.** Si dos quedan a menos de 22 píxeles, júntalos en uno que muestre la lista, como hace [el portal](web/src/map.ts). Con el dedo es fácil tocar el que no era.
- **Si falla una descarga, pídela otra vez.** Espera unos segundos entre intentos, por ejemplo 4 y luego 15. No la pidas en cada cuadro.

Para probar el primero, pega esto en la consola del navegador. La ciudad debe regresar completa:

```js
const x = document.querySelector('canvas.maplibregl-canvas').getContext('webgl2').getExtension('WEBGL_lose_context')
x.loseContext(); setTimeout(() => x.restoreContext(), 1000)
```

### 4. Prompt listo para darle a tu agente

Puedes clonar este repositorio, abrir tu agente de código y pegar algo como esto:

```text
Lee AGENTS.md, GUIA_CREAR_CIUDAD.md, starter/README.md y spec/LANDMARK_SPEC.md.
Quiero construir un mapa 3D abierto de <TU CIUDAD>, <TU ESTADO>.
1. Genera la configuración inicial con starter/ para el bounding box de mi ciudad usando datos abiertos (Overture Maps, OpenStreetMap e INEGI CEM 3.0 / Copernicus GLO-30).
2. Arma un visor web con MapLibre GL JS + Three.js. En la vista inicial en celular, toma como meta los límites de la sección 3 de GUIA_CREAR_CIUDAD.md. Mídelos en el sitio compilado y dime cuáles cumple y cuáles quedan pendientes.
3. Modela los primeros 5 monumentos icónicos siguiendo spec/LANDMARK_SPEC.md.
4. Cuando esté publicado, prepara la ficha cities/<tu-ciudad>.json y valida con python3 scripts/validate_registry.py.
```

### Opcional: más detalle, manzana por manzana

Una ciudad hecha de cajas está completa. Si alguien quiere más detalle, se agrega por manzana y no por ciudad:

| Nivel | Qué se ve |
| --- | --- |
| 1. Volumen | La huella con su altura real |
| 2. Forma | Techos, colores y materiales. Las ventanas generadas cuentan aquí |
| 3. Calle | Las puertas, ventanas y balcones de verdad, en su lugar |

El detalle alto empieza en el nivel 3, cuando un vecino reconocería su casa desde la banqueta de enfrente. El nivel de una manzana es el que cumplen todas sus fachadas a la calle.

- **Empieza por las alturas.** Overture casi no las trae en México, y el starter dibuja un piso donde faltan. [Oaxaca](https://github.com/groobybugs/oaxaca-3d/blob/main/ALTURAS.md) midió el 86.6 % de sus edificios con datos abiertos del INEGI y de Google, y explica cómo. Eso sube toda la ciudad al nivel 1 sin modelar nada.
- **Todas las manzanas conservan sus cajas.** Son la versión ligera, y nadie tiene que hacerla aparte.
- **Anota los pendientes en `manzanas.json`.** Lleva solo las manzanas que alguien pidió o terminó, con la clave que les da el INEGI. Las demás están bien como cajas.
- **Cada manzana es una tarea aparte.** Varias personas pueden avanzar a la vez, y nadie tiene que hacer la ciudad entera. Terminar los dos lados de una calle luce más que manzanas sueltas.
- **Carga el detalle solo de cerca.** En un celular, una ventana de un metro mide unos 5 píxeles a 250 metros de la cámara. Más lejos casi no se distingue de una caja. Un celular lento o que ahorra batería se queda con las cajas.

Antes que el detalle conviene la luz. [Luz y materiales](docs/luz-y-materiales.md) trae nueve técnicas con su código, lo que cuesta cada una y cuáles apagar con poca potencia.

El [starter](starter/README.md#6-detalla-por-manzana-opcional) anota las claves y trae el código que cambia las cajas por el modelo.

También [arma una manzana con un comando](starter/README.md#8-arma-una-manzana-con-un-comando-opcional), hasta el nivel 2. Para llegar al 3 con fotos, sigue [Fachadas de verdad](docs/fachadas.md).

---

## English

### 1. Recommended software and tools

#### Multi-agent orchestration
Building a full 3D city (millions of footprints, elevation, transit layers, and dozens of custom landmarks) is much faster when you run parallel agents:

- **An app that runs several agents at once:** Strongly recommended for coordinating parallel work, across multiple computers too (for example, a Linux dev server for geospatial pipelines plus a GPU laptop or workstation for 3D modeling, WebGPU, or video renders). The one you already use is fine.
- **Recommended models by role:**
  - **The most capable one you have, at high effort:** For the heavy work: landmarks with carved stone, WebGL/WebGPU shaders, and whatever has failed twice.
  - **A mid-size one, or a large one at medium effort:** For nearly everything else: ordinary fronts, data and tiles (PMTiles/INEGI), corrections, and visual QA. In one trial, the same front cost a fifth of what it did at the highest effort, and without labels the two were hard to tell apart.
  - **A small, fast one:** For searching and sorting. Don't ask it to measure a photo.
  - **To coordinate or direct:** Whichever explains its plan best. Planning architecture, writing specs, reviewing outputs, and handing out work takes few tokens.
- **One agent for several fronts,** not one per building: starting up costs too.

#### Open-source geospatial and 3D stack
- **Geospatial data:** Python 3.11+, DuckDB / `overturemaps` CLI, GDAL / `rasterio`, `tippecanoe`, and `pmtiles` for serverless static vector tiles.
- **3D modeling and compression:** Blender 4+ / 5+ (scripted geometry and optional renders), `gltf-transform` to compress web `.glb` landmarks with Meshopt and keep them under 300 KB. `gltfpack` compresses too, but it drops the `_PANEL` attribute the landmark standard asks for.
- **Web 3D viewer / game:** Node.js 22+, Vite + TypeScript + **MapLibre GL JS** + **Three.js** for interactive urban maps, or pure **WebGPU / WGSL** for flight games.
- **Free static hosting:** GitHub Pages (static hosting with HTTP Range support for `.pmtiles`). Cloudflare Pages doesn't serve ranges: for a city, keep the `.pmtiles` in R2 there. A town doesn't need it.

### 2. Step-by-step workflow for any Mexican city

**Is it a town?** Its name is enough, even for a hamlet: `python3 starter/city_starter.py --town "Real de Catorce"` prepares its houses, streets, trees and terrain, plus a folder ready to publish. [Here is how](starter/README.md#un-pueblo-por-su-nombre). For a city:

1. **Pick your bounding box and fetch open data:** Start with [`starter/`](starter/) to pull **Overture Maps** buildings, **OpenStreetMap** streets/parks, and **INEGI CEM 3.0** / **Copernicus GLO-30** terrain, then layer any local municipal cadastre or transit data you find.
2. **Build static `.pmtiles`:** Pack buildings and thematic layers with `tippecanoe` so your map runs with zero tile-server cost.
3. **Model local landmarks:** Follow [`spec/LANDMARK_SPEC.md`](spec/LANDMARK_SPEC.md) (real meters, `y=0` base, verified heights, smooth normals, `_PANEL` material tags, Meshopt `< 300 KB`) so models are reusable across viewers and games.
4. **Publish and register:** Host your live build on GitHub Pages or your own domain, fork `CoyStan/mexico-3d`, add `cities/<your-city>.json`, run `python3 scripts/validate_registry.py`, and open a pull request.

### 3. Keep it smooth on a phone

Many people will open your city on a phone. Treat these limits as a goal for the opening view. You don't have to meet them to register your city, and they don't cap its detail, which can load as people get closer:

| On a phone | Limit | How to measure it |
| --- | --- | --- |
| Download until the city shows | 5 MB | Chrome's Network panel, with the cache disabled |
| Map resolution | 2 pixels per point | `map.getPixelRatio()` |
| Draw calls per frame | 300 | Spector.js extension, counting every pass |
| Drawing while nobody touches it | None, or 30 frames per second with traffic or water | Chrome's Performance panel, 5 seconds without moving anything |

What helps most, with open code from cities in the registry:

- **Request tiles in parallel.** Chrome serves ranges of the same address one after another. [Oaxaca](https://github.com/groobybugs/oaxaca-3d/blob/main/src/archive.ts) gives each range its own address.
- **Load what is near first and release what is far.** [Oaxaca](https://github.com/groobybugs/oaxaca-3d/blob/main/src/cityChunks.ts) splits the city into blocks and prepares them in a worker.
- **Merge what shares a material** into one mesh per area, and use instances for trees and posts. Fewer meshes mean fewer draw calls.
- **Choose detail by size on screen.** [Morelos](https://github.com/LuvazAng/mexico-3d/blob/main/web/public/morelos/ciudad.js) switches to the detailed model by how many pixels a metre covers.
- **Lower the quality when the device can't keep up.** [Tampico](https://github.com/manuelrdz16/tampico-3d/blob/main/web/src/calidad.js) times its frames and reduces resolution first.
- **Draw only when something changes.** In a custom MapLibre layer, call `triggerRepaint` on a change, not on every frame.

And for the visit to go well:

- **Be ready to lose the graphics.** When someone switches apps, a phone can take WebGL away from your page. MapLibre rebuilds its layers, but not a Three.js layer of your own. [Tampico](https://github.com/manuelrdz16/tampico-3d/blob/main/web/src/resguardo.js) opens the page again at the same view, at most once every five minutes.
- **Show a picture while loading.** A capture of the opening view is enough, 35 to 100 KB. It also helps when a browser has no WebGL.
- **Ask for the chosen landmark first.** Request its model at the tap, before the flight. In tests on 4G, the wait dropped by 40 to 70% in five cities.
- **Arrive at its front, and above the card.** Store which way each façade looks, and pass the card's height to `flyTo` as `padding`.
- **Keep the view in the address, and let Back close the card.** People can then share a place, and Back doesn't take anyone out of your city. In MapLibre, the option `hash: 'v'` stores the view.
- **Keep pins from overlapping.** If two are less than 22 pixels apart, join them into one that shows the list, as [the portal](web/src/map.ts) does. With a finger it's easy to tap the wrong one.
- **If a download fails, ask again.** Wait a few seconds between tries, for example 4 and then 15. Don't ask on every frame.

To try the first one, paste this into the browser's console. The city should come back complete:

```js
const x = document.querySelector('canvas.maplibregl-canvas').getContext('webgl2').getExtension('WEBGL_lose_context')
x.loseContext(); setTimeout(() => x.restoreContext(), 1000)
```

### 4. Starter prompt for your coding agent

Clone this repo, open your coding agent, and hand it this:

```text
Read AGENTS.md, GUIA_CREAR_CIUDAD.md, starter/README.md, and spec/LANDMARK_SPEC.md.
Help me build an open 3D city map for <YOUR CITY>, <YOUR STATE>.
1. Bootstrap open data for the city bounding box using starter/ (Overture Maps, OpenStreetMap, INEGI CEM 3.0 / Copernicus GLO-30).
2. Create a static web viewer using MapLibre GL JS + Three.js. For the opening view on a phone, aim for the limits in section 3 of GUIA_CREAR_CIUDAD.md. Measure them on the built site and tell me which ones it meets and which are left to do.
3. Build the first 5 iconic local landmarks following spec/LANDMARK_SPEC.md.
4. Once deployed, create cities/<your-city>.json and verify it passes python3 scripts/validate_registry.py.
```

### Optional: more detail, block by block

A city made of boxes is complete. If someone wants more detail, it is added per block, not per city:

| Level | What you see |
| --- | --- |
| 1. Volume | The footprint at its real height |
| 2. Shape | Roofs, colors and materials. Generated windows count here |
| 3. Street | The real doors, windows and balconies, where they really are |

High detail starts at level 3, when a neighbor would recognize their house from the sidewalk across the street. A block's level is the one all its street fronts reach.

- **Start with heights.** Overture has almost none in Mexico, and the starter draws one floor where they are missing. [Oaxaca](https://github.com/groobybugs/oaxaca-3d/blob/main/ALTURAS.md) measured 86.6% of its buildings with open data from INEGI and Google, and explains how. That takes the whole city to level 1 without modeling anything.
- **Every block keeps its boxes.** They are the light version, and nobody has to make it separately.
- **List what is pending in `manzanas.json`.** It only holds the blocks someone asked for or finished, under the key INEGI gives them. The rest are fine as boxes.
- **Each block is a task of its own.** Several people can work at once, and nobody has to do the whole city. Finishing both sides of a street looks better than scattered blocks.
- **Load detail only up close.** On a phone, a one-meter window is about 5 pixels wide at 250 meters from the camera. Farther away it can hardly be told from a box. A slow phone, or one saving battery, keeps the boxes.

Light pays off before detail does. [Light and materials](docs/luz-y-materiales.md) has nine techniques with their code, what each one costs, and which to switch off in low power.

The [starter](starter/README.md#6-detalla-por-manzana-opcional) tags the keys and includes the code that swaps the boxes for the model.

It also [builds a block with one command](starter/README.md#8-arma-una-manzana-con-un-comando-opcional), up to level 2. To reach level 3 from photos, follow [Real fronts](docs/fachadas.md#real-fronts).
