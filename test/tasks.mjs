/**
 * Hermetic unit tests for task sessions: /task, /list, /use and the idle split.
 * No network, no DSH — the state file lives in a throwaway DSH_HOME.
 *
 * Usage: node test/tasks.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'feishu-tasks-'))
process.env.DSH_HOME = home

const {
  parseTaskIndex,
  relativeTime,
  rememberTask,
  shouldIdleSplit,
  taskListText,
} = await import('../index.js')

const config = { stateFile: join(home, 'state.json') }
const readState = () => JSON.parse(readFileSync(config.stateFile, 'utf8'))

// 1. An empty list tells the user how to make one, instead of rendering "0.".
const empty = taskListText([], 'session-a', 10)
assert.match(empty, /还没有任务记录/)
assert.match(empty, /\/task/)

// 2. The list numbers newest first, marks the current one, and never hides the
//    current task: switching back is the whole point.
const now = Date.now()
const tasks = [
  { id: 'session-c', title: '报销单据', at: now - 30_000 },
  { id: 'session-b', title: '', at: now - 3_600_000 },
  { id: 'session-a', title: '重构网关', at: now - 90_000_000 },
]
const text = taskListText(tasks, 'session-b', 10)
assert.match(text, /^任务会话/)
assert.match(text, /1\. ○ 报销单据 · 刚刚/)
assert.match(text, /2\. ● \(未命名\) · 1 小时前/)
assert.match(text, /3\. ○ 重构网关 · 1 天前/)

// 3. The limit truncates, and says so rather than silently dropping entries.
const limited = taskListText(tasks, 'session-a', 2)
assert.match(limited, /1\. ○/)
assert.match(limited, /2\. ○/)
assert.doesNotMatch(limited, /3\./)
assert.match(limited, /还有 1 个更早的/)

// 4. A limit of 0 or a nonsense value still shows at least the newest task.
assert.match(taskListText(tasks, 'session-a', 0), /1\./)
assert.match(taskListText(tasks, 'session-a', 'x'), /1\./)

// 5. /use accepts "3" and "#3", rejects ranges and words.
assert.equal(parseTaskIndex('1', 3), 0)
assert.equal(parseTaskIndex(' #3 ', 3), 2)
assert.equal(parseTaskIndex('4', 3), -1)
assert.equal(parseTaskIndex('0', 3), -1)
assert.equal(parseTaskIndex('-1', 3), -1)
assert.equal(parseTaskIndex('two', 3), -1)
assert.equal(parseTaskIndex('', 3), -1)
assert.equal(parseTaskIndex('1', 0), -1)

// 6. relativeTime covers the four buckets the list renders.
assert.equal(relativeTime(0), '时间未知')
assert.equal(relativeTime(now, now), '刚刚')
assert.equal(relativeTime(now - 5 * 60_000, now), '5 分钟前')
assert.equal(relativeTime(now - 5 * 3_600_000, now), '5 小时前')
assert.equal(relativeTime(now - 5 * 86_400_000, now), '5 天前')

// 7. rememberTask upserts: re-remembering a task moves it to the front and
//    refreshes its title instead of adding a duplicate.
rememberTask(config, 'session-a', '重构网关')
rememberTask(config, 'session-b', '报销单据')
rememberTask(config, 'session-a', '重构网关（第二版）')
const stored = readState().tasks
assert.equal(stored.length, 2)
assert.deepEqual(stored.map((item) => item.id), ['session-a', 'session-b'])
assert.equal(stored[0].title, '重构网关（第二版）')

// 8. The registry is capped, so a long-lived channel cannot grow its state file
//    without bound; the newest entry always survives.
for (let index = 0; index < 40; index += 1) rememberTask(config, `session-x${index}`, `t${index}`)
const capped = readState().tasks
assert.equal(capped.length, 30)
assert.equal(capped[0].id, 'session-x39')

// 9. An empty or missing session id is ignored rather than stored as a ghost.
const before = readState().tasks
rememberTask(config, '', 'nope')
assert.deepEqual(readState().tasks, before)

// 10. The idle split is off by default and off whenever there is nothing to split.
const hours = (value) => ({ idleNewSessionHours: value })
const old = Date.now() - 13 * 3_600_000
assert.equal(shouldIdleSplit(hours(0), { lastAt: old, hasSession: true }), false)
assert.equal(shouldIdleSplit(hours(12), { lastAt: old, hasSession: false }), false)
assert.equal(shouldIdleSplit(hours(12), { lastAt: 0, hasSession: true }), false)

// 11. ...and on when the chat has really been quiet that long — but not while a
//     turn is still running, which would orphan the answer already on its way.
assert.equal(shouldIdleSplit(hours(12), { lastAt: old, hasSession: true }), true)
assert.equal(shouldIdleSplit(hours(12), { lastAt: old, hasSession: true, busy: true }), false)
assert.equal(shouldIdleSplit(hours(12), { lastAt: Date.now() - 3_600_000, hasSession: true }), false)

console.log('tasks: all assertions passed')