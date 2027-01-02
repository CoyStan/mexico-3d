"""Hace el relieve de una ciudad con datos abiertos, en teselas para MapLibre.

En la ciudad usa el terreno de 5 m del INEGI, que no trae edificios. Alrededor, y donde el INEGI no tiene,
usa Mapterhorn. En México es Copernicus GLO-30, que mide cada 30 m y sí los trae.

Créditos para tu mapa: INEGI (Modelos Digitales de Elevación de 5 m), © Mapterhorn y Copernicus WorldDEM-30
(© DLR e.V. 2010-2014 y © Airbus Defence and Space GmbH 2014-2018, provisto por COPERNICUS, la Unión
Europea y la ESA).
"""
import argparse
import math
import sys
import tempfile
import warnings
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.error import HTTPError

import numpy as np
import rasterio
from rasterio.errors import NotGeoreferencedWarning
from rasterio.transform import from_origin
from rasterio.warp import Resampling, reproject

from elevation import download, sheet, unpack

# En el zoom 13 cada píxel promedia unos 18 m. Con más detalle las casas no quedan mejor sobre su calle, y
# habría que descargar 16 veces más teselas.
ZOOMS = range(9, 14)
# En metros. En esta orilla, el terreno del INEGI se convierte poco a poco en el de alrededor.
MARGIN = 600
# El ancho del mundo en los mapas web, en metros.
WORLD = 40_075_016.686
MAPTERHORN = "https://tiles.mapterhorn.com"

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--bbox", required=True, help="oeste,sur,este,norte en WGS84")
parser.add_argument("--out", type=Path, required=True, help="carpeta para las teselas")
parser.add_argument("--no-inegi", action="store_true",
                    help="solo Mapterhorn, por si en tu ciudad el terreno del INEGI sube por los techos")
options = parser.parse_args()
west, south, east, north = map(float, options.bbox.split(","))
downloads = options.out.parent / "descargas"
downloads.mkdir(parents=True, exist_ok=True)
# Las teselas no llevan coordenadas: las dice su nombre.
warnings.simplefilter("ignore", NotGeoreferencedWarning)


def tile(lng, lat, zoom):
    """En qué tesela cae un punto, con decimales."""
    y = .5 - math.asinh(math.tan(math.radians(lat))) / (2 * math.pi)
    return (lng + 180) / 360 * 2 ** zoom, y * 2 ** zoom


def grid(zoom):
    """Las teselas que tocan la ciudad: la primera, cuántos píxeles suman y dónde quedan en el mapa."""
    (x0, y0), (x1, y1) = tile(west, north, zoom), tile(east, south, zoom)
    # Media tesela más por lado, para que la ciudad no termine en un precipicio.
    left, top = math.floor(x0 - .5), math.floor(y0 - .5)
    shape = (math.floor(y1 + .5) - top + 1) * 256, (math.floor(x1 + .5) - left + 1) * 256
    pixel = WORLD / 2 ** zoom / 256
    corner = from_origin(left * 256 * pixel - WORLD / 2, WORLD / 2 - top * 256 * pixel, pixel, pixel)
    return left, top, shape, corner


def read_inegi(key):
    """El terreno de una hoja del INEGI. Si no se puede, devuelve el motivo y ahí queda el de Mapterhorn."""
    try:
        with tempfile.TemporaryDirectory() as folder:
            with rasterio.open(unpack(key, "terreno", downloads, Path(folder, "ground"))) as file:
                ground = file.read(1)
                return np.where(ground > -100, ground, np.nan), file.transform, 32600 + int(key[1:3])
    except Exception as problem:
        return f"{key}: {problem}"


