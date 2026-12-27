<div align="center">

# dsh-automode ⚡

**面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的 Claude Code 风格自动模式：在工具调用执行前由确定性护栏与低成本复审裁决，安全操作自动放行，危险操作被拦下或转交给你。**

> 🌐 **简体中文**: [README.zh.md](./README.zh.md) · **English**: [README.md](./README.md)

[![npm](https://img.shields.io/npm/v/@log.li/dsh-automode)](https://www.npmjs.com/package/@log.li/dsh-automode) [![npm downloads](https://img.shields.io/npm/dm/@log.li/dsh-automode)](https://www.npmjs.com/package/@log.li/dsh-automode) [![license](https://img.shields.io/npm/l/@log.li/dsh-automode)](./LICENSE) [![GitHub stars](https://img.shields.io/github/stars/log-li/dsh-automode)](https://github.com/log-li/dsh-automode) [![GitHub last commit](https://img.shields.io/github/last-commit/log-li/dsh-automode)](https://github.com/log-li/dsh-automode) [![TypeScript](https://img.shields.io/github/languages/top/log-li/dsh-automode)](https://github.com/log-li/dsh-automode) [![DSH plugin](https://img.shields.io/badge/DSH%20plugin-ecosystem-2ea043)](https://github.com/topics/dsh-plugin)

<img src="docs/auto-mode-icon.png" width="400" alt="dsh-automode" />

</div>

---

用 `dsh plugin add @log.li/dsh-automode` 安装，再在权限选择器里选 **Auto mode** 或运行 `/auto`。

> ⚠️ **它不是沙箱**。插件运行在 [DSH](https://github.com/deepseek-ai/deepseek-harness) 进程内，无法约束蓄意恶意的插件。它用于降低不安全的自主工具使用，不是操作系统安全边界。

## 安装

```bash
dsh plugin add @log.li/dsh-automode
```

从本地 checkout：

```bash
dsh plugin add ./path/to/dsh-automode
```

启用后，权限选择器（聊天框左下角）显示 **Auto mode**，与 read-only / workspace-write / danger-full-access 并列，并保留 DSH 原有的多语言名称。

- **DSH 桌面端 / 未开启 HMR 的 profile**：安装、启用与禁用后都需要重启 DSH。
- **开启了 HMR 的 `dsh web`**：安装或启用会自动刷新已打开网页；**禁用**仍需刷新页面或重启 `dsh web`（DSH 会先停用本插件再重载权限预设，且不通知浏览器）。

### 可选：权限选择器里的 ⚡ 图标

原生 DSH 两边都不认预设的 `icon`，只有打上随包补丁（补 schema 字段、转发给客户端目录、让客户端画出该路径）后闪电才会显示：

```bash
# <profile> 是你的 DSH profile 名（通常是 web）。用哪个 profile 下的副本都行：
# 脚本自己会扫描所有 profile 与全局安装。
node ~/.dsh/profiles/<profile>/node_modules/@log.li/dsh-automode/patches/dsh-permission-preset-icon.mjs

# 或者从 checkout 里跑：
node patches/dsh-permission-preset-icon.mjs --dry-run   # 先看它会改什么
node patches/dsh-permission-preset-icon.mjs
```

然后重启 `dsh web`。运行前需要知道：

- **只是外观**。闪电显示与否，`auto-mode` 行为完全一致。
- 补丁改的是 **`node_modules` 里的文件**，所以 `npm update @deepseek-ai/dsh` 或重装插件会把它冲掉，之后重跑即可。它先做全量锚点预检，锚点对不上的文件逐字节不动（`ANCHORS NOT FOUND`）；重跑是空操作（`already patched`、`natively supported`）。每个改写文件旁留有 `<文件名>.pre-dsh-automode-icon.bak` 供回滚。
- 只对 npm 安装的 CLI 运行时有效，对应用自带运行时（如 `app.asar`）的 GUI 无效。
- 覆盖 `0.1.7-rc.2` 至 `0.3.x`（三种锚点形态，含 minify 客户端与 `permissionGlyph(value, surface)`），更早版本跳过。`npm run test:patch`（已并入 `npm test`）覆盖 apply、幂等、dry-run、锚点失配与 native/already patched 判定。

## 命令

```text
/auto           # 把本会话切换到 auto 模式
/auto-status    # 显示诊断：preset、审批策略、熔断器状态
```

## 工作原理

```text
工具调用到达
  │
  ├─ [pre-execute 门]（所有工具，第一道防线；auto-mode 会话，以及继承它的子会话）
  │    ① 只读工具 → 放行（除非命中 deny）
  │    ② deny 规则（正则）→ 硬拒绝
  │    ③ 删除守卫（rm / unlink / shred / git clean -f / find -delete / del / Remove-Item）→ 硬拒绝，改用 `trash`
  │    ④ allow 规则（前缀 glob）→ 放行
  │    ⑤ 工作区内文件操作 → 放行（allowInsideWorkingDirectory）
  │    ⑥ 升级意图 → 分类器预审
  │    ⑦ 其余 → 放行
  │
  └─ [approval 瀑布]
       ① 散文 deny 规则 → 拒绝
       ② 散文 allow 规则 → 放行
       ③ 只读 allowlist → 放行
       ④ 裁决缓存命中 → 复用（不二次调用 LLM）
       ⑤ 分类器（两阶段：one-token 预筛 → 结构化裁决）
       ⑥ 失败 → fail-closed
```

![Auto mode 工具调用拦截管线](docs/auto-mode-flow.zh.png)

> 🖱️ **可交互版本**：[docs/auto-mode-flow.zh.html](docs/auto-mode-flow.zh.html) —— 平移缩放、关系追踪、暗色模式。图表源数据：[`docs/auto-mode-flow.zh.workflow.json`](docs/auto-mode-flow.zh.workflow.json)。

- **pre-execute 门**拦截所有工具调用，包括工作区内、不会进入 approval 瀑布的调用。它仅对 auto-mode 会话生效，其他 preset 不受影响。没有自身 preset 的子代理或 AgentTeams worker 沿 `parentSession` 链继承 auto-mode 祖先时，只跑确定性层，并写一条 `pre-execute-inherited` 审计记录。
- **永久删除直接拒绝，不交人审。** `rm`、`unlink`、`shred`、`git rm`、`git clean -f…`、`find … -delete`、`rsync --delete*`、`del`/`rd /s`/`Remove-Item`，以及藏在包装词（`sudo`、`env -u …`、`xargs`、`timeout`、`nohup`、`eval`、`busybox`、`su -c …`）、shell 载荷（`sh -c`、`bash -lc`、`find -exec sh -c`、`npx -c`）、命令替换或 Windows 路径前缀后的写法，都在执行前被拒，并让模型改用 `trash`。工作区内也照拦，且无法从配置关闭。守卫读**会被执行**的命令文本（含 heredoc 与最多 8 层嵌套），不把 `echo "rm -rf x"` 这类普通参数当动作；运行期拼出的命令或语言 API（`fs.unlinkSync`、`os.remove`、`awk 'BEGIN{system(...)}'`）不在可见范围内。`git rm --cached` 放行（仅取消跟踪）。
- auto 模式激活时，插件影子化审批策略系统提示，让模型看到 `auto` 而不是 `ask`：工具拒绝来自自动化审查者而非人类，模型会尝试更安全动作，而不是直接问你。

## 规则

### 硬边界（确定性，永不进分类器）

- **`deny`** —— 正则模式，首个匹配生效，最先求值。用于外泄、密钥、敏感目标与危险命令。**只匹配「操作」**：bash 扫命令原文，文件工具扫目标路径；散文参数工具（如 `subagent` 的 prompt、脚本正文）只受操作形内置模式约束——提到敏感话题不等于处理它，但真实凭据库文件名与内联密钥材料仍硬拒。
- **`allow`** —— 前缀 glob 模式，在 deny 之后求值，不调用 LLM 直接放行。
- **删除守卫**（内置，0.18.0）—— 上述永久删除频带。只读命令原文，在 allow 规则之前执行，无法从配置关掉；可恢复的 `trash` 仍在白名单里。

### 分类器引导（散文，喂给 LLM）

- **`rules.deny`** —— 常驻拒绝描述，可被直接用户意图或匹配的 allow 规则覆盖。
- **`rules.allow`** —— 常驻放行例外，覆盖匹配的软拒绝规则。
- **`rules.environment`** —— 上下文事实（受信仓库、基础设施、云存储桶）。

五个数组（`deny`、`allow`、`rules.deny`、`rules.allow`、`rules.environment`）都支持 **`$defaults`**：`["$defaults", "my custom rule"]` 保留内置规则并追加自定义；省略 `$defaults` 会整组替换内置列表。不要不带 `$defaults` 覆盖 `deny`（包括 `deny: []`），除非你要移除所有内置硬拒绝。

## 配置

配置写在 profile 的 `cordis.patch.yml`。一切都有默认值，裸 `{}` 也合法。

| 选项 | 默认 | 说明 |
|---|---|---|
| `deny` | 内置列表 | 正则模式，硬拒绝。首个匹配生效。支持 `$defaults`。 |
| `allow` | 内置列表 | 前缀 glob，不调用 LLM 放行。支持 `$defaults`。 |
| `readOnlyTools` | read, glob, grep, list, search | 默认放行的工具（除非命中 deny）。 |
| `allowPaths` | `[]` | 全信任的外部目录：目标落在其中的文件操作与 bash 写命令跳过分类器；提权调用自动放行（`approval-bridge`）。见 [信任额外目录](#信任额外目录allowpaths)。 |
| `allowInsideWorkingDirectory` | `true` | 工作区内文件操作不经分类器。 |
| `classifier.provider` / `classifier.model` | `''`（跟随会话） | 覆盖分类器 LLM 路由。解析顺序：`classifier.{provider,model}` → 会话当前模型 → agent 配置模型。 |
| `classifier.reasoningLevel` | `off` | 分类器推理强度（`off` 关闭推理）。若路由拒绝该 effort，调用会重试不传 effort。 |
| `rules.deny` | `['$defaults']` | 分类器软拒绝散文。 |
| `rules.allow` | `['$defaults']` | 分类器软放行散文。 |
| `rules.environment` | `['$defaults']` | 分类器环境事实。 |
| `failClosed` | `true` | 分类器失败时拒绝，vs. 回退到审批链。 |
| `preExecuteGate` | `true` | 启用 pre-execute 门（仅 auto-mode 会话生效）。 |
| `timeoutMs` | `45000` | 分类器 LLM 调用的单次硬超时。 |
| `classifyContextChars` | `6000` | 给分类器的任务对齐上下文字符预算。 |
| `maxArgsChars` | `4000` | 裁决缓存 key 用的命令签名字符预算。 |
| `breakerConsecutive` | `3` | 连续分类器 DENY 触发熔断。 |
| `breakerTotal` | `20` | 总分类器 DENY 触发熔断。 |

### 信任额外目录（`allowPaths`）

`allowPaths` 是用户 curated 的**全信任**列表。默认只保留 `/tmp/`，个人目录按 profile 配置。loader patch 会整体替换目标行的 `config`，所以下面的最小覆写只设 `allowPaths`：

```yaml
# ~/.dsh/profiles/<profile>/cordis.patch.yml
- id: auto-mode
  config:
    allowPaths:
      - /tmp/
      - /Users/<you>/Library/CloudStorage/OneDrive-<tenant>/Projects/<proj>/Proposal/
```

- 仅识别的写命令受信任。路径在 symlink 解析后匹配，`~` / `$HOME` 在匹配前展开；白名单目录内 `git add`/`commit`/`push` 以**仓库根**为写目标。
- 不可恢复删除（`rm`、`shred`、`unlink`）绝不进白名单；可恢复的 `trash` 可以，前提是每个目标都解析到 allowPath 内且未命中硬 `deny`。
- 复合命令按段解析（`VAR=…`、`$VAR`、`cd` 更新有效 cwd），临时文件→替换写法仍能命中白名单。出现副作用命令（`kill`、`rm`、`sh` 等）、命令替换或文件重定向（`>`/`>>`/`2>`，但 `2>&1` 不算文件写入）时回退分类器。`mkdir` 目标同样必须在信任根内；改写历史的 git 命令（`reset --hard`、`clean`、`rebase`、`merge`）绝不进白名单。
- **零确认提权**：请求 `sandbox_permissions: danger-full-access` 进入白名单路径时，门上的 `curated allowPath` 证明经 `callId` 传给审批答复器（`approval-bridge` → `allowed-once`）。deny 频带与熔断器仍先执行。
- **不是文件沙箱豁免**：`allowPaths` 只跳过本插件评审。写 workspace 外目录仍需 `sandbox_permissions: danger-full-access`；对白名单内目标该提权零评审自动放行，因此**首次尝试就带上提权 + 一句 justification**，不要裸跑等沙箱拒绝后再升级。auto-mode 会话也会在 `auto-mode:allowlist` 系统提示段收到这条规则。

### 权限预设图标

想换 logo，就覆盖**预设**上的 `icon`（`cordis.patch.yml` 的 `permission` 行，不是 `auto-mode` 自身配置），填一个画在盾牌轮廓内的 SVG 路径。整体替换 `config` 时请保留三个内置预设（只写 `sandbox` 与 `approval`，省略 `name`/`description` 以保留 DSH 自己的多语言名称）：

```yaml
- id: permission
  config:
    presets:
      auto-mode:
        sandbox: workspace-write
        approval: ask
        name: Auto mode
        description: ...
        icon: '<你的-svg-path-d>'   # 默认 bolt：'M9.15 3.4L5.85 8.55H7.95L7.05 12.6L10.45 7.25H8.25L9.15 3.4Z'
```

图标只是**外观**，打上 [`patches/dsh-permission-preset-icon.mjs`](patches/dsh-permission-preset-icon.mjs) 后才显示（见[安装](#可选权限选择器里的--图标)）。显示在选择器菜单与当前值触发器；设置页默认预设行只显示文字。不设 `icon` 即用默认 bolt。

### 两阶段分类器与授权原则

1. **One-token 预筛**（~1 token）：只回一个数字（0 = 安全，1 = 需审查）。输入以**动作**（命令原文或目标路径）在前，agent 的 justification 只作附注，避免一段自信说辞让会离开本机的命令免审通过。
2. **结构化裁决**：仅当阶段 1 标记时运行，返回完整 verdict 及理由。

闸门判的是**授权，不是价值**——只判断**你有没有要求它**。**你才是最终决断者。**

- **只读与可恢复操作一律 ALLOW**：GET/HEAD、检视/列举/搜索，以及可安全撤销的本地改动（编辑、临时文件、构建、测试、git 跟踪文件）。
- **你要求过的有风险动作可以放行**，包括会离开本机的效果（发版、发布、部署、推送、对外发消息、写别的系统）。风险本身不是拒绝理由。
- **只有一条硬底线对任何人都不开**：执行下载来的代码、破坏或移动系统路径、删 docker 卷/容器/镜像、读密钥材料/凭据库/env 文件、把密钥材料写进命令、改 shell 启动文件或 agent 权限配置。这些也会在任何模型介入前被确定性拦下。
- **double-check 闭环**：动作会影响其他人或系统、而你的消息**没有明确覆盖这一个动作**时，闸门拒绝并要求 agent 经 `ask_user_question` 展示原样命令请你确认。你的回答就是直接授权。只有直接人类消息与 `ask_user_question` 答案（连同所回答的问题）计入意图并进入裁决缓存签名；agent 的 justification、仓库文本与工具输出永远不是授权。

分类器为**两态（allow / reject）**，无 ask 层，不确定即 fail-closed。拒绝提示回显审查者理由与模型自身的 justification；没有更安全方案时模型停止重试并请你明确批准。流失败记为 `classifier-fail`，区分配置性问题（修路由或 effort）与瞬时问题（429 / 5xx / 超时）。裁决按 **tool + 命令 + 用户意图** 签名缓存 5 分钟（文件工具按目标目录），新的用户意图会让缓存拒绝失效；pre-execute 门与 approval 路径共用同一签名。

### 熔断器

连续 3 次或累计 20 次分类器拒绝会暂停 auto 模式并转人工。**任何一次真实人工决策（允许或拒绝）都会恢复 auto 模式并清零计数器。** 跳闸提示让模型下一次直接请求 `danger-full-access` 沙箱升级。分类器失败不计入，缓存命中的拒绝计入。

## 日志

所有决策追加到 `~/.dsh/auto-mode/decisions.jsonl`（JSONL，跨重启保留），包含 `at`、`event`（decision / pre-execute-deny / pre-execute-allow / pre-execute-fileop / pre-execute-bashop / pre-execute-fail-open / classifier-fail / breaker / resume / boot）、`outcome`、`tool`、`tier`、`callId`、`detail` 与 `sessionId`。`callId` 可把 pre-execute 记录与审批决定精确 join。

```bash
node scripts/audit.mjs                  # 报告 + 矛盾对哨兵
node scripts/audit.mjs --fail-on-pairs --limit 500  # 存在矛盾对即 exit 1——CI/cron 建议配 `--limit` 滚动窗口
```

## 贡献者（Contributors）

| 贡献者 | 贡献 |
|---|---|
| @WSL043 | 💻 权限兼容层 namespace-probe 思路（[PR #2](https://github.com/log-li/dsh-automode/pull/2)，共同署名） |
| @xiaolinziwang | 🐛 bug 报告（[issue #1](https://github.com/log-li/dsh-automode/issues/1)） |
| @kuhaku9527 | 🐛 bug 报告 + 根因分析（[issue #4](https://github.com/log-li/dsh-automode/issues/4)） |
| @Vertudo | 🐛🔧 DSH 0.3 peer 范围诊断与修复（[issue #5](https://github.com/log-li/dsh-automode/issues/5)、[PR #6](https://github.com/log-li/dsh-automode/pull/6)） |
| @GooDAnDReaDY | 🐛 bug 报告（[issue #3](https://github.com/log-li/dsh-automode/issues/3)、[issue #7](https://github.com/log-li/dsh-automode/issues/7)） |
| @kuchaguangjie | 🐛 bug 报告（[issue #8](https://github.com/log-li/dsh-automode/issues/8)） |

## 架构

```text
src/
  index.ts         主入口：preset 管理、审批 answerer、熔断器复位、命令、系统提示影子化
  config.ts        配置 schema + $defaults 机制 + 内置规则列表
  bands.ts         确定性频带引擎（deny 正则 + allow glob）
  pre-execute.ts   pre-execute 门（第一道防线；真实路径信任、分类器预审、熔断跳闸提示）
  classifier.ts    两阶段分类器（+ 鲁棒解析、推理强度、诊断）
  rules.ts         分类器散文规则匹配
  prompt.ts        分类器提示构造（<recent_user_intent> + 意图加权）
  cache.ts         裁决缓存（跨强制点共享）
  breaker.ts       熔断器（3 连续 / 20 总）
  log.ts           共享 appendDecision JSONL 日志器
```

## 兼容性与贡献

7 条 `@deepseek-ai/dsh-*` peer 范围统一为 `>=0.1.0-rc.6 <0.4.0-0 || >=0.3.0-alpha.1 <0.4.0-0 || >=0.4.0-alpha.1 <0.5.0-0`；`@deepseek-ai/cordis` 为 `^4.0.1 || >=4.2.2-alpha.1 <5`，`@deepseek-ai/schemastery` 为 `>=3.18.0 <4 || >=3.20.2-alpha.1 <4`。

| DSH 版本线 | 状态 |
|---|---|
| `0.1.0-rc.6` – `0.1.4.x` | 支持；读 `session.events` 事件日志（`effectivePermissionPreset` 等） |
| `≥ 0.1.5-rc.1`、`0.2.x`、`0.3.x` | 支持；读持久 `permissions` 投影（`ctx.sessionProjections.stateOf`）。实测于 `0.2.1-rc.2`、`0.3.0-rc.1`（macOS CLI）、`0.3.0-rc.2`（Windows 桌面版宿主服务/事件核验） |
| `0.4.0-alpha.1` / `0.4.0-rc.1` | 支持；`0.4.0-rc.1` 在隔离 web 宿主验了 bundle 准入、`/auto`、活体投影与闸门/审批桥接（审计读回）。**真实模型回合仍需为隔离 home 单独配置模型路由凭据。** |

- DSH `0.3+` 会拒绝声明范围不接受当前版本的 bundle（`incompatible-version`）并跳过整个 bundle。patch 线预发布（如 `0.3.1-rc.1`、`0.4.1-alpha.1`）在宿主启用 `{ includePrerelease: true }` 时接受。
- 插件层门禁（`npm test`、`test:flow`、`test:pathtrust`、`test:defaults`、`check:privacy`）在每次 PR 与推送到 `main` 时于 Ubuntu Node 24 CI 运行（[ci.yml](.github/workflows/ci.yml)）。[dsh-alpha-canary.yml](.github/workflows/dsh-alpha-canary.yml) 每 6 小时同时巡检 `alpha` 与 `next` 两个 dist-tag，按标签隔离 tracking issue：变红开单、恢复变绿评论并自动关闭、再次变红新建；[release.yml](.github/workflows/release.yml) 将预发布以 `--tag next` 发布并把预发布 GitHub Release 标为 prerelease。
- 欢迎在 [github.com/log-li/dsh-automode](https://github.com/log-li/dsh-automode) 提交 issue 或 PR。完整验证证据与版本历史见 [`.plans/spec/dsh-automode-spec.md`](.plans/spec/dsh-automode-spec.md)。

## 许可证

[MIT](./LICENSE)
