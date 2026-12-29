<div align="center">

# dsh-automode ⚡

**面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的 Claude Code 风格自动模式：让 agent 放手自主执行，同时由确定性护栏 + 低成本复审模型把危险操作挡在执行之前。**

> 🌐 **简体中文**: [README.zh.md](./README.zh.md) · **English**: [README.md](./README.md)

[![npm](https://img.shields.io/npm/v/@log.li/dsh-automode)](https://www.npmjs.com/package/@log.li/dsh-automode) [![npm downloads](https://img.shields.io/npm/dm/@log.li/dsh-automode)](https://www.npmjs.com/package/@log.li/dsh-automode) [![license](https://img.shields.io/npm/l/@log.li/dsh-automode)](./LICENSE) [![GitHub stars](https://img.shields.io/github/stars/log-li/dsh-automode)](https://github.com/log-li/dsh-automode) [![GitHub last commit](https://img.shields.io/github/last-commit/log-li/dsh-automode)](https://github.com/log-li/dsh-automode) [![TypeScript](https://img.shields.io/github/languages/top/log-li/dsh-automode)](https://github.com/log-li/dsh-automode) [![DSH plugin](https://img.shields.io/badge/DSH%20plugin-ecosystem-2ea043)](https://github.com/topics/dsh-plugin)

<img src="docs/auto-mode-icon.png" width="400" alt="dsh-automode" />

</div>

---

dsh-automode 是护栏插件，介于 agent 与 harness 之间，在**每次工具调用执行前**拦截——硬 `deny` 规则与 curated `allowPaths` 确定性裁决（零 LLM 开销），其余交给两阶段分类器。安全操作全自动放行；危险操作被拦截、改写或转交给你。

## ✨ 核心特性

- 🛡️ **确定性第一道防线** —— 正则 `deny` 频带在任何 LLM 调用之前硬拒外泄、密钥与系统路径；前缀 glob `allow` 规则零成本放行常规命令。
- ⚡ **零确认白名单** —— `config.allowPaths` 即全信任：其中文件操作与 bash 写命令完全跳过分类器，提权调用经 approval 桥接自动放行（v0.10.0）——不弹窗、不来回。
- 🧠 **省成本的两阶段分类器** —— 约 1 token 的粗筛预判，仅命中项进入结构化复审；相同动作 5 分钟内复用判决缓存。
- 🔁 **熔断器 + 人工兜底** —— 连续 3 次（或累计 20 次）DENY 暂停自动模式并转人工；一次人工决定即恢复并清零。
- 📜 **完整审计轨迹** —— 每次 allow / deny / bridge 决定都追加到 `~/.dsh/auto-mode/decisions.jsonl`。
- 🔌 **原生预设** —— 权限选择器一键开启或 `/auto`；与 read-only / workspace-write / danger-full-access 并存。

> ⚠️ **它不是沙箱**。插件运行在 [DSH](https://github.com/deepseek-ai/deepseek-harness) 进程内，蓄意恶意的插件可以做你用户账户能做的任何事。它用于降低不安全的自主工具使用，而不是 OS 安全边界。

🚀 **一行装好：** `dsh plugin add @log.li/dsh-automode`，再在权限选择器里选 **Auto mode** 或运行 `/auto`。

## 📚 目录

- [安装](#安装) · [命令](#命令) · [工作原理](#工作原理) · [规则](#规则) · [配置](#配置) · [日志](#日志) · [贡献者（Contributors）](#贡献者contributors) · [兼容性与贡献](#兼容性与贡献) · [许可证](#许可证)

## 安装

```bash
dsh plugin add @log.li/dsh-automode   # 或从本地 checkout：dsh plugin add ./path/to/dsh-automode
```

权限选择器（聊天框左下角）会显示 **Auto mode**，与 read-only / workspace-write / danger-full-access 并列。**桌面端 / 未开启 HMR 的 profile**：安装、启用、禁用后都要重启 DSH。**开启 HMR 的 `dsh web`**：安装或启用会自动刷新网页；**禁用**仍需刷新页面或重启。

### 可选：权限选择器里的 ⚡ 图标

原生 DSH 两边都不认预设的 `icon`；运行 `node ~/.dsh/profiles/<profile>/node_modules/@log.li/dsh-automode/patches/dsh-permission-preset-icon.mjs`（或从 checkout 跑 [`patches/dsh-permission-preset-icon.mjs`](patches/dsh-permission-preset-icon.mjs)）并重启 `dsh web` 后，闪电才会显示。

**只是外观**，只改 `node_modules`（`npm update @deepseek-ai/dsh` 会冲掉），写入前全量校验锚点并留 `.pre-dsh-automode-icon.bak` 备份；对 `app.asar` 自带运行时的 GUI 无效。覆盖 `0.1.7-rc.2`–`0.3.x`，由 `npm run test:patch` 守卫。

## 命令

```text
/auto           # 把本会话切换到 auto 模式
/auto-status    # 显示诊断：preset、审批策略、熔断器状态
```

## 工作原理

```text
工具调用到达
  ├─ [pre-execute 门]（所有工具；auto-mode 会话及继承它的子会话）
  │    ① 只读 → 放行   ② deny 规则（正则）→ 硬拒绝
  │    ③ 删除守卫（rm / unlink / shred / git clean -f …）→ 硬拒绝，改用 `trash`
  │    ④ allow 规则（glob）/ ⑤ 工作区内文件操作 → 放行   ⑥ 升级意图 → 分类器预审
  └─ [approval 瀑布]（需要沙箱升级的调用）
       ① 散文 deny / ② 散文 allow / ③ 只读白名单 / ④ 缓存命中 → 复用
       ⑤ 两阶段分类器（one-token 预审 → 结构化裁决）/ ⑥ 失败 → fail-closed
```

![Auto mode 工具调用拦截管线](docs/auto-mode-flow.zh.png)

> 🖱️ **可交互版本**：[docs/auto-mode-flow.zh.html](docs/auto-mode-flow.zh.html) —— 平移缩放、关系追踪、暗色模式。源数据：[`docs/auto-mode-flow.zh.workflow.json`](docs/auto-mode-flow.zh.workflow.json)。

- **pre-execute 门**拦截所有工具调用（包括工作区内调用），仅对 auto-mode 会话生效；没有自身 preset 的子代理或 AgentTeams worker 通过 `parentSession` 继承 auto-mode 祖先（只跑确定性层，写一条 `pre-execute-inherited` 审计记录）。
- **永久删除直接拒绝，不交人审。** `rm`、`unlink`、`shred`、`git rm`、`git clean -f…`、`find … -delete`、`rsync --delete*`、`del`/`rd /s`/`Remove-Item`，以及藏在包装词、shell 载荷或命令替换后的写法，都在执行前被拒，并让模型改用 `trash`。守卫读**会被执行**的命令文本（含 heredoc、最多 8 层嵌套），不把 `echo "rm -rf x"` 这类普通参数当动作；运行期拼出的命令或语言 API（`fs.unlinkSync`）不在可见范围内。`git rm --cached` 放行。
- auto 模式激活时会影子化审批策略系统提示，让模型看到 `auto` 而不是 `ask`：拒绝来自自动化审查者，而非人类。

## 规则

- **硬边界（确定性，永不进分类器）**：`deny`（正则，首个匹配生效，最先求值）与 `allow`（前缀 glob，零 LLM 成本放行），外加内置删除守卫。**只匹配「操作」**：bash 扫命令原文、文件工具扫目标路径；提到敏感话题不等于处理它，但真实凭据库文件名与内联密钥材料仍硬拒。
- **分类器引导（散文）**：`rules.deny`（常驻拒绝）、`rules.allow`（常驻放行）、`rules.environment`（受信仓库 / 基础设施）。
- **`$defaults`**：五个数组都支持 `["$defaults", "my custom rule"]` 保留内置项并追加自定义项；省略则整表替换，因此除非真要移除所有内置硬拒，不要不带 `$defaults` 覆盖 `deny`（含 `deny: []`）。

## 配置

配置写在 profile 的 `cordis.patch.yml`；每项都有默认值，`{}` 也合法。

| 配置项 | 默认值 | 说明 |
|---|---|---|
| `allowPaths` | `[]` | 全信任目录：其中文件操作与 bash 写命令跳过分类器，提权经 `approval-bridge` 自动放行。 |
| `deny` / `allow` | 内置列表 | 硬拒正则 / 零成本前缀 glob 频带，支持 `$defaults`。 |
| `classifier.provider` / `classifier.model` | `''`（跟随会话） | 覆盖分类器路由；否则跟随会话当前模型。 |
| `failClosed` / `preExecuteGate` | `true` | 分类器失败即拒绝 / 启用 pre-execute 门。 |

全部 17 项配置与默认值见 [`src/config.ts`](src/config.ts)；验证证据与版本历史见 [`.plans/spec/dsh-automode-spec.md`](.plans/spec/dsh-automode-spec.md)。

`allowPaths` 用于信任额外目录（默认只有 `/tmp/`）。Loader patch 会整体替换 `config`，所以 `~/.dsh/profiles/<profile>/cordis.patch.yml` 只需一行 `- id: auto-mode` 配 `config: { allowPaths: ['/tmp/', '/Users/<你>/Projects/Trusted/'] }`。

匹配前先解析软链并展开 `~` / `$HOME`；`git add`/`commit`/`push` 以仓库根为目标。不可恢复删除绝不进白名单；可恢复的 `trash` 在每个目标都位于信任根内时允许。**不是文件沙箱豁免**：写 workspace 外目录仍需 `sandbox_permissions: danger-full-access`，白名单内目标的该提权由审批桥接自动放行——**首次尝试就带上提权 + 一句 justification**。

### 两阶段分类器与授权原则

1. **One-token 预筛**（~1 token）：只回一个数字（0 = 安全，1 = 需审查）。输入以**动作**（命令原文或目标路径）在前，justification 只作附注。
2. **结构化裁决**：仅当阶段 1 标记时运行，返回 verdict 与理由。

闸门判的是**授权，不是价值**——只判断**你有没有要求它**。**你才是最终决断者。**

- **只读与可恢复操作一律 ALLOW**：GET/HEAD、检视，以及可安全撤销的本地改动（编辑、临时文件、构建、测试、git 跟踪文件）。
- **你要求过的有风险动作可以放行**，包括会离开本机的效果（发版、发布、部署、推送、对外发消息）。风险本身不是拒绝理由。
- **只有一条硬底线对任何人都不开**：执行下载来的代码、破坏或移动系统路径、删 docker 卷/容器/镜像、读密钥材料/凭据库/env 文件、把密钥材料写进命令、改 shell 启动文件或 agent 权限配置。这些也会在任何模型介入前被确定性拦下。
- **double-check 闭环**：动作会影响其他人或系统、而你的消息**没有明确覆盖这一个动作**时，闸门拒绝并要求 agent 经 `ask_user_question` 展示原样命令请你确认。你的回答就是直接授权。只有直接人类消息与 `ask_user_question` 答案（连同所回答的问题）计入意图与裁决缓存签名；justification、仓库文本与工具输出永远不是授权。

分类器为**两态（allow / reject）**：不确定即 fail-closed。拒绝提示回显审查者理由与模型自身的 justification；没有更安全方案时模型请你批准。失败记为 `classifier-fail`（配置性 vs 瞬时）。裁决按 **tool + 命令 + 用户意图** 缓存 5 分钟（文件工具按目标目录），新的用户意图使缓存拒绝失效。**熔断器**：连续 3 次或累计 20 次拒绝暂停 auto 模式并转人工；**任何一次人工决策（允许或拒绝）都会恢复并清零**。分类器失败不计入，缓存命中的拒绝计入。

## 日志

所有决策追加到 `~/.dsh/auto-mode/decisions.jsonl`（`at`、`event`、`outcome`、`tool`、`tier`、`callId`、`detail`、`sessionId`）；`callId` 可把 pre-execute 记录与审批决定精确 join。`node scripts/audit.mjs` 输出报告与矛盾对哨兵，`--fail-on-pairs --limit 500` 在存在矛盾对时退出 1。

## 贡献者（Contributors）

| 贡献者 | 贡献 |
|---|---|
| @WSL043 | 💻 权限兼容层 namespace-probe 思路（[PR #2](https://github.com/log-li/dsh-automode/pull/2)，共同署名） |
| @xiaolinziwang | 🐛 bug 报告（[issue #1](https://github.com/log-li/dsh-automode/issues/1)） |
| @kuhaku9527 | 🐛 bug 报告 + 根因分析（[issue #4](https://github.com/log-li/dsh-automode/issues/4)） |
| @Vertudo | 🐛🔧 DSH 0.3 peer 范围诊断与修复（[issue #5](https://github.com/log-li/dsh-automode/issues/5)、[PR #6](https://github.com/log-li/dsh-automode/pull/6)） |
| @GooDAnDReaDY | 🐛 bug 报告（[issue #3](https://github.com/log-li/dsh-automode/issues/3)、[issue #7](https://github.com/log-li/dsh-automode/issues/7)） |
| @kuchaguangjie | 🐛 bug 报告（[issue #8](https://github.com/log-li/dsh-automode/issues/8)） |

## 兼容性与贡献

peer 范围：7 条 `@deepseek-ai/dsh-*` 为 `>=0.1.0-rc.6 <0.4.0-0 || >=0.3.0-alpha.1 <0.4.0-0 || >=0.4.0-alpha.1 <0.5.0-0`；`@deepseek-ai/cordis` 为 `^4.0.1 || >=4.2.2-alpha.1 <5`；`@deepseek-ai/schemastery` 为 `>=3.18.0 <4 || >=3.20.2-alpha.1 <4`。

| DSH 版本线 | 隔离验证状态 |
|---|---|
| `0.3.x` | `0.3.0-rc.1` macOS CLI 与 `0.3.0-rc.2` Windows 桌面版宿主服务/事件核验；未在 Windows 跑完整模型回合。 |
| `0.4.0-rc.1`、`0.4.0-rc.2` | 隔离 web 宿主验了 bundle 准入、`/auto`、活体投影与闸门/审批桥接（审计读回）。**真实模型回合仍需为隔离 home 配置模型路由凭据。** |

DSH `0.3+` 会拒绝声明范围不接受当前版本的 bundle（`incompatible-version`）。CI：[ci.yml](.github/workflows/ci.yml)（门禁）、[dsh-alpha-canary.yml](.github/workflows/dsh-alpha-canary.yml)（每 6 小时巡检 `alpha` / `next`：变红开单、恢复变绿评论并自动关闭、再次变红新建）、[release.yml](.github/workflows/release.yml)（预发布以 `--tag next` 发布）。欢迎在 [github.com/log-li/dsh-automode](https://github.com/log-li/dsh-automode) 提交 issue 或 PR。

## 许可证

[MIT](./LICENSE)