def read_around(zoom):
    """El terreno de alrededor. Una tesela de Mapterhorn es de un zoom menos y cubre cuatro nuestras."""
    left, top, (height, width), _ = grid(zoom)
    x0, y0 = left // 2, top // 2
    columns, rows = (left + width // 256 + 1) // 2 - x0, (top + height // 256 + 1) // 2 - y0
    ground = np.zeros((rows * 512, columns * 512), "float32")
    for row in range(rows):
        for column in range(columns):
            name = f"{zoom - 1}/{x0 + column}/{y0 + row}.webp"
            path = downloads / f"mapterhorn-{name.replace('/', '-')}"
            if not path.exists():
                try:
                    download(f"{MAPTERHORN}/{name}", path)
                except HTTPError as problem:
                    # Mar adentro no hay teselas. Ahí la altura se queda en cero.
                    if problem.code == 404:
                        continue
                    raise
            try:
                with rasterio.open(path) as file:
                    if file.driver != "WEBP" or file.shape != (512, 512) or file.count < 3:
                        raise ValueError("Se esperaba una tesela WebP de 512 por 512 con tres canales")
                    red, green, blue = file.read((1, 2, 3)).astype("float32")
            except (OSError, rasterio.errors.RasterioError, ValueError) as problem:
                # A veces el servidor contesta con una página de error y código 200.
                path.unlink(missing_ok=True)
                raise OSError(f"{name}: {problem}") from problem
            place = slice(row * 512, row * 512 + 512), slice(column * 512, column * 512 + 512)
            ground[place] = red * 256 + green + blue / 256 - 32768
    # Se leen completas y aquí se recortan a las nuestras.
    row, column = (top - y0 * 2) * 256, (left - x0 * 2) * 256
    return ground[row:row + height, column:column + width]


def blend(ground, around, steps):
    """Junta los dos terrenos poco a poco, para que no se note dónde."""
    # Cuánto cuenta el del INEGI: nada donde falta, y desde ahí sube en cada píxel hasta contar todo.
    weight = np.isfinite(ground).astype("float32")
    for _ in range(steps):
        edge = np.pad(weight, 1, mode="edge")
        lowest = np.minimum.reduce([edge[:-2, 1:-1], edge[2:, 1:-1], edge[1:-1, :-2], edge[1:-1, 2:]])
        weight = np.minimum(weight, lowest + 1 / steps)
    return np.where(weight > 0, around + weight * (ground - around), around)


def save(heights, zoom, left, top):
    """Guarda las teselas en el formato Terrarium, de Mapzen: rojo * 256 + verde + azul / 256 - 32768 metros.

    https://github.com/tilezen/joerd/blob/master/docs/formats.md
    """
    # Con pasos de 6 cm pesan menos y no se nota.
    value = np.round((heights + 32768) * 16) / 16
    colors = np.stack([value // 256, value % 256 // 1, value % 1 * 256]).astype("uint8")
    for row in range(0, heights.shape[0], 256):
        for column in range(0, heights.shape[1], 256):
            path = options.out / f"{zoom}/{left + column // 256}/{top + row // 256}.webp"
            path.parent.mkdir(parents=True, exist_ok=True)
            with rasterio.open(path, "w", driver="WEBP", width=256, height=256, count=3, dtype="uint8",
                               LOSSLESS=True) as file:
                file.write(colors[:, row:row + 256, column:column + 256])


# ---- 1. Descarga las hojas del INEGI que tocan la ciudad y su orilla, y lo de alrededor

shrink = math.cos(math.radians(north))
lng, lat = MARGIN / 111_320 / shrink, MARGIN / 110_574
# Una hoja mide más de 0.05 grados, así que con un punto cada tanto no se escapa ninguna.
columns = np.linspace(west - lng, east + lng, 2 + int((east - west + 2 * lng) / .05))
rows = np.linspace(south - lat, north + lat, 2 + int((north - south + 2 * lat) / .05))
keys = [] if options.no_inegi else sorted({sheet(x, y) for x in columns for y in rows})
with ThreadPoolExecutor(8) as pool:
    results = pool.map(read_inegi, keys)
    try:
        surroundings = list(pool.map(read_around, ZOOMS))
    except OSError as problem:
        sys.exit(f"No pude descargar el terreno de alrededor. Repite el comando. {problem}")
    results = list(results)
sheets = [one for one in results if isinstance(one, tuple)]
problems = [one for one in results if isinstance(one, str)]
if problems:
    print(f"Hojas del INEGI que faltan: {len(problems)} de {len(keys)}. Ahí queda Mapterhorn. {problems[0]}")

# ---- 2. Junta los dos terrenos en cada zoom

for zoom, around in zip(ZOOMS, surroundings):
    left, top, shape, corner = grid(zoom)
    ground = np.full(shape, np.nan, "float32")
    for heights, start, zone in sheets:
        reproject(heights, ground, src_transform=start, src_crs=zone, src_nodata=np.nan, dst_transform=corner,
                  dst_crs=3857, dst_nodata=np.nan, init_dest_nodata=False, resampling=Resampling.average)
    save(blend(ground, around, max(1, round(MARGIN / shrink / corner.a))), zoom, left, top)
sizes = [path.stat().st_size for path in options.out.glob("*/*/*.webp")]
print(f"Relieve listo: {len(sizes)} teselas, {sum(sizes) / 1e6:.1f} MB")
