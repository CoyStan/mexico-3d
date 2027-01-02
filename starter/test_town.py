"""Pruebas de town.py y publish.py sin red, con unas filas reales del catálogo del INEGI.

    python3 starter/test_town.py
"""
import io
import json
import re
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch
from urllib.parse import unquote

import town

PLACES = """
240060001 1395 355 Real de Catorce
190170680 0 0 Real de Catorce
302100131 1758 377 Río Uxpanapa (Poblado Catorce)
260030001 10961 2986 Álamos
110060002 364 93 Álamos
080190416 5 2 Alamosa
150250145 6283 1833 Los Álamos [Conjunto Urbano]
110330149 2856 685 San Pedro de los Pozos (Mineral de Pozos)
211720089 5 2 Mexcaltitán
180150038 706 224 Mexcaltitán de Uribe
100130001 6617 1655 Mapimí
100070506 4 1 Mapimí [Granja]
140610100 252 44 Las Latas
020010999 - - Las Latas
""".strip().splitlines()
STATES = {"02": "Baja California", "10": "Durango", "11": "Guanajuato", "14": "Jalisco", "15": "México",
          "18": "Nayarit", "21": "Puebla", "24": "San Luis Potosí", "26": "Sonora"}
TOWNS = {"24006": "Catorce", "10013": "Mapimí", "26003": "Álamos", "11006": "Atarjea", "15025": "Chalco",
         "11033": "San Luis de la Paz", "21172": "Tetela de Ocampo", "18015": "Santiago Ixcuintla",
         "14061": "Mezquitic"}
SQUARE = [[[-100.89, 23.68], [-100.88, 23.68], [-100.88, 23.70], [-100.89, 23.68]]]


def answer(address):
    """Contesta como el INEGI: distingue acentos, _ es una letra, % son varias, y sin nada da un mensaje."""
    path = unquote(address.removeprefix(town.CATALOG))
    what, _, text = path.partition("/buscar/")
    wanted = re.compile(re.escape(text).replace("_", ".").replace("%", ".*"), re.IGNORECASE)
    rows = []
    if what.startswith("localidades"):
        for line in PLACES:
            key, people, dwellings, name = line.split(" ", 3)
            if wanted.search(name) if text else what.endswith(key):
                rows.append(dict(cvegeo=key, nomgeo=name, longitud="-100.8862533", latitud="23.6904494",
                                 pob_total=people, total_viviendas_habitadas=dwellings))
    elif what == "mgee/":
        rows = [dict(cvegeo=key, nomgeo=name, nom_abrev=name[:3]) for key, name in STATES.items()]
    elif what.startswith("mgem"):
        rows = [dict(cvegeo=key, nomgeo=name) for key, name in TOWNS.items()
                if (wanted.search(name) if text else what.endswith(key))]
    elif what == "geo/mza/24/006/0001":
        return json.dumps({"features": [{"geometry": {"type": "MultiPolygon", "coordinates": [SQUARE]}}]})
    return json.dumps({"datos": rows} if rows else {"result": "404", "mensaje": "no existe"})


@patch("town.fetch", answer)
class TownTest(unittest.TestCase):
    def setUp(self):
        self.printed = self.enterContext(redirect_stdout(io.StringIO()))

    def test_accents(self):
        for text in ("alamos, sonora", "ÁLAMOS, Sonora", "Álamos, Álamos"):
            self.assertEqual("260030001", town.choose(text)["key"])

    def test_nobody_lives_there(self):
        # También donde no se sabe cuántos viven, que viene con un guion
        self.assertEqual("240060001", town.choose("real de catorce")["key"])
        self.assertEqual("140610100", town.choose("Las Latas")["key"])

    def test_kinds(self):
        # Entre corchetes dice qué es. El otro Mapimí es una granja
        self.assertEqual("100130001", town.choose("mapimi, durango")["key"])
        self.assertEqual("Los Álamos", town.choose("150250145")["name"])

    def test_two_names(self):
        found = town.choose("mineral de pozos")
        self.assertEqual(("Mineral de Pozos", "San Luis de la Paz", "Guanajuato"),
                         (found["name"], found["municipality"], found["state"]))
        self.assertEqual("San Pedro de los Pozos", town.choose("110330149")["name"])

    def test_doubt(self):
        # El que se llama justo así es un rancho de cinco personas. El conocido lleva otra palabra
        with self.assertRaises(SystemExit):
            town.choose("mexcaltitan")
        for line in ("211720089          5  Mexcaltitán, en Tetela de Ocampo, Puebla",
                     "180150038        706  Mexcaltitán de Uribe, en Santiago Ixcuintla, Nayarit"):
            self.assertIn(line, self.printed.getvalue())

    def test_unknown(self):
        for text in ("xyzzy", " "):
            with self.assertRaises(SystemExit):
                town.choose(text)

    def test_rectangle(self):
        # Alrededor de sus manzanas. Sin ellas, alrededor del punto del INEGI
        for text, blocks, sides, room in (
                ("Real de Catorce", "24006", (-100.89, 23.68, -100.88, 23.70), town.AROUND),
                ("Las Latas", None, (-100.8862533, 23.6904494) * 2, town.ALONE)):
            found = town.choose(text)
            self.assertEqual(blocks, found["blocks"])
            metres = (-101_940, -110_574, 101_940, 110_574)
            for side, edge, degree in zip(found["bbox"].split(","), sides, metres):
                self.assertAlmostEqual(room, (float(side) - edge) * degree, delta=15)


class PublishTest(unittest.TestCase):
    def test_opens_on_its_own_houses(self):
        # Un caserío de doce casas al oeste del punto del INEGI. Al este, más cerca, hay otro con el doble
        def house(key, east, north):
            lng, lat = -100.89 + east * 1e-5, 23.69 + north * 1e-5
            ring = [[lng, lat], [lng + 1e-4, lat], [lng + 1e-4, lat + 1e-4], [lng, lat]]
            return json.dumps({"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [ring]},
                               "properties": {"cvegeo": key, "height": 3, "height_source": "supuesta"}})

        houses = [house("2400600010010001", -250 - 15 * i, 0) for i in range(12)]
        houses += [house("2400600020010001", 50 + 15 * i, 20 * (i % 2)) for i in range(24)]
        about = dict(key="240060001", name="Real", state="San Luis Potosí", point=[-100.89, 23.69], dwellings=13)
        with tempfile.TemporaryDirectory() as folder:
            city = Path(folder)
            (city / "cities").mkdir()
            (city / "cities/real.json").write_text('{"stats": {}}', encoding="utf-8")
            (city / "config.json").write_text(json.dumps({"id": "real", "blocks": [], "town": about}))
            (city / "index.html").write_text("<title>Ciudad 3D</title>", encoding="utf-8")
            (city / "con-altura.geojsonseq").write_text("\n".join(houses), encoding="utf-8")
            said = subprocess.run([sys.executable, Path(__file__).with_name("publish.py"), folder],
                                  capture_output=True, text=True, check=True).stdout
            lng, lat = json.loads((city / "publicar/config.json").read_text())["opening"]
        self.assertTrue(-100.8945 < lng < -100.8924 and abs(lat - 23.69) < 2e-4, (lng, lat))
        self.assertIn("12 edificios en sus manzanas", said)
        self.assertIn("Faltan casas.", said)
        self.assertNotIn("Revisa que", said)


if __name__ == "__main__":
    unittest.main()
