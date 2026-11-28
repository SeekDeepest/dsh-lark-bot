# 方案：扫码授权 + 个性化配置（草案，未实装）

> 状态：**只记录了方案，代码未改动**。用户原话：
> 「能不能做一个通过扫码授权后就可以配置机器人的功能，需要的名字什么个性化的设置通过交互或者图形界面完成配置，
> 如果工程量巨大或者需要依赖的环境复杂告诉我」
>
> 记录时间：2026-11-28。实装前请先读一遍第 3 节的「先做的实验」，它会改变 B/D 的边界。

## 1. 目标

一个人拿到这个插件后，**不碰命令行、不碰开发者后台**就能：

1. 扫码把飞书应用建出来（权限与事件自动配好）；
2. 顺手把「它叫什么、怎么打招呼、卡片长什么样」设定好；
3. 全程在聊天里或一个界面里完成，能中断、能重来、能看到当前状态。

## 2. 现状盘点：哪些已经写好了

`scripts/feishu-login.mjs` 已经是完整的设备码流程（RFC 8628，对
`https://accounts.feishu.cn/oauth/v1/app/registration`），只是从来没有插件的入口：

| 已有 | 位置 | 说明 |
|---|---|---|
| `begin()` | `scripts/feishu-login.mjs:106` | POST `action=begin`，带 `archetype=PersonalAgent`、`auth_method=client_secret`、`request_user_info=open_id`；`createOnly` 或 `appId`（后者给 `--fix` 补权限用） |
| `encodeAddons()` | `scripts/feishu-login.mjs:85` | gzip+base64url，内容是 `{ scopes: { tenant: [...] }, events: { items: { tenant: [...] } } }`——**权限和事件是注册请求的一部分**，建出来的应用直接可用 |
| `REQUIRED_SCOPES` | `scripts/feishu-login.mjs:59` | `im:message.p2p_msg:readonly`、`im:message:send_as_bot`、`im:resource`、`cardkit:card:write`、`im:message.react` |
| `REQUIRED_EVENTS` | `scripts/feishu-login.mjs:73` | `im.message.receive_v1`、`card.action.trigger`（后者缺了卡片按钮无响应） |
| `poll()` | `scripts/feishu-login.mjs:146` | 处理 `authorization_pending` / `slow_down` / `access_denied` / `expired_token`；成功时拿到 `client_id`/`client_secret` 并识别 `tenant_brand=lark` 切国际站 host |
| 二维码渲染 | `scripts/wechat-qr.mjs` 的 `renderQr(uri, { out })` | 纯 JS，无原生依赖，产出 PNG 路径 |
| 凭据落盘 | `scripts/feishu-login.mjs:43` | `<DSH_HOME>/feishu-channel.json`，与运行时读取位置一致 |
| 中断恢复 | `scripts/feishu-login.mjs:45` | 进行中的扫码记在 `feishu-login-pending.json`，所以 `begin` 与 `poll` 可以是两次调用，agent 不必握着 turn 等十分钟 |

关键结论：**协议层不需要重写**，缺的只是入口、交互、个性化，以及图形界面。

## 3. 先做的实验（5 分钟，决定 B/D 的边界）

在「已有应用的租户」里用当前凭据试两个调用，看返回码：

1. `client.application.v6.application.patch({ path: { app_id }, data: { ... } })`
2. `client.application.v7.appAvatarUpload.create({ data: { file }, params: { app_id } })`

要回答的问题：

- 改**应用名/头像**是否被允许（很可能要求企业管理员或「应用信息管理」权限，当前最小 scope 集里没有）；
- 若允许，需要补哪个 scope —— 补它会让注册请求多要一个权限，与「最小权限」原则冲突，得权衡；
- 若不允许，产品上就不要承诺「改飞书里的应用名」，只做**插件自己的显示层**（卡片标题、欢迎语、自称），并在文档里写明「应用名请到开发者后台改」。

这一步的结论请回填到本文档 §6。

## 4. 分期

### A. 扫码入口搬进插件（建议先做）

**做什么**：飞书里发 `/setup` → 立刻收到一张二维码图片 + 一句「扫完等两秒」→ 插件后台轮询 → 成功则写凭据、
发一条「已连接，接下来这条消息就是对话」→ 提示需要重启 DSH 生效。

**改哪里**：

- `index.js`：把 `begin`/`poll` 从 `scripts/feishu-login.mjs` 里导出（当前只有 `REQUIRED_SCOPES`、
  `REQUIRED_EVENTS`、`encodeAddons` 是 export），或抽成 `lib/setup.js`；`handleSlashCommand` 加
  `case 'setup' | 'login' | 'connect'`；
- 轮询必须**不占 turn**：一个 `setInterval` + 状态记录（沿用 `readChannelState`/`writeChannelState` 的
  `setup` 字段），失败/超时/被拒都要发一条明确的话；
