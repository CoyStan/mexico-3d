"""Arma el modelo de una manzana con datos abiertos, en una ciudad preparada con city_starter.py --look.

    python3 starter/block.py work/acapulco 1200100012844022

Deja en manzanas/<clave>/ los dos modelos, manzana.json con la descripción de cada casa y plano.svg con sus
números. También anota la manzana en manzanas.json. Las ventanas quedan donde look.js las pinta en las cajas.
Lo inventado lleva "fuente": "generado" y se hace de nuevo cada vez. Una fachada con otra fuente se conserva.
"""
import codecs
import csv
import io
import json
import math
import os
import random
import re
import shutil
import subprocess
import sys
import warnings
import zipfile
from collections import Counter
from functools import cache
from pathlib import Path
from typing import NamedTuple
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import urlopen

import numpy as np
import rasterio
import shapely
from shapely.geometry import LineString, Point, Polygon, shape
from shapely.geometry.polygon import orient

# Una tesela de relieve es una imagen sin coordenadas, y eso está bien.
warnings.filterwarnings("ignore", category=rasterio.errors.NotGeoreferencedWarning)
STARTER = Path(__file__).resolve().parent
INEGI = "https://www.inegi.org.mx/contenidos/"
CENSUS = "programas/ccpv/2020/datosabiertos/ageb_manzana/ageb_mza_urbana_{}_cpv2020_csv.zip"
BUSINESSES = "masiva/denue/denue_{}_csv.zip"
# Tiendas, bancos, consultorios, comida, hoteles y servicios, por el principio de su código de actividad.
STREET_TRADES = ("46", "52", "62", "72", "81")
# La vuelta al mundo en metros, como en blocks.js, y en unidades de las teselas del zoom 15.
EARTH = 2 * math.pi * 6371008.8
UNITS = 2 ** 27
# Las ventanas de look.js: su ancho en metros, y en qué parte del piso empiezan y terminan.
NARROW, SQUARE, BROAD, SMALL = (.86, .16, .78), (1.14, .30, .76), (1.5, .36, .76), (.6, .46, .76)
# Los valores de facade_type.
WINDOWS, DECKS, POSTS, HALL = range(4)
# A veces una huella junta varias casas. Cada una tiene más o menos este frente.
LOT = 8.5
MIN_FRONT = 2.95


class Lot(NamedTuple):
    """Un tramo de muro que da a la calle: una casa entera, o una de varias que comparten huella."""
    side: int
    length: float      # de todo el muro
    street: list       # a qué altura queda la calle en las dos puntas del muro
    bays: range        # sus lugares para una ventana, uno cada 3 m
    total: int         # los de todo el muro
    openings: dict
    middle: Point


# ---- Lugares, en metros al este y al norte del centro de la manzana

