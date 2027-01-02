"""Dibuja el suelo de una ciudad nueva con datos abiertos. Lo llama build.sh cuando usas --look.

Cada forma lleva `tipo`: banqueta, calle, piso, camellon, cebra, jardin, agua o monte.
En `piso`, la propiedad del mismo nombre dice si es adoquin o tierra. Todo lo demás es asfalto.

Créditos para tu mapa: © OpenStreetMap contributors y Overture Maps Foundation (ODbL), INEGI (Marco
Geoestadístico y Características del entorno urbano 2020) y ESA WorldCover 2020 (CC BY 4.0).
"""
import argparse
import csv
import http.client
import io
import json
import math
import os
import re
import shutil
import subprocess
import sys
import unicodedata
import urllib.request
import zipfile
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import shapely
from shapely.geometry import LineString, box, mapping, shape
from shapely.ops import substring

# En metros. La ciudad se dibuja por partes, cada una con un borde para que nada quede cortado.
PIECE, BORDER = 1500, 120
# Las manzanas se acomodan por zonas de este tamaño, y se mueven cuando mucho estos metros.
ZONE, FARTHEST = 700, 12
# El agua y el monte siguen hasta el horizonte, para que no terminen de golpe. Después de AROUND van a grandes
# rasgos: se quitan las manchas de menos de una hectárea, y las curvas de menos de estos metros. Con más, un río se
# cortaría.
AROUND, HORIZON = 2000, 12_000
SHORE, EDGE = 8, 30
# Muchos ríos vienen como una línea, porque nadie ha mapeado sus orillas. Se dibujan de este ancho.
RIVER = 12
SIDEWALK, CORNER = 1.5, 2.5
# La banqueta que rodea a una casa que se sale de su manzana.
ROOM = 1
# El ancho de cada camino donde no hay banquetas que lo digan.
AVENUES = {"motorway": 8, "trunk": 8, "primary": 7, "secondary": 7, "tertiary": 7}
WIDTHS = AVENUES | {"residential": 6, "unclassified": 6, "living_street": 6, "pedestrian": 6, "track": 3}
# Por estos caminos pasan coches. Los de YARDS son privadas, estacionamientos y accesos.
DRIVEN = [*AVENUES, "residential", "unclassified", "living_street"]
YARDS = ("service", "unknown")
# Por estos solo se camina.
WALKS = ("pedestrian", "footway", "steps", "path")
# Cuánto asfalto quita a cada lado un camino a pie, y cuánto conserva siempre un carril.
ON_FOOT, BESIDE = 10, 7
SURFACES = {"paving_stones": "adoquin", "unpaved": "tierra", "gravel": "tierra", "dirt": "tierra"}
STATES = ("ags bc bcs cam coa col chs chh cdmx dgo gto gro hgo jal mex mich mor nay nl oax pue qro qroo slp "
          "sin son tab tam tla ver yuc zac").split()
SURVEY = "https://www.inegi.org.mx/contenidos/programas/ccpv/2020/microdatos/ceu/Censo2020_CEU_{}_csv.zip"

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--bbox", required=True, help="oeste,sur,este,norte en WGS84")
parser.add_argument("--buildings", type=Path, required=True, help="edificios, uno por línea")
parser.add_argument("--out", type=Path, required=True)
parser.add_argument("blocks", type=Path, nargs="*", help="manzanas del INEGI. Un caserío puede no tenerlas")
options = parser.parse_args()
west, south, east, north = map(float, options.bbox.split(","))
origin = np.array([(west + east) / 2, (south + north) / 2])
scale = np.array([111_320 * math.cos(math.radians(origin[1])), 110_574])
downloads = options.out.parent / "descargas"
features = []


def to_metres(geometry):
    return shapely.transform(geometry, lambda points: (points - origin) * scale)


def add(kind, geometry, least=0, **more):
    """Guarda cada parte de una forma, sin las que son tan chicas que no se notan."""
    # Las franjas de un cruce van juntas. Con cada una por su lado, las teselas pesan 50 % más.
    for part in [geometry] if kind == "cebra" else shapely.get_parts(geometry):
        if part.area > least:
            outline = mapping(shapely.transform(part, lambda points: (points / scale + origin).round(7)))
            feature = dict(type="Feature", properties=dict(tipo=kind, **more), geometry=outline)
            features.append(json.dumps(feature, separators=(",", ":")))


