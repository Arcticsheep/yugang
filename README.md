# 鱼缸 · DSH 插件统一控制台

一个本地小控制台：一个首页、一个大开关、三张卡片，把 DSH 里的插件收在一起管。

- 零依赖：只用 Node 22+ 自带模块，不需要 `npm install`
- 只监听 `127.0.0.1`，不对外网开放
- 改插件配置前自动备份，所有动作写审计日志
- 当前版本 `0.1.0`，是可直接跑的骨架，不是最终成品

## 快速开始

```bash
# 方式一：启动并打开面板（已在运行则直接打开）
node src/cli.js open

# 方式二：Windows 双击
start.cmd

# 只启动服务
node src/cli.js serve --port 4318
```

默认地址 `http://127.0.0.1:4318`（端口被占用会自动往后找）。

```bash
node src/cli.js status        # 一句话状态
node src/cli.js doctor        # 体检：DSH 目录、插件、数据目录
node src/cli.js pause         # 打烊：停掉所有主动行为
node src/cli.js resume        # 营业：按记录恢复
node src/cli.js plugins       # 列出插件
node src/cli.js conflicts     # 看冲突提醒
node src/cli.js rules show bili-duty
node src/cli.js rules set bili-duty max_items_per_run=3 auto_comment=false
node src/cli.js diary         # 看最近日报/日记
node src/cli.js search DSH    # 搜记忆
node src/cli.js task add "明早七点体检" --due 2026-12-17T07:00
node src/cli.js task list             # 列表带来源（console / mcp / cli）与「已提醒」
node src/cli.js task done <id>        # 标记完成
node src/cli.js task reopen <id>      # 恢复为待办
node src/cli.js remind                # 手动检查一次到点提醒（serve 时每 15 秒自动检查）
npm test                      # 跑测试
```

## 现在已经接了什么

| 插件 | 来源 | 能力 | 说明 |
|---|---|---|---|
| B 站值班表 `bili-duty` | `~/.dsh/bili-duty` | 读状态、开关、改规则、读日报 | 真实接入；`enabled` 为插件原生开关 |
| 贴吧值班 `tieba-duty` | `~/.dsh/tieba-duty` | 读状态、开关、改规则、读日记/日报 | 真实接入（dsh-tieba-dive） |
| 鲸鱼沙箱 `whale` | `~/.dsh/whale-life`、`bili-whale.config.json` 等 | 读状态、开关、改规则、读日记 | 尚未安装；配置键按上游 `life.*` / `share.*` / `chat.*` / `listen.*` / `night.*` 对齐，装好后自动生效 |
| QQ 入口 `qq` | 自动探测 SnowLuma（`D:/SnowLuma` 等） | 状态探测 | 读取 `config/onebot*.json`：有 HTTP 服务端就探端口；只有 WS 客户端就说明它连的是谁 |
| DSH Go `phone` | 占位 | 无 | 手机操控只对 DSH Go 本机引擎开放，待接入 |

### 打烊 / 营业做了什么

- **B 站值班表**：把 `config.json` 的 `enabled` 设为 `false`，恢复时还原
- **贴吧值班**：把 `autoRun / autoReply / allowNewThread / allowSubReply / allowMentionReply` 全部设为 `false`，恢复时还原
- **鲸鱼沙箱**（安装后）：把 `life.paused` 设为 `true`，恢复时还原；不会覆盖你手动关掉的状态（手动快照与打烊快照分开存）
- 打烊期间插件卡片上的单独开关会禁用；点右上角「营业」恢复
- 注意：插件是否即时读取配置取决于它自己；如果改了没反应，重启一次 DSH 插件或 DSH

### 冲突检查（当前规则）

1. `bili-duty` 开着 `auto_comment` → 警告，可一键关闭
2. `tieba-duty` 开着回帖 / 新帖 / 楼中楼 / 回复 @ → 警告，可一键切回只读
3. `whale` 与 `bili-duty` 同时开启 → 警告，可一键停用 `bili-duty`
4. `bili-duty` 定时与贴吧 `runHour` 相差 ≤ 30 分钟 → 提示可能抢会话

### QQ / SnowLuma 现在是什么状态

本机 SnowLuma 在 `D:\SnowLuma`，WebUI 端口 5099。它原本的 OneBot 配置（`config/onebot_1000000001.json`）只有一条 **WS 客户端** 连向 `ws://127.0.0.1:6199/ws`（AstrBot）。**现已加上 `dsh-qq-whale` HTTP 服务端**（`127.0.0.1:3000`，保留原 WS 客户端），token 存在 `data/snowluma-onebot-token.txt`（已 gitignore）。

