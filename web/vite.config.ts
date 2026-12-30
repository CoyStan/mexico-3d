import { defineConfig } from 'vite'
import { NATIONAL, OPENING } from './src/view.ts'

// La primera imagen del mapa sale con el tamaño exacto de la vista nacional, sin esperar a los scripts.
const openingWidth = `calc(${OPENING} * min(100cqw / ${NATIONAL.width}, 100cqh / ${NATIONAL.height}))`

export default defineConfig({
  base: './',
  server: { fs: { allow: ['.', '../cities'] } },
  // La licencia de GSAP pide conservar su aviso, que está en un comentario.
  build: { rolldownOptions: { output: { comments: { legal: true } } } },
  plugins: [{
    name: 'primera-imagen-del-mapa',
    transformIndexHtml: html => html.replace('%OPENING_WIDTH%', openingWidth),
  }],
})
