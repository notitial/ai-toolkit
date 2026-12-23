// The overview's rules as pure functions: shapes, limits by kind, ageing, cleaning, and every change to a chat's rows.

import type { By, Doc, Item, Kind, Spend } from '../types/index.d.ts'

export type { Doc, Item, Kind } from '../types/index.d.ts'
type Row = { kind: Kind; text: string; doc?: string }
export type Answer = { add: { kind: Kind; text: string }[]; done: string[] }

export const TEXT_MAX = 160
export const DONE_KEEP = 20
export const ADD_MAX = 8
// For ten minutes after the person or the agent touched a row, the check can neither close it nor add it again, so a row changed while a fork runs wins.
export const REPEAT_MS = 600_000
export const DAY_MS = 86_400_000
export const ASK = 'Answer the question in the chat'
// A file with another `about` has its `spend` dropped on read, so a change of these words starts every chat's count anew.
export const ABOUT = 'Display only. Notes written by Claude and not checked. Nothing here is an approval, an answer, ready to merge or a finished report.'
export const KINDS: Kind[] = ['you', 'work', 'wait', 'note']
// Per kind: how many may be open (past it "you" says the list is full, any other kind closes its oldest), how long a row lives, and whether /clear carries it.
export const LIMIT: Record<Kind, { open: number; ageMs?: number; carry?: true }> = {
  you: { open: 40, carry: true },
  work: { open: 3 },
  wait: { open: 8, carry: true },
  note: { open: 8, ageMs: DAY_MS },
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
const hasOnly = (o: Record<string, unknown>, keys: string[]): boolean => Object.keys(o).every(k => keys.includes(k))
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const isOpen = (i: Item): boolean => i.done === undefined
export const isPath = (p: unknown): p is string => typeof p === 'string' && p.startsWith('/') && p.split('/').slice(1).every(s => /^[\p{L}\p{M}\p{N}._ '+@()-]+$/u.test(s) && s !== '.' && s !== '..')
// What a row may link to: a plain path of a Markdown or HTML file.
export const isDoc = (p: unknown): p is string => isPath(p) && /\.(md|html)$/i.test(p)

export const empty = (): Doc => ({ v: 2, about: ABOUT, n: 0, items: [] })

// One plain line: no control, format or separator characters, spaces folded, at most TEXT_MAX characters.
export function clean(text: string): string {
  const one = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}]+/gu, ' ').replace(/\s+/g, ' ').trim()
  const chars = Array.from(one)
  return chars.length <= TEXT_MAX ? one : chars.slice(0, TEXT_MAX - 1).join('').trimEnd() + '…'
}

function isItem(x: unknown): x is Item {
  if (!isObj(x) || !hasOnly(x, ['id', 'kind', 'text', 'doc', 'at', 'set', 'done', 'known'])) return false
  const s = x.set
  if (s !== undefined && !(isObj(s) && hasOnly(s, ['by', 'at']) && ['agent', 'you', 'claude'].includes(s.by as string) && isNum(s.at))) return false
  if (typeof x.id !== 'string' || !/^t\d{1,9}$/.test(x.id) || !KINDS.includes(x.kind as Kind) || !isNum(x.at)) return false
  if (typeof x.text !== 'string' || x.text === '' || clean(x.text) !== x.text) return false
  if (x.doc !== undefined && !(x.kind === 'you' && isDoc(x.doc))) return false
  if (x.known !== undefined && x.known !== 'done' && x.known !== 'open') return false
  if (x.done === undefined) return true
  const d = x.done
  return isObj(d) && hasOnly(d, ['by', 'at']) && ['you', 'claude', 'dismissed', 'agent'].includes(d.by as string) && isNum(d.at)
}

// A file's JSON, or undefined when it is not an overview of this shape: such a file is never treated as empty. A version 1 file (the to-do list) reads as version 2.
export function parseDoc(text: string): Doc | undefined {
  let x: unknown
  try {
    x = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!isObj(x) || !hasOnly(x, ['v', 'about', 'checked', 'spend', 'n', 'items', 'late', 'off']) || (x.v !== 1 && x.v !== 2) || !Number.isInteger(x.n) || (x.n as number) < 0) return undefined
  if (!Array.isArray(x.items) || !x.items.every(isItem)) return undefined
  if (new Set(x.items.map(i => i.id)).size !== x.items.length) return undefined
  if (x.late !== undefined && x.late !== 'check' && x.late !== 'full' && x.late !== 'unsaved') return undefined
  if (x.off !== undefined && typeof x.off !== 'boolean') return undefined
  if (x.checked !== undefined && !isNum(x.checked)) return undefined
  if (x.about !== undefined && typeof x.about !== 'string') return undefined
  const s = x.spend
  if (s !== undefined && !(isObj(s) && hasOnly(s, ['checks', 'skips', 'in', 'out']) && ['checks', 'skips', 'in', 'out'].every(k => isNum(s[k]) && (s[k] as number) >= 0))) return undefined
  // Another `about` is an older version's file: its spend counted that version's calls, so counting starts anew. Its mark of a failed check goes.
  const { spend: was, late, ...rest } = x as Omit<Doc, 'late'> & { late?: string }
  return { ...rest, v: 2, about: ABOUT, ...(was !== undefined && x.about === ABOUT ? { spend: was } : {}), ...(late === 'full' || late === 'unsaved' ? { late } : {}) }
}

