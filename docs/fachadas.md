# Fachadas de verdad

[English version below](#real-fronts)

`block.py` arma una manzana con datos abiertos, pero inventa sus puertas y ventanas. Con una foto de frente, una casa puede quedar con las suyas, cada una en su lugar. Esta página sirve igual para una persona que para un agente.

Una computadora dibuja la fachada completa y un celular una más ligera, con la mitad de los barrotes. Un equipo lento o que ahorra batería se queda con la caja, que también toma la altura y los colores de la foto.

## De dónde sacar la foto

- **Tómala tú desde la banqueta de enfrente.** Es lo mejor: de frente, con las dos orillas de la casa, sin gente ni placas, y sin recortarla después.
- **[Wikimedia Commons](https://commons.wikimedia.org) y [KartaView](https://kartaview.org),** con su autor y su licencia. Casi todas son CC BY-SA, y el [estándar de monumentos](../spec/LANDMARK_SPEC.md) solo menciona MIT, CC BY y CC0. Pregunta en el repositorio de tu ciudad antes de publicar.
- **Google Street View no.** Sus [reglas](https://about.google/brand-resource-center/products-and-services/geo-guidelines/) prohíben calcar de sus imágenes, también sin fines de lucro. Si una foto de otro sitio trae su marca de agua, tampoco.
- **Una imagen hecha con IA tampoco.** No demuestra cómo es una casa.

## Paso a paso

1. **Busca la casa.** Arma la manzana [con un comando](../starter/README.md#8-arma-una-manzana-con-un-comando-opcional) y abre `manzanas/<clave>/plano.svg`. En negro está el número de cada casa y en rojo el de sus lados a la calle. En `manzana.json`, las casas están en `edificios`, con su número en `casa`. La tuya tiene en `frentes` una entrada con ese `lado` y `"calle": true`, y su ancho es `a` menos `de`. Si la fachada de verdad ocupa varias entradas, júntalas en una.
2. **Endereza la foto.** `photo.py` la pone de frente y le dibuja encima una cuadrícula en metros. Con `--help` explica qué puntos pide.

   ```sh
   python3 -m pip install pillow
   python3 starter/photo.py foto.jpg derecha.png --width 9 --left 640,1950 --right 2760,1890 \
       --ground 1650,1960 --rectangle 812,1900 2540,1875 2510,640 840,700
   ```

   Las ventanas iguales tienen que salir iguales, y una puerta mide de 2 a 2.7 m. Si no, escoge otros puntos.
3. **Escribe lo que ves.** Cambia esa entrada completa por una como esta:

   ```json
   {"calle": true, "lado": 2, "de": 0, "a": 9, "alto": 6.8, "muro": "#e3b04b",
     "fuente": "https://commons.wikimedia.org/wiki/File:...", "foto": "Nombre, CC BY-SA 4.0",
     "partes": [
       {"tipo": "banda", "alto": 0.9, "color": "#8c2f25"},
       {"tipo": "puerta", "x": 0.7, "ancho": 1.2, "alto": 2.5, "arco": 0.6, "marco": true},
       {"tipo": "ventana", "x": 2.9, "y": 1, "ancho": 1.1, "alto": 1.5, "cuadros": [1, 3], "reja": true},
       {"tipo": "cortina", "x": 5.2, "ancho": 3, "alto": 2.5},
       {"tipo": "letrero", "x": 5.2, "y": 2.8, "ancho": 3, "alto": 0.45, "texto": "ABARROTES",
         "letra": "#ffffff", "color": "#1f5fa8"},
       {"tipo": "puertaventana", "x": [0.8, 3.9, 7], "y": 3.8, "ancho": 1.1, "alto": 2.2, "balcon": true},
       {"tipo": "cornisa"}
     ]}
   ```

   `alto` va del pie de la puerta hasta donde termina el muro: arriba del pretil, o debajo de las tejas si lleva alero. Si la foto no lo alcanza a ver, no lo pongas. `fuente` y `foto` pasan a los créditos del modelo. Con una foto tuya, `fuente` es `"foto propia"`. Corrige también en la casa `pisos`, `muro` y `azotea`, porque de ahí salen sus otros lados y su caja, y quita `tinacos` y `cuarto` si no los hay.
4. **Arma otra vez la manzana y compara.** Tu fachada se conserva y lo demás se hace de nuevo:

   ```sh
   python3 starter/block.py work/acapulco 1200100012844022
   node starter/preview.mjs work/acapulco/manzanas/1200100012844022 5 0 fachada.png
   ```

   La segunda línea usa tu Chrome y dibuja la casa 5, lado 0. Arriba va de frente, con la misma cuadrícula y la misma escala que la foto enderezada, y abajo como se ve desde la otra banqueta. Al sol, un muro tiene justo el color que escribiste.
5. **Cuando quede,** corre otra vez el `build.sh` de tu ciudad. Tarda un par de minutos, y la caja toma la altura, los pisos y los colores.

## Las piezas

Todo va en metros. `x` se mide desde la orilla izquierda vista desde la calle, y `y` desde el pie de la puerta principal, que es la primera `puerta` o `porton` de la lista. Si no hay, desde la banqueta a la mitad de la fachada. Marcan la esquina de abajo a la izquierda de la pieza, sin su marco. Una lista en `x` la repite, y donde la calle baja, `y` puede ser negativa. `vuelo` es cuánto sale algo del muro. Entre paréntesis está lo que vale un campo si no lo pones. Si falta alguno que haga falta, o lo escribes mal, el error lo dice.

**Huecos:** `puerta`, `porton`, `ventana`, `puertaventana` con tablero abajo, `cortina` metálica y `nicho`, que queda abierto como una terraza. Llevan `x`, `y` (0), `ancho`, `alto` y lo que haga falta:

| Campo | Qué es |
| --- | --- |
| `color` | De la madera o el metal. En un `nicho`, de su interior |
| `arco` | Cuánto mide la curva, ya contada en `alto`. La mitad de `ancho` es medio punto, y `"circulo"` un hueco redondo |
| `hundido` (0.18) | Qué tan adentro del muro queda |
| `hojas`, `cuadros`, `paneles` | Cuántas hojas, y en cada una `[columnas, filas]` de vidrios o de tableros |
| `vidrio_desde`, `montante` | A qué altura empieza el vidrio, y cuánto mide el vidrio fijo de arriba |
| `vidrio`, `material` | Color del vidrio, y `madera` o `metal` |
| `marco` | `ancho` (0.15), `vuelo` (0.04), `color` y `piezas`, el largo de cada piedra |
| `reja` | `vuelo` (0.12, o 0 si va al ras), `orilla`, cuánto rebasa el hueco por cada lado (0.05), `paso` entre barrotes (0.12), `travesanos`, las alturas de sus barras horizontales (una cada 60 cm), `color` y `adorno`: `recto`, `rizos` o `rombos` |
| `balcon` | Va centrado, con la losa debajo del hueco: `vuelo` (0.4, o 0 si es solo el barandal), `ancho`, `alto` del barandal (0.95), `grueso` de la losa (0.12) y su color, `losa`, más `paso`, `color` y `adorno` |

`marco`, `reja` y `balcon` también aceptan `true` o solo un color.

**Sobre el muro:**

| Pieza | Campos |
| --- | --- |
| `banda` | Pintura, como un guardapolvo o un marco que no mide igual por todos lados: `alto`, `color`, `x` (0), `y` (0), `ancho` (todo). Los huecos la recortan |
| `cornisa` | `alto` (0.3), `vuelo` (0.2), `color`, `x` (0), `ancho` (todo). Sin `y` remata el muro |
| `alero` de tejas | `vuelo` (0.6), `fondo` hacia atrás (1.2), `pendiente` (0.35), `canes`, la separación de sus vigas, `teja`, el ancho de cada una (0.19), `color`, y `madera`, su color, `x` (0), `ancho` (todo). `y` es donde toca el muro, y sin ella va hasta arriba |
| `balcon` corrido | `x`, `y`, `ancho` y lo de arriba |
| `reja` suelta | `x`, `y`, `ancho`, `alto` y lo de arriba. Para la que no rebasa igual por todos lados |
| `letrero` | `x`, `y`, `ancho`, `alto`, `texto` con `\n` entre renglones, `letra`, que es su color, y `color` del fondo. Sin fondo queda pintado en el muro |
| `farol` | `x` de su centro, `y`, `alto` (0.42), `vuelo` (0.3), `luz`, que es su color, y `colgado`: `true` si cuelga de arriba |
| `caja` | `x`, `y`, `ancho`, `alto`, `vuelo`, `color`, `material`. Para repisas, losas y pilastras |
| `cilindro` | `x`, `y` del centro de su base, `radio`, `largo`, `eje`: `"y"` hacia arriba, `"x"` a lo largo o `"z"` hacia la calle (`"y"`), `punta`, el radio final, `color`, `material` |
| `poligono` | `puntos` `[x, y]` con `vuelo`, o `[x, y, z]` para una lámina como un toldo, `color`, `material` |

`material` es `muro` si no dices otra cosa, `piedra`, `madera`, `metal`, `vidrio`, `tela` o `teja`. Las piezas sobre el muro, salvo `banda`, aceptan `z`, que las separa del muro o las mete en un nicho si es negativa, y `solo`: con `"lod1"` salen nada más en computadoras y con `"lod0"` en celulares.

**Casos especiales:**

- **Un portal** es un `nicho` ancho hasta los capiteles y, encima, un `nicho` con `arco` por cada claro, todos igual de hondos. Las columnas son `cilindro` con `z` negativa. Si sigue en la casa de al lado, `abierto` (`izquierda`, `derecha` o `ambos`) le quita esa pared.
- **Una fachada sobre dos huellas** se parte donde la parte el mapa. Cada casa lleva la suya, con `x` desde 0 y `alto` desde su propia puerta.
- **Lo que da vuelta a la esquina** lleva `x` negativa, o más `ancho`, tanto como su `vuelo`.
- **Un piso metido o dos alturas.** Recorta la `planta` de la casa y agrega otra para lo que falta, con los mismos campos, un `id` nuevo y `"parte_de"` con el `id` de la primera. `planta` va en metros al este y al norte del `centro`, contra el reloj.

## Lo que más falla

- **La orilla lejana** de una foto tomada de lado. Ahí los huecos salen corridos de 15 a 45 cm. Lee en la cuadrícula las dos orillas de cada uno.
- **La planta baja.** Si las ventanas de arriba no quedan a nivel, las puertas salen hasta un metro fuera. Endereza otra vez, con marcos y dinteles como rectángulo.
- **Lo que sale o se hunde.** Balcones, toldos y huecos suelen quedar con la mitad de su fondo, y en la cuadrícula se ven corridos. `photo.py` dice cómo corregirlo.
- **Dos piezas en el mismo plano** parpadean. Sepáralas al menos 1 cm, con `z` o con `vuelo`. En una imagen fija no se nota, así que `block.py` te dice cuáles son.
- **Vidrios y barrotes.** Cuéntalos en la foto ampliada.
- **Los colores.** Mídelos en la foto. De un muro pintado toma el cuarto más claro y no el promedio. De madera, tela, tejas y metal toma el de en medio, porque lo más claro es reflejo.
- **Lo que no es de la casa** se queda fuera: vecinos, coches, cables, gente y adornos de temporada. Donde la foto no ve, deja el muro liso.
- **El peso.** `lod0.glb` lleva toda la manzana y tiene que pesar menos de 300 KB. Si `block.py` avisa, ponles `"solo": "lod1"` a las piezas chicas.

## Si te ayuda un agente

Sirve cualquiera que vea imágenes. Dale esta página, la foto completa con su autor y licencia, la carpeta de la manzana, la casa y el lado. Pídele medidas a menos de 15 cm y que compare su dibujo con la foto.

- **Un modelo grande con esfuerzo medio** es buen punto de partida. Con el esfuerzo más alto escribió siete veces más y en nuestra prueba no salió mejor. Uno mediano costó la mitad y midió igual de bien, pero se pareció un poco menos. Uno chico no supo medir la foto.
- **Pide que otra sesión la revise** con la lista de arriba y corrija solo lo que esté mal, sobre todo si la foto es de lado. En seis fachadas de prueba encontró errores en todas, hasta una puerta a 2.9 m de su lugar.
- **Cuenta con unos 20 a 30 mil tokens escritos por fachada,** y casi lo mismo por su revisión. Varias en una sesión salen más baratas que una sesión por casa.

---

# Real fronts

`block.py` builds a block from open data, but makes up its doors and windows. With a straight-on photo, a house can have its own, each where it really is. This page works for a person as well as for an agent.

A computer draws the whole front, and a phone a lighter one with half the bars. A slow device, or one saving battery, keeps the box, which takes the photo's height and colors too.

## Where the photo may come from

- **Take it yourself from the sidewalk across the street.** That's best: straight on, both ends of the house, no people or number plates, and don't crop it afterwards.
- **[Wikimedia Commons](https://commons.wikimedia.org) and [KartaView](https://kartaview.org),** with author and license. Nearly all are CC BY-SA, and the [landmark standard](../spec/LANDMARK_SPEC.md) only mentions MIT, CC BY and CC0. Ask in your city's repository before you publish.
- **Not Google Street View.** Its [rules](https://about.google/brand-resource-center/products-and-services/geo-guidelines/) forbid tracing from its images, also for non-profits. The same goes for a photo elsewhere that carries its watermark.
- **Not a picture made with AI.** It doesn't show what a house looks like.

## Step by step

1. **Find the house.** Build the block [with one command](../starter/README.md#8-arma-una-manzana-con-un-comando-opcional) and open `manzanas/<key>/plano.svg`. The number of each house is in black, and the numbers of its street sides in red. In `manzana.json`, the houses are in `edificios`, with their number in `casa`. Yours has an entry in `frentes` with that `lado` and `"calle": true`, and its width is `a` minus `de`. If the real front covers several entries, merge them into one.
2. **Straighten the photo.** `photo.py` turns it to face you and draws a grid in meters over it. The command is in the Spanish steps above, and `--help` says which points it needs: `--rectangle` takes four corners of a real rectangle on the wall, as wide as you can find, starting at the bottom left and going counterclockwise. Windows that are alike have to come out alike, and a door is 2 to 2.7 m high. If not, pick other points.
3. **Write what you see.** Replace that whole entry with one like the example above. `alto` goes from the foot of the door to where the wall ends: the top of the parapet, or below the tiles if it has an eave. If the photo doesn't show it, leave it out. `fuente` and `foto` go into the model's credits. For a photo of your own, `fuente` is `"foto propia"`. Also correct `pisos` (floors), `muro` (wall color) and `azotea` (roof color) in the house, because its other sides and its box take them from there, and remove `tinacos` (water tanks) and `cuarto` (roof room) if there are none.
4. **Build the block again and compare,** with the two commands above. `block.py` keeps your front and makes the rest anew. `preview.mjs` uses your Chrome and draws house 5, side 0: at the top straight on, with the same grid and scale as the straightened photo, and below as seen from the other sidewalk. In the sun, a wall has exactly the color you wrote.
5. **When it's right,** run your city's `build.sh` again. It takes a couple of minutes, and the box gets the height, floors and colors.

## The parts

Everything is in meters. `x` runs from the left end seen from the street, and `y` from the foot of the main door, which is the first `puerta` or `porton` in the list. Without one, from the sidewalk at the middle of the front. They mark the lower left corner of the part, without its frame. A list in `x` repeats it, and where the street goes down, `y` can be negative. `vuelo` is how far something stands out from the wall. Usual values are in brackets. If one that's needed is missing or misspelled, the error says so.

**Openings:** `puerta` (door), `porton` (gate), `ventana` (window), `puertaventana` (glazed door), `cortina` (metal shutter) and `nicho` (left open, like a terrace). They take `x`, `y` (0), `ancho` (width), `alto` (height) and what else is needed:

| Field | What it is |
| --- | --- |
| `color` | Of the wood or metal. In a `nicho`, of its inside |
| `arco` | Height of the curve, already counted in `alto`. Half of `ancho` is a round arch, and `"circulo"` a round opening |
| `hundido` (0.18) | How deep it sits in the wall |
| `hojas`, `cuadros`, `paneles` | Number of leaves, and in each one `[columns, rows]` of panes or of panels |
| `vidrio_desde`, `montante` | Where the glass starts, and the height of the fixed pane on top |
| `vidrio`, `material` | Color of the glass, and `madera` (wood) or `metal` |
| `marco` (frame) | `ancho` (0.15), `vuelo` (0.04), `color`, and `piezas`, the length of each stone |
| `reja` (grille) | `vuelo` (0.12, or 0 if it's flush), `orilla`, how far it goes beyond the opening on each side (0.05), `paso` between bars (0.12), `travesanos`, the heights of its level bars (one every 60 cm), `color`, and `adorno`: `recto`, `rizos` (scrolls) or `rombos` (diamonds) |
| `balcon` | Centered, with its slab below the opening: `vuelo` (0.4, or 0 for a railing only), `ancho`, `alto` of the railing (0.95), `grueso`, the slab's thickness (0.12), and `losa`, its color, plus `paso`, `color` and `adorno` |

`marco`, `reja` and `balcon` also take `true` or just a color.

**On the wall:**

| Part | Fields |
| --- | --- |
| `banda` | Paint, such as a darker base or a frame that isn't the same on every side: `alto`, `color`, `x` (0), `y` (0), `ancho` (all). Openings cut through it |
| `cornisa` (cornice) | `alto` (0.3), `vuelo` (0.2), `color`, `x` (0), `ancho` (all). Without `y` it tops the wall |
| `alero` (tiled eave) | `vuelo` (0.6), `fondo`, how far it runs back (1.2), `pendiente`, its slope (0.35), `canes`, the distance between its beams, `teja`, the width of a tile (0.19), `color`, and `madera`, the color of its wood, `x` (0), `ancho` (all). `y` is where it meets the wall, and without it it goes on top |
| `balcon` (long balcony) | `x`, `y`, `ancho` and the fields above |
| `reja` (grille on its own) | `x`, `y`, `ancho`, `alto` and the fields above. For one that doesn't go beyond the opening by the same on every side |
| `letrero` (sign) | `x`, `y`, `ancho`, `alto`, `texto` with `\n` between lines, `letra`, the color of the letters, and `color` of the board. Without it, the text is painted on the wall |
| `farol` (lamp) | `x` of its center, `y`, `alto` (0.42), `vuelo` (0.3), `luz`, the color of its glass, and `colgado`: `true` if it hangs from above |
| `caja` (box) | `x`, `y`, `ancho`, `alto`, `vuelo`, `color`, `material`. For ledges, slabs and pilasters |
| `cilindro` | `x`, `y` of the center of its base, `radio`, `largo` (length), `eje` (axis): `"y"` up, `"x"` along the wall or `"z"` towards the street (`"y"`), `punta`, the radius at its end, `color`, `material` |
| `poligono` | `puntos` `[x, y]` with `vuelo`, or `[x, y, z]` for a sheet such as an awning, `color`, `material` |

`material` is `muro` unless you say otherwise, `piedra`, `madera`, `metal`, `vidrio`, `tela` or `teja` (wall, stone, wood, metal, glass, fabric, tile). On-wall parts except `banda` take `z`, which moves them away from the wall, or into a `nicho` if it's negative, and `solo`: `"lod1"` shows them on computers only and `"lod0"` on phones only.

**Special cases:**

- **An arcade** is a wide `nicho` up to the capitals and, above it, one `nicho` with an `arco` for each bay, all equally deep. The columns are `cilindro` with a negative `z`. If it goes on in the next house, `abierto` (`izquierda`, `derecha` or `ambos`: left, right or both) takes that wall away.
- **One front on two footprints** is split where the map splits it. Each house gets its own, with `x` from 0 and `alto` from its own door.
- **What goes round a corner** has a negative `x`, or more `ancho`, as far as its `vuelo`.
- **An upper floor set back, or two heights.** Cut the house's `planta` and add another house for the rest, with the same fields, a new `id`, and `"parte_de"` with the `id` of the first. `planta` is in meters east and north of `centro`, counterclockwise.

## What usually goes wrong

- **The far end** of a photo taken from the side. Openings there end up 15 to 45 cm off. Read both edges of each one on the grid.
- **The ground floor.** If the windows above aren't level, doors end up as much as a meter off. Straighten again, with frames and lintels as the rectangle.
- **What stands out or sits back.** Balconies, awnings and recesses tend to come out half as deep as they are, and they look shifted on the grid. `photo.py` says how to correct it.
- **Two parts in the same plane** flicker. Keep them at least 1 cm apart, with `z` or `vuelo`. A still picture doesn't show it, so `block.py` tells you which ones.
- **Panes and bars.** Count them in an enlarged photo.
- **Colors.** Measure them in the photo. For a painted wall take the lightest quarter, not the average. For wood, cloth, tiles and metal take the middle, because the lightest part is glare.
- **What isn't part of the house** stays out: neighbors, cars, cables, people and seasonal decorations. Where the photo can't see, leave the wall plain.
- **Weight.** `lod0.glb` holds the whole block and has to stay under 300 KB. If `block.py` warns, give small parts `"solo": "lod1"`.

## If an agent helps you

Any that can see images will do. Give it this page, the whole photo with its author and license, the block's folder, the house and the side. Ask for measures within 15 cm, and for a comparison of its drawing with the photo.

- **A large model at medium effort** is a good place to start. At the highest effort it wrote seven times as much and came out no better in our trial. A mid-size one cost half and measured as well, but the likeness was a bit lower. A small one couldn't measure the photo.
- **Have another session check it** with the list above and correct only what's wrong, above all if the photo was taken from the side. In six trial fronts it found mistakes in every one, up to a door 2.9 m off.
- **Expect some 20 to 30 thousand written tokens per front,** and nearly as many for its check. Several in one session are cheaper than one session per house.
