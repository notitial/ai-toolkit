import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ABOUT, ADD_MAX, ASK, DAY_MS, DONE_KEEP, LIMIT, REPEAT_MS, TEXT_MAX, age, agentEdit, apply, carry, clean, empty, isDoc, isEcho, markTold, owed, parseAnswer, parseDoc, reopen, spend, tick, whoFrom } from './rules.ts'
import type { Answer, Doc } from './rules.ts'

const T = 1_800_000_000_000
const ans = (add: [string, string][] = [], done: string[] = []): Answer => ({ add: add.map(([kind, text]) => ({ kind: kind as Answer['add'][number]['kind'], text })), done })
const open = (d: Doc) => d.items.filter(i => i.done === undefined)

test('clean makes one plain line and cuts it', () => {
  assert.equal(clean('  Merge\nPR\t11​ now ‮'), 'Merge PR 11 now')
  assert.equal(clean('\u0000\u0007'), '')
  const long = clean('x'.repeat(500))
  assert.equal(Array.from(long).length, TEXT_MAX)
  assert.ok(long.endsWith('…'))
  assert.equal(Array.from(clean('😀'.repeat(200))).length, TEXT_MAX)
})

test('parseDoc reads its own output and refuses every wrong shape', () => {
  const { doc } = apply(empty(), ans([['you', 'Reload the window']]), T)
  assert.deepEqual(parseDoc(JSON.stringify(doc)), doc)
  for (const bad of ['', 'null', '[]', '{"v":3,"n":0,"items":[]}', '{"v":1,"n":-1,"items":[]}', '{"v":1,"n":0,"items":{}}',
    '{"v":1,"n":0,"items":[],"x":1}', '{"v":1,"n":0,"items":[],"late":"soon"}', '{"v":1,"n":0,"items":[],"off":"yes"}',
    '{"v":1,"n":1,"items":[{"id":"t1","kind":"you","text":"a\\nb","at":1}]}',
    '{"v":1,"n":1,"items":[{"id":"t1","kind":"me","text":"a","at":1}]}',
    '{"v":1,"n":1,"items":[{"id":"x1","kind":"you","text":"a","at":1}]}',
    '{"v":1,"n":2,"items":[{"id":"t1","kind":"you","text":"a","at":1},{"id":"t1","kind":"you","text":"b","at":1}]}',
    '{"v":1,"n":1,"items":[{"id":"t1","kind":"you","text":"a","at":1,"done":{"by":"me","at":1}}]}']) {
    assert.equal(parseDoc(bad), undefined, bad)
  }
})

test('parseAnswer takes the schema and nothing else', () => {
  assert.deepEqual(parseAnswer({ add: [{ kind: 'you', text: 'x' }], done: ['t1'] }), ans([['you', 'x']], ['t1']))
  for (const bad of [null, [], {}, { add: [] }, { add: [], done: [1] }, { add: [{ kind: 'them', text: 'x' }], done: [] }, { add: [{ kind: 'you' }], done: [] }, { add: [], done: [], more: 1 }]) {
    assert.equal(parseAnswer(bad), undefined, JSON.stringify(bad))
  }
})

test('apply closes by claude, adds with new ids and clears a failed check', () => {
  let d = apply(empty(), ans([['you', 'Merge PR 11'], ['work', 'Running tests']]), T).doc
  d = { ...d, late: 'check' }
  const r = apply(d, ans([['you', 'Reload the window']], ['t1', 't9']), T + 1)
  assert.deepEqual(r.added, ['t3'])
  assert.equal(r.doc.late, undefined)
  assert.deepEqual(r.doc.items.find(i => i.id === 't1')?.done, { by: 'claude', at: T + 1 })
})

test('apply skips what is open already, a ticked text within REPEAT_MS, and adds at most ADD_MAX', () => {
  let d = apply(empty(), ans([['you', 'Merge PR 11']]), T).doc
  assert.equal(apply(d, ans([['you', 'merge pr 11']]), T).added.length, 0)
  d = tick(d, 't1', T)
  assert.equal(apply(d, ans([['you', 'Merge PR 11']]), T + REPEAT_MS - 1).added.length, 0)
  assert.equal(apply(d, ans([['you', 'Merge PR 11']]), T + REPEAT_MS).added.length, 1)
  const claudeClosed = apply(apply(empty(), ans([['you', 'A']]), T).doc, ans([], ['t1']), T).doc
  assert.equal(apply(claudeClosed, ans([['you', 'A']]), T + 1).added.length, 1)
  const many = Array.from({ length: 20 }, (_, i): [string, string] => ['you', `Step ${i}`])
  assert.equal(apply(empty(), ans(many), T).added.length, ADD_MAX)
})

