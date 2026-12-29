import es from './es.json'
import nhe from './nhe.json'
import en from './en.json'
import pt from './pt.json'

export type LocaleCode = 'es' | 'nhe' | 'en' | 'pt'
export type Dict = typeof es

export interface LocaleMeta {
  code: LocaleCode
  bcp47: string
  short: string
  label: string
}

export const LOCALES: readonly LocaleMeta[] = [
  { code: 'es', bcp47: 'es-MX', short: 'ES', label: 'Español' },
  { code: 'nhe', bcp47: 'nhe', short: 'NAH', label: 'Nahuatl (Huasteca)' },
  { code: 'en', bcp47: 'en-US', short: 'EN', label: 'English' },
  { code: 'pt', bcp47: 'pt-BR', short: 'PT', label: 'Português' },
]

const DICTS: Record<LocaleCode, Dict> = { es, nhe, en, pt }
const STORAGE_KEY = 'mexico3d-lang'

function isLocale(value: string | null): value is LocaleCode {
  return value !== null && value in DICTS
}

function detectInitial(): LocaleCode {
  try {
    const param = new URLSearchParams(location.search).get('lang')?.toLowerCase() ?? null
    if (isLocale(param)) return param
    const saved = localStorage.getItem(STORAGE_KEY)
    if (isLocale(saved)) return saved
  } catch {
    // ignore storage/URL errors in restricted contexts
  }
  return 'es'
}

let current: LocaleCode = detectInitial()
const listeners = new Set<(code: LocaleCode) => void>()

export function getLocale(): LocaleCode {
  return current
}

export function getLocaleMeta(code: LocaleCode = current): LocaleMeta {
  return LOCALES.find((item) => item.code === code) ?? LOCALES[0]
}

export function getDict(code: LocaleCode = current): Dict {
  return DICTS[code]
}

export function formatStat(value: string | number, code: LocaleCode = current): string {
  if (typeof value === 'number') {
    const numLocale = code === 'nhe' ? 'es-MX' : getLocaleMeta(code).bcp47
    return value.toLocaleString(numLocale)
  }
  return value
}

export function cityText(
  city: { id: string; name: string; state: string; summary: string },
  code: LocaleCode = current,
): { name: string; state: string; summary: string; stats: Record<string, string> } {
  const entry = (DICTS[code].cities as Record<
    string,
    { name: string; state: string; summary: string; stats: Record<string, string> } | undefined
  >)[city.id]
  return {
    name: entry?.name ?? city.name,
    state: entry?.state ?? city.state,
    summary: entry?.summary ?? city.summary,
    stats: entry?.stats ?? {},
  }
}

export function setLocale(code: LocaleCode) {
  if (!isLocale(code) || code === current) return
  current = code
  document.documentElement.lang = getLocaleMeta(code).bcp47
  try {
    localStorage.setItem(STORAGE_KEY, code)
    const url = new URL(location.href)
    if (code === 'es') url.searchParams.delete('lang')
    else url.searchParams.set('lang', code)
    history.replaceState(null, '', url)
  } catch {
    // ignore storage/history errors
  }
  for (const listener of listeners) listener(code)
}

export function onLocaleChange(listener: (code: LocaleCode) => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
