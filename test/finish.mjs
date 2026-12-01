/**
 * Hermetic unit tests for completion notices ("每轮做完推一条").
 *
 * The notice has four moving parts: what a finished turn is allowed to say, how a
 * session is classified (own / subagent / cancelled), the switch that gates it, and
 * the text itself. Each is pinned here, because a notice that fires for the chat's
 * own session is a duplicate, and one that fires for a subagent is a flood.
 *
 * Usage: node test/finish.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'feishu-finish-'))
process.env.DSH_HOME = home

const {
  finishNoticeText,
  finishSummaryOf,
  formatDuration,
  observeFinish,
  setWatchSettings,
  watchCommand,
  watchSettingsOf,
} = await import('../index.js')

const stateFile = join(home, 'state.json')
const config = { stateFile, watchChatId: 'oc_watch' }
const setState = (value) => writeFileSync(stateFile, JSON.stringify(value), 'utf8')

// The chat already talks to this session; everything else is a foreign session.
setState({ sessionId: 'session-active' })

// 1. Durations stay short and readable; the minute and hour forms pad the smaller
//    unit so two notices never shift a column.
assert.equal(formatDuration(0), '0 秒')
assert.equal(formatDuration(42_000), '42 秒')
assert.equal(formatDuration(135_000), '2 分 15 秒')
assert.equal(formatDuration(3_780_000), '1 小时 03 分')
assert.equal(formatDuration(-5), '0 秒')

// 2. The preview is the first readable line of the answer, not the first line of
//    markdown: headings, links, emphasis and the fence marker are stripped.
assert.equal(finishSummaryOf('## 已完成\n\n细节若干'), '已完成')
assert.equal(finishSummaryOf('**粗体** 和 `代码`'), '粗体 和 代码')
assert.equal(finishSummaryOf('见 [文档](https://example.com/x) 的说明'), '见 文档 的说明')
assert.equal(finishSummaryOf('```bash\nls -la\n```'), 'ls -la', 'the fence marker is skipped, not the command')
assert.equal(finishSummaryOf(''), '')
assert.equal(finishSummaryOf('x'.repeat(300)).length, 121, 'long lines are cut with an ellipsis')
assert.equal(finishSummaryOf('x'.repeat(300)).endsWith('…'), true)

// 3. The notice names the session, one line of what came out, and a compact meta
//    line. Failure is a different emoji, not a different shape.
const done = finishNoticeText({
  title: '整理发票',
  text: '## 结果\n已经把 12 张发票按月份归档。',
  durationMs: 135_000,
  steps: 7,
  sessionId: 'session-1234567890',
})
assert.deepEqual(done.split('\n'), ['✅ 完成：整理发票', '结果', '· 2 分 15 秒 · 7 步 · 12345678'])
assert.match(finishNoticeText({ title: '', error: true }), /^⚠️ 出错：未命名会话/)
assert.equal(finishNoticeText({ title: '空', text: '', durationMs: 1000 }).split('\n').length, 2)

// 4. Off by default: a profile that never asked for notices gets none.
assert.equal(watchSettingsOf(config).done, false)

// 5. The row config arms it, and `/watch done on|off` overrides both ways.
assert.equal(watchSettingsOf({ ...config, notifyOnFinish: true }).done, true)
setWatchSettings(config, { done: true })
assert.equal(watchSettingsOf(config).done, true)
assert.equal(watchSettingsOf({ ...config, notifyOnFinish: false }).done, true, 'the state file wins over the config')
const off = await watchCommand(config, 'oc_watch', 'done off')
assert.equal(off.changed, true)
assert.equal(watchSettingsOf(config).done, false)
assert.match(off.text, /完成通知已关/)
const bare = await watchCommand(config, 'oc_watch', 'done')
assert.equal(bare.changed, false, 'a bare kind word reports instead of flipping')
assert.match(bare.text, /完成通知：关/)
assert.match(bare.text, /\/watch done on\|off/)
const on = await watchCommand(config, 'oc_watch', 'done on')
assert.match(on.text, /完成通知：开/)

// 6. Routing. `turn/start` only starts the clock, `tool/call` only counts, and
//    `assistant/message` only keeps the last line of what the answer said.
setWatchSettings(config, { done: true })
const end = (session, reason) => observeFinish({}, config, session, { type: 'turn/end', data: { reason } })

assert.equal(observeFinish({}, config, { id: 's-gui' }, { type: 'turn/start' }), false)
assert.equal(observeFinish({}, config, { id: 's-gui' }, { type: 'tool/call', data: { name: 'read' } }), false)
assert.equal(observeFinish({}, config, { id: 's-gui' }, {
  type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '好了' }] } },
}), false)
assert.equal(end({ id: 's-gui' }, { kind: 'completed' }), true, 'a plain finished turn is notified')

// 7. The chat's own session never earns a notice: its answer already streamed into
//    a card, so a second "done" message there would be noise.
assert.equal(end({ id: 'session-active' }, { kind: 'completed' }), false)

// 8. A subagent child never earns one either: one delegated parent turn finishes
//    many child turns, and a cancel is the person standing at the machine.
assert.equal(end({ id: 's-sub' }, { kind: 'completed' }), true)
assert.equal(end({ id: 's-sub', header: { origin: 'subagent' } }, { kind: 'completed' }), false)
assert.equal(end({ id: 's-cancel' }, { kind: 'aborted' }), false)

// 9. With the switch off, nothing is classified as worth a message.
setWatchSettings(config, { done: false })
assert.equal(end({ id: 's-off' }, { kind: 'completed' }), false)
assert.equal(watchSettingsOf(config).done, false)

console.log('finish: all assertions passed')