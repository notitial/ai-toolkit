import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { fake, HOME } from '../test/fake.ts'
import { drop, hear, leave, resetCheck, toolUsed, turnEnd, why } from './check.ts'
import { DAY_MS, empty, parseDoc } from './rules.ts'

const SID = 'sid-00000001'
const P = `${HOME}/.claude/overview/${SID}.json`
const ans = (add: string[] = [], done: string[] = []) => JSON.stringify({ add: add.map(text => ({ kind: 'you', text })), done })
const PERSON = { kind: 'composer' }
const PLUGIN = { kind: 'plugin', name: 'pings' }
const PING = 'Ping: reply with just "OK." Use no tools.'

type F = ReturnType<typeof fake>
function setup() {
  const f = fake()
  const lands: { sid: string; added: string[] }[] = []
  const landed = async (sid: string, _doc: unknown, added: string[]) => void lands.push({ sid, added })
  // One turn: a message from `origin`, Claude's text, the turn's end, then every timer.
  const turn = async (asked: string, said: string, o: { origin?: object; reason?: string; agentId?: string } = {}) => {
    hear({ origin: o.origin ?? PERSON, text: asked })
    f.say('user', asked)
    f.say('assistant', said)
    await turnEnd(f.$, { reason: o.reason ?? 'answer', agentId: o.agentId }, said, landed)
    await f.timers()
  }
  return { ...f, lands, landed, turn }
}
const doc = (f: F) => parseDoc(f.h.files.get(P)?.text ?? '')
const cursor = (f: F) => f.h.state.get('cursor')?.value

beforeEach(resetCheck)

test("a turn's answer: the person's words and Claude's text go out once, the items land, the cursor moves", async () => {
  const f = setup()
  f.h.answers.push(ans(['Reload each VS Code window']))
  await f.turn('please fix the build', 'Fixed. Reload each VS Code window to pick it up.')
  assert.equal(f.h.prompts.length, 1)
  assert.match(f.h.prompts[0]!, /<starting_message from="person">\nplease fix the build\n/)
  assert.match(f.h.prompts[0]!, /<claude_wrote>\nFixed\. Reload each VS Code window/)
  assert.deepEqual(doc(f)?.items.map(i => i.text), ['Reload each VS Code window'])
  assert.deepEqual(f.lands, [{ sid: SID, added: ['t1'] }])
  assert.deepEqual(cursor(f), { sid: SID, uuid: 'u2' })
  f.h.answers.push(ans())
  await f.turn('next', 'Second answer.')
  assert.doesNotMatch(f.h.prompts[1]!, /Fixed\./)
  assert.match(f.h.prompts[1]!, /<claude_wrote>\nSecond answer\.\n/)
})

test('another sender: only who it is goes out; an echo of a plugin, a subagent and an interrupted turn start no check', async () => {
  const f = setup()
  f.h.answers.push(ans(), ans())
  await f.turn('Notice: something secret', 'Looked.', { origin: PLUGIN })
  assert.match(f.h.prompts[0]!, /from="plugin">\n\(a message from plugin, text left out\)/)
  await f.turn('something secret from a session', 'Read.', { origin: { kind: 'peer' } })
  assert.match(f.h.prompts[1]!, /from="other">\n\(a message from other, text left out\)/)
  assert.doesNotMatch(f.h.prompts.join(), /secret/)
  const before = f.h.files.get(P)?.text
  await f.turn(PING, 'OK.', { origin: PLUGIN })
  await f.turn('x', 'y', { agentId: 'a1' })
  await f.turn('x', 'y', { reason: 'aborted' })
  assert.equal(f.h.prompts.length, 2)
  assert.equal(f.h.files.get(P)?.text, before)
})

test("what a plugin did not dictate is checked: another answer, the same words to a person, a ping in the middle of the person's turn", async () => {
  for (const [name, said, origin] of [['another answer', 'PR 14 is green, the merge is yours.', PLUGIN], ['a person', 'OK.', PERSON]] as const) {
    resetCheck()
    const f = setup()
    f.h.answers.push(ans())
    await f.turn(PING, said, { origin })
    assert.equal(f.h.prompts.length, 1, name)
  }
  resetCheck()
  const f = setup()
  hear({ origin: PERSON, text: 'fix the build' })
  f.h.answers.push(ans())
  await f.turn(PING, 'OK.', { origin: PLUGIN })
  assert.match(f.h.prompts[0]!, /<starting_message from="person">\nfix the build\n/)
})

