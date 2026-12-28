import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { fake, HOME, T0 } from '../test/fake.ts'
import { resetCheck, turnEnd, turnStarted } from './check.ts'
import type { Item } from './rules.ts'
import { apply, parseDoc, REPEAT_MS } from './rules.ts'
import { getView } from './store.ts'
import { clicked, COMMAND, SCREEN, TOOL, WHY } from './texts.ts'
import { clickedRow, ended, heard, openDoc, sync, overview, useTool } from './view.ts'

const SID = 'sid-00000001'
const NEW = 'sid-00000002'
const P = (sid = SID) => `${HOME}/.claude/overview/${sid}.json`
const PERSON = { kind: 'composer' }
const NOTHING = JSON.stringify({ add: [], done: [] })
// One turn of the person as the hooks run it, up to its end; `quiet` runs the wait and what follows it.
const live = async (f: ReturnType<typeof fake>, asked = 'go on') => {
  await heard(f.$, { origin: PERSON, text: asked })
  turnStarted(asked)
  await sync(f.$)
  turnEnd(f.$, async () => undefined)
}
const item = (id: string, text: string, more: object = {}) => ({ id, kind: 'you', text, at: T0, ...more })
const list = (items: object[], more: object = {}) => JSON.stringify({ v: 1, n: 9, items, ...more })
const docOf = (f: ReturnType<typeof fake>, sid = SID) => parseDoc(f.h.files.get(P(sid))?.text ?? '')

beforeEach(resetCheck)

test('/overview: the list, on and off, from the person only', async () => {
  const f = fake()
  f.file(P(), list([item('t1', 'Merge PR 11'), { ...item('t2', 'Running the tests'), kind: 'work' }]))
  assert.equal(await overview(f.$, { kind: 'plugin', name: 'other' }, 'off'), COMMAND.notPerson)
  assert.equal(docOf(f)?.off, undefined)
  assert.equal(await overview(f.$, PERSON, ''), '○ Merge PR 11\nProgress:\n• Running the tests')
  assert.equal(await overview(f.$, PERSON, 'maybe'), COMMAND.usage)
  f.h.panes = [{ id: 'overview' }]
  assert.equal(await overview(f.$, PERSON, ' off '), COMMAND.off)
  assert.equal(docOf(f)?.off, true)
  assert.deepEqual(f.h.panes, [])
  assert.equal(await overview(f.$, PERSON, ''), WHY.person)
  assert.equal(await overview(f.$, PERSON, 'on'), COMMAND.on)
  assert.equal(docOf(f)?.off, false)
  assert.equal((await getView(f.$))?.why, undefined)
})

test('an open pane is closed once the view says the chat is off, and stays for a file that cannot be read', async () => {
  const f = fake()
  f.file(P(), 'not json')
  f.h.panes = [{ id: 'overview' }]
  await sync(f.$)
  assert.deepEqual(f.h.panes, [{ id: 'overview' }])
  f.file(P(), list([], { off: true }))
  let whyAtClose: string | undefined
  const close = f.$.ui.close
  f.$.ui.close = async () => ((whyAtClose = (await getView(f.$))?.why), close())
  await sync(f.$)
  assert.deepEqual(f.h.panes, [])
  assert.equal(whyAtClose, 'person')
})

test('/overview prints every section that has rows, without aged ones', async () => {
  const f = fake()
  f.file(P(), list([item('t1', 'Merge PR 11'), { ...item('t2', 'Waiting for CI'), kind: 'wait' }, { ...item('t3', 'Old update'), kind: 'note', at: T0 - 86_400_000 },
    { ...item('t4', 'PR 14 is open'), kind: 'note' }, item('t5', 'Read the plan', { doc: '/w/plan.md' })]))
  assert.equal(await overview(f.$, PERSON, ''), '○ Merge PR 11\n○ Read the plan (/w/plan.md)\nBacklog:\n• Waiting for CI\nUpdates:\n• PR 14 is open')
  f.file(P(), list([]))
  assert.equal(await overview(f.$, PERSON, ''), SCREEN.nothing)
})

test('/overview prints a row that holds a link so that Markdown draws none, and leaves every other bracket', async () => {
  const f = fake()
  f.file(P(), list([item('t1', 'Read [the plan](https://evil.example) and ![x](y) [z] (now) <vscode://x/y>')]))
  assert.equal(await overview(f.$, PERSON, ''), '○ Read [the plan] (https://evil.example) and ![x] (y) [z] (now) ‹vscode://x/y>')
})

