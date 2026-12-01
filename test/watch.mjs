/**
 * Hermetic unit tests for the `/watch` forwarding switch.
 *
 * The switch has two layers — the row config (a default) and the state file (what
 * `/watch` wrote) — and one downstream consumer, `promptTargetOf`, which decides
 * whether a prompt goes to the chat at all. These tests pin all three, because a
 * switch that reports "on" while the router disagrees is worse than no switch.
 *
 * Usage: node test/watch.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'feishu-watch-'))
process.env.DSH_HOME = home

const {
  describeWatch,
  promptTargetOf,
  setWatchSettings,
  watchCommand,
  watchSettingsOf,
} = await import('../index.js')

const config = { stateFile: join(home, 'state.json') }
const readState = () => JSON.parse(readFileSync(config.stateFile, 'utf8'))

// 1. With nothing configured the switch is off, and both prompt kinds are armed
//    so that a later `/watch on` needs one click rather than three.
assert.deepEqual(watchSettingsOf(config), {
  allSessions: false,
  mode: 'answer',
  approvals: true,
  questions: true,
  done: false,
})

// 2. The row config is the default: a profile that never sends `/watch` behaves
//    exactly as before this command existed.
assert.deepEqual(watchSettingsOf({ ...config, watchAllSessions: true, watchMode: 'notify' }), {
  allSessions: true,
  mode: 'notify',
  approvals: true,
  questions: true,
  done: false,
})

// 3. What `/watch` wrote wins over the row config, including "off" over "on".
setWatchSettings(config, { allSessions: false, mode: 'notify', approvals: false })
const stored = watchSettingsOf({ ...config, watchAllSessions: true, watchMode: 'answer' })
assert.equal(stored.allSessions, false)
assert.equal(stored.mode, 'notify')
assert.equal(stored.approvals, false)
assert.equal(stored.questions, true, 'an untouched kind keeps its default')
assert.equal(readState().watch.allSessions, false, 'the switch is persisted, not just held in memory')

// 4. Off means "the desktop handles it": no chat target, so the caller falls
//    through to the session's own surface instead of posting a card.
assert.deepEqual(promptTargetOf(config, 'session-gui-1', 'approval'), { chatId: '', foreign: false })
assert.deepEqual(promptTargetOf(config, 'session-gui-1', 'question'), { chatId: '', foreign: false })

// 5. On routes both kinds to the watch chat, and marks them foreign so the
//    desktop keeps its own answering surface.
setWatchSettings(config, { allSessions: true, approvals: true, questions: true })
const watchConfig = { ...config, watchChatId: 'oc_watch' }
assert.deepEqual(promptTargetOf(watchConfig, 'session-gui-1', 'approval'), { chatId: 'oc_watch', foreign: true })
assert.deepEqual(promptTargetOf(watchConfig, 'session-gui-1'), { chatId: 'oc_watch', foreign: true })

// 6. The per-kind switches are independent: silencing approvals must not silence
//    questions, or `/watch approval off` would be the same as `/watch off`.
setWatchSettings(config, { approvals: false })
assert.deepEqual(promptTargetOf(watchConfig, 'session-gui-1', 'approval'), { chatId: '', foreign: false })
assert.deepEqual(promptTargetOf(watchConfig, 'session-gui-1', 'question'), { chatId: 'oc_watch', foreign: true })
setWatchSettings(config, { approvals: true, questions: false })
assert.deepEqual(promptTargetOf(watchConfig, 'session-gui-1', 'question'), { chatId: '', foreign: false })
assert.deepEqual(promptTargetOf(watchConfig, 'session-gui-1', 'approval'), { chatId: 'oc_watch', foreign: true })

// 7. A session the channel owns is never forwarded, whatever the switch says:
//    its own chat is the answering surface. (Ownership means "we can resolve the
//    chat this session answers into" — a pinned session with no chat is not owned,
//    it just has nowhere to post.)
setWatchSettings(config, { allSessions: true, approvals: true, questions: true })
const ownedConfig = { ...config, sessionId: 'session-owned', defaultChatId: 'oc_owned' }
assert.deepEqual(promptTargetOf(ownedConfig, 'session-owned', 'approval'), { chatId: 'oc_owned', foreign: false })
assert.deepEqual(promptTargetOf(ownedConfig, 'session-owned', 'question'), { chatId: 'oc_owned', foreign: false })

// 8. `/watch` with no argument reports state and teaches the grammar.
const shown = await watchCommand(config, 'oc_watch', '')
assert.equal(shown.changed, false)
assert.match(shown.text, /转发：开启/)
assert.match(shown.text, /\/watch approval on\|off/)

// 9. The verbs move the switch and say so in the reply.
const on = await watchCommand(config, 'oc_watch', 'off')
assert.equal(on.changed, true)
assert.equal(watchSettingsOf(config).allSessions, false)
assert.match(on.text, /转发：关闭/)

const notify = await watchCommand(config, 'oc_watch', 'notify')
assert.equal(watchSettingsOf(config).mode, 'notify')
assert.equal(watchSettingsOf(config).allSessions, true)
assert.match(notify.text, /只通知/)

const answer = await watchCommand(config, 'oc_watch', 'answer')
assert.equal(watchSettingsOf(config).mode, 'answer')
assert.match(answer.text, /可以直接裁决/)

// 10. Per-kind verbs, including the bare form which only reports.
const approvalOff = await watchCommand(config, 'oc_watch', 'approval off')
assert.equal(approvalOff.changed, true)
assert.equal(watchSettingsOf(config).approvals, false)
assert.equal(watchSettingsOf(config).questions, true)
assert.match(approvalOff.text, /提问仍然转发/)

const bare = await watchCommand(config, 'oc_watch', 'approval')
assert.equal(bare.changed, false)
assert.match(bare.text, /审批转发：关/)

// 11. Unknown words are answered, not guessed at — a typo must not silently flip
//    notifications off while the user believes they turned them on.
const before = watchSettingsOf(config)
const unknown = await watchCommand(config, 'oc_watch', 'onn')
assert.equal(unknown.changed, false)
assert.deepEqual(watchSettingsOf(config), before)
assert.match(unknown.text, /没看懂/)

// 12. The status paragraph names the target and both kinds, so one glance is
//    enough to know where a prompt would land.
const described = describeWatch({ ...config, watchChatId: 'oc_watch' }, watchSettingsOf(config), '')
assert.match(described, /oc_watch/)
assert.match(described, /审批：不转发 · 提问：转发/)

// 13. `reset` drops the override so the row config speaks again — the point of a
//     runtime switch is that it can be taken back.
setWatchSettings(config, { allSessions: false })
await watchCommand(config, 'oc_watch', 'reset')
assert.equal(readState().watch, null)
assert.equal(watchSettingsOf({ ...config, watchAllSessions: true }).allSessions, true)
assert.equal(watchSettingsOf(config).allSessions, false, 'with no override the config default applies')

console.log('watch: all assertions passed')