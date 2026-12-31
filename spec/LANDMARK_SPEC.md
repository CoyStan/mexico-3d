# Estándar abierto de monumentos 3D · v1

Publica una carpeta por monumento en el repositorio de tu ciudad. Conserva el mismo punto de anclaje y escala en los tres archivos.

| Archivo | Contenido |
| --- | --- |
| `manifest.json` | Metadatos según [el esquema](landmark.schema.json). Resuelve la referencia a [city.schema.json](city.schema.json) en la misma carpeta de esquemas. |
| `lod0.glb` | Modelo web inicial de menos de 300 KB (300 000 bytes), con silueta y materiales reconocibles. |
| `lod1.glb` | Versión detallada para inspección cercana. Se carga bajo demanda. |

Aquí `lod0` es el nivel ligero y `lod1` el detallado. Unity, Unreal y algunos visores los numeran al revés. Si tus archivos vienen de ahí, intercambia sus nombres para que el visor no cargue primero el más pesado.

## Ubicación y medidas

Usa `version` 1, un `id` estable en minúsculas, `name`, el `city_id` de la ficha y `center` en grados WGS84 [longitud, latitud]. El origen local es el centro de la base. Exporta glTF 2.0 binario en metros (`units` igual a `m`), con +X al este, +Y arriba y -Z al norte. Aplica las transformaciones y deja la base en y=0. El visor añade la elevación del terreno una sola vez.

Registra en `height_m` la altura real de la base al punto más alto modelado. En `height_source` enlaza la medición del INEGI o una publicación que la documente. Explica en tu repositorio qué incluye la medida, en especial antenas o remates. Si usas fotogrametría estereoscópica del INEGI de 1.5 m, identifica el producto y la metodología. Evita presentar una estimación como medición publicada.

## Geometría y materiales

- Incluye `attributes` con los valores `["NORMAL", "_PANEL"]`. Cada primitiva de ambos niveles conserva normales unitarias por vértice y un atributo escalar entero sin signo `_PANEL` (`UNSIGNED_BYTE` o `UNSIGNED_SHORT`), sin normalización.
- En `panels` relaciona cada índice decimal con una clase PBR, por ejemplo `{"0":"piedra","1":"vidrio","2":"metal"}`. Conserva los índices entre niveles. Separa vértices en las fronteras entre clases y asigna materiales glTF metallic-roughness como presentación predeterminada.
- Empaqueta texturas y buffers dentro del GLB. Verifica los atributos después de comprimir o simplificar.

## Compresión

Comprime con Meshopt mediante `EXT_meshopt_compression` y `KHR_mesh_quantization`. El visor debe cargar el decodificador de Meshopt y aplicar la escala y la posición que la cuantización guarda en el nodo. Deja las texturas en PNG o JPEG. Evita Draco y KTX2, que necesitan otros decodificadores, y `KHR_meshopt_compression`, que three.js solo lee a partir de la versión r183.

Este comando conserva `_PANEL` y las normales:

```sh
npx @gltf-transform/cli meshopt original.glb lod0.glb
```

`gltfpack` 1.3 siempre elimina `_PANEL`, porque solo conserva los atributos que conoce. Blender exporta los atributos enteros como `FLOAT`, así que convierte `_PANEL` a `UNSIGNED_BYTE` antes de comprimir.

## Entrega

Indica `author` y `license` (MIT, CC-BY-4.0 o CC0-1.0) y adjunta los créditos y permisos de las texturas. Antes de publicar, prepara el [entorno de Python](../README.md#desarrollo-local) y comprueba la carpeta desde la raíz de este repositorio:

```sh
python3 scripts/validate_landmark.py ruta/al/monumento
```

Puedes pasarle varias carpetas a la vez. El esquema solo verifica metadatos. El script revisa también el peso, los atributos, las medidas y el orden de los niveles. Corrige los errores y confirma los avisos. Acepta diferencias de 50 cm en el anclaje y, en la altura, de 50 cm o 1 %, lo que sea mayor. El modelo puede bajar de y=0 para asentarse en un terreno inclinado, con aviso a partir de 2 m.

Meshopt oculta los índices de `_PANEL`. Para comprobarlos, copia el manifiesto y los GLB sin comprimir a otra carpeta, con los mismos nombres, y revísala con el script. Ahí no importa que `lod0.glb` pese de más.

Después pasa ambos archivos por el [validador de glTF](https://github.khronos.org/glTF-Validator/), que revisa el resto del formato. Ábrelos en un visor y alterna niveles sobre el mapa. Revisa la orientación y la continuidad de los materiales.
