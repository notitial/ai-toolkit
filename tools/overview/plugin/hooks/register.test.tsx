import { expect, mock, test } from 'claude-code/testing'
import { fake } from '../test/fake.ts'
import { empty } from './rules.ts'
import { register } from './register.tsx'
import { COMMAND } from './texts.ts'

const SID = 'sid-00000001'
const FILE = `/t/${SID}.json`
const T0 = 1_800_000_000_000
const LIST = {
  v: 1,
  n: 4,
  items: [
    { id: 't1', kind: 'you', text: 'Answer the question in the chat: pull the merged commit now?', at: T0 },
    { id: 't2', kind: 'you', text: 'Reload each VS Code window', at: T0 },
    { id: 't3', kind: 'work', text: 'Running the test suite', at: T0 },
    { id: 't4', kind: 'you', text: 'Merge PR 11', at: T0, done: { by: 'claude', at: T0 } },
  ],
}
const props = { title: 'Overview', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} } as any
const pane = (surface: 'vscode' | 'mobile' = 'vscode') => ({ plugin: 'overview', component: 'Pane', requestId: 'overview', surface, props }) as any
const above = (isFullscreen: boolean, surface: 'vscode' | 'mobile' = 'vscode') => ({ plugin: 'overview', component: 'AbovePrompt', surface, props: {}, viewport: { columns: 120, rows: 40, isFullscreen } }) as any
const btn = (id: string) => ({ type: 'Button', key: `btn:${id}` }) as const

