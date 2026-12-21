// The check after a turn: what is remembered of the messages, whether it may send, one check at a time, the rows it reads, the model call and its retry.
import type { Spend, Why } from '../types/index.d.ts'
import type { Answer, Doc, From } from './rules.ts'
import { age, apply, isDoc, isEcho, isFresh, parseAnswer, spend, whoFrom } from './rules.ts'
import { getCursor, getView, isFile, isSid, readDoc, setCursor, overviewDir, update } from './store.ts'
import { prompt, RULES, SCHEMA } from './texts.ts'

const HEARD_MAX = 20
// What $.session.redact takes in one call. A text is cut to it before it is masked and to its real length only after, so a cut secret does not go out.
export const REDACT_MAX = 100_000
const WRITES = ['Write', 'Edit', 'MultiEdit']
// How many of the chat's newest messages are searched for the documents Claude wrote.
const DOC_ROWS = 500
const NONE: Answer = { add: [], done: [] }
export type Landed = (sid: string, doc: Doc, added: string[]) => Promise<unknown>
type Heard = { from: From; text: string }
type Rows = { said: string; uuid?: string }
// What one check works on: a turn's chat, its final answer, whether it ended in an error or a refusal, whether the agent kept the overview, the messages, and `drops` by then.
type Turn = { sid: string; final: string; isFailed: boolean; isKept: boolean; msgs: Heard[]; drops: number }

// Module memory, lost at a plugin reload: messages heard since the last turn's end, those the wanted check will use, whether a check runs and whether another is
// wanted, the last turn (its final answer, its chat, whether it ended in an error or a refusal), whether the agent kept the overview with its tool in this
// turn (`used`), whether a turn that no check has read yet ended without that (`loose`), the turns of ended chats that still wait for their check (`left`), and
// how often all this was dropped.
const mem = { heard: [] as Heard[], pending: [] as Heard[], running: undefined as Promise<void> | undefined, again: false, final: '', sid: '', failed: false, used: false, loose: false, left: [] as Turn[], drops: 0 }
export const resetCheck = (): void => void Object.assign(mem, { heard: [], pending: [], running: undefined, again: false, final: '', sid: '', failed: false, used: false, loose: false, left: [] })
export const idle = (): Promise<void> => mem.running ?? Promise.resolve()
// The turn the next check reads, taken out of the memory, so nothing that ends or starts later changes it.
function take(): Turn {
  const t = { sid: mem.sid, final: mem.final, isFailed: mem.failed, isKept: !mem.loose, msgs: mem.pending, drops: mem.drops }
  Object.assign(mem, { pending: [], loose: false, again: false })
  return t
}
// At a /clear or a resume: what was heard belongs to the chat that ended. A check already running still lands in its own chat, and so does one that waits behind it.
export function leave(): void {
  if (mem.again) mem.left.push(take())
  Object.assign(mem, { heard: [], pending: [], used: false, loose: false })
}
// The chat may not send, found at a message, at a turn's end, by a check or by /overview off: what was heard and the cursor go, and a check that still waits for
// the model neither brings them back nor asks again, so nothing of that time is ever sent.
export async function drop($: any): Promise<void> {
  Object.assign(mem, { heard: [], pending: [], again: false, used: false, loose: false, left: [] })
  mem.drops++
  await setCursor($, null)
}
// The main agent changed the overview with its tool in this turn: the check after it does not call the model.
export const toolUsed = (): void => void (mem.used = true)

// Why no check may send for this chat now; undefined when one may.
export async function why($: any, sid: string, doc: Doc): Promise<Why | undefined> {
  if (!isSid(sid)) return 'badId'
  if (doc.off === true) return 'person'
  if (!(await $.session.surfaces()).includes('vscode')) return 'surface'
  const rules = (await $.session.info()).dataRules
  return !Array.isArray(rules) || rules.length > 0 ? 'rules' : undefined
}

// prompt.submit: who sent each message, and its first REDACT_MAX characters (only the person's are ever sent: `prompt`). This plugin's own message
// never comes by here (the engine does not show a plugin what it submits), so its turn is checked as any other.
export function hear(e: { origin?: { kind?: string }; text: string }): void {
  mem.heard = [...mem.heard, { from: whoFrom(e.origin), text: e.text.slice(0, REDACT_MAX) }].slice(-HEARD_MAX)
}

