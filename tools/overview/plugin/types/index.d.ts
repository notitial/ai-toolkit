export type Kind = 'you' | 'work' | 'wait' | 'note'
// Who closed a row: the person, the overview's check, or the chat's agent through its tool. `dismissed` is the person too, in older files only: read, never written.
export type By = 'you' | 'claude' | 'dismissed' | 'agent'
// `doc`: on a "you" row only, the path of the one document it is about.
// `set`: who last set the row by hand, and when: the chat's agent through its tool (added or rewritten), or the person (reopened).
// `claude`: the agent touched the row, but its text is still the check's. Absent: the check added it.
export type Item = { id: string; kind: Kind; text: string; doc?: string; at: number; set?: { by: 'agent' | 'you' | 'claude'; at: number }; done?: { by: By; at: number }; known?: 'done' | 'open' }
export type Late = 'check' | 'full' | 'unsaved'
// What the checks of this chat cost: checks run, turns skipped because the agent kept the overview itself, and the model's tokens.
export type Spend = { checks: number; skips: number; in: number; out: number }
export type Doc = { v: 2; about: string; checked?: number; spend?: Spend; n: number; items: Item[]; late?: Late; off?: boolean }
export type Why = 'person' | 'rules' | 'badId' | 'unreadable' | 'surface'
export type View = { sid: string; doc: Doc; why?: Why }
export type Fx = Record<string, { kind: 'tick' | 'glow'; at: number; step?: number; sid?: string }>
export type Seat = { isShut: boolean; isAsked: boolean; isUp: boolean }
// The person's press on reload in chat `sid`, until the turn it started ends: `turnId` once that turn has begun.
export type Reload = { sid: string; at: number; turnId?: string } | null
export type Cursor = { sid: string; uuid: string } | null

declare module 'claude-code' {
  interface PluginState {
    overview: { view: View; fx: Fx; seat: Seat; showDone: boolean; cursor: Cursor; minute: number; reload: Reload }
  }
}
