import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { fake, HOME, T0 } from '../test/fake.ts'
import { docsWritten, heard, leave, QUIET_MS, resetCheck, toolCalled, toolUsed, turnEnd, turnStarted, why } from './check.ts'
import { empty, parseDoc } from './rules.ts'
import { useTool } from './view.ts'

const SID = 'sid-00000001'
const NEW = 'sid-00000002'
const P = `${HOME}/.claude/overview/${SID}.json`
const ans = (add: string[] = [], done: string[] = []) => JSON.stringify({ add: add.map(text => ({ kind: 'you', text })), done })
const PERSON = { kind: 'composer' }
const PLUGIN = { kind: 'plugin', name: 'pings' }
const list = (items: object[] = [], more: object = {}) => JSON.stringify({ v: 2, about: empty().about, n: 9, items, ...more })
const row = (id: string, text: string, more: object = {}) => ({ id, kind: 'you', text, at: T0, ...more })

type F = ReturnType<typeof fake>
function setup() {
  const f = fake()
  const lands: { sid: string; added: string[] }[] = []
  const landed = async (sid: string, _doc: unknown, added: string[]) => void lands.push({ sid, added })
  // One turn of the main loop as the hooks run it. A plugin's message is framed by the time its turn starts.
  const turn = (text = 'go on', o: { origin?: { kind: string }; tool?: boolean } = {}) => {
    const origin = o.origin ?? PERSON
    heard({ origin, text })
    turnStarted(origin.kind === 'plugin' ? `The pings plugin sent a message:\n${text}` : text)
    if (o.tool === true) toolCalled('engine')
    turnEnd(f.$, landed)
  }
  return { ...f, lands, landed, turn }
}
const doc = (f: F, sid = SID) => parseDoc(f.h.files.get(P.replace(SID, sid))?.text ?? '')
const due = (f: F) => f.h.timers.map(t => t.at - T0)

beforeEach(resetCheck)

test('two quiet minutes after a counted turn: one fork at low effort, its rows land, the time is stamped and the fork is counted', async () => {
  const f = setup()
  f.file(P, list([row('t1', 'Merge PR 11')]))
  f.h.answers.push(ans(['Reload each VS Code window'], ['t1']))
  f.turn('please fix the build')
  assert.deepEqual(due(f), [QUIET_MS])
  assert.equal(QUIET_MS, 120_000)
  await f.timers()
  assert.deepEqual(f.h.forks.map(r => r.effort), ['low'])
  assert.match(f.h.prompts[0]!, /<open_items>\nt1 \[you\] \(added by you \d\d:\d\d\) Merge PR 11\n<\/open_items>\n\n<closed_items>\n\(none\)\n<\/closed_items>$/)
  assert.deepEqual(doc(f)?.items.map(i => [i.text, i.done?.by]), [['Merge PR 11', 'claude'], ['Reload each VS Code window', undefined]])
  assert.equal(doc(f)?.checked, T0 + QUIET_MS)
  assert.deepEqual(doc(f)?.spend, { checks: 1, skips: 0, in: 6100, out: 200 })
  assert.deepEqual(f.lands, [{ sid: SID, added: ['t10'] }])
})

test("a plugin's turn with no tool use does not count: it starts no fork and does not move one that waits", async () => {
  const f = setup()
  f.turn('Ping: reply with just "OK."', { origin: PLUGIN })
  assert.deepEqual(due(f), [])
  f.turn('go on')
  f.h.now += 60_000
  f.turn('Ping: reply with just "OK."', { origin: PLUGIN })
  // This plugin's own message never comes by prompt.submit.
  turnStarted('The overview plugin sent a message:\nThe person clicked rows.')
  turnEnd(f.$, f.landed)
  assert.deepEqual(due(f), [QUIET_MS])
})

