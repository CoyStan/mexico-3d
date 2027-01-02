"""Descomprime los datos que glTF guarda con EXT_meshopt_compression. No necesita ningún paquete.

El formato es de Arseny Kapoulkine, autor de meshoptimizer, y está descrito aquí:
https://github.com/KhronosGroup/glTF/blob/main/extensions/2.0/Vendor/EXT_meshopt_compression/README.md
Si los datos están dañados, lanza IndexError o ValueError.
"""
from collections import deque
from itertools import accumulate

# Las diferencias van en zigzag: 0, -1, 1, -2, 2…
ZIGZAG = [(-(value & 1) ^ (value >> 1)) & 255 for value in range(256)]
# Un byte partido en cuatro valores de 2 bits o en dos de 4
PAIRS = [[byte >> shift & 3 for shift in (6, 4, 2, 0)] for byte in range(256)]
NIBBLES = [[byte >> 4, byte & 15] for byte in range(256)]


class UnknownVersion(Exception):
    """El archivo usa una versión de Meshopt más nueva que las que se leen aquí."""


def read_group(data, position, mode):
    """Las diferencias de 16 vértices y la posición donde sigue el archivo."""
    if mode == 0:
        return [0] * 16, position
    if mode == 3:
        return list(data[position:position + 16]), position + 16
    table, width, escape = (PAIRS, 4, 3) if mode == 1 else (NIBBLES, 8, 15)
    values = [value for byte in data[position:position + width] for value in table[byte]]
    position += width
    for index, value in enumerate(values):
        if value == escape:  # no cupo: el byte completo viene después
            values[index] = data[position]
            position += 1
    return values, position


def read_attributes(data, count, stride):
    """Vértices. Cada byte del vértice forma una columna, y se guarda su diferencia con el anterior."""
    if data[0] != 0xA0:
        raise UnknownVersion
    result = bytearray(count * stride)
    last = list(data[len(data) - stride:])
    size = min(8192 // stride // 16 * 16, 256)
    position = 1
    for start in range(0, count, size):
        length = min(size, count - start)
        groups = (length + 15) // 16
        for column in range(stride):
            modes = data[position:position + (groups + 3) // 4]
            position += len(modes)
            changes = []
            for group in range(groups):
                values, position = read_group(data, position, modes[group // 4] >> group % 4 * 2 & 3)
                changes += values
            values = list(accumulate((ZIGZAG[change] for change in changes[:length]),
                                     lambda value, change: value + change & 255, initial=last[column]))
            last[column] = values[-1]
            result[start * stride + column:(start + length) * stride:stride] = bytes(values[1:])
    if position != len(data) - max(stride, 32):
        raise ValueError
    return bytes(result)


def read_triangles(data, count):
    """Índices. Casi todo triángulo comparte una arista y un vértice con los 16 más recientes."""
    if data[0] not in (0xE0, 0xE1):
        raise UnknownVersion
    recent = 13 if data[0] == 0xE1 else 15
    pairs = data[len(data) - 16:]
    position = 1 + count // 3
    edges, vertices = deque([(0, 0)] * 16, 16), deque([0] * 16, 16)
    fresh = last = 0
    result = []

    def read_index():
        # Un índice cualquiera, como diferencia con el último que se guardó así
        nonlocal position, last
        value = 0
        for shift in range(0, 35, 7):
            byte = data[position]
            position += 1
            value |= (byte & 127) << shift
            if byte < 128:
                break
        last = last + (-(value & 1) ^ (value >> 1)) & 0xFFFFFFFF
        return last

    for code in data[1:1 + count // 3]:
        if code < 0xF0:
            # Una arista reciente y un vértice más
            a, b = edges[-1 - (code >> 4)]
            kind = code & 15
            if kind == 0:
                c = fresh
                fresh += 1
            elif kind < recent:
                c = vertices[-1 - kind]
            elif kind == 15:
                c = read_index()
            else:
                c = last = last + (1 if kind == 14 else -1) & 0xFFFFFFFF
            if kind == 0 or kind >= recent:
                vertices.append(c)
        else:
            # Tres vértices sueltos: 0 es uno nuevo, 15 uno cualquiera y el resto, uno reciente
            pair = pairs[code & 15] if code < 0xFE else data[position]
            if code >= 0xFE:
                position += 1
                fresh = fresh if pair else 0
            kinds = 15 if code == 0xFF else 0, pair >> 4, pair & 15
            corners = []
            for kind in kinds:
                corners.append(fresh if kind == 0 else None if kind == 15 else vertices[-kind])
                fresh += kind == 0
            a, b, c = (read_index() if corner is None else corner for corner in corners)
            vertices += [corner for corner, kind in zip((a, b, c), kinds) if kind in (0, 15)]
            edges.append((b, a))
        edges += (c, b), (a, c)
        result += a, b, c
    if position != len(data) - 16:
        raise ValueError
    return result
