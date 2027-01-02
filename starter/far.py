"""Hace versiones ligeras de las casas, para verlas de lejos. Lo llama build.sh cuando usas --look.

    python3 starter/far.py casas.geojsonseq con-lejos.geojsonseq

Sirve con cualquier archivo de edificios que traiga `height`. Desde el zoom 15 cada casa va completa, igual que
entró. Los zooms 14, 13 y 12 llevan formas sencillas que juntan a varias vecinas de una misma manzana.

De lejos una casa mide unos cuantos píxeles, y buena parte de lo que se dibuja son muros que tapa la casa de
junto. Lo que sí se nota es el color de los techos. Por eso se juntan primero las que menos cambian la vista, y
cada forma se queda con los colores de su casa más grande.
"""
import argparse
import json
import re

import numpy as np
import shapely
from shapely.geometry import mapping, shape

# De cada versión: cuántos metros mide un píxel cuando se ve lo más cerca posible, y cuántos metros cuadrados
# pueden cambiar de aspecto al juntar dos casas. Casi todo se decide en píxeles, porque uno o dos no se notan.
LEVELS = (2, 300), (4, 600), (8, 1200)
# Se juntan de dos en dos. En cuatro vueltas, una forma puede reunir hasta 16 casas.
ROUNDS = 4
# Sin la clave de su manzana, dos casas más separadas que estos metros pueden tener una calle en medio.
ALLEY = 4


def read(path):
    """Una casa por renglón, o un GeoJSON completo."""
    with open(path, encoding="utf-8") as file:
        try:
            one_per_line = json.loads(file.readline().lstrip("\x1e"))["type"] == "Feature"
        except ValueError:
            one_per_line = False
        file.seek(0)
        if one_per_line:
            yield from (json.loads(line.lstrip("\x1e")) for line in file if line.strip())
        else:
            yield from json.load(file)["features"]


def paint(color):
    """El color de un techo en tres números. Si no se sabe, el mismo para todos."""
    known = re.fullmatch("#[0-9A-Fa-f]{6}", str(color))
    return [int(color[i:i + 2], 16) for i in (1, 3, 5)] if known else [0, 0, 0]


def triangles(shapes):
    """Lo que dibuja MapLibre: dos triángulos por muro, y los del techo."""
    patios = shapely.get_num_interior_rings(shapes)
    corners = shapely.get_num_coordinates(shapes) - 1 - patios
    return 3 * corners + 2 * patios - 2


def simplify(shapes, pixel):
    """Quita patios, huecos y salientes chicos. Lo que casi es un rectángulo se vuelve un rectángulo."""
    shapes = shapes.copy()
    for i in np.flatnonzero(shapely.get_num_interior_rings(shapes)):
        outside, *patios = shapely.get_rings(shapes[i])
        patios = [patio for patio in patios if shapely.area(shapely.polygons(patio)) > 25 * pixel ** 2]
        shapes[i] = shapely.polygons(outside, patios or None)
    # Al ensanchar se cierran los huecos y al encoger de más se van los salientes. Las esquinas siguen derechas.
    plain = shapes
    for step in (1.5, -3, 1.5):
        plain = shapely.buffer(plain, step * pixel, join_style="mitre", mitre_limit=2)
    plain = shapely.simplify(plain, 1.5 * pixel)
    # Una casa angosta se parte o desaparece al encogerla. Esa solo pierde sus quiebres.
    whole = (shapely.get_type_id(plain) == 3) & ~shapely.is_empty(plain)
    plain = np.where(whole, plain, shapely.simplify(shapes, 1.5 * pixel))
    # De una forma sin ancho no sale un rectángulo, y numpy avisa de la división entre cero.
    with np.errstate(all="ignore"):
        boxes = shapely.minimum_rotated_rectangle(shapes)
    fits = (shapely.get_type_id(boxes) == 3) & (shapely.area(boxes) < 1.15 * shapely.area(shapes))
    return np.where(fits, boxes, plain)


def find_pairs(shapes, houses, pixel, most):
    """Qué vecinas conviene juntar, y la forma que tendrían juntas."""
    a, b = shapely.STRtree(shapes).query(shapes, predicate="dwithin", distance=2 * pixel)
    a, b = a[a < b], b[a < b]
    one, two = houses[a], houses[b]
    area = one["area"] + two["area"]
    rise = abs(one["height"] - two["height"])
    # Cuánto se nota, en metros cuadrados. La más chica cambia de altura y de color. El color es lo que más se
    # ve: un techo que pasa de naranja a blanco cuenta ocho veces.
    repaint = np.linalg.norm(one["roof"] - two["roof"], axis=1) / 25
    change = (repaint * np.minimum(one["widest"], two["widest"])
              + rise / (3 * pixel) * np.minimum(one["area"], two["area"]))
    near = (one["block"] > 0) | (shapely.distance(shapes[a], shapes[b]) < ALLEY)
    good = ((one["block"] == two["block"]) & near & (rise <= 2 * pixel) & (area < 200 * pixel ** 2)
            & (change < most))
    a, b, area, change = a[good], b[good], area[good], change[good]

    # Al simplificar las dos como una sola se cierra la rendija que las separa.
    joined = simplify(shapely.union(shapes[a], shapes[b]), pixel)
    good = shapely.get_type_id(joined) == 3
    a, b, area, change, joined = a[good], b[good], area[good], change[good], joined[good]
    # También se nota lo que gana o pierde de suelo.
    spread = abs(shapely.area(joined) - area)
    change += spread
    saved = triangles(shapes[a]) + triangles(shapes[b]) - triangles(joined)
    good = (saved > 3) & (change < most) & (spread < area / 4)
    a, b, joined, worth = a[good], b[good], joined[good], (saved / (10 + change))[good]

    # Primero las parejas que más ahorran y menos se notan. Cada casa entra en una sola.
    taken, chosen = bytearray(len(shapes)), []
    order = np.argsort(-worth, kind="stable")
    for i, first, second in zip(order.tolist(), a[order].tolist(), b[order].tolist()):
        if not taken[first] and not taken[second]:
            taken[first] = taken[second] = True
            chosen.append(i)
    return a[chosen], b[chosen], joined[chosen]


