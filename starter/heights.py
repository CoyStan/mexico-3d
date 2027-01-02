"""Da a cada edificio altura, pisos, colores y los lados con ventanas. Lo llama build.sh cuando usas --look.

La altura sale de dos medidas abiertas: los modelos del INEGI, techos menos terreno cada 5 m, y Google Open
Buildings 2.5D Temporal, de 2023. En `height_source` queda cuál se usó: inegi, google, mapeada (alguien la
puso en el mapa), pisos (calculada con los pisos mapeados), supuesta (3 m, porque nadie la conoce) o foto (la
de una fachada que alguien hizo con block.py).
"""
import colorsys
import json
import random
import re
import sys
import tempfile
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import urlopen

import numpy as np
import rasterio
import shapely
from pyproj import Transformer
from rasterio.features import rasterize
from rasterio.transform import from_origin
from rasterio.vrt import WarpedVRT
from rasterio.warp import transform_bounds
from rasterio.windows import from_bounds
from shapely.geometry import shape

from elevation import sheet, unpack

# La ciudad se mide por partes de 1.2 km, para que quepa en la memoria. Son 30 por hoja del INEGI.
PARTS_PER_DEGREE = np.array([90, 96])
# De cada parte se lee un cuadro de estos metros, con algo de orilla para no cortar edificios.
SIDE = 1400
GOOGLE = "https://storage.googleapis.com/"
BUCKET = "open-buildings-temporal-data"
PATIENCE = {"GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR", "CPL_VSIL_CURL_CHUNK_SIZE": 262144,
            "GDAL_HTTP_TIMEOUT": 60, "GDAL_HTTP_MAX_RETRY": 3, "GDAL_HTTP_RETRY_DELAY": 2}
# Colores de edificios mapeados en OpenStreetMap en 23 zonas de México, ya asoleados, y cuántas veces salen.
WALLS = {
    "#ededed": 61, "#bdbdbd": 49, "#ead7b4": 38, "#e4d58c": 26, "#dfafac": 18, "#a25f3f": 16, "#cbeacf": 16,
    "#e1ac56": 16, "#edd0b6": 13, "#7f96ad": 12, "#905c37": 7, "#9ebdc8": 7, "#edc59d": 7, "#ccb392": 6,
    "#788694": 5, "#7e8d9c": 5, "#edb25a": 5, "#702b2b": 3, "#b1a0d2": 3, "#c86464": 3, "#ca8a7b": 3,
    "#edbd5a": 3, "#ede8d1": 3, "#439c9c": 2, "#8c4f35": 2, "#caaaab": 2, "#d6b78f": 2, "#ed5a5a": 2,
    "#edb95a": 2, "#eded5a": 2,
}
# Lo mismo, de los 420 edificios de ocho pisos o más que tienen color en el mapa de todo el país. Casi ninguno es
# amarillo, verde o rosa.
TOWERS = {
    "#e8eae9": 84, "#bbb6af": 57, "#c8ccd3": 46, "#c0a087": 46, "#728497": 45, "#ead8b0": 40, "#d18a62": 30,
    "#ede3ce": 22, "#e7a275": 20, "#95493a": 12, "#27211b": 10, "#dbc4c3": 8,
}
ROOFS = {
    "#c26f4a": 68, "#e3cdb0": 32, "#bdbdbd": 28, "#ead7b4": 24, "#ededed": 24, "#a15c3d": 15, "#7e8d9c": 13,
    "#c78a6e": 11, "#d6b78f": 8, "#863333": 5, "#c2704c": 5, "#ccb392": 4, "#e7d6bf": 4, "#7b5b2f": 3,
    "#e0d0ba": 3, "#905c37": 2, "#b8986f": 2, "#da815a": 2, "#dfccaa": 2,
}
STONE = "#cfc4b0"
# Usos de Overture con muros abiertos, con su facade_type, y usos con muros lisos.
OPEN = {"parking": 1, "roof": 2, "carport": 2, "transportation": 2, "train_station": 2}
BLANK = {"outbuilding", "service", "agricultural", "transportation", "kiosk", "stadium", "grandstand"}


def read(path):
    with open(path, encoding="utf-8") as lines:
        for line in lines:
            yield json.loads(line.lstrip("\x1e"))


