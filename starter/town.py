"""Busca un pueblo por su nombre en el catálogo del INEGI. Lo usa city_starter.py con --town."""
import json
import math
import re
import sys
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from functools import cache
from http.client import HTTPException
from urllib.parse import quote

from elevation import fetch

CATALOG = "https://gaia.inegi.org.mx/wscatgeo/v2/"
# Los estados que casi nadie llama por su nombre oficial.
SHORT = {"05": "Coahuila", "15": "Estado de México", "16": "Michoacán", "30": "Veracruz"}
# En metros, lo que se agrega alrededor de las manzanas, para que el monte no se corte junto a las casas. Sin
# manzanas se cuenta desde el punto del INEGI, que a veces queda lejos de ellas.
AROUND, ALONE = 800, 1000
# Cuántos lugares se muestran cuando varios se llaman igual.
MOST = 12


@cache
def ask(path):
    """Las filas que contesta el catálogo. Cuando no encuentra nada, el INEGI manda un mensaje en su lugar."""
    try:
        answer = json.loads(fetch(CATALOG + quote(path)))
    except (OSError, HTTPException, ValueError) as problem:
        sys.exit(f"El catálogo del INEGI no contestó. Repite el comando en un rato. {problem}")
    return answer.get("datos") or answer.get("features") or []


def plain(text):
    """En minúsculas, sin acentos ni signos, para comparar nombres."""
    letters = unicodedata.normalize("NFD", text).encode("ascii", "ignore").decode().lower()
    return " ".join(re.findall("[a-z0-9]+", letters))


def pattern(text):
    """Con «alamos», el INEGI no encuentra Álamos. Pero acepta _ por cualquier letra y % por varias."""
    return "%".join(re.sub("[aeioun]", "_", word) for word in plain(text).split())


def count(text):
    """Donde nadie vive, o no se sabe cuántos, a veces viene un guion."""
    return int(text) if str(text).isdigit() else 0


def names(place):
    """«San Pedro de los Pozos (Mineral de Pozos)» tiene dos. «Mapimí [Granja]» no es el pueblo de Mapimí."""
    return [name.strip() for name in re.findall("[^()]+", place["nomgeo"])]


def state_name(state):
    return SHORT.get(state["cvegeo"], state["nomgeo"])


def inside(region):
    """Las claves de los estados y municipios con ese nombre. De un estado también vale la abreviatura."""
    places = ask("mgee/") + ask(f"mgem/buscar/{pattern(region)}")
    return tuple(one["cvegeo"] for one in places
                 if plain(region) in plain(f"{one['nomgeo']} {state_name(one)} {one.get('nom_abrev')}"))


def find(text):
    """Los lugares habitados que coinciden. Primero los que se llaman justo así, de más a menos gente."""
    name, *regions = text.split(",")
    words = set(plain(name).split())
    places = [place for place in ask(f"localidades/buscar/{pattern(name)}")
              if words <= set(plain(place["nomgeo"]).split()) and count(place["pob_total"])]
    for region in regions:
        places = [place for place in places if place["cvegeo"].startswith(inside(region))]
    exact = [plain(name) in map(plain, names(place)) for place in places]
    order = sorted(zip(exact, places), key=lambda one: (one[0], count(one[1]["pob_total"])), reverse=True)
    people = [count(place["pob_total"]) for _, place in order]
    # Si uno solo se llama así y además es el más grande, no hay duda.
    if order and sum(exact) == 1 and people[0] == max(people):
        return [order[0][1]]
    return [place for _, place in order]


def locate(place):
    """Su municipio y su estado."""
    key = place["cvegeo"]
    state = next(state for state in ask("mgee/") if state["cvegeo"] == key[:2])
    return ask(f"mgem/{key[:5]}")[0]["nomgeo"], state_name(state)


def rectangle(point, blocks):
    """El oeste, sur, este y norte de un pueblo, con algo de campo alrededor."""
    corners = [corner for block in blocks for part in block["geometry"]["coordinates"] for ring in part
               for corner in ring]
    lngs, lats = zip(*(corners or [point]))
    room = AROUND if blocks else ALONE
    lng, lat = room / 111_320 / math.cos(math.radians(point[1])), room / 110_574
    sides = min(lngs) - lng, min(lats) - lat, max(lngs) + lng, max(lats) + lat
    return ",".join(f"{side:.4f}" for side in sides)


def choose(text):
    """El pueblo que alguien pidió, por su nombre o su clave. Si hay duda, muestra las opciones y termina."""
    places = ask(f"localidades/{text}") if re.fullmatch(r"\d{9}", text) else find(text) if plain(text) else []
    if not places:
        sys.exit(f"El INEGI no conoce un lugar habitado que se llame «{text}». Los acentos no importan, pero "
                 "cada palabra va completa. También puedes dar su rectángulo con --name y --bbox.")
    with ThreadPoolExecutor(3) as pool:
        regions = list(pool.map(locate, places[:MOST]))
    if len(places) > 1:
        shown = f". Estos son los primeros {MOST}" if len(places) > MOST else ""
        print(f"{len(places):,} lugares se llaman así o parecido{shown}:\n\n  Clave      Población  Lugar")
        for place, region in zip(places, regions):
            people = count(place["pob_total"])
            print(f"  {place['cvegeo']}  {people:9,}  {place['nomgeo']}, en {', '.join(region)}")
        print(f"\nRepite el comando con la clave del tuyo: --town {places[0]['cvegeo']}")
        sys.exit("" if "," in text else
                 f'También puedes decir su municipio o su estado: --town "{text}, {regions[0][1]}"')
    place, (municipality, state) = places[0], regions[0]
    key = place["cvegeo"]
    point = [float(place["longitud"]), float(place["latitud"])]
    blocks = ask(f"geo/mza/{key[:2]}/{key[2:5]}/{key[5:]}")
    # De sus dos nombres queda el que alguien escribió.
    name = next((name for name in names(place) if plain(name) == plain(text.split(",")[0])), names(place)[0])
    name, people = re.sub(r"\s*\[.*?\]", "", name), count(place["pob_total"])
    dwellings = count(place["total_viviendas_habitadas"])
    print(f"{name}, en {municipality}, {state}. Censo de 2020: {people:,} personas, {dwellings:,} viviendas.")
    return dict(key=key, name=name, municipality=municipality, state=state, point=point, people=people,
                dwellings=dwellings, bbox=rectangle(point, blocks), blocks=key[:5] if blocks else None)