def surfaces(geometry):
    """Al recortar quedan también líneas sueltas, y estorban."""
    parts = shapely.get_parts(geometry)
    return shapely.multipolygons(parts[shapely.area(parts) > 0])


def join(parts):
    return surfaces(shapely.union_all(parts))


def cut(geometry, other):
    return surfaces(geometry.difference(other))


def overlap(geometry, other):
    return surfaces(geometry.intersection(other))


def close_gaps(geometry, metres):
    """Rellena los huecos de hasta el doble de esa medida."""
    return geometry.buffer(metres, quad_segs=2).buffer(-metres, quad_segs=2)


def read_lines(path):
    with open(path, encoding="utf-8") as lines:
        for line in lines:
            feature = json.loads(line.lstrip("\x1e"))
            yield to_metres(shape(feature["geometry"])), feature["properties"]


def read_overture(kind):
    """Descarga un tema de Overture. Lo que ya bajó se usa otra vez, y si algo falla el resto sigue."""
    margin = HORIZON if kind in ("water", "land_cover") else BORDER
    # El agua y el monte llevan la distancia en el nombre. Antes llegaban a 2 km, y esas descargas ya no alcanzan.
    name = kind if margin == BORDER else f"{kind}-{margin}"
    path = downloads / f"{name}{options.bbox}.geojsonseq"
    if not path.exists():
        lng, lat = margin / scale
        around = f"--bbox={west - lng:.5f},{south - lat:.5f},{east + lng:.5f},{north + lat:.5f}"
        partial = path.with_suffix(".part")
        program = shutil.which("overturemaps") or ""
        command = [program, *f"download {around} -f geojsonseq --type={kind} -o".split(), str(partial)]
        try:
            # De una carpeta relativa podría salir cualquier programa que se llame igual.
            if not os.path.isabs(program):
                raise FileNotFoundError("no se encontró overturemaps")
            subprocess.run(command, capture_output=True, check=True, timeout=1200)
        except (OSError, subprocess.SubprocessError) as error:
            print(f"Sin {kind} de Overture: {error}")
            return []
        partial.rename(path)
    return list(read_lines(path))


def key_words(name):
    """Lo que distingue a una calle: «Av. Miguel Hidalgo» e «Hidalgo» comparten una palabra."""
    letters = unicodedata.normalize("NFD", name or "").encode("ascii", "ignore").decode().lower()
    common = "calle avenida av calzada boulevard blvd callejon andador privada de del la las los el y ninguno"
    return frozenset(re.findall(r"[a-z0-9]+", letters)) - set(common.split())


def read_survey(keys):
    """El INEGI recorrió en 2020 cada lado de cada manzana: qué calle es, qué piso tiene y si hay cruce."""
    sides = defaultdict(list)
    for state in sorted({key[:2] for key in keys}):
        name = STATES[int(state) - 1]
        path = downloads / f"entorno-{name}.zip"
        try:
            if not path.exists():
                # Sin nombre de navegador, el INEGI responde con una página en lugar del archivo.
                request = urllib.request.Request(SURVEY.format(name), headers={"User-Agent": "Mozilla/5.0"})
                with urllib.request.urlopen(request, timeout=60) as answer:
                    path.write_bytes(answer.read())
            archive = zipfile.ZipFile(path)
        except (OSError, http.client.HTTPException, zipfile.BadZipFile) as error:
            print(f"Sin la encuesta del INEGI para {name}: {error}")
            path.unlink(missing_ok=True)
            continue
        with archive.open(next(entry for entry in archive.namelist() if "VIALIDAD" in entry)) as file:
            for row in csv.DictReader(io.TextIOWrapper(file, "latin-1")):
                key = row["ENT"] + row["MUN"] + row["LOC"] + row["AGEB"] + row["MZA"]
                if key in keys:
                    paving = {"2": "adoquin", "3": "tierra"}.get(row["RECUCALLE"], "")
                    sides[key].append((key_words(row["NOMVIAL"]), paving, row["PASOPEAT"] == "1"))
    return sides


