"""Anota en cada edificio la clave de su manzana. Lo llama build.sh cuando usas --blocks."""
import json
import sys
from itertools import islice
from pathlib import Path

# Viene con overturemaps
import shapely
from shapely.geometry import shape


def read_blocks(path):
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    # Si la clave no existe, el INEGI responde con un mensaje en lugar de manzanas.
    if "features" not in data:
        sys.exit(data.get("mensaje", f"{path} no trae manzanas"))
    return data["features"]


source, target, *files = sys.argv[1:]
blocks = [block for path in files for block in read_blocks(path)]
areas = shapely.STRtree([shape(block["geometry"]) for block in blocks])
total = tagged = 0
with open(source, encoding="utf-8") as lines, open(target, "w", encoding="utf-8") as output:
    # Por partes, para que una ciudad entera quepa en la memoria.
    while buildings := [json.loads(line.lstrip("\x1e")) for line in islice(lines, 50_000)]:
        points = shapely.point_on_surface([shape(building["geometry"]) for building in buildings])
        for building, block in areas.query(points, predicate="within").T.tolist():
            buildings[building]["properties"]["cvegeo"] = blocks[block]["properties"]["cvegeo"]
        output.writelines(json.dumps(building, ensure_ascii=False) + "\n" for building in buildings)
        total += len(buildings)
        tagged += sum("cvegeo" in building["properties"] for building in buildings)
print(f"{tagged:,} de {total:,} edificios quedaron con la clave de su manzana")
