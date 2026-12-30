"""Pruebas de meshopt.py con muestras del codificador oficial, meshoptimizer 1.3."""
import unittest
from base64 import b64decode

from meshopt import read_attributes, read_triangles

ATTRIBUTES = """
oAAAAABVVVVVKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqlRV
VVXAAAAAUMAAAABQwAAAAFDAAAAAUMAAAABQwAAAAFDAAAAAUMAAAABQwAAAAFDAAAAAUMAAAABQwAAAAFDAAAAAUMAAAABQwAAA
AFAKAAAACqqqqqqqqqqqqqqqqqqqqg8AAAAASkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSkpKSgAAAAAAAAAAAAAAAAAVqqqq
qqqqqqqqqqoAFcAAAABQwAAAAFDAAAAAUAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABwAAAAAAAAA=
"""
TRIANGLES = """
4f4eEA4QDhAOEA4QDhAOEA4QDhAOEA4QDv8v/y//L/8v/y//L/8v/y//L/8v/y//L/8g/yD/IP8g/yD/IP8g/yD/IP8g/yD+8A8o
jzEeKW82dKcB/3oCgAL5Av/aAQSVAUX/1gIGZr8D/+4DArkBswL/SASyAfsB/5gCBgOXAv+EBAJ7hwP/sgEEwQEO/9YDBs8BiQL/
vAECnwEb/5gEBD3/pQEGXP+lAgK0Av98BBv/cwazAv++AQJM/6EBBFv/IAaOA/+vAwLcAv/dAgTcAr/DApoDAAB2h1ZneKmGZYlo
mAFpAAA=
"""


def turn(a, b, c):
    """El mismo triángulo desde su vértice menor, porque el codificador puede empezar en cualquiera."""
    return min((a, b, c), (b, c, a), (c, a, b))


class MeshoptTest(unittest.TestCase):
    def test_attributes(self):
        # Las columnas cambian nada, poco, a saltos o mucho: así aparecen los cuatro formatos
        rows = [(7, i, i // 16 * 40, min(i, 31) * 5, min(i, 31) * 37, 0, 0, 0) for i in range(300)]
        self.assertEqual(bytes(value & 255 for row in rows for value in row),
                         read_attributes(b64decode(ATTRIBUTES), 300, 8))

    def test_triangles(self):
        # Una franja, triángulos que brincan de un lado a otro con un vecino, y otra vez los primeros
        triangles = [corners for i in range(12) for corners in ((i, i + 1, i + 20), (i + 1, i + 21, i + 20))]
        for i in range(24):
            a, b, c = i * i * 7 % 301, (i * i * 7 + 1 + i % 3) % 301, (i * i * 21 + i) % 301
            triangles += (a, b, c), (b, a, i)
        triangles = [corners for corners in triangles if len(set(corners)) == 3] + [(0, 1, 2), (3, 4, 5)]
        indices = read_triangles(b64decode(TRIANGLES), len(triangles) * 3)
        self.assertEqual([turn(*corners) for corners in triangles],
                         [turn(*indices[i:i + 3]) for i in range(0, len(indices), 3)])


if __name__ == "__main__":
    unittest.main()
