import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fake, HOME, T0 } from '../test/fake.ts'
import type { Doc } from './rules.ts'
import { apply, empty, isPath, parseDoc } from './rules.ts'
import { FILE_MAX, getCursor, getSeat, isFile, isSid, patchFx, readDoc, SEAT0, setCursor, overviewDir, update } from './store.ts'

const P = `${HOME}/.claude/overview/sid-00000001.json`
const adding = (text: string) => (d: Doc) => apply(d, { add: [{ kind: 'you', text }], done: [] }, T0).doc
const texts = (t: string | undefined) => parseDoc(t ?? '')?.items.map(i => i.text)
const one = JSON.stringify(adding('Reload the window')(empty()))

test('the folder: OVERVIEW_DIR when it is a plain absolute path, else under a checked home', async () => {
  assert.equal(await overviewDir(fake({ env: { OVERVIEW_DIR: '/lab/overview' } }).$), '/lab/overview')
  assert.equal(await overviewDir(fake({ env: { OVERVIEW_DIR: 'lab/overview' } }).$), `${HOME}/.claude/overview`)
  assert.equal(await overviewDir(fake({ env: { OVERVIEW_DIR: '/lab/../etc' } }).$), `${HOME}/.claude/overview`)
  assert.equal(await overviewDir(fake({ env: { HOME: '/Users/x/../y' } }).$), undefined)
  assert.equal(await overviewDir(fake({ env: { HOME: '' } }).$), undefined)
  assert.equal(await overviewDir(fake({ env: { HOME: '/Users/Ünïcode Tëst' } }).$), '/Users/Ünïcode Tëst/.claude/overview')
  assert.ok(isSid('0f8e2c1a-77aa-4b1e-9c3d-2a5b6c7d8e9f'))
  for (const bad of ['short', '../../../etc/passwd', 'a'.repeat(65), 'sid 00000001', undefined]) assert.equal(isSid(bad), false)
})

test('a read: no file is the empty list; a list comes with its version; a half-written file is read again', async () => {
  const { $, h, file } = fake()
  assert.deepEqual(await readDoc($, P), { doc: empty(), version: 0 })
  file(P, one)
  assert.deepEqual(await readDoc($, P), { doc: JSON.parse(one), version: h.version })
  h.torn.set(P, ['{"v":1,"n":'])
  const t = h.now
  assert.deepEqual((await readDoc($, P)).doc, JSON.parse(one))
  assert.equal(h.now - t, 200)
  h.torn.set(P, ['', '{"v":1'])
  assert.deepEqual(await readDoc($, P), { version: h.version })
})

test('a read: too long, a wrong shape or a failed read is not a list', async () => {
  const { $, h, file } = fake()
  file(P, JSON.stringify({ ...empty(), pad: 'x' }))
  assert.equal((await readDoc($, P)).doc, undefined)
  file(P, one + ' '.repeat(FILE_MAX))
  assert.equal((await readDoc($, P)).doc, undefined)
  file(P, one)
  h.unreadable.add(P)
  assert.deepEqual(await readDoc($, P), { version: h.version })
})

test('a file the plugin may not look at is no empty list, and nothing is written there', async () => {
  const { $, h } = fake()
  h.refused.add(P)
  assert.deepEqual(await readDoc($, P), { version: undefined })
  assert.equal(await update($, P, adding('Merge PR 11')), 'unreadable')
  assert.deepEqual(h.writes, [])
})

test('a change is written; no change writes nothing, so a chat with an empty list has no file', async () => {
  const { $, h } = fake()
  assert.deepEqual(await update($, P, d => d), { doc: empty(), isSaved: true })
  assert.equal(h.files.has(P), false)
  const r = await update($, P, adding('Reload the window'))
  assert.equal(r !== 'unreadable' && r.isSaved, true)
  assert.deepEqual(texts(h.files.get(P)?.text), ['Reload the window'])
  const n = h.writes.length
  await update($, P, adding('reload the WINDOW'))
  assert.equal(h.writes.length, n)
})