def lighten(shapes, houses, pixel, most):
    """Junta vecinas mientras convenga, y quita los cobertizos."""
    shapes, houses = simplify(shapes, pixel), houses.copy()
    for _ in range(ROUNDS):
        a, b, joined = find_pairs(shapes, houses, pixel, most)
        if not len(a):
            break
        one, two = houses[a], houses[b]
        # Los datos son los de la más grande, menos la altura: con el promedio se construye lo mismo.
        merged = np.where(two["widest"] > one["widest"], two, one)
        merged["area"] = one["area"] + two["area"]
        merged["height"] = (one["height"] * one["area"] + two["height"] * two["area"]) / merged["area"]
        # Tiene ventanas en cada lado donde alguna las tenía.
        merged["sides"] = one["sides"] | two["sides"]
        shapes[a], houses[a] = joined, merged
        left = np.ones(len(shapes), bool)
        left[b] = False
        shapes, houses = shapes[left], houses[left]
    # Una casa chica se va si tiene al lado una más grande. Si está sola se queda, porque en un pueblo puede que
    # todas sean chicas.
    large = houses["area"] > 10 * pixel ** 2
    one, two = shapely.STRtree(shapes).query(shapes, predicate="dwithin", distance=2 * pixel)
    seen = houses["area"] > 4 * pixel ** 2
    seen[one[~large[one] & large[two]]] = False
    shapes, houses = shapes[seen], houses[seen]
    # Dos techos encimados y a la misma altura parpadean al mover el mapa. De medio en medio metro no, y las
    # teselas pesan menos.
    height = houses["height"]
    height[:] = np.round(2 * height) / 2
    one, two = shapely.STRtree(shapes).query(shapes, predicate="intersects")
    stacked = (one < two) & ~shapely.touches(shapes[one], shapes[two])
    one, two = one[stacked], two[stacked]
    while (same := two[height[one] == height[two]]).size:
        height[np.unique(same)] += .5
    return shapes, houses


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", help="Edificios con `height`, en GeoJSON")
    parser.add_argument("target", help="Archivo nuevo, para tippecanoe")
    parser.add_argument("--near", type=int, default=15, help="Desde qué zoom va completa cada casa. Si no, 15")
    options = parser.parse_args()

    shapes, rows, blocks = [], [], {None: 0}
    for i, house in enumerate(read(options.source)):
        properties = house["properties"]
        height = properties.get("height") or 3 * (properties.get("num_floors") or 1)
        block = blocks.setdefault(properties.get("cvegeo"), len(blocks))
        roof, sides = paint(properties.get("roof_color")), properties.get("free_sides", 15)
        # Si una casa viene en varias piezas, cada una va por su cuenta.
        for piece in shapely.get_parts(shapely.make_valid(shapely.force_2d(shape(house["geometry"])))):
            if piece.geom_type == "Polygon":
                shapes.append(piece)
                rows.append((i, block, sides, height, 0, 0, roof))
    if not shapes:
        parser.error("Ese archivo no trae edificios")
    houses = np.array(rows, [("row", int), ("block", int), ("sides", int), ("height", float),
                             ("area", float), ("widest", float), ("roof", float, 3)])

    # En metros desde la esquina de la ciudad.
    shapes = np.array(shapes)
    west, south, _, north = shapely.total_bounds(shapes)
    scale = np.array([111_320 * np.cos(np.radians((south + north) / 2)), 110_574])
    shapes = shapely.transform(shapes, lambda points: (points - (west, south)) * scale)
    houses["area"] = houses["widest"] = shapely.area(shapes)

    whole = triangles(shapes).sum()
    print(f"Desde el zoom {options.near}: {len(shapes):,} casas completas, {whole:,} triángulos")
    far = {}
    for i, (pixel, most) in enumerate(LEVELS, 1):
        zoom = options.near - i
        shapes, houses = lighten(shapes, houses, pixel, most)
        total = triangles(shapes).sum()
        print(f"Zoom {zoom}: {len(shapes):,} formas, {total:,} triángulos ({total / whole:.0%})")
        places = shapely.transform(shapes, lambda points: (points / scale + (west, south)).round(7))
        for place, house in zip(places, houses):
            far.setdefault(int(house["row"]), []).append((zoom, place, house))

    with open(options.target, "w", encoding="utf-8") as output:
        def write(house, **zooms):
            output.write(json.dumps({**house, "tippecanoe": zooms}, ensure_ascii=False) + "\n")

        for i, house in enumerate(read(options.source)):
            write(house, minzoom=options.near)
            for zoom, place, new in far.get(i, ()):
                properties = {**house["properties"], "height": round(float(new["height"]), 1)}
                if "free_sides" in properties:
                    properties["free_sides"] = int(new["sides"])
                write({**house, "geometry": mapping(place), "properties": properties},
                      minzoom=zoom, maxzoom=zoom)


if __name__ == "__main__":
    main()
