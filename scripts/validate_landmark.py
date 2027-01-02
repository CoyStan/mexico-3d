"""Comprueba carpetas de monumentos con el estándar de spec/LANDMARK_SPEC.md."""
import json
import math
import struct
import sys
from collections import Counter
from itertools import islice, repeat
from pathlib import Path
from types import SimpleNamespace

from jsonschema import Draft202012Validator
from referencing import Registry, Resource

from flicker import find_flicker
from meshopt import UnknownVersion, read_attributes, read_triangles

SPEC = Path(__file__).resolve().parents[1] / "spec"
LOD0_BYTES = 300_000

# Tolerancias elegidas al medir 234 monumentos publicados
FLOATING = 0.1  # metros que la base puede quedar arriba de y = 0
BURIED = 2  # metros que puede bajar de y = 0 sin aviso
METERS = 0.5  # diferencia que se acepta en altura, anclaje y huella
HEIGHT_SHARE = 0.01  # o 1 % de la altura
SIDE_SHARE = 0.05  # o 5 % del lado de la huella
FLICKER_SHARE = 0.0005  # parte de lo visible que puede parpadear sin aviso

# Los archivos vienen de otras personas: estos topes evitan agotar la memoria
MAX_FILE = 50_000_000
MAX_JSON = 5_000_000
MAX_POINTS = 1_000_000  # vértices o triángulos

# Bytes de cada tipo de dato y divisor cuando viene normalizado
COMPONENTS = {5120: (1, 127), 5121: (1, 255), 5122: (2, 32767), 5123: (2, 65535), 5125: (4, 1), 5126: (4, 1)}
CODES = {5120: "b", 5121: "B", 5122: "h", 5123: "H", 5125: "I", 5126: "f"}
SIZES = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT2": 4, "MAT3": 9, "MAT4": 16}
IDENTITY = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0]
RULES = {
    "const": "debe ser", "enum": "debe ser uno de", "type": "debe ser", "pattern": "debe tener la forma",
    "minimum": "no puede ser menor que", "maximum": "no puede ser mayor que", "exclusiveMinimum": "debe ser mayor que",
    "minItems": "debe tener al menos", "maxItems": "debe tener como máximo", "minProperties": "debe tener al menos",
}
TYPES = {'"string"': "texto", '"number"': "un número", '"integer"': "un entero", '"boolean"': "true o false",
         '"array"': "una lista", '"object"': "un objeto"}


def load_schema(name):
    return json.loads((SPEC / name).read_text(encoding="utf-8"))


def record(required="", **properties):
    return {"type": "object", "required": required.split(), "properties": properties}


def array(items):
    return {"type": "array", "items": items}


def vector(size):
    return {**array({"type": "number", "minimum": -1e9, "maximum": 1e9}), "minItems": size, "maxItems": size}


MANIFEST = Draft202012Validator(load_schema("landmark.schema.json"), registry=Registry().with_resource(
    "city.schema.json", Resource.from_contents(load_schema("city.schema.json"))))
# La parte de glTF que se lee aquí. Así el resto del código puede confiar en los tipos
INDEX = {"type": "integer", "minimum": 0}
COUNT = {"type": "integer", "minimum": 1}
RANGE = {"buffer": INDEX, "byteOffset": INDEX, "byteLength": INDEX, "byteStride": COUNT}
MESHOPT = record("buffer byteLength byteStride count mode", **RANGE, count=COUNT, mode={"type": "string"},
                 filter={"type": "string"})