test('a file that is not a list is never written over, unless /overview on replaces it', async () => {
  const { $, h, file } = fake()
  file(P, 'not json')
  assert.equal(await update($, P, adding('Merge PR 11')), 'unreadable')
  assert.equal(h.files.get(P)?.text, 'not json')
  const r = await update($, P, d => ({ ...d, off: false }), true)
  assert.deepEqual(r, { doc: { ...empty(), off: false }, isSaved: true })
  assert.deepEqual(parseDoc(h.files.get(P)!.text), { ...empty(), off: false })
})

test('a failed write, or a file with no version, keeps the change in memory as not saved', async () => {
  const { $, h, file } = fake()
  h.unwritable.add(P)
  assert.deepEqual(await update($, P, adding('Merge PR 11')), { doc: { ...adding('Merge PR 11')(empty()), late: 'unsaved' }, isSaved: false })
  assert.equal(h.files.has(P), false)
  h.unwritable.clear()
  file(P, one)
  h.noVersion.add(P)
  const r = await update($, P, adding('Merge PR 11'))
  assert.equal(r !== 'unreadable' && r.isSaved, false)
  assert.equal(h.files.get(P)?.text, one)
})

test('two writers never lose a change: the one that misses reads again and applies again', async () => {
  const { $, h, file } = fake()
  file(P, one)
  const [a, b] = await Promise.all([update($, P, adding('Merge PR 11')), update($, P, adding('Rotate the key'))])
  assert.ok(a !== 'unreadable' && a.isSaved && b !== 'unreadable' && b.isSaved)
  assert.deepEqual(texts(h.files.get(P)?.text)?.sort(), ['Merge PR 11', 'Reload the window', 'Rotate the key'])
})

test('many writers at once: every one that says it saved is on disk, and ids stay unique', async () => {
  const { $, h } = fake()
  const names = Array.from({ length: 6 }, (_, i) => `Step ${i}`)
  const rs = await Promise.all(names.map(t => update($, P, adding(t))))
  const on = texts(h.files.get(P)?.text) ?? []
  names.forEach((t, i) => {
    const r = rs[i]!
    assert.ok(r !== 'unreadable')
    assert.equal(on.includes(t), r !== 'unreadable' && r.isSaved, t)
  })
  // Three tries each, and one writer lands per round.
  assert.equal(on.length, 3)
  assert.ok(parseDoc(h.files.get(P)!.text) !== undefined)
})

test('a plain path: absolute, plain names, no dot folders; a file only when one is there', async () => {
  for (const ok of ['/w/plan.md', '/Users/Ünïcode Tëst/a b/c-d_e.html', "/w/it's/a+b (v2) @x.md"]) assert.ok(isPath(ok), ok)
  for (const bad of ['w/plan.md', '/w/../etc', '/w/./a', '/w/[x](y)', '/w/a~', '/w/a`b', '/w/a*b', '/w/a\nb', 5, undefined]) assert.equal(isPath(bad), false, String(bad))
  const { $, h, file } = fake()
  file('/w/plan.md', 'x')
  file('/w/link.md', 'x')
  h.links.add('/w/link.md')
  assert.equal(await isFile($, '/w/plan.md'), true)
  assert.equal(await isFile($, '/w/gone.md'), false)
  assert.equal(await isFile($, '/w/link.md'), false)
})

test('state: a patch lands over a write in between; the cursor lasts with the transcript', async () => {
  const { $, h } = fake()
  assert.deepEqual(await getSeat($), SEAT0)
  await Promise.all([patchFx($, x => ({ ...x, t1: { kind: 'tick', at: 1 } })), patchFx($, x => ({ ...x, t2: { kind: 'glow', at: 1, step: 0 } }))])
  assert.deepEqual(h.state.get('fx')?.value, { t1: { kind: 'tick', at: 1 }, t2: { kind: 'glow', at: 1, step: 0 } })
  assert.equal(await getCursor($), null)
  await setCursor($, { sid: 'sid-00000001', uuid: 'u1' })
  assert.deepEqual(h.state.get('cursor'), { value: { sid: 'sid-00000001', uuid: 'u1' }, version: h.version, lasts: 'transcript' })
})
