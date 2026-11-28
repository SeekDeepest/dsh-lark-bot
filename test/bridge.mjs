/**
 * Hermetic unit tests for cross-session forwarding. No network, no DSH.
 *
 * Usage: node test/bridge.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'feishu-bridge-'))

const { approvalCardJson, firstAnswer, promptTargetOf, questionCardJson, watchChatOf } = await import('../index.js')

/** Settle a promise with a sentinel so "still waiting" is assertable. */
const outcome = (promise, ms = 50) => Promise.race([
  promise.then((value) => ({ state: 'settled', value }), (error) => ({ state: 'rejected', error })),
  new Promise((resolve) => setTimeout(() => resolve({ state: 'waiting' }), ms)),
])
const never = () => new Promise(() => {})

// 1. Forwarding is off unless asked for: a session with no card target stays silent.
assert.deepEqual(promptTargetOf({}, 'session-a'), { chatId: '', foreign: false })
assert.deepEqual(
  promptTargetOf({ watchAllSessions: false, defaultChatId: 'oc_own' }, 'session-a'),
  { chatId: '', foreign: false },
)

// 2. A session the channel owns keeps its own chat, even with forwarding on.
assert.deepEqual(
  promptTargetOf({ sessionId: 'session-a', defaultChatId: 'oc_own', watchAllSessions: true }, 'session-a'),
  { chatId: 'oc_own', foreign: false },
)

// 3. Somebody else's session goes to the watch chat and is marked foreign.
assert.deepEqual(
  promptTargetOf(
    { sessionId: 'session-a', defaultChatId: 'oc_own', watchAllSessions: true, watchChatId: 'oc_watch' },
    'session-b',
  ),
  { chatId: 'oc_watch', foreign: true },
)

// 4. No watchChatId falls back to the row's defaultChatId.
assert.deepEqual(
  promptTargetOf(
    { sessionId: 'session-a', defaultChatId: 'oc_own', watchAllSessions: true, watchChatId: '' },
    'session-b',
  ),
  { chatId: 'oc_own', foreign: true },
)

// 5. Forwarding on with nowhere to send still reports foreign, so callers can
//    fall through to the session instead of inventing a chat.
assert.deepEqual(promptTargetOf({ watchAllSessions: true }, 'session-b'), { chatId: '', foreign: true })
assert.equal(watchChatOf({ watchChatId: 'oc_a', defaultChatId: 'oc_b' }), 'oc_a')
assert.equal(watchChatOf({ watchChatId: '', defaultChatId: 'oc_b' }), 'oc_b')
assert.equal(watchChatOf({}), '')

// 6. `next()` rejecting means nobody can answer there — that must not end the wait,
//    or the prompt vanishes from the one surface that can still take an answer.
assert.deepEqual(await outcome(firstAnswer(never(), () => Promise.reject(new Error('no answerer')), true)), {
  state: 'waiting',
})

// 7. `next()` resolving "unavailable" is the same thing.
assert.deepEqual(await outcome(firstAnswer(never(), async () => 'unavailable', true)), { state: 'waiting' })

// 8. Whichever side answers first wins.
assert.deepEqual(
  await firstAnswer(never(), async () => 'allowed-once', true),
  { side: 'session', value: 'allowed-once' },
)
assert.deepEqual(await firstAnswer(Promise.resolve('rejected'), never, true), { side: 'chat', value: 'rejected' })

// 9. With watchWaitForGui off, the session is never asked at all.
let asked = 0
assert.deepEqual(
  await outcome(firstAnswer(never(), async () => { asked += 1; return 'allowed-once' }, false)),
  { state: 'waiting' },
)
assert.equal(asked, 0)

// 10. A forwarded prompt says where it came from; a native one does not.
const forwarded = questionCardJson({
  callId: 'c1',
  questions: [{ id: 'q', question: '继续吗？', options: [{ label: '是' }, { label: '否' }] }],
  source: '修卡片渲染（D:\\work\\demo）',
})
assert.ok(
  forwarded.body.elements.some((element) => element.tag === 'markdown' && String(element.content).includes('来自：修卡片渲染')),
  'a forwarded question card names its session',
)
const native = questionCardJson({
  callId: 'c1',
  questions: [{ id: 'q', question: '继续吗？', options: [{ label: '是' }, { label: '否' }] }],
})
assert.ok(!JSON.stringify(native).includes('来自：'), 'a native question card stays anonymous')

// 11. Same for approvals, including the markdown escaping of the label.
const forwardedApproval = approvalCardJson({ toolName: 'pwsh', reason: 'rm -rf', source: 'a*b_c' })
assert.ok(
  forwardedApproval.body.elements.some((element) => element.tag === 'markdown' && String(element.content).includes('来自：a')),
  'a forwarded approval card names its session',
)
assert.ok(!JSON.stringify(approvalCardJson({ toolName: 'pwsh' })).includes('来自：'))

console.log('bridge: all assertions passed')