def ask_block(words, sides):
    """Lo que dice una manzana de esa calle.

    Si ningún nombre se parece, responden sus lados sin nombre. Si no los hay, todos."""
    likely = max(sides, key=lambda side: (len(side[0] & words), -len(side[0] ^ words)))
    chosen = [likely] if likely[0] & words else [side for side in sides if not side[0]] or sides
    votes = Counter(side[1] for side in chosen)
    # En un empate gana lo que alguien anotó, no el asfalto.
    paving = max(votes, key=lambda kind: (votes[kind], kind))
    return paving, 2 * sum(side[2] for side in chosen) > len(chosen)


def above_ground(line, about):
    """Los tramos de una calle que no van en túnel."""
    tunnels = [rule["between"] or [0, 1] for rule in about.get("road_flags") or ()
               if "is_tunnel" in rule["values"]]
    start = 0
    for begin, end in sorted(tunnels) + [[1, 1]]:
        if begin > start:
            yield substring(line, start, begin, normalized=True)
        start = end


def find_shift(zone):
    """Cuántos metros hay que mover las manzanas de una zona: las casas van adentro y los carriles afuera."""
    homes = houses[house_tree.query(zone, "intersects")]
    sample = homes[::len(homes) // 150 + 1]
    lines = shapely.intersection(routes[route_tree.query(zone)], zone)
    known, best, step = {}, (0, 0), 4

    def inside(shapes, shift):
        # Mover las casas hacia un lado es lo mismo que mover las manzanas hacia el otro, y es más rápido.
        moved = shapely.transform(shapes, lambda points: points - shift)
        i, j = block_tree.query(moved, "intersects")
        return shapely.intersection(moved[i], blocks[j])

    def misfit(shift):
        if shift not in known:
            # Un metro de carril debajo de una manzana pesa los 6 que mide de ancho.
            lost, held = inside(lines, shift), inside(sample, shift)
            known[shift] = 6 * shapely.length(lost).sum() - shapely.area(held).sum()
        return known[shift]

    while step >= 1:
        around = [(best[0] + x * step, best[1] + y * step) for x in (0, -1, 1) for y in (0, -1, 1)]
        closest = min((shift for shift in around if max(map(abs, shift)) <= FARTHEST), key=misfit)
        best, step = closest, step if closest != best else step / 2
    return *best, len(homes) > 20


def add_sidewalk(block, houses, others):
    """La manzana con su banqueta: esquinas redondas y al menos 1.5 m libres frente a las fachadas."""
    grown, corners = [block], shapely.get_coordinates(block.exterior.simplify(1))
    for start, end in zip(corners, corners[1:]):
        side = LineString([start, end])
        if side.length > 6 and len(houses) and len(others):
            points = shapely.line_interpolate_point(side, np.linspace(0.1, 0.9, 9), normalized=True)
            free, street = (np.median(shapely.distance(points[:, None], other).min(axis=1))
                            for other in (houses, others))
            push = min(SIDEWALK - free, 0.22 * street)
            if push > 0.15:
                grown.append(side.buffer(push, cap_style="square"))
    whole = close_gaps(join(grown), 0.8)
    rounded = whole.buffer(-CORNER).buffer(CORNER, quad_segs=4)
    return (rounded if rounded.area > 0.7 * whole.area else whole).simplify(0.1)


def draw_zebra(point, line, islands):
    """Franjas de banqueta a banqueta. Si falta una de las dos, no hay cruce."""
    at = line.project(point)
    ends = shapely.get_coordinates([line.interpolate(max(0, at - 2)), line.interpolate(at + 2)])
    along = (ends[1] - ends[0]) / np.linalg.norm(ends[1] - ends[0])
    across, middle = np.array([-along[1], along[0]]), shapely.get_coordinates(point)[0]
    reach = LineString([middle - 26 * across, middle + 26 * across])
    kerbs = [*walks[walk_tree.query(reach)], *islands[shapely.intersects(islands, reach)]]
    reach = min(shapely.get_parts(reach.difference(join(kerbs))), key=point.distance, default=reach)
    if reach.distance(point) > 1 or not 3 < reach.length < 26:
        return []
    first = middle + across * (((shapely.get_coordinates(reach) - middle) @ across).min() + 0.5)
    bars = [LineString([first + across * step - along * 1.6, first + across * step + along * 1.6])
            for step in np.arange(0, reach.length - 0.8, 0.95)]
    return shapely.buffer(bars, 0.22, cap_style="flat")


area = to_metres(box(west, south, east, north))
x0, y0, x1, y1 = area.bounds
pieces = [box(x, y, min(x + PIECE, x1), min(y + PIECE, y1)).intersection(area)
          for x in np.arange(x0, x1, PIECE) for y in np.arange(y0, y1, PIECE)]
downloads.mkdir(exist_ok=True)
with ThreadPoolExecutor() as pool:
    roads, uses, water, cover = pool.map(read_overture, ("segment", "land_use", "water", "land_cover"))
parks = [ground for ground, about in uses if about["class"] in ("park", "garden", "grass")]
# Overture entrega el mar completo, hasta muy lejos.
surroundings, horizon = (area.buffer(metres, join_style="mitre") for metres in (AROUND, HORIZON))
rivers = [ground.buffer(RIVER / 2) for ground, about in water
          if about["class"] == "river" and not about.get("is_intermittent") and not ground.area]
water = overlap(join([*rivers, *(ground.buffer(0) for ground, _ in water)]), horizon)
sea = cut(water.simplify(SHORE).buffer(0), surroundings)
water = overlap(water, surroundings)
# Las clases de suelo se enciman: un claro viene dibujado sobre el bosque que lo rodea.
# Las que son para mapas de lejos repiten lo mismo a grandes rasgos.
cover = [(ground.buffer(0), about["subtype"]) for ground, about in cover
         if about["cartography"]["max_zoom"] == 15]
trees = join([ground for ground, kind in cover if kind in ("forest", "mangrove", "wetland")])
clear = join([ground for ground, kind in cover if kind in ("shrub", "grass", "crop", "barren")])
wild = cut(overlap(trees, horizon), clear)
woods = cut(overlap(wild, surroundings), water)
sierra = cut(wild.simplify(EDGE).buffer(0), join([sea, surroundings]))

keys, blocks = [], []
for path in options.blocks:
    for block in json.loads(path.read_text(encoding="utf-8"))["features"]:
        for part in shapely.get_parts(to_metres(shape(block["geometry"]).buffer(0))):
            if part.distance(area) < BORDER:
                keys.append(block["properties"]["cvegeo"])
                blocks.append(part)
if options.blocks and not blocks:
    sys.exit("Ninguna manzana toca el rectángulo. Revisa la clave de tu municipio.")
blocks = np.array(blocks, object)
houses = np.array([house.buffer(0) for house, _ in read_lines(options.buildings)])
house_tree, block_tree = shapely.STRtree(houses), shapely.STRtree(blocks)
# Las manzanas del INEGI pueden quedar varios metros a un lado de las casas y las calles de OpenStreetMap, y en
# una ciudad grande no todas hacia el mismo. Cada zona dice cuánto, y de una a otra cambia poco a poco.
routes = np.array([line for line, about in roads if about.get("class") in DRIVEN], object)
route_tree = shapely.STRtree(routes)
zones = np.array([box(x - ZONE / 4, y - ZONE / 4, x + ZONE * 1.25, y + ZONE * 1.25)
                  for x in np.arange(x0, x1, ZONE) for y in np.arange(y0, y1, ZONE)])
with ThreadPoolExecutor() as pool:
    shifts = np.array(list(pool.map(find_shift, zones)))
apart = shapely.distance(shapely.centroid(blocks)[:, None], shapely.centroid(zones))
weights = shifts[:, 2] * np.exp(-(apart / ZONE) ** 2)
moves = weights @ shifts[:, :2] / np.maximum(weights.sum(axis=1, keepdims=True), 1e-9)
blocks = np.array([shapely.transform(block, lambda points: points + move)
                   for block, move in zip(blocks, moves)], object)
block_tree, walks = shapely.STRtree(blocks), []
for i, block in enumerate(blocks):
    others = blocks[[j for j in block_tree.query(block, "dwithin", 40) if j != i]]
    walks.append(add_sidewalk(block, houses[house_tree.query(block, "intersects")], others))
walks = np.array(walks, object)
walk_tree, survey = shapely.STRtree(walks), read_survey(set(keys))
# Aun así, unas casas se salen de su banqueta.
loose = np.delete(houses, walk_tree.query(houses, "covered_by")[0])

yards = np.array([line.buffer(2.5, quad_segs=2) for line, about in roads
                  if about.get("class") in YARDS], object)
strolls = np.array([line.buffer(ON_FOOT, quad_segs=2) for line, about in roads if about.get("class") in WALKS
                    and about.get("subclass") not in ("sidewalk", "crosswalk")], object)
# Una calle viene en muchos tramos. Se juntan los que se tocan y llevan el mismo nombre.
# Los que no tienen nombre se quedan como vienen.
named = defaultdict(list)
for line, about in roads:
    if about.get("class") not in WIDTHS:
        continue
    words = key_words((about.get("names") or {}).get("primary"))
    one_way = any(rule["access_type"] == "denied" and (rule["when"] or {}).get("heading")
                  for rule in about.get("access_restrictions") or ())
    surface = SURFACES.get((about.get("road_surface") or [{}])[0].get("value"), "")
    named[words, about["class"], surface, one_way, 0 if words else len(named)] += above_ground(line, about)
strips, soft, twins, driven, crossings = [], [], [], [], []
floors, paths = dict(adoquin=[], tierra=[]), dict(adoquin=[], tierra=[])
for (words, kind, surface, one_way, _), lines in named.items():
    surface = {"pedestrian": "adoquin", "track": "tierra"}.get(kind, surface)
    for line in shapely.get_parts(shapely.line_merge(shapely.union_all(lines))):
        strips.append(line.buffer(WIDTHS[kind] / 2, quad_segs=2))
        soft.append(surface == "tierra")
        twins.append(one_way and kind in AVENUES)
        driven.append(kind in DRIVEN)
        beside = [i for i in walk_tree.query(line, "dwithin", 20) if keys[i] in survey]
        if kind in ("pedestrian", "track") or not beside:
            if surface:
                paths[surface].append(line.buffer(6, cap_style="flat"))
            continue
        for i in beside:
            # El tramo que le toca a esta manzana, de esquina a esquina.
            corners = shapely.points(shapely.get_coordinates(walks[i]))
            corners = corners[shapely.distance(corners, line) < line.distance(walks[i]) + 8]
            places = sorted(shapely.line_locate_point(line, corners))
            if not places or places[-1] - places[0] < 20:
                continue
            start, end = places[0], places[-1]
            paving, crossing = ask_block(words, survey[keys[i]])
            if paving and not (paving == "tierra" and kind in AVENUES):
                # De banqueta a banqueta frente a la manzana, y solo el carril de en medio en las esquinas.
                floors[paving].append(substring(line, start, end).buffer(13, cap_style="flat"))
                floors[paving].append(substring(line, max(0, start - 8), end + 8).buffer(4, cap_style="flat"))
            if crossing:
                # La encuesta dice que ese lado tiene cruce, no dónde. Va en sus dos esquinas.
                crossings += [(line.interpolate(at), line) for at in (start + 4.2, end - 4.2)]
strips, soft, twins, driven = np.array(strips, object), *(np.array(x, bool) for x in (soft, twins, driven))
spots = np.array([point for point, _ in crossings], object)

medians, rooms = [], []
for piece in pieces:
    # Las partes se enciman 25 cm para que no se note dónde se juntan.
    near, clip = (piece.buffer(edge, join_style="mitre") for edge in (BORDER, 0.25))
    here = shapely.intersects(strips, near)
    town, wet = join(walks[walk_tree.query(near, "intersects")]), overlap(water, near)
    lanes = join([*strips[here & driven], *yards[shapely.intersects(yards, near)]])
    # Es calle lo que queda entre manzanas a menos de 60 m si por ahí pasa una, y todo hueco de callejón.
    # Una barranca entre dos manzanas se queda como está.
    street = close_gaps(town, 30)
    if here.any():
        street = overlap(street, join(strips[here]).buffer(30))
    alleys = close_gaps(join([town, *strips[here & ~soft]]), 8)
    street = cut(join([cut(street, wet), alleys]), town)
    # Un camellón es lo que queda entre los dos sentidos de una avenida.
    pair = join(strips[here & twins])
    islands = shapely.get_parts(cut(close_gaps(pair, 12), pair).buffer(-0.8).buffer(0.8))
    islands = islands[(shapely.area(islands) > 40) & (shapely.distance(islands, town) > 2)]
    medians += [overlap(island, clip) for island in islands]
    # La banqueta rodea a cada casa que se sale, sin quitarle espacio al carril.
    shapely.prepare(lanes)
    own = loose[shapely.intersects(near, loose)]
    ground = join(shapely.buffer(own, ROOM, join_style="mitre", mitre_limit=2))
    middle = join([*own[shapely.intersects(lanes, own)], *islands])
    taken = join([cut(close_gaps(ground, 2).simplify(0.4), lanes), middle])
    free = cut(street, taken)
    # Donde solo se camina no hay asfalto: una plaza, un andador o una escalera quedan como banqueta.
    drive = lanes.buffer(BESIDE, quad_segs=2)
    square = cut(join(strolls[shapely.intersects(strolls, near)]), drive)
    open_street = shapely.get_parts(cut(free, square))
    # Tampoco en un rincón suelto, sin carril, que es chico o da a una plaza.
    shapely.prepare(drive)
    small = (shapely.area(open_street) < 40) | (shapely.distance(open_street, square) < 1)
    open_street = shapely.multipolygons(open_street[shapely.intersects(drive, open_street) | ~small])
    pavings = []
    for paving in ("adoquin", "tierra"):
        laid, trail = (join([floor for floor in kinds[paving] if floor.intersects(near)])
                       for kinds in (floors, paths))
        # En una plaza, las tiras de menos de metro y medio son sobras.
        trail = overlap(trail, free)
        trail = overlap(trail.buffer(-0.75).buffer(0.8, quad_segs=2), trail)
        pavings.append(join([overlap(laid, open_street), trail]))
    stone, soil = pavings
    # Una brecha también se ve donde ya no hay manzanas.
    soil = cut(join([soil, cut(cut(join(strips[here & soft]), town), taken)]), stone)
    room = cut(cut(street, open_street), join([stone, soil, *islands]))
    rooms.append(overlap(room, clip))
    green = overlap(join([park for park in parks if park.intersects(near)]), town.buffer(-1.8))
    hidden = join([town, street, soil])

    # Ninguna forma sigue debajo de otra: MapLibre dibuja las orillas al final y se verían como rayas.
    add("calle", overlap(cut(open_street, join([stone, soil])), clip), 1)
    add("piso", overlap(stone, clip), 20, piso="adoquin")
    add("piso", overlap(soil, clip), 20, piso="tierra")
    add("jardin", overlap(green, clip), 12)
    add("agua", cut(overlap(wet, clip), hidden), 200)
    add("monte", cut(overlap(woods, clip), hidden), 200)
    placed, kerbs = [], np.concatenate([islands, shapely.get_parts(room)])
    for i in np.flatnonzero(shapely.contains(piece, spots)):
        # Las manzanas de los dos lados piden el mismo cruce.
        point, line = crossings[i]
        if not placed or shapely.distance(point, placed).min() > 14:
            zebra = draw_zebra(point, line, kerbs)
            if len(zebra):
                placed.append(point)
                add("cebra", shapely.multipolygons(zebra))
add("camellon", join(medians), 40)
# Las que se tocan van juntas, o entre una y otra se vería una raya.
add("banqueta", join([*walks[shapely.intersects(walks, area)], *rooms]), 1)
add("agua", cut(water, area), 200)
add("agua", sea, 10_000)
add("monte", cut(woods, area), 200)
add("monte", sierra, 10_000)

options.out.write_text('{"type":"FeatureCollection","features":[\n' + ",\n".join(features) + "\n]}\n")
kinds = Counter(json.loads(feature)["properties"]["tipo"] for feature in features)
print(", ".join(f"{count:,} de {kind}" for kind, count in kinds.most_common()))
