import './style.css'
import {
  LOCALES,
  cityText,
  formatStat,
  getDict,
  getLocale,
  getLocaleMeta,
  onLocaleChange,
  setLocale,
} from './i18n'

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
const template = document.querySelector<HTMLTemplateElement>('#card')!
const cardsRoot = document.querySelector<HTMLElement>('#cards')!
document.querySelector('#count')!.textContent = '(' + cities.length + ')'

const langSwitch = document.querySelector<HTMLElement>('.lang-switch')!
for (const item of LOCALES) {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.dataset.lang = item.code
  btn.textContent = item.short
  btn.title = item.label
  btn.setAttribute('aria-label', item.label)
  btn.onclick = () => setLocale(item.code)
  langSwitch.append(btn)
}

function renderCards() {
  const dict = getDict()
  const kind = dict.projects.kind
  cardsRoot.replaceChildren()
  for (const city of cities) {
    const copy = cityText(city)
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
    get('strong').textContent =
      kind[city.kind] + ' · ' + copy.state + (city.status === 'beta' ? ' · ' + dict.projects.beta : '')
    get('.engine').textContent = city.engine
    get('h3').textContent = copy.name
    get('p').textContent = copy.summary
    for (const [label, value] of Object.entries(city.stats)) {
      const group = document.createElement('div')
      const term = document.createElement('dt')
      const stat = document.createElement('dd')
      term.textContent = copy.stats[label] ?? label
      stat.textContent = formatStat(value)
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
    const openLink = link('.open')
    openLink.href = city.live_url
    const openIcon = openLink.querySelector('svg')!
    openLink.replaceChildren(openIcon, document.createTextNode(dict.projects.open3d))

    const codeLink = link('.code')
    codeLink.href = city.repo_url ?? 'https://github.com/CoyStan/mexico-3d/blob/main/cities/' + city.id + '.json'
    codeLink.append(
      city.repo_url
        ? (city.repo_url.startsWith('https://github.com/') ? dict.projects.codeGithub : dict.projects.codeSource)
        : dict.projects.cardGithub,
    )
    cardsRoot.append(card)
  }
}

let mapHandle: { updateLocale(): void } | null = null

function applyChrome() {
  const dict = getDict()
  const code = getLocale()
  document.documentElement.lang = getLocaleMeta(code).bcp47
  document.title = dict.meta.title
  document.querySelector<HTMLMetaElement>('meta[name="description"]')?.setAttribute('content', dict.meta.description)
  document.querySelector<HTMLElement>('header nav')?.setAttribute('aria-label', dict.nav.aria)
  langSwitch.setAttribute('aria-label', dict.nav.language)
  for (const btn of langSwitch.querySelectorAll<HTMLButtonElement>('button')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.lang === code))
  }
  document.querySelector<HTMLElement>('#mapa')?.setAttribute('aria-label', dict.map.aria)
  const reset = document.querySelector<HTMLElement>('#reset')
  if (reset) {
    reset.title = dict.map.reset
    reset.setAttribute('aria-label', dict.map.reset)
  }
  const mapText: Record<string, string> = {
    'nav.map': dict.nav.map,
    'nav.projects': dict.nav.projects,
    'nav.addCity': dict.nav.addCity,
    'hero.lead': dict.hero.lead,
    'hero.accent': dict.hero.accent,
    'projects.heading': dict.projects.heading,
    'participate.heading': dict.participate.heading,
    'participate.body': dict.participate.body,
    'participate.cta': dict.participate.cta,
    'participate.starter': dict.participate.starter,
    'participate.landmarks': dict.participate.landmarks,
  }
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
    const key = el.dataset.i18n!
    if (key in mapText) el.textContent = mapText[key]
  }
  renderCards()
  mapHandle?.updateLocale()
}

applyChrome()
onLocaleChange(applyChrome)

const container = document.querySelector<HTMLElement>('#map')!
try {
  const { renderMap } = await import('./map')
  mapHandle = renderMap(container, cities)
} catch (error) {
  console.warn('Mapa interactivo no disponible:', error)
  const renderFallback = () => {
    container.replaceChildren()
    container.className = 'fallback'
    document.querySelector('#reset')?.remove()
    for (const city of cities) {
      const link = document.createElement('a')
      link.href = '#proyecto-' + city.id
      link.textContent = cityText(city).name
      container.append(link)
    }
  }
  renderFallback()
  onLocaleChange(renderFallback)
}