test('a turn that only echoed a plugin is read by the next check, and its message starts nothing there', async () => {
  const f = setup()
  f.h.answers.push(ans())
  await f.turn('one', 'first')
  f.say('assistant', 'Merge PR 14.')
  await f.turn(PING, 'OK.', { origin: PLUGIN })
  assert.deepEqual(cursor(f), { sid: SID, uuid: 'u2' })
  f.h.answers.push(ans())
  await f.turn('two', 'second')
  assert.match(f.h.prompts[1]!, /<starting_message from="person">\ntwo\n[\s\S]*<claude_wrote>\nMerge PR 14\.\n\nOK\.\n\nsecond\n/)
})

test('what Claude wrote before an echo reaches the model even when the agent keeps the overview itself in the next turn', async () => {
  const f = setup()
  f.h.answers.push(ans())
  await f.turn('one', 'first')
  f.say('assistant', 'PR 14 waits for your merge.')
  await f.turn(PING, 'OK.', { origin: PLUGIN })
  toolUsed()
  f.h.answers.push(ans(['Merge PR 14']))
  await f.turn('two', 'second')
  assert.match(f.h.prompts[1] ?? '', /PR 14 waits for your merge\./)
  assert.deepEqual(doc(f)?.items.map(i => i.text), ['Merge PR 14'])
})

test('why: each reason, as the list shows it', async () => {
  const f = setup()
  const d = empty()
  assert.equal(await why(f.$, SID, d), undefined)
  assert.equal(await why(f.$, 'bad id', d), 'badId')
  f.h.dataRules = undefined
  assert.equal(await why(f.$, SID, d), 'rules')
  f.h.dataRules = []
  assert.equal(await why(f.$, SID, { ...d, off: true }), 'person')
  f.h.surfaces = ['terminal']
  assert.equal(await why(f.$, SID, d), 'surface')
})

test('it never sends for a chat that is off, not in VS Code, or under a data rule', async () => {
  for (const [why, set] of [
    ['off', (f: F) => f.file(P, JSON.stringify({ v: 1, n: 0, items: [], off: true }))],
    ['terminal', (f: F) => (f.h.surfaces = ['terminal'])],
    ['no rules field', (f: F) => (f.h.dataRules = undefined)],
    ['a rule', (f: F) => (f.h.dataRules = ['zdr'])],
  ] as const) {
    resetCheck()
    const f = setup()
    set(f)
    f.h.answers.push(ans(['x']))
    await f.turn('hello', 'hi')
    assert.equal(f.h.prompts.length, 0, why)
  }
})

test('off, a turn, on, a turn: nothing written while it was off is ever sent', async () => {
  const f = setup()
  f.h.answers.push(ans())
  await f.turn('one', 'first answer')
  assert.deepEqual(cursor(f), { sid: SID, uuid: 'u2' })
  f.file(P, JSON.stringify({ v: 1, n: 0, items: [], off: true }))
  await f.turn('my password is hunter2', 'written while off')
  assert.equal(cursor(f), null)
  f.file(P, JSON.stringify({ v: 1, n: 0, items: [], off: false }))
  f.h.answers.push(ans())
  await f.turn('back on', 'after on')
  assert.equal(f.h.prompts.length, 2)
  assert.doesNotMatch(f.h.prompts[1]!, /written while off|hunter2/)
  assert.match(f.h.prompts[1]!, /<claude_wrote>\nafter on\n/)
})

test('a data rule, turns (an error one too), no rule: nothing of that time is ever sent', async () => {
  const f = setup()
  f.h.answers.push(ans())
  await f.turn('one', 'first answer')
  f.h.dataRules = ['zdr']
  await f.turn('my password is hunter2', 'written while off')
  assert.equal(cursor(f), null)
  const before = f.h.files.get(P)?.text
  await f.turn('secret plan', 'failed while off', { reason: 'error' })
  assert.equal(f.h.files.get(P)?.text, before)
  f.h.dataRules = []
  f.h.answers.push(ans())
  await f.turn('back on', 'after on')
  assert.equal(f.h.prompts.length, 2)
  assert.doesNotMatch(f.h.prompts[1]!, /written while off|hunter2|secret plan|failed while off/)
  assert.match(f.h.prompts[1]!, /<claude_wrote>\nafter on\n/)
})