- 鱼缸会自动读取这些配置：有 HTTP 服务端就探端口，没启动时显示“已配置（:3000，未监听）”。
- 启动或重启 SnowLuma 后卡片会变绿；`qq-whale` 侧把 `onebot.baseUrl` 指向 `http://127.0.0.1:3000`、`onebot.token` 填同一个 token。
- 也可以用 `data/state.json` 的 `qq.snowlumaDir` / `qq.onebotPort` 手动指定。

## MCP 记忆服务（供其他插件共用）

`src/mcp.js` 是一个零依赖的 MCP stdio server，把鱼缸的记忆/待办/日记检索开放给其他 MCP 客户端（DSH 插件、脚本、其他 Agent）：

```bash
node src/mcp.js
```

工具：`memory_remember`、`memory_search`、`task_add`、`task_list`、`task_complete`、`diary_search`、`diary_latest`。

- 经 MCP 添加/完成的待办会记 `source=mcp`，审计里 `actor=mcp`；面板是 `console`，CLI 是 `cli`，到点提醒是 `scheduler`——谁动过一目了然。
- `task_complete` 的工具说明里写明了：只在主人明确说做完/要求标记时调用，到点提醒送达后不要自动完成。
- 到点提醒由鱼缸自己负责（见下节），用 MCP 加待办后不需要再另设定时任务。

MCP 客户端配置示例（命令 + 环境变量）：

```json
{
  "mcpServers": {
    "yugang-memory": {
      "command": "node",
      "args": ["C:/Users/yourname/yugang/src/mcp.js"],
      "env": {
        "DSH_HOME": "C:/Users/yourname/.dsh",
        "YUGANG_DATA_DIR": "C:/Users/yourname/yugang/data"
      }
    }
  }
}
```

## 面板里有什么

- **一句话状态**：现在谁在跑、上次运行、待办数、提醒数
- **打烊 / 营业**：一个按钮停掉或恢复所有主动行为
- **今天**：B 站日报、贴吧日记/日报、鲸鱼日记的时间线，点开看全文
- **鱼缸**：每个插件一张卡，状态灯、指标、开关、规则
- **记忆**：搜日记/日报/待办/笔记；待办可加、可勾完成（再点 ✓ 恢复为待办）、到点已提醒的会带「已提醒」小标签
- **到点提醒**：`serve` 时自动跑（`--no-remind` 可关），每 15 秒查一次 `hub.db` 里到点且未提醒的待办，经 SnowLuma OneBot HTTP（`send_private_msg`）私聊主人 QQ；**只记 `reminded_at`，绝不自动完成**；打烊中跳过，超过 24 小时的旧提醒不补发，发送失败写审计并冷却 5 分钟后重试
- **规则**：安静 / 正常 / 活跃三档 + 安静时段 + 每天最多打扰
- **最近动作**：审计日志

### 全局节奏会真实改插件配置

切节奏不只是记在鱼缸里，会同步写入插件配置（每次写入前照常备份）：

| 节奏 | B 站（bili-duty） | 贴吧（tieba-duty） | whale | 每天最多打扰 |
| --- | --- | --- | --- | --- |
| 安静 | 计划转 `manual`、每轮上限 3 | 自动运行/回帖/新帖/楼中楼/@回复全关 | 分享、聊后余温、久未联系、公开动态、监听评论全关 | 1 |
| 正常 | 恢复基线 | 恢复基线 | 恢复基线 | 3 |
| 活跃 | 每轮上限 5 | 恢复基线 | 聊后余温、久未联系打开（分享/公开动态/监听保持基线） | 6 |

- 「基线」= 你上次处于「正常」节奏时的插件配置；在正常节奏下手动改完规则再切走，会重新采样基线
- 安全边界：`auto_comment`（B 站公开评论）和 `share.via`（分享出口）任何节奏都不会自动打开或改动
- 总闸打烊中拒绝切换节奏（先点「营业」）

## 安全与数据

- 所有写操作先备份原文件为 `*.yugang-bak-<时间戳>`，备份路径记在审计里
- 审计日志：`data/audit.jsonl`
- 鱼缸自己的状态：`data/state.json`、`data/hub.db`（SQLite；旧的 `hub.json` 首次启动会自动迁移一次）、`data/server.json`
- 不读取、不展示 `bili_credential.json`、`cookie.txt` 等凭据
- 面板只绑定 `127.0.0.1`；要手机访问，建议走 Tailscale / SSH 隧道，不要直接监听公网