test('a fourth work item closes the oldest by claude', () => {
  let d = empty()
  for (let i = 0; i < LIMIT.work.open + 1; i++) d = apply(d, ans([['work', `Job ${i}`]]), T + i).doc
  assert.equal(open(d).filter(i => i.kind === 'work').length, LIMIT.work.open)
  assert.equal(d.items.find(i => i.text === 'Job 0')?.done?.by, 'claude')
  assert.deepEqual(reopen(d, 't1', T), d)
})

test('a full list adds nothing more and says so', () => {
  let d = empty()
  for (let i = 0; i < LIMIT.you.open; i += ADD_MAX) d = apply(d, ans(Array.from({ length: ADD_MAX }, (_, j): [string, string] => ['you', `Do ${i + j}`])), T).doc
  const r = apply(d, ans([['you', 'One more']]), T)
  assert.deepEqual(r.added, [])
  assert.equal(r.doc.late, 'full')
})

test('done items keep the newest DONE_KEEP of each kind', () => {
  let d = empty()
  for (let i = 0; i < DONE_KEEP + 5; i++) {
    d = apply(d, ans([['you', `Do ${i}`]]), T + i).doc
    d = tick(d, `t${i + 1}`, T + i)
  }
  assert.equal(d.items.length, DONE_KEEP)
  assert.ok(!d.items.some(i => i.text === 'Do 0'))
})

test('tick and close apply only to an open item: the first one wins', () => {
  let d = apply(empty(), ans([['you', 'A']]), T).doc
  d = tick(d, 't1', T + 1)
  d = tick(d, 't1', T + 2)
  d = apply(d, ans([], ['t1']), T + 3).doc
  assert.deepEqual(d.items[0]?.done, { by: 'you', at: T + 1 })
})

test('owed: a settled row once, of any kind, a reopen after the agent was told, never a question', () => {
  let d = apply(empty(), ans([['you', 'Reload'], ['you', `${ASK}: the plan`], ['note', 'Wrong']]), T).doc
  d = tick(tick(tick(d, 't1', T), 't2', T), 't3', T)
  assert.deepEqual(owed(d).settled.map(i => i.id), ['t1', 't3'])
  d = markTold(d, ['t1', 't3'], [])
  assert.deepEqual(owed(d), { settled: [], reopened: [] })
  d = reopen(d, 't1', T)
  assert.deepEqual(owed(d).reopened.map(i => i.id), ['t1'])
  d = markTold(d, [], ['t1'])
  assert.deepEqual(owed(d), { settled: [], reopened: [] })
  d = tick(d, 't1', T + 5)
  assert.deepEqual(owed(d).settled.map(i => i.id), ['t1'])
  assert.equal(owed(reopen(apply(empty(), ans([['you', 'X']]), T).doc, 't1', T)).reopened.length, 0)
  const sent = owed(d).settled.map(i => i.id)
  d = markTold(reopen(d, 't1', T), sent, [])
  assert.deepEqual(owed(d).reopened.map(i => i.id), ['t1'])
})

test('a row an older version closed as dismissed is read, owed once, blocked from coming back at once, and can be reopened', () => {
  const d = parseDoc(JSON.stringify({ v: 2, n: 1, items: [{ id: 't1', kind: 'you', text: 'Reload', at: T, done: { by: 'dismissed', at: T } }] }))!
  assert.deepEqual(d.items[0]?.done, { by: 'dismissed', at: T })
  assert.deepEqual(owed(d).settled.map(i => i.id), ['t1'])
  assert.deepEqual(owed(markTold(d, ['t1'], [])).settled, [])
  assert.deepEqual(apply(d, ans([['you', 'Reload']]), T + REPEAT_MS - 1).added, [])
  assert.equal(reopen(d, 't1', T).items[0]?.done, undefined)
})