def facade(properties):
    """Cómo son sus muros: 0 con ventanas, 1 estacionamiento abierto, 2 techo sobre postes, -1 lisos."""
    kind, use = properties.get("subtype"), properties.get("class")
    # Una iglesia o un museo con nombre los conoce todo el mundo. No les inventamos ventanas.
    if kind == "religious" or kind in ("civic", "entertainment") and properties.get("names"):
        return -1
    return OPEN.get(use, -1 if kind in BLANK or use in BLANK else 0)


def faded(color):
    """En el mapa los colores son puros. La pintura al sol es más pálida y más gris."""
    if not re.fullmatch("#[0-9A-Fa-f]{6}", color or ""):
        return None
    hue, saturation, value = colorsys.rgb_to_hsv(*(int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)))
    paint = colorsys.hsv_to_rgb(hue, min(.85 * saturation, .62), min(.1 + .85 * value, .93))
    return "#" + "".join(f"{round(255 * part):02x}" for part in paint)


# ---- Descargas. De cada una se guarda solo la altura sobre el suelo.

def save(name, heights, zone, left, top, step):
    # Con otro nombre hasta terminar, por si algo se interrumpe.
    unfinished = downloads / f"{name}.part"
    rows, columns = heights.shape
    with rasterio.open(unfinished, "w", driver="GTiff", width=columns, height=rows, count=1, dtype="float32",
                       crs=zone, transform=from_origin(left, top, step, step), nodata=np.nan,
                       compress="deflate") as file:
        file.write(heights.round(1), 1)
    unfinished.rename(downloads / f"{name}.tif")


def get_inegi(name, key):
    """Techos menos terreno en una hoja, cada 5 m."""
    with tempfile.TemporaryDirectory() as folder:
        with rasterio.open(unpack(key, "superficie", downloads, Path(folder, "roofs"))) as file:
            roofs, bounds = file.read(1), file.bounds
        with rasterio.open(unpack(key, "terreno", downloads, Path(folder, "ground"))) as file:
            # A veces trae una fila más o una menos.
            window = from_bounds(*bounds, file.transform)
            ground = file.read(1, window=window, boundless=True, fill_value=file.nodata,
                               out_shape=roofs.shape)
    heights = np.where((roofs > -100) & (ground > -100), roofs - ground, np.nan)
    save(name, heights, 32600 + int(key[1:3]), bounds.left, bounds.top, 5)


def list_google(zone):
    """Los archivos de Google en una zona UTM: sus orillas, en metros, y su dirección."""
    query = f"storage/v1/b/{BUCKET}/o?fields=items(name)&matchGlob=v1/manifests/*_EPSG_{zone}_2023_06_30.json"
    files = []
    for item in json.load(urlopen(GOOGLE + query, timeout=60))["items"]:
        index = json.load(urlopen(f"{GOOGLE}{BUCKET}/{item['name']}", timeout=60))
        address = "/vsicurl/" + index["uriPrefix"].replace("gs://", GOOGLE)
        for group in index["tilesets"]:
            for file in group["sources"]:
                left, top = file["affineTransform"]["translateX"], file["affineTransform"]["translateY"]
                right = left + file["dimensions"]["width"] / 2
                bottom = top - file["dimensions"]["height"] / 2
                files.append((left, bottom, right, top, address + file["uris"][0]))
    return files


