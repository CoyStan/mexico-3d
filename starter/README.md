# Tu primer mapa 3D con datos abiertos

Empieza con unas cuadras que conozcas. Así podrás detectar un edificio duplicado, una calle desplazada o una altura poco creíble antes de procesar toda la ciudad. Este flujo funciona sin catastro municipal.

## Un pueblo, por su nombre

Si lo que quieres es un pueblo, basta con su nombre. Sirve para cualquier localidad de México, también para un caserío. Instala Python 3.11 o posterior y [tippecanoe](https://github.com/felt/tippecanoe), y desde la raíz del repositorio ejecuta:

```sh
python3 -m venv .venv
. .venv/bin/activate
python3 -m pip install overturemaps numpy pyproj rasterio 'shapely>=2.1'
python3 starter/city_starter.py --town "Real de Catorce"
sh work/real-de-catorce/build.sh
python3 -m http.server --directory work/real-de-catorce/publicar
```

Abre <http://localhost:8000> y ahí está. El asistente busca el pueblo en el catálogo del INEGI, con o sin acentos, y calcula el rectángulo con sus manzanas. Prepara todo lo que explican las secciones de abajo: casas con su altura, calles, árboles y relieve. Tarda unos tres minutos, casi todo en descargas.

Si hay varios con ese nombre, los muestra con su municipio, su estado y cuánta gente vive ahí. Repite el comando con la clave del tuyo, por ejemplo `--town 260030001`, o dile dónde queda: `--town "Álamos, Sonora"`. Con `--name` eliges otro nombre para la carpeta, y con `--bbox` otro rectángulo.

Al terminar, `build.sh` te dice:

- Cuántos edificios encontró y cuántas viviendas contó el censo. Si hay menos edificios que viviendas, faltan casas en los datos abiertos, y puedes dibujarlas en [OpenStreetMap](https://www.openstreetmap.org).
- Cuántas alturas se midieron y cuántas se suponen de un piso. En un pueblo casi siempre mide Google, porque al INEGI le cuesta ver casas tan bajas y no tiene su modelo de 5 m en todo el país.
- Dónde abre el mapa: en la plaza o la iglesia, si alguien las mapeó, o donde hay más casas. Para cambiarlo, edita `opening` en `config.json` y repite `python3 starter/publish.py work/real-de-catorce`.
- Si el INEGI ubica tu pueblo lejos de las casas, como pasa en algunos caseríos. Entonces dale su rectángulo con `--bbox`.

Donde el INEGI no dibujó manzanas, como en muchos caseríos, las calles quedan sin banquetas. Los ríos que en OpenStreetMap son solo una línea se dibujan de 12 m, aunque sean más anchos.

### Publícalo gratis

`publicar` lleva solo lo que abre quien visita tu pueblo, sin las descargas. Casi siempre pesa menos de 3 MB.

- **GitHub Pages:** sube el contenido de la carpeta a un repositorio público. En **Settings > Pages** elige la rama `main` y la carpeta `/ (root)`. En un par de minutos queda en `https://tu-usuario.github.io/tu-repositorio/`.
- **Cloudflare Pages:** no necesitas git. En **Workers & Pages** escoge **Create application > Get started > Drag and drop your files** y arrastra la carpeta. Cada archivo puede pesar hasta 25 MB. Ahí el mapa se descarga completo en lugar de por partes, así que conviene para pueblos y no para ciudades.

Después completa la ficha que quedó en `work/real-de-catorce/cities/` y [súmala al registro](../CONTRIBUTING.md). `publish.py` también sirve con una ciudad hecha con `--look`.

Las secciones que siguen explican cada paso, por si quieres hacer una ciudad o cambiar algo.

## 1. Delimita el área

Usa un rectángulo en grados WGS84 con el orden oeste, sur, este, norte. El ejemplo cubre unas cuadras del centro de Acapulco. Desde la raíz del repositorio ejecuta lo siguiente con Python 3.11 o posterior.

```sh
python3 starter/city_starter.py --name acapulco --bbox -99.918,16.841,-99.898,16.857
```

El asistente prepara `work/acapulco/config.json`, `build.sh` y `cities/acapulco.json` dentro de ese directorio de trabajo. Usa `--dry-run` para ver el contenido sin escribir archivos o `--out` para elegir otro destino. La ficha queda incompleta hasta que agregues tus datos. La generación no requiere red.

## 2. Descarga edificios y crea teselas

Instala el [cliente de Overture Maps](https://docs.overturemaps.org/getting-data/overturemaps-py/) en un entorno virtual y una versión de [tippecanoe](https://github.com/felt/tippecanoe) de Felt que admita salida PMTiles.

```sh
python3 -m venv .venv
. .venv/bin/activate
python3 -m pip install overturemaps
tippecanoe --version
sh work/acapulco/build.sh
```

El script ejecuta estos comandos desde el directorio de trabajo. Para otra ciudad modifica los argumentos del asistente.

```sh
overturemaps download --bbox=-99.918,16.841,-99.898,16.857 -f geojsonseq --type=building -o buildings.geojsonseq
tippecanoe -o acapulco.pmtiles -l buildings -P -Z13 -z15 -y height -y num_floors --drop-densest-as-needed --extend-zooms-if-still-dropping buildings.geojsonseq
```

Conserva la versión y los créditos de [Overture](https://docs.overturemaps.org/attribution/). Revisa las propiedades `height` y `num_floors`. Si falta la altura, puedes estimar tres metros por piso o representar una planta provisional. Identifica estas estimaciones en la leyenda. Compara los edificios a distintos niveles de zoom.

Las teselas guardan solo esas dos propiedades. Overture entrega muchas más, y con todas ellas una zona densa pasa del límite de 500 KB por tesela y tippecanoe quita edificios. Si tu visor muestra nombres o usos, agrega `-y names` o `-y class`. El archivo descargado conserva el resto. El último nivel es el 15, con una precisión de unos 30 cm, y MapLibre lo sigue usando al acercarte más.

## 3. Sitúa calles y espacios públicos

Descarga el [extracto de México de OpenStreetMap](https://download.geofabrik.de/north-america/mexico.html). Con [Osmium](https://osmcode.org/osmium-tool/) recorta el área y prepara una capa de calles.

```sh
osmium extract -b -99.918,16.841,-99.898,16.857 mexico-latest.osm.pbf -o zona.osm.pbf
osmium tags-filter zona.osm.pbf w/highway -o calles.osm.pbf
osmium export calles.osm.pbf -o calles.geojson
tippecanoe -o calles.pmtiles -l calles -Z10 -z16 calles.geojson
```

Repite el filtro con `wr/leisure=park` para parques. Revisa antes de combinar huellas de edificios de ambas fuentes para evitar duplicados. Muestra [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) y conserva la información de licencia ODbL.

## 4. Añade el relieve

Si tu ciudad tiene cerros o barrancas, este comando prepara su relieve. Una ciudad plana se ve igual sin él.

```sh
python3 -m pip install rasterio
python3 starter/terrain.py --bbox=-99.918,16.841,-99.898,16.857 --out work/acapulco/relieve
```

[terrain.py](terrain.py) usa los [modelos de terreno de 5 m del INEGI](https://www.inegi.org.mx/temas/relieve/continental/), que no traen edificios. Alrededor de la ciudad, y donde el INEGI no tiene, usa [Mapterhorn](https://mapterhorn.com), que en México trae [Copernicus GLO-30](https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM), medido cada 30 m. Las teselas de este ejemplo pesan 0.5 MB, y quien visita la ciudad solo descarga las que ve.

En el centro de Guanajuato, el terreno del INEGI sube por los techos y algunas casas quedan muy arriba de su calle. Si pasa en tu ciudad, repite el comando con `--no-inegi`.

En el visor de la siguiente sección, agrega el relieve dentro del evento de carga:

```js
map.addSource('relieve', {
  type: 'raster-dem', encoding: 'terrarium', tileSize: 256, minzoom: 9, maxzoom: 13,
  tiles: [new URL('.', location.href).href + 'relieve/{z}/{x}/{y}.webp']
})
// El relieve cambia cada 18 m. Con esta malla se ve igual y se dibuja más rápido que con la de fábrica.
map.on('terrain', () => { if (map.terrain) map.terrain.meshSize = 32 })
map.setTerrain({ source: 'relieve' })
```

Los créditos que debe mostrar tu mapa vienen al principio de `terrain.py`. Si la consola avisa que falta una tesela lejana, no pasa nada: ahí MapLibre usa otra con menos detalle.

## 5. Conecta el visor y comparte

Aloja los PMTiles en un servidor con soporte para solicitudes HTTP por rango y CORS. Sigue la [integración de PMTiles con MapLibre](https://docs.protomaps.com/pmtiles/maplibre). Con `maplibregl` y `pmtiles` en la página, registra el protocolo una vez y crea el mapa. Dentro del evento de carga agrega la fuente y el estilo.

```js
// Chrome pide en fila los rangos de una misma dirección. Con una por rango los pide a la vez.
class RangeSource extends pmtiles.FetchSource {
  constructor(base) { super(base); this.base = base }
  getKey() { return this.base }
  getBytes(offset, length, ...rest) {
    this.url = `${this.base}?r=${offset}-${length}`
    return super.getBytes(offset, length, ...rest)
  }
}
const protocol = new pmtiles.Protocol()
maplibregl.addProtocol('pmtiles', protocol.tile)
function tilesUrl(file) {
  const url = new URL(file, location.href).href
  protocol.add(new pmtiles.PMTiles(new RangeSource(url)))
  return 'pmtiles://' + url
}

const map = new maplibregl.Map({
  container: 'map', center: [-99.908, 16.849], zoom: 15, pitch: 50,
  // Con 3 píxeles por punto, un celular dibuja más del doble y apenas se nota.
  pixelRatio: Math.min(devicePixelRatio, 2),
  style: {version: 8, sources: {}, layers: []}
})
map.on('load', () => {
  map.addSource('edificios', {type: 'vector', url: tilesUrl('./acapulco.pmtiles')})
  map.addLayer({
    id: 'volumen', type: 'fill-extrusion', source: 'edificios',
    // Más lejos, una casa mide unos 2 píxeles y caben demasiadas en pantalla.
    'source-layer': 'buildings', minzoom: 14,
    paint: {
      'fill-extrusion-color': '#d9c6a9',
      'fill-extrusion-height': ['coalesce', ['get', 'height'],
        ['*', 3, ['coalesce', ['get', 'num_floors'], 1]]]
    }
  })
})
```

Usa el centro de `config.json` para inspeccionar el resultado. Llama a `tilesUrl` una vez por archivo, también con las calles. Si tu alojamiento usa una CDN, pídele que ignore el parámetro `r` al guardar copias. Publica el visor con créditos visibles, comprueba los enlaces y completa la ficha con cifras verificables. Copia únicamente la ficha al [registro](../cities/) y sigue la [guía de contribución](../CONTRIBUTING.md).

## 6. Detalla por manzana (opcional)

Tu ciudad está completa con cajas. Si quieres agregar detalle por partes, como explica el [final de la guía](../GUIA_CREAR_CIUDAD.md#opcional-más-detalle-manzana-por-manzana), cada edificio debe saber en qué manzana está. Busca la clave de tu municipio en el [catálogo del INEGI](https://gaia.inegi.org.mx/wscatgeo/v2/mgem/buscar/acapulco), cambiando el nombre al final de la dirección, y pásala al asistente. Si el área toca varios municipios, separa sus claves con comas.

```sh
python3 starter/city_starter.py --name acapulco --bbox -99.918,16.841,-99.898,16.857 --blocks 12001
```

`build.sh` descarga además las manzanas del INEGI y anota la clave de la suya en cada edificio, como `cvegeo`. Las teselas crecen entre 11 y 14 %. Agrega a tus créditos «Fuente: INEGI, Marco Geoestadístico», como piden sus [términos de libre uso](https://www.inegi.org.mx/inegi/terminos.html).

El asistente también crea `manzanas.json`, la lista de tu ciudad. Empieza vacía y lleva solo las manzanas que alguien pidió o terminó:

```json
{
  "1200100012844022": {"lugar": "Una calle o referencia", "centro": [-99.904392, 16.851287], "nivel": 3},
  "120010001283A033": {"lugar": "Otra referencia", "centro": [-99.902850, 16.849910], "nivel": 1}
}
```

`nivel` es el que ya alcanzó. Con 1 es un pendiente que cualquiera puede tomar. Desde el 2, su modelo va en `manzanas/<clave>/` con el [formato de los monumentos](../spec/LANDMARK_SPEC.md), el origen en `centro` y la clave en minúsculas como `id`.

Si tu ciudad tiene relieve, el modelo puede decir dónde se apoya cada edificio. Sin eso, toda la manzana queda a la altura de su centro, y en una calle inclinada unas casas flotan y otras se hunden. Son dos datos:

- `_FEATURE_ID_0`: un atributo de cada vértice con el número de su edificio, desde 0.
- `anchors`: una lista en los `extras` del nodo, con el punto `[x, z]` donde se apoya cada edificio, en metros desde `centro` y en el mismo orden.

Para conocer la clave de una manzana, pega esto en la consola del visor y haz clic en un edificio:

```js
map.on('click', 'volumen', e => console.log(e.features[0].properties.cvegeo, e.lngLat.toArray()))
```

Copia [blocks.js](blocks.js) y [device.js](device.js) a tu visor, que necesita Three.js. A la fuente `edificios` agrégale `promoteId: 'cvegeo'`, y esto al final del evento de carga. Espera a que la primera vista esté lista:

```js
map.once('idle', async () => {
  const { addBlocks } = await import('./blocks.js')
  addBlocks(map, 'volumen')
})
```

Desde el zoom 18 cambia las cajas de cada manzana por su modelo, y las regresa cuando alguien se aleja. Three.js y los modelos se descargan un poco antes, desde el zoom 17, empezando por la manzana más cercana. Las pantallas táctiles cargan `lod0.glb` y las demás `lod1.glb`. La altura de las cajas no puede depender del zoom.

Crea el mapa con `canvasContextAttributes: { antialias: true }`, o los barandales se ven dentados. Para mirar desde la banqueta, agrega `maxPitch: 80`.

`device.js` decide antes de descargarlos si el equipo está para eso. Reconoce por su nombre las tarjetas gráficas lentas de Android y ChromeOS, y sabe si un iPhone o iPad está ahorrando batería. En esos equipos se quedan las cajas. No mide cuadros por segundo: en reposo un celular lento también dibuja 60, y cuando el detalle ya se trabó es tarde para decidir.

## 7. Que se vea como ciudad (opcional)

Overture casi no trae alturas en México, así que el mapa de la sección 5 queda de un piso. Con `--look`, el asistente prepara también alturas, colores, calles y árboles con datos abiertos, y una página lista para abrir. Necesita `--blocks`, porque las banquetas salen de las manzanas del INEGI:

```sh
python3 -m pip install numpy pyproj rasterio 'shapely>=2.1'
python3 starter/city_starter.py --name acapulco --bbox -99.918,16.841,-99.898,16.857 --blocks 12001 --look
sh work/acapulco/build.sh
npx serve work/acapulco
```

Abre la dirección que muestra el último comando. Las descargas se guardan en la carpeta de trabajo, así que la segunda vez es más rápido.

Las manzanas del INEGI pueden quedar varios metros a un lado de las casas y las calles de OpenStreetMap. Por eso `streets.py` las acomoda antes de dibujar, sin cambiar el archivo que descargaste.

- [heights.py](heights.py) le pone a cada edificio altura, pisos y colores. Mide con los modelos de elevación del INEGI y con Google Open Buildings, y anota en `height_source` de dónde salió cada altura.
- [streets.py](streets.py) dibuja banquetas, asfalto, camellones, cruces, parques, agua y monte.
- [trees.py](trees.py) busca los árboles en un mapa de alturas de Meta y el World Resources Institute, y [trees.js](trees.js) los dibuja. Sin la carpeta `arboles/`, la ciudad se ve igual pero sin ellos.
- [look.html](look.html) es la página, y [look.js](look.js) dibuja las ventanas, la luz y las sombras sobre las mismas cajas. No descarga texturas ni modelos. Si ya tienes un visor, copia solo `look.js` y llama a `addLook` en lugar de agregar la capa `volumen`.

Las ventanas, las puertas y casi todos los colores son generados. Siguen la altura de cada casa y los lados que tiene libres, pero no son los de verdad.

El lugar y la altura de cada árbol, y el ancho de su copa, se calcularon con imágenes de satélite. La página dice de cuándo son. Las de Acapulco son de febrero de 2020, antes del huracán Otis, así que muchos de esos árboles pueden ya no estar. La forma, el color y el tipo de árbol son generados: todos son frondosos, también donde hay palmeras.

`look.js` agrega líneas al shader de MapLibre, así que necesita exactamente la versión 6.23.1. Con otra quedan las cajas lisas y la consola lo dice. En un equipo lento o que ahorra batería, `device.js` lo reconoce y quedan los colores, los techos, la luz y unos árboles más sencillos.

La página ya muestra los modelos por manzana de la sección 6. Si tu ciudad tiene cerros, agrega `--terrain` al asistente y la página ya trae el relieve de la sección 4. Si ya tienes otro, agrega sus teselas a `config.json`, con la ruta desde esa carpeta o la dirección completa. `maxzoom` es su último nivel:

```json
"terrain": {"tiles": ["relieve/{z}/{x}/{y}.png"], "encoding": "terrarium", "tileSize": 256, "maxzoom": 14}
```

Deja visibles los créditos que ya trae.

## 8. Arma una manzana con un comando (opcional)

Con la ciudad de la sección 7 lista, esto arma el modelo de una manzana para verla desde la banqueta. Necesita [Node.js](https://nodejs.org) 22, y la primera línea se corre una sola vez:

```sh
npm install --prefix starter
python3 starter/block.py work/acapulco 1200100012844022
npx serve work/acapulco
```

Para conocer la clave de otra manzana, el clic de la sección 6 también funciona en la consola de esta página.

[block.py](block.py) parte de la altura, los colores y las ventanas que ya tienen las cajas, así que casi nada cambia de lugar cuando llega el modelo. Le agrega lo que una caja no puede: puertas y ventanas hundidas, balcones, rejas, pretiles, tinacos, y cortinas donde el INEGI registra un negocio. La primera vez descarga el Censo 2020 y el DENUE de tu estado, que en Guerrero son 24 MB. Después tarda unos segundos.

En `manzanas/<clave>/` quedan:

- `lod0.glb`, `lod1.glb` y `manifest.json`, que son el modelo, con licencia CC BY 4.0.
- `manzana.json`, con la descripción de cada casa. Lo inventado dice `"fuente": "generado"`. En `autor` puedes poner tu nombre.
- `plano.svg`, un plano con el número de cada casa y de sus lados a la calle.

Si ya tienes un visor con `look.js`, copia también [block-look.js](block-look.js) y llama a `addBlocks(map, 'volumen', { material: blockLook(map) })`, para que el modelo tenga la misma luz que las cajas.

`block.py` también anota la manzana en `manzanas.json`, con nivel 2 porque sus ventanas siguen siendo inventadas. Para poner las de verdad a partir de una foto, sigue [Fachadas de verdad](../docs/fachadas.md).

Agrega a tus créditos «Fuente: INEGI, Censo de Población y Vivienda 2020 y DENUE».

### Altura del modelo

En las manzanas generadas, `height_m` mide desde el origen local hasta el vértice más alto de `lod1.glb`. Incluye el desnivel de la base y elementos como tinacos o cuartos de azotea. Es una dimensión calculada del modelo. `height_source` enlaza este método. En el nodo del GLB, `extras.modelHeight` identifica la casa que aporta ese vértice, la altura de su muro y la procedencia de esa altura en `manzana.json`. Para un monumento individual sigue el requisito de medición del [estándar](../spec/LANDMARK_SPEC.md).

**English:** For a town, its name is enough: `--town "Real de Catorce"` finds any Mexican town or hamlet in INEGI's catalog, accents optional, prepares everything below, and leaves a small `publicar` folder ready for GitHub Pages or Cloudflare Pages. It also says how many houses may be missing and how many heights are guessed. For a city, generate a local working folder, build Overture building tiles, add OSM streets, turn INEGI's bare-earth terrain into ready tiles with `terrain.py`, then publish your viewer and contribute its metadata. Block-by-block detail is optional: `--blocks` tags each building with its official block, and `blocks.js` swaps boxes for models up close. `--look` adds measured heights, colors, streets and trees from open data, plus a ready page that draws windows, light and shadows on the same boxes. Where each tree stands and how tall it is comes from satellite imagery, whose date the page shows. Its shape, color and kind are generated. `block.py` then models a whole block with one command, and [Real fronts](../docs/fachadas.md#real-fronts) explains how to replace its made-up windows with the ones in a photo.