## 已应用的外部改动（2026-12-16）

- SnowLuma `D:\SnowLuma\config\onebot_1000000001.json`：新增 `dsh-qq-whale` HTTP 服务端（`127.0.0.1:3000`），保留 AstrBot 的 WS 客户端；备份 `onebot_1000000001.json.yugang-bak-2026-12-16T13-27-31-051Z`；token 在 `data/snowluma-onebot-token.txt`。**需启动/重启 SnowLuma 才生效。**
- DSH `~/.dsh/profiles/desktop/cordis.patch.yml`：新增 `mcp-yugang`（stdio，`C:\Program Files\nodejs\node.exe` + 本项目的 `src/mcp.js`）；备份 `cordis.patch.yml.yugang-bak-2026-12-16T13-27-35-813Z`。**已实测**：DSH Desktop 启动后拉起 `yugang\src\mcp.js` 子进程（stdio 握手正常）。

## 已安装的养鱼插件（2026-12-16）

- `dsh-bili-whale`：HaireXe-d 修改版（基于 Alterssss/dsh-bili-whale 0.4.6，自带 `dsh-whale-core` 通道框架），装在 `~/.dsh/plugins/dsh-bili-whale`，已登记到 desktop profile；依赖 `qrcode` 已装。
- `dsh-qq-whale`：QQ 入口，装在 `~/.dsh/plugins/dsh-qq-whale`，已登记到 profile；**跳过 NapCat 下载**，复用本机 SnowLuma 的 OneBot HTTP（`~/.dsh/whale-channels/channels/qq.json` 已填 `http://127.0.0.1:3000` + `data/snowluma-onebot-token.txt` 里的 token；`node tools/qq.mjs status` 实测已登录 示例机器人/1000000001）。
- QQ 通道默认**未启用**（`~/.dsh/whale-channels/index.json` 无启用项）：AstrBot 仍在线，同时开有双回复风险；停掉 AstrBot 的 QQ 通道后再在 DSH「设置 → 养鱼 · QQ」里启用，并填主人 QQ 号。
- B 站侧需在 DSH「设置 → 养鱼」扫码登录并保存，生成 `~/.dsh/bili-whale.config.json` 后鱼缸面板的 whale 卡片会自动从「已安装 · 待配置」变为可管状态。
- profile 清单备份：`package.json.yugang-bak-2026-12-16T14-11-01-747Z`。
- **本地兼容补丁（2026-12-16）**：当前 DSH 的 `connection` 服务已移除 `requestRejection`（改为 `admit`），而 fork（0.4.6）和 core（0.1.0）仍按旧接口 fail-closed，导致「养鱼」页 `HTTP 503：信任栅栏不可用`。已按上游 1.1.0 的写法给 3 个文件加回退（`conn` 存在但无 `requestRejection` 时，校验本机回环 Host/peer + 同源 Origin 后放行）：`plugins/dsh-bili-whale/lib/index.js`、`plugins/dsh-bili-whale/core/lib/index.js`、`plugins/dsh-qq-whale/core/lib/index.js`，备份均为 `*.yugang-bak-2026-12-16T14-20-48-562Z`。**DSH 升级插件时会覆盖此补丁，需重新检查。**
- **SnowLuma 适配补丁（2026-12-16）**：`plugins/dsh-qq-whale/lib/index.js`（备份 `lib/index.js.yugang-bak-2026-12-16T14-28-49-232Z`）：OneBot 已连通但 NapCat WebUI 连不上时，依赖体检把 NapCat 标为「可跳过」而非失败；在「养鱼 · QQ」点扫码登录时提示「OneBot 已登录，本页扫码只支持 NapCat，请用 SnowLuma WebUI(:5099)」。收发消息与登录态都走 SnowLuma 的 OneBot HTTP，**不需要装 NapCat**（装了会抢 3000 端口）。
- **QQ 投递修复（2026-12-17）**：`plugins/dsh-qq-whale/lib/index.js`（`pickController`：`ctx.get('sessionController')` 兜底 + 诊断日志）。`prompt` 第二参必须是 **AbortSignal**（对外服务层 `prompt(request, signal)` 会自己用 `request.requestId` 构造 source 再转内部 `commands.prompt`；曾误改成 source 对象导致 `signal.throwIfAborted is not a function`，已改回）。涉及 `plugins/dsh-qq-whale/lib/wake.js`、`plugins/dsh-bili-whale/lib/session-delivery.js`（后者缺 signal 时兜底 24h 超时）。备份 `*.yugang-bak-2026-12-17T03-*`。**需重启 DSH 生效。**
- **通道自启动 + 会话定位补丁（2026-12-17）**：重启后 QQ 通道不自动启动（core 的 1.5s 启动同步跑在 qq 插件登记之前，只有打开设置页才启动）。给两份 core（`dsh-bili-whale/core/lib/{index,registry}.js`、`dsh-qq-whale/core/lib/{index,registry}.js`，备份 `*.yugang-bak-2026-12-17T06-55-45-866Z`）加「登记即按开关启动」钩子 + 1.5/4/10 秒三次延迟同步，启动失败写入 `~/.dsh/whale-channels/core-error.log`；`dsh-qq-whale/lib/{index,wake}.js`（备份 `lib/index.js.yugang-bak-2026-12-17T06-56-48-269Z`）在磁盘扫描时优先 `whale-work` 工作区，会话目录已存在则跳过 `create`；新建 `~/.dsh/whale-body.json`（`id: bili-whale`）固定 QQ 与 B 站共用本体会话。**需重启 DSH 生效。**
- 取舍：`dsh-qq-whale` 配套的是 HaireXe-d 修改版（0.4.6 + 总控制台 + QQ 通道），上游 Alterssss 已到 1.1.0 但没有 QQ 通道框架；配置与 `whale-life` 记忆路径一致，日后可替换但会失去 QQ 入口。

