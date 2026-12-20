export type Seen = { first: number; last: number; of: number }
export type NavWay = 'up' | 'down'
export type Line = { id: string; kind: 'prompt' | 'text' | 'other'; tools: readonly string[] }
export type NavStep = { to: string; mark: number }
type Jump = { mark: number; id: string; before?: string }
export type Nav = { lines: Line[]; live: Line[]; at: Map<string, number>; seen: Map<string, Seen>; gone: Set<string>; cursor?: string; jump?: Jump; presses: number; settled: number }
export type Transcript = { lines: Line[]; ids: ReadonlySet<string> }
type Block = { type?: unknown; text?: unknown; id?: unknown; tool_use_id?: unknown }
type Entry = { type?: unknown; subtype?: unknown; uuid?: unknown; parentUuid?: unknown; isMeta?: unknown; isSidechain?: unknown; origin?: { kind?: unknown }; message?: { content?: unknown } }
type Row = { line: Line; parent: unknown; isBoundary: boolean }
type Top = { at: number; seen: Seen }

const UNDRAWN = new Set(['(no content)', '[Request interrupted by user for tool use]'])

export const newNav = (): Nav => ({ lines: [], live: [], at: new Map(), seen: new Map(), gone: new Set(), presses: 0, settled: 0 })

const idKey = (id: string) => id.slice(0, 24)

const blocksOf = (content: unknown): Block[] => {
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  return Array.isArray(content) ? content.filter((block): block is Block => block !== null && typeof block === 'object') : []
}

const toolOf = (block: Block): string[] => {
  const id = block.type === 'tool_use' ? block.id : block.type === 'tool_result' ? block.tool_use_id : undefined
  return typeof id === 'string' ? [id] : []
}

const says = (block: Block) => block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '' && !UNDRAWN.has(block.text)

export const lineOf = (id: string, type: unknown, content: unknown, isPerson: boolean): Line => {
  const blocks = blocksOf(content)
  const tools = blocks.flatMap(toolOf)
  const kind = type === 'user' && isPerson && !tools.length ? 'prompt' : type === 'assistant' && blocks.some(says) ? 'text' : 'other'
  return { id, kind, tools }
}

const entryOf = (raw: string): Entry | undefined => {
  try {
    const entry: unknown = JSON.parse(raw)
    return entry !== null && typeof entry === 'object' ? entry : undefined
  } catch {
    return undefined
  }
}

const rowsOf = (text: string): Row[] =>
  text.split('\n').flatMap(raw => {
    const entry = raw ? entryOf(raw) : undefined
    if (typeof entry?.uuid !== 'string' || entry.isSidechain === true) return []
    const line = lineOf(entry.uuid, entry.type, entry.message?.content, entry.isMeta !== true && entry.origin?.kind === 'human')
    return [{ line, parent: entry.parentUuid, isBoundary: entry.type === 'system' && entry.subtype === 'compact_boundary' }]
  })

export const transcriptOf = (text: string): Transcript => {
  const rows = rowsOf(text)
  const index = new Map(rows.map((row, at) => [row.line.id, at]))
  const walked = new Set<number>()
  const lines: Line[] = []
  for (let at = rows.length - 1; at >= 0 && !walked.has(at); ) {
    const row = rows[at]!
    walked.add(at)
    lines.push(row.line)
    if (row.isBoundary) break
    at = (typeof row.parent === 'string' ? index.get(row.parent) : undefined) ?? at - 1
  }
  return { lines: lines.reverse(), ids: new Set(index.keys()) }
}

const place = (nav: Nav, line: Line): boolean => {
  if (nav.at.has(idKey(line.id))) return false
  const at = nav.lines.push(line) - 1
  nav.at.set(idKey(line.id), at)
  for (const tool of line.tools) if (!nav.at.has(idKey(tool))) nav.at.set(idKey(tool), at)
  return true
}

export const addLine = (nav: Nav, line: Line): void => {
  if (place(nav, line)) nav.live.push(line)
}

export const loadLines = (nav: Nav, transcript: Transcript): void => {
  nav.live = nav.live.filter(line => !transcript.ids.has(line.id))
  nav.lines = []
  nav.at.clear()
  for (const line of [...transcript.lines, ...nav.live]) place(nav, line)
}