// turn.complete of the main loop, after the engine's own and a sync: each turn of a chat that may send wants a check, which for an error or a refusal only marks
// the overview as maybe out of date.
export async function turnEnd($: any, e: { reason: string; agentId?: string }, final: string, landed: Landed): Promise<void> {
  if (e.agentId !== undefined) return
  if ((await getView($))?.why !== undefined) return drop($)
  const isUsed = mem.used
  mem.used = false
  if (!isUsed) mem.loose = true
  if (isEcho(mem.heard, final)) return void (mem.heard = [])
  if (e.reason === 'aborted') return
  mem.pending = [...mem.pending, ...mem.heard].slice(-HEARD_MAX)
  mem.heard = []
  mem.final = final
  mem.failed = e.reason !== 'answer'
  mem.sid = await $.session.id()
  if (mem.running !== undefined) return void (mem.again = true)
  let turn: Turn | undefined = take()
  // Started from a timer, so the turn's end is never held up.
  mem.running = new Promise<void>(done => {
    const end = () => ((mem.running = undefined), done())
    Promise.resolve(
      $.clock.after(1, async () => {
        for (; turn !== undefined; turn = mem.left.shift() ?? (mem.again ? take() : undefined))
          if (!(await checkOnce($, turn, landed).catch(() => false))) await keep($, turn).catch(() => undefined)
        end()
      }),
    ).catch(end)
  })
}

// Its chat is still the one shown, and was able to send all the while.
async function isMine($: any, t: Turn): Promise<boolean> {
  return (await $.session.id()) === t.sid && mem.drops === t.drops
}
// After a check that failed, for whatever reason: its messages wait for the next one, and the model reads that turn.
async function keep($: any, t: Turn): Promise<void> {
  if (await isMine($, t)) Object.assign(mem, { loose: true, pending: [...t.msgs, ...mem.pending].slice(-HEARD_MAX) })
}

// The Markdown and HTML files the main agent wrote in the shown chat with a write tool that did not fail, oldest first: the only ones a row may link to.
export async function docsWritten($: any): Promise<string[]> {
  const rows = await $.session.messages({ last: DOC_ROWS })
  const uses: any[] = 'deny' in rows ? [] : rows.flatMap((r: any) => r.toolUses ?? [])
  return uses.filter(u => WRITES.includes(u.tool) && u.isError !== true).map(u => u.input?.file_path).filter(isDoc)
}
// The name stands in the text by itself, not as the end of another file's name.
const isNamed = (said: string, name: string): boolean => said.split(name).slice(0, -1).some(before => !/[\p{L}\p{M}\p{N}._+-]$/u.test(before))
// Those of them Claude's text names, by file name (the newest of a name), that are there on disk.
async function docsNamed($: any, said: string): Promise<Map<string, string>> {
  const named = new Map((/\.(md|html)/i.test(said) ? await docsWritten($) : []).map(p => [p.split('/').at(-1)!, p] as const).filter(([name]) => isNamed(said, name)))
  for (const [name, p] of named) if (!(await isFile($, p))) named.delete(name)
  return named
}

// The rows after the cursor; a deny is asked once more after half a second. With no cursor or a second deny: the turn's final answer alone, and the newest row as the new cursor.
async function rowsAfter($: any, after: string | undefined, final: string): Promise<Rows> {
  for (let i = 0; after !== undefined && i < 2; i++) {
    if (i > 0) await $.clock.sleep(500)
    const rows = await $.session.messages({ after })
    if ('deny' in rows) continue
    const said = rows.filter((r: any) => r.role === 'assistant').map((r: any) => r.text).join('\n\n')
    return { said, uuid: rows.at(-1)?.uuid ?? after }
  }
  const last = await $.session.messages({ last: 1 })
  return { said: final, uuid: 'deny' in last ? undefined : last[0]?.uuid }
}

// Haiku, 30 seconds at most, one retry unless sending was dropped meanwhile; undefined when no answer of the right shape came. Each call's tokens go into `cost`.
async function ask($: any, text: string, cost: Spend, drops: number): Promise<Answer | undefined> {
  for (let i = 0; i < 2 && mem.drops === drops; i++) {
    const r = await $.model.complete({ model: 'haiku', system: RULES, prompt: text, schema: SCHEMA, maxTokens: 1024, timeoutMs: 30_000 }).catch(() => undefined)
    cost.in += r?.usage?.input_tokens ?? 0
    cost.out += r?.usage?.output_tokens ?? 0
    try {
      const ans = r?.isAnswered ? parseAnswer(JSON.parse(String(r.text).replace(/^```(json)?|```$/g, '').trim())) : undefined
      if (ans !== undefined) return ans
    } catch {}
  }
  return undefined
}

