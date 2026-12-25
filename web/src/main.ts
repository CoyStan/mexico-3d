import './style.css'

export interface City {
  id: string
  name: string
  kind: 'atlas' | 'game' | 'viewer'
  state: string
  center: [number, number]
  summary: string
  stats: Record<string, string | number>
  author: { name: string, github: string, handle: string }
  engine: string
  live_url: string
  repo_url: string | null
  data_sources: string[]
  status: 'live' | 'beta'
}

const entries = import.meta.glob<City>(['../../cities/*.json', '!../../cities/_template*.json'], {
  eager: true, import: 'default',
})
const cities = Object.values(entries)
const covers = import.meta.glob<string>('./covers/*.webp', { eager: true, import: 'default' })
const kind = { atlas: 'Atlas', game: 'Juego', viewer: 'Visor' }
const template = document.querySelector<HTMLTemplateElement>('#card')!
document.querySelector('#count')!.textContent = '(' + cities.length + ')'

for (const city of cities) {
  const card = template.content.firstElementChild!.cloneNode(true) as HTMLElement
  const get = (selector: string) => card.querySelector<HTMLElement>(selector)!
  const link = (selector: string) => card.querySelector<HTMLAnchorElement>(selector)!
  card.id = 'proyecto-' + city.id
  const cover = covers['./covers/' + city.id + '.webp']
  if (cover) {
    const image = new Image()
    image.alt = ''
    image.loading = 'lazy'
    image.decoding = 'async'
    image.src = cover
    get('.cover').append(image)
  }
  get('strong').textContent = kind[city.kind] + ' · ' + city.state + (city.status === 'beta' ? ' · Beta' : '')
  get('.engine').textContent = city.engine
  get('h3').textContent = city.name
  get('p').textContent = city.summary
  for (const [label, value] of Object.entries(city.stats)) {
    const group = document.createElement('div')
    const term = document.createElement('dt')
    const stat = document.createElement('dd')
    term.textContent = label
    stat.textContent = value.toLocaleString('es-MX')
    group.append(term, stat)
    get('dl').append(group)
  }
  link('.author').href = city.author.github
  get('.author').append(city.author.handle)
  for (const source of city.data_sources) {
    const tag = document.createElement('span')
    tag.textContent = source
    get('.tags').append(tag)
  }
  link('.open').href = city.live_url
  link('.code').href = city.repo_url ?? 'https://github.com/CoyStan/mexico-3d/blob/main/cities/' + city.id + '.json'
  get('.code').append(city.repo_url ? (city.repo_url.startsWith('https://github.com/') ? 'Código en GitHub' : 'Código fuente') : 'Ficha en GitHub')
  document.querySelector('#cards')!.append(card)
}

const container = document.querySelector<HTMLElement>('#map')!
try {
  const { renderMap } = await import('./map')
  renderMap(container, cities)
} catch (error) {
  console.warn('Mapa interactivo no disponible:', error)
  container.replaceChildren()
  container.className = 'fallback'
  document.querySelector('#reset')!.remove()
  for (const city of cities) {
    const link = document.createElement('a')
    link.href = '#proyecto-' + city.id
    link.textContent = city.name
    container.append(link)
  }
}