test('/overview off typed while the model answers: nothing lands and the cursor stays dropped', async () => {
  const f = setup()
  f.h.answers.push(ans())
  await f.turn('one', 'first')
  f.h.answers.push(async () => {
    f.file(P, JSON.stringify({ v: 1, n: 0, items: [], off: true }))
    await f.$.state.set({ key: 'cursor' }, null)
    return ans(['Merge PR 11'])
  })
  await f.turn('two', 'Merge PR 11 when green.')
  assert.deepEqual(doc(f)?.items, [])
  assert.equal(cursor(f), null)
  assert.deepEqual(f.lands, [{ sid: SID, added: [] }])
})

test('a failed check: one retry, then the list says so; the cursor stays and the next check reads it all', async () => {
  const f = setup()
  f.h.answers.push(ans())
  await f.turn('one', 'first')
  f.h.answers.push('not json', undefined)
  await f.turn('please do the thing', 'did part of the thing')
  assert.equal(f.h.prompts.length, 3)
  assert.equal(doc(f)?.late, 'check')
  assert.deepEqual(f.lands.at(-1), { sid: SID, added: [] })
  assert.deepEqual(cursor(f), { sid: SID, uuid: 'u2' })
  f.h.answers.push(ans(['Check the thing']))
  await f.turn('and?', 'rest of the thing')
  assert.match(f.h.prompts[3]!, /please do the thing/)
  assert.match(f.h.prompts[3]!, /<person_also_wrote>\nand\?\n/)
  assert.match(f.h.prompts[3]!, /did part of the thing[\s\S]*rest of the thing/)
  assert.equal(doc(f)?.late, undefined)
  assert.deepEqual(cursor(f), { sid: SID, uuid: 'u6' })
})

test('an error turn marks the list as maybe out of date and sends nothing', async () => {
  const f = setup()
  await f.turn('x', 'y', { reason: 'error' })
  assert.equal(f.h.prompts.length, 0)
  assert.equal(doc(f)?.late, 'check')
  assert.deepEqual(f.lands, [{ sid: SID, added: [] }])
  const off = JSON.stringify({ v: 1, n: 0, items: [], off: true })
  f.file(P, off)
  await f.turn('x', 'y', { reason: 'error' })
  assert.equal(f.h.files.get(P)?.text, off)
})

test('a late result lands in the chat it read, not in the one shown by then', async () => {
  const f = setup()
  f.h.answers.push(() => ((f.h.sid = 'sid-00000002'), ans(['Merge PR 11'])))
  await f.turn('hi', 'Merge PR 11 when ready.')
  assert.deepEqual(doc(f)?.items.map(i => i.text), ['Merge PR 11'])
  assert.equal(f.h.files.has(`${HOME}/.claude/overview/sid-00000002.json`), false)
  assert.equal(cursor(f), undefined)
  assert.deepEqual(f.lands, [{ sid: SID, added: ['t1'] }])
})

test("a chat changed before the check reads: it reads nothing of the new chat, only the turn's final answer, and lands in its own", async () => {
  const f = setup()
  f.h.answers.push(ans())
  await f.turn('one', 'first')
  hear({ origin: PERSON, text: 'hi' })
  f.say('assistant', 'Merge PR 11.')
  await turnEnd(f.$, { reason: 'answer' }, 'Merge PR 11 when green.', f.landed)
  f.h.sid = 'sid-00000002'
  f.say('assistant', 'text of the new chat')
  f.h.answers.push(ans(['Merge PR 11']))
  await f.timers()
  assert.match(f.h.prompts[1]!, /<claude_wrote>\nMerge PR 11 when green\.\n/)
  assert.doesNotMatch(f.h.prompts[1]!, /new chat/)
  assert.deepEqual(doc(f)?.items.map(i => i.text), ['Merge PR 11'])
  assert.deepEqual(cursor(f), { sid: SID, uuid: 'u2' })
})