GLTF = Draft202012Validator(record(
    "asset scenes nodes meshes accessors bufferViews buffers",
    asset=record("version", version={"type": "string", "pattern": r"^2\.\d+$"}),
    scene=INDEX, scenes=array(record(nodes=array(INDEX))),
    nodes=array(record(children=array(INDEX), mesh=INDEX, matrix=vector(16),
                       translation=vector(3), rotation=vector(4), scale=vector(3))),
    meshes=array(record("primitives", primitives=array(record(
        "attributes", attributes={**record("POSITION"), "additionalProperties": INDEX},
        indices=INDEX, material=INDEX, mode={"type": "integer", "minimum": 0, "maximum": 6})))),
    accessors=array(record(
        "componentType count type", componentType={"enum": [*COMPONENTS]}, type={"enum": [*SIZES]}, count=COUNT,
        normalized={"type": "boolean"}, bufferView=INDEX, byteOffset=INDEX,
        min=array({"type": "number"}), max=array({"type": "number"}))),
    bufferViews=array(record("buffer byteLength", **RANGE, extensions=record(
        EXT_meshopt_compression=MESHOPT, KHR_meshopt_compression=MESHOPT))),
    buffers=array(record("byteLength", byteLength=COUNT)), images=array(record(bufferView=INDEX)),
    materials=array(record(
        name={"type": "string"}, doubleSided={"type": "boolean"}, emissiveFactor=vector(3),
        pbrMetallicRoughness=record(baseColorFactor=vector(4), baseColorTexture=record("index", index=INDEX)))),
    extensionsUsed=array({"type": "string"})))


def explain(error):
    if error.validator == "required":
        text = "falta " + ", ".join(sorted(set(error.validator_value) - set(error.instance)))
    elif error.validator == "additionalProperties":
        text = "sobra " + ", ".join(sorted(set(error.instance) - set(error.schema["properties"])))
    else:
        value, rule = (json.dumps(v, ensure_ascii=False) for v in (error.instance, error.validator_value))
        text = f"{value[:60]} {RULES.get(error.validator, 'no cumple ' + error.validator)} {TYPES.get(rule, rule)}"
    return f"{'/'.join(map(str, error.absolute_path))} {text}".strip()


def unique_keys(items):
    result = {}
    for key, value in items:
        if key in result:
            raise ValueError(f"su JSON repite la clave {key}.")
        result[key] = value
    return result


def number(text):
    # Rechaza NaN, infinitos y enteros sin fin. Un 36.0 cuenta como 36
    value = float(text)
    if not math.isfinite(value):
        raise ValueError(f"su JSON tiene un número no válido: {text[:20]}.")
    return int(value) if value.is_integer() else value


def read_file(path):
    if not path.is_file():
        raise ValueError("falta el archivo.")
    if path.stat().st_size > MAX_FILE:
        raise ValueError(f"pesa más de {MAX_FILE:,} bytes, el máximo que revisa este script.")
    return path.read_bytes()


def read_json(data, validator):
    if len(data) > MAX_JSON:
        raise ValueError(f"su JSON pesa más de {MAX_JSON:,} bytes, el máximo que revisa este script.")
    try:
        content = json.loads(data.decode("utf-8-sig"), object_pairs_hook=unique_keys,
                             parse_int=number, parse_float=number, parse_constant=number)
        problems = dict.fromkeys(map(explain, islice(validator.iter_errors(content), 50)))
    except json.JSONDecodeError as error:
        raise ValueError(f"su JSON no es válido. Revisa la línea {error.lineno}, columna {error.colno}.") from None
    except (UnicodeDecodeError, RecursionError):
        raise ValueError("su JSON no se puede leer. Guárdalo en UTF-8 y sin tantos niveles.") from None
    if problems:
        raise ValueError(f"no cumple su esquema: {'; '.join(problems)}.")
    return content


def packed(view):
    extensions = view.get("extensions", {})
    return extensions.get("EXT_meshopt_compression") or extensions.get("KHR_meshopt_compression")


def span(views, accessor):
    size = COMPONENTS[accessor["componentType"]][0] * SIZES[accessor["type"]]
    stride = views[accessor["bufferView"]].get("byteStride", size)
    start = accessor.get("byteOffset", 0)
    return start, start + stride * (accessor["count"] - 1) + size, stride


