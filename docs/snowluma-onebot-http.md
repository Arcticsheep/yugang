# 让 SnowLuma 提供 OneBot HTTP，给 DSH qq-whale 用

> **已于 2026-12-16 应用**：`onebot_1000000001.json` 的 `networks.httpServers` 已加入 `dsh-qq-whale`（127.0.0.1:3000），原 AstrBot WS 客户端保留；备份 `onebot_1000000001.json.yugang-bak-2026-12-16T13-27-31-051Z`；accessToken 存在 `yugang/data/snowluma-onebot-token.txt`。**尚未启动 SnowLuma 实测**，下面保留原始改法与验证步骤。

> 现状（2026-12-16 调研）：本机 SnowLuma 在 `D:\SnowLuma`，WebUI 端口 5099。它原本只有一条 **WS 客户端** 连 `ws://127.0.0.1:6199/ws`（AstrBot），`httpServers` 为空。DSH 的 `qq-whale` 需要 OneBot 11 HTTP 服务端。

本页只是改法说明，**没有自动改动任何配置**。应用前请先备份 `onebot_1000000001.json`，并确认 3000 端口空闲。

## 字段（来自 SnowLuma 源码的 `parseHttpServer` / `parseBase`）

| 字段 | 说明 |
|---|---|
| `name` | 唯一名称，必填 |
| `enabled` | 布尔，缺省视为启用 |
| `host` | **缺省是 `0.0.0.0`**，必须显式写 `127.0.0.1` |
| `port` | 1–65535，必填 |
| `path` | 默认 `/` |
| `enableWebSocket` / `enableSse` | 默认 `false` |
| `accessToken` | 为空时仅本机回环可用；非空要求 ≥16 位且不是常见弱口令 |
| `messageFormat` | `array` / `string`，默认 `array` |
| `reportSelfMessage` | 默认 `false` |
| `maxPayloadBytes` | 可选 |

未知键会被拒绝。

## 建议的 patch（合并进 `config/onebot_1000000001.json` 的 `networks.httpServers`）

```json
{
  "name": "dsh-qq-whale",
  "enabled": true,
  "host": "127.0.0.1",
  "port": 3000,
  "path": "/",
  "enableWebSocket": false,
  "enableSse": false,
  "accessToken": "<随机生成 ≥16 位，例如 openssl rand -base64 24>",
  "messageFormat": "array",
  "reportSelfMessage": false
}
```

保留原有的 `wsClients`（AstrBot）不动。`qq-whale` 侧在 `~/.dsh/whale-channels/channels/qq.json` 里填：

- `onebot.baseUrl = http://127.0.0.1:3000`
- `onebot.token = <同一个 accessToken>`

## 生效方式

- 通过 SnowLuma WebUI 保存 OneBot 配置：会热重载，不用重启。
- 手改 JSON：SnowLuma 启动时只读一次，需要重启 SnowLuma。
- 改完用下面命令验证（把 token 换掉）：

```bash
curl -s -X POST http://127.0.0.1:3000/get_login_info \
  -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" -d "{}"
curl -s -X POST http://127.0.0.1:3000/get_status \
  -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" -d "{}"
```

期望返回 `{"status":"ok","retcode":0,"data":{...}}`；错误 token 应返回 401/403。

## 风险与注意

- **不要用缺省 host**（`0.0.0.0`），也不要做路由器端口映射；只绑 `127.0.0.1`。
- `accessToken` 随机生成，不要写进日志、截图或公开仓库。
- AstrBot 与 qq-whale 同时在线可能对同一条消息各回一次。接 qq-whale 后，建议在 qq-whale 的白名单/会话规则里隔离，或先暂停 AstrBot 的 QQ 入口。
- SnowLuma 与 qq-whale 对历史消息字段的解析是否完全一致**尚未实测**（服务当前未运行）。
