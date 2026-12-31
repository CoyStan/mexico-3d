"""Prepara archivos locales sin descargar datos ni publicar fichas."""
import argparse
import json
import os
import re
import shlex
import sys
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--name", required=True, help="Identificador, p. ej. san-luis-potosi")
parser.add_argument("--bbox", required=True, help="oeste,sur,este,norte en WGS84")
parser.add_argument("--out", type=Path, help="Directorio de trabajo (predeterminado: work/ID)")
parser.add_argument("--blocks", help="Opcional. Claves INEGI de tus municipios, p. ej. 12001 o 30193,30028")
parser.add_argument("--dry-run", action="store_true", help="Muestra los archivos sin escribirlos")
args = sys.argv[1:]
# argparse interpreta una lista que empieza con una longitud negativa como una opción.
if "--bbox" in args:
    i = args.index("--bbox")
    if len(args) > i + 1 and args[i + 1].startswith("-") and "," in args[i + 1]:
        args[i:i + 2] = ["--bbox=" + args[i + 1]]
options = parser.parse_args(args)
name = options.name
if not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", name) or len(name) > 80:
    parser.error("Usa letras minúsculas sin acentos, números y guiones entre palabras")
if not re.fullmatch(r"-?\d+(?:\.\d+)?(,-?\d+(?:\.\d+)?){3}", options.bbox):
    parser.error("Se esperan cuatro coordenadas separadas por comas")
if options.blocks and not re.fullmatch(r"\d{5}(,\d{5})*", options.blocks):
    parser.error("Se esperan claves de municipio de cinco dígitos separadas por comas")
west, south, east, north = bbox = list(map(float, options.bbox.split(",")))
if not (-119 <= west < east <= -86 and 14 <= south < north <= 33):
    parser.error("Revisa el orden y los límites de México")
root = Path(__file__).resolve().parents[1]
out = options.out or root / "work" / name
center = [round((west + east) / 2, 7), round((south + north) / 2, 7)]
draft = json.loads((root / "cities/_template.json").read_text(encoding="utf-8"))
draft.update(id=name, name=name.replace("-", " ").title(), center=center,
             engine="MapLibre", data_sources=["Overture Maps"])
download = f"overturemaps download --bbox={options.bbox} -f geojsonseq --type=building -o buildings.geojsonseq"
steps, source, extra = [download], "buildings.geojsonseq", ""
if options.blocks:
    towns = options.blocks.split(",")
    service = "https://gaia.inegi.org.mx/wscatgeo/v2/geo/mza"
    script = shlex.quote(os.path.relpath(root / "starter/blocks.py", out))
    outlines = " ".join(f"manzanas-{town}.geojson" for town in towns)
    steps += [f"curl -fsS -o manzanas-{town}.geojson {service}/{town[:2]}/{town[2:]}" for town in towns]
    steps.append(f"python3 {script} {source} con-manzana.geojsonseq {outlines}")
    source, extra = "con-manzana.geojsonseq", " -y cvegeo"
# Con todos los datos de Overture, las teselas densas pasan de 500 KB y tippecanoe quita edificios.
build = (f"tippecanoe -o {name}.pmtiles -l buildings -P -Z13 -z15 -y height -y num_floors{extra} "
         f"--drop-densest-as-needed --extend-zooms-if-still-dropping {source}")
config = dict(id=name, bbox=bbox, center=center, layer="buildings",
              tiles=f"{name}.pmtiles", download=download, build=build)
if options.blocks:
    config["blocks"] = steps[1:]
steps.append(build)
files = {
    out / "config.json": json.dumps(config, indent=2) + "\n",
    out / "build.sh": "\n".join(["#!/bin/sh", "set -eu", 'cd "$(dirname "$0")"', *steps, ""]),
    out / "cities" / f"{name}.json": json.dumps(draft, indent=2, ensure_ascii=False) + "\n",
}
if options.blocks:
    # La lista de manzanas con más detalle empieza vacía: todas están bien como cajas.
    files[out / "manzanas.json"] = "{}\n"
for path in files:
    if path.exists() and not options.dry_run:
        parser.error(f"Ya existe {path}. Elige otro directorio con --out")
for path, content in files.items():
    print(path)
    if options.dry_run:
        print(content)
    else:
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("x", encoding="utf-8") as file:
            file.write(content)
if not options.dry_run:
    print(*steps, sep="\n")
    print("Completa la ficha con tus datos reales antes de enviarla.")
