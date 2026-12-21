// "Copy the picture" (audit row 12): the map as a PNG with its credit line under it, copied to the clipboard, else saved.
// the words and the layout are plain functions (tested in picture.test.ts); `mapPicture` draws them under the map's own
// canvas, read in the frame MapLibre has just drawn (no preserveDrawingBuffer). part of the map's chunk.

const NAMED: Record<string, string> = { nbsp: ' ', lt: '<', gt: '>', quot: '"', apos: "'", copy: '©', reg: '®', trade: '™', ndash: '–', mdash: '—', amp: '&' }

/** the text of a credit written as HTML (links and inline tags): tags dropped, entities read (named and numeric), spaces collapsed */
export function plainText(html: string): string {
  return html.replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return Number.isFinite(n) ? String.fromCodePoint(n) : m }
      return NAMED[e.toLowerCase()] ?? m
    })
    .replace(/\s+/g, ' ').trim()
}

/** the picture's credit line: what is on the map, then the credits of every source drawn, then where it was made */
export function pictureCredit(o: { title?: string | null; layer?: string | null; credits: readonly string[]; url?: string | null; date?: string | null }): string {
  const credits = [...new Set(o.credits.map(plainText).filter(Boolean))]
  return [o.title, o.layer, credits.length ? `Credits: ${credits.join(' · ')}` : '', o.url ? `Made with Ocean Metrics Places, ${o.url}${o.date ? ` (${o.date})` : ''}` : '']
    .map((x) => (x ?? '').trim()).filter(Boolean).join(' — ')
}

/** words in lines no wider than `width` (as `measure` says), a word wider than a line kept whole on its own line */
export function wrapText(text: string, width: number, measure: (s: string) => number): string[] {
  const lines: string[] = []
  let line = ''
  for (const w of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${w}` : w
    if (line && measure(next) > width) { lines.push(line); line = w } else line = next
  }
  if (line) lines.push(line)
  return lines
}

/** the file a saved picture is named: `<place id>_map_<date>.png` (`:` and other non-word characters as `_`), `map_<date>.png` with no place */
export const pictureName = (placeId: string | null | undefined, date: string): string =>
  `${placeId ? `${placeId.replace(/[^\w.-]+/g, '_')}_` : ''}map_${date}.png`

/** the map's frame with the credit lines under it, at the canvas's own resolution */
export function mapPicture(map: { getCanvas(): HTMLCanvasElement; once(t: 'render', f: () => void): unknown; triggerRepaint(): void }, credit: string, dark: boolean): Promise<Blob> {
  return new Promise((resolve, reject) => {
    map.once('render', () => {
      try {
        const src = map.getCanvas(), dpr = Math.max(1, src.width / Math.max(1, src.clientWidth || src.width))
        const font = 12 * dpr, pad = 8 * dpr, lh = font * 1.35
        const out = document.createElement('canvas')
        const ctx = out.getContext('2d')!
        ctx.font = `${font}px system-ui, sans-serif`
        const lines = wrapText(credit, src.width - 2 * pad, (s) => ctx.measureText(s).width)
        out.width = src.width
        out.height = src.height + Math.ceil(lines.length * lh + 2 * pad)
        ctx.fillStyle = dark ? '#0f1a22' : '#ffffff'
        ctx.fillRect(0, 0, out.width, out.height)
        ctx.drawImage(src, 0, 0)
        ctx.font = `${font}px system-ui, sans-serif`
        ctx.fillStyle = dark ? '#e6edf2' : '#1d2a33'
        ctx.textBaseline = 'top'
        lines.forEach((l, i) => ctx.fillText(l, pad, src.height + pad + i * lh))
        out.toBlob((b) => (b ? resolve(b) : reject(new Error('the picture could not be made'))), 'image/png')
      } catch (e) { reject(e) }
    })
    map.triggerRepaint()
  })
}

/** copy the picture to the clipboard, else save it as a file; says which */
export async function copyOrSave(blob: Promise<Blob>, name: string): Promise<'copied' | 'saved'> {
  try {
    const C = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem
    if (!C || !navigator.clipboard?.write) throw new Error('no clipboard')
    // the promise goes in as it is: Safari takes a clipboard write only within the click, before the picture is made
    await navigator.clipboard.write([new C({ 'image/png': blob })])
    return 'copied'
  } catch {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(await blob)
    a.download = name
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 4000)
    return 'saved'
  }
}
