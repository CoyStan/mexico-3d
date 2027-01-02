"""Junta en la carpeta `publicar` solo lo que abre quien visita tu ciudad, y dice cuánto pesa.

    python3 starter/publish.py work/real-de-catorce

En un pueblo hecho con --town lo llama build.sh, y además dice si faltan casas y cuántas alturas se midieron, y
escoge dónde abre el mapa. Puedes cambiar ese lugar en `opening`, dentro de config.json. No borra nada, así que
`publicar` puede ser tu repositorio.
"""
import html
import json
import math
import shutil
import sys
from collections import Counter
from pathlib import Path

import numpy as np
import shapely
from shapely.geometry import shape

# Lo que abre la página, además del relieve que diga config.json. Lo demás son descargas y pasos intermedios.
VISIT = ("index.html", "*.js", "*.pmtiles", "manzanas.json", "manzanas", "arboles")
# Lo que config.json guarda para hacer la ciudad. No le sirve a la página y trae rutas de tu computadora.
WORK = ("download", "build", "blocks")
# A cuántos metros del centro se busca la plaza o la iglesia, y cuántos metros cuadrados mide una plaza.
NEAR, SQUARE = 400, (300, 40_000)


def read(path):
    with open(path, encoding="utf-8") as lines:
        return [json.loads(line.lstrip("\x1e")) for line in lines]


def save(path, content):
    path.write_text(json.dumps(content, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def find_crowd(places):
    """En medio de donde hay más casas juntas, contadas en cuadros de 300 m."""
    column, row = np.floor((places - places.min(0)) / 100).astype(int).T + 1
    table = np.zeros((column.max() + 2, row.max() + 2), int)
    np.add.at(table, (column, row), 1)
    table = sum(np.roll(table, (x, y), (0, 1)) for x in (-1, 0, 1) for y in (-1, 0, 1))
    x, y = np.unravel_index(table.argmax(), table.shape)
    return places[(abs(column - x) <= 1) & (abs(row - y) <= 1)].mean(0)


def find_own(town, buildings):
    """Los edificios que están en sus manzanas. La clave de una manzana empieza con la de su pueblo."""
    return [one for one in buildings if (one["properties"].get("cvegeo") or "").startswith(town["key"])]


def find_opening(point, own, buildings, uses):
    """Dónde abre el mapa: en la plaza o la iglesia más cercana, o donde hay más casas si nadie las mapeó."""
    scale = np.array([111_320 * math.cos(math.radians(point[1])), 110_574])
    homes = np.array([shape(house["geometry"]).centroid.coords[0] for house in own or buildings]) * scale
    # El punto del INEGI casi siempre está junto a la plaza, pero a veces no hay casas cerca.
    middle = np.array(point) * scale
    around = homes[np.hypot(*(homes - middle).T) < NEAR]
    if len(around) < 10:
        if not own:
            print("  El INEGI ubica este pueblo donde casi no hay casas. Revisa que las del mapa sí sean las suyas.")
        around, middle = homes, find_crowd(homes)
    best = NEAR, *find_crowd(around), "donde hay más casas"
    for one in uses + buildings:
        about = one["properties"]
        ground = shapely.transform(shape(one["geometry"]), lambda points: points * scale)
        name = (about.get("names") or {}).get("primary")
        # Un jardín sin nombre puede ser el de una casa.
        kind = about.get("class")
        square = kind in ("plaza", "park") or name and kind in ("garden", "pedestrian")
        if about.get("subtype") == "religious" or square and SQUARE[0] < ground.area < SQUARE[1]:
            x, y = ground.centroid.coords[0]
            name = name or ("la plaza" if square else "la iglesia")
            best = min(best, (math.dist(middle, (x, y)), x, y, name))
    return [round(part, 6) for part in best[1:3] / scale], best[3]


def describe(town, own, where):
    """Compara lo que se encontró con el censo y dice de dónde salieron las alturas."""
    print(f"{town['name']}: {len(own):,} edificios {where}. "
          f"El censo de 2020 contó {town['dwellings']:,} viviendas habitadas.")
    if len(own) < town["dwellings"]:
        print("  Faltan casas. Si las dibujas en OpenStreetMap, llegarán con otra edición de Overture.")
    source = Counter(one["properties"]["height_source"] for one in own)
    mapped, guessed = source["mapeada"] + source["pisos"], source["supuesta"]
    print(f"  Alturas: {len(own) - mapped - guessed:,} medidas ({source['inegi']:,} con el INEGI y "
          f"{source['google']:,} con Google), {mapped:,} mapeadas y {guessed:,} supuestas de un piso.")


def main():
    city = Path(sys.argv[1])
    config = json.loads((city / "config.json").read_text(encoding="utf-8"))
    page = (city / "index.html").read_text(encoding="utf-8")
    if town := config.get("town"):
        buildings = read(city / "con-altura.geojsonseq")
        own = find_own(town, buildings)
        describe(town, *((own, "en sus manzanas") if "blocks" in config else (buildings, "en su rectángulo")))
        if "opening" not in config:
            uses = [use for path in (city / "descargas").glob("land_use*.geojsonseq") for use in read(path)]
            config["opening"], name = find_opening(town["point"], own, buildings, uses)
            save(city / "config.json", config)
            print(f"  El mapa abre en: {name}.")
        # Así el nombre se ve también al compartir el enlace.
        page = page.replace("<title>Ciudad 3D<", f"<title>{html.escape(town['name'])}, {town['state']}<")
        # La ficha ya puede llevar sus cifras. Una tesela de árboles trae 64 números y luego tres por árbol.
        trees = sum(path.stat().st_size // 2 - 64 for path in (city / "arboles").glob("*.bin")) // 3
        path = city / "cities" / f"{config['id']}.json"
        draft = json.loads(path.read_text(encoding="utf-8"))
        if not draft["stats"]:
            stats = {"edificios": f"{len(buildings):,}"} | ({"árboles": f"{trees:,}"} if trees else {})
            save(path, draft | {"center": config["opening"], "stats": stats})

    out = city / "publicar"
    out.mkdir(exist_ok=True)
    relief = {tile.split("/")[0] for tile in config.get("terrain", {}).get("tiles", ()) if "://" not in tile}
    for path in [path for name in (*VISIT, *relief) for path in city.glob(name)]:
        if path.is_dir():
            shutil.copytree(path, out / path.name, dirs_exist_ok=True)
        else:
            shutil.copyfile(path, out / path.name)
    (out / "index.html").write_text(page, encoding="utf-8")
    save(out / "config.json", {name: value for name, value in config.items() if name not in WORK})
    sizes = [path.stat().st_size for path in out.rglob("*") if path.is_file() and ".git" not in path.parts]
    print(f"Listo para publicar: {out.resolve()}, con {len(sizes)} archivos y {sum(sizes) / 1e6:.1f} MB")


main()
