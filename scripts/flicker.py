"""Busca superficies de distinto color que están en el mismo plano: al mover el mapa, parpadean."""
import math
from collections import Counter
from types import SimpleNamespace

CELLS = 192  # celdas por lado de cada vista
SAME = 0.003  # metros: con menos que esto, la tarjeta gráfica no distingue cuál va adelante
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
    """Los renglones de celdas que cruza un triángulo, con la primera y la última celda de cada uno."""
    (x0, y0), (x1, y1), (x2, y2) = sorted((corner[:2] for corner in corners), key=lambda corner: corner[1])
    for row in range(math.ceil(y0 - 0.5), math.floor(y2 - 0.5) + 1):
        y = row + 0.5
        one = x0 + (x2 - x0) * (y - y0) / (y2 - y0)
        if y < y1:
            other = x0 + (x1 - x0) * (y - y0) / (y1 - y0)
        else:
            other = x1 + (x2 - x1) * (y - y1) / ((y2 - y1) or 1)
        yield row, math.ceil(min(one, other) - 0.5), math.floor(max(one, other) - 0.5)


def look(points, triangles, materials):
    """Qué tan cerca está lo que se ve en cada celda, y en cuáles empatan dos colores."""
    nearest, seen, ties = {}, {}, {}
    for a, b, c, material in triangles:
        a, b, c = points[a], points[b], points[c]
        turned = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
        if abs(turned) < 1e-9 or turned < 0 and not materials[material].both_sides:
            continue
        across = ((b[2] - a[2]) * (c[1] - a[1]) - (c[2] - a[2]) * (b[1] - a[1])) / turned
        upward = ((b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2])) / turned
        color = materials[material].color
        for row, first, last in rows((a, b, c)):
            near = a[2] + across * (first + 0.5 - a[0]) + upward * (row + 0.5 - a[1])
            for cell in range(row * CELLS + first, row * CELLS + last + 1):
                before = nearest.get(cell, -math.inf)
                if near > before + SAME:
                    nearest[cell], seen[cell] = near, material
                    ties.pop(cell, None)
                elif near >= before - SAME and materials[seen[cell]].color != color:
                    ties[cell] = seen[cell], material
                near += across
    return nearest, ties


def find_flicker(points, triangles, materials):
    """La parte de lo visible que parpadea, un punto donde pasa y sus dos materiales. None si no parpadea."""
    low, high = ([edge(column) for column in zip(*points)] for edge in (min, max))
    middle = [(a + b) / 2 for a, b in zip(low, high)]
    size = math.dist(low, high) / (CELLS - 2)
    if size < 1e-6:
        return None
    points = [(x - middle[0], y - middle[1], z - middle[2]) for x, y, z in points]
    visible, spots = 0, []
    for turn in TURNS:
        view = [(right / size + CELLS / 2, up / size + CELLS / 2, near)
                for right, up, near in to_view(points, turn)]
        nearest, ties = look(view, triangles, materials)
        visible += len(nearest)
        # Dos caras que apenas se tocan forman una línea. Solo cuenta lo que cubre un área
        area = {cell + step for cell in ties for step in (0, 1, CELLS, CELLS + 1)
                if cell + 1 in ties and cell + CELLS in ties and cell + CELLS + 1 in ties}
        for cell in area:
            right, up = (size * (index + 0.5 - CELLS / 2) for index in (cell % CELLS, cell // CELLS))
            place = from_view(right, up, nearest[cell], turn)
            place = [value + center for value, center in zip(place, middle)]
            if place[1] > 0:  # lo que está bajo el suelo no se ve en el mapa
                place = [round(value, 1) + 0 for value in place]  # + 0 evita el -0.0
                spots.append((frozenset(ties[cell]), place))
    if not spots:
        return None
    pair, _ = Counter(pair for pair, _ in spots).most_common(1)[0]
    places = sorted(place for other, place in spots if other == pair)
    return SimpleNamespace(share=len(spots) / visible, place=places[len(places) // 2],
                           materials=sorted(materials[index].name for index in pair))
