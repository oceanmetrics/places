// the place search of the home page and the bar (audit PLC-08): match quality first, one typo allowed, the place's size
// only to order equal matches, the copies of one place grouped under it, the computed place ahead of its twins, and a
// count of every hit so the page can say "12 of N" and show more. the rows are the index's search columns read by range
// (indexRead.ts `SEARCH_COLUMNS`, about 1.5 of the 5.26 MB). plain functions, tested in searchIndex.test.ts.
import type { IndexPlace } from '@oceanmetrics/places'
import { canonicalColl } from '@oceanmetrics/places/alias'
import { computedFirst, computedPrefer } from './searchRank'

/** lower case, accents off, trimmed */
export const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
const SPLIT = /[\s\-_/,.()'’:]+/

/**
 * whether `a` and `b` are at most one edit apart: one letter added, dropped, changed, or two neighbours swapped
 * ("monterey" ~ "montery", "montrey", "monterrey", "montreey")
 */
export function oneEdit(a: string, b: string): boolean {
  if (a === b) return true
  const la = a.length, lb = b.length
  if (Math.abs(la - lb) > 1) return false
  let i = 0
  while (i < la && i < lb && a[i] === b[i]) i++
  if (la === lb) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true                                   // changed
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)  // swapped
  }
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1)        // dropped / added
}

/** a typed word against a name word: one edit of the word, or of its start as long as the typed word (4 letters or more) */
export const nearWord = (typed: string, word: string): boolean =>
  typed.length >= 4 && (oneEdit(typed, word) || (word.length > typed.length && (oneEdit(typed, word.slice(0, typed.length)) || oneEdit(typed, word.slice(0, typed.length + 1)))))

type Normed = { name: string; id: string; hay: string; kw: string; words: string[]; nw: string[] }
// a row's text normalised once a page load (49,489 rows are scored on every keystroke)
const normed = new WeakMap<object, Normed>()
function normOf(p: Pick<IndexPlace, 'name' | 'place_id' | 'keywords'>): Normed {
  let n = normed.get(p)
  if (!n) {
    const name = norm(p.name), id = norm(p.place_id)
    // the words a typo is forgiven against: the name's and the id's ("fknms" of ONMS:FKNMS)
    const words = name.split(SPLIT).filter(Boolean)
    n = { name, id, hay: `${name} ${id}`, kw: norm(p.keywords ?? ''), words, nw: [...words, ...id.split(SPLIT).filter(Boolean)] }
    normed.set(p, n)
  }
  return n
}

/** how well a row matches (lower is better), or null for no match */
export function matchScore(p: Pick<IndexPlace, 'name' | 'place_id' | 'keywords'>, query: string): number | null {
  const q = norm(query), words = q.split(/\s+/).filter(Boolean)
  if (!words.length) return null
  const { name, id, hay, kw, words: names, nw } = normOf(p)
  if (id === q || name === q) return 0
  if (words.every((w) => hay.includes(w))) {
    if (name.startsWith(q)) return 1
    return words.every((w) => names.some((x) => x.startsWith(w))) ? 2 : 3
  }
  if (kw && words.every((w) => hay.includes(w) || kw.includes(w))) return kw.split(' · ').includes(q) ? 1 : 4
  // one typo: every word is in the name or the id, or one edit from a word of the name
  return words.every((w) => hay.includes(w) || nw.some((x) => nearWord(w, x))) ? 5 : null
}

const heldColls = new WeakMap<object, Set<string>>()
const collsOf = (rows: readonly IndexPlace[]): Set<string> => {
  let c = heldColls.get(rows)
  if (!c) { c = new Set(rows.map((r) => r.collection)); heldColls.set(rows, c) }
  return c
}

export interface SearchResult {
  /** the hits shown, one per place (its copies in other layers in `also`) */
  hits: IndexPlace[]
  /** every place that matches, the shown included */
  total: number
}

/**
 * the search: every row that matches (`matchScore`), in the collections asked (a legacy slug the index no longer holds
 * stands for its canonical one),
 * best match first and, for equal matches, the larger place first; the copies of one place (`group_id`) folded into one
 * hit (the computed one of the preferred collection shown: searchRank.ts), the first `limit` returned with the total
 */
export function searchRows(rows: readonly IndexPlace[], q: string, opts: { limit?: number; collection?: readonly string[]; rank?: (p: IndexPlace) => number } = {}): SearchResult {
  const limit = opts.limit ?? 12
  // a layer asked for by a slug the index no longer holds (the legacy sanctuary slug after the cut) is its canonical layer
  const held = collsOf(rows)
  const colls = opts.collection?.length ? new Set(opts.collection.map((c) => (held.has(c) ? c : canonicalColl(c)))) : null
  const scored: [number, IndexPlace][] = []
  for (const p of rows) {
    if (colls && !colls.has(p.collection)) continue
    const s = matchScore(p, q)
    if (s !== null) scored.push([s, p])
  }
  scored.sort((a, b) => a[0] - b[0] || (b[1].area_km2 ?? 0) - (a[1].area_km2 ?? 0) || a[1].name.localeCompare(b[1].name) || a[1].collection.localeCompare(b[1].collection))
  const prefer = computedPrefer(rows)
  const rank = opts.rank ?? (() => 0)
  const copyRank = (p: IndexPlace) => { const i = prefer.indexOf(p.collection); return (i < 0 ? prefer.length : i) * 100 + rank(p) }
  const grouped = computedFirst(groupCopies(scored.map((s) => s[1]), copyRank))
  return { hits: grouped.slice(0, limit), total: grouped.length }
}

/** copies of one place (same `group_id`) as one hit at its first copy's position: the lowest `rank` shown, the rest in `also` */
export function groupCopies(hits: readonly IndexPlace[], rank: (p: IndexPlace) => number): IndexPlace[] {
  const groups = new Map<string, IndexPlace[]>()
  const order: (IndexPlace | string)[] = []
  for (const h of hits) {
    if (!h.group_id) { order.push(h); continue }
    if (!groups.has(h.group_id)) { groups.set(h.group_id, []); order.push(h.group_id) }
    groups.get(h.group_id)!.push(h)
  }
  return order.map((o) => {
    if (typeof o !== 'string') return o
    const [best, ...rest] = groups.get(o)!.map((h, i) => [h, i] as const).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map((x) => x[0])
    return rest.length ? { ...best, also: rest } : best
  })
}

/** "12 of 340 places", "3 places", "1 place" */
export function countLine(shown: number, total: number): string {
  const word = `place${total === 1 ? '' : 's'}`
  return shown < total ? `${shown.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} ${word}` : `${total.toLocaleString('en-US')} ${word}`
}

/** how many more a "more" press shows */
export const MORE = 12