def read_glb(data):
    magic, version, total, size, kind = struct.unpack("<4s3I4s", data[:20].ljust(20, b"\0"))
    if magic != b"glTF" or version != 2:
        raise ValueError("no es glTF 2.0 binario. Expórtalo como .glb.")
    if total != len(data) or kind != b"JSON":
        raise ValueError("está incompleto o dañado. Vuelve a descargarlo o a exportarlo.")
    gltf = read_json(data[20:20 + size], GLTF)
    if (any("uri" in buffer for buffer in gltf["buffers"])
            or any("bufferView" not in image for image in gltf.get("images", []))):
        raise ValueError("tiene datos o texturas fuera de su bloque binario. Empaquétalos dentro del GLB.")
    length, kind = struct.unpack("<I4s", data[20 + size:28 + size].ljust(8, b"\0"))
    binary = memoryview(data)[28 + size:28 + size + length] if kind == b"BIN\0" else memoryview(b"")
    views, buffers = gltf["bufferViews"], gltf["buffers"]
    # Solo el primer buffer trae datos. Los demás son el hueco que deja Meshopt al comprimir
    lacking = buffers[0]["byteLength"] > len(binary)
    for view in views:
        source = packed(view) or view
        lacking |= (view["buffer"] >= len(buffers) or source["buffer"] > 0
                    or source.get("byteOffset", 0) + source["byteLength"] > buffers[0]["byteLength"])
    if lacking:
        raise ValueError("le faltan datos binarios. Vuelve a exportarlo.")
    for accessor in gltf["accessors"]:
        if "bufferView" in accessor and span(views, accessor)[1] > views[accessor["bufferView"]]["byteLength"]:
            raise ValueError("tiene un accesor que se sale de sus datos. Vuelve a exportarlo.")
    return gltf, binary


def unpack(source, data):
    stride, count, mode = source["byteStride"], source["count"], source["mode"]
    if source.get("filter", "NONE") != "NONE" or mode == "INDICES":
        return None
    if mode == "TRIANGLES":
        return struct.pack(f"<{count}{'H' if stride == 2 else 'I'}", *read_triangles(data, count))
    return read_attributes(data, count, stride)


def read_view(gltf, binary, index, done):
    # Los datos de una vista, ya sin comprimir. None si están en un formato que no se lee aquí
    if index not in done:
        view = gltf["bufferViews"][index]
        source = packed(view)
        data = binary[(source or view).get("byteOffset", 0):][:(source or view)["byteLength"]]
        if source:
            if source["byteStride"] * source["count"] != view["byteLength"]:
                raise ValueError("sus datos comprimidos no miden lo que dicen. Vuelve a comprimirlo.")
            if view["byteLength"] + sum(len(other) for other in done.values() if other) > MAX_FILE:
                raise ValueError(f"descomprimido pasa de {MAX_FILE:,} bytes, el máximo que revisa este script.")
            try:
                data = unpack(source, data)
            except UnknownVersion:
                data = None
            except (IndexError, ValueError, struct.error):
                raise ValueError("sus datos comprimidos están dañados. Vuelve a comprimirlo.") from None
        done[index] = data
    return done[index]


def read_values(gltf, binary, accessor, done):
    # Una tupla por vértice o por índice. None si no se puede leer
    if "bufferView" not in accessor or "sparse" in accessor:
        return None
    data = read_view(gltf, binary, accessor["bufferView"], done)
    if data is None:
        return None
    start, end, stride = span(gltf["bufferViews"], accessor)
    code, parts = CODES[accessor["componentType"]], SIZES[accessor["type"]]
    layout = f"<{parts}{code}"
    space = stride - struct.calcsize(layout)
    return struct.iter_unpack(f"{layout}{space}x", bytes(data[start:end]) + bytes(space))


def read_numbers(gltf, binary, accessor, done):
    # Lo mismo, con los enteros normalizados ya convertidos en fracciones
    values = read_values(gltf, binary, accessor, done)
    unit = COMPONENTS[accessor["componentType"]][1] if accessor.get("normalized") else 1
    return values and ([value / unit for value in row] for row in values)