def to_units(lng, lat):
    x, y = (lng + 180) / 360, (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2
    return x * UNITS, y * UNITS


def to_metres(points):
    return [((x - origin[0]) * unit, (origin[1] - y) * unit) for x, y in points]


def as_drawn(ring):
    """El contorno que queda en las teselas: tippecanoe redondea las esquinas y quita las que no se notan."""
    corners = [[math.floor(round(part * 32) / 32 + .5) for part in to_units(*point)] for point in ring.coords]
    simple = shapely.simplify(Polygon(corners), 1, preserve_topology=False)
    return to_metres(corners if simple.is_empty or simple.geom_type != "Polygon" else simple.exterior.coords)


@cache
def terrain_tile(column, row):
    path = terrain["tiles"][0].format(z=terrain["maxzoom"], x=column, y=row)
    address = path if "://" in path else city / path
    try:
        with rasterio.Env(GDAL_HTTP_TIMEOUT=60), rasterio.open(address) as image:
            red, green, blue = image.read((1, 2, 3)).astype(float)
    except rasterio.errors.RasterioIOError:
        # Lo que sigue al signo de interrogación puede ser una clave.
        sys.exit(f"No se pudo leer el relieve {path.split('?')[0]}")
    if terrain.get("encoding") == "terrarium":
        return red * 256 + green + blue / 256 - 32768
    return (red * 65536 + green * 256 + blue) / 10 - 10000


def ground(x, y):
    """La altura del suelo que dibuja el visor. Sin relieve, el mapa es plano."""
    if not terrain:
        return 0
    zoom = 2 ** terrain["maxzoom"] / UNITS
    column, row = (origin[0] + x / unit) * zoom, (origin[1] - y / unit) * zoom
    size = len(terrain_tile(int(column), int(row)))
    # MapLibre mezcla los cuatro datos más cercanos.
    column, row = column * size - .5, row * size - .5
    height = 0
    for i in (math.floor(column), math.floor(column) + 1):
        for j in (math.floor(row), math.floor(row) + 1):
            share = (1 - abs(column - i)) * (1 - abs(row - j))
            height += share * terrain_tile(i // size, j // size)[j % size, i % size]
    return height


def walls(house):
    """Los muros de una casa: 0 si es de afuera o el número de su patio, su lado y sus dos puntas."""
    for patio, ring in enumerate([house["planta"], *house.get("patios", [])]):
        for side, start in enumerate(ring):
            yield patio, side, start, ring[(side + 1) % len(ring)]


def read_json(path):
    """Un archivo que alguien pudo editar a mano. Si falta una coma, dice dónde."""
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        place = f"línea {error.lineno}, columna {error.colno}"
        sys.exit(f"{path} tiene un error en la {place}: {error.msg}")


def save(path, content):
    """Guarda con otro nombre hasta terminar, por si algo se interrumpe o corren dos manzanas a la vez."""
    unfinished = path.with_suffix(f".{os.getpid()}")
    unfinished.write_bytes(content if isinstance(content, bytes) else content.encode())
    unfinished.replace(path)


# ---- Lo que sabe el INEGI

def rows(name, address, state):
    """Las filas de un archivo estatal. Los negocios del Estado de México vienen en dos partes."""
    for part in ("", "_1", "_2"):
        path = downloads / f"{name}-{state}{part}.zip"
        if not path.exists():
            try:
                with urlopen(INEGI + address.format(state + part), timeout=60) as answer:
                    save(path, answer.read())
            except HTTPError as error:
                if part or error.code != 404:
                    raise
                continue
        # En lugar del archivo completo a veces hay dos partes. Nunca guardes media descarga como definitiva.
        if not zipfile.is_zipfile(path):
            path.unlink(missing_ok=True)
            if part:
                raise ValueError(f"El INEGI no mandó un ZIP válido para {path.name}")
            continue
        with zipfile.ZipFile(path) as archive:
            table = max(archive.infolist(), key=lambda file: file.file_size)
            with archive.open(table) as file:
                # Solo vienen en UTF-8 los que empiezan con esta marca.
                encoding = "utf-8-sig" if file.peek(3).startswith(codecs.BOM_UTF8) else "latin-1"
                yield from csv.DictReader(io.TextIOWrapper(file, encoding))
        if not part:
            return


def read_town(town):
    """Por manzana: qué parte de las viviendas tiene tinaco y auto, y los negocios que dan a la calle."""
    path = downloads / f"viviendas-y-negocios-v2-{town}.json"
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    known = {}
    for row in rows("censo", CENSUS, town[:2]):
        block = row["ENTIDAD"] + row["MUN"] + row["LOC"] + row["AGEB"] + row["MZA"]
        homes = row["VIVPARH_CV"]
        # Las cifras muy chicas vienen con un asterisco.
        if block.startswith(town) and row["MZA"] != "000" and homes.isdigit() and homes != "0":
            known[block] = {name: int(row[field]) / int(homes)
                            for name, field in (("tinaco", "VPH_TINACO"), ("auto", "VPH_AUTOM"))
                            if row[field].isdigit()}
    for row in rows("denue", BUSINESSES, town[:2]):
        block = row["CVEGEO"].strip()
        if block.startswith(town) and row["CODIGO_ACT"][:2] in STREET_TRADES and row["LONGITUD"]:
            street = re.sub(r" (De|Del|El|La|Las|Los|Y)\b", lambda word: word[0].lower(),
                            f"{row['TIPO_VIAL']} {row['NOM_VIAL']}".title())
            shop = float(row["LONGITUD"]), float(row["LATITUD"]), street
            known.setdefault(block, {}).setdefault("negocios", []).append(shop)
    save(path, json.dumps(known, ensure_ascii=False))
    return known


# ---- Las ventanas, con las mismas cuentas que look.js. Si cambias unas, cambia también las otras.

def dice(a, b, paint):
    """Un número al azar, siempre el mismo para el mismo lugar, en 32 bits como en la tarjeta gráfica.

    Hash without Sine, © 2014 David Hoskins, MIT, https://www.shadertoy.com/view/4djSRW
    """
    red, green = (math.floor(int(paint[i:i + 2], 16) / 255 * 91) for i in (1, 3))
    x, y, z = (np.modf(np.float32(part) * np.float32(.1031))[0] for part in (a + red, b + green, a + red))
    shift = np.float32(33.33)
    dot = x * (y + shift) + y * (z + shift) + z * (x + shift)
    return float(np.modf(((x + dot) + (y + dot)) * (z + dot))[0])


def window_shape(bay, bays, paint):
    """Todas las ventanas de una casa son del mismo tipo. En una fila larga, una de cada tres es chica."""
    if bays > 5 and bay % 3 == int(3 * dice(5, 9, paint)):
        return SMALL
    style = dice(3, 9, paint)
    return NARROW if style < .3 else SQUARE if style < .75 else BROAD


def paint_wall(house, length, street, first):
    """Lo que look.js pinta en un muro: {(lugar, piso): [tipo, x, y, ancho, alto]}, en metros.

    `street` dice a qué altura queda la calle en cada punta, y `first` desde qué piso hay ventanas.
    """
    openings, paint, kind = {}, house["muro"], house["_tipo"]
    floors = 1 if kind in (POSTS, HALL) else house["pisos"]
    storey, slope = house["h"] / floors, (street[1] - street[0]) / length
    for level in range(first, floors):
        # Una torre, una nave o un estacionamiento llevan una sola abertura a todo lo largo.
        wide = kind in (DECKS, HALL) or (floors > 8 and level > 0)
        bays = 1 if wide else max(1, int(length / (4.5 if kind == POSTS else 3)))
        for bay in range(bays):
            x = length / bays * (bay + .5)
            floor = street[0] + slope * x
            name, (width, low, high) = "ventana", window_shape(bay, bays, paint)
            if wide:
                name, width, low, high = "banda", length - 1, .9 / storey, .9 / storey + .55
            if kind == HALL:
                low, high = .72, .88
            if kind == DECKS:
                name, low, high = "hueco", 1 / storey, 1 - .35 / storey
            if kind == POSTS:
                name, width, low, high = "hueco", length / bays - .6, 0, 1 - .7 / storey
            # En una calle inclinada, una ventana queda siempre arriba de la banqueta.
            clear = 0 if kind == POSTS else .45 + abs(slope) * width / 2
            bottom, top = max((level + low) * storey, floor + clear), (level + high) * storey
            if kind == WINDOWS and not wide and not first and bay % 3 == int(3 * dice(bay // 3, 7, paint)):
                if bays < 3 or dice(bay, 0, paint) >= .05:
                    openings[bay, "puerta"] = ["puerta", x, floor, 1.24, .72 * storey]
                # La ventana que le estorba a la puerta se quita.
                if bottom < floor + .72 * storey + .3:
                    continue
            # Una que otra ventana falta.
            if top - bottom >= .4 and (bays < 3 or dice(bay, level, paint) >= .05):
                openings[bay, level] = [name, x, bottom, width, top - bottom]
    return openings


def make_room(openings):
    """Quita lo que le estorba a una puerta, que en una calle inclinada puede llegar a las ventanas de arriba.

    Regresa hasta dónde llega la puerta de cada lugar.
    """
    tops = {bay: door[2] + door[4] for (bay, level), door in openings.items() if level == "puerta"}
    for (bay, level), opening in list(openings.items()):
        if level == "puerta":
            continue
        bottom, top = opening[2], opening[2] + opening[4]
        blocked = bay in tops and bottom < tops[bay] + .3
        if opening[0] == "banda":
            # Una banda corre a todo lo largo, así que empieza arriba de la puerta más alta.
            bottom = max([bottom, *tops.values()])
            opening[2], opening[4] = bottom, top - bottom
            blocked = top - bottom < .3
        if blocked:
            del openings[bay, level]
    return tops


# ---- Los muros y lo que tienen enfrente

def look_out(a, b, distance, share=.5):
    """La línea que sale de un muro hacia enfrente."""
    length = math.dist(a, b)
    east, north = (b[1] - a[1]) / length, (a[0] - b[0]) / length
    x, y = (a[i] + (b[i] - a[i]) * share for i in (0, 1))
    return LineString([(x + .4 * east, y + .4 * north), (x + distance * east, y + distance * north)])


def in_front(house, a, b, distance, share=.5):
    """Los edificios que hay enfrente de un muro, hasta esa distancia."""
    found = neighbours.query(look_out(a, b, distance, share), predicate="intersects")
    return [other for other in found if other != house["_lugar"]]


def faces_street(house, a, b):
    """Si entre el muro y la orilla de la manzana, a menos de 15 m, no hay otro edificio."""
    line = look_out(a, b, 15)
    start = Point(line.coords[0])
    # A una casa que ya está en la orilla le bastan 3 m libres.
    if not outline.contains(start):
        return not in_front(house, a, b, 3)
    crossing = line.intersection(outline.boundary)
    return not crossing.is_empty and not in_front(house, a, b, max(3, .4 + crossing.distance(start)))


def first_floor(house, a, b):
    """Desde qué piso puede tener ventanas un muro, según hacia dónde mira."""
    east, north = b[1] - a[1], a[0] - b[0]
    side = (1 if east > 0 else 3) if abs(east) > abs(north) else (0 if north > 0 else 2)
    if house["_libres"] >> side & 1:
        return 0
    step = house["_desde"] // 5 ** side % 5
    return math.ceil(house["pisos"] * (2 + step) / 6) if step else None


def street_side(house, a, b, first):
    """El plano y el nivel de detalle deben pedir los mismos lados, incluso después de una edición."""
    return first == 0 and house.get("_tipo", WINDOWS) in (WINDOWS, HALL) and faces_street(house, a, b)


def draw_walls(house, finished):
    """Pone las ventanas de los muros de atrás y entrega los que dan a la calle, para vestirlos después."""
    for patio, side, a, b in walls(house):
        length, first = math.dist(a, b), first_floor(house, a, b)
        if first is None or length < MIN_FRONT or (patio, side) in finished:
            continue
        street = [ground(*corner) - house["_suelo"] for corner in (a, b)]
        openings = paint_wall(house, length, street, first)
        if not patio and street_side(house, a, b, first):
            bays = 1 if house["_tipo"] == HALL else max(1, int(length / 3))
            single = house["pisos"] > 3 or length <= 14 or bays == 1 or "nombre" in house
            lots = 1 if single else round(length / LOT)
            cuts = [round(bays * lot / lots) for lot in range(lots + 1)]
            for start, end in zip(cuts, cuts[1:]):
                middle = Point(look_out(a, b, .5, (start + end) / 2 / bays).coords[0])
                yield Lot(side, length, street, range(start, end), bays, openings, middle)
            continue
        make_room(openings)
        # Una ventana con un vecino pegado no se ve desde ningún lado.
        seen = [opening for opening in openings.values() if first or not any(
            heights[other] >= house["h"] / 2 for other in in_front(house, a, b, 1, opening[1] / length))]
        if seen:
            place = {"patio": patio} if patio else {}
            house["frentes"].append(place | {"lado": side, "de": 0, "a": length, "muro": house["muro"],
                                             "vanos": seen, "fuente": "generado"})


def shade(color, factor):
    """Aclara u oscurece un color."""
    parts = (min(255, round(int(color[i:i + 2], 16) * factor)) for i in (1, 3, 5))
    return "#" + "".join(f"{part:02x}" for part in parts)


def dress(house, lot, shops):
    """Una fachada a la calle: lo que pinta look.js, y encima lo que se sabe de la manzana."""
    luck = random.Random(f"{house['id']} {lot.side} {lot.bays.start}")
    openings, storey, width = lot.openings, house["h"] / house["pisos"], lot.length / lot.total
    low, high = lot.street
    middle = {bay: width * (bay + .5) for bay in lot.bays}
    street = {bay: low + (high - low) * x / lot.length for bay, x in middle.items()}
    selling = set(luck.sample(lot.bays, min(len(lot.bays), shops)))
    others = [bay for bay in lot.bays if bay not in selling]
    has_door = any((bay, "puerta") in openings for bay in others)
    closed = [bay for bay in others if (bay, "puerta") not in openings]
    entrances = {bay: luck.choice(["cortina", "cortina", "escaparate"]) for bay in selling}
    if house["_tipo"] == HALL:
        entrances = {0: "porton"}
    elif others and not has_door:
        entrances[closed.pop(0)] = "puerta"
    if closed and house["_tipo"] != HALL and not busy and luck.random() < .8 * cars:
        entrances[luck.choice(closed)] = "porton"
    sizes = {"puerta": (1.24, 9), "cortina": (2.8, 2.8), "escaparate": (2.8, 2.8), "porton": (2.8, 2.4)}
    for bay, kind in entrances.items():
        wide, tall = min(sizes[kind][0], width - .4), min(sizes[kind][1], .72 * storey)
        openings[bay, "puerta"] = [kind, middle[bay], street[bay], wide, tall]
    tops = make_room(openings)
    balconies = {level for level in range(1, house["pisos"]) if luck.random() < (.6 if busy else .3)}
    every = 1 if busy else 2
    for (bay, level), opening in openings.items():
        if bay not in lot.bays or opening[0] != "ventana":
            continue
        foot = level * storey + .12
        if level == 0:
            opening.append("reja")
        # Un balcón necesita una ventana normal, y que debajo pase la gente o quepa la puerta.
        elif (level in balconies and bay % every == 0 and opening[3] > SMALL[0]
              and foot > max(street[bay] + 2, tops.get(bay, 0)) + .3):
            opening[:] = ["balcon", middle[bay], foot, 1.2, min(2.4, .68 * storey)]
    start, end = width * lot.bays.start, width * lot.bays.stop
    front = {"calle": True, "lado": lot.side, "de": start, "a": end, "muro": house["muro"]}
    # Las demás casas de una misma huella llevan otro tono. Con otro color, la caja saltaría al acercarse.
    if start:
        front["muro"] = shade(house["muro"], luck.choice([.86, .93, 1.07]))
    if not busy and luck.random() < .55:
        front["guardapolvo"] = [low + (high - low) * x / lot.length + .9 for x in (start, end)]
    if busy or luck.random() < .4:
        front["marco"] = True
    if house["pisos"] > 1 and (busy or luck.random() < .5):
        front["cornisa"] = True
    front["vanos"] = [[opening[0], opening[1] - start, *opening[2:]]
                      for (bay, _), opening in openings.items() if bay in lot.bays]
    house["frentes"].append(front | {"fuente": "generado"})


def furnish_roof(house):
    """Tinacos y a veces un cuarto de servicio, en las casas donde caben."""
    size, luck = Polygon(house["planta"]).area, random.Random(house["id"])
    if not house["_libres"] or house["_tipo"] != WINDOWS or house["pisos"] > 5:
        return
    if size > 45 and luck.random() < tanks:
        house["tinacos"] = 1 if size < 250 else 2
    if size > 90 and house["pisos"] > 1 and luck.random() < .5:
        house["cuarto"] = True


def documented(front):
    source = front["fuente"]
    if not isinstance(source, str) or not front.get("partes"):
        return False
    if source.strip() == "foto propia":
        return True
    url = urlsplit(source.strip())
    return url.scheme == "https" and bool(url.hostname) and "..." not in source


def complete_fronts(house):
    """Una foto de un tramo no documenta el resto del muro que el modelo rellena sin ventanas."""
    if "_lugar" not in house:
        return False
    for front in house["frentes"]:
        if front.get("calle") and (front.get("patio") or front["lado"] not in range(len(house["planta"]))):
            return False
    for patio, side, a, b in walls(house):
        if patio or a == b:
            continue
        fronts = [f for f in house["frentes"] if not f.get("patio") and f["lado"] == side]
        length = math.dist(a, b)
        if not any(f.get("calle") for f in fronts):
            # Las partes trazadas a mano no tienen la máscara de ventanas de la huella original.
            first = 0 if "parte_de" in house else first_floor(house, a, b)
            if length < MIN_FRONT or not street_side(house, a, b, first):
                continue
        end = 0
        for front in sorted(fronts, key=lambda f: f["de"]):
            if front.get("calle") is not True or not documented(front) or front["a"] <= front["de"]:
                return False
            if front["de"] != end:
                return False
            end = front["a"]
        # Redondear ambas esquinas y el ancho por separado puede sumar hasta 1.92 cm.
        if not fronts or abs(end - length) > .02:
            return False
    return True


def stand_fronts(house, level=None):
    """Una fachada de verdad se mide desde el pie de su puerta. Ahí queda, y la casa toma su altura.

    Las demás fachadas de la casa se acomodan con el techo, porque una cornisa no baja con la calle.
    """
    fronts = [front for front in house["frentes"] if "partes" in front]
    if not fronts:
        return

    def doors(front):
        return [part for part in front["partes"] if part["tipo"] in ("puerta", "porton")]

    # La principal es la que tiene foto y puerta. Si hay varias, la más larga.
    main = max(fronts, key=lambda front: (front["fuente"] != "generado", len(doors(front)) > 0,
                                          front["a"] - front["de"]))
    if level is None:
        a, b = house["planta"][main["lado"]], house["planta"][(main["lado"] + 1) % len(house["planta"])]
        x = (main["de"] + main["a"]) / 2
        if doors(main):
            door = doors(main)[0]
            x = main["de"] + np.ravel(door["x"])[0] + door["ancho"] / 2
        share = x / math.dist(a, b)
        level = ground(*(a[i] + (b[i] - a[i]) * share for i in (0, 1))) - house["_suelo"]
    house["_nivel"] = level
    # Si la foto no alcanza a ver el remate del muro, queda la altura que ya se conocía.
    if "alto" in main:
        house |= {"h": main["alto"] + level, "h_fuente": "foto"}
    for front in fronts:
        front["suelo"] = house["h"] - front.get("alto", house["h"] - level)


def draw_plan(houses):
    """Un plano con el número de cada casa y de sus lados a la calle, para saber qué fachada es cuál."""
    west, south, east, north = outline.buffer(8).bounds
    shapes, labels = [], []
    for number, house in enumerate(houses, 1):
        points = " ".join(f"{x:.2f},{-y:.2f}" for x, y in house["planta"])
        shapes.append(f'<polygon points="{points}" fill="{house["muro"]}" stroke="#444" stroke-width=".2"/>')
        spot = Polygon(house["planta"]).representative_point()
        labels.append((spot.x, spot.y, number, 2.4, "#000"))
        for side in {front["lado"] for front in house["frentes"] if front.get("calle")}:
            a, b = house["planta"][side], house["planta"][(side + 1) % len(house["planta"])]
            x, y = look_out(a, b, 2.4).coords[1]
            labels.append((x, y, side, 1.6, "#b3261e"))
    legend = "Negro: casa. Rojo: lado a la calle. El norte está arriba."
    labels.append(((west + east) / 2, south + 2, legend, 2, "#000"))
    texts = [f'<text x="{x:.2f}" y="{-y:.2f}" font-size="{size}" fill="{color}">{text}</text>'
             for x, y, text, size, color in labels]
    return "\n".join([
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{west:.1f} {-north:.1f} {east - west:.1f} '
        f'{north - south:.1f}" font-family="sans-serif" text-anchor="middle" dominant-baseline="central">',
        f'<rect x="{west:.1f}" y="{-north:.1f}" width="100%" height="100%" fill="#f7f4ee"/>',
        *shapes, *texts, "</svg>\n"])


def rounded(thing):
    if isinstance(thing, dict):
        # Lo que empieza con guion bajo solo sirve mientras corre este archivo. Las piezas de una fachada se
        # quedan como las escribió su autor.
        return {name: value if name == "partes" else rounded(value)
                for name, value in thing.items() if not name.startswith("_")}
    if isinstance(thing, (list, tuple)):
        return [rounded(value) for value in thing]
    return round(float(thing), 2) if isinstance(thing, float) else thing


# ---- 1. Busca la manzana

if len(sys.argv) != 3:
    sys.exit(__doc__)
city, key = Path(sys.argv[1]), sys.argv[2].upper()
source, listing = city / "con-altura.geojsonseq", city / "manzanas.json"
if not source.exists():
    sys.exit(f"Falta {source}. Prepara la ciudad con city_starter.py --look y corre su build.sh")
config = read_json(city / "config.json")
terrain = config.get("terrain")
downloads = city / "descargas"
downloads.mkdir(exist_ok=True)
blocks = [block for path in sorted(city.glob("manzanas-*.geojson"))
          for block in json.loads(path.read_text(encoding="utf-8"))["features"]
          if block["properties"]["cvegeo"] == key]
if not blocks:
    sys.exit(f"Esta ciudad no tiene una manzana con la clave {key}")
area = shapely.union_all([shape(block["geometry"]) for block in blocks])
listed = read_json(listing) if listing.exists() else {}
# En la lista, la clave puede venir en minúsculas.
name = next((one for one in listed if one.upper() == key), key)
entry = listed.get(name, {})
folder = city / "manzanas" / name
description = folder / "manzana.json"
if (folder / "lod0.glb").exists() and not description.exists():
    sys.exit(f"{folder} ya tiene un modelo hecho de otra forma. Si quieres empezar de nuevo, muévelo antes")
saved = read_json(description) if description.exists() else {"edificios": []}
# Las casas ya descritas se miden desde su centro, así que ese ya no cambia.
center = saved.get("centro") or entry.get("centro") or [round(part, 6) for part in area.centroid.coords[0]]
origin, unit = to_units(*center), EARTH * math.cos(math.radians(center[1])) / UNITS
outline = shapely.transform(area, lambda points: np.array(to_metres(to_units(*p) for p in points)))
for house in saved["edificios"]:
    for front in house["frentes"]:
        missing = [field for field in ("lado", "de", "a", "muro", "fuente") if field not in front]
        if missing:
            sys.exit(f"Casa {house.get('casa', house['id'])}: a una fachada le falta {', '.join(missing)}")
# Las casas con una fachada de verdad y las que alguien dividió, con sus partes.
divided = {house.get("parte_de") for house in saved["edificios"]}
finished = {house["id"]: house for house in saved["edificios"]
            if "parte_de" in house or house["id"] in divided
            or any(front["fuente"] != "generado" for front in house["frentes"])}

# ---- 2. Lee sus casas y las de alrededor

west, south, east, north = area.buffer(.001).bounds
first_corner = re.compile(r"\[(-?[\d.]+), ?(-?[\d.]+)\]")
houses, polygons, heights = [], [], []
with source.open(encoding="utf-8") as lines:
    for line in lines:
        # Al mostrar el modelo se ocultan todas las cajas de la clave, incluso las que cruzan el borde.
        if key not in line:
            first = first_corner.search(line)
            if first:
                lng, lat = map(float, first.groups())
                if not (west < lng < east and south < lat < north):
                    continue
        building = json.loads(line)
        properties = building["properties"]
        for number, part in enumerate(shapely.get_parts(shape(building["geometry"]))):
            polygon = orient(Polygon(as_drawn(part.exterior), [as_drawn(hole) for hole in part.interiors]))
            polygons.append(polygon if polygon.is_valid else polygon.buffer(0))
            heights.append(properties["height"])
            if properties.get("cvegeo") != key:
                continue
            houses.append({
                "id": building["id"] + (f"-{number}" if number else ""),
                "h": properties["height"], "h_fuente": properties["height_source"],
                "pisos": properties["num_floors"],
                "muro": properties["facade_color"], "azotea": properties["roof_color"],
                "planta": list(polygon.exterior.coords[:-1]),
                "patios": [list(hole.coords[:-1]) for hole in polygon.interiors],
                "frentes": [], "_lugar": len(polygons) - 1, "_tipo": properties.get("facade_type", WINDOWS),
                "_libres": properties["free_sides"], "_desde": properties.get("free_from", 0),
            })
            if properties.get("names"):
                houses[-1]["nombre"] = properties["names"]["primary"]
if not houses:
    sys.exit(f"La manzana {key} no tiene edificios")
# Al dividir una casa, la otra parte es vecina. El muro compartido no da a la calle.
whole = {house["id"]: house for house in houses}
for part in finished.values():
    if part["id"] not in divided and "parte_de" not in part:
        continue
    footprint = Polygon(part["planta"], part.get("patios"))
    if part["id"] in whole:
        polygons[whole[part["id"]]["_lugar"]] = footprint
    elif part.get("parte_de") in whole:
        part["_lugar"] = len(polygons)
        polygons.append(footprint)
        heights.append(part["h"])
neighbours = shapely.STRtree(polygons)
try:
    town = read_town(key[:5])
except Exception as problem:
    print(f"Sin datos del INEGI para tinacos, autos y negocios. Repite el comando: {problem}", file=sys.stderr)
    town = {}
known = town.get(key, {})


def share_of_homes(thing, usual):
    """Si el INEGI no da la cifra de esta manzana, sirve la de en medio de su municipio."""
    others = [block[thing] for block in town.values() if thing in block]
    return known.get(thing, np.median(others or [usual]))


tanks, cars = share_of_homes("tinaco", .8), share_of_homes("auto", .5)
shops = [Point(to_metres([to_units(*place[:2])])[0]) for place in known.get("negocios", [])]
# Una calle con mucho comercio tiene más balcones y adornos, y casi ningún zaguán.
busy = 100 * len(shops) / outline.length > 5

# ---- 3. Describe cada casa

lots = []
for house in houses:
    real = finished.pop(house["id"], None)
    sides = set()
    if not real:
        furnish_roof(house)
    else:
        kept = ("muro", "azotea", "pisos", "planta", "patios", "tinacos", "cuarto")
        house |= {field: real[field] for field in kept if field in real}
        # Un muro con algo de verdad se conserva completo.
        sides = {(front.get("patio", 0), front["lado"])
                 for front in real["frentes"] if front["fuente"] != "generado"}
        house["frentes"] = [front for front in real["frentes"]
                            if (front.get("patio", 0), front["lado"]) in sides]
        # El mapa puede decir que es un techo o un estacionamiento, y la foto muestra una casa.
        house["_tipo"] = WINDOWS
    corners = [corner for _, _, corner, _ in walls(house)]
    # Aquí apoya MapLibre la caja, y desde aquí se miden las alturas de la casa.
    house["_suelo"] = ground(*np.mean(corners, axis=0))
    house["ancla"] = min(corners, key=lambda corner: ground(*corner))
    house["pie"] = max(0, house["_suelo"] - ground(*house["ancla"]))
    stand_fronts(house)
    lots += [(house, lot) for lot in draw_walls(house, sides)]
# Las partes de una casa se apoyan en el mismo lugar que ella, o sus muros no coincidirían.
for part in finished.values():
    if part.get("parte_de") in whole:
        part |= {name: whole[part["parte_de"]][name] for name in ("ancla", "pie", "_suelo")}
        stand_fronts(part, whole[part["parte_de"]].get("_nivel"))
    else:
        print(f"La casa {part['id']} ya no está en el mapa. Si cambió de id, corrígelo en {description}")
    houses.append(part)
sold = Counter()
for shop in shops:
    number, distance = min(((i, lot.middle.distance(shop)) for i, (_, lot) in enumerate(lots)),
                           key=lambda pair: pair[1], default=(None, math.inf))
    if distance < 25:
        sold[number] += 1
for number, (house, lot) in enumerate(lots):
    dress(house, lot, sold[number])

# ---- 4. Guarda la descripción, hace los modelos y anota la manzana

folder.mkdir(parents=True, exist_ok=True)
draft = {"manzana": key, "ciudad": config["id"], "centro": center,
         "autor": saved.get("autor", f"{config['id']} 3D")}
lines = [json.dumps({"casa": number} | rounded(house), ensure_ascii=False)
         for number, house in enumerate(houses, 1)]
text = json.dumps(draft, ensure_ascii=False)[:-1] + ', "edificios": [\n' + ",\n".join(lines) + "\n]}\n"
save(description, text.replace('{"calle"', '\n  {"calle"'))
save(folder / "plano.svg", draw_plan(houses))
# De una carpeta relativa podría salir cualquier programa que se llame igual.
node = shutil.which("node") or ""
if not os.path.isabs(node):
    sys.exit("Falta Node.js, que hace los modelos: https://nodejs.org")
if not (STARTER / "node_modules").exists():
    sys.exit("Falta instalar lo que hace los modelos: npm install --prefix starter")
if subprocess.run([node, STARTER / "block.mjs", folder]).returncode:
    sys.exit("La descripción quedó guardada, pero no los modelos")
streets = Counter(place[2] for place in known.get("negocios", []))
on_street = [front for house in houses for front in house["frentes"] if front.get("calle")]
level = 3 if on_street and all(map(complete_fronts, houses)) else 2
# La lista se lee otra vez, porque mientras tanto pudo cambiar.
listed = read_json(listing) if listing.exists() else {}
listed[name] = entry | {"lugar": entry.get("lugar") or max(streets, key=streets.get, default=""),
                        "centro": center, "nivel": level}
lines = [f"  {json.dumps(one)}: {json.dumps(about, ensure_ascii=False)}" for one, about in listed.items()]
save(listing, "{\n" + ",\n".join(lines) + "\n}\n")
print(f"Casas: {len(houses)}. Fachadas a la calle: {len(on_street)}. Negocios: {len(shops)}")
print(f"Para verla: npx serve {city}, y al final de la dirección #v=19/{center[1]}/{center[0]}/0/60")
