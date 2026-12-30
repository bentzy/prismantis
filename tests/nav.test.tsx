import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { addLine, lineOf, loadLines, navConfirmed, navPress, navRefused, newNav, noteSeen, transcriptOf } from '../hooks/nav'
import type { Nav, NavWay } from '../hooks/nav'

const engine = (on: On) =>
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })

type Raw = { uuid: string; type: string; parentUuid?: string | null; [field: string]: unknown }

const you = (uuid: string, text: string, extra: object = {}): Raw => ({ uuid, type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: text }, ...extra })
const claude = (uuid: string, text: string): Raw => ({ uuid, type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
const call = (uuid: string, tool: string): Raw => ({ uuid, type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: tool, name: 'Bash', input: {} }] } })
const result = (uuid: string, tool: string): Raw => ({ uuid, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: 'ok' }] } })
const transcript = (rows: (Raw | string)[]) =>
  rows
    .map((row, at) => {
      if (typeof row === 'string') return row
      const before = rows.slice(0, at).findLast((it): it is Raw => typeof it !== 'string')
      return JSON.stringify({ parentUuid: before?.uuid ?? null, ...row })
    })
    .join('\n')

const SESSION = [you('p1', 'first prompt'), claude('a1', 'let me look'), call('c1', 't1'), result('x1', 't1'), claude('r1', 'reply one'), you('p2', 'second prompt'), claude('r2', 'reply two')]
const top = { first: 0, last: 3, of: 4 }

const navOf = (rows: (Raw | string)[]) => {
  const nav = newNav()
  loadLines(nav, transcriptOf(transcript(rows)))
  return nav
}

const press = (nav: Nav, way: NavWay) => {
  const step = navPress(nav, way)
  if (step) navConfirmed(nav, step.mark)
  return step?.to
}

const presses = (nav: Nav, way: NavWay, count: number) => Array.from({ length: count }, () => press(nav, way))

const band = { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 75, scroll: { offset: 0, bodyRows: 10 }, view: {} }
const fullscreen = { columns: 80, rows: 24, isFullscreen: true }

test('message nav stops at your prompts and at Claude\'s last reply of each turn, not at what Claude writes while it works', () => {
  expect(presses(navOf(SESSION), 'up', 5)).toEqual(['r2', 'p2', 'r1', 'p1', undefined])
})

test('rows Claude Code adds that you did not type are not stops, while a slash command you typed is', () => {
  const nav = navOf([
    you('p1', '<command-message>review</command-message>\n<command-name>/review</command-name>'),
    { uuid: 'm1', type: 'user', isMeta: true, origin: { kind: 'human' }, message: { content: 'Base directory for this skill' } },
    { uuid: 'n1', type: 'user', origin: { kind: 'task-notification' }, message: { content: '<task-notification>done</task-notification>' } },
    { uuid: 'e1', type: 'user', isMeta: true, origin: { kind: 'peer' }, message: { content: 'Another Claude session sent a message' } },
    { uuid: 'l1', type: 'user', message: { content: '<command-name>/clear</command-name>' } },
    { uuid: 'i1', type: 'user', message: { content: '[Request interrupted by user for tool use]' } },
    claude('r1', 'reply'),
  ])
  expect(presses(nav, 'up', 3)).toEqual(['r1', 'p1', undefined])
})

test('a reply Claude Code does not draw is not the last reply of its turn', () => {
  const nav = navOf([you('p1', 'go'), claude('r1', 'done'), claude('r2', '(no content)'), claude('r3', '  \n')])
  expect(presses(nav, 'up', 3)).toEqual(['r1', 'p1', undefined])
})

test('message nav follows the conversation past a prompt you edited, and starts after the last compaction', () => {
  const nav = navOf([
    you('old', 'before compaction'),
    claude('ro', 'old reply'),
    { uuid: 'b1', type: 'system', subtype: 'compact_boundary', parentUuid: null },
    { uuid: 's1', type: 'user', isCompactSummary: true, message: { content: 'summary' } },
    you('p1', 'first draft'),
    claude('r1', 'reply to the draft'),
    you('p2', 'edited prompt', { parentUuid: 's1' }),
    claude('r2', 'reply'),
  ])
  expect(presses(nav, 'up', 3)).toEqual(['r2', 'p2', undefined])
})