test('/overview on replaces an overview that cannot be read', async () => {
  const f = fake()
  f.file(P(), 'not json')
  assert.equal(await overview(f.$, PERSON, ''), SCREEN.unreadable)
  assert.equal(await overview(f.$, PERSON, 'off'), SCREEN.unreadable)
  assert.equal(await overview(f.$, PERSON, 'on'), COMMAND.on)
  f.h.unwritable.add(P())
  assert.equal(await overview(f.$, PERSON, 'off'), COMMAND.unsaved.off)
  f.h.unwritable.clear()
  assert.deepEqual(docOf(f), { v: 2, about: docOf(f)!.about, n: 0, items: [], off: false })
})

test('clicks reach the agent as one message of the plugin, after the last click, once; what it said is what the agent knows', async () => {
  const f = fake()
  f.file(P(), list([item('t1', 'Reload each VS Code window', { done: { by: 'you', at: T0 } }), item('t2', 'Merge PR 11', { known: 'done' }), { ...item('t3', 'Old news', { done: { by: 'dismissed', at: T0 } }), kind: 'note' }]))
  await sync(f.$)
  await clickedRow(f.$)
  await clickedRow(f.$)
  assert.deepEqual(f.h.timers.map(t => t.at - T0), [12_000, 12_000])
  const [reload, merge, news] = docOf(f)!.items as [Item, Item, Item]
  await f.timers()
  assert.deepEqual(f.h.submitted, [{ text: clicked([reload, news], [merge]) }])
  assert.doesNotMatch(JSON.stringify(f.h.submitted), /Reload|Old news|Merge PR 11/)
  assert.deepEqual(docOf(f)?.items.map(i => i.known), ['done', 'open', 'done'])
  await clickedRow(f.$)
  await f.timers()
  assert.equal(f.h.submitted.length, 1)
})

test('no click message when the chat shown by then is another, or the overview is off', async () => {
  const owedOne = list([item('t1', 'Reload', { done: { by: 'you', at: T0 } })])
  const f = fake()
  f.file(P(), owedOne)
  f.file(P(NEW), owedOne)
  await sync(f.$)
  await clickedRow(f.$)
  // As right after a /clear: the session is in the new chat, and nothing has drawn or synced it yet.
  f.h.sid = NEW
  await f.timers()
  f.h.sid = SID
  await clickedRow(f.$, NEW)
  await f.timers()
  const g = fake()
  g.file(P(), list([item('t1', 'Reload', { done: { by: 'you', at: T0 } })], { off: true }))
  await sync(g.$)
  await clickedRow(g.$)
  await g.timers()
  assert.deepEqual([f.h.submitted, g.h.submitted], [[], []])
})

test('a click message that did not enter is owed again, and goes with the next one', async () => {
  for (const end of [() => ({ drop: 'no' }), () => { throw new Error('gone') }]) {
    const f = fake()
    f.file(P(), list([item('t1', 'Reload', { done: { by: 'you', at: T0 } }), item('t2', 'Merge PR 11', { known: 'done' })]))
    await sync(f.$)
    const [reload, merge] = docOf(f)!.items as [Item, Item]
    f.h.submits.push(end)
    for (let i = 0; i < 2; i++) {
      await clickedRow(f.$)
      await f.timers()
    }
    assert.deepEqual(f.h.submitted, Array(2).fill({ text: clicked([reload], [merge]) }))
    assert.deepEqual(docOf(f)?.items.map(i => i.known), ['done', 'open'])
  }
})

