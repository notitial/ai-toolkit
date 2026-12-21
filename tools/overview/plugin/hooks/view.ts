// What the drawing reads and what changes it: this chat's overview and why it is off, its seat, a change to the file, the message about the person's clicks,
// the agent's tool, /overview, and the copy after /clear.
import type { Fx, Reload } from '../types/index.d.ts'
import type { Doc, Edit, Item } from './rules.ts'
import { agentEdit, carry, empty, isDoc, isFresh, markTold, owed, tick, whoFrom } from './rules.ts'
import { docsWritten, drop, hear, idle, leave, REDACT_MAX, toolUsed, why } from './check.ts'
import { getFx, getReload, getView, isFile, isSid, patchFx, patchSeat, readDoc, setReload, setView, overviewDir, takeReload, update } from './store.ts'
import { clicked, COMMAND, data, RELOAD, SCREEN, TOOL, WHY } from './texts.ts'

export const PANE = 'overview'
// The person's clicks reach the agent as one message, this long after the last of them.
export const CLICK_MS = 12_000

// Module memory: the chat last synced, the one a /clear just ended, and the count of clicks, so only the last one's timer sends.
const mem = { sid: undefined as string | undefined, cleared: undefined as string | undefined, clicks: 0 }
// Every reason switches the overview off but one: a surface that draws no pane.
export const isOff = (w: string | undefined): boolean => w !== undefined && w !== 'surface'
// A kind's open rows; with `now`, only those whose lifetime has not passed.
export const open = (d: Doc, kind: Item['kind'], now?: number): Item[] => d.items.filter(i => i.kind === kind && i.done === undefined && (now === undefined || isFresh(i, now)))
export const omit = (fx: Fx, id: string): Fx => Object.fromEntries(Object.entries(fx).filter(([k]) => k !== id))

async function fileOf($: any, sid: string | undefined): Promise<string | undefined> {
  const d = await overviewDir($)
  return d === undefined || !isSid(sid) ? undefined : `${d}/${sid}.json`
}

// session.end: what was heard belongs to the chat that ended; after a /clear the next sync brings its on or off and its open rows along. Right after a plugin
// reload only the kept view knows which chat that was.
export async function ended($: any, reason: string): Promise<void> {
  leave()
  mem.cleared = reason === 'clear' ? (mem.sid ?? (await getView($))?.sid) : undefined
}

// This chat's overview and why it may be off, as the drawing reads it. A tick or glow older than its effect (timers end at a plugin reload) is made final.
export async function sync($: any): Promise<void> {
  const sid: string = await $.session.id()
  const p = await fileOf($, sid)
  const old = mem.cleared
  if (old !== undefined && old !== sid) void ((mem.cleared = undefined), $.clock.after(1, () => bring($, old, sid)))
  mem.sid = sid
  const now = await $.clock.now()
  const stale = Object.entries(await getFx($)).filter(([, f]) => now - f.at > 2000)
  if (stale.length > 0) await patchFx($, fx => stale.reduce((x, [id]) => omit(x, id), fx))
  const ticks = stale.filter(([, f]) => f.kind === 'tick' && f.sid === sid).map(([id]) => id)
  const doc = p === undefined ? empty() : ticks.length > 0 ? await update($, p, d => ticks.reduce((x, id) => tick(x, id, now), d)).then(r => (r === 'unreadable' ? undefined : r.doc)) : (await readDoc($, p)).doc
  const panes: { id: string }[] = await $.ui.panes().catch(() => [])
  await patchSeat($, s => ({ ...s, isUp: panes.some(x => x.id === PANE) }))
  const w = doc === undefined ? 'unreadable' : p === undefined ? 'badId' : await why($, sid, doc)
  await setView($, { sid, doc: doc ?? empty(), ...(w === undefined ? {} : { why: w }) })
}

// After a /clear the old chat's on or off comes to the new chat at once, before the new chat's first check (off when the old file cannot be read: it may have
// said so); its open rows of the kinds that carry come once a
// check still reading the old chat has landed.
async function bring($: any, old: string | undefined, sid: string): Promise<void> {
  const [from, to] = [await fileOf($, old), await fileOf($, sid)]
  if (from === undefined || to === undefined) return
  const was = (await readDoc($, from)).doc
  const off = was === undefined ? true : was.off
  if (off !== undefined) await update($, to, d => ({ ...d, off }))
  await idle()
  const doc = (await readDoc($, from)).doc
  const now = await $.clock.now()
  if (doc !== undefined) await update($, to, d => carry(doc, d, now))
  await sync($)
}

