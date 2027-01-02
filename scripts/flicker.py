"""Busca superficies de distinto color que están en el mismo plano: al mover el mapa, parpadean."""
import math
from collections import Counter
from types import SimpleNamespace

CELLS = 192  # celdas por lado de cada vista
SAME = 0.003  # metros: con menos que esto, la tarjeta gráfica no distingue cuál va adelante
PARALLEL = math.cos(math.radians(2)) ** 2  # al redondear sus vértices, una franja angosta se inclina un poco
COLOR = 0.04  # diferencia de color que se alcanza a ver, de 0 a 1
TURNS = [math.radians(turn) for turn in (45, 135, 225, 315)]  # desde las cuatro esquinas
TILT = math.radians(35)  # y desde arriba, como se ve un monumento en el mapa


def to_view(points, turn):
    """Cada punto visto desde un lado: hacia la derecha, hacia arriba y hacia quien mira, en metros."""
    sin, cos, down, flat = math.sin(turn), math.cos(turn), math.sin(TILT), math.cos(TILT)
    return [(x * cos - z * sin, y * flat - (x * sin + z * cos) * down, y * down + (x * sin + z * cos) * flat)
            for x, y, z in points]


def from_view(right, up, near, turn):
    """Lo contrario de to_view."""
    away = near * math.cos(TILT) - up * math.sin(TILT)
    return (right * math.cos(turn) + away * math.sin(turn), up * math.cos(TILT) + near * math.sin(TILT),
            away * math.cos(turn) - right * math.sin(turn))


def rows(corners):
    """Los renglones de celdas que cruza un triángulo: su primera celda y la que sigue a la última."""
    (x0, y0), (x1, y1), (x2, y2) = sorted((corner[:2] for corner in corners), key=lambda corner: corner[1])
    for row in range(math.ceil(y0 - 0.5), math.ceil(y2 - 0.5)):
        y = row + 0.5
        one = x0 + (x2 - x0) * (y - y0) / (y2 - y0)
        if y < y1:
            other = x0 + (x1 - x0) * (y - y0) / (y1 - y0)
        else:
            other = x1 + (x2 - x1) * (y - y1) / (y2 - y1)
        yield row, math.ceil(min(one, other) - 0.5), math.ceil(max(one, other) - 0.5)


def color_at(points, triangle, colors, cell):
    """El color de un triángulo en el centro de una celda, como sale en la pantalla."""
    corners = triangle[:3]
    (ax, ay, _), (bx, by, _), (cx, cy, _) = (points[corner] for corner in corners)
    x, y = cell % CELLS + 0.5 - ax, cell // CELLS + 0.5 - ay
    turned = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
    to_b = (x * (cy - ay) - y * (cx - ax)) / turned
    to_c = (y * (bx - ax) - x * (by - ay)) / turned
    mixed = [a + to_b * (b - a) + to_c * (c - a) for a, b, c in zip(*(colors[corner] for corner in corners))]
    # glTF guarda la luz, y la pantalla aclara lo oscuro. Ahí es donde se nota una diferencia
    # El índice de textura es un identificador, no una intensidad.
    return [colors[triangle[0]][0]] + [
        12.92 * value if value < 0.0031 else 1.055 * value ** (1 / 2.4) - 0.055 for value in mixed[1:]]


def look(points, triangles, colors, materials, same):
    """Qué tan cerca está lo que se ve en cada celda, y en cuáles empatan dos triángulos de distinto color.

    Los puntos y `same` van en celdas, no en metros.
    """
    nearest, seen, ties = {}, {}, {}
    for triangle in triangles:
        a, b, c = (points[corner] for corner in triangle[:3])
        turned = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
        if abs(turned) < 1e-9 or turned < 0 and not materials[triangle[3]].both_sides:
            continue
        across = ((b[2] - a[2]) * (c[1] - a[1]) - (c[2] - a[2]) * (b[1] - a[1])) / turned
        upward = ((b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2])) / turned
        for row, first, last in rows((a, b, c)):
            near = a[2] + across * (first + 0.5 - a[0]) + upward * (row + 0.5 - a[1])
            for cell in range(row * CELLS + first, row * CELLS + last):
                before = nearest.get(cell, -math.inf)
                if near > before + same:
                    nearest[cell], seen[cell] = near, (triangle, across, upward)
                    ties.pop(cell, None)
                elif near >= before - same:
                    # Dos caras que no son paralelas solo se cruzan ahí
                    other, x, y = seen[cell]
                    lengths = (across * across + upward * upward + 1) * (x * x + y * y + 1)
                    if (across * x + upward * y + 1) ** 2 > PARALLEL * lengths:
                        shades = [color_at(points, one, colors, cell) for one in (other, triangle)]
                        if any(abs(one - two) > COLOR for one, two in zip(*shades)):
                            ties[cell] = frozenset((other[3], triangle[3])), shades
                near += across
    return nearest, ties


def find_flicker(points, triangles, colors, materials):
    """La parte de lo visible que parpadea, un punto donde pasa y sus materiales y colores, o None.

    Cada triángulo es (a, b, c, material). El color de un vértice empieza con lo que no cambia dentro de su
    material, como la textura, y termina con rojo, verde y azul.
    """
    low, high = ([edge(column) for column in zip(*points)] for edge in (min, max))
    middle = [(a + b) / 2 for a, b in zip(low, high)]
    size = math.dist(low, high) / (CELLS - 2)
    if size < 1e-6:
        return None
    points = [(x - middle[0], y - middle[1], z - middle[2]) for x, y, z in points]
    visible, spots = 0, []
    for turn in TURNS:
        view = [(right / size + CELLS / 2, up / size + CELLS / 2, near / size)
                for right, up, near in to_view(points, turn)]
        nearest, ties = look(view, triangles, colors, materials, SAME / size)
        visible += len(nearest)
        for cell, (pair, shades) in ties.items():
            right, up = (size * (index + 0.5 - CELLS / 2) for index in (cell % CELLS, cell // CELLS))
            place = from_view(right, up, nearest[cell] * size, turn)
            place = [value + center for value, center in zip(place, middle)]
            if place[1] > 0:  # lo que está bajo el suelo no se ve en el mapa
                place = [round(value, 1) + 0 for value in place]  # + 0 evita el -0.0
                spots.append((pair, place, sorted(shade[-3:] for shade in shades)))
    if not spots:
        return None
    pair, _ = Counter(pair for pair, *_ in spots).most_common(1)[0]
    places = sorted((place, shades) for other, place, shades in spots if other == pair)
    place, shades = places[len(places) // 2]
    shades = [[round(255 * min(max(value, 0), 1)) for value in shade] for shade in shades]
    return SimpleNamespace(
        share=len(spots) / visible, place=place, materials=sorted({materials[index].name for index in pair}),
        colors=["#" + bytes(shade).hex() for shade in shades])
