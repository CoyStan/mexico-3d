"""Endereza la foto de una fachada y le dibuja encima una cuadrícula en metros, para leer ahí sus medidas.

    python3 starter/photo.py foto.jpg derecha.png --width 9.8 --left 640,1950 --right 2760,1890 \\
        --ground 1650,1960 --rectangle 812,1900 2540,1875 2510,640 840,700

Los puntos son pixeles de la foto, x,y desde arriba a la izquierda. Necesita la foto completa, como salió de
la cámara: si está recortada, las alturas salen mal. Revisa el resultado: las ventanas iguales tienen que
quedar iguales. La línea gruesa va cada metro y la delgada cada medio.
"""
import argparse
import math

import numpy as np
from PIL import Image, ImageDraw, ImageOps


def point(text):
    x, y = map(float, text.split(","))
    return np.array([x, y, 1])


parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
parser.add_argument("photo", metavar="foto")
parser.add_argument("out", metavar="resultado")
parser.add_argument("--width", type=float, required=True, metavar="METROS",
                    help="ancho de la fachada: `a` menos `de` en manzana.json")
for side, meaning in (("left", "un punto de su orilla izquierda"), ("right", "un punto de su orilla derecha"),
                      ("ground", "el pie de la puerta principal")):
    parser.add_argument(f"--{side}", type=point, required=True, metavar="X,Y", help=meaning)
parser.add_argument("--rectangle", type=point, nargs=4, required=True, metavar="X,Y",
                    help="cuatro esquinas de un rectángulo real del muro: abajo a la izquierda, abajo a la "
                         "derecha, arriba a la derecha y arriba a la izquierda. Mientras más ancho, mejor: "
                         "las orillas de la primera y la última ventana de un piso, por ejemplo. La banqueta "
                         "no sirve, porque las calles se inclinan")
options = parser.parse_args()

# Un celular guarda la foto acostada y anota cómo girarla.
photo = ImageOps.exif_transpose(Image.open(options.photo)).convert("RGB")
long_side = max(photo.size)
center = np.array([photo.width / 2, photo.height / 2, 0])
corners = [corner - center for corner in options.rectangle]
left, right, foot = options.left - center, options.right - center, options.ground - center


def homography(source, target):
    """La transformación que lleva cuatro puntos a otros cuatro."""
    rows, values = [], []
    for (x, y), (u, v) in zip(source, target):
        rows += [[x, y, 1, 0, 0, 0, -u * x, -u * y], [0, 0, 0, x, y, 1, -v * x, -v * y]]
        values += [u, v]
    return np.append(np.linalg.solve(np.array(rows), np.array(values)), 1).reshape(3, 3)


def move(matrix, place):
    x, y, depth = matrix @ place
    return np.array([x, y]) / depth


# Qué tan ancho es el rectángulo por cada metro de alto, según cómo se angosta al alejarse. Supone que el
# lente ve por el centro de la foto. El método es de Zhang y He, 2007:
# https://doi.org/10.1016/j.dsp.2006.05.006
a, b, c, d = corners
across = np.dot(np.cross(d, b), a) / np.dot(np.cross(c, b), a) * c - d
down = np.dot(np.cross(d, b), c) / np.dot(np.cross(a, b), c) * a - d
bend = across[2] * down[2]
lens = -(across[0] * down[0] + across[1] * down[1]) / bend if abs(bend) > 1e-9 else -1
# Una foto tomada casi de frente no dice nada del lente, y tampoco lo necesita.
frontal = not (.4 * long_side) ** 2 < lens < (6 * long_side) ** 2
if frontal:
    lens = long_side ** 2
size = [math.sqrt((side[0] ** 2 + side[1] ** 2) / lens + side[2] ** 2) for side in (across, down)]
ratio = size[0] / size[1]

