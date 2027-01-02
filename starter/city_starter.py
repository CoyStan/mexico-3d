"""Prepara archivos locales sin descargar datos ni publicar fichas. Solo --town usa la red, para buscarlo."""
import argparse
import json
import os
import re
import shlex
import shutil
import sys
from pathlib import Path

from town import choose, plain

parser = argparse.ArgumentParser(description=__doc__)
needed = not any(arg.startswith("--town") for arg in sys.argv)
parser.add_argument("--town", help='Un pueblo, por su nombre o su clave del INEGI, p. ej. "Real de Catorce". '
                                   "Busca su --name, --bbox y --blocks, y agrega --look y --terrain")
parser.add_argument("--name", required=needed, help="Identificador, p. ej. san-luis-potosi")
parser.add_argument("--bbox", required=needed, help="oeste,sur,este,norte en WGS84")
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
town = {} if options.town is None else choose(options.town)
if town:
    options.name = options.name or "-".join(plain(town["name"]).split())
    options.bbox, options.blocks = options.bbox or town["bbox"], options.blocks or town["blocks"]
    options.look = options.terrain = True
name = options.name
if not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", name) or len(name) > 80:
    parser.error("Usa letras minúsculas sin acentos, números y guiones entre palabras")
if not re.fullmatch(r"-?\d+(?:\.\d+)?(,-?\d+(?:\.\d+)?){3}", options.bbox):
    parser.error("Se esperan cuatro coordenadas separadas por comas")
if options.blocks and not re.fullmatch(r"\d{5}(,\d{5})*", options.blocks):
    parser.error("Se esperan claves de municipio de cinco dígitos separadas por comas")
if options.look and not options.blocks and not town:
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
if town:
    place = f"{town['municipality']}, {town['state']}"
    draft.update(name=f"{town['name']} 3D", state=town["state"], kind="viewer", center=town["point"],
                 summary=f"Casas, calles, árboles y relieve de {town['name']}, {place}. Con datos abiertos.")
download = f"overturemaps download --bbox={options.bbox} -f geojsonseq --type=building -o buildings.geojsonseq"
steps, source, extra, outlines = [download], "buildings.geojsonseq", "", ""
script = {file: shlex.quote(os.path.relpath(root / "starter" / file, out))
          for file in ("blocks.py", "heights.py", "streets.py", "terrain.py", "trees.py")}
if options.blocks:
    keys = options.blocks.split(",")
    service = "https://gaia.inegi.org.mx/wscatgeo/v2/geo/mza"
    outlines = " ".join(f"manzanas-{key}.geojson" for key in keys)
    steps += [f"curl -fsS -o manzanas-{key}.geojson {service}/{key[:2]}/{key[2:]}" for key in keys]
    steps.append(f"python3 {script['blocks.py']} {source} con-manzana.geojsonseq {outlines}")
    source, extra = "con-manzana.geojsonseq", " -y cvegeo"
if options.look:
    steps.append(f"python3 {script['heights.py']} {source} con-altura.geojsonseq {outlines}".rstrip())
    source = "con-altura.geojsonseq"
    extra += " -y facade_color -y roof_color -y free_sides -y free_from -y facade_type"
    steps.append(f"python3 {script['streets.py']} --bbox={options.bbox} --buildings {source} "
                 f"--out calles.geojson {outlines}".rstrip())
    # Con el detalle de siempre, las franjas de un cruce salen chuecas. --force deja repetir el comando.
    steps.append(f"tippecanoe --force -o {name}-calles.pmtiles -l calles -y tipo -y piso -Z13 -z15 "
                 "--full-detail=14 --drop-densest-as-needed calles.geojson")
# Con todos los datos de Overture, las teselas densas pasan de 500 KB y tippecanoe quita edificios.
# Con --look no caben tantos datos en una tesela del zoom 13, y la página dibuja edificios desde el 14.
# Una casa en la orilla de dos teselas va completa en ambas, para que no se le corten las ventanas.
zooms = "-Z14 -z15 --no-clipping --force" if options.look else "-Z13 -z15"
if options.terrain and not options.look:
    zooms += " --force"
build = (f"tippecanoe -o {name}.pmtiles -l buildings -P {zooms} -y height -y num_floors{extra} "
         f"--drop-densest-as-needed --extend-zooms-if-still-dropping {source}")
config = dict(id=name, bbox=bbox, center=center, layer="buildings",
              tiles=f"{name}.pmtiles", download=download, build=build)
if town:
    # Con esto la página dice dónde está, y publish.py revisa si faltan casas.
    config["town"] = {name: value for name, value in town.items() if name not in ("bbox", "blocks")}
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
if town:
    publish = shlex.quote(os.path.relpath(root / "starter/publish.py", out))
    steps.append(f"python3 {publish} .")
files = {
    out / "config.json": json.dumps(config, indent=2) + "\n",
    out / "build.sh": "\n".join(["#!/bin/sh", "set -eu", 'cd "$(dirname "$0")"', *steps, ""]),
    out / "cities" / f"{name}.json": json.dumps(draft, indent=2, ensure_ascii=False) + "\n",
}
if options.blocks or options.look:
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
