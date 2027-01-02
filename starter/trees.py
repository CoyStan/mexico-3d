"""Busca los árboles de una ciudad en un mapa abierto de alturas. Lo llama build.sh cuando usas --look.

Meta y el World Resources Institute calcularon con imágenes de satélite qué tan alta es la vegetación de todo
el mundo, metro por metro. De ahí salen el lugar, la altura y el ancho de cada copa. La forma, el color y el
tipo de árbol son generados. También dónde va el tronco, si en medio de la copa hay una casa o una calle.

Escribe una carpeta para trees.js:
  arboles.json   la fecha de las imágenes y las teselas que tienen árboles
  X-Y.bin        una por tesela del zoom 15, en enteros de 16 bits. Primero, cuántos árboles hay en cada uno
                 de sus 8 x 8 cuadros. Luego tres números por árbol: x, y (de 0 a 65535 en la tesela) y el
                 tamaño, que es la altura en cuartos de metro por 256 más el radio de la copa en decímetros

Créditos para tu mapa: © Meta y World Resources Institute (CC BY 4.0), con la fecha de las imágenes.
"""
import argparse
import json
import math
import sys
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPException
from pathlib import Path
from urllib.request import Request, urlopen

import numpy as np
import rasterio
import shapely
from rasterio.features import rasterize
from rasterio.transform import from_origin
from rasterio.windows import Window
from shapely.geometry import shape

SOURCE = "https://dataforgood-fb-data.s3.amazonaws.com/forests/v2/global/dinov3_global_chm_v2_ml3"
# Cuántas descargas van a la vez, y de qué tamaño es cada pedazo.
MANY, PIECE = 32, 2 ** 20
PATIENCE = {"GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR", "GDAL_HTTP_TIMEOUT": 60, "GDAL_HTTP_MAX_RETRY": 3}
# Cada archivo del mapa es una tesela del zoom 10. La ciudad se recorre por teselas del zoom 15.
FILE, TILE = 32768, 1024
WORLD = FILE * 2 ** 10
# Sus coordenadas van en metros de Mercator, desde el ecuador y Greenwich.
HALF = math.pi * 6378137
PIXEL = 2 * HALF / WORLD
# En píxeles: la orilla que se agrega a cada tesela para no cortar copas, y el alcance de una copa.
BORDER, REACH = 48, 14
CELLS = 8
# Desde qué altura es un árbol, y a partir de qué altura una medida ya no es creíble en una ciudad mexicana.
LOWEST, HIGHEST = 2.5, 60
# Lo que derribó muchos árboles después de las imágenes: dónde, cuándo y cómo decirlo en la página.
STORMS = [((-100.1, 16.6, -99.5, 17.1), "2023-10-25", "antes del huracán Otis")]

parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
parser.add_argument("--bbox", required=True, help="oeste,sur,este,norte en WGS84")
parser.add_argument("--buildings", type=Path, required=True, help="edificios con altura, uno por línea")
parser.add_argument("--streets", type=Path, required=True, help="calles.geojson")
parser.add_argument("--out", type=Path, required=True, help="la carpeta de los árboles")
options = parser.parse_args()
west, south, east, north = map(float, options.bbox.split(","))
AREA = shapely.box(west, south, east, north)
# Metros de verdad en un píxel del mapa.
METER = 2 * math.pi * 6371008.8 * math.cos(math.radians((south + north) / 2)) / WORLD
downloads = options.buildings.parent / "descargas"


def to_pixels(places):
    """Pasa longitud y latitud a píxeles del mapa de alturas, contados desde su esquina noroeste."""
    x = (places[:, 0] + 180) / 360
    y = .5 - np.arcsinh(np.tan(np.radians(places[:, 1]))) / (2 * math.pi)
    return np.column_stack((x, y)) * WORLD