// A change to a chat's overview: the shown chat's, or `sid`'s when given (a tick that ends after the chat changed).
export async function change($: any, f: (d: Doc, now: number) => Doc, sid?: string): Promise<void> {
  const v = await getView($)
  const s = sid ?? v?.sid
  const p = await fileOf($, s)
  if (v === undefined || p === undefined) return
  const now = await $.clock.now()
  const r = await update($, p, d => f(d, now))
  if (v.sid === s) await setView($, r === 'unreadable' ? { sid: v.sid, doc: empty(), why: 'unreadable' } : { ...v, doc: r.doc })
}

// prompt.submit: every message but a slash command is heard for the check while this chat may send, so what is written while it may not is never sent.
export async function heard($: any, e: any): Promise<void> {
  await sync($)
  if ((await getView($))?.why !== undefined) await drop($)
  else if (e.command === undefined) hear(e)
}

// A row settled or reopened in chat `of` (the shown one when not given): CLICK_MS after the last one, what the agent is owed goes to it as one message
// of this plugin's, once. Not when the session is in another chat by then, or the overview is off. What a message that did not enter said is owed again.
export async function clickedRow($: any, of?: string): Promise<void> {
  const [sid, n] = [of ?? (await getView($))?.sid, ++mem.clicks]
  void $.clock.after(CLICK_MS, async () => {
    const v = await getView($)
    const p = await fileOf($, sid)
    if (n !== mem.clicks || p === undefined || (await $.session.id()) !== sid || isOff(v?.why)) return
    let o: ReturnType<typeof owed> | undefined
    let ids: [string[], string[]] = [[], []]
    const r = await update($, p, d => {
      o = owed(d)
      ids = [o.settled.map(i => i.id), o.reopened.map(i => i.id)]
      return markTold(d, ...ids)
    })
    if (r === 'unreadable' || !r.isSaved || o === undefined || ids[0].length + ids[1].length === 0) return
    const sent = await $.prompt.submit({ text: clicked(o.settled, o.reopened) }).catch(() => undefined)
    if (sent === undefined || sent.drop !== undefined) await update($, p, d => markTold(d, ids[1], ids[0]))
  })
}

// The person pressed reload: the chat's agent is asked to check its rows, once until that turn ends. The mark is given up RELOAD_MS after the press, and again after the start of its turn (the message waits behind a running one), in case the end is never heard.
const RELOAD_MS = 600_000
const isHeld = (r: Reload, sid: string | undefined, now: number): boolean => r !== null && r.sid === sid && now - r.at < RELOAD_MS
export async function isReloading($: any, now: number): Promise<boolean> {
  return isHeld(await getReload($), (await getView($))?.sid, now)
}
export async function reload($: any): Promise<void> {
  const [v, now] = [await getView($), await $.clock.now()]
  if (v === undefined || isOff(v.why) || !(await takeReload($, { sid: v.sid, at: now }, r => isHeld(r, v.sid, now)))) return
  const sent = await $.prompt.submit({ text: RELOAD }).catch(() => undefined)
  if (sent === undefined || sent.drop !== undefined) await setReload($, null)
}
// turn.start and turn.complete of the main loop: the turn that carries the reload's message is known by its text, and its end by its id.
export async function reloadStarted($: any, e: { turnId: string; text: string }): Promise<void> {
  const r = await getReload($)
  if (r !== null && e.text.includes(RELOAD)) await setReload($, { ...r, at: await $.clock.now(), turnId: e.turnId })
}
export async function reloadEnded($: any, turnId: string): Promise<void> {
  if ((await getReload($))?.turnId === turnId) await setReload($, null)
}

// A press on a row's document: an HTML file goes to the browser, a Markdown file to the running VS Code (which shows its preview when the person's settings say
// so); the `code` command would start a second copy of the app first. Any other path, or one where no plain file stands, opens nothing. macOS only.
export async function openDoc($: any, p: string): Promise<void> {
  const r = isDoc(p) && (await isFile($, p)) ? await $.process.run(['/usr/bin/open', ...(/\.html$/i.test(p) ? [] : ['-b', 'com.microsoft.VSCode']), p]).catch(() => undefined) : undefined
  if (r?.exitCode !== 0) $.ui.toast(SCREEN.unopened)
}

const isList = (x: unknown, ok: (y: any) => boolean): boolean => x === undefined || (Array.isArray(x) && x.every(y => typeof y === 'object' && y !== null && ok(y)))
const isStr = (x: unknown): x is string => typeof x === 'string'
const isOptStr = (x: unknown): boolean => x === undefined || isStr(x)
// A longer text is refused, never cut before it is masked.
const isText = (x: unknown): boolean => isStr(x) && x.length <= REDACT_MAX

