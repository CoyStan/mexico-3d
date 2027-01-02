"""Prueba far.py con unas cuantas casas inventadas.

    python3 starter/test_far.py
"""
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import shapely
from shapely.geometry import shape

import far

ORANGE, WHITE = "#c26f4a", "#ededed"
METER = np.array([1 / (111_320 * np.cos(np.radians(20))), 1 / 110_574])


def house(x, y, wide, deep, height=3, **more):
    """Una casa rectangular a tantos metros al este y al norte de una esquina."""
    corners = np.array([(x, y), (x + wide, y), (x + wide, y + deep), (x, y + deep), (x, y)]) * METER + (-103, 20)
    return {"type": "Feature", "id": f"{x},{y}", "properties": {"height": height, **more},
            "geometry": {"type": "Polygon", "coordinates": [corners.tolist()]}}


def run(houses, *options, collection=False):
    """Lo que escribe far.py, separado por zoom."""
    with tempfile.TemporaryDirectory() as folder:
        source, target = Path(folder, "casas.geojson"), Path(folder, "con-lejos.geojsonseq")
        source.write_text(json.dumps({"type": "FeatureCollection", "features": houses}, indent=1) if collection
                          else "\n".join(map(json.dumps, houses)), encoding="utf-8")
        with patch("sys.argv", ["far.py", str(source), str(target), *options]), \
                contextlib.redirect_stdout(io.StringIO()):
            far.main()
        zooms = {}
        for line in target.read_text(encoding="utf-8").splitlines():
            feature = json.loads(line)
            zooms.setdefault(feature.pop("tippecanoe")["minzoom"], []).append(feature)
        return zooms


def corners(feature):
    return len(feature["geometry"]["coordinates"][0]) - 1


class FarTest(unittest.TestCase):
    def test_near_houses_stay_the_same(self):
        houses = [house(9 * i, 0, 8, 12, names={"primary": f"Casa {i}"}) for i in range(5)]
        self.assertEqual(houses, run(houses)[15])
        self.assertEqual(houses, run(houses, "--near", "16")[16])

    def test_a_row_becomes_one_box(self):
        # Tres casas casi pegadas, de una misma manzana. La de en medio es la más grande, y la altura es el promedio.
        row = [house(0, 0, 8, 12, 3, cvegeo="A", roof_color=ORANGE, num_floors=1),
               house(8.5, 0, 10, 12, 4, cvegeo="A", roof_color="#c2704c", num_floors=2),
               house(19, 0, 8, 12, 3, cvegeo="A", roof_color=ORANGE, num_floors=1)]
        [box] = run(row)[14]
        self.assertEqual(4, corners(box))
        self.assertEqual({"cvegeo": "A", "roof_color": "#c2704c", "num_floors": 2, "height": 3.5},
                         box["properties"])
        self.assertAlmostEqual(27 * 12, shapely.area(shape(box["geometry"])) / METER.prod(), delta=3)

    def test_what_would_show_stays_apart(self):
        def pair(**other):
            return [house(0, 0, 12, 12, cvegeo="A", roof_color=ORANGE),
                    house(12, 0, 12, 12, **{"cvegeo": "A", "roof_color": ORANGE, **other})]
        self.assertEqual(1, len(run(pair())[14]))
        for other in ({"cvegeo": "B"}, {"height": 20}, {"roof_color": WHITE}):
            self.assertEqual(2, len(run(pair(**other))[14]), other)
        # Un campanario angosto cambia pocos metros cuadrados, pero aplastado se notaría mucho.
        self.assertEqual(2, len(run([house(0, 0, 12, 12, 8), house(12, 0, 7, 7, 25)])[14]))

    def test_only_sheds_go_away(self):
        # En un pueblo puede que todas las casas sean chicas. Solo se va la que tiene al lado una más grande.
        small, large, shed = house(0, 0, 5, 5), house(40, 0, 10, 10), house(40, 12, 5, 5, 9)
        zooms = run([small, large, shed, house(80, 0, 2, 2)])
        self.assertEqual(4, len(zooms[15]))
        self.assertEqual(["0,0", "40,0"], sorted(one["id"] for one in zooms[14]))

    def test_without_block_keys_streets_stay_open(self):
        # Dos hileras con una calle de 5 metros. En los tres niveles queda libre.
        rows = [house(10 * i, y, 9.5, 25) for i in range(8) for y in (0, 30)]
        zooms = run(rows, collection=True)
        street = shapely.box(-103, 20 + 26 * METER[1], -102.99, 20 + 29 * METER[1])
        for zoom in (14, 13, 12):
            self.assertLess(len(zooms[zoom]), 16)
            self.assertFalse(any(shape(one["geometry"]).intersects(street) for one in zooms[zoom]), zoom)

    def test_keeps_windows_and_right_angles(self):
        # Un lado libre de cualquiera de las dos sigue libre. El hueco de metro y medio se cierra.
        [both] = run([house(0, 0, 10, 20, free_sides=1), house(10, 1.5, 10, 18.5, free_sides=6)])[14]
        self.assertEqual((7, 4), (both["properties"]["free_sides"], corners(both)))

    def test_only_big_patios_stay(self):
        for side, rings in ((20, 2), (6, 1)):
            market, patio = house(0, 0, 40, 40), house(10, 10, side, side)
            market["geometry"]["coordinates"] += patio["geometry"]["coordinates"]
            [one] = run([market])[14]
            self.assertEqual(rings, len(one["geometry"]["coordinates"]), side)

    def test_stacked_roofs_do_not_flicker(self):
        low, high = sorted(one["properties"]["height"] for one in run([
            house(0, 0, 30, 30, 5, roof_color=ORANGE), house(20, 20, 30, 30, 5, roof_color=WHITE)])[14])
        self.assertGreaterEqual(round(high - low, 1), .2)


if __name__ == "__main__":
    unittest.main()
