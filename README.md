# Claude Desktop

一个基于 Electron + React + TypeScript 的 Claude Code 桌面客户端。它不内置任何模型或二进制，而是驱动你本机已安装的 `claude` CLI，因此完全复用你现有的登录状态、`~/.claude/settings.json` 配置、MCP 服务器、斜杠命令与会话历史。

## 快速开始

```bash
npm install
npm run dev          # 开发模式（热更新）
npm run build        # 类型检查 + 打包到 out/
npm run dist         # 生成 macOS arm64 dmg（输出到 release/）
```

前提：本机已安装 Claude Code，`claude --version` 能正常输出。应用会通过登录 shell 的 PATH 以及常见安装位置自动定位它。

## 已实现的功能

- **流式对话**：文本、thinking（可折叠）、token 级增量渲染
- **工具调用可视化**：Bash / Read / Edit / Write / Grep / Glob 等专用卡片，含 diff 着色、状态徽标、超长输出按需展开
- **权限审批**：`can_use_tool` 弹窗，支持 Deny / Allow once / Always allow（带作用域建议）；处理 `default_to_no`、`suppress_always_allow_rule` 等 CLI 提示
- **AskUserQuestion**：多问题、多选、自定义输入的问答卡片
- **项目与会话**：目录选择、最近项目、会话历史（读取 `~/.claude/projects`）、`--resume` 续接
- **会话回收站**：支持逐条勾选或全选，批量恢复或确认后彻底删除。
- **Git Worktree**：新建会话时可使用项目目录、选已有 Worktree，或从项目当前的 HEAD 创建独立工作目录。输入框下方可查看当前会话使用的分支和目录。
- **斜杠命令**：按项目缓存的命令目录，输入 `/` 即时补全
- **附件**：将文件或图片拖到会话区域，或使用输入框的附件按钮。图片也可粘贴，最长边压缩到 1568px 后内联发送；普通文件以本地路径发送。
- **权限模式 / 模型 / 推理强度**：在输入框底部切换。应用每次启动时先显示上次的模型列表，再通过 Claude Code 后台刷新；设置 `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1` 后也会同步网关提供的模型。推理强度仅作用于当前会话，可在两轮对话之间调整。
- **上下文与费用**：`get_context_usage` 分类占比条、`get_session_cost` 明细
- **Chrome 交互面板**：右侧 Chrome 标签和放大视图都能点击、输入、粘贴文本、滚动和刷新当前网页，与当前对话的 `agent-browser` 操作同一页面，支持切换具名会话。通过本机 CLI 的 WebSocket 流显示画面，用该会话当前标签的本地 CDP 连接发送输入（已验证 0.43.0），不共享外部终端的默认会话。macOS arm64 版内置 Chrome Headless Shell，不需要打开系统 Chrome。首次开发启动或打包时会下载并校验固定版本的官方内核，也可用 `CA_CHROME_ARCHIVE` 指向对应 ZIP。请保留默认的浏览器、命名空间和流配置，不要指定 `--headed` 或外部 CDP 连接。
- **任务队列与撤回**：会话运行中也可提交后续任务，按顺序执行。排队任务可撤回到输入框；当前连接中已送达的消息可回退后重写，期间暂停队列。回退只改变对话，不撤销已执行的操作或文件修改。
- **中断**：停止按钮走 `interrupt` 控制请求，被中断的轮次显示为 "Stopped" 而非错误

## 架构

```
src/
  main/                     主进程
    claude/
      ClaudeProcess.ts       子进程、NDJSON 解析、控制请求关联
      ClaudeSession.ts       帧流折叠成消息列表（partial/final 合并、工具生命周期）
      SessionManager.ts      多会话管理
      resolveBinary.ts       GUI 应用下的 PATH 解析
      sessionStore.ts        ~/.claude/projects 历史读取
      initCache.ts           工具/命令目录缓存
    eventBus.ts              16ms 批量推送，合并同块增量
    payloadStore.ts          大体积工具输出离 IPC 存储
    ipc.ts / settings.ts
  preload/                   contextBridge 白名单
  renderer/                  React 界面
  shared/                    主/预加载/渲染共享的类型与通道定义
```

### 关键协议细节（已实测）

```bash
claude -p --output-format stream-json --input-format stream-json --verbose \
       --include-partial-messages --permission-prompt-tool stdio
```

- `--permission-prompt-tool stdio` 是必需的，否则所有工具审批会被静默拒绝
- spawn 前必须清除 `CLAUDECODE`、`CLAUDE_CODE_SESSION_ID` 等 12 个环境变量，否则子进程会误判为嵌套会话
- `system/init` 只在首条消息写入后出现 —— 因此会话采用延迟启动 + 元数据缓存，避免发送空消息污染历史
- 权限应答必须回传 `updatedInput`；AskUserQuestion 的答案通过 `updatedInput.answers` 传递
- 会话目录编码前需 `realpath`（`/tmp` → `/private/tmp`）

## 图标

`build/icon.svg` 由 `scripts/make-icon.cjs` 生成（珊瑚色圆角方块 + 白色星芒，矢量为手写几何），再经 `iconutil` 打包成 `build/icon.icns`。修改后重新运行：

```bash
node scripts/make-icon.cjs
```
