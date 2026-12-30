# AGENTS.md — dsh-automode

DSH 生态插件：**自主审批（auto mode）**——确定性频带 + pre-execute 门 + 两阶段分类器，
在工具调用**执行前**裁决 `allow` / `reject`；危险动作被拦下、改写或转人工。

**设计真相见 spec**：`.plans/spec/dsh-automode-spec.md `（活文档：文件名不带日期、不搬家）
—— 改行为前先读它，改完先把 spec 更新到位再继续写代码（全局「Spec 先行规则」）。

## 形态

- **host 半边插件，无 client 半边**：`package.json` 的 `dsh.bundle.patch: ./cordis.patch.yml` 挂载自身，
  加入 profile 的 `dsh.profile.bundles` 即生效。**同一入口只能有一条注册路径**——bundle 路径与
  `cordis.patch.yml` 里手写 `insert` 不得同时存在（`duplicate loader entry id` 会启动即崩）。
- **peer 范围（0.20.0+ 仅面向 `@deepseek-ai/dsh@0.4.x`）**：7 条 `@deepseek-ai/dsh-*` 为 `>=0.4.0-alpha.1 <0.5.0-0 || >=0.4.1-alpha.1 <0.5.0-0`；
  `@deepseek-ai/cordis` 为 `~4.3.0 || >=4.3.1-alpha.1 <4.4.0-0`，`@deepseek-ai/schemastery` 为 `~3.21.0 || >=3.21.1-alpha.1 <3.22.0-0`（同时覆盖 `0.4.0-rc.2` 的 `~4.3.0` / `~3.21.0` 与 `0.4.1-alpha.1` 的 `~4.3.1-alpha.1` / `~3.21.1-alpha.1`）。
  `0.4.0-alpha.1`、`0.4.0-rc.1`、`0.4.0-rc.2` 已在隔离沙箱/真机 web 宿主验证（见 spec §版本支持声明）；
  `0.3.x` 及更早宿主不再支持，用户应安装 `@log.li/dsh-automode@0.19.0`。
  宿主对 bundle 的要求是**拒绝式**：范围不接受运行版本时，DSH 会报 `incompatible-version` 并跳过整个 bundle，
  所以上界落后一个主线 = 插件整个不加载，而不是少一行。
  **硬规约（扩界防复发，v0.18.2 / issue #7）**：每次把 `@deepseek-ai/dsh-*` `peerDependencies` 放宽到新的
  minor/major 版本线（如 `0.4.x`）时，**必须同时追加该版本线自身的预发布下界分支**
  （如 `|| >=0.4.0-alpha.1 <0.5.0-0`），确保**不带 `{ includePrerelease: true }` 的默认 `semver.satisfies`**
  同样接受该线预发布（仅写 `<0.5.0-0` 时因缺少对应 `0.*.0-*` comparator 会被默认 `node-semver` 拒掉）；
  `0.4.1` 预发布线另显式追加 `|| >=0.4.1-alpha.1 <0.5.0-0`，默认模式也接受 `0.4.1-alpha.1`；
  随宿主核心依赖变动的 `cordis` / `schemastery` 同样追加 `|| >=4.3.1-alpha.1 <4.4.0-0` / `|| >=3.21.1-alpha.1 <3.22.0-0`；
  更后续的 patch 线预发布（如 `0.4.2-alpha.1`）按默认 `node-semver` 规则仍需宿主 `{ includePrerelease: true }`；
  发布前必须通过 `npm test`（`smoke.test.mjs` peer-range 门禁）双模式核验。
- **权限事实**：只读会话权限投影 `ctx.sessionProjections.stateOf(session, 'permissions')`（无事件日志回退）；
  权限 setter 用 namespace-import + 运行时 `typeof` 探测，**不在模块加载期假定宿主导出存在**
  （宿主移除导出会直接拖垮整个 plugin tree）。

## 硬约束（违反即偏离 spec）

1. **二态契约**：分类器只输出 `{"decision":"allow"|"reject","reason":"…"}`；**不确定即 reject**
   （fail-closed：误放不可逆，误拒可重试或转人工）；老模型输出 `ask` 归一为 reject。
2. **确定性层先于 LLM**：deny 频带（正则硬拒）最先执行；`allowPaths` 是**用户显式声明的全信任**，
   只免本插件评审，**不改变 DSH 文件沙箱**对 workspace 外路径的写权限。
3. **只扫「操作」，不扫「散文」**：频带与信任证明只看命令 / 目标路径；**stage-1 预筛的输入必须带
   命令原文**（只给工具名 + justification 会让结构化审查被整段绕过，且绕过方向是误放）。
4. **不干预非 auto-mode**：read-only / workspace-write / danger-full-access 一律放行，不与用户所选
   沙箱或审批预设冲突。
5. **模型无关 + 安全回退**：分类器路由可指向任意模型；`classifier.provider/model` 为空时跟随会话
   实际模型，且路由不支持 `reasoningEffort`（宿主抛 `UNSUPPORTED_REASONING_EFFORT`）时必须安全回退。

## 结构