def local_matrix(node):
    # Por columnas, como en glTF
    if "matrix" in node:
        return node["matrix"]
    x, y, z, w = node.get("rotation", (0, 0, 0, 1))
    turn = [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
            2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
            2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0]
    scale = node.get("scale", (1, 1, 1))
    return [value * scale[i // 4] for i, value in enumerate(turn)] + [*node.get("translation", (0, 0, 0)), 1]


def multiply(a, b):
    return [sum(a[k * 4 + row] * b[column + k] for k in range(4)) for column in (0, 4, 8, 12) for row in range(4)]


def transform_box(matrix, low, high):
    new_low, new_high = matrix[12:15], matrix[12:15]
    for row in range(3):
        for k in range(3):
            ends = matrix[k * 4 + row] * low[k], matrix[k * 4 + row] * high[k]
            new_low[row] += min(ends)
            new_high[row] += max(ends)
    return new_low, new_high


def image_size(data):
    if data[:8] == b"\x89PNG\r\n\x1a\n" and len(data) >= 24:
        return struct.unpack_from(">II", data, 16)
    # JPEG: el tamaño está en el primer marcador SOF
    position = 2 if data[:2] == b"\xff\xd8" else len(data)
    for _ in range(100):
        if position + 9 > len(data):
            break
        marker, length = struct.unpack_from(">HH", data, position)
        if 0xFFC0 <= marker <= 0xFFCF and marker not in (0xFFC4, 0xFFC8, 0xFFCC):
            return struct.unpack_from(">HH", data, position + 5)[::-1]
        position += 2 + length
    return 0, 0


def read_mesh(accessors, mesh, level):
    low, high, triangles = [math.inf] * 3, [-math.inf] * 3, 0
    for primitive in mesh["primitives"]:
        attributes = {name: accessors[index] for name, index in primitive["attributes"].items()}
        position, panel = attributes["POSITION"], attributes.get("_PANEL")
        if not len(position.get("min", [])) == len(position.get("max", [])) == 3:
            raise ValueError("a POSITION le faltan min y max. Vuelve a exportarlo.")
        if len({attribute["count"] for attribute in attributes.values()}) > 1:
            raise ValueError("tiene atributos con distinto número de vértices. Vuelve a exportarlo.")
        unit = COMPONENTS[position["componentType"]][1] if position.get("normalized") else 1
        low = [min(a, b / unit) for a, b in zip(low, position["min"])]
        high = [max(a, b / unit) for a, b in zip(high, position["max"])]
        count = (accessors[primitive["indices"]] if "indices" in primitive else position)["count"]
        mode = primitive.get("mode", 4)
        triangles += count // 3 if mode == 4 else max(count - 2, 0) if mode > 4 else 0
        level.primitives += 1
        if attributes.get("NORMAL", {}).get("type") != "VEC3":
            level.faults["falta NORMAL", "Exporta las normales."] += 1
        if not panel:
            level.faults["falta _PANEL",
                         "Agrégalo al exportar. Si lo perdiste con gltfpack, comprime con gltf-transform."] += 1
        elif panel["type"] == "SCALAR" and panel["componentType"] in (5121, 5123) and not panel.get("normalized"):
            level.accessors[primitive["attributes"]["_PANEL"]] = panel
        else:
            level.faults["_PANEL no es un entero sin signo de 8 o 16 bits y sin normalizar",
                         "Conviértelo a UNSIGNED_BYTE: Blender lo exporta como FLOAT."] += 1
    return low, high, triangles, len(mesh["primitives"])


def scene_meshes(gltf):
    seen = set()
    pending = [(index, IDENTITY) for index in gltf["scenes"][gltf.get("scene", 0)].get("nodes", [])]
    while pending:
        index, parent = pending.pop()
        if index in seen:
            raise ValueError(f"su nodo {index} aparece más de una vez en la escena. Vuelve a exportarlo.")
        seen.add(index)
        node = gltf["nodes"][index]
        matrix = multiply(parent, local_matrix(node))
        pending += [(child, matrix) for child in node.get("children", [])]
        if "mesh" in node:
            yield node["mesh"], matrix


def read_materials(gltf):
    # El último es el que usa glTF cuando falta el material
    materials = []
    for material in [*gltf.get("materials", []), {}]:
        surface = material.get("pbrMetallicRoughness", {})
        materials.append(SimpleNamespace(
            name=material.get("name", "sin nombre")[:40], both_sides=material.get("doubleSided", False),
            look=(surface.get("baseColorTexture", {}).get("index", -1), *material.get("emissiveFactor", (0, 0, 0))),
            color=surface.get("baseColorFactor", (1, 1, 1))[:3]))
    return materials


def read_surface(gltf, binary, materials, done):
    # Los triángulos de toda la escena, ya en su lugar, y el color de cada vértice. None si hay partes que no
    # se leen aquí
    points, triangles, colors, accessors = [], [], [], gltf["accessors"]
    for index, matrix in scene_meshes(gltf):
        a, b, c, _, d, e, f, _, g, h, i, _, x, y, z, _ = matrix
        # Una matriz que refleja voltea sus caras
        mirrored = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e) < 0
        for primitive in gltf["meshes"][index]["primitives"]:
            attributes, count = primitive["attributes"], accessors[primitive["attributes"]["POSITION"]]["count"]
            indices = accessors[primitive["indices"]] if "indices" in primitive else None
            size = indices["count"] if indices else count
            if (primitive.get("mode", 4) != 4 or len(points) + count > MAX_POINTS
                    or len(triangles) + size // 3 > MAX_POINTS):
                return None
            if indices and (indices["type"] != "SCALAR" or indices["componentType"] not in (5121, 5123, 5125)):
                raise ValueError("tiene índices de triángulos inválidos. Vuelve a exportarlo.")
            corners = read_numbers(gltf, binary, accessors[attributes["POSITION"]], done)
            order = read_values(gltf, binary, indices, done) if indices else zip(range(count))
            tints = (read_numbers(gltf, binary, accessors[attributes["COLOR_0"]], done) if "COLOR_0" in attributes
                     else repeat((1, 1, 1), count))
            if None in (corners, order, tints):
                return None
            order = [len(points) + number for number, in order]
            if max(order) >= len(points) + count:
                raise ValueError("un triángulo usa un vértice que no existe. Vuelve a exportarlo.")
            one, two, three = order[::3], order[1::3], order[2::3]
            triangles += zip(one, *((three, two) if mirrored else (two, three)), repeat(primitive.get("material", -1)))
            points += [(a * u + d * v + g * w + x, b * u + e * v + h * w + y, c * u + f * v + i * w + z)
                       for u, v, w in corners]
            material = materials[primitive.get("material", -1)]
            colors += [(*material.look, *(base * value for base, value in zip(material.color, tint)))
                       for tint in tints]
    if not all(math.isfinite(value) for point in points for value in point):
        raise ValueError("tiene vértices sin una posición válida. Vuelve a exportarlo.")
    return points, triangles, colors


def read_level(path):
    data = read_file(path)
    gltf, binary = read_glb(data)
    views = gltf["bufferViews"]
    level = SimpleNamespace(
        size=len(data), triangles=0, draws=0, primitives=0, faults=Counter(), accessors={}, panels=set(), unread=False,
        materials=len(gltf.get("materials", [])), textures=Counter(), flicker=None,
        extensions=sorted(set(gltf.get("extensionsUsed", []))))
    for image in gltf.get("images", []):
        view = views[image["bufferView"]]
        level.textures[image_size(binary[view.get("byteOffset", 0):][:view["byteLength"]])] += 1
    meshes = [read_mesh(gltf["accessors"], mesh, level) for mesh in gltf["meshes"]]

    boxes = []
    for index, matrix in scene_meshes(gltf):
        low, high, triangles, draws = meshes[index]
        level.triangles += triangles
        level.draws += draws
        boxes.append(transform_box(matrix, low, high))
    if not boxes or not all(math.isfinite(value) for low, high in boxes for value in low + high):
        raise ValueError("su escena no tiene geometría que se pueda medir. Vuelve a exportarlo.")
    level.low = [min(low[axis] for low, _ in boxes) for axis in range(3)]
    level.high = [max(high[axis] for _, high in boxes) for axis in range(3)]
    level.top = level.high[1]

    # Muchos accesores sobre los mismos datos harían eterna la lectura
    if sum(accessor["count"] for accessor in level.accessors.values()) > MAX_FILE:
        raise ValueError("repite demasiadas veces los datos de _PANEL. Vuelve a exportarlo.")
    done = {}
    for accessor in level.accessors.values():
        values = read_values(gltf, binary, accessor, done)
        level.unread |= values is None
        level.panels |= {value for value, in values or ()}
    materials = read_materials(gltf)
    surface = read_surface(gltf, binary, materials, done)
    level.surface_unread = surface is None
    if surface:
        level.flicker = find_flicker(*surface, materials)
    return level


def describe(level):
    textures = ", ".join(f"{count} de {f'{width} x {height}' if width else 'otro formato'}"
                         for (width, height), count in sorted(level.textures.items())) or "ninguna"
    # Cuatro bytes por pixel y un tercio más por los mipmaps
    memory = sum(width * height * count for (width, height), count in level.textures.items()) * 16 / 3 / 1e6
    return (f"{level.size:,} bytes. Triángulos: {level.triangles:,}. Llamadas de dibujo: {level.draws:,}. "
            f"Materiales: {level.materials:,}. "
            f"Texturas: {textures}{f' ({memory:,.1f} MB en memoria)' if memory else ''}. "
            f"Extensiones: {', '.join(level.extensions) or 'ninguna'}.")


def check_level(level, manifest):
    height = manifest["height_m"]
    margin = max(METERS, height * HEIGHT_SHARE)
    bottom, top = level.low[1], level.top
    # Bajar del suelo es un error solo si height_m se cuenta desde ahí. Si no, es un faldón
    if bottom > FLOATING or bottom < -FLOATING and abs(top - bottom - height) <= margin < abs(top - height):
        yield "ERROR", (f"su base está en y = {bottom:.2f}. {'Baja' if bottom > 0 else 'Sube'} el modelo "
                        f"{abs(bottom):.2f} m para dejarla en y = 0.")
        level.top -= bottom  # la altura ya no se vuelve a reportar por la misma causa
    elif bottom < -BURIED - 0.01:
        yield "AVISO", f"llega {-bottom:.2f} m por debajo de y = 0. Está bien si es un faldón para terreno inclinado."
    if abs(level.top - height) > margin:
        yield "ERROR", (f"mide {level.top:.2f} m y height_m dice {height:g}. Aplica las transformaciones y revisa la "
                        "escala, o corrige height_m.")
    for axis, name in ((0, "x"), (2, "z")):
        if not level.low[axis] <= 0 <= level.high[axis]:
            yield "AVISO", (f"su origen queda fuera del modelo, que en {name} va de {level.low[axis]:.1f} a "
                            f"{level.high[axis]:.1f} m. El estándar lo pide en el centro de la base.")
    unknown = sorted(value for value in level.panels if str(value) not in manifest["panels"])
    if unknown:
        yield "ERROR", (f"usa índices de _PANEL que no están en panels: {', '.join(map(str, unknown))}. "
                        "Agrégalos al manifiesto o corrígelos.")


def compare(light, detailed, swapped):
    sizes = (f"lod0.glb tiene {light.size:,} bytes y {light.triangles:,} triángulos; lod1.glb, {detailed.size:,} y "
             f"{detailed.triangles:,}.")
    if swapped:
        yield "ERROR", f"los niveles están al revés. {sizes} Intercambia sus nombres."
    elif light.size >= detailed.size or light.triangles >= detailed.triangles:
        yield "ERROR", f"lod0.glb debe ser el más ligero en bytes y en triángulos. {sizes}"
    if abs(light.top - detailed.top) > max(METERS, detailed.top * HEIGHT_SHARE):
        yield "ERROR", (f"los niveles no miden lo mismo: lod0.glb llega a {light.top:.2f} m y lod1.glb a "
                        f"{detailed.top:.2f}. Iguala su altura.")
    for axis, name in ((0, "x"), (2, "z")):
        near, far = sorted((detailed.low[axis] - light.low[axis], detailed.high[axis] - light.high[axis]), key=abs)
        sides = [level.high[axis] - level.low[axis] for level in (light, detailed)]
        # Si los dos bordes se mueven casi lo mismo hacia el mismo lado, cambió el origen y no la forma
        if abs(near) > METERS and near * far > 0 and abs(far) < 2 * abs(near):
            yield "ERROR", (f"lod1.glb está movido {near:.2f} m en {name} respecto a lod0.glb. Usa el mismo origen en "
                            "los dos.")
        elif abs(far) > max(METERS, SIDE_SHARE * max(sides)):
            yield "AVISO", (f"en {name}, lod0.glb mide {sides[0]:.1f} m y lod1.glb {sides[1]:.1f}. Confirma que solo "
                            "cambie lo que rodea al monumento.")


def check(folder):
    manifest, levels = None, {}
    for name in ("manifest.json", "lod0.glb", "lod1.glb"):
        try:
            if name == "manifest.json":
                manifest = read_json(read_file(folder / name), MANIFEST)
            else:
                levels[name] = read_level(folder / name)
        except IndexError:
            yield "ERROR", f"{name}: usa partes que no existen. Vuelve a exportarlo."
        except (OSError, ValueError) as error:
            yield "ERROR", f"{name}: {error}"
    for name, level in levels.items():
        yield "DATOS", f"{name}: {describe(level)}"
        for (problem, remedy), count in level.faults.items():
            yield "ERROR", f"{name}: {problem} en {count} de {level.primitives} primitivas. {remedy}"
        if level.unread:
            yield "AVISO", (f"{name}: no se pudieron leer los índices de _PANEL. Comprueba también una carpeta con los "
                            "GLB sin comprimir.")
        if level.surface_unread:
            yield "AVISO", (f"{name}: no se revisó el parpadeo por el formato o el tamaño de la geometría. "
                            "Prueba con triángulos sin comprimir o divide el modelo.")
        if level.flicker and level.flicker.share > FLICKER_SHARE:
            place = ", ".join(f"{axis} = {value:.1f}" for axis, value in zip("xyz", level.flicker.place))
            pair = (f"con los materiales {' y '.join(level.flicker.materials)}" if len(level.flicker.materials) > 1
                    else f"de color {' y '.join(level.flicker.colors)}")
            yield "AVISO", (f"{name}: el {100 * level.flicker.share:.1f} % de lo que se ve parpadea al mover el mapa, "
                            f"sobre todo en {place}. Ahí hay dos superficies en el mismo plano, {pair}. "
                            "Sepáralas 2 cm o quita la que no debe verse.")
        for kind, text in check_level(level, manifest) if manifest else ():
            yield kind, f"{name}: {text}"
    light, detailed = levels.get("lod0.glb"), levels.get("lod1.glb")
    swapped = light and detailed and light.size > detailed.size and light.triangles > detailed.triangles
    if light and light.size >= LOD0_BYTES and not swapped:
        yield "ERROR", (f"lod0.glb: pesa {light.size:,} bytes y debe pesar menos de {LOD0_BYTES:,}. Comprímelo o "
                        "quítale detalle.")
    if light and detailed:
        yield from compare(light, detailed, swapped)


def say(text):
    # Los textos vienen de otras personas: sin caracteres de control ni líneas sin fin
    print("".join(c if c.isprintable() else "?" for c in text[:500]) + (" [...]" if len(text) > 500 else ""))


def main(paths):
    # Con monumentos/* llegan también los archivos sueltos que haya entre las carpetas
    folders = [path for path in paths if not Path(path).is_file()]
    if not folders:
        sys.exit("Uso: python3 scripts/validate_landmark.py carpeta [más carpetas]")
    failed = 0
    for folder in folders:
        say(folder)
        results = list(check(Path(folder)))
        for kind, text in results:
            say(f"  {kind} {text}")
        failed += any(kind == "ERROR" for kind, _ in results)
    say(f"{len(folders) - failed} de {len(folders)} monumentos sin errores")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.stdout.reconfigure(errors="replace")
    sys.exit(main(sys.argv[1:]))
