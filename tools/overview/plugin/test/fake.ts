// A fake of the engine's `$` for the specs: files with versions, state with versions, a clock that moves only when a spec or a sleep moves it, the environment.
export const HOME = '/Users/x'
export const T0 = 1_800_000_000_000

const yieldNow = () => new Promise<void>(r => setImmediate(r))
// Worded unlike the engine's own error, so no code may tell a missing file by the text.
const gone = (p: string) => new Error(`nothing at ${p}`)

export function fake(o: { env?: Record<string, string> } = {}) {
  const h = {
    now: T0,
    env: { HOME, ...o.env } as Record<string, string>,
    files: new Map<string, { text: string; version: number }>(),
    // Texts the next reads of a path see before its real text: a file caught half written.
    torn: new Map<string, string[]>(),
    unreadable: new Set<string>(),
    unwritable: new Set<string>(),
    noVersion: new Set<string>(),
    // Paths a rule keeps the plugin from looking at.
    refused: new Set<string>(),
    writes: [] as string[],
    state: new Map<string, { value: unknown; version: number; lasts?: string }>(),
    version: 0,
    sid: 'sid-00000001',
    surfaces: ['vscode'] as string[],
    rows: [] as { role: 'user' | 'assistant'; text: string; uuid: string; toolUses?: unknown[] }[],
    // The prompt cache: warm, cold, or (undefined) no response yet. `isForkable` false: the engine has nothing to fork.
    isWarm: true as boolean | undefined,
    isForkable: true,
    forks: [] as { prompt: string; effort?: string }[],
    // The model's next answers: a text, a function that answers one, or nothing (not answered).
    answers: [] as (string | (() => string | undefined | Promise<string | undefined>) | undefined)[],
    prompts: [] as string[],
    // What the plugin submitted into the chat, as it passed it.
    submitted: [] as object[],
    // How the next submits end instead of entering: a drop, or a throw.
    submits: [] as (() => object)[],
    links: new Set<string>(),
    runs: [] as string[][],
    exit: 0 as number | undefined,
    toasts: [] as string[],
    timers: [] as { at: number; f: () => Promise<unknown> }[],
    panes: [] as { id: string }[],
  }
  const file = (p: string, text: string) => h.files.set(p, { text, version: ++h.version })
  // Runs every timer, the earliest first and those the timers start included, and moves the clock to each.
  const timers = async () => {
    while (h.timers.length > 0) {
      const t = h.timers.reduce((a, b) => (b.at < a.at ? b : a))
      h.timers.splice(h.timers.indexOf(t), 1)
      h.now = Math.max(h.now, t.at)
      await t.f()
    }
  }
  const say = (role: 'user' | 'assistant', text: string, toolUses?: unknown[]) => h.rows.push({ role, text, uuid: `u${h.rows.length + 1}`, ...(toolUses === undefined ? {} : { toolUses }) })
  const $ = {
    env: { get: async (k: string) => h.env[k] },
    clock: {
      now: async () => h.now,
      sleep: async (ms: number) => {
        h.now += ms
        await yieldNow()
      },
      after: (ms: number, f: () => Promise<unknown>) => {
        const t = { at: h.now + ms, f }
        h.timers.push(t)
        return { cancel: () => void (h.timers = h.timers.filter(x => x !== t)) }
      },
    },
    session: {
      id: async () => h.sid,
      surfaces: async () => h.surfaces,
      // Masks what looks like a key, as a whole: a cut key is not found.
      redact: async (t: string) => {
        if (t.length > 100_000) throw new Error('too long')
        return t.replace(/sk-[A-Za-z0-9]{20,}/g, '[REDACTED]')
      },
      messages: async (a: { last: number }) => {
        await yieldNow()
        return h.rows.slice(-a.last)
      },
      usage: async () => ({ ...(h.isWarm === undefined ? {} : { promptCache: { isWarm: h.isWarm } }) }),
    },
    ui: {
      panes: async () => h.panes,
      open: async (o: { id: string }) => ((h.panes = [{ id: o.id }]), { isPlaced: true }),
      close: async () => void (h.panes = []),
      toast: (t: string) => void h.toasts.push(t),
    },
    // The exit code is h.exit; undefined stands for a command that cannot start.
    process: {
      run: async (argv: string[]) => {
        h.runs.push(argv)
        if (h.exit === undefined) throw new Error('ENOENT')
        return { exitCode: h.exit, stdout: '', stderr: '' }
      },
    },
    prompt: {
      submit: async (a: { text: string }) => (h.submitted.push(a), h.submits.shift()?.() ?? { text: a.text }),
    },
    model: {
      fork: async (r: { prompt: string; effort?: string }) => {
        if (!h.isForkable) return { isAnswered: false, reason: 'nothing-to-fork' }
        h.forks.push(r)
        h.prompts.push(r.prompt)
        const usage = { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 5000, cache_creation_input_tokens: 100 }
        const a = h.answers.shift()
        return a === undefined ? { isAnswered: false, reason: 'empty-reply', usage } : { isAnswered: true, text: typeof a === 'string' ? a : await a(), usage }
      },
    },
    fs: {
      stat: async (p: string) => {
        await yieldNow()
        const f = h.files.get(p)
        if (f === undefined) throw gone(p)
        return { kind: 'file', size: Buffer.byteLength(f.text), mtimeMs: h.now, isLink: h.links.has(p), ...(h.noVersion.has(p) ? {} : { version: f.version }) }
      },
      exists: async (p: string) => {
        if (h.refused.has(p)) throw new Error(`exists ${p} refused`)
        return h.files.has(p)
      },
      read: async (p: string, opt: { length?: number } = {}) => {
        await yieldNow()
        const f = h.files.get(p)
        if (f === undefined || h.unreadable.has(p)) throw new Error(`read ${p} failed`)
        const t = h.torn.get(p)?.shift() ?? f.text
        return opt.length === undefined ? t : Buffer.from(t).subarray(0, opt.length).toString()
      },
      write: async (p: string, text: string, opt?: { ifVersion: number }) => {
        await yieldNow()
        if (h.unwritable.has(p)) throw new Error(`write ${p} failed`)
        const at = h.files.get(p)?.version ?? 0
        if (opt?.ifVersion !== undefined && opt.ifVersion !== at) return { isSet: false, version: at }
        h.writes.push(p)
        file(p, text)
        return opt === undefined ? undefined : { isSet: true, version: h.version }
      },
      list: async (dir: string) => {
        await yieldNow()
        const names = [...h.files.keys()].filter(f => f.startsWith(`${dir}/`) && !f.slice(dir.length + 1).includes('/'))
        if (names.length === 0) throw gone(dir)
        return names.map(f => ({ name: f.slice(dir.length + 1), kind: 'file', size: 0, mtimeMs: 0, isLink: false }))
      },
    },
    state: {
      get: async (ref: { key: string }) => {
        const s = h.state.get(ref.key)
        return { value: s?.value, version: s?.version ?? 0 }
      },
      set: async (ref: { key: string }, value: unknown, opt: { ifVersion?: number; lasts?: string } = {}) => {
        await yieldNow()
        const at = h.state.get(ref.key)?.version ?? 0
        if (opt.ifVersion !== undefined && opt.ifVersion !== at) return { isSet: false, version: at }
        h.state.set(ref.key, { value: structuredClone(value), version: ++h.version, lasts: opt.lasts })
        return { isSet: true, version: h.version }
      },
    },
  }
  return { $, h, file, timers, say }
}