```
src/
  index.ts            主入口：preset、approval answerer（decideAuto）、熔断器复位、/auto(-status)、系统提示注入
  bands.ts            确定性频带（deny 正则 / allow 前缀 glob / 复合 shell 分段 + 写目标提取）
  pre-execute.ts      pre-execute 门（第①道防线，仅 auto-mode 会话生效）
  classifier.ts       两阶段分类器（预筛 + 结构化裁决 + 鲁棒解析 + 裁决缓存签名）
  prompt.ts / rules.ts / cache.ts / breaker.ts / bridge.ts / permission-state.ts / config.ts / log.ts
lib/                  构建产物（**入库**，运行时读这里）
scripts/              smoke / patch-icon（图标补丁自测）/ workflow-guard（canary 矩阵与发布门禁回归）/
                      bridge-flow / compose-entries / path-trust /
                      e2e-defaults-bands（$defaults 展开在闸门层的红绿自测）/
                      privacy-check（工作树 + origin/main..HEAD 历史扫描，含 privacy-check.test.mjs）/
                      release-notes（双语抽取 + 过程词硬门禁，含 release-notes.test.mjs）/ e2e（含 e2e-v4-migration、e2e-intent-envelopes）
                      + fixtures/（意图窗口回归用的真实抓取信封）
                      + e2e-isolated-home.sh（★ 隔离实例一体机：setup/key-link/doctor/launch/reset）
                      + e2e-drive/（dev-only 驱动插件：真回合 + 活体 deriveMessages + 红对照）
patches/              可选的本地补丁脚本（**随 npm 包发布**）：dsh-permission-preset-icon.mjs 让权限选择器读预设 icon
```

## 命令

```bash
npm run build         # src → lib；**lib/ 入库，改 src 后必须 build 并一起提交**
npm run typecheck
npm test              # smoke（含 README 政策措辞守卫 + CHANGELOG 当前版本段守卫 + Release notes 双语断言 +
                      # peerDependencies semver 双模式门禁 + tracked 树隐私断言）+ 补丁自测（scripts/patch-icon.test.mjs）+
                      # workflow-guard（scripts/workflow-guard.test.mjs：canary schedule/dispatch 矩阵与 release prerelease 判定）+
                      # release-notes 过程词红绿门禁 + privacy-check 历史扫描红绿门禁
npm run test:patch    # 单独跑补丁自测：合成 fixture + 本机真实 DSH 产物副本（apply/幂等/native 与
                      # already patched 判定/node --check/篡改红对照）
npm run test:flow     # approval 桥接流程
npm run test:compose  # 复合命令写目标提取
npm run test:pathtrust
npm run test:defaults  # $defaults 展开在闸门层生效（内置 allow/deny 频带不被 profile 覆盖打掉）
npm run test:v4       # opt-in：真实 v3 会话日志在「新会话格式」上重开 + 注入标识归一 + 退役形态红对照
                      # 需要 DSH_V4_NODE_MODULES 指向 ≥ v4 的 DSH 安装（本机在用实例低于 v4 时自动 SKIP 给指引）
npm run test:intent   # opt-in：用宿主自己的 session-format catalog 打开真实历史，把真实 deriveMessages()
                      # 喂给 renderUserIntent——真答复必须进意图窗口（绿），上一版实现必须看不到（红对照）
npm run check:privacy
npm run release:notes
```

## 治理（对齐行业惯例；细则见 spec §项目治理规范）

- **Commit**：Conventional Commits 1.0（`fix`→PATCH、`feat`→MINOR、`BREAKING CHANGE:`→MAJOR）。
- **CHANGELOG**：**单文件双语**——上半英文、下半中文（`---` 分隔，**两半都要改**，不按版本交错）；
  **简洁优先**：只写「变化了什么、对使用者意味着什么」，**不写工作过程**（验证步骤、日志证据、
  测试计数、review 轮次、内部函数名与文件名一律归 spec 与 commit）。
- **Release notes 必须双语**：抽取逻辑只此一份 = `scripts/release-notes.mjs`，workflow 与手动刷新都调它
  （不要另写切片命令）；`npm test` 有断言钉死。**过程词硬门禁**：抽取结果命中 E2E / 验证过程 /
  测试计数 / CI / 凭据 / dist-tag 等内部话术即 exit 1 并点名命中规则；`release.yml` 在 publish 前用
  `--check` 跑同一校验，红绿用例见 `scripts/release-notes.test.mjs`。
- **隐私门禁在 commit 前**（git 历史不可撤销，事后中性化抹不掉旧 commit）：`npm run check:privacy`
  扫描工作树 + `origin/main..HEAD` 每个 commit 的 message 与新增 diff 行（本机路径/用户名/主机名、密钥 token、
  内部路由/模型/工具名；允许 `/Users/<user>`、`/Users/x`、`/Users/you` 等占位符）；
  `.githooks/pre-commit` 以 `--staged` 在同一道闸拦截（每 clone 启用一次：
  `git config core.hooksPath .githooks`），CI 与 release workflow 均以 `fetch-depth: 0` 运行全量检查，
  红绿用例见 `scripts/privacy-check.test.mjs`。**写文档时不要粘贴含本机绝对路径的原始输出**
  （真机证据改写为 `~`、`/Users/<user>` 或占位符）。