// The world beneath the plugin: its files with versions, this chat, the panes, and a fork that answers `answer`.
function world(on: any, list: unknown = LIST) {
  const clock = mock.clock(on, { now: T0 })
  mock.env(on, { HOME: '/Users/x', OVERVIEW_DIR: '/t' })
  let version = 0
  const w = { files: new Map<string, { text: string; version: number }>(), panes: [] as any[], answer: '{"add":[],"done":[]}', rows: [] as any[], opened: 0, isWarm: true, sid: SID, surfaces: ['vscode'], submitted: [] as any[], ran: [] as any[], commands: [] as any[], asked: 0, writes: 0, minutes: 0, isDropping: false }
  const put = (p: string, text: string) => w.files.set(p, { text, version: ++version })
  if (list !== undefined) put(FILE, JSON.stringify(list))
  on('session.id', () => ({ value: w.sid }))
  on('session.surfaces', () => ({ value: w.surfaces }))
  on('process.run', (_$: any, e: any) => (w.ran.push(e.argv), { value: { exitCode: 0, stdout: '', stderr: '' } }))
  on('session.redact', (_$: any, e: any) => ({ value: e.text }))
  on('session.messages', () => ({ value: w.rows }))
  on('session.usage', () => ({ value: { promptCache: { isWarm: w.isWarm } } }))
  on('model.fork', () => (w.asked += 1, { value: { isAnswered: true, text: w.answer, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }))
  on('turn.start', (_$: any, e: any) => ({ turnId: e.turnId }))
  on('state.set', (_$: any, e: any, next: any) => ((w.minutes += e.key === 'minute' ? 1 : 0), next(e)))
  on('turn.complete', (_$: any, e: any) => ({ text: e.answer }))
  on('command.list', () => ({ value: w.commands }))
  on('ui.panes', () => ({ value: w.panes }))
  on('ui.open', () => ((w.opened += 1), (w.panes = [{ id: 'overview', plugin: 'overview', title: 'Overview', isShown: true, isFocused: false, isPlaced: true }]), { value: { isPlaced: true } }))
  on('ui.close', () => ((w.panes = []), { value: undefined }))
  on('fs.stat', (_$: any, e: any) => {
    const f = w.files.get(e.path)
    return f === undefined ? { deny: `nothing at ${e.path}` } : { value: { kind: 'file', size: f.text.length, mtimeMs: 0, isLink: false, version: f.version } }
  })
  on('fs.exists', (_$: any, e: any) => ({ value: w.files.has(e.path) }))
  on('fs.read', (_$: any, e: any) => (w.files.has(e.path) ? { value: w.files.get(e.path)!.text } : { deny: 'ENOENT' }))
  on('fs.write', (_$: any, e: any) => {
    const at = w.files.get(e.path)?.version ?? 0
    if (e.ifVersion !== undefined && e.ifVersion !== at) return { value: { isSet: false, version: at } }
    w.writes += 1
    put(e.path, e.text)
    return { value: { isSet: true, version } }
  })
  on('fs.list', () => ({ deny: 'ENOENT' }))
  on('prompt.submit', (_$: any, e: any) => (w.submitted.push(e), w.isDropping ? { drop: 'stopped' } : { text: e.text }))
  const doc = () => JSON.parse(w.files.get(FILE)!.text)
  return { clock, w, put, doc }
}
// Mounts the list and lets its first sync land.
async function mountList($: any, clock: any, surface: 'vscode' | 'mobile' = 'vscode') {
  const ui = await $.ui.mount(pane(surface))
  await clock.advance(1)
  return ui
}

test('a settled item stays, fades, then sits under Done as closed by the person', async ($, on) => {
  const { clock, doc } = world(on)
  const ui = await mountList($, clock)
  const row = async () => (await ui.find({ type: 'Text', text: /pull the merged/ }))?.props
  expect((await ui.find(btn('t1')))?.text).toBe('✓')
  expect((await row())?.strikethrough).toBe(false)
  await ui.press({ key: 'btn:t1' })
  expect((await row())?.strikethrough).toBe(true)
  await clock.advance(1400)
  expect((await row())?.color).toBe('text')
  await clock.advance(150)
  expect((await row())?.color).toBe('#888888cc')
  await clock.advance(1000)
  expect(await ui.find(btn('t1'))).toBe(undefined)
  expect(doc().items[0].done.by).toBe('you')
  expect(await ui.find({ type: 'Text', text: 'Done (2), 1 by Claude' })).toBeDefined()
  await ui.unmount()
})

test('a second press in that time keeps the item; an older press never ends a newer one', async ($, on) => {
  const { clock, doc } = world(on)
  const ui = await mountList($, clock)
  const row = async () => (await ui.find({ type: 'Text', text: /pull the merged/ }))?.props
  await ui.press({ key: 'btn:t1' })
  await clock.advance(1000)
  await ui.press({ key: 'btn:t1' })
  await clock.advance(5000)
  expect((await row())?.strikethrough).toBe(false)
  await ui.press({ key: 'btn:t1' })
  await clock.advance(1000)
  await ui.press({ key: 'btn:t1' })
  await clock.advance(100)
  await ui.press({ key: 'btn:t1' })
  await clock.advance(1400)
  expect((await row())?.strikethrough).toBe(true)
  expect((await row())?.color).toBe('text')
  expect(doc().items[0].done).toBe(undefined)
  await ui.unmount()
})

test('one button per row: it settles a row that needs nobody at once, brings a done one back, and never closes what the check closed meanwhile', async ($, on) => {
  const { clock, doc, put } = world(on)
  const ui = await mountList($, clock)
  expect((await ui.find(btn('t3')))?.text).toBe('✕')
  await ui.press({ key: 'btn:t3' })
  expect(doc().items[2].done.by).toBe('you')
  expect((await ui.find({ type: 'Button', key: 'fold' }))?.text).toBe('Show')
  expect(await ui.find(btn('t4'))).toBe(undefined)
  await ui.press({ key: 'fold' })
  expect((await ui.find({ type: 'Button', key: 'fold' }))?.text).toBe('Hide')
  expect(await ui.find({ type: 'Text', text: 'Merge PR 11 · by Claude' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Running the test suite · by you' })).toBeDefined()
  expect((await ui.find(btn('t4')))?.text).toBe('↩\ufe0e')
  await ui.press({ key: 'btn:t4' })
  expect(doc().items[3].done).toBe(undefined)
  await ui.press({ key: 'btn:t2' })
  put(FILE, JSON.stringify({ ...doc(), items: doc().items.map((i: any) => (i.id === 't2' ? { ...i, done: { by: 'claude', at: T0 + 1 } } : i)) }))
  await clock.advance(3000)
  expect(doc().items[1].done.by).toBe('claude')
  await ui.unmount()
})

test('nothing open: "Active" keeps its place and says so, the other sections and Done are not drawn', async ($, on) => {
  const { clock } = world(on, { v: 1, n: 0, items: [] })
  const ui = await mountList($, clock)
  for (const t of ['Active', 'Nothing right now', 'Not checked yet']) expect(await ui.find({ type: 'Text', text: t })).toBeDefined()
  for (const t of [/^Progress/, /^Backlog/, /^Updates/, /^Done/]) expect(await ui.find({ type: 'Text', text: t })).toBe(undefined)
  expect((await ui.find({ type: 'Button' }))?.key).toBe('reload')
  await ui.unmount()
})

test('the times move on by themselves, with no model call and no file written, from one timer that ends once the pane is no longer drawn', async ($, on) => {
  const { clock, w } = world(on, { ...LIST, v: 2, about: '', checked: T0 - 120_000 })
  const ui = await mountList($, clock)
  const before = [w.asked, w.writes]
  expect(await ui.find({ type: 'Text', text: 'Checked 2 min ago' })).toBeDefined()
  expect(await ui.find({ type: 'Svg' })).toBe(undefined)
  expect(await ui.find({ type: 'Text', text: /^now$/ })).toBeDefined()
  for (let i = 0; i < 4; i++) await ui.press({ key: 'fold' })
  await clock.advance(60_000)
  expect(w.minutes).toBe(1)
  expect(await ui.find({ type: 'Text', text: 'Checked 3 min ago' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^now$/ })).toBe(undefined)
  expect(await ui.find({ type: 'Text', text: '1 min' })).toBeDefined()
  await clock.advance(60_000)
  expect(w.minutes).toBe(2)
  expect(await ui.find({ type: 'Text', text: 'Checked 4 min ago' })).toBeDefined()
  expect([w.asked, w.writes]).toEqual(before)
  await ui.unmount()
  await clock.advance(600_000)
  expect(w.minutes).toBe(3)
})

// The engine's test cannot close a pane, so the two hooks are called by hand.
test('closing the pane cancels its timer', async () => {
  const hooks: Record<string, any> = {}
  ;(register as any)((name: string, match: any, hook: any) => (hooks[`${name} ${match?.component ?? ''}`.trim()] = hook ?? match))
  const { $, h } = fake()
  const live = new Set<number>()
  let n = 0
  Object.assign($.clock, { after: () => ((id: number) => (live.add(id), { cancel: () => live.delete(id) }))(++n) })
  Object.assign($.ui, { resolve: () => ({ Box: 'Box', Text: 'Text', Button: 'Button', Markdown: 'Markdown' }) })
  h.state.set('view', { value: { sid: SID, doc: empty() }, version: 1 })
  for (let i = 0; i < 3; i++) await hooks['ui.render Pane']($, { surface: 'vscode' }, () => undefined)
  expect(live.size).toBe(1)
  await hooks['ui.close']($, { origin: { kind: 'person' } }, () => undefined)
  expect(live.size).toBe(0)
})

test('off: the list says why and draws no line', async ($, on) => {
  const { clock } = world(on, { ...LIST, off: true })
  const ui = await mountList($, clock)
  expect(await ui.find({ type: 'Text', text: 'Off for this chat. /overview on switches it on.' })).toBeDefined()
  expect(await ui.find(btn('t1'))).toBe(undefined)
  const a = await $.ui.mount(above(false))
  expect(await a.find({ type: 'Button', key: 'show' })).toBe(undefined)
  await a.unmount()
  await ui.unmount()
})

test('a chat switched off from outside: the next message closes the open pane, which stays shut until /overview on', async ($, on) => {
  const { clock, w, put } = world(on)
  const wide = await $.ui.mount(above(true))
  await clock.advance(1)
  await clock.advance(1)
  expect(w.panes.length).toBe(1)
  put(FILE, JSON.stringify({ v: 2, n: 0, items: [], off: true }))
  await $.prompt.submit({ text: 'go on', origin: { kind: 'composer' } } as any)
  await clock.advance(5)
  expect(w.panes).toEqual([])
  expect(w.opened).toBe(1)
  await $.command.run({ command: 'overview', args: 'on', origin: { kind: 'composer' } } as any)
  await clock.advance(5)
  expect(w.panes.length).toBe(1)
  await wide.unmount()
})

test('wide: the list opens by itself and no line; narrow: it closes and the line shows; never both', async ($, on) => {
  const { clock, w } = world(on)
  const wide = await $.ui.mount(above(true))
  await clock.advance(1)
  await clock.advance(1)
  expect(w.opened).toBe(1)
  expect(await wide.find({ type: 'Button', key: 'show' })).toBe(undefined)
  await wide.unmount()
  const narrow = await $.ui.mount(above(false))
  await clock.advance(1)
  expect(w.panes).toEqual([])
  expect((await narrow.find({ type: 'Button', key: 'show' }))?.text).toBe('2 need you')
  await narrow.press({ key: 'show' })
  expect(w.panes.length).toBe(1)
  expect(await narrow.find({ type: 'Button', key: 'show' })).toBe(undefined)
  await narrow.unmount()
})

test('whether the list is open is read from the engine at each sync, so a reload cannot leave it wrong', async ($, on) => {
  const { clock, w } = world(on)
  const wide = await $.ui.mount(above(true))
  await clock.advance(1)
  await clock.advance(1)
  await wide.unmount()
  w.panes = []
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'x1', reason: 'aborted' } as any)
  const narrow = await $.ui.mount(above(false))
  expect((await narrow.find({ type: 'Button', key: 'show' }))?.text).toBe('2 need you')
  await narrow.unmount()
})

test('mobile: no pane, nothing opened; the line only, as plain text', async ($, on) => {
  const { clock, w } = world(on)
  await (await mountList($, clock)).unmount()
  const ui = await mountList($, clock, 'mobile')
  expect(await ui.find(btn('t1'))).toBe(undefined)
  const a = await $.ui.mount(above(true, 'mobile'))
  await clock.advance(5)
  expect(w.opened).toBe(0)
  expect(await a.find({ type: 'Button', key: 'show' })).toBe(undefined)
  expect(await a.find({ type: 'Text', text: '2 need you' })).toBeDefined()
  await a.unmount()
  await ui.unmount()
})

test('a terminal draws the pane too', async ($, on) => {
  const { clock } = world(on)
  const ui = await $.ui.mount({ ...pane(), surface: 'terminal' })
  await clock.advance(1)
  expect(await ui.find({ type: 'Text', text: 'Not checked yet' })).toBeDefined()
  expect((await ui.find(btn('t1')))?.text).toBe('✓')
  await ui.unmount()
})

test('the sections: one per kind with rows, how long ago only on a row that needs the person, a document as a link on its row, the time of the last check', async ($, on) => {
  const at = T0 - 3_600_000
  const { clock, w, put } = world(on, { v: 2, about: '', checked: T0, n: 8, items: [
    { id: 't1', kind: 'you', text: 'Pick a look for the export page', doc: "/Users/x/my_proj/it's (v2)/my_look a+b @x (1).html", at },
    { id: 't2', kind: 'wait', text: 'Waiting for CI on PR 14', at },
    { id: 't3', kind: 'note', text: 'PR 14 is open and its checks pass', at },
    { id: 't4', kind: 'note', text: 'An update from yesterday', at: T0 - 86_400_000 },
    { id: 't5', kind: 'you', text: 'Read [this](https://evil.example)', at },
    { id: 't7', kind: 'note', text: 'An old closed update', at: T0 - 86_400_000, done: { by: 'agent', at: T0 - 86_000_000 } },
    { id: 't8', kind: 'work', text: 'Closed by the agent', at, done: { by: 'agent', at } },
    { id: 't6', kind: 'wait', text: 'Closed with the old button', at: T0 - 86_400_000, done: { by: 'dismissed', at: T0 - 7_200_000 } },
  ] })
  const narrow = await $.ui.mount(above(false))
  await clock.advance(1)
  expect((await narrow.find({ type: 'Button', key: 'show' }))?.text).toBe('2 need you · 1 update')
  await narrow.unmount()
  const ui = await mountList($, clock)
  for (const t of ['Active (2)', 'Backlog (1)', 'Updates (1)', 'Pick a look for the export page', 'Read [this](https://evil.example)', '1 h', 'Checked just now', 'Done (2), 1 by Claude']) expect(await ui.find({ type: 'Text', text: t })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Progress/ })).toBe(undefined)
  expect((await ui.findAll({ type: 'Text', text: '1 h' })).length).toBe(2)
  expect(await ui.find({ type: 'Text', text: 'An update from yesterday' })).toBe(undefined)
  expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe("[my\\_look a+b \\@x (1).html](file:///Users/x/my_proj/it's%20%28v2%29/my_look%20a+b%20@x%20%281%29.html)")
  expect(await ui.find({ type: 'Markdown', key: 'open:t5' })).toBe(undefined)
  put("/Users/x/my_proj/it's (v2)/my_look a+b @x (1).html", 'x')
  await ui.press({ key: 'open:t1', link: { href: 'file:///elsewhere.md' } })
  expect(w.ran).toEqual([['/usr/bin/open', "/Users/x/my_proj/it's (v2)/my_look a+b @x (1).html"]])
  await ui.press({ key: 'btn:t3' })
  expect(await ui.find({ type: 'Text', text: 'PR 14 is open and its checks pass' })).toBe(undefined)
  await ui.press({ key: 'fold' })
  for (const t of ['Closed by the agent · by Claude', 'Closed with the old button · by you']) expect(await ui.find({ type: 'Text', text: t })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '2 h' })).toBe(undefined)
  await ui.press({ key: 'btn:t1' })
  await clock.advance(3000)
  expect(await ui.find({ type: 'Text', text: 'Pick a look for the export page · by you' })).toBeDefined()
  expect(await ui.find({ type: 'Markdown' })).toBe(undefined)
  await ui.unmount()
})

