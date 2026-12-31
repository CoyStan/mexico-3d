// Las medidas del mapa, en grados. La latitud va estirada como en Web Mercator, así que un
// grado mide lo mismo a lo ancho que a lo alto. vite.config.ts también las usa, para que el
// HTML ya traiga la primera imagen de su tamaño.

export const mercator = (lat: number) => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) * 180 / Math.PI

/** Píxeles que mide un grado en cada zoom de un mapa web. */
export const pixelsPerDegree = (zoom: number) => 512 * 2 ** zoom / 360

/** La vista nacional: su centro y los grados que siempre caben completos. */
export const NATIONAL = { x: -102.5, y: mercator(23.2), width: 35, height: 23.5 }

/** Lo que abarca mexico.webp. El mapa no sale de aquí. */
export const WHOLE = { west: -140, east: -65, north: mercator(45), south: 0 }

/** Grados a lo ancho de mexico-angosto.webp y mexico-ancho.webp, dos recortes con la vista nacional al centro. */
export const OPENING = 58

/** Lo más que se acerca el mapa, en píxeles por grado. */
export const CLOSEST = pixelsPerDegree(6.3)