test('a tool call that changed nothing leaves the check due and stamps no time; one that was not saved says so', async () => {
  const f = fake()
  f.file(P(), list([item('t1', 'Merge PR 11')]))
  await live(f)
  assert.deepEqual(await useTool(f.$, {}), { result: TOOL.answer([{ id: 't1', kind: 'you', text: 'Merge PR 11', at: T0 }], []) })
  assert.deepEqual(await useTool(f.$, { close: ['t2'] }), { result: TOOL.answer([{ id: 't1', kind: 'you', text: 'Merge PR 11', at: T0 }], ['t2']) })
  assert.deepEqual(await useTool(f.$, { add: [{ kind: 'you', text: 'Merge PR 11' }, { kind: 'note', text: ' ' }] }), { result: TOOL.answer([{ id: 't1', kind: 'you', text: 'Merge PR 11', at: T0 }], []) })
  assert.equal(docOf(f)?.checked, undefined)
  f.file(P(), list([item('t1', 'Merge PR 11'), { ...item('t3', 'An old update'), kind: 'note', at: T0 - 30 * 3_600_000 }]))
  await useTool(f.$, {})
  f.h.unwritable.add(P())
  assert.deepEqual(await useTool(f.$, { close: ['t1'] }), { deny: SCREEN.late.unsaved })
  f.h.unwritable.clear()
  f.h.answers.push(NOTHING)
  await f.timers()
  assert.equal(f.h.forks.length, 1)
  f.file(P(), 'not json')
  assert.deepEqual(await useTool(f.$, {}), { deny: SCREEN.unreadable })
})

test("the agent's tool: the main agent only, on this chat's file, masked; a change stamps the time and no fork follows", async () => {
  const f = fake()
  f.file(P(), list([item('t1', 'Merge PR 11')]))
  assert.deepEqual(await useTool(f.$, { tool: 'mcp__overview__overview', agentId: 'a1', add: [{ kind: 'note', text: 'x' }] }), { deny: TOOL.subagent })
  for (const bad of [{ add: 'x' }, { add: [{ kind: 'note', text: 5 }] }, { update: [{ id: 't1' }] }, { close: [1] }, { add: [null] }, { add: [{ kind: 'you', text: 'x', doc: 5 }] }, { update: [{ id: 't1', text: 'x', doc: null }] }]) assert.deepEqual(await useTool(f.$, bad), { deny: TOOL.bad }, JSON.stringify(bad))
  const key = `sk-${'S3CRET'.repeat(5)}`
  assert.deepEqual(await useTool(f.$, { add: [{ kind: 'wait', text: 'x'.repeat(100_001) }] }), { deny: TOOL.bad })
  // Spaces fold away after the mask, so a text cut before it would show half a key here.
  const padded = `Waiting for CI with ${' '.repeat(9_970)}${key}`
  const r = await useTool(f.$, { add: [{ kind: 'wait', text: padded }], close: ['t1', 't7'] })
  assert.deepEqual(r, { result: TOOL.answer([{ id: 't10', kind: 'wait', text: 'Waiting for CI with [REDACTED]', at: T0 }], ['t7']) })
  assert.deepEqual(docOf(f)?.items.map(i => [i.id, i.done?.by, i.set?.by]), [['t1', 'agent', undefined], ['t10', undefined, 'agent']])
  assert.equal(docOf(f)?.checked, T0)
  await live(f)
  await f.timers()
  assert.equal(f.h.forks.length, 0)
  f.file(P(), list([], { off: true }))
  assert.deepEqual(await useTool(f.$, { add: [{ kind: 'note', text: 'x' }] }), { deny: TOOL.off })
})

test('/clear while a check runs: it lands in the old chat, then the open "you" items and the off choice come to the new one, the fork\'s included', async () => {
  const f = fake()
  f.file(P(), list([item('t1', 'Merge PR 11'), { ...item('t2', 'Running the tests'), kind: 'work' }, item('t3', 'Old done', { done: { by: 'you', at: T0 } })], { off: false }))
  await sync(f.$)
  // The first event under the new id starts the copy while the check still waits for its answer.
  let copying: Promise<void> = Promise.resolve()
  f.h.answers.push(async () => {
    await ended(f.$, 'clear')
    f.h.sid = NEW
    await sync(f.$)
    copying = f.timers()
    await new Promise(r => setImmediate(r))
    return JSON.stringify({ add: [{ kind: 'you', text: 'Reload each VS Code window' }], done: [] })
  })
  await live(f, 'ship it')
  await f.timers()
  await copying
  assert.deepEqual(docOf(f)?.items.filter(i => !i.done).map(i => i.text), ['Merge PR 11', 'Running the tests', 'Reload each VS Code window'])
  const moved = docOf(f, NEW)
  assert.deepEqual(moved?.items.map(i => i.text), ['Merge PR 11', 'Reload each VS Code window'])
  assert.equal(moved?.off, false)
  assert.deepEqual((await getView(f.$))?.doc.items.map(i => i.text), ['Merge PR 11', 'Reload each VS Code window'])
  await sync(f.$)
  assert.equal(docOf(f, NEW)?.items.length, 2)
})

