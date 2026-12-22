import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { fake, HOME, T0 } from '../test/fake.ts'
import { hear, resetCheck, turnEnd } from './check.ts'
import type { Item } from './rules.ts'
import { apply, parseDoc, REPEAT_MS } from './rules.ts'
import { getView } from './store.ts'
import { clicked, COMMAND, SCREEN, TOOL, WHY } from './texts.ts'
import { clickedRow, ended, heard, openDoc, sync, overview, useTool } from './view.ts'

const SID = 'sid-00000001'
const NEW = 'sid-00000002'
const P = (sid = SID) => `${HOME}/.claude/overview/${sid}.json`
const PERSON = { kind: 'composer' }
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
  await f.$.state.set({ key: 'cursor' }, { sid: SID, uuid: 'u9' })
  assert.equal(await overview(f.$, PERSON, ' off '), COMMAND.off)
  assert.equal(docOf(f)?.off, true)
  assert.deepEqual(f.h.panes, [])
  assert.equal(f.h.state.get('cursor')?.value, null)
  assert.equal(await overview(f.$, PERSON, ''), WHY.person)
  assert.equal(await overview(f.$, PERSON, 'on'), COMMAND.on)
  assert.equal(docOf(f)?.off, false)
  assert.equal((await getView(f.$))?.why, undefined)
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

test('a tool call that changed nothing leaves the turn to the model; one that was not saved says so', async () => {
  const f = fake()
  f.file(P(), list([item('t1', 'Merge PR 11')]))
  assert.deepEqual(await useTool(f.$, {}), { result: TOOL.answer([{ id: 't1', kind: 'you', text: 'Merge PR 11', at: T0 }], []) })
  assert.deepEqual(await useTool(f.$, { close: ['t2'] }), { result: TOOL.answer([{ id: 't1', kind: 'you', text: 'Merge PR 11', at: T0 }], ['t2']) })
  assert.deepEqual(await useTool(f.$, { add: [{ kind: 'you', text: 'Merge PR 11' }, { kind: 'note', text: ' ' }] }), { result: TOOL.answer([{ id: 't1', kind: 'you', text: 'Merge PR 11', at: T0 }], []) })
  f.file(P(), list([item('t1', 'Merge PR 11'), { ...item('t3', 'An old update'), kind: 'note', at: T0 - 30 * 3_600_000 }]))
  await useTool(f.$, {})
  f.h.unwritable.add(P())
  assert.deepEqual(await useTool(f.$, { close: ['t1'] }), { deny: SCREEN.late.unsaved })
  f.h.unwritable.clear()
  hear({ origin: PERSON, text: 'go on' })
  f.say('assistant', 'Done.')
  f.h.answers.push(JSON.stringify({ add: [], done: [] }))
  await turnEnd(f.$, { reason: 'answer' }, 'Done.', async () => undefined)
  await f.timers()
  assert.equal(f.h.prompts.length, 1)
  f.file(P(), 'not json')
  assert.deepEqual(await useTool(f.$, {}), { deny: SCREEN.unreadable })
})

test("the agent's tool: the main agent only, on this chat's file, masked; the turn after it calls no model", async () => {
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
  hear({ origin: PERSON, text: 'go on' })
  f.say('assistant', 'Done.')
  await turnEnd(f.$, { reason: 'answer' }, 'Done.', async () => undefined)
  await f.timers()
  assert.equal(f.h.prompts.length, 0)
  f.file(P(), list([], { off: true }))
  assert.deepEqual(await useTool(f.$, { add: [{ kind: 'note', text: 'x' }] }), { deny: TOOL.off })
})