test('the clicks reach the agent as one message of the plugin, 12 seconds after the last', async ($, on) => {
  const { clock, w, doc } = world(on)
  const ui = await mountList($, clock)
  await ui.press({ key: 'btn:t2' })
  await clock.advance(6000)
  await ui.press({ key: 'btn:t3' })
  await clock.advance(11_000)
  expect(w.submitted.length).toBe(0)
  await clock.advance(1500)
  expect(w.submitted.length).toBe(1)
  expect(w.submitted[0].text).toMatch(/settled these, [^\n]*:\n- t2 \[you\]\n- t3 \[work\]\nA click is a note/)
  expect(w.submitted[0].text).not.toMatch(/Reload each VS Code window|Running the test suite/)
  expect(w.submitted[0].origin).toEqual({ kind: 'plugin', name: 'overview' })
  expect(doc().items.slice(0, 3).map((i: any) => i.known)).toEqual([undefined, 'done', 'done'])
  await ui.unmount()
})

test("the agent's tool: registered in front, served for the main agent, refused for a subagent", async ($, on) => {
  const { clock, doc } = world(on)
  const specs: any[] = []
  on('command.register', () => ({ value: { command: 'overview' } }))
  on('tool.register', (_$: any, e: any) => (specs.push(e), { value: { tool: `mcp__overview__${e.name}` } }))
  on('session.start', () => ({ cwd: '/t' }))
  await $.session.start({ source: 'startup', cwd: '/t' } as any)
  await clock.advance(1)
  expect(specs.map(s => [s.name, s.isDeferred])).toEqual([['overview', false]])
  const r: any = await $.tool.run({ tool: 'mcp__overview__overview', tool_use_id: 'c1', add: [{ kind: 'note', text: 'PR 14 is open' }], close: ['t3'] } as any)
  expect(r.result).toMatch(/^Open rows \(notes[^\n]*\nt1 \[you\][\s\S]*t5 \[note\] "PR 14 is open"$/)
  expect(doc().items.find((i: any) => i.id === 't3').done.by).toBe('agent')
  const s: any = await $.tool.run({ tool: 'mcp__overview__overview', tool_use_id: 'c2', agentId: 'a1', add: [] } as any)
  expect(s.deny).toBe("Only the chat's own agent keeps its overview.")
})

test("two minutes after the person's turn the fork lands and the new item glows, then settles", async ($, on) => {
  const { clock, w, doc } = world(on)
  const ui = await mountList($, clock)
  w.answer = JSON.stringify({ add: [{ kind: 'you', text: 'Look at the new export button' }], done: [] })
  await $.prompt.submit({ text: 'add the export button', origin: { kind: 'composer' } } as any)
  await $.turn.start({ text: 'add the export button', turnId: 'x1' } as any)
  await $.turn.complete({ answer: 'Look at the new export button.', durationMs: 1, isAborted: false, turnId: 'x1', reason: 'answer' } as any)
  await clock.advance(119_000)
  expect(w.asked).toBe(0)
  await clock.advance(1000)
  expect(doc().items.at(-1).text).toBe('Look at the new export button')
  expect((await ui.find({ type: 'Text', text: 'Look at the new export button' }))?.props.backgroundColor).toBe('#3cbcb866')
  await clock.advance(2000)
  expect((await ui.find({ type: 'Text', text: 'Look at the new export button' }))?.props.backgroundColor).toBe(undefined)
  await ui.unmount()
})

test("a plugin's turn starts a fork only when Claude used a tool in it", async ($, on) => {
  const { clock, w } = world(on)
  on('tool.call', () => ({ result: 'ok' }))
  const turn = async (turnId: string, isTool: boolean) => {
    await $.turn.start({ text: 'The pings plugin sent a message:\nPing', turnId } as any)
    if (isTool) await $.tool.call({ tool: 'Read', tool_use_id: turnId, file_path: '/w/a' } as any)
    await $.turn.complete({ answer: 'OK.', durationMs: 1, isAborted: false, turnId, reason: 'answer' } as any)
    await clock.advance(121_000)
  }
  await turn('x1', false)
  expect(w.asked).toBe(0)
  await turn('x2', true)
  expect(w.asked).toBe(1)
})

test('a tick that ends after the chat changed lands in its own chat', async ($, on) => {
  const { clock, w, doc } = world(on)
  const ui = await mountList($, clock)
  await ui.press({ key: 'btn:t2' })
  w.sid = 'sid-00000002'
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 'x1', reason: 'aborted' } as any)
  await clock.advance(3000)
  expect(doc().items[1].done.by).toBe('you')
  expect(w.files.has('/t/sid-00000002.json')).toBe(false)
  await ui.unmount()
})

