"""Pruebas de validate_landmark.py con monumentos mínimos hechos en memoria."""
import json
import struct
import tempfile
import unittest
from base64 import b64decode
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path

import validate_landmark

MANIFEST = {
    "version": 1, "id": "kiosco", "name": "Kiosco", "city_id": "ciudad", "center": [-99.1, 19.4], "height_m": 10,
    "height_source": "https://example.com/altura", "author": "Autora", "license": "MIT", "units": "m", "up": "Y",
    "base_y": 0, "lod0": "lod0.glb", "lod1": "lod1.glb", "attributes": ["NORMAL", "_PANEL"],
    "panels": {"0": "piedra", "3": "vidrio"},
}
PNG = b"\x89PNG\r\n\x1a\n" + struct.pack(">I4sII", 13, b"IHDR", 512, 256)
JPEG = b"\xff\xd8" + struct.pack(">HH4x", 0xFFE0, 6) + struct.pack(">HHBHH", 0xFFC2, 17, 8, 64, 128) + bytes(12)


class Model:
    """Triángulos repetidos entre dos esquinas: bastan para probar medidas y atributos."""

    def __init__(self, triangles, low=(-5, 0, -4), high=(5, 10, 4), panels=(0, 3)):
        count = triangles * 3
        self.binary = b""
        self.gltf = {
            "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1, "_PANEL": 2}}]}],
            "accessors": [
                {"bufferView": 0, "componentType": 5126, "count": count, "type": "VEC3",
                 "min": list(low), "max": list(high)},
                {"bufferView": 1, "componentType": 5126, "count": count, "type": "VEC3"},
                {"bufferView": 2, "componentType": 5121, "count": count, "type": "SCALAR"}],
            "bufferViews": [], "buffers": [{}, {"byteLength": 1}], "materials": [{}],
        }
        self.primitive = self.gltf["meshes"][0]["primitives"][0]
        self.position, _, self.panel = self.gltf["accessors"]
        self.add(struct.pack("<6f", *low, *high) * (count // 2))
        self.add(struct.pack("<3f", 0, 1, 0) * count)
        # glTF pide que cada vértice empiece en un múltiplo de 4 bytes
        self.add(struct.pack("<B3xB3x", *panels) * (count // 2), byteStride=4)

    def add(self, data, **view):
        self.gltf["bufferViews"].append({"buffer": 0, "byteOffset": len(self.binary), "byteLength": len(data), **view})
        self.binary += data + bytes(-len(data) % 4)
        self.gltf["buffers"][0]["byteLength"] = len(self.binary)
        return len(self.gltf["bufferViews"]) - 1

    def add_wall(self, name, color, z, low=0, high=10, side=5, tints=None):
        """Una pared que mira hacia +z, con su propio material. tints pinta sus vértices de abajo y de arriba."""
        order = 0, 1, 2, 0, 2, 3
        corners = (-side, low, z), (side, low, z), (side, high, z), (-side, high, z)
        view = self.add(struct.pack("<18f", *(value for i in order for value in corners[i])))
        self.gltf["accessors"].append({**self.position, "bufferView": view})
        self.gltf["materials"].append({"name": name, "pbrMetallicRoughness": {"baseColorFactor": [*color, 1]}})
        attributes = {**self.primitive["attributes"], "POSITION": len(self.gltf["accessors"]) - 1}
        if tints:
            view = self.add(bytes(value for i in order for value in (*tints[i > 1], 255)))
            self.gltf["accessors"].append(
                {"bufferView": view, "componentType": 5121, "normalized": True, "count": 6, "type": "VEC4"})
            attributes["COLOR_0"] = len(self.gltf["accessors"]) - 1
        self.gltf["meshes"][0]["primitives"].append(
            {"attributes": attributes, "material": len(self.gltf["materials"]) - 1})

    def pack(self):
        text = json.dumps(self.gltf).encode()
        text += b" " * (-len(text) % 4)
        return (struct.pack("<4s3I4s", b"glTF", 2, 28 + len(text) + len(self.binary), len(text), b"JSON") + text
                + struct.pack("<I4s", len(self.binary), b"BIN\0") + self.binary)


class LandmarkTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.manifest = {**MANIFEST}
        self.light, self.detailed = Model(2), Model(200)

    def check(self, **files):
        files = {"manifest.json": json.dumps(self.manifest).encode(), "lod0.glb": self.light.pack(),
                 "lod1.glb": self.detailed.pack(), **files}
        for name, data in files.items():
            (self.folder / name).write_bytes(data)
        return list(validate_landmark.check(self.folder))

    def expect(self, *texts, kind="ERROR", results=None):
        """Exige esos mensajes y ninguno más, para que una falsa alarma también falle."""
        results = self.check() if results is None else results
        found = [text for label, text in results if label == kind]
        self.assertEqual(len(texts), len(found), results)
        for expected, text in zip(texts, found):
            self.assertIn(expected, text)

    def test_good_pair(self):
        results = self.check()
        self.assertEqual(["DATOS", "DATOS"], [kind for kind, _ in results], results)
        self.assertIn("Triángulos: 2. Llamadas de dibujo: 1. Materiales: 1. Texturas: ninguna.", results[0][1])

    def test_missing_files(self):
        self.expect("manifest.json: falta", "lod0.glb: falta", "lod1.glb: falta",
                    results=list(validate_landmark.check(self.folder)))

    def test_manifest_rules(self):
        for change, text in (
                ({"height_m": 0}, "height_m 0 debe ser mayor que 0"), ({"extra": 1}, "sobra extra"),
                ({"height_m": "10"}, 'height_m "10" debe ser un número'), ({"up": "Z"}, 'up "Z" debe ser "Y"'),
                ({"license": "GPL"}, 'license "GPL" debe ser uno de'), ({"center": [-99]}, "debe tener al menos 2"),
                ({"center": [-3.7, 40.4]}, "center/0 -3.7 no puede ser mayor que -86"),
                ({"panels": {"01": "piedra"}}, 'panels "01" debe tener la forma')):
            with self.subTest(text):
                self.manifest = {**MANIFEST, **change}
                self.expect(text)
        del self.manifest["author"], self.manifest["panels"]
        self.expect("falta author, panels")

    def test_manifest_json(self):
        for data, text in ((b'{"a": 1,\n"b" 2}', "línea 2, columna 5"), (b'{"a": 1, "a": 2}', "repite la clave a"),
                           (b'{"a": NaN}', "número no válido: NaN"), (b'{"a": 1e999}', "número no válido: 1e999"),
                           (b"\xff", "no se puede leer"), (b"[" * 100_000, "no se puede leer"),
                           (b"[]", "[] debe ser un objeto")):
            with self.subTest(text):
                self.expect(text, results=self.check(**{"manifest.json": data}))

    def test_weight(self):
        self.light.add(bytes(300_000))
        self.detailed.add(bytes(300_000))
        self.expect("lod0.glb: pesa 30")
        # Con los niveles al revés, el arreglo es intercambiarlos y no comprimir
        self.light, self.detailed = self.detailed, Model(2)
        self.expect("los niveles están al revés")

    def test_order(self):
        self.light, self.detailed = self.detailed, self.light
        self.expect("los niveles están al revés")
        self.light, self.detailed = self.detailed, Model(2)
        self.expect("lod0.glb debe ser el más ligero")

    def test_attributes(self):
        del self.light.primitive["attributes"]["NORMAL"], self.detailed.primitive["attributes"]["_PANEL"]
        self.expect("lod0.glb: falta NORMAL en 1 de 1", "lod1.glb: falta _PANEL en 1 de 1")

    def test_panel_format(self):
        for change in ({"componentType": 5120}, {"normalized": True}, {"componentType": 5126}, {"componentType": 5125}):
            with self.subTest(change):
                self.light = Model(2)
                self.light.panel.update(change, bufferView=self.light.add(bytes(24)))
                self.expect("lod0.glb: _PANEL no es un entero sin signo de 8 o 16 bits")

    def test_unknown_panels(self):
        self.light = Model(2, panels=(3, 7))
        # El segundo nivel usa dos bytes por valor, intercalados con relleno
        view = self.detailed.add(struct.pack("<HHHH", 3, 9, 259, 9) * 300, byteStride=4)
        self.detailed.panel.update(componentType=5123, bufferView=view)
        self.expect("no están en panels: 7.", "no están en panels: 259.")

    def test_packed_panels(self):
        # Seis vértices con los paneles 0 y 7, comprimidos con meshoptimizer
        packed = b64decode("oAIO3t4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")
        for name, data, change, kind, text in (
                ("EXT_meshopt_compression", packed, {}, "ERROR", "no están en panels: 7."),
                ("KHR_meshopt_compression", packed, {}, "ERROR", "no están en panels: 7."),
                ("EXT_meshopt_compression", packed[:20], {}, "ERROR", "sus datos comprimidos están dañados"),
                ("EXT_meshopt_compression", packed, {"count": 10 ** 12}, "ERROR", "no miden lo que dicen"),
                # Un filtro y la versión siguiente del formato, que aquí no se leen
                ("EXT_meshopt_compression", packed, {"filter": "EXPONENTIAL"}, "AVISO", "no se pudieron leer"),
                ("KHR_meshopt_compression", b"\xa1" + packed[1:], {}, "AVISO", "no se pudieron leer")):
            with self.subTest(name=name, start=data[0], size=len(data), change=change):
                self.light = Model(2)
                source = self.light.gltf["bufferViews"][self.light.add(data)]
                source = {**source, "byteStride": 4, "count": 6, "mode": "ATTRIBUTES", **change}
                self.light.gltf["bufferViews"][2] = {
                    "buffer": 1, "byteLength": 24, "byteStride": 4, "extensions": {name: source}}
                results = self.check()
                self.assertEqual([kind], [label for label, _ in results if label != "DATOS"], results)
                self.expect(text, kind=kind, results=results)

    def test_unreadable_surface(self):
        view = self.light.gltf["bufferViews"][0]
        source = {**view, "byteStride": 12, "count": 6, "mode": "ATTRIBUTES", "filter": "EXPONENTIAL"}
        view.update(buffer=1, extensions={"EXT_meshopt_compression": source})
        self.expect("lod0.glb: no se revisó el parpadeo", kind="AVISO")

    def test_flicker(self):
        cream, red, white = (1, 0.9, 0.7), (0.6, 0.1, 0.1), (1, 1, 1)
        wall, base = ("muro", cream, 2), ("guardapolvo", red, 2, 0, 2)
        hidden = [("muro", cream, 2, 1, 9, 4), ("guardapolvo", red, 2, 1, 2, 4), ("muro", cream, 2.1)]
        shaded = "casa", white, 2, 0, 10, 5, ((51, 51, 51), (255, 255, 255))
        for walls, scale, warnings in (
                ([wall, base], 1, [
                    "con los materiales guardapolvo y muro."]),
                # Casi del mismo color, o separadas 2 cm
                ([wall, ("guardapolvo", (1, 0.91, 0.72), 2, 0, 2)], 1, []),
                ([wall, ("guardapolvo", red, 2.02, 0, 2)], 1, []),
                # Una franja más angosta que una celda
                ([wall, ("moldura", red, 2, 1, 1.05)], 1, ["con los materiales moldura y muro."]),
                # Un solo material y el color en los vértices. Con la misma sombra encima no se nota
                ([shaded, ("casa", white, 2, 0, 2, 5, ((200, 40, 40),) * 2)], 1, ["de color #929292 y #e56e6e."]),
                ([shaded, ("casa", white, 2, 0, 2, 5, ((51, 51, 51), (92, 92, 92)))], 1, []),
                # Otra pared las tapa, también cuando la escala refleja el modelo
                (hidden, 1, []), (hidden, -1, []),
                # El suelo las tapa
                ([("muro", cream, 2, -2, 0), ("guardapolvo", red, 2, -2, 0)], 1, [])):
            with self.subTest(walls=walls, scale=scale):
                self.light = Model(2, (-5, -2, -4))
                self.light.gltf["nodes"][0].update(scale=[1, 1, scale], translation=[0.4, 0, 0])
                for values in walls:
                    self.light.add_wall(*values)
                results = self.check()
                self.expect(results=results)
                self.expect(*warnings, kind="AVISO", results=results)

    def test_broken_positions(self):
        self.light.add_wall("muro", (1, 1, 1), float("inf"))
        self.expect("tiene vértices sin una posición válida")

    def test_height(self):
        self.manifest["height_m"] = 10.4
        self.expect()
        self.manifest["height_m"] = 12
        self.expect("lod0.glb: mide 10.00 m y height_m dice 12", "lod1.glb: mide 10.00 m y height_m dice 12")
        # En un edificio alto cuenta el 1 % y no el medio metro
        self.light, self.detailed = (Model(count, (-5, 0, -4), (5, 200, 4)) for count in (2, 200))
        self.manifest["height_m"] = 201.5
        self.expect()

    def test_base(self):
        for low, high, errors, warnings in (
                (3, 13, ["Baja el modelo 3.00 m"] * 2, []), (-5, 5, ["Sube el modelo 5.00 m"] * 2, []),
                (-1, 10, [], []), (-6, 10, [], ["llega 6.00 m por debajo"] * 2)):
            with self.subTest(low):
                self.light, self.detailed = (Model(n, (-5, low, -4), (5, high, 4)) for n in (2, 200))
                results = self.check()
                self.expect(*errors, results=results)
                self.expect(*warnings, kind="AVISO", results=results)
        self.light = Model(2)
        self.detailed = Model(200, (-5, 3, -4), (5, 13, 4))
        self.expect("lod1.glb: su base está en y = 3.00")

    def test_origin(self):
        self.light, self.detailed = (Model(count, (900, 0, -4), (910, 10, 4)) for count in (2, 200))
        results = self.check()
        self.expect(results=results)
        self.expect(*["su origen queda fuera del modelo, que en x va de 900.0 a 910.0 m"] * 2, kind="AVISO",
                    results=results)

    def test_levels_match(self):
        self.detailed = Model(200, (-5, 0, -4), (5, 11, 4))
        self.expect("lod1.glb: mide 11.00 m", "los niveles no miden lo mismo")
        self.light = Model(2, (-50, 0, -4), (50, 10, 4))
        for low, high, errors, warnings in (
                (-40, 60, ["lod1.glb está movido 10.00 m en x"], []), (-50, 53, [], []),
                (-50, 60, [], ["en x, lod0.glb mide 100.0 m y lod1.glb 110.0"]),
                (-56, 56, [], ["en x, lod0.glb mide 100.0 m y lod1.glb 112.0"]),
                # Una plaza de un lado y un alero más corto del otro no mueven el origen
                (-49, 60, [], ["en x, lod0.glb mide 100.0 m y lod1.glb 109.0"])):
            with self.subTest(low=low, high=high):
                self.detailed = Model(200, (low, 0, -4), (high, 10, 4))
                results = self.check()
                self.expect(*errors, results=results)
                self.expect(*warnings, kind="AVISO", results=results)

    def test_transforms(self):
        # Enteros normalizados con la altura en z, que un giro de 90 grados deja en y. Una pared en dos colores
        self.detailed = Model(200, (-5, 0, -2), (5, 10, 6))
        left, right, height = -32767, 32767, 32767
        corners = (left, 0), (left, height), (right, height), (left, 0), (right, height), (right, 0)
        data = struct.pack("<18h", *(value for x, z in corners for value in (x, 10922, z)))
        self.light.position.update(componentType=5122, normalized=True, min=[-32767, -32767, 0],
                                   max=[32767, 10922, 32767], bufferView=self.light.add(data))
        self.light.gltf["meshes"][0]["primitives"].append({**self.light.primitive, "material": 1})
        self.light.gltf["materials"].append({"name": "rojo", "pbrMetallicRoughness": {"baseColorFactor": [1, 0, 0, 1]}})
        half = 0.5 ** 0.5
        self.light.gltf["nodes"] = [
            {"children": [1], "matrix": [1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, 0, 6, 0, 1]},
            {"mesh": 0, "scale": [5, 6, 5], "rotation": [-half, 0, 0, half], "translation": [0, -3, 0]}]
        results = self.check()
        self.expect(results=results)
        self.expect("z = -2.0. Ahí hay dos superficies en el mismo plano, con los materiales rojo y sin nombre",
                    kind="AVISO", results=results)

    def test_report(self):
        self.light.primitive["mode"] = 5
        self.light.gltf["meshes"][0]["primitives"] *= 2
        self.light.gltf["nodes"].append({"mesh": 0})
        self.light.gltf["scenes"][0]["nodes"].append(1)
        self.light.gltf["images"] = [{"bufferView": self.light.add(data)} for data in (PNG, PNG, JPEG, b"RIFF")]
        self.light.gltf["extensionsUsed"] = ["KHR_mesh_quantization"]
        self.assertIn("Triángulos: 16. Llamadas de dibujo: 4. Materiales: 1. Texturas: 1 de otro formato, 1 de 128 x "
                      "64, 2 de 512 x 256 (1.4 MB en memoria). Extensiones: KHR_mesh_quantization.",
                      self.check()[0][1])

    def test_broken_files(self):
        good = self.light.pack()
        for data, text in [(good[:size], "está incompleto o dañado") for size in range(5, len(good), 7)] + [
                (b"", "no es glTF 2.0"), (bytes(5000), "no es glTF 2.0"), (b"glTF" * 50, "no es glTF 2.0"),
                (good.replace(b"glTF\2", b"glTF\1"), "no es glTF 2.0"), (good + b"\0", "está incompleto o dañado"),
                (good.replace(b'"asset"', b'"tessa"'), "falta asset"), (good.replace(b'"mesh"', b'"mesh:'), "línea 1"),
                (good.replace(b"BIN\0", b"NIB\0"), "le faltan datos binarios")]:
            with self.subTest(size=len(data), start=data[:20]):
                self.expect(text, results=self.check(**{"lod0.glb": data}))

    def test_broken_structure(self):
        for path, value, text in (
                ("buffers/0/uri", "datos.bin", "fuera de su bloque binario"),
                ("images", [{"uri": "a.png"}], "fuera de su bloque binario"),
                ("asset/version", "1.0", "asset/version"), ("nodes", 5, "nodes 5 debe ser una lista"),
                ("nodes/0", {"children": [0]}, "aparece más de una vez"), ("nodes/0", {}, "no tiene geometría"),
                ("nodes/0/scale", [1, "x", 1], "nodes/0/scale/1"), ("nodes/0/mesh", -1, "nodes/0/mesh"),
                ("nodes/0/mesh", 7, "usa partes que no existen"), ("scene", 3, "usa partes que no existen"),
                ("meshes/0/primitives/0/indices", 99, "usa partes que no existen"),
                ("accessors/0/min", [0], "le faltan min y max"),
                ("accessors/0/count", 5, "distinto número de vértices"),
                ("accessors/2/byteOffset", 9, "se sale de sus datos"),
                ("accessors/2/type", "VEC9", "accessors/2/type"),
                ("bufferViews/2/byteLength", 10 ** 9, "le faltan datos"), ("buffers", [], "usa partes que no existen"),
                ("buffers/0/byteLength", 10 ** 9, "le faltan datos"), ("buffers/1", {}, "falta byteLength"),
                ("bufferViews/2", {"buffer": 5, "byteLength": 24, "extensions": {"EXT_meshopt_compression": {
                    "buffer": 0, "byteLength": 9, "byteStride": 4, "count": 6, "mode": "ATTRIBUTES"}}},
                 "le faltan datos"),
                ("bufferViews/2/buffer", 1, "le faltan datos"), ("bufferViews/2/buffer", 5, "le faltan datos")):
            with self.subTest(path):
                self.light = Model(2)
                *parents, last = (int(key) if key.isdigit() else key for key in path.split("/"))
                target = self.light.gltf
                for key in parents:
                    target = target[key]
                target[last] = value
                self.expect(text)

    def test_deep_scene(self):
        self.light.gltf["nodes"] = [{"children": [i + 1], "scale": [1e9] * 3} for i in range(5000)] + [{"mesh": 0}]
        self.expect("no tiene geometría que se pueda medir")

    def test_exit_code(self):
        for change, code, text in (({}, 0, "1 de 1 monumentos sin errores"), ({"\x1b[2J\ud800": 1}, 1, "sobra ?[2J?.")):
            self.manifest.update(change)
            self.check()
            with redirect_stdout(StringIO()) as output:
                self.assertEqual(code, validate_landmark.main([str(self.folder), str(self.folder / "manifest.json")]))
            self.assertIn(text, output.getvalue())
        with self.assertRaises(SystemExit):
            validate_landmark.main([])


if __name__ == "__main__":
    unittest.main()