def fetch(url):
    """Descarga un archivo por pedazos, varios a la vez. En una red lenta, una sola conexión tarda horas o se corta."""
    def ask(first):
        for turn in range(4):
            try:
                piece = Request(url, headers={"Range": f"bytes={first}-{first + PIECE - 1}"})
                with urlopen(piece, timeout=60) as answer:
                    return answer.read(), int(answer.headers["Content-Range"].split("/")[1])
            except (OSError, HTTPException):
                if turn == 3:
                    raise

    start, size = ask(0)
    with ThreadPoolExecutor(MANY) as pool:
        return b"".join([start, *(part for part, _ in pool.map(ask, range(PIECE, size, PIECE)))])


def read_files(left, top, right, bottom):
    """Junta el pedazo que toca de cada archivo, y las fechas de las imágenes con las que se hizo."""
    heights = np.zeros((bottom - top, right - left), "uint8")
    dates = set()
    for x in range(left // FILE, (right - 1) // FILE + 1):
        for y in range(top // FILE, (bottom - 1) // FILE + 1):
            # Los archivos se llaman por su quadkey, con un dígito por zoom:
            # https://learn.microsoft.com/en-us/bingmaps/articles/bing-maps-tile-system
            name = "".join(str((x >> bit & 1) + 2 * (y >> bit & 1)) for bit in range(9, -1, -1))
            across = range(max(left, x * FILE) // TILE, (min(right, (x + 1) * FILE) - 1) // TILE + 1)
            down = range(max(top, y * FILE) // TILE, (min(bottom, (y + 1) * FILE) - 1) // TILE + 1)
            squares = [(slice(max(top, b * TILE), min(bottom, (b + 1) * TILE)),
                        slice(max(left, a * TILE), min(right, (a + 1) * TILE))) for b in down for a in across]
            path = f"/vsicurl/{SOURCE}/chm/{name}.tif"

            def read_square(square):
                rows, columns = square
                with rasterio.Env(**PATIENCE), rasterio.open(path) as file:
                    heights[rows.start - top:rows.stop - top, columns.start - left:columns.stop - left] = file.read(
                        1, window=Window(columns.start - x * FILE, rows.start - y * FILE,
                                         columns.stop - columns.start, rows.stop - rows.start))

            with ThreadPoolExecutor(MANY) as pool:
                list(pool.map(read_square, squares))
            # Las fechas vienen en un archivo de 10 a 66 MB.
            pictures = json.loads(fetch(f"{SOURCE}/metadata/{name}.geojson"))["features"]
            dates |= {one["properties"]["acq_date"][:10] for one in pictures
                      if shape(one["geometry"]).intersects(AREA)}
    if not dates:
        # Sin fecha no se puede decir qué tan viejos son los árboles.
        raise LookupError("el mapa no dice de cuándo son sus imágenes")
    return heights, sorted(dates)


def read_canopy(left, top, right, bottom):
    """Las alturas de la ciudad. Lo que ya bajó se usa otra vez."""
    path = downloads / f"arboles{options.bbox}.tif"
    if not path.exists():
        heights, dates = read_files(left, top, right, bottom)
        downloads.mkdir(exist_ok=True)
        partial = path.with_suffix(".part")
        place = from_origin(left * PIXEL - HALF, HALF - top * PIXEL, PIXEL, PIXEL)
        rows, columns = heights.shape
        with rasterio.open(partial, "w", driver="GTiff", width=columns, height=rows, count=1, dtype="uint8",
                           crs="EPSG:3857", transform=place, compress="deflate") as file:
            file.write(heights, 1)
            file.update_tags(dates=",".join(dates))
        partial.rename(path)
    with rasterio.open(path) as file:
        return file.read(1), file.tags()["dates"].split(",")


def read_shapes():
    """Los edificios con su altura, y todo lo demás donde no puede haber un tronco."""
    shapes, heights = [], []
    with options.buildings.open(encoding="utf-8") as lines:
        for line in lines:
            building = json.loads(line.lstrip("\x1e"))
            shapes.append(shape(building["geometry"]))
            heights.append(building["properties"].get("height") or 3)
    for street in json.loads(options.streets.read_text(encoding="utf-8"))["features"]:
        if street["properties"]["tipo"] in ("calle", "piso", "agua"):
            shapes.append(shape(street["geometry"]))
            heights.append(0)
    return shapely.transform(np.array(shapes), to_pixels), np.array(heights)


def find_peaks(canopy):
    """La punta de cada árbol: lo más alto de su alrededor. Entre más alto es, más lejos llega su copa.

    La idea es de Popescu y Wynne, 2004: https://doi.org/10.14358/PERS.70.5.589
    """
    rows, columns = canopy.shape
    padded = np.pad(canopy, 5)
    near, peaks, done = canopy.copy(), np.zeros(canopy.shape, bool), 0
    for lowest, highest, reach in ((LOWEST, 6, 2), (6, 11, 3), (11, 17, 4), (17, HIGHEST, 5)):
        for down in range(5 - reach, 6 + reach):
            for across in range(5 - reach, 6 + reach):
                # Lo de más adentro ya se comparó en la vuelta anterior.
                if done < (down - 5) ** 2 + (across - 5) ** 2 <= reach ** 2 + 1:
                    np.maximum(near, padded[down:down + rows, across:across + columns], out=near)
        done = reach ** 2 + 1
        peaks |= (canopy >= lowest) & (canopy < highest) & (canopy >= near)
    return np.nonzero(peaks)


def around(values, y, x):
    """Lo que hay alrededor de un píxel. No se sale de la tabla, porque se usa lejos de la orilla."""
    return values[y - REACH:y + REACH + 1, x - REACH:x + REACH + 1]


DISTANCE = np.hypot(*np.mgrid[-REACH:REACH + 1, -REACH:REACH + 1])


def find_trees(heights):
    """Separa las copas. De cada árbol regresa dónde está, en píxeles, y su altura y el radio, en metros."""
    canopy = np.pad(heights, REACH).astype("float32")
    # Cada altura se mezcla con las de junto, para que una rama suelta no cuente como otro árbol.
    smooth = canopy.copy()
    for axis in (0, 1):
        smooth = (np.roll(smooth, 1, axis) + 2 * smooth + np.roll(smooth, -1, axis)) / 4
    # Un poco de azar, para que una copa plana tenga una sola punta.
    smooth += np.random.default_rng(1).random(canopy.shape, "float32") / 100
    owner = np.full(canopy.shape, -1)
    nearest = np.ones(canopy.shape, "float32")
    trees = []
    # Primero las puntas. Después, dos veces, lo que ninguna copa alcanzó a cubrir, como en un bosque.
    for _ in range(3):
        for y, x in zip(*find_peaks(np.where((owner < 0) & (canopy >= LOWEST), smooth, 0))):
            height = smooth[y, x]
            # Cada píxel es de la copa que le queda más cerca, contando en radios.
            distance = DISTANCE * METER / (1.4 + .42 * height)
            closer = (distance < around(nearest, y, x)) & (around(canopy, y, x) >= max(2, .4 * height))
            around(nearest, y, x)[closer] = distance[closer]
            around(owner, y, x)[closer] = len(trees)
            trees.append((y - REACH, x - REACH, height))
    if not trees:
        return np.zeros((0, 2), int), np.zeros(0), np.zeros(0)
    pixels = np.bincount(owner[owner >= 0], minlength=len(trees))
    y, x, height = np.array(trees).T
    return np.column_stack((y, x)).astype(int), height, np.sqrt(pixels / math.pi) * METER


def plant(places, heights, crowns, roofs, free):
    """Saca los troncos de casas y calles, y angosta las copas que se meterían en un muro."""
    kept = []
    for i, (y, x) in enumerate(places + REACH):
        distance = np.where(around(free, y, x), DISTANCE, np.inf)
        spot = np.unravel_index(distance.argmin(), distance.shape)
        # Sin suelo libre bajo su copa, es algo que crece en una azotea.
        if distance[spot] * METER > max(1.3 * crowns[i], 2.2):
            continue
        y, x = y + spot[0] - REACH, x + spot[1] - REACH
        # Arriba de una casa baja sí cabe una copa.
        walls = DISTANCE[around(roofs, y, x) > .35 * heights[i]]
        room = walls.min(initial=REACH) * METER - .3
        kept.append((y - REACH, x - REACH, heights[i], min(crowns[i], max(room, .5 * crowns[i], .8))))
    return np.array(kept).reshape(-1, 4)


def fill_tile(canopy, shapes, heights, index, left, top):
    """Los árboles de una tesela, listos para su archivo."""
    side = TILE + 2 * BORDER
    corner = np.array([left - BORDER, top - BORDER])
    near = index.query(shapely.box(*corner, *(corner + side)))
    local = shapely.transform(shapes[near], lambda places: places - corner)
    # Primero lo bajo y luego lo alto, para que gane el techo de más arriba.
    order = np.argsort(heights[near], kind="stable")
    drawn = [(local[i], heights[near][i]) for i in order]
    roofs = rasterize(drawn, (side, side), dtype="float32") if drawn else np.zeros((side, side), "float32")
    solid = rasterize(((one, 1) for one, _ in drawn), (side, side), all_touched=True) if drawn else roofs
    # Un techo alto a veces parece una copa. Sobre una casa, solo cuenta lo que sale por encima.
    canopy = np.where((canopy > HIGHEST) | (roofs > 0) & (canopy < roofs + 2), 0, canopy)
    trees = plant(*find_trees(canopy), np.pad(roofs, REACH), np.pad(solid == 0, REACH))
    # Cada árbol es de una sola tesela, aunque su copa se vea desde la de junto.
    trees[:, :2] -= BORDER
    trees = trees[((trees[:, :2] >= 0) & (trees[:, :2] < TILE)).all(1) & (trees[:, 3] >= .8)]
    if not len(trees):
        return None
    y, x = (trees[:, :2] + np.random.default_rng(2).random((len(trees), 2))).T
    height, crown = np.round(trees[:, 2] * 4), np.minimum(np.round(trees[:, 3] * 10), 255)
    cell = (y * CELLS // TILE).astype(int) * CELLS + (x * CELLS // TILE).astype(int)
    table = np.column_stack((x * 65536 / TILE, y * 65536 / TILE, height * 256 + crown)).astype("<u2")
    counts = np.bincount(cell, minlength=CELLS ** 2).astype("<u2")
    return np.concatenate((counts, table[np.argsort(cell, kind="stable")].ravel()))


def main():
    (left, top), (right, bottom) = to_pixels(np.array([[west, north], [east, south]])).astype(int)
    try:
        with rasterio.Env(**PATIENCE):
            canopy, dates = read_canopy(left, top, right, bottom)
    except Exception as error:
        # Casi siempre es la red. La ciudad también se ve bien sin árboles.
        print(f"Sin árboles. Repite el comando para intentarlo otra vez: {error}", file=sys.stderr)
        return
    shapes, heights = read_shapes()
    index = shapely.STRtree(shapes)
    options.out.mkdir(exist_ok=True)
    tiles, total = [], 0
    for y in range(top // TILE, (bottom - 1) // TILE + 1):
        for x in range(left // TILE, (right - 1) // TILE + 1):
            from_x, from_y = x * TILE - BORDER - left, y * TILE - BORDER - top
            part = np.zeros((TILE + 2 * BORDER,) * 2, "uint8")
            down, across = max(-from_y, 0), max(-from_x, 0)
            inside = canopy[from_y + down:from_y + len(part), from_x + across:from_x + len(part)]
            part[down:down + inside.shape[0], across:across + inside.shape[1]] = inside
            data = fill_tile(part, shapes, heights, index, x * TILE, y * TILE)
            if data is not None:
                data.tofile(options.out / f"{x}-{y}.bin")
                tiles.append(f"{x}-{y}")
                total += (len(data) - CELLS ** 2) // 3
    notes = [note for place, date, note in STORMS
             if dates[-1] < date and AREA.intersects(shapely.box(*place))]
    about = {"dates": dates, "note": ", ".join(notes), "tiles": tiles}
    (options.out / "arboles.json").write_text(json.dumps(about, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"{total} árboles, con imágenes de {' a '.join(sorted({dates[0], dates[-1]}))}")


main()
