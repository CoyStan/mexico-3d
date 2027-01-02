"""Prepara archivos locales sin descargar datos ni publicar fichas."""
import argparse
import json
import os
import re
import shlex
import shutil
import sys
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--name", required=True, help="Identificador, p. ej. san-luis-potosi")
parser.add_argument("--bbox", required=True, help="oeste,sur,este,norte en WGS84")
parser.add_argument("--out", type=Path, help="Directorio de trabajo (predeterminado: work/ID)")
parser.add_argument("--blocks", help="Opcional. Claves INEGI de tus municipios, p. ej. 12001 o 30193,30028")
parser.add_argument("--look", action="store_true",
                    help="Opcional. Alturas, colores y calles para un mapa con ventanas. Necesita --blocks")
parser.add_argument("--terrain", action="store_true", help="Opcional. Relieve, para ciudades con cerros")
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
if options.look and not options.blocks:
    parser.error("--look necesita las claves de tus municipios en --blocks")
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
script = {file: shlex.quote(os.path.relpath(root / "starter" / file, out))
          for file in ("blocks.py", "heights.py", "far.py", "streets.py", "terrain.py", "trees.py")}
if options.blocks:
    towns = options.blocks.split(",")
    service = "https://gaia.inegi.org.mx/wscatgeo/v2/geo/mza"
    outlines = " ".join(f"manzanas-{town}.geojson" for town in towns)
    steps += [f"curl -fsS -o manzanas-{town}.geojson {service}/{town[:2]}/{town[2:]}" for town in towns]
    steps.append(f"python3 {script['blocks.py']} {source} con-manzana.geojsonseq {outlines}")
    source, extra = "con-manzana.geojsonseq", " -y cvegeo"
if options.look:
    steps.append(f"python3 {script['heights.py']} {source} con-altura.geojsonseq {outlines}")
    source = "con-altura.geojsonseq"
    extra += " -y facade_color -y roof_color -y free_sides -y free_from -y facade_type"
    steps.append(f"python3 {script['streets.py']} --bbox={options.bbox} --buildings {source} "
                 f"--out calles.geojson {outlines}")
    # Con el detalle de siempre, las franjas de un cruce salen chuecas. --force deja repetir el comando.
    steps.append(f"tippecanoe --force -o {name}-calles.pmtiles -l calles -y tipo -y piso -Z13 -z15 "
                 "--full-detail=14 --drop-densest-as-needed calles.geojson")
houses = source
if options.look:
    # Las casas completas van en el zoom 16, y de lejos se ven las versiones ligeras de los zooms 13 a 15.
    houses = "con-lejos.geojsonseq"
    steps.append(f"python3 {script['far.py']} {source} {houses} --near 16")
# Con todos los datos de Overture, las teselas densas pasan de 500 KB y tippecanoe quita edificios.
# Una casa en la orilla de dos teselas va completa en ambas, para que no se le corten las ventanas.
# Con --buffer=1 no repite además las que solo están cerca. Con 11 bits, la precisión del zoom 16 es de unos 30 cm.
zooms = ("-Z13 -z16 --full-detail=11 --low-detail=11 --no-clipping --buffer=1 --force" if options.look
         else "-Z13 -z15")
if options.terrain and not options.look:
    zooms += " --force"
build = (f"tippecanoe -o {name}.pmtiles -l buildings -P {zooms} -y height -y num_floors{extra} "
         f"--drop-densest-as-needed --extend-zooms-if-still-dropping {houses}")
config = dict(id=name, bbox=bbox, center=center, layer="buildings",
              tiles=f"{name}.pmtiles", download=download, build=build)
if options.blocks:
    config["blocks"] = steps[1:]
if options.look:
    config["streets"] = f"{name}-calles.pmtiles"
    draft["data_sources"] += ["INEGI", "OpenStreetMap", "Google Open Buildings", "ESA WorldCover",
                              "Meta y World Resources Institute"]
steps.append(build)
if options.terrain:
    steps.append(f"python3 {script['terrain.py']} --bbox={options.bbox} --out relieve")
    # Se describe como una fuente raster-dem de MapLibre. Los zooms son los de terrain.py.
    config["terrain"] = {
        "tiles": ["relieve/{z}/{x}/{y}.webp"],
        "encoding": "terrarium",
        "tileSize": 256,
        "minzoom": 9,
        "maxzoom": 13,
        "attribution": 'Relieve: INEGI, <a href="https://mapterhorn.com/attribution">© Mapterhorn</a> y '
                       "Copernicus WorldDEM-30 © DLR e.V. 2010-2014 y © Airbus Defence and Space GmbH "
                       "2014-2018, provisto por COPERNICUS, la Unión Europea y la ESA",
    }
    draft["data_sources"] += ["Copernicus GLO-30"] if options.look else ["INEGI", "Copernicus GLO-30"]
if options.look:
    # Al final, porque la ciudad ya se puede abrir sin sus árboles.
    steps.append(f"python3 {script['trees.py']} --bbox={options.bbox} --buildings {source} "
                 "--streets calles.geojson --out arboles")
files = {
    out / "config.json": json.dumps(config, indent=2) + "\n",
    out / "build.sh": "\n".join(["#!/bin/sh", "set -eu", 'cd "$(dirname "$0")"', *steps, ""]),
    out / "cities" / f"{name}.json": json.dumps(draft, indent=2, ensure_ascii=False) + "\n",
}
if options.blocks:
    # La lista de manzanas con más detalle empieza vacía: todas están bien como cajas.
    files[out / "manzanas.json"] = "{}\n"
# Una página lista para abrir, con el código que dibuja la ciudad.
page = ({"index.html": "look.html"}
        | {file: file for file in ("look.js", "trees.js", "blocks.js", "block-look.js", "device.js")}
        if options.look else {})
for path in [*files, *(out / copy for copy in page)]:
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
for copy, source_file in page.items():
    print(out / copy)
    if not options.dry_run:
        shutil.copyfile(root / "starter" / source_file, out / copy)
if not options.dry_run:
    print(*steps, sep="\n")
    print("Completa la ficha con tus datos reales antes de enviarla.")