test('a row whose parent is missing does not cut the conversation short', () => {
  const nav = navOf([you('p1', 'one'), claude('r1', 'reply one'), { uuid: 'h1', type: 'attachment', parentUuid: null }, you('p2', 'two', { parentUuid: 'not-in-the-file' }), claude('r2', 'reply two')])
  expect(presses(nav, 'up', 5)).toEqual(['r2', 'p2', 'r1', 'p1', undefined])
})

test('subagent rows and lines that are not rows are left out', () => {
  const nav = navOf([you('p1', 'one'), 'not json', 'null', '', { uuid: 'sub', type: 'user', isSidechain: true, origin: { kind: 'human' }, message: { content: 'a subagent prompt' } }, claude('r1', 'reply')])
  expect(presses(nav, 'up', 3)).toEqual(['r1', 'p1', undefined])
})

test('rows stored while you watch come after the transcript read, each once', () => {
  const nav = newNav()
  addLine(nav, lineOf('p2', 'user', 'second prompt', true))
  addLine(nav, lineOf('r2', 'assistant', [{ type: 'text', text: 'reply two' }], false))
  loadLines(nav, transcriptOf(transcript([you('p1', 'first'), claude('r1', 'reply one'), you('p2', 'second prompt')])))
  expect(nav.lines.map(line => line.id)).toEqual(['p1', 'r1', 'p2', 'r2'])
  expect(presses(nav, 'up', 5)).toEqual(['r2', 'p2', 'r1', 'p1', undefined])
})

test('a transcript read after a compaction drops the rows stored before it', () => {
  const nav = newNav()
  addLine(nav, lineOf('p1', 'user', 'first', true))
  addLine(nav, lineOf('r1', 'assistant', 'reply one', false))
  loadLines(nav, transcriptOf(transcript([you('p1', 'first'), claude('r1', 'reply one'), { uuid: 'b1', type: 'system', subtype: 'compact_boundary', parentUuid: null }, you('p2', 'after the compaction')])))
  expect(presses(nav, 'up', 2)).toEqual(['p2', undefined])
})

test('a stored row is a prompt only when you sent it, and Claude\'s only when it draws text', () => {
  expect(lineOf('a', 'user', 'hi', true)).toEqual({ id: 'a', kind: 'prompt', tools: [] })
  expect(lineOf('a', 'user', 'hi', false).kind).toBe('other')
  expect(lineOf('a', 'user', [{ type: 'tool_result', tool_use_id: 't' }], true)).toEqual({ id: 'a', kind: 'other', tools: ['t'] })
  expect(lineOf('a', 'assistant', [{ type: 'text', text: ' ' }, { type: 'tool_use', id: 't' }], false)).toEqual({ id: 'a', kind: 'other', tools: ['t'] })
  expect(lineOf('a', 'assistant', [null, 'x', { type: 'text', text: 'done' }], false).kind).toBe('text')
  expect(lineOf('a', 'attachment', undefined, false).kind).toBe('other')
})

test('▲ goes to the stop above the top row, which a tool row places by its tool id', () => {
  const nav = navOf(SESSION)
  noteSeen(nav, 't1', top)
  expect(press(nav, 'up')).toBe('p1')
})

test('▲ goes back to the start of a stop whose top is scrolled off before the one above it', () => {
  const nav = navOf(SESSION)
  noteSeen(nav, 'r1', { first: 4, last: 9, of: 10 })
  expect(presses(nav, 'up', 2)).toEqual(['r1', 'p1'])
})

test('a message showing all but the blank row above it counts as at its start', () => {
  const nav = navOf(SESSION)
  noteSeen(nav, 'r1', { first: 1, last: 5, of: 6 })
  expect(press(nav, 'up')).toBe('p1')
})

test('▼ goes to the next stop below the top row, and nowhere once the end of Claude\'s last reply is on screen', () => {
  const below = navOf(SESSION)
  noteSeen(below, 'p1', top)
  expect(press(below, 'down')).toBe('r1')
  const end = navOf(SESSION)
  noteSeen(end, 'p2', { first: 0, last: 1, of: 2 })
  noteSeen(end, 'r2', top)
  expect(navPress(end, 'down')).toBeUndefined()
})