test('a window that starts before VS Code is attached still opens the list once it draws', async ($, on) => {
  const { clock, w } = world(on)
  w.surfaces = []
  on('command.register', () => ({ value: { command: 'overview' } }))
  on('session.start', () => ({ cwd: '/t' }))
  await $.session.start({ source: 'startup', cwd: '/t' } as any)
  await clock.advance(1)
  w.surfaces = ['vscode']
  const wide = await $.ui.mount(above(true))
  await clock.advance(1)
  await clock.advance(1)
  expect(w.opened).toBe(1)
  await wide.unmount()
})

test('/overview that cannot be added says why: another command has the name, or adding it failed', async ($, on) => {
  const { w } = world(on)
  const toasts: string[] = []
  on('ui.toast', (_$: any, e: any) => (toasts.push(e.text), { value: undefined }))
  on('command.register', () => ({ deny: 'no' }))
  on('session.start', () => ({ cwd: '/t' }))
  w.commands = [{ name: 'overview', source: 'user' }]
  await $.session.start({ source: 'startup', cwd: '/t' } as any)
  w.commands = [{ name: 'overview', source: 'plugin' }]
  await $.session.start({ source: 'startup', cwd: '/t' } as any)
  expect(toasts).toEqual([COMMAND.taken, COMMAND.failed])
})