- **文档 == 行为**：语义 / 行为 / 配置变化 → 逐段重读 README 中英 + CHANGELOG 对应段；能被测试卡住的
  就不要靠记忆（`npm test` 已有机械守卫）。
- **Review 门禁**：代码写完、**开始验证之前**，做一次**独立模型家族**的 code review（无【严重】级问题
  才进入验证）；review 意见逐条独立核验，误报可拒绝并写明理由。
- **E2E 门禁在 commit 前（且必须独立实例，2026-09-23 用户明确）**：顺序固定为
  `写代码 → 独立 review → 按 review 修正 → 端到端验证（绿）→ commit → push`；**E2E 没过不许 commit**。
  E2E ＝ 在**真实运行环境**里启动插件并走一遍真实路径、**读回真实产物**（会话日志 / decisions.jsonl /
  模型可见输出），不是只跑 smoke/fixture 的那一层。
  **不要用当前在用的实例验证**（正在跑的 web profile / 本次会话所在的运行时）——它结果不可信（很可能加载的
  是旧版）、还会污染正在做的事。做法：`HOME=/tmp/<x>` **和** `DSH_HOME=/tmp/<x>/.dsh` 都隔离（本插件的审计
  日志走 `homedir()`，只隔离 `DSH_HOME` 会把测试记录写进真实审计日志）+ 独立 profile + 独立 `cordis.patch.yml`，
  用完清理。能构造失败面就做**红绿对照**（先复现旧版失败，再验证新版通过）。
  **覆盖面按 spec §项目治理规范 的「完整 E2E 覆盖清单」跑**（A 必跑 / B 可结构断言替代须写理由 / C 按触达面追加），
  不是只跑与改动相关的那一条链；**必跑项没跑完不许 commit**。
  验证边界必须如实写进 spec 与回复（哪些层是活体 E2E、哪些层只是代码路径/离线验证）。
- **新决策先落 spec**：设计迭代的结论进 `.plans/spec/dsh-automode-spec.md`（含变更历史），
  一次性方案快照才进 `.plans/proposed/` → 实现后移 `.plans/implemented/`。

## 发布

PR 与 `main` 推送会自动触发 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)（Node 24 + `npm ci`，运行 `check:privacy`、`typecheck`、`build` + `lib/` 同步断言、`test`、`test:flow`、`test:pathtrust`、`test:defaults`、`release:notes`；依赖本机 DSH 的 `test:compose` / `test:v4` / `test:intent` / `test:e2e` 仅本地运行）。

推 tag 即触发发布 Actions：

```bash
git tag -a vX.Y.Z -m "..." && git push origin vX.Y.Z
```

`.github/workflows/release.yml`：**发布工作流刻意不装依赖、不重跑构建/测试**，直接发布已提交的 `lib/` 产物
（`ci.yml` 已在 PR/`main` 上通过 `package-lock.json` 安装公开依赖并运行全部非宿主测试）→ 只断言 `lib/index.js` 与 `CHANGELOG.md` 存在
→ `node scripts/release-notes.mjs --check` 校验过程词 + `npm run check:privacy` 校验工作树与历史
→ `npm publish --provenance --ignore-scripts`（跳过 `prepublishOnly` 的 `tsc`，避免无 `node_modules` 时重编）
→ 自动创建 GitHub Release（notes 由 `scripts/release-notes.mjs` 从 CHANGELOG 抽取，双语）。
**局部与活体质量门仍在本机**：发布前置 = `npm run build` 后 `lib/` 入库 + `npm test`（含 `smoke.test.mjs` peer-range 门禁 + 补丁自测）绿 +
独立模型家族 review 完成 + CHANGELOG 两个半区定稿（去掉 `unreleased`）+ README/CHANGELOG 与实现逐段对齐。
详见 spec §发布流程。

### 发布后必做：issue 闭环（不是可选步骤）

「发布完成」= 产物上线 **且** 对应 issue 已回复并关闭 **且** 贡献者已登记。缺任何一项都不算完成：

1. **发布前**先列 open issue / PR（`gh issue list -R log-li/dsh-automode --state open`），确认本次改动对应哪一条；
   对应 issue 的验收要点要能在 spec 的 E2E 证据表里找到落点。
2. **回复**：在 issue 里回一份「确认成立 / 你验到的三条根因逐条核实 / 修了什么 / 证据 / 仍未覆盖的边界」，
   用报告者的语言（通常是英文），**明确写出版本号**。
3. **关闭**：`gh issue close <n> --reason completed`；或者最后一个 commit / tag 说明里写 `Fixes #<n>`（推默认分支即自动关闭）——
   **只写 `Refs #<n>` 不会关闭**（v0.18.0 就是这样漏掉的）。
4. **贡献者**：bug 报告 / 根因分析 / PR 署名列进 README 中英两张 Contributors 表；CHANGELOG 的 Thanks 可点名。
5. 宿主侧根因（不是本插件能修的）要在 issue 里说明归属，别让报告者以为是自己的配置问题。