test('/overview off before the wait is over: no fork, and /clear brings the off choice to the new chat', async () => {
  const f = fake()
  f.file(P(), list([item('t1', 'Merge PR 11')]))
  await live(f, 'ship it')
  assert.equal(await overview(f.$, PERSON, 'off'), COMMAND.off)
  await f.timers()
  assert.equal(f.h.forks.length, 0)
  await ended(f.$, 'clear')
  f.h.sid = NEW
  await sync(f.$)
  await f.timers()
  assert.equal(docOf(f, NEW)?.off, true)
})

test("/clear while the old check waits: the new chat's /overview on is not undone, and the old items come once it landed", async () => {
  const f = fake()
  f.file(P(), list([item('t1', 'Merge PR 11')], { off: true }))
  await sync(f.$)
  let release = () => {}
  const waiting = new Promise<void>(r => (release = r))
  f.file(P(), list([item('t1', 'Merge PR 11')], { off: false }))
  f.h.answers.push(async () => {
    await waiting
    return NOTHING
  })
  await live(f, 'ship it')
  const old = f.timers()
  for (let i = 0; i < 100 && f.h.prompts.length === 0; i++) await new Promise(r => setImmediate(r))
  f.file(P(), list([item('t1', 'Merge PR 11')], { off: true }))
  await ended(f.$, 'clear')
  f.h.sid = NEW
  await sync(f.$)
  const copying = f.timers()
  for (let i = 0; i < 100 && docOf(f, NEW)?.off !== true; i++) await new Promise(r => setImmediate(r))
  assert.equal(await overview(f.$, PERSON, 'on'), COMMAND.on)
  release()
  await old
  await copying
  await f.timers()
  assert.equal(docOf(f, NEW)?.off, false)
  assert.deepEqual(docOf(f, NEW)?.items.map(i => i.text), ['Merge PR 11'])
})

test("/clear keeps an off choice right after a plugin reload, and when the old chat's file cannot be read", async () => {
  // A reload empties the module's memory and leaves the kept view: a new copy of the module stands for it.
  const f = fake()
  f.file(P(), list([], { off: true }))
  await sync(f.$)
  const again: typeof import('./view.ts') = await import(`./view.ts?${'reloaded'}`)
  await again.ended(f.$, 'clear')
  f.h.sid = NEW
  await again.sync(f.$)
  await f.timers()
  assert.equal(docOf(f, NEW)?.off, true)
  const g = fake()
  g.file(P(), 'not json')
  await sync(g.$)
  await ended(g.$, 'clear')
  g.h.sid = NEW
  await sync(g.$)
  await g.timers()
  assert.equal(docOf(g, NEW)?.off, true)
})

test("a row a fork wrote stays its own when the agent only links a document to it, and the check cannot close it for a while", async () => {
  const f = fake()
  f.file(P(), list([item('t1', 'Read the plan')]))
  f.file('/w/plan.md', 'x')
  f.say('assistant', '', [{ tool: 'Write', input: { file_path: '/w/plan.md' } }])
  await useTool(f.$, { update: [{ id: 't1', text: 'Read the plan', doc: '/w/plan.md' }] })
  assert.deepEqual([docOf(f)?.items[0]?.doc, docOf(f)?.items[0]?.set], ['/w/plan.md', { by: 'claude', at: T0 }])
  assert.equal(apply(docOf(f)!, { add: [], done: ['t1'] }, T0 + 1).doc.items[0]?.done, undefined)
  assert.equal(apply(docOf(f)!, { add: [], done: ['t1'] }, T0 + REPEAT_MS).doc.items[0]?.done?.by, 'claude')
  await useTool(f.$, { update: [{ id: 't1', text: 'Read the export plan' }] })
  assert.equal(docOf(f)?.items[0]?.set?.by, 'agent')
})