def get_google(name, zone, left, top, beside):
    """La altura que calculó Google en una parte, cada 2 m. Su detalle real es de unos 4 m."""
    def shared(file):
        width = min(file[2], box[2]) - max(file[0], box[0])
        height = min(file[3], box[3]) - max(file[1], box[1])
        return max(0, width) * max(0, height)

    place = box = left, top - SIDE, left + SIDE, top
    heights = np.full((SIDE // 2, SIDE // 2), np.nan)
    pending = np.full(heights.shape, True)
    # Los archivos se enciman y ahí dicen lo mismo. Casi siempre basta con el que cubre más.
    nearest = sorted(filter(shared, google_files[zone].result()), key=shared, reverse=True)
    files = [(zone, *file) for file in nearest]
    if beside != zone:
        box = transform_bounds(zone, beside, *place)
        files += [(beside, *file) for file in filter(shared, google_files[beside].result())]
    for grid, *_, address in files:
        if not pending.any():
            break
        with rasterio.Env(**PATIENCE), rasterio.open(address) as source:
            if grid == zone:
                window = from_bounds(*place, source.transform)
                high, presence = source.read((2, 3), window=window, boundless=True, fill_value=-1,
                                             out_shape=(2, *heights.shape))
            else:
                with WarpedVRT(source, crs=zone, transform=from_origin(left, top, 2, 2), width=SIDE // 2,
                               height=SIDE // 2, nodata=-1) as turned:
                    high, presence = turned.read((2, 3))
        # Google recomienda tomar como edificio lo que pasa de 0.34.
        heights = np.where(pending & (presence >= .34), high, heights)
        pending &= presence < 0
    save(name, heights, zone, left, top, 2)


def fetch(task):
    """Una descarga. Si no se puede, devuelve el motivo y la ciudad sigue con la otra medida."""
    get, name, *rest = task
    try:
        get(name, *rest)
    except Exception as problem:
        return f"{name}: {problem}"


# ---- Medidas

def measure(name, marks, left, top, share, least, count):
    """En cada edificio, la altura que rebasa a esa parte de sus metros cuadrados. Cero si no hay dato."""
    result, path = np.zeros(count), downloads / f"{name}.tif"
    if not path.exists():
        return result
    with rasterio.open(path) as file:
        window = from_bounds(left, top - SIDE, left + SIDE, top, file.transform)
        grid = file.read(1, window=window, boundless=True, fill_value=np.nan, out_shape=marks.shape)
    seen = (marks > 0) & np.isfinite(grid)
    building, height = marks[seen] - 1, grid[seen]
    # Ordenados por edificio y altura, el valor buscado está a esa parte del camino.
    order = np.lexsort((height, building))
    building, height = building[order], height[order]
    first = np.flatnonzero(np.diff(building, prepend=-1))
    amount = np.diff(first, append=len(building))
    typical = height[first + ((amount - 1) * share).astype(int)]
    good = (amount >= least) & (typical >= 2.2)
    result[building[first[good]]] = typical[good]
    return result


def storey(heights, usual):
    """Cuánto mide un piso según esa medida, donde alguien ya contó los pisos."""
    counted = (heights > 0) & (floors > 0) & (floors < 5)
    return np.median(heights[counted] / floors[counted]) if counted.sum() >= 10 else usual


def to_metres(geometry):
    """Metros hacia el este y el norte desde la esquina de la ciudad."""
    return shapely.transform(geometry, lambda points: (points - corner) * scale)


def ahead(points, out, distance):
    """Qué edificios hay enfrente de cada punto de un muro, hasta esa distancia."""
    far = points + np.reshape(distance, (-1, 1)) * out
    looks = shapely.linestrings(np.stack((points + .4 * out, far), axis=1))
    return neighbours.query(looks, predicate="intersects")


def faces_street(points, out, own):
    """Si entre un punto de un muro y la orilla de su manzana, a menos de 15 m, no hay otro edificio."""
    edge, start = edges[own], shapely.points(points + .4 * out)
    looks = shapely.linestrings(np.stack((points + .4 * out, points + 15 * out), axis=1))
    crossing = shapely.intersection(looks, shapely.boundary(edge))
    # A una casa que ya está en la orilla le bastan 3 m libres.
    reach = np.where(shapely.contains(edge, start), np.maximum(3, shapely.distance(start, crossing) + .4), 3)
    street = np.isfinite(reach) & ~shapely.is_missing(edge)
    look, other = ahead(points, out, np.where(street, reach, 3))
    street[look[other != own[look]]] = False
    return street


def open_sides(some):
    """Por dónde puede tener ventanas cada edificio, en dos números.

    El primero suma los lados libres desde el suelo: 1 norte, 2 este, 4 sur y 8 oeste. El segundo, los que
    solo se asoman por encima de un vecino: 1, 5, 25 y 125, por 1, 2 o 3 según desde qué piso.
    """
    # Los muros: dónde empieza cada uno, hacia dónde va y hacia dónde mira. Los muy cortos no cuentan.
    points, owner = shapely.get_coordinates(rings[some], return_index=True)
    first = np.flatnonzero(owner[1:] == owner[:-1])
    length = np.hypot(*(points[first + 1] - points[first]).T)
    first, length = first[length >= 1.5], length[length >= 1.5]
    start, along = points[first], points[first + 1] - points[first]
    out = np.column_stack((along[:, 1], -along[:, 0])) / length[:, None]
    east, north = out.T
    side = np.where(abs(east) > abs(north), np.where(east > 0, 1, 3), np.where(north > 0, 0, 2))
    own, side = some[owner[first]], owner[first] * 4 + side

    # Cada 3 m, lo más alto que hay enfrente a menos de 4 m.
    places = np.maximum(1, length // 3).astype(int)
    wall = np.repeat(np.arange(len(length)), places)
    turn = np.arange(len(wall)) - np.repeat(np.cumsum(places) - places, places)
    spots = start[wall] + along[wall] * ((turn + .5) / places[wall])[:, None]
    look, other = ahead(spots, out[wall], 4)
    apart = other != own[wall[look]]
    cover = np.zeros(len(wall))
    np.maximum.at(cover, look[apart], tall[other[apart]])
    # Un cobertizo al pie de una torre no tapa nada.
    cover[cover < tall[own[wall]] / 2] = 0

    # Un lado está libre si lo está en su mayor parte, o en una tercera parte y al menos 9 m.
    metres, total = (length / places)[wall], len(some) * 4
    free = np.bincount(side[wall], metres * (cover == 0), total)
    shut = np.bincount(side[wall], metres * (cover > 0), total)
    opened = (free > 0) & ((free >= shut) | (free >= np.maximum(9, shut / 2)))
    # También si uno de sus muros da a la calle, para que ninguna fachada quede lisa.
    closed = np.flatnonzero(~opened[side] & (length >= 2))
    street = faces_street((start + along / 2)[closed], out[closed], own[closed])
    opened[side[closed[street]]] = True

    # Se asoman si salen al menos dos pisos: desde la mitad (1), dos tercios (2) o cinco sextos (3) de ellos.
    top, above = np.zeros(total), np.zeros(total, int)
    np.maximum.at(top, side[wall], cover)
    count, high = np.repeat(floors[some], 4), np.repeat(tall[some], 4)
    for step in (3, 2, 1):
        lowest = np.ceil(count * (2 + step) / 6)
        clear = high / count * (lowest + .3) >= top + .3
        above = np.where(clear, step * (count - lowest >= 2), above)
    above[opened | (shut == 0)] = 0
    return opened.reshape(-1, 4) @ (1, 2, 4, 8), above.reshape(-1, 4) @ (1, 5, 25, 125)


# ---- 1. Lee los edificios

source, target, *block_files = sys.argv[1:]
downloads = Path(target).with_name("descargas")
downloads.mkdir(exist_ok=True)
photos = {}
for path in Path(target).parent.glob("manzanas/*/manzana.json"):
    for house in json.loads(path.read_text(encoding="utf-8"))["edificios"]:
        if any(front["fuente"] != "generado" for front in house["frentes"]):
            photos[house["id"]] = house
shapes, mapped, floors, kinds, blocks, pictured = [], [], [], [], [], {}
for i, building in enumerate(read(source)):
    properties = building["properties"]
    if building["id"] in photos:
        pictured[i] = photos[building["id"]]
    # Si un edificio viene en varias piezas, cuenta la mayor.
    shapes.append(max(shapely.get_parts(shape(building["geometry"])), key=shapely.area))
    mapped.append(properties.get("height") or 0)
    floors.append(properties.get("num_floors") or 0)
    kinds.append(facade(properties))
    blocks.append(properties.get("cvegeo") or "")
if not shapes:
    sys.exit("Nadie ha mapeado casas en esta zona. Si las coordenadas están bien, puedes dibujarlas en "
             "OpenStreetMap: llegarán con otra edición de Overture.")
shapes, kinds = np.array(shapes), np.array(kinds)
mapped, floors = np.array(mapped, float), np.array(floors, int)

# ---- 2. Descarga lo que falte

centers = shapely.get_coordinates(shapely.centroid(shapes))
cells, cell = np.unique(np.floor(centers * PARTS_PER_DEGREE), axis=0, return_inverse=True)
parts, sheets, squares = [], {}, {}
for lng, lat in (cells + .5) / PARTS_PER_DEGREE:
    zone, key = 32600 + int((lng + 180) // 6) + 1, sheet(lng, lat)
    x, y = Transformer.from_crs(4326, zone, always_xy=True).transform(lng, lat)
    left, top = round(x / 10) * 10 - SIDE // 2, round(y / 10) * 10 + SIDE // 2
    # En la orilla de una zona, a veces Google solo lo tiene en la de junto. Pasa en 323 pueblos, casi todos de
    # Oaxaca y Veracruz. Ahí el nombre lleva las dos zonas, porque las descargas de antes solo buscaban en una.
    east = (lng + 180) % 6
    beside = zone + int(east > 5.7) - int(east < .3)
    both = zone if beside == zone else f"{zone}-{beside}"
    from_inegi, from_google = f"inegi-{key}", f"google-{both}-{left}-{top}"
    sheets[from_inegi] = get_inegi, from_inegi, key
    squares[from_google] = get_google, from_google, zone, left, top, beside
    parts.append((from_inegi, from_google, zone, left, top))
tasks = [task for name, task in (sheets | squares).items() if not (downloads / f"{name}.tif").exists()]
if tasks:
    print(f"Descargando alturas: {len(tasks)} archivos")
    with ThreadPoolExecutor(8) as pool:
        zones = {zone for task in tasks if task[0] == get_google for zone in (task[2], task[5])}
        google_files = {zone: pool.submit(list_google, zone) for zone in zones}
        problems = [problem for problem in pool.map(fetch, tasks) if problem]
    if problems:
        print(f"Faltaron {len(problems)}. Si repites el comando solo se piden esos. {problems[0]}")

# ---- 3. Mide cada edificio con las dos fuentes

survey, satellite, area = np.zeros((3, len(shapes)))
for number, (from_inegi, from_google, zone, left, top) in enumerate(parts):
    inside = np.flatnonzero(cell.ravel() == number)
    project = Transformer.from_crs(4326, zone, always_xy=True).transform
    flat = shapely.transform(shapes[inside], lambda points: np.column_stack(project(*points.T)))
    area[inside] = shapely.area(flat)
    # Cada metro cuadrado lleva el número de su edificio.
    marks = rasterize(zip(flat, range(1, len(flat) + 1)), (SIDE, SIDE), dtype="int32",
                      transform=from_origin(left, top, 1, 1))
    satellite[inside] = measure(from_google, marks, left, top, .75, 2, len(flat))
    # Una celda del INEGI mide 25 m². De algo más chico no dice nada.
    survey[inside] = measure(from_inegi, marks, left, top, .5, 25, len(flat))
    # Si el INEGI no ve muchas de las casas, su modelo es más viejo o su terreno sube por los techos.
    houses = inside[(satellite[inside] > 0) & (area[inside] > 40) & (area[inside] < 900)]
    if (survey[houses] == 0).sum() > .3 * len(houses):
        survey[inside] = 0

# ---- 4. Elige la altura y cuenta los pisos

# Junto a una barranca, Google a veces ve una torre en una casita. En Acapulco le salen 17 de más de 12 m y más
# del doble de altas que de anchas, y el INEGI mide mucho menos en 16. Ahí Google no cuenta.
satellite[(satellite > 12) & (satellite > 2 * np.sqrt(area))] = 0
inegi_storey, google_storey = storey(survey, 3.5), storey(satellite, 3.7)
# En algunas ciudades un piso le mide al INEGI menos de 2.8 m. Ahí sus alturas se quedan cortas.
survey *= max(1, 2.8 / inegi_storey)
# El INEGI distingue mejor lo bajo de lo alto. Google gana donde no se parecen en nada.
low, high = np.minimum(survey, satellite), np.maximum(survey, satellite)
by_inegi = (survey > 0) & ((low == 0) | (high <= 1.6 * low + 4))
height = np.where(by_inegi, survey, satellite)
# Lo mapeado manda, salvo que las dos medidas coincidan en que está muy mal.
wrong = (low > 0) & (high < 1.5 * low) & ((mapped > 1.3 * high + 2) | (mapped < low / 1.3 - 2))
# Lo más que puede medir un piso, según cuántos hay. En una iglesia o una nave, lo que sea.
hall = (floors < 3) & (area >= 300)
tallest = np.select([hall, floors < 2, floors < 4, floors < 9], [99, 8, 6, 4.6], 5.2)
fits = (height >= 2.5 * floors) & (height <= tallest * floors)
rules = [(mapped > 0) & ~wrong, (floors > 0) & ~fits, by_inegi, height > 0]
origin = np.select(rules, ["mapeada", "pisos", "inegi", "google"], "supuesta")
tall = np.maximum(2.4, np.select(rules, [mapped, 3.2 * floors + 1, height, height], 3))
per_floor = np.maximum(2.8, np.where(origin == "google", google_storey, inegi_storey))
floors = np.where(floors > 0, floors, np.maximum(1, np.round(tall / per_floor))).astype(int)
# Lo que se vio en la foto de una fachada cuenta más que todo lo anterior.
for i, house in pictured.items():
    floors[i], kinds[i] = house["pisos"], 0
    if house["h_fuente"] == "foto":
        tall[i], origin[i] = house["h"], "foto"

# ---- 5. Busca los lados libres

corner = shapely.total_bounds(shapes)[:2]
scale = np.array([111_320 * np.cos(np.radians(centers[:, 1].mean())), 110_574])
outlines = shapely.orient_polygons(shapely.simplify(to_metres(shapes), .35))
rings = shapely.get_exterior_ring(outlines)
neighbours = shapely.STRtree(shapely.polygons(rings))
edge_of = dict.fromkeys(blocks)
for path in block_files:
    for block in json.loads(Path(path).read_text(encoding="utf-8"))["features"]:
        key = block["properties"]["cvegeo"]
        if key in edge_of:
            piece = to_metres(shape(block["geometry"]))
            edge_of[key] = piece if edge_of[key] is None else edge_of[key].union(piece)
edges = np.array([edge_of[key] for key in blocks])
groups = [open_sides(some) for some in np.array_split(np.arange(len(shapes)), len(shapes) // 20_000 + 1)]
sides, above = (np.concatenate(group) for group in zip(*groups))
one, two = shapely.STRtree(shapes).query(shapes, predicate="intersects")
# En el mapa de Tijuana, una torre viene partida en varias piezas. Las que se tocan y miden lo mismo llevan los
# colores de la primera. En casas bajas no, porque las vecinas también miden lo mismo.
tower = (one != two) & (tall[one] > 12) & np.isclose(tall[one], tall[two])
piece, beside, first = one[tower], two[tower], np.arange(len(shapes))
while (later := first[piece] > first[beside]).any():
    np.minimum.at(first, piece[later], first[beside[later]])
pieces, painted = set(piece.tolist()), {}
# A veces dos huellas se enciman. Con sus techos a la misma altura, ahí parpadearían al mover el mapa.
stacked = (one < two) & ~shapely.touches(shapes[one], shapes[two])
one, two, tall = one[stacked], two[stacked], tall.round(1)
while (same := two[np.isclose(tall[one], tall[two])]).size:
    tall[np.unique(same)] += .1
blank = (kinds < 0) | (area < 12)
sides[blank] = 0
above[blank | (kinds == 2)] = 0
# Una nave de un piso lleva una franja de vidrio en lo alto.
kinds = np.select([blank, (kinds == 0) & (floors == 1) & (area > 900) & (origin != "foto")], [0, 3], kinds)

# ---- 6. Guarda

with open(target, "w", encoding="utf-8") as output:
    for i, building in enumerate(read(source)):
        properties, photo = building["properties"], pictured.get(i, {})
        # El mismo edificio sale siempre con los mismos colores.
        luck = random.Random(painted.setdefault(first[i], building["id"]) if i in pieces else building["id"])
        walls = TOWERS if floors[i] >= 8 else WALLS
        wall = luck.choices(list(walls), walls.values())[0]
        roof = luck.choices(list(ROOFS), ROOFS.values())[0]
        if facade(properties):
            wall = STONE
        properties.update(
            height=round(float(tall[i]), 1),
            height_source=str(origin[i]),
            num_floors=int(floors[i]),
            facade_color=photo.get("muro") or faded(properties.get("facade_color")) or wall,
            roof_color=photo.get("azotea") or faded(properties.get("roof_color")) or roof,
            free_sides=int(sides[i]),
        )
        if above[i]:
            properties["free_from"] = int(above[i])
        if kinds[i]:
            properties["facade_type"] = int(kinds[i])
        output.write(json.dumps(building, ensure_ascii=False) + "\n")
sources = ", ".join(f"{count:,} {name}" for name, count in Counter(origin.tolist()).most_common())
print(f"{len(shapes):,} edificios con altura: {sources}")
