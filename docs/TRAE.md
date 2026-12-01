# TRAE CLI

Antumi 通过官方 `traecli acp serve` 接入字节跳动的 TRAE CLI 2.0，复用通用 ACP driver。支持聊天、任务、预约运行、原生会话恢复、图片输入、权限审批、提问和计划审批；模型读取 CLI 实际返回的选项。

## 运行要求

- 安装 TRAE CLI 2.0（命令是 `traecli`）：macOS 和 Linux 上运行官方安装脚本 `sh -c "$(curl -fsSL https://trae.cn/trae-cli/install_v2.sh)"`，也可从 设置 → 外部智能体 安装。脚本把 `traecli` 装进 `~/.local/bin`，并询问是否把它加进 shell 的 PATH。Windows 上官方建议用 WSL2，Antumi 不提供一键安装。
- 按 0.217.0 验证，低于这个版本时提示升级；TRAE CLI 1.0 不支持 ACP。
- 在终端运行 `traecli login` 登录。Antumi 不代办登录、不读取或修改它的凭据；环境检查用 `traecli login status` 看是否已登录，未登录时新建会话会提示先在终端登录。
- 默认数据目录是 `~/.trae`，尊重 `TRAE_HOME`。
- 升级：用官方安装脚本装在 `~/.local/share/traecli` 下的，设置 → 外部智能体 用 `traecli update` 升级，最新版本读安装脚本自己的发布信息（`v2/public/stable/latest.json`）。用离线包安装的 TRAE 关闭了自动更新，`traecli update` 会拒绝，要重新运行安装脚本升级。

## 权限与边界

| Antumi 名称（TRAE 原名） | ACP 模式 | 行为 |
| --- | --- | --- |
| 工作区编辑（Workspace Edit） | `default` | 在项目里自由修改，越出工作区的写入先询问 |
| 规划（Plan） | `plan` | 只读代码、给出计划，批准后执行 |
| 自动审查（Auto） | `auto` | 权限同工作区编辑，需要确认的操作交给 TRAE 的 AI 审查；无人值守运行用它 |
| 完全访问（Full Access） | `bypass_permissions` | 不受沙箱和审批限制，仅在 Antumi 允许全部放行时可选 |

命令是 `traecli acp serve`，权限通过会话配置设置。TRAE 第一次进入一个项目时会问是否信任这个目录，这个提问只在它的终端界面里出现，ACP 里看不到；没被信任的项目里它把所有命令都放进只读沙箱，连工作区编辑也写不了文件。所以 Antumi 启动时在命令行上把会话的工作目录标成受信任（`-c projects={"<真实路径>"={trust_level="trusted"}}`），只对这个进程生效：不写进用户的 `~/.trae/traecli.toml`，也不像设 `sandbox_mode` 那样让 TRAE 自己把目录记成受信任。额外项目通过 `additionalDirectories` 传入，不需要另外信任。项目外的写入照样被沙箱拦下，模型申请越界时再按会话模式询问。

以智能体身份运行的会话（智能体的直接会话、委派、团队的成员和队长）启动时再加 `-c features.memories=false -c memories.generate_memories=false -c memories.use_memories=false`，不读也不写 TRAE 自己在 `~/.trae` 里攒下的记忆，规则同 Claude Code 和 Codex（见 ARCHITECTURE.md「不带外部智能体自带的记忆」）；普通会话照旧。

命令审批提供 TRAE 自己的三个选项：允许一次、允许并以后不再询问同样开头的命令、拒绝并告诉它换个做法。提问是 ACP 的表单（`elicitation/create`）：每个字段一道题，选项取自字段的 `oneOf`；它附带的「Other」自由输入字段 Antumi 不显示。计划审批是 Plan 轮次结束时的权限请求（`kind: switch_mode`，正文在 `rawInput.proposed_plan`）；Plan 里只回答了问题、没写出计划时，它改发一个只带 `target_mode` 的「Start implementing」请求，Antumi 同样当作计划审批显示，否则这一轮会一直等着没人回答。批准后 TRAE 回到工作区编辑（Workspace Edit）并自动发「Implement the plan.」继续执行；Antumi 在批准的同时把模式切到工作区编辑，计划卡只提供这一执行模式。仅规划阶段可以保存或退回计划，不能批准执行。

TRAE 的规划（Plan）只是提示模型不要改动，本身不拦写操作，所以它没有只读工作模式：团队设置和启动会提前检查队长、只读成员是否支持只读模式，TRAE 可担任开发测试成员；群聊讨论使用规划，此时文件修改请求由 Antumi 拒绝。参考项目的明确文件修改请求也由 Antumi 拒绝，命令的副作用由 TRAE 自己的沙箱和权限规则控制。

会话绑定原工作目录，恢复使用 `session/load`，历史重放不会重复进入聊天。它在 ACP 里声明了 `session/fork`，没有验证过，分叉通过交接创建新会话。额外项目通过 ACP `additionalDirectories` 传入。

Antumi 的 MCP 和用户选择的 MCP 随会话传入，不改写 TRAE 配置。它自己的 MCP 服务器写在 `~/.trae/traecli.toml` 的 `[mcp_servers.*]` 里，设置 → MCP 暂不导入。暂不注入 Antumi 技能库、不使用 Antumi 托管的模型服务商，也不支持多账号、外部历史导入或额度查询；TRAE 自己配置的技能、插件和模型照常生效。它返回每轮 token 用量和上下文占用。会话标题、翻译回复、分支名和提交说明这类小活用 `traecli exec` 一次性完成：只读沙箱、不留会话、关掉它自带的记忆，默认用它最快的 Doubao Seed Turbo（没有时用 Flash 模型），可在设置的「轻量任务用的模型」里改。

## 参考与验证

- [TRAE CLI 2.0 文档](https://docs.trae.cn/cli_about-trae-code-cli-2)，其中的 [Agent Client Protocol](https://docs.trae.cn/cli_agent-client-protocol) 和 [权限与沙箱](https://docs.trae.cn/cli_permission-and-sandbox)

`packages/core/src/agents/trae/fixtures/` 保存官方 0.217.0 CLI（macOS arm64，用安装脚本的 `offline-download` 下载并核对 SHA-256）经 Antumi 的 ACP driver 对本地模拟模型的通信记录：在独立的 `TRAE_HOME` 里用 `traecli.toml` 的 `[model_providers.*]` 把模型指到本地 OpenAI 兼容服务（Responses），不需要 TRAE 账号或网络。测试覆盖模式、命令审批的允许和拒绝、表单提问、计划审批后的模式同步、会话恢复与重放、未登录提示、CLI 检测和版本要求，以及关闭自带记忆时的启动参数。录制方式见 `trae-recordings.md`。