// One turn of the main loop that a prompt starts, then its end.
const start = ($: any, turnId: string, text: string, o: object = {}) => $.turn.start({ text, turnId, ...o } as any)
const end = ($: any, turnId: string, o: object = {}) => $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId, reason: 'aborted', ...o } as any)

test('reload asks the agent once, as the plugin, and reads "Checking…" until the turn of that message ends', async ($, on) => {
  const { clock, w } = world(on)
  const ui = await mountList($, clock)
  const says = async (t: string) => (await ui.find({ type: 'Text', text: t })) !== undefined
  expect((await ui.find({ type: 'Button', key: 'reload' }))?.text).toBe('↻')
  await Promise.all([ui.press({ key: 'reload' }), ui.press({ key: 'reload' })])
  await ui.press({ key: 'reload' })
  expect(w.submitted.length).toBe(1)
  expect(w.submitted[0].origin).toEqual({ kind: 'plugin', name: 'overview' })
  expect(w.submitted[0].text).toMatch(/^The person pressed reload[^\n]*no answer and no approval/)
  expect(w.submitted[0].text).not.toMatch(/Reload each VS Code window/)
  expect(await says('Checking…')).toBe(true)
  await end($, 'x0')
  await start($, 'x1', 'something else')
  await end($, 'x1')
  await start($, 'x2', `The overview plugin sent a message:\n${w.submitted[0].text}`)
  await start($, 'x3', w.submitted[0].text, { agentId: 'a1' })
  await end($, 'x3', { agentId: 'a1' })
  expect(await says('Checking…')).toBe(true)
  await end($, 'x2')
  expect(await says('Checking…')).toBe(false)
  expect(await says('Not checked yet')).toBe(true)
  await ui.press({ key: 'reload' })
  expect(w.submitted.length).toBe(2)
  await ui.unmount()
})