test('carry brings open "you" and "wait" rows, not progress or updates, not what is open there, not the off choice', () => {
  let from = apply(empty(), ans([['you', 'Merge PR 11'], ['work', 'Tests'], ['you', 'Old'], ['wait', 'Waiting for CI'], ['note', 'PR 11 is open']]), T).doc
  from = { ...tick(from, 't3', T), off: false }
  const to = apply(empty(), ans([['you', 'merge PR 11']]), T).doc
  const d = carry(from, to, T + 1)
  assert.deepEqual(open(d).map(i => i.text), ['merge PR 11', 'Waiting for CI'])
  assert.equal('off' in d, false)
  assert.deepEqual(open(carry(from, empty(), T)).map(i => [i.id, i.kind, i.text, i.known]), [['t1', 'you', 'Merge PR 11', undefined], ['t2', 'wait', 'Waiting for CI', undefined]])
  assert.equal('off' in carry(apply(empty(), ans(), T).doc, empty(), T), false)
})

test('who a message is from, and which turns start no check', () => {
  assert.equal(whoFrom({ kind: 'composer' }), 'person')
  assert.equal(whoFrom({ kind: 'bridge' }), 'person')
  assert.equal(whoFrom({ kind: 'plugin' }), 'plugin')
  assert.equal(whoFrom({ kind: 'peer' }), 'other')
  assert.equal(whoFrom(undefined), 'other')
  const ping = { from: 'plugin' as const, text: 'Ping: reply with just "OK." Use no tools.' }
  assert.ok(isEcho([ping], 'OK.\n'))
  assert.ok(isEcho([ping, ping], 'OK.'))
  for (const [heard, answer] of [
    [[], 'OK.'], [[{ from: 'plugin' as const, text: 'Say "" or nothing.' }], ' '],[[ping], 'OK'], [[ping], 'OK. Merge PR 14.'], [[ping], 'Use no tools.'],
    [[{ ...ping, from: 'person' as const }], 'OK.'], [[{ ...ping, from: 'other' as const }], 'OK.'],
    [[{ from: 'person' as const, text: 'fix it' }, ping], 'OK.'], [[ping, { from: 'plugin' as const, text: 'PR 14 is green.' }], 'OK.'],
  ] as const) assert.ok(!isEcho([...heard], answer), JSON.stringify([heard, answer]))
})

test('each kind keeps its own open limit: past it the oldest closes, but a full "you" list says so', () => {
  for (const kind of ['work', 'wait', 'note'] as const) {
    let d = empty()
    for (let i = 0; i <= LIMIT[kind].open; i++) d = apply(d, ans([[kind, `${kind} ${i}`]]), T + i).doc
    assert.equal(open(d).length, LIMIT[kind].open, kind)
    assert.equal(d.items.find(i => i.text === `${kind} 0`)?.done?.by, 'claude', kind)
  }
})

test('the same text blocks a row only within its kind', () => {
  assert.deepEqual(apply(empty(), ans([['note', 'Reload the window'], ['you', 'Reload the window']]), T).added, ['t1', 't2'])
})

test('updates age out after a day, open or done; "you", "work" and "wait" never do', () => {
  let d = apply(empty(), ans([['you', 'A'], ['work', 'B'], ['wait', 'C'], ['note', 'D'], ['note', 'E']]), T).doc
  d = tick(d, 't5', T)
  assert.equal(age(d, T + DAY_MS - 1), d)
  const later = apply(d, ans(), T + DAY_MS).doc
  assert.deepEqual(later.items.map(i => i.text), ['A', 'B', 'C'])
  assert.deepEqual(age(d, T + DAY_MS).items.map(i => i.text), ['A', 'B', 'C'])
  assert.equal(later.checked, T + DAY_MS)
  assert.equal(later.about, ABOUT)
})