// One check, for the chat whose turn ended; its result lands in that chat's file whatever chat is shown by then. When another chat is shown before it reads (a
// handover's /clear right after the turn), it reads nothing of the new chat: only the turn's final answer. False, or a throw, is a
// failure: the cursor stays and the caller keeps the messages (`keep`). When the agent kept the overview in every turn read, or there is no
// text, the model is not called, but the rows are read and the time is stamped.
async function checkOnce($: any, t: Turn, landed: Landed): Promise<boolean> {
  const { sid, final, isFailed, isKept, msgs, drops } = t
  if (mem.drops !== drops) return true
  // The drawing of what landed is no part of the check: its failure loses nothing.
  const show = (doc: Doc, added: string[]): Promise<unknown> => landed(sid, doc, added).catch(() => undefined)
  const dir = await overviewDir($)
  if (!isSid(sid) || dir === undefined) return true
  const p = `${dir}/${sid}.json`
  const doc = (await readDoc($, p)).doc
  if (doc === undefined) return false
  const w = await why($, sid, doc)
  const isHere = (await $.session.id()) === sid
  if (w !== undefined) {
    if (isHere) await drop($)
    return true
  }
  const cur = await getCursor($)
  const cost: Spend = { checks: 0, skips: 0, in: 0, out: 0 }
  let ans: Answer | undefined
  let rows: Rows = { said: '' }
  if (!isFailed) {
    try {
      rows = isHere ? await rowsAfter($, cur?.sid === sid ? cur.uuid : undefined, final) : { said: final }
      const person = msgs.filter(m => m.from === 'person')
      if (isKept) [ans, cost.skips] = [NONE, 1]
      else if (rows.said.trim() === '' && person.length === 0) ans = NONE
      else {
        cost.checks = 1
        // Masked before it is cut, so a secret is never cut in half and sent; a row is masked before it is cleaned and cut. The open rows are masked again: any
        // process can write the file they come from.
        const redact = (s: string): Promise<string> => $.session.redact(s)
        const now = await $.clock.now()
        const start = msgs[0] ?? { from: 'other' as From, text: '' }
        const also = await Promise.all((start.from === 'person' ? person.slice(1) : person).map(async m => (await redact(m.text)).slice(0, 1500)))
        const said = (await redact(rows.said.slice(-REDACT_MAX))).slice(-12_000)
        const open = await Promise.all(doc.items.filter(i => i.done === undefined && isFresh(i, now)).map(async i => ({ ...i, text: await redact(i.text) })))
        const docs = isHere ? await docsNamed($, said) : new Map<string, string>()
        ans = await ask($, prompt(open, start.from, (await redact(start.text)).slice(0, 1500), said, also, [...docs.keys()]), cost, drops)
        if (ans !== undefined) ans = { done: ans.done, add: await Promise.all(ans.add.map(async a => ({ kind: a.kind, text: await redact(a.text), doc: docs.get(a.doc ?? '') }))) }
      }
    } catch {
      ans = undefined
    }
  }
  const now = await $.clock.now()
  if (ans === undefined) {
    const r = await update($, p, d => (d.off === true ? d : spend({ ...age(d, now), late: 'check' }, cost)))
    if (r !== 'unreadable') await show(r.doc, [])
    return false
  }
  let added: string[] = []
  // A /overview off typed while the model answered wins: nothing lands.
  const r = await update($, p, d => {
    if (d.off === true) return d
    const x = apply(d, ans, now)
    added = x.added
    return spend(x.doc, cost)
  })
  if (r === 'unreadable') return false
  if (r.doc.off === true) return true
  // The rows are saved: a cursor that cannot be moved is no failed check, or all this would be sent again.
  if (r.isSaved && rows.uuid !== undefined && (await isMine($, t).catch(() => false))) await setCursor($, { sid, uuid: rows.uuid }).catch(() => undefined)
  await show(r.doc, added)
  return r.isSaved
}