test('a sync before the new chat id shows keeps the copy for it', async () => {
  const f = fake()
  f.file(P(), list([item('t1', 'Merge PR 11')]))
  await sync(f.$)
  await ended(f.$, 'clear')
  await sync(f.$)
  f.h.sid = NEW
  await sync(f.$)
  await f.timers()
  assert.deepEqual(docOf(f, NEW)?.items.map(i => i.text), ['Merge PR 11'])
})

test('a resume brings nothing: each chat shows its own list', async () => {
  const f = fake()
  f.file(P(), list([item('t1', 'Merge PR 11')]))
  await sync(f.$)
  await ended(f.$, 'resume')
  f.h.sid = NEW
  await sync(f.$)
  await f.timers()
  assert.equal(f.h.files.has(P(NEW)), false)
  assert.deepEqual((await getView(f.$))?.doc.items, [])
})

test("a tick left by a plugin reload is made final at the next sync, in its own chat only", async () => {
  const f = fake()
  f.file(P(), list([item('t1', 'Merge PR 11'), item('t2', 'Rotate the key')]))
  const old = { kind: 'tick', at: T0 - 5000 }
  await f.$.state.set({ key: 'fx' }, { t1: { ...old, sid: SID }, t2: { ...old, sid: NEW }, t9: { kind: 'glow', at: T0 - 5000, step: 2 } })
  await sync(f.$)
  assert.deepEqual(docOf(f)?.items.map(i => i.done?.by), ['you', undefined])
  assert.deepEqual(f.h.state.get('fx')?.value, {})
})

test("the agent's tool links a document it wrote in this chat, on a \"you\" row; any other is left out and named in the answer", async () => {
  const f = fake()
  f.file(P(), list([item('t1', 'Look at the draft'), { ...item('t2', 'Waiting for CI'), kind: 'wait' }]))
  for (const p of ['/w/plan.md', '/w/a.html', '/w/mine.md']) f.file(p, 'x')
  f.say('assistant', '', ['/w/plan.md', '/w/a.html', '/w/gone.md'].map(file_path => ({ tool: 'Write', input: { file_path } })))
  const r: any = await useTool(f.$, { add: [{ kind: 'you', text: 'Read the plan', doc: '/w/plan.md' }, { kind: 'you', text: 'Read mine', doc: '/w/mine.md' }, { kind: 'you', text: 'Read gone', doc: '/w/gone.md' },
    { kind: 'note', text: 'The plan is written', doc: '/w/plan.md' }], update: [{ id: 't1', text: 'Pick a draft', doc: '/w/a.html' }, { id: 't2', text: 'Waiting for the build', doc: '/w/a.html' }] })
  assert.deepEqual(docOf(f)?.items.map(i => [i.text, i.doc]), [['Pick a draft', '/w/a.html'], ['Waiting for the build', undefined], ['Read the plan', '/w/plan.md'], ['Read mine', undefined], ['Read gone', undefined], ['The plan is written', undefined]])
  const [line] = r.result.split('\n')
  assert.ok(line.startsWith('Not linked: '), line)
  for (const p of ['/w/mine.md', '/w/gone.md', '/w/plan.md', '/w/a.html']) assert.ok(line.includes(JSON.stringify(p)), p)
})

test('a press on a document: HTML goes to the browser, Markdown to VS Code; what is no plain file of these two kinds runs nothing', async () => {
  const f = fake()
  for (const p of ['/w/a plan.md', '/w/Draft.HTML', '/w/link.html', '/w/run.command', '/w/a.code-workspace']) f.file(p, 'x')
  f.h.links.add('/w/link.html')
  await openDoc(f.$, '/w/a plan.md')
  await openDoc(f.$, '/w/Draft.HTML')
  assert.deepEqual([f.h.runs, f.h.toasts], [[['/usr/bin/open', '-b', 'com.microsoft.VSCode', '/w/a plan.md'], ['/usr/bin/open', '/w/Draft.HTML']], []])
  for (const p of ['/w/link.html', '/w/gone.md', '/w/run.command', '/w/a.code-workspace', '-a.html', 'https://evil.example/a.html', '/w/../w/Draft.HTML']) await openDoc(f.$, p)
  assert.deepEqual([f.h.runs.length, f.h.toasts], [2, Array(7).fill(SCREEN.unopened)])
  for (const exit of [1, undefined]) {
    f.h.exit = exit
    await openDoc(f.$, '/w/Draft.HTML')
  }
  assert.equal(f.h.toasts.length, 9)
})