test('a secret across the cut is masked whole before the cut, also in an item the model wrote', async () => {
  const f = setup()
  const key = `sk-${'S3CRET'.repeat(5)}`
  const said = `${'a'.repeat(100)}${key}${'b'.repeat(11_990)}`
  f.h.answers.push(ans([`Rotate ${key}`]))
  await f.turn(`${'c'.repeat(1490)}${key}`, said)
  assert.doesNotMatch(f.h.prompts[0]!, /S3CRET|sk-/)
  assert.deepEqual(doc(f)?.items.map(i => i.text), ['Rotate [REDACTED]'])
})

test('a secret that only masking brings into the part that is sent is still masked whole', async () => {
  const f = setup()
  const key = (n: number) => `sk-${'S3CRET'.repeat(n)}`
  f.h.answers.push(ans())
  // 19,990 characters that mask down to a few, then a key across what was once cut before the mask.
  await f.turn(`${key(3331)} ${key(5)}`, 'ok')
  assert.doesNotMatch(f.h.prompts[0]!, /S3CRET|sk-/)
})

test('a deny is asked once more; a second one falls back to the final answer and a new cursor', async () => {
  const f = setup()
  f.h.answers.push(ans(), ans(), ans())
  await f.turn('one', 'first')
  f.h.denies = 1
  f.say('assistant', 'between')
  const t = f.h.now
  await f.turn('two', 'second')
  // Half a second, and the 1 ms after which a check starts.
  assert.equal(f.h.now - t, 501)
  assert.match(f.h.prompts[1]!, /<claude_wrote>\nbetween\n\nsecond\n/)
  f.say('assistant', 'lost row')
  f.h.denies = 2
  await f.turn('three', 'third')
  assert.match(f.h.prompts[2]!, /<claude_wrote>\nthird\n/)
  assert.deepEqual(cursor(f), { sid: SID, uuid: 'u8' })
})

test('quick replies: one check at a time, and those wanted meanwhile become one check that reads on from the cursor', async () => {
  const f = setup()
  f.h.answers.push(ans())
  await f.turn('one', 'first')
  f.h.answers.push(async () => {
    hear({ origin: PERSON, text: 'three' })
    f.say('user', 'three')
    f.say('assistant', 'third')
    await turnEnd(f.$, { reason: 'answer' }, 'third', f.landed)
    hear({ origin: PERSON, text: 'four' })
    f.say('user', 'four')
    f.say('assistant', 'fourth')
    await turnEnd(f.$, { reason: 'answer' }, 'fourth', f.landed)
    assert.equal(f.h.timers.length, 0)
    return ans()
  }, ans())
  await f.turn('two', 'second')
  assert.equal(f.h.prompts.length, 3)
  assert.doesNotMatch(f.h.prompts[2]!, /second/)
  assert.match(f.h.prompts[2]!, /<starting_message from="person">\nthree\n[\s\S]*<person_also_wrote>\nfour\n[\s\S]*third\n\nfourth/)
})

test('nothing new: no model call, but the cursor moves on, aged rows go and the time is stamped', async () => {
  const f = setup()
  f.h.answers.push(JSON.stringify({ add: [{ kind: 'note', text: 'PR 14 is open' }, { kind: 'wait', text: 'Waiting for CI' }], done: [] }))
  await f.turn('one', 'first')
  f.h.now += DAY_MS
  f.say('assistant', '')
  await turnEnd(f.$, { reason: 'answer' }, '', f.landed)
  await f.timers()
  assert.equal(f.h.prompts.length, 1)
  assert.deepEqual(cursor(f), { sid: SID, uuid: 'u3' })
  assert.deepEqual(doc(f)?.items.map(i => i.text), ['Waiting for CI'])
  assert.equal(doc(f)?.checked, f.h.now)
})

const write = (file_path: string, more: object = {}) => ({ tool_use_id: 'x', tool: 'Write', input: { file_path }, ...more })

const withDoc = (text: string, doc?: string, kind = 'you') => JSON.stringify({ add: [{ kind, text, doc }], done: [] })