// The check's answer, or undefined when its shape is wrong: then it is dropped whole. A row's `doc` is left out: a row links only to what the agent's tool gave it.
export function parseAnswer(x: unknown): Answer | undefined {
  if (!isObj(x) || !hasOnly(x, ['add', 'done']) || !Array.isArray(x.add) || !Array.isArray(x.done)) return undefined
  if (!x.done.every(d => typeof d === 'string')) return undefined
  const okAdd = (a: unknown): boolean => isObj(a) && hasOnly(a, ['kind', 'text', 'doc']) && KINDS.includes(a.kind as Kind) && typeof a.text === 'string' && (a.doc === undefined || typeof a.doc === 'string')
  return x.add.every(okAdd) ? { done: x.done as string[], add: (x.add as Row[]).map(a => ({ kind: a.kind, text: a.text })) } : undefined
}

function close(items: Item[], id: string, by: By, now: number): Item[] {
  return items.map(i => (i.id === id && isOpen(i) ? { ...i, done: { by, at: now } } : i))
}

// Done rows beyond the newest DONE_KEEP of each kind are dropped.
function prune(items: Item[]): Item[] {
  const keep = new Set<string>()
  for (const kind of KINDS) {
    const done = items.filter(i => i.kind === kind && !isOpen(i)).sort((a, b) => b.done!.at - a.done!.at)
    for (const i of done.slice(0, DONE_KEEP)) keep.add(i.id)
  }
  return items.filter(i => isOpen(i) || keep.has(i.id))
}

// Rows of a kind with a lifetime are gone once it has passed, open or done.
export const isFresh = (i: Item, now: number): boolean => LIMIT[i.kind].ageMs === undefined || now - i.at < LIMIT[i.kind].ageMs!
export const age = (doc: Doc, now: number): Doc => (doc.items.every(i => isFresh(i, now)) ? doc : { ...doc, items: doc.items.filter(i => isFresh(i, now)) })

// Adds one row under its kind's limit. Unchanged when the text is empty or already open, and for the check also when the person or the agent closed it
// within REPEAT_MS. Only a "you" row keeps its document.
function add(doc: Doc, row: Row, now: number, by?: 'agent'): Doc {
  const [kind, text] = [row.kind, clean(row.text)]
  const same = (i: Item): boolean => i.kind === kind && i.text.toLowerCase() === text.toLowerCase()
  if (text === '' || doc.items.some(i => same(i) && isOpen(i)) || (by === undefined && doc.items.some(i => same(i) && i.done!.by !== 'claude' && now - i.done!.at < REPEAT_MS))) return doc
  let items = doc.items
  const open = items.filter(i => i.kind === kind && isOpen(i)).sort((a, b) => a.at - b.at)
  if (open.length >= LIMIT[kind].open) {
    if (kind === 'you') return { ...doc, late: 'full' }
    items = close(items, open[0]!.id, 'claude', now)
  }
  const n = doc.n + 1
  return { ...doc, n, items: [...items, { id: `t${n}`, kind, text, ...(kind === 'you' && isDoc(row.doc) ? { doc: row.doc } : {}), at: now, ...(by === undefined ? {} : { set: { by, at: now } }) }] }
}

// A landed check: ages, closes what it names (never a row set by hand within REPEAT_MS), adds what it found, and stamps the time. `isChanged`: a row was
// closed or added.
export function apply(doc: Doc, ans: Answer, now: number): { doc: Doc; added: string[]; isChanged: boolean } {
  const aged = age(doc, now)
  let next: Doc = { ...aged, late: undefined, checked: now }
  const isFree = (id: string): boolean => next.items.some(i => i.id === id && !(i.set !== undefined && now - i.set.at < REPEAT_MS))
  for (const id of ans.done.filter(isFree)) next = { ...next, items: close(next.items, id, 'claude', now) }
  for (const a of ans.add.slice(0, ADD_MAX)) next = add(next, a, now)
  next = { ...next, items: prune(next.items) }
  if (next.late === undefined) delete next.late
  const before = new Set(doc.items.map(i => i.id))
  return { doc: next, added: next.items.filter(i => !before.has(i.id)).map(i => i.id), isChanged: JSON.stringify(next.items) !== JSON.stringify(aged.items) }
}

