// The hooks and the drawing: the overview beside the chat or one line above the prompt box, the tick's stay and fade, the glow of a new row, the redraw each
// minute, the agent's tool.
import type { Register } from 'claude-code'
import type { Doc, Item } from './rules.ts'
import { isFresh, KINDS, reopen, tick } from './rules.ts'
import { toolCalled, turnEnd, turnStarted } from './check.ts'
import { getFx, getMinute, getSeat, getShowDone, getView, patchFx, patchSeat, setMinute, setShowDone, setView } from './store.ts'
import { ago, COMMAND, SCREEN, SECTION, TOOL, WHY } from './texts.ts'
import { change, clickedRow, ended, heard, hide, isOff, isReloading, omit, open, openDoc, PANE, reload, reloadEnded, reloadStarted, show, sync, overview, useTool } from './view.ts'

const LINGER = 1500
const STEP = 100
const FADE = ['#888888cc', '#88888899', '#88888866', '#88888833']
const GLOW = ['#3cbcb866', '#3cbcb84d', '#3cbcb833', '#3cbcb81a']
const NEEDED = { borderColor: '#3cbcb8a6', backgroundColor: '#3cbcb81a' }
// The pane's one timer: each drawing starts it anew, so a pane that is no longer drawn has none.
let redraw: { cancel: () => void } | undefined