// The agent's overview tool, for the chat's own agent on the shown chat's file only. Every text is masked first; a document that
// Claude did not write in this chat, or on a row that is no "you" row, is left out and named in the answer, which lists the open rows. Only a call that
// changed something counts as keeping the overview, or any call in the turn of a reload, which asks for just that look.
export async function useTool($: any, e: any): Promise<{ result: string } | { deny: string }> {
  if (e.agentId !== undefined) return { deny: TOOL.subagent }
  const close: unknown = e.close
  if (!isList(e.add, a => isStr(a.kind) && isText(a.text) && isOptStr(a.doc)) || !isList(e.update, u => isStr(u.id) && isText(u.text) && isOptStr(u.doc)) || !(close === undefined || (Array.isArray(close) && close.every(isStr)))) return { deny: TOOL.bad }
  await sync($)
  const v = await getView($)
  const p = await fileOf($, v?.sid)
  if (v === undefined || p === undefined || isOff(v.why)) return { deny: v?.why === 'unreadable' ? SCREEN.unreadable : TOOL.off }
  const asked = [...(e.add ?? []), ...(e.update ?? [])].some(x => x.doc !== undefined)
  const [docs, refused] = [asked ? await docsWritten($) : [], [] as string[]]
  const ready = async <T extends { text: string; id?: string; kind?: string; doc?: string }>(xs: T[] | undefined): Promise<T[]> =>
    Promise.all((xs ?? []).map(async x => {
      const isOk = x.doc === undefined || ((x.kind ?? v.doc.items.find(i => i.id === x.id?.trim())?.kind) === 'you' && docs.includes(x.doc) && (await isFile($, x.doc)))
      if (!isOk) refused.push(x.doc!)
      return { ...x, text: await $.session.redact(x.text), doc: isOk ? x.doc : undefined }
    }))
  const edit: Edit = { add: await ready(e.add), update: await ready(e.update), close: (close as string[] | undefined) ?? [] }
  const now = await $.clock.now()
  let [missing, isChanged]: [string[], boolean] = [[], false]
  const r = await update($, p, d => {
    const x = agentEdit(d, edit, now)
    ;[missing, isChanged] = [x.missing, JSON.stringify(x.doc) !== JSON.stringify(agentEdit(d, {}, now).doc)]
    return x.doc
  })
  if (r === 'unreadable' || !r.isSaved) return { deny: r === 'unreadable' ? SCREEN.unreadable : SCREEN.late.unsaved }
  if (isChanged || (await getReload($))?.turnId !== undefined) toolUsed()
  await setView($, { ...v, doc: r.doc })
  return { result: TOOL.answer(r.doc.items.filter(i => i.done === undefined && isFresh(i, now)), missing, refused) }
}

// isShut: the person closed the overview in a wide chat. isAsked: they opened it from the line in a narrow one. isUp: it is open.
export async function show($: any, p: { isShut?: boolean; isAsked?: boolean }): Promise<void> {
  await patchSeat($, s => ({ ...s, ...p, isUp: true }))
  await $.ui.open({ id: PANE, title: SCREEN.title }).catch(() => undefined)
}
export async function hide($: any): Promise<void> {
  await $.ui.close({ id: PANE }).catch(() => undefined)
  await patchSeat($, s => ({ ...s, isUp: false }))
}

// The overview as text: what needs the person first, then each section that has rows. VS Code may draw a command's answer as Markdown, so `](` is parted and `<`
// replaced: a row's text can never become a link that hides where it leads, or one to another app.
function asText(d: Doc, now: number): string {
  const sections = (['work', 'wait', 'note'] as const).flatMap(k => ((rows: Item[]) => (rows.length === 0 ? [] : [`${SCREEN.heads[k]}:`, ...rows.map(i => `• ${i.text}`)]))(open(d, k, now)))
  return [...open(d, 'you', now).map(i => `○ ${i.text}${i.doc === undefined ? '' : ` (${i.doc})`}`), ...sections].map(data).join('\n').replaceAll('](', '] (') || SCREEN.nothing
}

// /overview: the overview or why it is off; /overview on|off, from the person only. On replaces a file that cannot be read; off drops what the check
// remembers before it is written and again after, so a check that read the file before it was sends nothing, and closes the pane.
export async function overview($: any, origin: unknown, args: string): Promise<string> {
  if (whoFrom(origin as any) !== 'person') return COMMAND.notPerson
  await sync($)
  const v = (await getView($))!
  const arg = args.trim()
  if (arg === '') return isOff(v.why) ? (v.why === 'unreadable' ? SCREEN.unreadable : WHY[v.why as keyof typeof WHY]) : asText(v.doc, await $.clock.now())
  if (arg !== 'on' && arg !== 'off') return COMMAND.usage
  const p = await fileOf($, v.sid)
  if (p === undefined) return WHY.badId
  if (arg === 'off') await drop($).catch(() => undefined)
  const r = await update($, p, d => ({ ...d, off: arg === 'off' }), arg === 'on')
  if (arg === 'off') await Promise.all([hide($), drop($)])
  await sync($)
  return r === 'unreadable' ? SCREEN.unreadable : !r.isSaved ? COMMAND.unsaved[arg] : arg === 'on' ? COMMAND.on : COMMAND.off
}