test("what counts: the person, another session, a turn the engine starts, and a plugin's turn in which Claude used a tool", async () => {
  for (const [name, o] of [['person', { origin: PERSON }], ['phone', { origin: { kind: 'bridge' } }], ['session', { origin: { kind: 'peer' } }], ['background task', { origin: { kind: 'task-notification' } }],
    ['scheduled', { origin: { kind: 'scheduled-trigger' } }], ['plugin with a tool', { origin: PLUGIN, tool: true }]] as const) {
    resetCheck()
    const f = setup()
    f.turn('x', o)
    assert.deepEqual(due(f), [QUIET_MS], name)
  }
  resetCheck()
  const f = setup()
  turnStarted('The overview plugin sent a message:\nThe person pressed reload.')
  toolCalled('engine')
  turnEnd(f.$, f.landed)
  assert.deepEqual(due(f), [QUIET_MS], "this plugin's own turn with a tool")
})

test("a message delivered into a plugin's running turn makes it count; one queued behind it keeps counting for its own turn", async () => {
  const f = setup()
  turnStarted('The pings plugin sent a message:\nPing')
  heard({ origin: PLUGIN, text: 'Ping again', turnId: 'x1' })
  turnEnd(f.$, f.landed)
  assert.deepEqual(due(f), [])
  turnStarted('The pings plugin sent a message:\nPing')
  heard({ origin: PERSON, text: 'also fix the date', turnId: 'x2' })
  turnEnd(f.$, f.landed)
  assert.deepEqual(due(f), [QUIET_MS])
  resetCheck()
  const g = setup()
  heard({ origin: PERSON, text: 'fix the date' })
  turnStarted('The pings plugin sent a message:\nPing')
  turnEnd(g.$, g.landed)
  assert.deepEqual(due(g), [])
  turnStarted('fix the date')
  turnEnd(g.$, g.landed)
  assert.deepEqual(due(g), [QUIET_MS])
})

test("a person's message typed into a running turn also counts the turn it starts, when the engine queues it", async () => {
  const f = setup()
  turnStarted('The pings plugin sent a message:\nPing')
  heard({ origin: PERSON, text: 'which one would you take?', turnId: 'x1' })
  turnEnd(f.$, f.landed)
  await f.timers()
  assert.equal(f.h.forks.length, 1)
  turnStarted('which one would you take?')
  turnEnd(f.$, f.landed)
  assert.deepEqual(due(f), [f.h.now - T0 + QUIET_MS])
})

test("a slash command or skill the person runs counts, though its turn starts with the command's tags and not the line typed", () => {
  for (const [line, name, args] of [['/hello there friend', 'hello', 'there friend'], ['/lab-skill', 'lab-skill', '']] as const) {
    resetCheck()
    const f = setup()
    heard({ origin: PERSON, text: line, command: { name } })
    turnStarted(`<command-message>${name}</command-message>\n<command-name>/${name}</command-name>${args === '' ? '' : `\n<command-args>${args}</command-args>`}`)
    turnEnd(f.$, f.landed)
    assert.deepEqual(due(f), [QUIET_MS], line)
  }
  resetCheck()
  const g = setup()
  heard({ origin: PERSON, text: '/model opus', command: { name: 'model' } })
  turnStarted('The pings plugin sent a message:\nPing')
  turnEnd(g.$, g.landed)
  assert.deepEqual(due(g), [], "a command that starts no turn does not make the next one count")
})

test("a tool another plugin calls itself does not make a plugin's turn count", () => {
  const f = setup()
  turnStarted('The pings plugin sent a message:\nPing')
  toolCalled('pings')
  turnEnd(f.$, f.landed)
  assert.deepEqual(due(f), [])
  turnStarted('The pings plugin sent a message:\nPing')
  toolCalled('engine')
  turnEnd(f.$, f.landed)
  assert.deepEqual(due(f), [QUIET_MS])
})