- 图片发送复用 `provider().sendAttachment`（已有能力，见 `providers/feishu.js:841` 起）；
- 全新机器（还没有凭据）时 inbound 还没起来，`/setup` 收不到——这条路径必须走**桌面端**：一条
  `dsh` 命令或设置里的按钮，或退回到 `node scripts/feishu-login.mjs`。这一点必须在实装前定下来，
  否则会出现「要扫码得先能收到消息」的鸡生蛋问题。

**验收**：删掉 `~/.dsh/feishu-channel.json` 后从零走一遍；中途关掉页面再回来 `/setup` 能看到进度；
重复 `/setup` 不会建出第二个应用；超时后重启会提示上一次已过期。

**估时**：2–3 小时（不含上面那个鸡生蛋路径的设计）。

### B. 个性化配置（建议跟 A 一起）

**做什么**：`/setup` 成功后（或任何时候 `/me`）用问答卡问三个问题：自称（默认「飞书助手」）、
打招呼的方式、卡片标题风格。写入通道状态文件，**立刻生效，不用重启**。

**改哪里**：

- `Config` 加 `displayName`、`welcomeText`、`cardTitleStyle`（枚举）三项，默认值保持现状行为；
- 读的地方：`announceReady`（欢迎语）、卡片 header（`questionCardJson`/`approvalCardJson`/`finishApproval`
  的 headline）、`statusText` 的自称；
- 覆盖层与 `/watch` 完全同构：状态文件 `profile` 字段 > `config` 默认值，`/me reset` 回到默认。
  （照抄 `watchSettingsOf` / `setWatchSettings` 的写法，含「reset 写 null 不写 false」那个坑。）

**明确边界**：这里改的是**插件自己显示的文字**，不是飞书里那个应用的名字和头像。

**估时**：半天（含测试与文档）。

### C. 真正的图形界面（不建议现在做）

**为什么贵**：DSH 没有给第三方插件提供通用的「Config schema → 设置表单」渲染。已核实
`@deepseek-ai/dsh-plugin-detail/lib/index.js` 只渲染 README/详情，设置页的插件包只做安装/开关/库存。
要做图形界面等于自己写一个客户端插件：浏览器端 React 组件 + 打包产物 + 与 DSH 客户端 API 的版本耦合，
每次 DSH 升级都可能要跟。

**如果一定要做**，先确认三件事：当前 DSH 版本能否加载第三方 client 插件；client 插件能否调用 Host 侧
`ctx.pluginMarket` 之外的自定义 RPC；升级路径（本仓库的兼容性声明是 `dsh: >=0.2.2-rc.3 <0.3.0`）。

**估时**：2–5 天，且是「脆」的 2–5 天。

### D. 改飞书侧的应用名/头像

取决于第 3 节实验。若不可行，文档里就写清「应用名在开发者后台改」，别在界面上留一个改不动的输入框。

## 5. 风险与约束

- **扫码接口是非公开接口**：`scripts/feishu-login.mjs` 头注释自己写明是 RFC 8628 设备码用法，
  但 `/oauth/v1/app/registration` 并不是承诺稳定的开放 API。飞书改了就得跟，这是唯一不由我们掌控的环节。
- **最小权限原则**：为了改名去多要一个应用管理 scope，会让每个使用者都要面对一个「为什么它要改我的应用」的问题。
- **一个 appId 只能一个长连接客户端**：`/setup` 若在同一 appId 上重建连接，必须先把旧连接关掉。
- **凭据不能进聊天**：`app_secret` 只能落盘到 `feishu-channel.json`，日志与回执里永不回显（AGENTS §6 已有此条）。

## 6. 待回填

- [ ] 第 3 节实验结论（能否改应用名/头像、需要什么权限）
- [ ] 全新机器（无凭据、无 inbound）时 `/setup` 的入口选择
- [ ] 是否保留 `node scripts/feishu-login.mjs` 作为兜底（建议保留）

## 7. 实装时的工程规则（本仓库既有约束，别忘）

- 代码改动必须**同版本更新 README.md 与 AGENTS.md**；release note 用 `安全：/修复：/功能：/文档：` 前缀。
- 新增可测函数要导出，测试放 `test/<area>.mjs`，hermetic（临时 `DSH_HOME`、不联网），
  文件头 `process.env.DSH_HOME = mkdtempSync(...)` 之后再 `await import('../index.js')`。
- `package.json` 只用 edit 工具改（本机 pwsh 是 5.1，`Set-Content -Encoding utf8` 会加 BOM，插件遇 BOM 直接加载失败）。
- commit message 用 node 写文件再 `git commit -F`，不要用 PowerShell heredoc 或 `Set-Content`。
- 改完要 `node --check index.js` + 全量 `test/*.mjs`（排除 `*probe*`）全绿，再 bump 版本、改
  `plugin-market.json` 的 `version`/`publishTimestamp`/`source.commit`，最后重启 DSH 验收。