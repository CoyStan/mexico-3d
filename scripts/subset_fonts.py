"""Recorta las fuentes del portal a los pesos que usa web/src/style.css.

Requiere `pip install fonttools brotli` y `npm --prefix web ci`. Solo hace falta
repetirlo si cambian los pesos o si un idioma nuevo usa otras letras en cursiva.
"""
from io import BytesIO
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

WEB = Path(__file__).resolve().parents[1] / "web"
# La cursiva solo aparece en unos rótulos: le bastan las letras de los idiomas del portal.
LETTERS = [chr(c) for c in range(0x20, 0x7F)] + list("ÁÉÍÓÚÜÑáéíóúüñÀÂÃÇÊÔÕàâãçêôõ·–’¿¡")
FONTS = {
    "manrope.woff2": ("manrope/files/manrope-latin-wght-normal", (550, 800), None),
    "serif.woff2": ("source-serif-4/files/source-serif-4-latin-wght-normal", (650, 700), None),
    "serif-italic.woff2": ("source-serif-4/files/source-serif-4-latin-wght-italic", (500, 650), LETTERS),
}

for target, (source, weights, letters) in FONTS.items():
    font = instancer.instantiateVariableFont(
        TTFont(WEB / f"node_modules/@fontsource-variable/{source}.woff2", recalcTimestamp=False), {"wght": weights})
    font["fvar"].instances = []
    # La licencia reserva el nombre "Source" para la versión original.
    if "source-serif" in source:
        for name_id, name in {1: "Mexico 3D Serif", 3: "Mexico 3D Serif", 4: "Mexico 3D Serif", 6: "Mexico3DSerif"}.items():
            font["name"].setName(name, name_id, 3, 1, 0x409)
    # Guardar y abrir otra vez: el recorte necesita las tablas ya reducidas.
    font.flavor = None
    whole = BytesIO()
    font.save(whole)
    font = TTFont(BytesIO(whole.getvalue()), recalcTimestamp=False)

    options = subset.Options(flavor="woff2", hinting=False, notdef_outline=True, name_IDs=[0, 1, 3, 4, 6],
                             layout_features=["calt", "ccmp", "kern", "liga", "locl", "mark", "mkmk"])
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=font.getBestCmap() if letters is None else map(ord, letters))
    subsetter.subset(font)
    font.flavor = "woff2"
    path = WEB / "src/fonts" / target
    path.parent.mkdir(exist_ok=True)
    font.save(path)
    print(f"{path.stat().st_size:6} bytes  {target}")