export const resetNav = (nav: Nav): void => {
  nav.lines = []
  nav.live = []
  nav.at.clear()
  nav.seen.clear()
  nav.gone.clear()
  nav.cursor = undefined
  nav.jump = undefined
}

const cursorAt = (nav: Nav) => (nav.cursor === undefined ? undefined : nav.at.get(idKey(nav.cursor)))

const offScreen = (nav: Nav, off: (at: number) => boolean) => {
  for (const key of nav.seen.keys()) {
    const at = nav.at.get(key)
    if (at !== undefined && off(at)) nav.seen.delete(key)
  }
  const cursor = cursorAt(nav)
  if (!nav.jump && cursor !== undefined && off(cursor)) nav.cursor = undefined
}

export const noteSeen = (nav: Nav, requestId: string, onScreen: Seen | null | undefined): void => {
  if (onScreen === undefined) return
  const key = idKey(requestId)
  if (onScreen === null) {
    nav.seen.delete(key)
    if (!nav.jump && nav.cursor !== undefined && idKey(nav.cursor) === key) nav.cursor = undefined
    return
  }
  nav.seen.set(key, onScreen)
  const at = nav.at.get(key)
  if (at === undefined) return
  if (onScreen.first > 1) offScreen(nav, other => other < at)
  if (onScreen.last < onScreen.of - 1) offScreen(nav, other => other > at)
}

const stopsOf = (nav: Nav): number[] => {
  const stops: number[] = []
  let reply: number | undefined
  nav.lines.forEach((line, at) => {
    if (line.kind === 'text') reply = at
    if (line.kind !== 'prompt') return
    if (reply !== undefined) stops.push(reply)
    reply = undefined
    stops.push(at)
  })
  if (reply !== undefined) stops.push(reply)
  return stops.filter(at => !nav.gone.has(nav.lines[at]!.id))
}

const topOf = (nav: Nav): Top | undefined => {
  let top: Top | undefined
  for (const [key, seen] of nav.seen) {
    const at = nav.at.get(key)
    if (at !== undefined && (top === undefined || at < top.at)) top = { at, seen }
  }
  return top
}

const baseOf = (nav: Nav, top: Top | undefined, way: NavWay): number | undefined => {
  const cursor = cursorAt(nav)
  if (cursor !== undefined) return cursor
  if (top) return top.at
  if (nav.seen.size) return -1
  return way === 'up' ? nav.lines.length : undefined
}

const upTo = (nav: Nav, stops: number[], base: number, top: Top | undefined) => {
  const head = cursorAt(nav) === undefined ? top?.seen : nav.seen.get(idKey(nav.cursor!))
  return head && head.first > 1 && stops.includes(base) ? base : stops.findLast(at => at < base)
}

const downTo = (nav: Nav, stops: number[], base: number) => {
  const last = stops.at(-1)
  const shown = last === undefined ? undefined : nav.seen.get(idKey(nav.lines[last]!.id))
  return cursorAt(nav) === undefined && shown && shown.last >= shown.of - 1 ? undefined : stops.find(at => at > base)
}

export const navPress = (nav: Nav, way: NavWay): NavStep | undefined => {
  const stops = stopsOf(nav)
  const top = topOf(nav)
  const base = baseOf(nav, top, way)
  const goal = base === undefined ? undefined : way === 'up' ? upTo(nav, stops, base, top) : downTo(nav, stops, base)
  if (goal === undefined) return undefined
  const id = nav.lines[goal]!.id
  nav.jump = { mark: ++nav.presses, id, before: nav.cursor }
  nav.cursor = id
  return { to: id, mark: nav.presses }
}

export const navConfirmed = (nav: Nav, mark: number): void => {
  if (mark < nav.settled) return
  nav.settled = mark
  nav.seen.clear()
  if (nav.jump?.mark === mark) nav.jump = undefined
}

export const navRefused = (nav: Nav, mark: number, gone: boolean): void => {
  if (nav.jump?.mark !== mark) return
  if (gone) nav.gone.add(nav.jump.id)
  nav.cursor = nav.jump.before
  nav.jump = undefined
}
