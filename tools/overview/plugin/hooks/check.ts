// The check after a quiet spell: which turns count, the wait, why no check may run, one fork of the chat and what lands of its answer.
import type { Why } from '../types/index.d.ts'
import type { Answer, Doc } from './rules.ts'
import { apply, isDoc, isFresh, parseAnswer, spend } from './rules.ts'
import { isSid, readDoc, overviewDir, update } from './store.ts'
import { forkPrompt } from './texts.ts'

// How long no counted turn has run before the chat is forked.
export const QUIET_MS = 120_000
// What $.session.redact takes in one call.
export const REDACT_MAX = 100_000
const WRITES = ['Write', 'Edit', 'MultiEdit']
// How many of the chat's newest messages are searched for the documents Claude wrote.
const DOC_ROWS = 500
// How many messages are kept while they wait for their turn.
const WAITING_MAX = 20
export type Landed = (sid: string, doc: Doc, added: string[]) => Promise<unknown>

// Module memory, lost at a plugin reload: the messages not from a plugin that no turn has started with yet, whether the running turn counts, whether a counted
// turn ended since the last check, whether the agent changed rows since then, the wait's timer and a check that is under way.
const mem = { waiting: [] as string[], isCounted: false, isDue: false, isKept: false, timer: undefined as { cancel: () => void } | undefined, running: undefined as Promise<void> | undefined }
export const resetCheck = (): void => void (leave(), (mem.running = undefined))
export const idle = (): Promise<void> => mem.running ?? Promise.resolve()

// Which turns count is decided by the four functions below and nowhere else: a turn that a message from the person or another session starts or joins, one the engine starts itself (a finished
// background task, a scheduled prompt), and one a plugin started in which Claude used a tool. A turn that counts starts the wait anew; no other turn touches it.
function count(): void {
  if (mem.isCounted) return
  mem.isCounted = true
  mem.timer?.cancel()
}
// prompt.submit. A turn starts with its message's text as sent; a command's or skill's with tags that name it, and a plugin's is framed (this plugin's own never
// comes by here). A message that comes into a running turn counts that turn, and is kept too: queued, it starts a turn of its own.
const TAG = '<command-name>/'
export function heard(e: { origin?: { kind?: string }; text: string; turnId?: string; command?: { name: string } }): void {
  if (e.origin?.kind === 'plugin') return
  const sent = e.command === undefined ? e.text : `${TAG}${e.command.name}</command-name>`
  mem.waiting = [...mem.waiting, sent].slice(-WAITING_MAX)
  if (e.turnId !== undefined) count()
}
// turn.start of the main loop.
export function turnStarted(text: string): void {
  mem.isCounted = false
  const i = mem.waiting.findIndex(w => w === text || (w.startsWith(TAG) && text.includes(w)))
  if (i < 0) return
  mem.waiting = mem.waiting.toSpliced(i, 1)
  count()
}
// tool.call of the main loop, by who calls: "engine" is Claude, any other name a plugin's own call.
export const toolCalled = (by: string): void => void (by === 'engine' && count())

// At a /clear or a resume: the wait and what was counted belong to the chat that ended. A check already under way still lands in its own chat.
export function leave(): void {
  mem.timer?.cancel()
  Object.assign(mem, { waiting: [], isCounted: false, isDue: false, isKept: false, timer: undefined })
}
// The main agent changed the overview with its tool: the wait now running ends without a check.
export const toolUsed = (): void => void (mem.isKept = true)

// Why no check may run for this chat now; undefined when one may.
export async function why($: any, sid: string, doc: Doc): Promise<Why | undefined> {
  if (!isSid(sid)) return 'badId'
  if (doc.off === true) return 'person'
  if (!(await $.session.surfaces()).includes('vscode')) return 'surface'
  return undefined
}

// turn.complete of the main loop: the end of a turn that counted starts the wait.
export function turnEnd($: any, landed: Landed): void {
  if (!mem.isCounted) return
  mem.isCounted = false
  mem.isDue = true
  mem.timer?.cancel()
  mem.timer = $.clock.after(QUIET_MS, () => (mem.running = check($, landed).catch(() => undefined).then(() => void (mem.running = undefined))))
}

// The Markdown and HTML files the main agent wrote in the shown chat with a write tool that did not fail, oldest first: the only ones a row may link to.
export async function docsWritten($: any): Promise<string[]> {
  const rows = await $.session.messages({ last: DOC_ROWS })
  const uses: any[] = 'deny' in rows ? [] : rows.flatMap((r: any) => r.toolUses ?? [])
  return uses.filter(u => WRITES.includes(u.tool) && u.isError !== true).map(u => u.input?.file_path).filter(isDoc)
}

// The answer in a fork's text, or undefined when there is none of the right shape.
function read(text: unknown): Answer | undefined {
  try {
    return parseAnswer(JSON.parse(String(text).trim().replace(/^```(json)?|```$/g, '')))
  } catch {
    return undefined
  }
}

// The check: not when the agent changed rows since the last one, when the overview is off or not in VS Code, or when the chat's prompt cache is cold (a fork
// would pay for the whole chat again). The chat id is read before the fork: after a /clear the answer still belongs to the old chat. An answer that is missing
// or of the wrong shape changes no row and is not asked for again.
async function check($: any, landed: Landed): Promise<void> {
  const isWanted = mem.isDue && !mem.isKept
  Object.assign(mem, { isDue: false, isKept: false })
  if (!isWanted) return
  const sid: string = await $.session.id()
  const dir = await overviewDir($)
  if (!isSid(sid) || dir === undefined) return
  const p = `${dir}/${sid}.json`
  const doc = (await readDoc($, p)).doc
  if (doc === undefined || (await why($, sid, doc)) !== undefined || (await $.session.usage()).promptCache?.isWarm !== true) return
  const at = await $.clock.now()
  const r = await $.model.fork({ prompt: forkPrompt(doc.items.filter(i => i.done === undefined && isFresh(i, at)), doc.items.filter(i => i.done !== undefined)), effort: 'low' })
  if (r.reason === 'nothing-to-fork') return
  let ans = r.isAnswered ? read(r.text) : undefined
  if (ans !== undefined) ans = { done: ans.done, add: await Promise.all(ans.add.map(async a => ({ kind: a.kind, text: await $.session.redact(a.text) }))) }
  const u = r.usage
  const cost = { checks: 1, in: (u?.input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0), out: u?.output_tokens ?? 0 }
  const now = await $.clock.now()
  let added: string[] = []
  // A /overview off typed while the fork ran wins: nothing lands.
  const w = await update($, p, d => {
    if (d.off === true) return d
    const x = ans === undefined ? { doc: d, added: [], isChanged: false } : apply(d, ans, now)
    added = x.added
    return spend(x.doc, { ...cost, skips: x.isChanged ? 0 : 1 })
  })
  if (w !== 'unreadable' && w.doc.off !== true) await landed(sid, w.doc, added)
}