test('a document: a plain path of a .md or .html file, kept on a "you" row only, through a close, a reopen and /clear', () => {
  for (const ok of ['/w/plan.md', '/w/.archive/T/look page.HTML']) assert.ok(isDoc(ok), ok)
  for (const bad of ['plan.md', '/w/run.command', '/w/md', '/w/../plan.md', '/w/a](b).md', '/w/plan.md\n', '/w/a.md/x', undefined, 5]) assert.ok(!isDoc(bad), String(bad))
  const add = [{ kind: 'you' as const, text: 'Read the plan', doc: '/w/plan.md' }, { kind: 'note' as const, text: 'The plan is written', doc: '/w/plan.md' }, { kind: 'you' as const, text: 'Run it', doc: '/w/run.sh' }]
  const d = apply(empty(), { add, done: [] }, T).doc
  assert.deepEqual(d.items.map(i => i.doc), ['/w/plan.md', undefined, undefined])
  assert.deepEqual(parseDoc(JSON.stringify(d)), d)
  assert.equal(reopen(tick(d, 't1', T), 't1', T).items[0]?.doc, '/w/plan.md')
  assert.deepEqual(carry(d, empty(), T).items.map(i => i.doc), ['/w/plan.md', undefined])
  const e = agentEdit(d, { add: [{ kind: 'you', text: 'Pick a draft', doc: '/w/a.html' }], update: [{ id: 't1', text: 'Read the new plan' }, { id: 't2', text: 'Written', doc: '/w/b.md' }, { id: 't3', text: 'Read how to run it', doc: '/w/run.md' }] }, T).doc
  assert.deepEqual(e.items.map(i => i.doc), ['/w/plan.md', undefined, '/w/run.md', '/w/a.html'])
  assert.equal(parseAnswer({ add: [{ kind: 'you', text: 'x', doc: 'plan.md' }], done: [] })?.add[0]?.doc, 'plan.md')
  assert.equal(parseAnswer({ add: [{ kind: 'you', text: 'x', doc: 5 }], done: [] }), undefined)
})

test("the agent's tool: close by id or text, rewrite, add; what it names that is not open comes back", () => {
  let d = apply(empty(), ans([['you', 'Merge PR 11'], ['work', 'Running the tests']]), T).doc
  const r = agentEdit(d, { close: ['t1', 'running THE tests', 't9'], update: [{ id: 't1', text: 'x' }], add: [{ kind: 'wait', text: 'Waiting for CI' }, { kind: 'file', text: '/etc/passwd' }] }, T + 1)
  assert.deepEqual(r.missing, ['t9', 't1', '/etc/passwd'])
  d = r.doc
  assert.deepEqual(d.items.map(i => [i.text, i.done?.by, i.set?.by]), [['Merge PR 11', 'agent', undefined], ['Running the tests', 'agent', undefined], ['Waiting for CI', undefined, 'agent']])
  d = agentEdit(d, { update: [{ id: 't3', text: 'Waiting for CI on PR 14' }] }, T + 2).doc
  assert.deepEqual(d.items[2], { id: 't3', kind: 'wait', text: 'Waiting for CI on PR 14', at: T + 1, set: { by: 'agent', at: T + 2 } })
  assert.deepEqual(parseDoc(JSON.stringify(d)), d)
})

test('for REPEAT_MS after the agent or the person set a row, the check can neither close it nor add it again', () => {
  let d = agentEdit(empty(), { add: [{ kind: 'wait', text: 'Waiting for CI' }, { kind: 'you', text: 'Merge PR 11' }] }, T).doc
  d = agentEdit(d, { close: ['t2'] }, T).doc
  assert.equal(open(apply(d, ans([['you', 'Merge PR 11']], ['t1']), T + REPEAT_MS - 1).doc).length, 1)
  const after = apply(d, ans([['you', 'Merge PR 11']], ['t1']), T + REPEAT_MS)
  assert.equal(after.doc.items.find(i => i.id === 't1')?.done?.by, 'claude')
  assert.deepEqual(after.added, ['t3'])
  let p = apply(empty(), ans([['you', 'Reload']]), T).doc
  p = reopen(tick(p, 't1', T), 't1', T + 1)
  assert.deepEqual(p.items[0]?.set, { by: 'you', at: T + 1 })
  assert.equal(apply(p, ans([], ['t1']), T + REPEAT_MS).doc.items[0]?.done, undefined)
  assert.equal(apply(p, ans([], ['t1']), T + 1 + REPEAT_MS).doc.items[0]?.done?.by, 'claude')
})

test('spend adds up checks, skips and tokens', () => {
  assert.deepEqual(spend(spend(empty(), { checks: 1, in: 2000, out: 500 }), { skips: 1 }).spend, { checks: 1, skips: 1, in: 2000, out: 500 })
})

