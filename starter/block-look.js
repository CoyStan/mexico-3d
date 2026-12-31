/**
 * La luz de look.js para los modelos de blocks.js. Así una casa se ve igual como caja y como modelo, y nada
 * cambia de color cuando uno toma el lugar del otro.
 *
 *   addBlocks(map, 'volumen', { material: blockLook(map) })
 *
 * El modelo dice en `_PANEL` de qué es cada superficie, y en el cuarto byte de su color cuánto cielo ve cada
 * esquina. Los dos los pone block.py.
 */
import { AIR, FOOT, LIGHT, PLASTER, SUN } from './look.js'

const RADIANS = Math.PI / 180
const [azimuth, altitude] = [SUN.azimuth * RADIANS, SUN.altitude * RADIANS]
// Hacia el sol, en los ejes del modelo: +X al este, +Y arriba y -Z al norte.
const flat = Math.cos(altitude)
const SUNWARD = [Math.sin(azimuth) * flat, Math.sin(altitude), -Math.cos(azimuth) * flat]

const vec3 = parts => `vec3(${parts.map(part => part.toFixed(4))})`
const color = (hex, times = 1) => vec3([1, 3, 5].map(i => times * parseInt(hex.slice(i, i + 2), 16) / 255))

const VERTEX = `
attribute vec4 color;              // el color y, en el cuarto número, cuánto cielo ve la esquina
attribute float _panel;
attribute float height;            // metros sobre el suelo de su casa
uniform float middle;              // a qué distancia de la cámara queda el centro del mapa
// Sin centroid, la orilla de una tira muy delgada se lee fuera de ella y brilla.
centroid varying vec4 v_color;
varying vec3 v_place;
varying vec3 v_normal;
varying float v_panel;
varying float v_height;
varying float v_haze;
void main() {
  vec4 place = modelMatrix * vec4(position, 1.);
  gl_Position = projectionMatrix * viewMatrix * place;
  v_color = color;
  v_place = place.xyz;
  v_normal = normal;
  v_panel = _panel;
  v_height = height;
  v_haze = .75 * (1. - exp(-.33 * max(0., gl_Position.w / middle - .9)));
}
`

const FRAGMENT = `
centroid varying vec4 v_color;
varying vec3 v_place;
varying vec3 v_normal;
varying float v_panel;
varying float v_height;
varying float v_haze;

// Los números de _PANEL que no se pintan como los demás.
const int WALL = 0;
const int STONE = 2;
const int GLASS = 3;
const int SHUTTER = 6;
const int CLOTH = 8;

const vec3 SUNWARD = ${vec3(SUNWARD)};
const vec3 SUN = ${color(LIGHT.sun)};
const vec3 SKY = ${color(LIGHT.sky, LIGHT.skylight)};
const float SUNLIGHT = ${LIGHT.sunlight.toFixed(4)};
${PLASTER}
// El vidrio refleja la calle, el horizonte claro o el cielo azul, según hacia dónde rebota la mirada.
// De frente refleja poco y de lado casi todo, con la aproximación de Schlick:
// https://en.wikipedia.org/wiki/Schlick%27s_approximation
vec3 drawMirror(vec3 glass, vec3 normal, float light) {
  vec3 ray = normalize(v_place - cameraPosition);
  float up = reflect(ray, normal).y;
  vec3 mirrored = mix(vec3(.91, .89, .84), vec3(.50, .69, .86), 1. - exp(-3.2 * max(up, 0.)));
  mirrored = mix(vec3(.38, .44, .50), mirrored, smoothstep(-.3, .1, up)) * light;
  return mix(glass, mirrored, min(.18 + .94 * pow(1. - max(dot(-ray, normal), 0.), 5.), 1.));
}

void main() {
  int panel = int(v_panel + .5);
  vec3 normal = normalize(gl_FrontFacing ? v_normal : -v_normal);
  bool upright = abs(normal.y) < .5;
  float sky = v_color.a;
  vec3 paint = sRGBTransferOETF(vec4(v_color.rgb, 1.)).rgb;
  if (panel == WALL || panel == STONE) {
    paint = drawPlaster(paint, vec2(dot(v_place.xz, vec2(-normal.z, normal.x)), v_place.y));
  }
  if (panel == WALL && upright) paint = drawDirt(paint, v_height);
  if (panel == GLASS) paint = mix(paint, vec3(.52, .62, .70), .08);
  // Una cortina de metal tiene una sombra debajo de cada tira, que de lejos ya no se distingue.
  float slat = v_place.y / .09;
  float near = 1. - smoothstep(.25, .6, fwidth(slat));
  if (panel == SHUTTER) paint *= 1. - .16 * near * smoothstep(.6, .9, fract(slat));

  // Desde aquí es la suma con la que MapLibre alumbra sus cajas. Es de su shader, © MapLibre, BSD 3-Clause:
  // https://github.com/maplibre/maplibre-gl-js/blob/v6.23.1/src/shaders/glsl/fill_extrusion.vertex.glsl
  float tone = dot(paint, vec3(.2126, .7152, .0722));
  float peak = max(1. - tone + SUNLIGHT, 1.) - 1. + SUNLIGHT;
  float side = upright ? mix(.7, .98, 1. - SUNLIGHT) : 1.;
  float foot = upright ? 1. - clamp(v_height / ${FOOT.height.toFixed(2)}, 0., 1.) : 0.;
  // En un rincón entra menos cielo, y si es hondo no entra el sol aunque la cara mire hacia él.
  float ambient = mix(.3, 1., sky) * (1. - ${FOOT.shade.toFixed(2)} * foot * sqrt(foot));
  float open = mix(.12, 1., smoothstep(.72, .99, sky));
  float direct = peak * clamp(1.5 * dot(normal, SUNWARD), 0., 1.) * open * mix(1., sky, .3);
  vec3 lit = min((paint + .03) * side * (SKY * ambient + SUN * direct), 1.);

  // Un toldo deja pasar el sol. Por debajo se ve encendido.
  if (panel == CLOTH) lit += paint * paint * SUN * .85 * max(0., -dot(normal, SUNWARD)) * mix(.5, 1., sky);
  if (panel == GLASS) lit = drawMirror(lit, normal, mix(.55, 1., open) * mix(.4, 1., sky));
  gl_FragColor = vec4(mix(lit, ${vec3(AIR.map(part => part / 255))}, v_haze), 1.);
}
`

/** Regresa lo que addBlocks pide en `material`. */
export const blockLook = map => THREE => {
  const uniforms = { middle: { value: 1 } }
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT })
  material.onBeforeRender = () => {
    const lens = Math.tan(map.getVerticalFieldOfView() * RADIANS / 2)
    uniforms.middle.value = 0.5 * map.getContainer().clientHeight / lens
  }
  return material
}