## 目录结构

```
yugang/
  src/
    cli.js                 命令行入口
    mcp.js                 MCP stdio 记忆服务
    core/
      app.js               状态聚合、打烊/营业、开关、规则、搜索、待办
      server.js            HTTP API + 静态页
      conflicts.js         冲突规则
      hub.js               记忆 Hub（待办/笔记，SQLite）
      reminder.js          到点提醒调度器 + QQ 通知器
      audit.js             审计日志
      store.js / paths.js  读写与路径
    adapters/
      bili-duty.js         真实适配器
      tieba-duty.js        真实适配器
      whale.js             真实适配器（life 配置、开关、规则、日记）
      qq.js                OneBot 端口探测
      phone.js             占位
    web/
      index.html / style.css / app.js   单页面板
  test/                    node --test 测试
  data/                    运行时数据（已 gitignore）
```

## 工程与测试

```bash
npm test                      # 26 项：适配器、冲突、节奏联动、HTTP、MCP、待办来源/恢复、到点提醒、安全边界
npm run smoke                 # 无头 Edge 跑面板：打烊/营业、规则弹窗、待办、搜索、390px 移动端
```

- 测试与冒烟全部使用临时夹具，不读写真实 `~/.dsh` 或 `D:\SnowLuma`
- 写接口要求 `Content-Type: application/json` 并校验同源 `Origin`，只接受本机 Host
- 更多文档：`docs/snowluma-onebot-http.md`（给 SnowLuma 加 OneBot HTTP 的 patch）、`docs/dsh-mcp.md`（把 MCP 接进 DSH profile）

## 下一步（建议顺序）

1. 装好 `dsh-bili-whale` 后实测 whale 适配器的配置键与启停是否即时生效（当前按上游 schema 实现，未在真机验证）
2. 启动 SnowLuma 后按 `docs/snowluma-onebot-http.md` 验证 OneBot HTTP（curl `get_login_info`）；装 `qq-whale` 并填同一个 token
3. 重启 DSH Desktop 验证 `mcp-yugang` 工具是否出现（`memory_remember`、`task_add` 等）
4. 加 DSH Go 手机意图（设闹钟/计时器/日历，固定白名单）
5. 打包：Node SEA / `@yao-pkg/pkg` 出 `assistantctl.exe`，或 Tauri 托盘壳

## 打包提示

- 代码无第三方依赖，适合直接做 Node SEA / pkg 单文件
- 若改用 SQLite，优先 Node 自带 `node:sqlite`，避免 native 模块打包问题
- 打包后 `process.execPath` 指向 exe 自己，子进程调用要用显式配置的路径
- 写入的数据目录不要放 exe 所在目录（Program Files 不可写），改用 `%LOCALAPPDATA%`