test('/clear while a check runs: it lands in the old chat, then the open "you" items and the off choice come to the new one, the last turn\'s included', async () => {
  const f = fake()
  f.file(P(), list([item('t1', 'Merge PR 11'), { ...item('t2', 'Running the tests'), kind: 'work' }, item('t3', 'Old done', { done: { by: 'you', at: T0 } })], { off: false }))
  await sync(f.$)
  hear({ origin: PERSON, text: 'ship it' })
  f.say('assistant', 'Shipped. Reload each VS Code window.')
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
  await turnEnd(f.$, { reason: 'answer' }, 'Shipped. Reload each VS Code window.', async () => undefined)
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

test("after /clear the old chat's messages are forgotten: the new chat's check never sends them", async () => {
  const f = fake()
  await sync(f.$)
  hear({ origin: PERSON, text: 'old chat words' })
  await ended(f.$, 'clear')
  f.h.sid = NEW
  await sync(f.$)
  await f.timers()
  hear({ origin: PERSON, text: 'new chat words' })
  f.say('assistant', 'answer')
  f.h.answers.push(JSON.stringify({ add: [], done: [] }))
  await turnEnd(f.$, { reason: 'answer' }, 'answer', async () => undefined)
  await f.timers()
  assert.doesNotMatch(f.h.prompts[0]!, /old chat words/)
  assert.match(f.h.prompts[0]!, /new chat words/)
})

test('/overview off, then /clear while the old check still waits: the new chat is off before its first check', async () => {
  const f = fake()
  f.file(P(), list([item('t1', 'Merge PR 11')]))
  await sync(f.$)
  hear({ origin: PERSON, text: 'ship it' })
  f.say('assistant', 'Shipped.')
  let release = () => {}
  const waiting = new Promise<void>(r => (release = r))
  f.h.answers.push(async () => {
    await waiting
    return JSON.stringify({ add: [], done: [] })
  })
  await turnEnd(f.$, { reason: 'answer' }, 'Shipped.', async () => undefined)
  const old = f.timers()
  await new Promise(r => setImmediate(r))
  assert.equal(await overview(f.$, PERSON, 'off'), COMMAND.off)
  await ended(f.$, 'clear')
  f.h.sid = NEW
  await sync(f.$)
  // The copy runs beside the old check, as the engine's timers do; the new chat's turn ends once its first step landed.
  const copying = f.timers()
  for (let i = 0; i < 100 && docOf(f, NEW)?.off !== true; i++) await new Promise(r => setImmediate(r))
  hear({ origin: PERSON, text: 'new chat words' })
  f.say('assistant', 'new chat answer')
  f.h.answers.push(JSON.stringify({ add: [], done: [] }))
  await turnEnd(f.$, { reason: 'answer' }, 'new chat answer', async () => undefined)
  release()
  await old
  await copying
  await f.timers()
  assert.equal(docOf(f, NEW)?.off, true)
  assert.equal(f.h.prompts.length, 1)
})

test("/clear while the old check waits: the new chat's /overview on is not undone, and the old items come once it landed", async () => {
  const f = fake()
  f.file(P(), list([item('t1', 'Merge PR 11')], { off: true }))
  await sync(f.$)
  let release = () => {}
  const waiting = new Promise<void>(r => (release = r))
  f.file(P(), list([item('t1', 'Merge PR 11')], { off: false }))
  f.say('assistant', 'Shipped.')
  f.h.answers.push(async () => {
    await waiting
    return JSON.stringify({ add: [], done: [] })
  })
  await turnEnd(f.$, { reason: 'answer' }, 'Shipped.', async () => undefined)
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

test('a message typed while the chat may not send is never sent, even when that changes before its turn ends', async () => {
  const f = fake()
  f.h.surfaces = ['terminal']
  await f.$.state.set({ key: 'cursor' }, { sid: SID, uuid: 'u1' })
  await heard(f.$, { origin: PERSON, text: 'secret typed while off' })
  assert.equal(f.h.state.get('cursor')?.value, null)
  // A slash command starts a turn too, so it drops the cursor as well.
  await f.$.state.set({ key: 'cursor' }, { sid: SID, uuid: 'u1' })
  await heard(f.$, { origin: PERSON, text: '/review', command: 'review' })
  assert.equal(f.h.state.get('cursor')?.value, null)
  f.h.surfaces = ['vscode']
  f.say('assistant', 'answer')
  f.h.answers.push(JSON.stringify({ add: [], done: [] }))
  await turnEnd(f.$, { reason: 'answer' }, 'answer', async () => undefined)
  await f.timers()
  assert.doesNotMatch(f.h.prompts[0] ?? '', /secret typed while off/)
})

type F = ReturnType<typeof fake>
// One turn as the hooks run it: the message is heard, then Claude's text, the sync at the turn's end and the check it wants.
const live = async (f: ReturnType<typeof fake>, asked: string, said: string, o: { origin?: object; reason?: string; atEnd?: () => void } = {}) => {
  await heard(f.$, { origin: o.origin ?? PERSON, text: asked })
  f.say('user', asked)
  f.say('assistant', said)
  o.atEnd?.()
  await sync(f.$)
  await turnEnd(f.$, { reason: o.reason ?? 'answer' }, said, async () => undefined)
}
const NOTHING = JSON.stringify({ add: [], done: [] })

test('/overview off, a turn and /overview on, all while a check waits for the model: that turn is never sent, whatever the check finds', async () => {
  for (const [name, isFirst, answer] of [['answered', false, NOTHING], ['the first check', true, NOTHING], ['failed', false, 'not json']] as const) {
    resetCheck()
    const f = fake()
    if (!isFirst) {
      f.h.answers.push(NOTHING)
      await live(f, 'one', 'first')
      await f.timers()
    }
    f.h.answers.push(async () => {
      await overview(f.$, PERSON, 'off')
      await live(f, 'my password is hunter2', 'written while off')
      await overview(f.$, PERSON, 'on')
      return answer
    })
    await live(f, 'two', 'second')
    await f.timers()
    // A failed try is not asked again once the overview was off.
    const n = isFirst ? 1 : 2
    assert.equal(f.h.prompts.length, n, name)
    f.h.answers.push(NOTHING)
    await live(f, 'three', 'third')
    await f.timers()
    assert.equal(f.h.prompts.length, n + 1, name)
    assert.doesNotMatch(f.h.prompts.join('\n'), /hunter2|written while off/, name)
    assert.match(f.h.prompts.at(-1)!, /<starting_message from="person">\nthree\n[\s\S]*<claude_wrote>\nthird\n/, name)
  }
})

test('leaving VS Code in a turn, right at its end: that turn is never sent, though it starts no check itself', async () => {
  const PING = { asked: 'Reply with just "OK."', said: 'OK.', origin: { kind: 'plugin', name: 'pings' } }
  for (const [name, t] of [['an echo', PING], ['interrupted', { asked: 'go on', said: 'half', reason: 'aborted' }]] as const) {
    resetCheck()
    const f = fake()
    f.h.answers.push(NOTHING, NOTHING)
    await live(f, 'one', 'first')
    await f.timers()
    await live(f, t.asked, t.said, { ...t, atEnd: () => (f.say('assistant', 'written outside VS Code'), void (f.h.surfaces = ['terminal'])) })
    f.h.surfaces = ['vscode']
    await live(f, 'two', 'second')
    await f.timers()
    assert.equal(f.h.prompts.length, 2, name)
    assert.doesNotMatch(f.h.prompts[1]!, /written outside VS Code/, name)
    assert.match(f.h.prompts[1]!, /<claude_wrote>\nsecond\n/, name)
  }
})

test('sending stops and starts again in the middle of a turn, while the check of the one before waits: nothing of that time is sent', async () => {
  for (const [name, stop, start] of [['off and on', (f: F) => overview(f.$, PERSON, 'off'), (f: F) => overview(f.$, PERSON, 'on')],
    ['leaving VS Code, seen by one message', async (f: F) => ((f.h.surfaces = ['terminal']), heard(f.$, { origin: PERSON, text: 'my password is hunter2' })), async (f: F) => void (f.h.surfaces = ['vscode'])]] as const) {
    resetCheck()
    const f = fake()
    f.h.answers.push(NOTHING, async () => {
      await heard(f.$, { origin: PERSON, text: 'three' })
      await stop(f)
      f.say('assistant', 'written meanwhile')
      await start(f)
      return NOTHING
    }, NOTHING)
    await live(f, 'one', 'first')
    await f.timers()
    await live(f, 'two', 'second')
    await f.timers()
    f.say('assistant', 'third')
    await sync(f.$)
    await turnEnd(f.$, { reason: 'answer' }, 'third', async () => undefined)
    await f.timers()
    assert.equal(f.h.prompts.length, 3, name)
    assert.doesNotMatch(f.h.prompts[2]!, /written meanwhile|hunter2/, name)
    assert.match(f.h.prompts[2]!, /<claude_wrote>\nthird\n/, name)
  }
})

test('a check that starts while /overview off is being written sends nothing', async () => {
  const f = fake()
  await live(f, 'one', 'first')
  const write = f.$.fs.write
  f.$.fs.write = async (...a: Parameters<typeof write>) => {
    // The check of the turn before runs whole, with the file still on.
    f.$.fs.write = write
    await f.timers()
    return write(...a)
  }
  f.h.answers.push(NOTHING)
  await overview(f.$, PERSON, 'off')
  assert.deepEqual([f.h.prompts.length, docOf(f)?.off], [0, true])
})

test('a turn that ends while /overview off is being written is not sent either, though its check read the file before', async () => {
  const f = fake()
  await sync(f.$)
  const [write, messages] = [f.$.fs.write, f.$.session.messages]
  let release = () => {}
  const held = new Promise<void>(r => (release = r))
  let check: Promise<void> = Promise.resolve()
  f.$.fs.write = async (...a: Parameters<typeof write>) => {
    f.$.fs.write = write
    await live(f, 'one', 'first')
    // Its check has read the file, still on, once it asks for the transcript.
    const reached = new Promise<void>(r => (f.$.session.messages = async (...m: Parameters<typeof messages>) => (r(), await held, messages(...m))))
    check = f.timers()
    await reached
    return write(...a)
  }
  f.h.answers.push(NOTHING)
  await overview(f.$, PERSON, 'off')
  release()
  await check
  assert.deepEqual([f.h.prompts.length, docOf(f)?.off], [0, true])
})

test('/overview off is written even when the check cannot forget', async () => {
  const f = fake()
  await sync(f.$)
  const set = f.$.state.set
  let n = 0
  f.$.state.set = async (...a: Parameters<typeof set>) => {
    if (a[0].key === 'cursor' && n++ === 0) throw new Error('no')
    return set(...a)
  }
  assert.equal(await overview(f.$, PERSON, 'off'), COMMAND.off)
  assert.equal(docOf(f)?.off, true)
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

test("a row the small model wrote stays its own when the agent only links a document to it, and the check cannot close it for a while", async () => {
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

test('a message whose turn ended while the overview was off starts nothing in a later check', async () => {
  const f = fake()
  await heard(f.$, { origin: PERSON, text: 'two' })
  await overview(f.$, PERSON, 'off')
  await sync(f.$)
  await turnEnd(f.$, { reason: 'answer' }, 'second', async () => undefined)
  await overview(f.$, PERSON, 'on')
  f.h.answers.push(NOTHING)
  await live(f, 'three', 'third')
  await f.timers()
  assert.equal(f.h.prompts.length, 1)
  assert.match(f.h.prompts[0]!, /<starting_message from="person">\nthree\n/)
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
