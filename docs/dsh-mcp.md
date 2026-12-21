# 把鱼缸记忆接进 DSH（MCP）

DSH 桌面版原生支持 stdio MCP：`~/.dsh/profiles/desktop/cordis.patch.yml` 里已经用 `@deepseek-ai/dsh-mcp-client` 注册了 `mcp-zhihu`。可以照同样的形状加一个 `mcp-yugang`。

> **已于 2026-12-16 写入**：`~/.dsh/profiles/desktop/cordis.patch.yml` 已追加 `mcp-yugang` 条目（`C:\Program Files\nodejs\node.exe` + 本项目的 `src/mcp.js`）；备份 `cordis.patch.yml.yugang-bak-2026-12-16T13-27-35-813Z`。desktop profile 由 Electron 管理，CLI `--dump-config` 无法校验，**需重启 DSH 后在设置/MCP 里确认是否加载成功**。

> 以下只是示例，**没有自动改你的 profile**。改之前先备份 `cordis.patch.yml`；desktop profile 由 Electron 管理，改完需要重启 DSH。

```yaml
- insert:
    - id: mcp-yugang
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        serverName: yugang
        transport: stdio
        command: 'C:\Program Files\nodejs\node.exe'
        args:
          - 'C:\Users\yourname\yugang\src\mcp.js'
        failOnStartupError: false
```

注意：

- `command` 用本机 Node 22+ 的**绝对路径**（`C:\Program Files\nodejs\node.exe` 只是示例，按实际安装位置改）。
- 默认会读 `~/.dsh` 与鱼缸自己的 `data/`；如果 DSH 运行环境不同，可在启动脚本里设置 `DSH_HOME` / `YUGANG_DATA_DIR`。
- 是否支持 `env` / `cwd` 字段未在本机验证；上面的写法与现有 `mcp-zhihu` 条目一致。

## 提供的工具

- `memory_remember`：写一条跨插件记忆（笔记）
- `memory_search`：搜待办、笔记、日记、日报
- `task_add` / `task_list` / `task_complete`：待办
- `diary_search` / `diary_latest`：只搜/看日记与日报

## 先手动验证

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' \
  | node src/mcp.js
```

应看到 `yugang-memory` 的初始化结果和 7 个工具。