// A tick stays LINGER ms, fades in steps, then is written as done by the person. A second press in that time undoes it; an older press's timer never ends a newer one.
async function press($: any, id: string): Promise<void> {
  if ((await getFx($))[id]?.kind === 'tick') return void (await patchFx($, x => omit(x, id)))
  const [at, sid] = [await $.clock.now(), (await getView($))?.sid]
  await patchFx($, x => ({ ...x, [id]: { kind: 'tick', at, sid } }))
  fade($, id, at, 0)
}
function fade($: any, id: string, at: number, n: number): void {
  void $.clock.after(n === 0 ? LINGER : STEP, async () => {
    const f = (await getFx($))[id]
    if (f?.at !== at) return
    if (n < FADE.length) {
      await patchFx($, x => (x[id]?.at === at ? { ...x, [id]: { ...x[id]!, step: n } } : x))
      return fade($, id, at, n + 1)
    }
    await change($, (d, now) => tick(d, id, now), f.sid)
    await patchFx($, x => (x[id]?.at === at ? omit(x, id) : x))
    await clickedRow($, f.sid)
  })
}
function glow($: any, id: string, at: number, n: number): void {
  void $.clock.after(n === 0 ? 700 : 150, async () => {
    await patchFx($, x => (x[id]?.at !== at ? x : n + 1 < GLOW.length ? { ...x, [id]: { kind: 'glow', at, step: n + 1 } } : omit(x, id)))
    if (n + 1 < GLOW.length) glow($, id, at, n + 1)
  })
}
async function landed($: any, sid: string, doc: Doc, added: string[]): Promise<void> {
  if ((await $.session.id()) !== sid) return
  const v = await getView($)
  await setView($, { ...v, sid, doc })
  const at = await $.clock.now()
  await patchFx($, x => ({ ...x, ...Object.fromEntries(added.map(id => [id, { kind: 'glow', at, step: 0 }])) }))
  for (const id of added) glow($, id, at, 0)
}
// A document's name as a file: link, which VS Code draws only because the plugin answers the press itself; `_` and `@` are escaped so a name never turns into
// emphasis or an address, and brackets in the path are encoded so they never end the link.
const docLink = (path: string): string => `[${path.split('/').at(-1)!.replace(/[\\_@]/g, '\\$&')}](file://${encodeURI(path).replaceAll('(', '%28').replaceAll(')', '%29')})`

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const held = ((await $.command.list().catch(() => [])) as { name: string; source: string }[]).some(c => c.name === 'overview' && c.source !== 'plugin')
    if (held) $.ui.toast(COMMAND.taken)
    else await $.command.register({ name: 'overview', description: COMMAND.description }).catch(() => $.ui.toast(COMMAND.failed))
    await $.tool.register({ name: TOOL.name, description: TOOL.description, inputSchema: TOOL.schema, isDeferred: false }).catch(() => undefined)
    // No sync here: no surface is attached yet, so the overview would read as not drawn. The first drawing syncs.
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    await ended($, e.reason).catch(() => undefined)
    return next(e)
  })

  // Every message is heard for the check; our failure never holds a message up.
  on('prompt.submit', async ($, e, next) => {
    await heard($, e).catch(() => undefined)
    return next(e)
  })

  // The standing instruction, where the request offers the tool it is about.
  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    return e.tools.includes('mcp__overview__overview') ? { ...r, sections: [...r.sections, SECTION] } : r
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) turnStarted(e.text)
    if (e.agentId === undefined) await reloadStarted($, e).catch(() => undefined)
    return next(e)
  })

  // A tool Claude uses makes a plugin's turn count; a tool another plugin calls itself does not.
  on('tool.call', async ($, e, next) => {
    if (e.agentId === undefined) toolCalled(next.origin.plugin)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId === undefined) await reloadEnded($, e.turnId).catch(() => undefined)
    if (e.agentId === undefined) await sync($).catch(() => undefined)
    if (e.agentId === undefined) turnEnd($, (sid, doc, added) => landed($, sid, doc, added))
    return r
  })

  on('tool.run', { tool: 'mcp__overview__overview' }, async ($, e) => (await useTool($, e)) as any)

  on('command.run', { command: 'overview' }, async ($, e) => ({ text: await overview($, e.origin, e.args), isTextDisplayOnly: true as const }))

  on('ui.close', { id: PANE }, async ($, e, next) => {
    const r = await next(e)
    redraw?.cancel()
    const isPerson = (e.origin as any)?.kind === 'person'
    await patchSeat($, s => ({ isUp: false, isAsked: false, isShut: isPerson ? !s.isAsked : s.isShut })).catch(() => undefined)
    return r
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (e.surface === 'mobile') return next(e)
    const { Box, Text, Button, Markdown } = $.ui.resolve(e)
    const v = await getView($)
    if (v === undefined) return void $.clock.after(1, () => sync($)), <Text dimColor>…</Text>
    const [fx, isDoneOpen, now] = [await getFx($), await getShowDone($), await $.clock.now()]
    const isChecking = await isReloading($, now)
    if (isOff(v.why)) return <Text dimColor>{v.why === 'unreadable' ? SCREEN.unreadable : WHY[v.why as keyof typeof WHY]}</Text>
    // The read ties this drawing to the value the timer writes.
    await getMinute($)
    redraw?.cancel()
    redraw = $.clock.after(60_000, () => setMinute($, now))
    const done = v.doc.items.filter(i => i.done !== undefined && isFresh(i, now)).sort((a, b) => b.done!.at - a.done!.at)
    const isClaude = (i: Item) => i.done?.by === 'claude' || i.done?.by === 'agent'
    // The one column of buttons at the right.
    const button = (key: string, mark: string, onPress: unknown) => <Box width={3.5} flexShrink={0} justifyContent="center"><Button key={key} dimColor onPress={onPress as any}>{mark}</Button></Box>
    // A row of any kind: its text and document, how long ago when it needs the person, and its one button, which settles it or brings it back. Only a "you" row's tick can be undone.
    const row = (i: Item) => {
      const f = fx[i.id]
      const put = (to: typeof tick) => async () => (await change($, (d, t) => to(d, i.id, t)), await clickedRow($))
      const [mark, onPress] = i.done !== undefined ? ['↩\ufe0e', put(reopen)] : i.kind === 'you' ? ['✓', () => press($, i.id)] : ['✕', put(tick)]
      return (
        <Box key={`row:${i.id}`} flexDirection="row" flexWrap="nowrap" columnGap={1}>
          <Box flexDirection="column" flexGrow={1} flexShrink={1}>
            {i.done !== undefined ? <Text dimColor>{SCREEN.closed(i.text, isClaude(i))}</Text>
              : <Text strikethrough={f?.kind === 'tick'} color={f?.kind === 'tick' && f.step !== undefined ? FADE[f.step] : 'text'} backgroundColor={f?.kind === 'glow' ? GLOW[f.step ?? 0] : undefined}>{i.text}</Text>}
            {i.doc === undefined || i.done !== undefined ? null : <Markdown key={`open:${i.id}`} text={docLink(i.doc)} onLinkPress={() => openDoc($, i.doc!)} />}
          </Box>
          {i.kind === 'you' && i.done === undefined ? <Box width={6} flexShrink={0} justifyContent="flex-end"><Text dimColor wrap="end">{ago(now - i.at)}</Text></Box> : null}
          {button(`btn:${i.id}`, mark, onPress)}
        </Box>
      )
    }
    const card = (key: string, kids: any[], tone: object = {}) => <Box key={key} flexDirection="column" rowGap={0.5} borderStyle="round" paddingX={1} paddingY={0.4} {...tone}>{kids}</Box>
    const section = (k: Item['kind']) => {
      const rows = open(v.doc, k, now)
      if (rows.length === 0) return k === 'you' ? card(k, [<Text key="head" bold>{SCREEN.heads[k]}</Text>, <Text key="none" dimColor>{SCREEN.none}</Text>]) : null
      return card(k, [<Text key="head" bold color={k === 'you' ? 'blue' : undefined}>{`${SCREEN.heads[k]} (${rows.length})`}</Text>, ...rows.map(row)], k === 'you' ? NEEDED : {})
    }
    return (
      <Box flexDirection="column" rowGap={0.5}>
        <Box flexDirection="row" flexWrap="nowrap" alignItems="center" columnGap={1} paddingX={1} minHeight={1.5}>
          <Box flexGrow={1} flexShrink={1}><Text dimColor>{isChecking ? SCREEN.checking : SCREEN.checked(v.doc.checked === undefined ? undefined : now - v.doc.checked)}</Text></Box>
          {button('reload', '↻', () => reload($))}
        </Box>
        {v.doc.late === undefined ? null : <Text dimColor>{SCREEN.late[v.doc.late]}</Text>}
        {KINDS.map(section)}
        {done.length === 0 ? null : card('done', [
          <Box key="head" flexDirection="row" flexWrap="nowrap" columnGap={1}>
            <Box flexGrow={1} flexShrink={1}><Text dimColor>{SCREEN.done(done.length, done.filter(isClaude).length)}</Text></Box>
            <Button key="fold" dimColor onPress={() => setShowDone($, !isDoneOpen)}>{SCREEN.fold(isDoneOpen)}</Button>
          </Box>,
          ...(isDoneOpen ? done.map(row) : []),
        ])}
      </Box>
    )
  })

  // Wide chat: the overview sits beside it and nothing is above the prompt box. Narrow: one line, and a click opens the overview in its place. Never both.
  // On the phone, where no pane is drawn, the line only.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const v = await getView($)
    if (v === undefined) void $.clock.after(1, () => sync($))
    if (v === undefined || isOff(v.why)) return next(e)
    const line = SCREEN.line(open(v.doc, 'you').length, open(v.doc, 'note', await $.clock.now()).length)
    if (e.surface === 'mobile') return line === '' ? next(e) : (({ Text }) => <Text dimColor>{line}</Text>)($.ui.resolve(e))
    if (v.why === 'surface') return next(e)
    const s = await getSeat($)
    const isWide = e.viewport?.isFullscreen === true
    if (isWide && !s.isUp && !s.isShut) return void $.clock.after(1, () => show($, { isAsked: false })), next(e)
    if (!isWide && s.isUp && !s.isAsked) void $.clock.after(1, () => hide($))
    if (isWide && s.isUp && s.isAsked) void $.clock.after(1, () => patchSeat($, x => ({ ...x, isAsked: false })))
    if (s.isUp || line === '') return next(e)
    const { Button } = $.ui.resolve(e)
    return <Button key="show" dimColor onPress={() => show($, isWide ? { isShut: false } : { isAsked: true })}>{line}</Button>
  })
}