test('a document: offered by name when the main agent wrote it in this chat with a tool that did not fail, its text names it and it is there', async () => {
  const f = setup()
  const masked = `sk-${'S3CRET'.repeat(5)}.md`
  for (const p of ['/w/old/plan.md', '/w/plan.md', '/w/a.html', '/w/notes.md', '/w/failed.md', '/w/run.sh', '/w/read.md', '/w/link.md', `/w/${masked}`]) f.file(p, 'x')
  f.h.links.add('/w/link.md')
  f.say('assistant', 'Writing.', [write('/w/old/plan.md'), write('/w/plan.md'), { ...write('/w/a.html'), tool: 'Edit' }, write('/w/notes.md'), write('/w/failed.md', { isError: true }), write('/w/run.sh'),
    write('/w/gone.md'), write('/w/link.md'), write(`/w/${masked}`), { ...write('/w/read.md'), tool: 'Read' }])
  f.h.answers.push(ans())
  await f.turn('one', 'Nothing named.')
  assert.doesNotMatch(f.h.prompts[0]!, /<documents>/)
  f.h.answers.push(withDoc('Read the plan for the export fix', 'plan.md'))
  await f.turn('two', `Please read plan.md and a.html; failed.md, run.sh, gone.md, link.md, read.md, other.md and ${masked} too.`)
  assert.match(f.h.prompts[1]!, /<documents>\nplan\.md\na\.html\n<\/documents>/)
  assert.deepEqual(doc(f)?.items.map(i => [i.text, i.doc]), [['Read the plan for the export fix', '/w/plan.md']])
})

test('a document whose name only ends another file\'s name in the text is not offered; after a folder, a quote or a bracket it is', async () => {
  for (const [said, isOffered] of [['See data.md', false], ['See my-a.md', false], ['See x_a.md', false], ['See v1.a.md', false], ['See b+a.md', false], ['See /w/a.md', true], ['See `a.md`', true], ['See data.md and (a.md)', true], ['a.md', true]] as const) {
    resetCheck()
    const f = setup()
    f.file('/w/a.md', 'x')
    f.say('assistant', '', [write('/w/a.md')])
    f.h.answers.push(ans())
    await f.turn('one', said)
    assert.equal(/<documents>/.test(f.h.prompts[0]!), isOffered, said)
  }
})

test('a name the check was not offered, or one on a row that needs nobody, gives a row with no link', async () => {
  for (const [name, kind] of [['notes.md', 'you'], ['/w/notes.md', 'you'], ['', 'you'], ['plan.md', 'note']] as const) {
    resetCheck()
    const f = setup()
    for (const p of ['/w/plan.md', '/w/notes.md']) f.file(p, 'x')
    f.say('assistant', '', [write('/w/plan.md'), write('/w/notes.md')])
    f.h.answers.push(withDoc('Read it', name, kind))
    await f.turn('one', 'See plan.md')
    assert.deepEqual(doc(f)?.items, [{ id: 't1', kind, text: 'Read it', at: f.h.now }], name)
  }
})

test('a check that reads its chat after another one is shown offers no document of the new chat', async () => {
  const f = setup()
  f.file('/w/plan.md', 'x')
  hear({ origin: PERSON, text: 'hi' })
  await turnEnd(f.$, { reason: 'answer' }, 'Read plan.md.', f.landed)
  f.h.sid = 'sid-00000002'
  f.say('assistant', '', [write('/w/plan.md')])
  f.h.answers.push(withDoc('Read the plan', 'plan.md'))
  await f.timers()
  assert.doesNotMatch(f.h.prompts[0]!, /<documents>/)
  assert.equal(doc(f)?.items[0]?.doc, undefined)
})

test('a turn where the agent kept the overview with its tool: no model call, counted as a skip; the next turn is checked again', async () => {
  const f = setup()
  f.h.answers.push(ans())
  await f.turn('one', 'first')
  hear({ origin: PERSON, text: 'plan it' })
  toolUsed()
  f.say('assistant', 'Wrote plan.md.')
  await turnEnd(f.$, { reason: 'answer' }, 'Wrote plan.md.', f.landed)
  await f.timers()
  assert.equal(f.h.prompts.length, 1)
  assert.deepEqual(doc(f)?.items, [])
  assert.deepEqual(doc(f)?.spend, { checks: 1, skips: 1, in: 2000, out: 500 })
  assert.deepEqual(cursor(f), { sid: SID, uuid: 'u3' })
  f.h.answers.push(ans())
  await f.turn('two', 'second')
  assert.equal(f.h.prompts.length, 2)
  assert.doesNotMatch(f.h.prompts[1]!, /plan it/)
})