test('a version 1 file reads as version 2; the new fields are checked', () => {
  const v1 = { v: 1, n: 1, items: [{ id: 't1', kind: 'you', text: 'Merge PR 11', at: T, done: { by: 'you', at: T }, known: 'done' }] }
  assert.deepEqual(parseDoc(JSON.stringify(v1)), { ...v1, v: 2, about: ABOUT })
  const ok = { v: 2, about: 'x', checked: T, spend: { checks: 1, skips: 0, in: 1, out: 1 }, n: 1, items: [{ id: 't1', kind: 'you', text: 'Read the plan', doc: '/w/a.md', at: T, set: { by: 'agent', at: T } }] }
  assert.deepEqual(parseDoc(JSON.stringify(ok)), { ...ok, about: ABOUT })
  for (const bad of [{ ...ok, checked: 'x' }, { ...ok, spend: { checks: -1, skips: 0, in: 0, out: 0 } }, { ...ok, spend: { checks: 1 } },
    { ...ok, items: [{ ...ok.items[0], set: { by: 'dismissed', at: T } }] }, { ...ok, items: [{ ...ok.items[0], set: { by: 'agent' } }] }, { ...ok, items: [{ ...ok.items[0], done: { by: 'agent', at: T, x: 1 } }] },
    { ...ok, items: [{ ...ok.items[0], doc: '/w/a.sh' }] }, { ...ok, items: [{ ...ok.items[0], doc: '/w/../a.md' }] }, { ...ok, items: [{ ...ok.items[0], kind: 'note' }] }, { ...ok, items: [{ id: 't1', kind: 'file', text: '/w/a.md', at: T }] }]) {
    assert.equal(parseDoc(JSON.stringify(bad)), undefined, JSON.stringify(bad))
  }
  assert.deepEqual(parseAnswer({ add: [{ kind: 'wait', text: 'x' }, { kind: 'note', text: 'y' }], done: [] }), ans([['wait', 'x'], ['note', 'y']]))
  assert.equal(parseAnswer({ add: [{ kind: 'file', text: '/etc/passwd' }], done: [] }), undefined)
})

test('seeded random answers, clicks and tool calls never break the shape or a limit', () => {
  let seed = 7
  const rnd = (n: number): number => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n
  const texts = ['Merge PR 11', 'merge pr 11', '', '  ', 'Reload\nwindow', 'x'.repeat(300), `${ASK}: go`, 'Run tests', '‮']
  const kinds = ['you', 'work', 'wait', 'note'] as const
  const docs = ['/w/a.md', '/w/b.HTML', '/w/c.sh', 'a.md', undefined]
  let d = empty()
  for (let round = 0; round < 600; round++) {
    const now = T + round * 600_000
    const add = Array.from({ length: rnd(12) }, () => ({ kind: kinds[rnd(4)]!, text: texts[rnd(texts.length)]! + (rnd(3) ? '' : ` ${rnd(50)}`), doc: docs[rnd(5)] }))
    const ids = Array.from({ length: rnd(4) }, () => `t${rnd(d.n + 2)}`)
    const op = rnd(5)
    d = op === 0 ? tick(d, ids[0] ?? 't1', now) : op === 2 ? reopen(d, ids[0] ?? 't1', now)
      : op === 3 ? agentEdit(d, { add, close: ids, update: ids.map(id => ({ id, text: texts[rnd(texts.length)]!, doc: docs[rnd(5)] })) }, now).doc : apply(d, { add, done: ids }, now).doc
    assert.deepEqual(parseDoc(JSON.stringify(d)), d, `round ${round}`)
    for (const kind of kinds) assert.ok(open(d).filter(i => i.kind === kind).length <= LIMIT[kind].open, `${kind} round ${round}`)
    assert.ok(d.items.filter(i => i.done).length <= 4 * DONE_KEEP)
  }
})

test("the agent's tool may add again at once what was closed; a rewritten update gets a new time", () => {
  const again = agentEdit(agentEdit(empty(), { add: [{ kind: 'wait', text: 'Waiting for CI' }] }, T).doc, { close: ['Waiting for CI'], add: [{ kind: 'wait', text: 'Waiting for CI' }] }, T + 1)
  assert.deepEqual(open(again.doc).map(i => i.text), ['Waiting for CI'])
  const note = agentEdit(apply(empty(), ans([['note', 'CI runs']]), T).doc, { update: [{ id: 't1', text: 'CI passed' }] }, T + 9).doc
  assert.equal(note.items[0]?.at, T + 9)
})
