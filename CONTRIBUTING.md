# Comparte tu ciudad

¿Ya tienes una demo pública? Nos encantaría verla, aunque apenas cubra un barrio. Si buscas colaborar, abre una [propuesta de ciudad](https://github.com/CoyStan/mexico-3d/issues/new?template=nueva-ciudad.yml) y cuéntanos qué hace falta.

¿Prefieres ayudar en una ciudad que ya existe? Si publica `manzanas.json`, ahí están las manzanas que esperan más detalle. Elige una, sigue el [final de la guía](GUIA_CREAR_CIUDAD.md#opcional-más-detalle-manzana-por-manzana) y abre el PR en el repositorio de esa ciudad.

## Envía tu ficha

1. Haz un [fork](https://github.com/CoyStan/mexico-3d/fork). En GitHub también puedes crear un archivo nuevo y pegar el contenido de [la plantilla](cities/_template.example.json).
2. Guarda tu copia en `cities/<id>.json`. Elige un identificador único en minúsculas sin acentos, con números y guiones entre palabras. Si tu ciudad ya aparece, añade el nombre del proyecto al identificador.
3. Sigue el [esquema](spec/city.schema.json) y la [ficha del juego](cities/cdmx-eagle.json). Deja las dos plantillas originales intactas.
4. Si quieres portada, agrega `web/src/covers/<id>.webp` de 1200 x 490 px y menos de 150 KB. El portal la toma por el nombre.
5. Abre un PR contra `main` con tu archivo. La integración continua comprobará el registro y compilará el portal. Revisaremos enlaces y créditos antes de integrar la ficha.

## Comprueba cómo corre en un celular

Este paso es opcional y no hace falta cumplir los límites para registrar tu ciudad. Si quieres saber cómo va, revisa su dirección pública con Node 22 y Chrome, Chromium o Edge instalados:

```sh
node scripts/check_city.mjs https://ejemplo.github.io/mi-ciudad/
```

En menos de un minuto la abre en un celular simulado y compara con su límite lo que descarga hasta que la red se queda quieta, la resolución, las llamadas de dibujo por cuadro y lo que dibuja sin que nadie la toque. Un ✓ cumple el límite, un ✗ lo rebasa y un ? no se pudo medir, por ejemplo porque la ciudad espera un clic. Debajo verás pistas con su solución y los archivos que más pesan. Con `--json` entrega lo mismo para tu agente. El código de salida es 0 si todo cumple, 1 si algo rebasa su límite y 2 si algo quedó sin medir.

Agrega `--visita` para probar lo que hace alguien con el celular en la mano: si la ciudad vuelve cuando el celular le quita los gráficos, si el enlace que comparte abre la misma vista y si Atrás cierra la ficha abierta. Son sugerencias y no cuentan para los límites. Si tu ciudad no tiene fichas o enlaces, dice «no aplica». Para probarlo toca los botones de tu ciudad, pero antes impide que envíe o descargue algo. Tarda alrededor de un minuto.

## Qué incluir

- `name` con ciudad y título, `state` con entidad federativa, `kind` entre `atlas`, `game` y `viewer`, y `status` entre `live` y `beta`. Ambos estados requieren una demo accesible.
- `center` en grados WGS84 [longitud, latitud]. Comprueba que cae en la ciudad. El validador solo revisa el rectángulo nacional. Usa el mismo centro que otros proyectos de la ciudad si quieres compartir marcador.
- `summary` con lo que se puede explorar y cualquier requisito del navegador, `stats` con una a tres cifras comprobables, y `engine` con el motor.
- `live_url` y `repo_url` con enlaces HTTPS. Si el código es privado, usa `null` en `repo_url`. El portal enlazará la ficha en GitHub.
- `author` con nombre público, usuario con @ y URL del perfil de GitHub. Incluye solo información que tengas permiso de publicar.
- `data_sources` y `license` con las fuentes y condiciones reales del proyecto. Incluye los créditos completos en tu demo.

Usa puntuación sencilla y evita la raya larga. No subas teselas, modelos pesados ni claves. Para comprobar los cambios en tu equipo, sigue la [guía local](README.md#desarrollo-local).

**English:** Fork, copy the template into a uniquely named JSON file, fill in real data and submit a PR. Keep your assets on your own host.