test('a failed check counts the tokens of both tries', async () => {
  const f = setup()
  f.h.answers.push('not json', 'still not json')
  await f.turn('one', 'first')
  assert.deepEqual(doc(f)?.spend, { checks: 1, skips: 0, in: 4000, out: 1000 })
  assert.equal(doc(f)?.late, 'check')
})

test('a turn the agent did not keep, read together with one it did, is still checked by the model', async () => {
  const f = setup()
  f.h.answers.push(async () => {
    hear({ origin: PERSON, text: 'two' })
    f.say('assistant', 'Reload the window, please.')
    await turnEnd(f.$, { reason: 'answer' }, 'Reload the window, please.', f.landed)
    toolUsed()
    f.say('assistant', 'Kept.')
    await turnEnd(f.$, { reason: 'answer' }, 'Kept.', f.landed)
    return ans()
  }, ans(['Reload the window']))
  await f.turn('one', 'first')
  assert.equal(f.h.prompts.length, 2)
  assert.match(f.h.prompts[1]!, /Reload the window, please\./)
  assert.deepEqual(doc(f)?.items.map(i => i.text), ['Reload the window'])
})

test('after a failed check, or one that was not saved, the next turn is read by the model even when the agent kept it', async () => {
  for (const [name, spoil] of [['failed', (_: F) => undefined], ['unsaved', (f: F) => void f.h.unwritable.add(P)]] as const) {
    resetCheck()
    const f = setup()
    f.h.answers.push(ans())
    await f.turn('one', 'first')
    spoil(f)
    f.h.answers.push(...(name === 'failed' ? [undefined, undefined] : [ans()]))
    await f.turn('two', 'unread text')
    assert.deepEqual(cursor(f), { sid: SID, uuid: 'u2' }, name)
    f.h.unwritable.clear()
    const n = f.h.prompts.length
    toolUsed()
    f.h.answers.push(ans())
    await f.turn('three', 'third')
    assert.equal(f.h.prompts.length, n + 1, name)
    assert.match(f.h.prompts.at(-1)!, /unread text[\s\S]*third/, name)
    assert.match(f.h.prompts.at(-1)!, /<starting_message from="person">\ntwo\n/, name)
  }
})

test("a check that fails outside the model call keeps the person's messages too: a file that cannot be read before or after it, a transcript that cannot be read", async () => {
  const good = JSON.stringify({ v: 1, n: 0, items: [] })
  for (const [name, spoil] of [
    ['unreadable before', (f: F) => void f.file(P, 'not json')],
    ['unreadable after', (f: F) => void f.h.answers.push(() => (f.file(P, 'not json'), ans()))],
    ['no transcript', (f: F) => { const m = f.$.session.messages; f.$.session.messages = async () => { f.$.session.messages = m; throw new Error('gone') } }],
  ] as const) {
    resetCheck()
    const f = setup()
    f.file(P, good)
    f.h.answers.push(ans())
    await f.turn('one', 'first')
    hear({ origin: PERSON, text: 'two' })
    f.say('assistant', 'unread text')
    await turnEnd(f.$, { reason: 'answer' }, 'unread text', f.landed)
    spoil(f)
    await f.timers()
    if (name !== 'no transcript') f.file(P, good)
    else assert.equal(doc(f)?.late, 'check')
    const n = f.h.prompts.length
    toolUsed()
    f.h.answers.push(ans())
    await f.turn('three', 'third')
    assert.equal(f.h.prompts.length, n + 1, name)
    assert.match(f.h.prompts.at(-1)!, /<starting_message from="person">\ntwo\n[\s\S]*<person_also_wrote>\nthree\n[\s\S]*unread text[\s\S]*third/, name)
  }
})

test('a cursor that cannot be moved is still a check that landed: its rows are drawn and the next turn the agent kept calls no model', async () => {
  const f = setup()
  const set = f.$.state.set
  f.$.state.set = async (...a: Parameters<typeof set>) => {
    if (a[0].key === 'cursor') throw new Error('no')
    return set(...a)
  }
  f.h.answers.push(ans(['Merge PR 11']))
  await f.turn('one', 'first')
  assert.deepEqual(f.lands, [{ sid: SID, added: ['t1'] }])
  toolUsed()
  await f.turn('two', 'second')
  assert.equal(f.h.prompts.length, 1)
})