test('a jump that lands short of the top at the end goes on from the message it reached, not from the rows above it', () => {
  const nav = navOf(SESSION)
  noteSeen(nav, 'p2', top)
  expect(press(nav, 'down')).toBe('r2')
  noteSeen(nav, 'r1', { first: 3, last: 6, of: 7 })
  noteSeen(nav, 'p2', { first: 0, last: 1, of: 2 })
  noteSeen(nav, 'r2', top)
  expect(navPress(nav, 'down')).toBeUndefined()
  expect(press(nav, 'up')).toBe('p2')
})

test('a second press before the first jump lands goes on from where the first one goes', () => {
  const nav = navOf(SESSION)
  const first = navPress(nav, 'up')
  const second = navPress(nav, 'up')
  expect([first?.to, second?.to]).toEqual(['r2', 'p2'])
  navConfirmed(nav, second!.mark)
  navConfirmed(nav, first!.mark)
  expect(press(nav, 'up')).toBe('r1')
})

test('a jump Claude Code refuses leaves message nav where it was', () => {
  const nav = navOf(SESSION)
  noteSeen(nav, 'r1', top)
  const step = navPress(nav, 'down')
  navRefused(nav, step!.mark, false)
  expect(navPress(nav, 'down')?.to).toBe('p2')
})

test('a stop Claude Code no longer draws is passed over once its jump is refused', () => {
  const nav = navOf(SESSION)
  const step = navPress(nav, 'up')
  navRefused(nav, step!.mark, true)
  expect(press(nav, 'up')).toBe('p2')
})

test('a refusal that comes after a newer press is ignored', () => {
  const nav = navOf(SESSION)
  const first = navPress(nav, 'up')
  const second = navPress(nav, 'up')
  navRefused(nav, first!.mark, true)
  navConfirmed(nav, second!.mark)
  expect(press(nav, 'down')).toBe('r2')
})

test('scrolling away from where message nav jumped makes the screen count again', () => {
  const cut = navOf(SESSION)
  expect(press(cut, 'up')).toBe('r2')
  noteSeen(cut, 'p1', { first: 0, last: 2, of: 3 })
  noteSeen(cut, 'a1', { first: 0, last: 1, of: 4 })
  expect(press(cut, 'down')).toBe('r1')
  const gone = navOf(SESSION)
  expect(press(gone, 'up')).toBe('r2')
  noteSeen(gone, 'r2', null)
  noteSeen(gone, 'p1', top)
  expect(press(gone, 'down')).toBe('r1')
})

test('rows on screen that message nav cannot place count as above every row it knows', () => {
  const nav = newNav()
  addLine(nav, lineOf('p2', 'user', 'second prompt', true))
  addLine(nav, lineOf('r2', 'assistant', 'reply two', false))
  noteSeen(nav, 'a-row-before-the-plugin-loaded', top)
  expect(navPress(nav, 'up')).toBeUndefined()
  expect(press(nav, 'down')).toBe('p2')
})

test('a row drawn from part of a message is placed by the message, and the jump goes to the message', () => {
  const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e'
  const nav = navOf([you(uuid, 'a prompt with an image'), claude('r1', 'reply')])
  noteSeen(nav, `${uuid.slice(0, 24)}000000000001`, top)
  expect(presses(nav, 'down', 2)).toEqual(['r1', undefined])
  expect(press(nav, 'up')).toBe(uuid)
})

test('with nothing on screen ▲ starts from the bottom and ▼ goes nowhere, and an empty session goes nowhere', () => {
  const nav = navOf(SESSION)
  expect(navPress(nav, 'down')).toBeUndefined()
  expect(press(nav, 'up')).toBe('r2')
  expect(navPress(newNav(), 'up')).toBeUndefined()
})