test('the same words queued twice count both turns they start', async () => {
  const f = setup()
  turnStarted('The pings plugin sent a message:\nPing')
  heard({ origin: PERSON, text: 'continue', turnId: 'x1' })
  heard({ origin: PERSON, text: 'continue', turnId: 'x1' })
  for (let i = 0; i < 2; i++) {
    turnEnd(f.$, f.landed)
    await f.timers()
    turnStarted('continue')
  }
  turnEnd(f.$, f.landed)
  assert.deepEqual(due(f), [f.h.now - T0 + QUIET_MS])
})

test('the fork is told the rows closed last, so a settled one does not come back', async () => {
  const f = setup()
  f.file(P, list([row('t1', 'Merge PR 11'), row('t2', 'Run the install', { done: { by: 'you', at: f.h.now } })]))
  f.turn('one')
  await f.timers()
  assert.match(f.h.prompts[0]!, /<open_items>\nt1 \[you\][^\n]*Merge PR 11\n<\/open_items>/)
  assert.match(f.h.prompts[0]!, /<closed_items>\n\[you\] \(closed by the person \d\d:\d\d\) Run the install\n<\/closed_items>/)
})

test('a counted turn starts the wait anew: none runs while it works, one after it', async () => {
  const f = setup()
  f.turn('one')
  heard({ origin: PERSON, text: 'two' })
  turnStarted('two')
  assert.deepEqual(due(f), [])
  f.h.now += 500_000
  turnEnd(f.$, f.landed)
  assert.deepEqual(due(f), [500_000 + QUIET_MS])
  f.turn('three', { origin: PLUGIN, tool: true })
  assert.deepEqual(due(f), [500_000 + QUIET_MS])
  assert.equal(f.h.timers.length, 1)
})

test('no fork when the agent changed rows since the last check; the quiet spell after the next counted turn has one', async () => {
  const f = setup()
  f.turn('one')
  toolUsed()
  await f.timers()
  assert.equal(f.h.forks.length, 0)
  f.turn('ping', { origin: PLUGIN })
  await f.timers()
  assert.equal(f.h.forks.length, 0)
  f.turn('two')
  await f.timers()
  assert.equal(f.h.forks.length, 1)
})

test('no fork, nothing written, when the overview is off, unreadable or not in VS Code, or the prompt cache is not warm', async () => {
  for (const [name, set] of [
    ['off', (f: F) => f.file(P, list([], { off: true }))],
    ['unreadable', (f: F) => f.file(P, 'not json')],
    ['terminal', (f: F) => void (f.h.surfaces = ['terminal'])],
    ['cold', (f: F) => void (f.h.isWarm = false)],
    ['no cache yet', (f: F) => void (f.h.isWarm = undefined)],
  ] as const) {
    resetCheck()
    const f = setup()
    set(f)
    const before = f.h.files.get(P)?.text
    f.turn('hello')
    await f.timers()
    assert.equal(f.h.forks.length, 0, name)
    assert.equal(f.h.files.get(P)?.text, before, name)
  }
})

test('a fork that answers nothing, or not in the right shape, changes no row and is not asked again', async () => {
  for (const [name, answer] of [['nothing', undefined], ['not json', 'sorry'], ['wrong shape', '{"add":[{"kind":"file","text":"x"}],"done":[]}'], ['half', '{"add":[],']] as const) {
    resetCheck()
    const f = setup()
    f.file(P, list([row('t1', 'Merge PR 11')]))
    f.h.answers.push(answer)
    f.turn('hello')
    await f.timers()
    assert.equal(f.h.forks.length, 1, name)
    assert.deepEqual(doc(f)?.items, [row('t1', 'Merge PR 11')], name)
    assert.equal(doc(f)?.checked, undefined, name)
    assert.equal(doc(f)?.late, undefined, name)
    assert.deepEqual([doc(f)?.spend?.checks, doc(f)?.spend?.skips], [1, 1], name)
  }
})