test('a reload that waited more than ten minutes behind a running turn reads "Checking…" in its own turn, and a press then sends nothing', async ($, on) => {
  const { clock, w } = world(on)
  const ui = await mountList($, clock)
  await ui.press({ key: 'reload' })
  await clock.advance(660_000)
  await end($, 'x1')
  await start($, 'x2', w.submitted[0].text)
  await clock.advance(60_000)
  expect(await ui.find({ type: 'Text', text: 'Checking…' })).toBeDefined()
  await ui.press({ key: 'reload' })
  expect(w.submitted.length).toBe(1)
  await end($, 'x2')
  expect(await ui.find({ type: 'Text', text: 'Checking…' })).toBe(undefined)
  await ui.unmount()
})

test('a look at the rows in the turn of a reload counts as the check: the time is stamped and no fork follows', async ($, on) => {
  const { clock, w } = world(on)
  on('tool.call', () => ({ result: 'ok' }))
  const ui = await mountList($, clock)
  const turn = async (id: string, text: string, isLook: boolean) => {
    await start($, id, text)
    await $.tool.call({ tool: 'Read', tool_use_id: id, file_path: '/w/a' } as any)
    if (isLook) await $.tool.run({ tool: 'mcp__overview__overview', tool_use_id: id } as any)
    await end($, id, { answer: 'The rows are right.', isAborted: false, reason: 'answer' })
    await clock.advance(121_000)
  }
  await ui.press({ key: 'reload' })
  await turn('x1', w.submitted[0].text, true)
  expect(w.asked).toBe(0)
  expect(await ui.find({ type: 'Text', text: 'Checked 2 min ago' })).toBeDefined()
  await turn('x2', 'something else', false)
  expect(w.asked).toBe(1)
  await ui.unmount()
})