for (const [name, path, env] of [
  ['in the folder Claude Code names after the project', '/cfg/projects/-work-my-repo/s1.jsonl', { CLAUDE_CONFIG_DIR: '/cfg' }],
  ['in the folder named after where it runs', '/home/me/.claude/projects/-work-my-repo-sub/s1.jsonl', { HOME: '/home/me' }],
  ['in another project folder', '/cfg/projects/moved-project/s1.jsonl', { CLAUDE_CONFIG_DIR: '/cfg' }],
] as const) {
  test(`messageNav reads the session's own transcript ${name}`, { options: { messageNav: true } }, async ($, on) => {
    engine(on)
    mock.env(on, env)
    on('session.id', () => ({ value: 's1' }))
    on('session.root', () => ({ value: '/work/my.repo' }))
    on('session.cwd', () => ({ value: '/work/my.repo/sub' }))
    on('fs.exists', (_$, e) => ({ value: e.path === path }))
    on('fs.list', () => ({ value: [{ name: 'moved-project', kind: 'dir', size: 0, mtimeMs: 0, isLink: false }] }))
    const reads: string[] = []
    on('fs.read', (_$, e) => (reads.push(e.path), { value: '' }))
    const ui = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'AbovePrompt', props: band, viewport: fullscreen })
    expect(reads).toEqual([path])
    await ui.unmount()
  })
}

test('messageNav draws ▲ and ▼ at the right end of the band above the prompt in fullscreen, under what draws beneath', { options: { messageNav: true } }, async ($, on) => {
  engine(on)
  const ui = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'AbovePrompt', props: band, viewport: fullscreen })
  expect((await ui.find({ key: 'nav-up' }))?.props).toMatchObject({ label: '▲', hotkey: 'k' })
  expect((await ui.find({ key: 'nav-down' }))?.props).toMatchObject({ label: '▼', hotkey: 'j' })
  const row = (await ui.findAll({ type: 'Box' })).find(box => box.props.justifyContent === 'flex-end')
  expect(row?.children.map(child => (child as { props?: { key?: string } }).props?.key)).toEqual(['nav-up', 'nav-down'])
  expect(await ui.find({ text: /^engine$/ })).toBeDefined()
  await ui.unmount()
})

test('messageNav is off by default', async ($, on) => {
  engine(on)
  const ui = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'AbovePrompt', props: band, viewport: fullscreen })
  expect(await ui.find({ key: 'nav-up' })).toBeUndefined()
  await ui.unmount()
})

for (const [name, props, viewport, surface] of [
  ['on the main screen', band, { ...fullscreen, isFullscreen: false }, 'terminal'],
  ['while a survey holds the band', { ...band, hasSurvey: true }, fullscreen, 'terminal'],
  ['over an agent\'s transcript', { ...band, view: { agentId: 'a1' } }, fullscreen, 'terminal'],
  ['on the desktop app', band, fullscreen, 'desktop'],
] as const) {
  test(`messageNav draws no buttons ${name}`, { options: { messageNav: true } }, async ($, on) => {
    engine(on)
    const ui = await $.ui.mount({ plugin: 'prismantis', surface, component: 'AbovePrompt', props, viewport })
    expect(await ui.find({ key: 'nav-up' })).toBeUndefined()
    expect(await ui.find({ text: /^engine$/ })).toBeDefined()
    await ui.unmount()
  })
}

test('messageNav leaves out the engine\'s empty band beneath its row', { options: { messageNav: true } }, async ($, on) => {
  on('ui.render', () => ({ type: 'engine', ref: 1 }) as never)
  const ui = await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'AbovePrompt', props: band, viewport: fullscreen })
  expect(JSON.stringify(await ui.drawn())).not.toContain('"engine"')
  expect(await ui.find({ key: 'nav-up' })).toBeDefined()
  await ui.unmount()
})

test('after /clear messageNav reads the transcript of the session that follows', { options: { messageNav: true } }, async ($, on) => {
  engine(on)
  mock.env(on, { CLAUDE_CONFIG_DIR: '/cfg' })
  let id = 'old'
  on('session.id', () => ({ value: id }))
  on('session.root', () => ({ value: '/work' }))
  on('session.cwd', () => ({ value: '/work' }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('fs.exists', () => ({ value: true }))
  const reads: string[] = []
  on('fs.read', (_$, e) => (reads.push(e.path), { value: transcript(SESSION) }))
  const draw = async () => (await $.ui.mount({ plugin: 'prismantis', surface: 'terminal', component: 'AbovePrompt', props: band, viewport: fullscreen })).unmount()
  await draw()
  await draw()
  await $.session.end({ reason: 'clear', sessionId: 'old', resume: { id: 'old' } })
  id = 'new'
  await draw()
  expect(reads).toEqual(['/cfg/projects/-work/old.jsonl', '/cfg/projects/-work/new.jsonl'])
})