test('an answer with no change stamps the time and counts as a fork that changed no row; a fenced answer is read', async () => {
  const f = setup()
  f.file(P, list([row('t1', 'Merge PR 11')]))
  f.h.answers.push(ans(), `\`\`\`json\n${ans(['Reload'])}\n\`\`\`\n`)
  f.turn('one')
  await f.timers()
  assert.equal(doc(f)?.checked, f.h.now)
  assert.deepEqual(doc(f)?.spend, { checks: 1, skips: 1, in: 6100, out: 200 })
  f.turn('two')
  await f.timers()
  assert.deepEqual(doc(f)?.items.map(i => i.text), ['Merge PR 11', 'Reload'])
  assert.deepEqual(doc(f)?.spend, { checks: 2, skips: 1, in: 12200, out: 400 })
})

test('nothing to fork: no request was made, so nothing is counted or written', async () => {
  const f = setup()
  f.h.isForkable = false
  f.turn('one')
  await f.timers()
  assert.equal(f.h.files.has(P), false)
})

test('after /clear the answer still lands in the chat it was asked in', async () => {
  const f = setup()
  f.h.answers.push(() => ((f.h.sid = NEW), leave(), ans(['Merge PR 11'])))
  f.turn('one')
  await f.timers()
  assert.deepEqual(doc(f)?.items.map(i => i.text), ['Merge PR 11'])
  assert.equal(doc(f, NEW), undefined)
})

test('/clear ends the wait: the new chat is not forked before a turn of its own counts', async () => {
  const f = setup()
  f.turn('one')
  leave()
  assert.deepEqual(due(f), [])
  f.turn('ping', { origin: PLUGIN })
  await f.timers()
  assert.equal(f.h.forks.length, 0)
})

test('/overview off typed while the fork runs wins: nothing lands', async () => {
  const f = setup()
  const off = list([], { off: true })
  f.h.answers.push(() => (f.file(P, off), ans(['Merge PR 11'])))
  f.turn('one')
  await f.timers()
  assert.equal(f.h.files.get(P)?.text, off)
  assert.deepEqual(f.lands, [])
})

test('a row the agent changed while the fork ran wins over the answer', async () => {
  const f = setup()
  f.file(P, list([row('t1', 'Merge PR 11')]))
  f.h.answers.push(async () => {
    await useTool(f.$, { update: [{ id: 't1', text: 'Merge PR 11 after the review' }] })
    return ans([], ['t1'])
  })
  f.turn('one')
  await f.timers()
  assert.deepEqual(doc(f)?.items.map(i => [i.text, i.done]), [['Merge PR 11 after the review', undefined]])
})

test('a row the fork wrote is masked and links no document, whatever it names', async () => {
  const f = setup()
  f.h.answers.push(JSON.stringify({ add: [{ kind: 'you', text: `Rotate sk-${'S3CRET'.repeat(5)}`, doc: '/etc/notes.md' }], done: [] }))
  f.turn('one')
  await f.timers()
  assert.deepEqual(doc(f)?.items, [{ id: 't1', kind: 'you', text: 'Rotate [REDACTED]', at: f.h.now }])
})

test('the documents a row may link to: written by the main agent in this chat, with a write tool that did not fail', async () => {
  const f = setup()
  const write = (file_path: string, more: object = {}) => ({ tool: 'Write', input: { file_path }, ...more })
  f.say('assistant', 'Writing.', [write('/w/plan.md'), { ...write('/w/a.html'), tool: 'Edit' }, write('/w/failed.md', { isError: true }), write('/w/run.sh'), { ...write('/w/read.md'), tool: 'Read' }])
  assert.deepEqual(await docsWritten(f.$), ['/w/plan.md', '/w/a.html'])
})

test('why: each reason, as the list shows it', async () => {
  const f = setup()
  const d = empty()
  assert.equal(await why(f.$, SID, d), undefined)
  assert.equal(await why(f.$, 'bad id', d), 'badId')
  assert.equal(await why(f.$, SID, { ...d, off: true }), 'person')
  f.h.surfaces = ['terminal']
  assert.equal(await why(f.$, SID, d), 'surface')
})
