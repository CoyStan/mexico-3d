"""Descarga los modelos de elevación de 5 m del INEGI. Lo usan heights.py y terrain.py."""
import json
import zipfile
from functools import cache
from http.client import HTTPException
from urllib.error import HTTPError
from urllib.request import Request, urlopen

INEGI = "https://www.inegi.org.mx"
SEARCH = "/app/api/productos/interna_v2/componente/mapas/lista/resultados/"


def fetch(address, question=None):
    """Lo que contesta una dirección. Si la conexión se atora 20 segundos, la corta y pregunta otra vez."""
    headers = {"User-Agent": "city-starter/1.0", "Content-Type": "application/json"}
    request = Request(address, question, headers)
    for attempt in range(1, 5):
        try:
            return urlopen(request, timeout=20).read()
        except (OSError, HTTPException) as problem:
            # Si el servidor dice que no existe, insistir no sirve.
            if attempt == 4 or isinstance(problem, HTTPError) and problem.code < 500:
                raise


def download(address, path):
    # Con otro nombre hasta terminar, por si algo se interrumpe.
    unfinished = path.with_suffix(".part")
    unfinished.write_bytes(fetch(address))
    unfinished.rename(path)


def sheet(lng, lat):
    """La clave de la hoja 1:10 000 del INEGI donde cae un punto, por ejemplo E14C57D2."""
    column, row = int((lng + 180) % 6 * 18), min(63, int((4 - lat % 4) * 16))
    million = "ABCDEFGHI"[int(lat // 4)] + str(int((lng + 180) // 6) + 1)
    quarter = "ABCD"[row // 32 * 2 + column // 54]
    fifty = f"{row % 32 // 4 + 1}{column % 54 // 6 + 1}"
    twenty = "ABCDEF"[row % 4 // 2 * 3 + column % 6 // 2]
    return f"{million}{quarter}{fifty}{twenty}{row % 2 * 2 + column % 2 + 1}"


@cache
def find_maps(key):
    question = json.dumps({"tema": "193", "clave": key, "tam": 60}).encode()
    return json.loads(fetch(INEGI + SEARCH, question))["list"]["mapas"]


def unpack(key, kind, downloads, folder):
    """Saca a una carpeta las piezas de un modelo, «superficie» o «terreno», en su última edición."""
    path = downloads / f"inegi-{kind}-{key}.zip"
    if not path.exists():
        editions = [(one["edicion"], file["url"]["valor"]) for one in find_maps(key)
                    if kind in one["titulo"].lower() and "5m" in one["titulo"]
                    for file in one["formatos"] if file["extension"] == "GRID"]
        if not editions:
            raise LookupError("el INEGI no tiene modelo de 5 m de esta hoja")
        download(INEGI + max(editions)[1], path)
    if not zipfile.is_zipfile(path):
        # A veces contesta con una página en lugar del archivo. Sin ella, la próxima vez se pide de nuevo.
        path.unlink()
        raise LookupError("el INEGI no mandó el archivo")
    folder.mkdir()
    with zipfile.ZipFile(path) as archive:
        for entry in archive.namelist():
            # Muchos traen diagonales de Windows, que GDAL no entiende.
            file = entry.replace("\\", "/").split("/")[-1].lower()
            if file.endswith(".adf"):
                (folder / file).write_bytes(archive.read(entry))
    return folder