# De la foto al plano del muro, en metros desde la orilla izquierda y el pie de la puerta.
flat = homography([corner[:2] for corner in corners], [(0, 0), (ratio, 0), (ratio, 1), (0, 1)])
start, end, floor = move(flat, left)[0], move(flat, right)[0], move(flat, foot)[1]
scale = options.width / (end - start)
wall = np.array([[scale, 0, -scale * start], [0, scale, -scale * floor], [0, 0, 1]]) @ flat

# Dibuja el muro de frente, hasta donde la foto lo alcanza a ver.
reach = min(move(wall, np.array([side[0], -center[1], 1]))[1] for side in (left, right))
top = min(40, math.ceil(max(reach, move(wall, d)[1] + 1)))
margin, below = .6, 1
pixels = min(110, 1400 / options.width)
width, height = int((options.width + 2 * margin) * pixels), int((top + below) * pixels)
to_wall = np.array([[1 / pixels, 0, -margin], [0, -1 / pixels, top], [0, 0, 1]])
to_photo = np.array([[1, 0, center[0]], [0, 1, center[1]], [0, 0, 1]]) @ np.linalg.inv(wall) @ to_wall
image = photo.transform((width, height), Image.PERSPECTIVE, (to_photo / to_photo[2, 2]).flatten()[:8],
                        Image.BICUBIC)
draw = ImageDraw.Draw(image, "RGBA")


def grid_line(half_metres, ends, label):
    whole = half_metres % 2 == 0
    draw.line(ends, fill=(255, 255, 0, 200 if whole else 70), width=2 if whole else 1)
    if whole:
        draw.rectangle([label[0] - 4, label[1] - 1, label[0] + 18, label[1] + 13], fill=(0, 0, 0, 190))
        draw.text(label, str(half_metres // 2), fill="yellow")


for i in range(int(2 * options.width) + 1):
    x = (margin + i / 2) * pixels
    grid_line(i, [(x, 0), (x, height)], (x - 4, height - 17))
for i in range(-2 * below, 2 * top):
    y = (top - i / 2) * pixels
    grid_line(i, [(0, y), (width, y)], (6, y - 6))
image.save(options.out)

# Dónde estaba la cámara, para corregir lo que sale del muro. El lente viene en los datos de la foto.
equivalent = Image.open(options.photo).getexif().get_ifd(34665).get(41989)
focal = math.sqrt(lens)
if equivalent:
    focal = float(equivalent) / 36 * long_side
elif frontal:
    focal = .75 * long_side
pose = np.diag([1 / focal, 1 / focal, 1]) @ np.linalg.inv(wall)
pose /= (np.linalg.norm(pose[:, 0]) + np.linalg.norm(pose[:, 1])) / 2 * (1 if pose[2, 2] > 0 else -1)
turned = np.column_stack([pose[:, 0], pose[:, 1], np.cross(pose[:, 0], pose[:, 1])])
x, y, away = -np.linalg.inv(turned) @ pose[:, 2]
away = abs(away)
print(f"La cámara estaba más o menos a {away:.1f} m del muro, enfrente de x = {x:.1f}, y = {y:.1f}.")
print("Lo que sale del muro se ve corrido, más lejos de ese punto. Si una pieza sale V metros, su lugar es")
print(f"  x = {x:.1f} + (x leída - {x:.1f}) * ({away:.1f} - V) / {away:.1f}")
print(f"  y = {y:.1f} + (y leída - {y:.1f}) * ({away:.1f} - V) / {away:.1f}")
print("Si está hundida, V es negativa. Para saber cuánto sale, mide una cara que se vea desde abajo:")
print(f"  V = {away:.1f} * (1 - (y junto al muro - {y:.1f}) / (y en su orilla de enfrente - {y:.1f}))")
if move(wall, b)[0] - move(wall, a)[0] < options.width / 2:
    print("Cuidado: el rectángulo cubre menos de la mitad de la fachada, y lejos de él las medidas fallan. "
          "Busca uno más ancho.")