test('a result that cannot be drawn is still a check that landed: its messages are not sent again', async () => {
  const f = setup()
  f.h.answers.push(ans(), ans())
  hear({ origin: PERSON, text: 'one' })
  f.say('assistant', 'first')
  await turnEnd(f.$, { reason: 'answer' }, 'first', async () => { throw new Error('not drawn') })
  await f.timers()
  await f.turn('two', 'second')
  assert.doesNotMatch(f.h.prompts[1]!, /\none\n/)
})

test('an open row that holds a secret is masked again on its way to the model', async () => {
  const f = setup()
  f.file(P, JSON.stringify({ v: 1, n: 1, items: [{ id: 't1', kind: 'you', text: `Rotate sk-${'S3CRET'.repeat(5)}`, at: f.h.now }] }))
  f.h.answers.push(ans())
  await f.turn('one', 'first')
  assert.match(f.h.prompts[0]!, /\) Rotate \[REDACTED\]\n/)
})

test('a check of the old chat that fails after /clear leaves the new chat alone: a turn the agent kept there calls no model', async () => {
  const f = setup()
  f.h.answers.push(() => ((f.h.sid = 'sid-00000002'), leave(), undefined), undefined)
  await f.turn('one', 'first')
  const n = f.h.prompts.length
  toolUsed()
  await f.turn('two', 'second')
  assert.equal(f.h.prompts.length, n)
})

test('a turn that waits behind a running check is still checked for its own chat after /clear, and nothing of it reaches the new chat', async () => {
  const f = setup()
  const NEW = 'sid-00000002'
  f.h.answers.push(async () => {
    hear({ origin: PERSON, text: 'two' })
    f.say('assistant', 'Reload the window, please.')
    await turnEnd(f.$, { reason: 'answer' }, 'Reload the window, please.', f.landed)
    f.h.sid = NEW
    leave()
    hear({ origin: PERSON, text: 'three' })
    f.say('assistant', 'Merge it, please.')
    await turnEnd(f.$, { reason: 'answer' }, 'Merge it, please.', f.landed)
    return ans(['From the first'])
  }, ans(['Reload the window']), ans(['Merge it']))
  await f.turn('one', 'first')
  assert.equal(f.h.prompts.length, 3)
  assert.match(f.h.prompts[1]!, /from="person">\ntwo\n[\s\S]*<claude_wrote>\nReload the window, please\.\n/)
  assert.doesNotMatch(f.h.prompts[1]!, /three|Merge it/)
  assert.match(f.h.prompts[2]!, /from="person">\nthree\n[\s\S]*Merge it, please\./)
  assert.doesNotMatch(f.h.prompts[2]!, /\ntwo\n|Reload the window/)
  assert.deepEqual(doc(f)?.items.map(i => i.text), ['From the first', 'Reload the window'])
  assert.deepEqual(parseDoc(f.h.files.get(P.replace(SID, NEW))?.text ?? '')?.items.map(i => i.text), ['Merge it'])
})

test('a turn whose check has not started yet is still read by the model when /clear comes first', async () => {
  const f = setup()
  f.h.answers.push(ans(['Reload the window']))
  hear({ origin: PERSON, text: 'one' })
  f.say('assistant', 'Reload the window, please.')
  await turnEnd(f.$, { reason: 'answer' }, 'Reload the window, please.', f.landed)
  f.h.sid = 'sid-00000002'
  leave()
  await f.timers()
  assert.match(f.h.prompts[0] ?? '', /from="person">\none\n/)
  assert.deepEqual(doc(f)?.items.map(i => i.text), ['Reload the window'])
})

test('a turn that waits behind a running check is never sent once sending was dropped', async () => {
  const f = setup()
  f.h.answers.push(async () => {
    hear({ origin: PERSON, text: 'two' })
    f.say('assistant', 'second')
    await turnEnd(f.$, { reason: 'answer' }, 'second', f.landed)
    f.h.sid = 'sid-00000002'
    leave()
    await drop(f.$)
    return ans()
  }, ans(['never']))
  await f.turn('one', 'first')
  assert.equal(f.h.prompts.length, 1)
})
