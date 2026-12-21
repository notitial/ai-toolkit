// Where a chat's overview is kept and how it is read and written; every $.state key.
import type { Cursor, Fx, Reload, Seat, View } from '../types/index.d.ts'
import type { Doc } from './rules.ts'
import { empty, isPath, parseDoc } from './rules.ts'

export const FILE_MAX = 65_536
const SID_RE = /^[A-Za-z0-9-]{8,64}$/

export function isSid(sid: unknown): sid is string {
  return typeof sid === 'string' && SID_RE.test(sid)
}

export async function home($: any): Promise<string | undefined> {
  const h = await $.env.get('HOME').catch(() => undefined)
  return isPath(h) ? h : undefined
}
// OVERVIEW_DIR when it is a plain absolute path, else ~/.claude/overview.
export async function overviewDir($: any): Promise<string | undefined> {
  const d = await $.env.get('OVERVIEW_DIR').catch(() => undefined)
  if (isPath(d)) return d
  const h = await home($)
  return h === undefined ? undefined : `${h}/.claude/overview`
}

// What stands at a path: null when nothing does, undefined when that cannot be told ($.fs.exists rejects when it is refused, so no error text is read).
function statOf($: any, p: string): Promise<any> {
  return $.fs.stat(p).catch(() => $.fs.exists(p).then((is: boolean) => (is ? undefined : null), () => undefined))
}
// A plain file stands there, not a link to one.
export async function isFile($: any, p: string): Promise<boolean> {
  const s = await statOf($, p)
  return s?.kind === 'file' && s.isLink !== true
}

// A chat's list and the version it stands at. No file is the empty list at version 0. `doc` absent: the file is there and is not a list (it may be half written, so it is read
// twice); `version` absent: it cannot be written over safely.
export type Got = { doc?: Doc; version?: number }
export async function readDoc($: any, p: string): Promise<Got> {
  let got: Got = {}
  for (let i = 0; i < 2; i++) {
    if (i > 0) await $.clock.sleep(200)
    const s = await statOf($, p)
    if (s === null) return { doc: empty(), version: 0 }
    got = { version: typeof s?.version === 'number' ? s.version : undefined }
    if (s?.kind !== 'file') continue
    const text: string | undefined = await $.fs.read(p, { length: FILE_MAX * 4 }).catch(() => undefined)
    const doc = text !== undefined && text.length <= FILE_MAX ? parseDoc(text) : undefined
    if (doc !== undefined) return { ...got, doc }
  }
  return got
}

// Read, apply, write only if nobody wrote in between; on a miss read again and apply again, three tries. A file that is not a list is left alone unless `replace` is asked
// (the person's /overview on); then `f` gets the empty list. A list `f` leaves as it was is not written. `isSaved` false: the write failed or kept missing.
export async function update($: any, p: string, f: (d: Doc) => Doc, replace = false): Promise<{ doc: Doc; isSaved: boolean } | 'unreadable'> {
  let doc = empty()
  for (let i = 0; i < 3; i++) {
    const got = await readDoc($, p)
    if (got.doc === undefined && !replace) return 'unreadable'
    const base = got.doc ?? empty()
    doc = f(base)
    if (got.doc !== undefined && JSON.stringify(doc) === JSON.stringify(base)) return { doc, isSaved: true }
    if (got.version === undefined) break
    const w = await $.fs.write(p, JSON.stringify(doc), { ifVersion: got.version }).catch(() => undefined)
    if (w === undefined) break
    if (w.isSet) return { doc, isSaved: true }
  }
  return { doc: { ...doc, late: 'unsaved' }, isSaved: false }
}

// ---- $.state: `claude plugin validate` reads each key in the file that calls $.state with it, so all of them live here ----
const VIEW = { plugin: 'overview', key: 'view' } as const
const FX = { plugin: 'overview', key: 'fx' } as const
const SEAT = { plugin: 'overview', key: 'seat' } as const
const SHOW_DONE = { plugin: 'overview', key: 'showDone' } as const
const CURSOR = { plugin: 'overview', key: 'cursor' } as const
const MINUTE = { plugin: 'overview', key: 'minute' } as const
const RELOAD = { plugin: 'overview', key: 'reload' } as const

// A read-modify-write that lands only if nobody wrote in between, tried three times; undefined when it never landed.
async function patch<T>(get: () => Promise<{ value?: T; version: number }>, set: (v: T, n: number) => Promise<{ isSet?: boolean }>, start: T, f: (v: T) => T): Promise<T | undefined> {
  for (let i = 0; i < 3; i++) {
    const r = await get()
    const next = f(r.value ?? start)
    if ((await set(next, r.version)).isSet !== false) return next
  }
  return undefined
}

export async function getView($: any): Promise<View | undefined> {
  return (await $.state.get(VIEW)).value
}
export function setView($: any, v: View): Promise<unknown> {
  return $.state.set(VIEW, v)
}
export async function getFx($: any): Promise<Fx> {
  return (await $.state.get(FX)).value ?? {}
}
export function patchFx($: any, f: (x: Fx) => Fx): Promise<Fx | undefined> {
  return patch<Fx>(() => $.state.get(FX), (v, n) => $.state.set(FX, v, { ifVersion: n }), {}, f)
}
export const SEAT0: Seat = { isShut: false, isAsked: false, isUp: false }
export async function getSeat($: any): Promise<Seat> {
  return (await $.state.get(SEAT)).value ?? SEAT0
}
export function patchSeat($: any, f: (s: Seat) => Seat): Promise<Seat | undefined> {
  return patch<Seat>(() => $.state.get(SEAT), (v, n) => $.state.set(SEAT, v, { ifVersion: n }), SEAT0, f)
}
export async function getShowDone($: any): Promise<boolean> {
  return (await $.state.get(SHOW_DONE)).value === true
}
export function setShowDone($: any, v: boolean): Promise<unknown> {
  return $.state.set(SHOW_DONE, v)
}
// Read by the pane's drawing alone and written once a minute while it is drawn: the write draws the pane again, so its times stay true.
export function getMinute($: any): Promise<unknown> {
  return $.state.get(MINUTE)
}
export function setMinute($: any, at: number): Promise<unknown> {
  return $.state.set(MINUTE, at)
}
export async function getReload($: any): Promise<Reload> {
  return (await $.state.get(RELOAD)).value ?? null
}
export function setReload($: any, r: Reload): Promise<unknown> {
  return $.state.set(RELOAD, r)
}
// Sets the mark unless `isHeld` says that one stands; of two presses at the same moment one wins.
export async function takeReload($: any, r: Reload, isHeld: (r: Reload) => boolean): Promise<boolean> {
  const s = await $.state.get(RELOAD)
  return !isHeld(s.value ?? null) && (await $.state.set(RELOAD, r, { ifVersion: s.version })).isSet !== false
}
// The last transcript row a landed check has read, kept with the conversation: back after a window reload, gone after /clear.
export async function getCursor($: any): Promise<Cursor> {
  return (await $.state.get(CURSOR)).value ?? null
}
export function setCursor($: any, c: Cursor): Promise<unknown> {
  return $.state.set(CURSOR, c, { lasts: 'transcript' })
}