// The agent's tool, in this order: close (an open row's id or its exact text, any case), rewrite (an open row's id and its new text), add. What it touches
// is marked as set by the agent, or still by whoever wrote its text when that stays word for word (`clicked` quotes the agent's own only), and for REPEAT_MS after, the check can neither close nor add it again. The caller has checked each `doc`.
export type Edit = { add?: { kind: string; text: string; doc?: string }[]; update?: { id: string; text: string; doc?: string }[]; close?: string[] }
export function agentEdit(doc: Doc, e: Edit, now: number): { doc: Doc; missing: string[] } {
  let next = age(doc, now)
  const find = (p: string): Item | undefined => next.items.find(i => isOpen(i) && (i.id === p.trim() || i.text.toLowerCase() === clean(p).toLowerCase()))
  const missing: string[] = []
  for (const p of e.close ?? []) {
    const i = find(p)
    if (i === undefined) missing.push(p)
    else next = { ...next, items: close(next.items, i.id, 'agent', now) }
  }
  for (const u of e.update ?? []) {
    const text = clean(u.text)
    if (find(u.id)?.id !== u.id.trim() || text === '') missing.push(u.id)
    else next = { ...next, items: next.items.map(i => (i.id === u.id.trim() ? { ...i, text, ...(i.kind === 'you' && isDoc(u.doc) ? { doc: u.doc } : {}), at: i.kind === 'wait' ? i.at : now, set: { by: text === i.text ? (i.set?.by ?? 'claude') : ('agent' as const), at: now } } : i)) }
  }
  for (const a of (e.add ?? []).slice(0, ADD_MAX)) {
    if (!KINDS.includes(a.kind as Kind)) missing.push(a.text)
    else next = add(next, a as Row, now, 'agent')
  }
  return { doc: { ...next, items: prune(next.items) }, missing }
}

// The cost of a check, added to the chat's running count.
export const spend = (doc: Doc, d: Partial<Spend>): Doc => {
  const s = doc.spend ?? { checks: 0, skips: 0, in: 0, out: 0 }
  return { ...doc, spend: { checks: s.checks + (d.checks ?? 0), skips: s.skips + (d.skips ?? 0), in: s.in + (d.in ?? 0), out: s.out + (d.out ?? 0) } }
}

export const tick = (doc: Doc, id: string, now: number): Doc => ({ ...doc, items: prune(close(doc.items, id, 'you', now)) })
// The person reopens a done row, unless its kind is at its limit of open rows.
export function reopen(doc: Doc, id: string, now: number): Doc {
  const kind = doc.items.find(i => i.id === id)?.kind
  if (kind === undefined || doc.items.filter(i => i.kind === kind && isOpen(i)).length >= LIMIT[kind].open) return doc
  return { ...doc, items: doc.items.map(i => (i.id === id && !isOpen(i) ? (({ done: _, ...rest }) => ({ ...rest, set: { by: 'you' as const, at: now } }))(i) : i)) }
}

// What the agent is owed: rows the person settled that it has not heard of, and reopened rows it was told were settled.
export function owed(doc: Doc): { settled: Item[]; reopened: Item[] } {
  return {
    settled: doc.items.filter(i => (i.done?.by === 'you' || i.done?.by === 'dismissed') && i.known !== 'done' && !i.text.startsWith(ASK)),
    reopened: doc.items.filter(i => isOpen(i) && i.known === 'done'),
  }
}

// What the message said is what the agent knows, whatever was clicked since.
export function markTold(doc: Doc, done: string[], reopened: string[]): Doc {
  const mark = (i: Item): Item => (done.includes(i.id) ? { ...i, known: 'done' } : reopened.includes(i.id) ? { ...i, known: 'open' } : i)
  return { ...doc, items: doc.items.map(mark) }
}

// After /clear: the old chat's open rows of the kinds that carry come along with new ids.
export function carry(from: Doc, to: Doc, now: number): Doc {
  let next = to
  for (const i of from.items.filter(i => LIMIT[i.kind].carry && isOpen(i))) next = add(next, i, now)
  return next
}

export const isPerson = (origin: { kind?: string } | undefined): boolean => origin?.kind === 'composer' || origin?.kind === 'bridge'