test('"Checking…" is given up when the message did not enter, after ten minutes, and in another chat', async ($, on) => {
  const { clock, w } = world(on)
  w.isDropping = true
  const ui = await mountList($, clock)
  const isChecking = async () => (await ui.find({ type: 'Text', text: 'Checking…' })) !== undefined
  await ui.press({ key: 'reload' })
  expect(await isChecking()).toBe(false)
  w.isDropping = false
  await ui.press({ key: 'reload' })
  expect(await isChecking()).toBe(true)
  await clock.advance(600_000)
  expect(await isChecking()).toBe(false)
  await ui.press({ key: 'reload' })
  expect(await isChecking()).toBe(true)
  w.sid = 'sid-00000002'
  await end($, 'x9')
  expect(await isChecking()).toBe(false)
  await ui.unmount()
})

test('the standing instruction comes last in the system prompt, only where the tool is offered, and is always the same text', async ($, on) => {
  world(on)
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'Hello', scope: 'shared' }] }))
  const ask = (tools: string[]) => $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools, outputStyle: null, traits: [] } as any)
  const [a, b] = [await ask(['Read', 'mcp__overview__overview']), await ask(['mcp__overview__overview'])]
  expect(a.sections.map((s: any) => [s.id, s.scope])).toEqual([['intro', 'shared'], ['overview:keep', 'session']])
  expect(a.sections.at(-1)!.text).toMatch(/close a row in the same turn you report its result/)
  expect(b.sections.at(-1)).toEqual(a.sections.at(-1)!)
  expect((await ask(['Read'])).sections.map((s: any) => s.id)).toEqual(['intro'])
})
