# 已登记的负载型 flake 与判别规则

> 本文是 Orca 已登记 flake 的**唯一清单**（2026-10-13 会话 `808feb6a` 起；此前散在 `handoff.md` §三，那一节已删，原文在 git 历史）。
> 活文档，允许就地改／删（Rule 13 三条件同 `handoff.md` 头部）。**不写当前哈希**；历史观测锚点照原样保留。

> 2026-11-17 晚（测试精简，人裁「测试精简点头同意」）改名与去向：`handoffE2E` 拆成 `handoffE2E`（H1、H2）／`handoffE2EResume`（H3、H5、H6）／`handoffE2ERecovery`（R-H、G、H-lost 等），G 的额外宽限改为注入 5 s、不再等 60 s 实时窗；`agentSelectionE2E` C3、D1 只在发版门跑；`agentUpdatePaired` 已删（从没被任何脚本跑过）；`startForm` 的超限用例改为注入上限 10、写 11 个文件（不再写 20,001 个），下面关于它的 ECONNRESET／超时记录是改前的历史。快速档（`npm test`）还会推迟 ≥30 s 与真 ccloop 的文件，它们只在 `npm run test:wide` 里出现。

## 判别规则（**先读这条**）

1. 看到全量里红了一条：先问「是不是下面登记过的那条、而且是**同一种失败**（多为 `Test timed out in 5000ms` 或 `until` 等待超时）」。
   断言失败、不同错误、新出现的稳定红**一律不豁免**。
2. 是 ⇒ **单文件重跑**（`./node_modules/.bin/vitest run <file>`，重定向到文件再整份读回），**同时记 `uptime`**。
3. **等负载降下来再判**：`driverRecovery` 那条在负载约 37 时单文件也能连红 3 次 ⇒ 一次单跑红不说明是回归，一次单跑绿也不够——
   负载降到个位数后单文件连跑三次，3/3 绿 ⇒ **不是回归**；仍红 ⇒ 当回归查。
4. 登记**不等于**全量绿：照实报 failures／skips，写明哪几条是登记过的 flake、单跑结果和负载。不因登记就提高**单条**测试的超时。
   ⚠️ 例外（人 2026-10-17 授权，会话 `4de777f4`）：根 `vitest.config.ts` 的默认 `testTimeout` 由 5 s 提到 20 s——下表的 5 s 超时形状因此应当消失；之后再见到同名超时，按回归查，不再按负载豁免。`taskResultPaired`×2 的环境红同一会话已改写（任何当前 ccloop build 都按「配对」跑），不再是固定红。
5. 新见到一条没登记的超时：完整输出、观测提交、`uptime`、单跑结果写进下表，再引用。
6. 机械判定：缝 B 那一轮的判定器（全套 json ⇒ smoke 全过、失败 ⊆ 已知名单、0 pending）代码全文在
   `docs/superpowers/plans/2026-09-24-g1-seam-b-target-version.md` 的 Task 4 Step 1，可直接抄；ccloop 的 `scripts/check-known-reds.mjs` 已于 2026-12-26 退役，那边没有允许红的名单。**名单本身会过期，引用前确认是哪一轮测的。**

## Orca 侧

| 文件 › 测试 | 现象 | 登记（会话／日期）与观测 |
|---|---|---|
| `tests/panel/controlShutdown.test.ts` › a real SIGTERM to a real panel › makes it exit cleanly, having written one shutdown row for its epoch | `expected 143 to be +0`（`:126`） | `ae4061a5` 2026-09-24：`verify:chain` 第二段全量红一次，单文件 5/5（6/6）绿；`f8281a60` 2026-09-27、`9d95e6c8` 2026-10-03、`08011394` 2026-10-04 全量里再见，单跑 3/3 绿。根因未查；未验证的推测：判据连发两次 SIGTERM，第二次经 tsx 转发晚于 `src/panel/server.ts` 在 `closed` 后摘处理器，内层 node 按默认处置死、tsx 转成 143（已排除「信号先于处理器安装」） |
| `tests/control/driverRequirementSplit.test.ts` › fails the third consecutive invalid draft as split-validation-exhausted, and a schema-invalid one as split-output-invalid | 5 s 超时 | `7fe6d61b` 2026-10-02：三次全量都红（负载 8–13），单文件 3/3 绿；走 fake port 不经 ccloop，单跑约 1.9 s（负载 19）。`08b1007d`、`08011394`、`6cc0c1e9` 全量里再见 |
| `tests/control/agentSelectionE2E.test.ts` › C3 "under fake claude, three parallel runs stopped mid-execute all continue…" | `timed out waiting for three continuations to land`（`until` 超时，不是断言） | `08011394` 2026-10-04：`verify:chain` 第二次全量红一次（5 分钟负载 13–15），同树第一次全量绿，负载约 6 单文件 3/3 绿 |
| `tests/chain/gateCheck.test.ts` › K13 | 5 s 超时 | `5b01dbd9` 2026-09-27：全量里红，单跑 3/3 绿；`9d95e6c8`、`08b1007d` 再见 |
| `tests/chain/gateCheck.test.ts` › K12 | 5 s 超时 | agent 选择一轮（2026-09-26／27）全量红一次，单跑绿 |
| `tests/control/driverRecovery.test.ts` › drives a retried run on from where it was blocked, to settled | 5 s 超时 | `e5f56bfe` 2026-09-25 登记；`1d7d9aa0` 2026-09-30 在负载 43 时红一次，单文件 3/3 绿；**反例：负载约 37 时单文件也能连红 3 次** |
| `tests/control/driverLanding.test.ts` › X1: lands while the person has orca/<group> checked out, leaving their files and index alone | 5 s 超时 | `1d7d9aa0` 2026-09-30：1 分钟负载 43／48，单文件 3/3 绿 |
| `tests/control/driverLanding.test.ts` › D，另有两条（`e5f56bfe` 登记；精确名字见 `.superpowers/sdd/2026-09-25-handoff-delivery/progress.md`，本文压缩前也未记名） | 5 s 超时 | `2f65a729` 2026-09-29 D 红一次；`e5f56bfe` 2026-09-25 登记两条 |
| `tests/control/driverProgress.test.ts` › R2: books exactly the usage of a collect without progress, and nothing twice | 5 s 超时 | `2f65a729` 2026-09-29：5 分钟负载 10.6，单文件 3/3 绿 |
| `tests/control/handoffE2E.test.ts` › G | 依赖 30 s 实时窗 | `e5f56bfe` 2026-09-25 |
| `tests/control/executionDriverE2E.test.ts` › R1 子场景 | 重负载（两份 clone 并跑变异）下 5/9 | `905e41ce` 2026-09-25：无负载单跑 3/3 绿 |
| `tests/control/ccloopPort.test.ts` | 5 s 超时 | `e604b1ba` 2026-10-01：全量红一次，单文件 3/3 绿 |
| `tests/control/retryTask.test.ts` › refuses a run blocked for any other reason: a succeeded run out of bounds, a transient failure, another step | 5 s 超时 | issue-fixes F2（人 2026-10-09 点名同意登记）：观测提交 `11027ab`（历史），隔离 clone 负载约 10；负载 5–6 单跑 3/3 绿。证据 `.superpowers/sdd/2026-10-08-issue-fixes/progress.md` Task F2 |
| `tests/control/retryTask.test.ts` › refuses a stopped group with stop-mode-conflict and a clarifying group with group-state-invalid | 同上 | 同上 |
| `tests/control/retryTask.test.ts` › refuses on either half of the stop guard alone: stopped without an intent, an intent without stopped | 同上 | 同上 |
| `tests/chain/gateCheck.test.ts` › K1 PreToolUse removed | 5 s 超时 | `6b7843ec` 2026-10-13 repin 分支根级全量（负载 12–17）红一次；单文件 3/3 绿（负载 6.9–8.2）。同一跑里 K12 也红（已登记） |
| `tests/control/schedulerBridge.test.ts` › runs a real conflicting graph through durable control: success | 30 s 超时 | `808feb6a` 2026-10-13 全量里见过（未逐名登记）；`6b7843ec` 同上全量再红，单文件 3/3 绿（负载 6.5–7.2） |
| `tests/control/settleUnknownUsage.test.ts` › D9 does not erase other frozen runs › keeps another run's unknown/open request blocker（silent=false 与 silent=true 两条） | 5 s 超时 | `6b7843ec` 同上全量红，单文件 3/3 绿（负载 5.3–7.9）。同一跑 `retryTask` 已登记的三条也红、单文件 3/3 绿 |
| `tests/control/requirementCommands.test.ts` › re-queues a failed draft as the next draft with a fresh retry count (Task 8 carry) | 同上 | 同上 |
| `web/tests/controlCommandRecovery.test.tsx` › drops the id when the lookup returns the command's retained result | 超时 | `e5f56bfe` 2026-09-25：单跑 3/3 绿 |
| `web/tests/memoryLayout.test.tsx`（scroll timing 那条） | 并发 web 运行里时序红一次 | OMP 一轮 2026-10-12：单跑 2/2 绿，随后全量 990/990（`docs/handoff/2026-10-12-oh-my-pi-acceptance.md`） |
| `tests/control/integrationKeep.test.ts` › lands and settles through the driver with no integration child started, its body unchanged, and a quiet round after | 5 s 超时 | 会话 `1f3cceb2` 2026-10-14（UI 精修第二轮，分支 `ui/panel-taste`，负载 11–18）：根全量红，单文件 3/3 绿；同一跑 `driverRecovery`／`driverRequirementSplit`／`retryTask`／`settleUnknownUsage` 已登记各条也红、单文件各 3/3 绿 |
| `web/tests/{controlPollSettles,controlCommandRecovery,projectScopeRecovery,agentPreviewRefresh,projectSwitcher,groupRefusal}.test.tsx`（App 级，具体测试各次不同） | `--ws check` 全并行下超时 | 会话 `1f3cceb2` 2026-10-14：实施子代理在主工作树另一 agent 同时跑时见到 1–4 个文件红，单跑全绿；干净 clone 上 `--ws check` 124 文件／1073 条全过（观测提交：主题行 `test(web): pin each notice site's tone and the generic memory refusal`，早于该轮 Task 12） |

web 测试默认超时现为 15 s（`web/vite.config.ts`），上表 web 两条的历史观测早于或独立于此。

- **2026-10-13 会话 `7f37d261`（D 分支 `codex/unmetered-settlement`，与 ccloop 全量并跑，负载峰值 156）**：根级全量 48 红中 45 条超时、1 条 `tests/panel/security.test.ts` 进程 5 s 未退、2 条 `taskResultPaired`（环境红）。
  23 个红文件逐个单跑各 3/3 绿（负载 5–24，日志 `/private/tmp/rerun/`，会话结束即可删）：`chain/gateCheck`、`checkpoint/resume`、`control/{archivedWakePerformance,driverLanding,driverProgress,driverRecovery,driverRequirementSplit,retryTask,schedulerBridge,settleUnknownUsage,webMutations}`、
  `panel/{agentSelectionApi,auth,controlApi,controlOverview,controlOverviewApi,controlPollPerformance,controlSocketGate,correctApi,decisionsApi,integrationApi,metricsApi,security}`。
  ⚠️ 同一轮第一次全量里 `controlPollPerformance` 与 `webProtocol` 的红**不是** flake：是 D 自己引入的（`unmeteredRuns` 另查库、夹具缺字段），已修（提交 `fix(control): count unmetered runs from the view, …`）。
- **2026-10-14 会话 `b39a5527`（repin 分支 `codex/repin-ccloop-3069dbf`，观测提交＝主题行 `test(control): show the stop-mode refusal's diff instead of a TypeError`；`ORCA_CCLOOP_BIN`＝ccloop `3069dbf` 的 build clone）**：
  根级全量（负载 16–44）19 红：17 条超时（`gateCheck` K13、`archivedWakePerformance`、`driverLanding` 「leaves the branch alone when it moved between the merge and the swap…」、`driverRecovery`、`driverRequirementSplit`、`retryTask` stop guard、`schedulerBridge`、`settleUnknownUsage` D9 两条、`tokenPolicyStop`「a fresh retry preserves prior finite attempts and sessions under unlimited tokens」、`controlOverview`「keeps queued estimates out of human preparation…」、`controlRecoveryApi` 三条、`integrationApi`「refuses set-group-integration from an agent…」）＋ 2 条 `taskResultPaired` 环境红。
  同树第二次全量（负载约 20）只剩那 2 条环境红。红文件负载 5–18 下逐个单跑 3/3 绿（日志 `/private/tmp/og-b395/rerun/`，会话结束即可删）。
  ⚠️ **两条断言形状、未豁免的候选**（n＝1，都红在被测停止动作**之前**的前置状态上，像真 ccloop 下的时序竞争，未证成）：`agentSelectionE2E` C3 `expected [ 'b', 'd' ] to deeply equal [ 'a', 'b', 'd' ]`（`:292`，与上表 C3 的 `until` 超时**不是同一形状**）；
  `handoffE2E` H5 `expected [ 'collected', 'collected' ] to deeply equal [ 'collected', 'accepted' ]`（`:260`）。两文件各单跑 3/3 绿（6/6、12/12 执行，无跳过）。**再见就当新问题查。**
- **2026-10-14～15 会话 `02f047f6`（single-call 分支与反馈分支，再合成 `codex/round-20261014`；`ORCA_CCLOOP_BIN`＝ccloop 主题行 `fix(omp): keep a decoded single-call answer when its usage evidence write fails` 的 build clone）**：
  - 两轮门（single-call 分支、round 分支）各两次根级全量（负载 15–30）：第一次分别 18 红、12 红；超时都落在上表已登记的形状里（`gateCheck` K6／K12／K13、`driverReconcileN`、`driverRecovery`、`driverRequirementSplit`、`integrationKeep`、`retryTask`、`schedulerBridge`、`settleUnknownUsage`），**同树第二次全量都只剩 2 条 `taskResultPaired` 环境红**。`gateCheck` K6「settings.json is not JSON」是新名字、同形状（5 s 超时，第二次全量绿）。
  - **新登记** `tests/scheduler/reconcile.test.ts` › names the files a reconciled commit still has conflict markers in：5 s 超时，`verify:scheduler` 201/202（负载 13）；未单跑，之后 round 分支（同样的改动）`verify:scheduler` 0 红。
  - **新登记的 web 条**（实施子代理 `--ws check` 与别的会话并跑时见到，各单跑 3/3 绿）：`web/tests/reviewApp.test.tsx` › records one review for a second 'a'…（**基线上也红**）、`controlCommandRecovery` › drops the id…（上表已有）、`loopPlanDraft` › keeps the draft through a refusal…、`projectSwitcher` › C: the Requirements, Chains and Memory selects…、`loopSuggestionDraft.test.tsx` 第 99 行那条（行号为当时观测）。

**`026d10e3`（2026-10-15）**：`feat/error-codes-start-guard` 终门的首次全量（负载约 11–15，同机另有会话）红 24 条，全是超时形状——`settleUnknownUsage` ×15、`retryTask` ×2、`archivedWakePerformance`、`driverReconcileN`（`the driver did not reach the expected state before the deadline`）、`driverRecovery`、`driverRequirementSplit`、`integrationKeep` 各 1，另 `verify:control` 段 `settleUnknownUsage`「keeps another run's unknown/open request blocker (silent=false)」1 条；同一棵树第二次全量（`verify:chain` 段）全部通过；7 个文件负载 6.4–9.9 下单跑各 3/3 绿。repin 门（同会话）同形：8 超时，第二次全量消失。`profiledService` 在 B2 普查里超时一次、单跑 3/3（新候选，未入表）。

**`ec9ce319`（2026-10-15 晚）**：repin `71053e3` 那一笔的门（clone，负载 11–17）：全量 16 红＝14 条 5 s／30 s 超时（`gateCheck`、`driverRecovery`、`integrationKeep`、`retryTask`、`schedulerBridge`、`settleUnknownUsage`）＋`taskResultPaired`×2；`verify:control` 多 1 条 `settleUnknownUsage` 超时。六个文件同 env 各单跑 3/3 绿（负载 5–34）。⚠️ 全新 clone 先跑测试再 web build 会多出约 50 条 `panel-dist-missing`——不是 flake，是门脚本顺序错。

**`a852f96a`（2026-10-15～16，分支 `codex/every-agent-chain`；明细在 `.superpowers/sdd/2026-10-15-every-agent-requirement-chain/` 的 `task-16-gate-report.md`、`task-10-report.md`、`task-12-report.md`）**：
- Task 16 门（clone，观测提交＝主题行 `fix(web): number model-list reads, skip a background read in flight, keep a read list on screen`，`ORCA_CCLOOP_BIN`＝本轮 ccloop 分支的 build，负载 8–32、同机有别的会话）：根级全量 14 红＝12 条超时／截止（`gateCheck` K13、`driverReconcileN`、`driverRecovery`、`integrationKeep`、`retryTask` ×4、`schedulerBridge` 30 s、`settleUnknownUsage` D9 ×3）＋`taskResultPaired`×2；`verify:control` 多 1 条 `settleUnknownUsage`「…(silent=false)」；7 个文件同 env 单跑各 3/3 绿（负载 6–18）。
- Task 10 扫描（负载 116–164，与 ccloop 门、付费跑并跑）：77 条 `Test timed out`＋`driverReconcileN` teardown `ENOTEMPTY`＋`handoffE2E` H2 `expected 1 to be +0`（`:219`，stop 之前先落地了：实时窗口被负载挤掉）；25 个文件各单跑 3/3 绿。⚠️ `handoffE2E` H2 是**断言形状**，n＝1 候选，未豁免。
- Task 12 根级全量：5 条 5 s 超时（`driverRequirementSplit`、`retryTask` ×2、`settleUnknownUsage` ×2），所在文件单跑绿。
- web：`--ws check` 与 ccloop 门并跑时两次红在不同的 `findByRole` 超时（先 2 条，再 5 条：`requirementsApp`、`taskLabelsDraft`、`taskLabelsDraftBase`）；`vitest --maxWorkers=2` 1137/1137 RC 0。**没在默认 workers 下单跑** ⇒ 按形状判负载，未证成。

**`4de777f4`（2026-10-16 晚，repin 门；clone 观测提交＝主题行 `chore(deps): repin ccloop to 02cbacc for the every-agent requirement chain`，`ORCA_CCLOOP_BIN`＝ccloop `02cbacc` 的 build，负载 5.7→28）**：根级全量 14 红＝12 条 5 s 超时（`archivedWakePerformance`、`driverLanding` ×2、`driverRecovery`、`driverRequirementSplit` ×2、`driverRoundIsolation`「names a run whose failure it could not record…」、`integrationKeep`、`retryTask` ×2、`settleUnknownUsage` ×2）＋`taskResultPaired`×2；`verify:chain` 第二次全量与 `verify:control`（fake-only 表）**都只剩 paired×2**；9 个文件各单跑 3/3 绿（负载 10–18）。`driverRoundIsolation` 是**新名字、同形状**（5 s 超时）。`--ws check` 本次默认 workers 下 RC 0。

**`d0843ec0`（2026-10-17，分支 `codex/round-20261017` tip 上终审修复之后的门；clone 观测提交＝主题行 `docs(handoff): hand off at T2 with the paid acceptance and the post-fix gate next`，`ORCA_CCLOOP_BIN`＝ccloop `02cbacc` 的 build，负载 7→42）**：根级全量 3958＝3922 过／36 跳过／**0 红**（20 s 默认 `testTimeout` 之后第一次全量零超时）；`verify:control`、`verify:chain` 也都 0 红。唯一的红在 `--ws check`（1140/1141，负载 23）：`web/tests/taskLabelsDraftBase.test.tsx` › keeps the draft's base after a poll read someone else's v1…，`findByRole("button", /^g · running/)` 找不到（2291 ms）——与上面 `a852f96a` 条同名同形；**这次在默认 workers 下单跑了** 3/3 绿（负载 12–13）⇒ 判负载。

**`3d229487`（2026-10-20，undo-punctuation 分支 `npm test`，`ORCA_CCLOOP_BIN`＝ccloop `af4ad33` 的 build，负载 42–75、同时有五个子代理在跑测试）**：选中 361 个根文件，4 红：`archivedWakePerformance`「defers 100 archived groups…」20 s 超时、`driverReconcile`「blocks a reconciliation that leaves conflict markers…」`the driver did not reach the expected state before the deadline`（两条都是已登记形状）；`handoffE2E` **H2** `expected [ 8, 8, 4 ] to deeply equal [ 8, 8, 3 ]` 与 **H5** `expected 2 to be 1`（**断言形状**）。三个文件同 env 单跑三遍各 69/69（负载 42→29）。⚠️ H2 断言形状现 **n＝2**（前一次 `a852f96a` Task 10 `expected 1 to be +0`），H5 这个形状 n＝1：都是实时窗口被负载挤掉的可能，**再见就在 clone 里按 `systematic-debugging` 查**。同一棵树合入 main 后的 `npm test`（529 文件）0 红。
  ↳ **H5 已查清（2026-12-09 第八轮，会话 `20e64d09`）**：harness 时间窗，不是产品；已修，见下「已修、不再豁免的」。

**`308b874c`（2026-10-20／21，多个实施席并行跑测试，负载最高 78）**：① `schedulerBridge`「runs a real conflicting graph through durable control: success」30 s 超时（已登记形状，见上表）——controller 在 main 上用 pin `86f6123` 的 build 单跑 8 过 1 红（负载 78），**无负载复跑未做**。② `handoffE2E` **H2** 第三次出现、**新形态**：`fatal: failed to read .git/worktrees/attempt-1/commondir`（测试自己的临时仓 `git worktree add` 时的 git 报错，不是断言）；同 env 单跑三遍 12/12（负载 8–16），日志在会话 `308b874c` scratchpad `est-h2-{1,2,3}.log`。⚠️ H2 现 **n＝3、两种形态**——按上条约定，下次一红就在 clone 里按 `systematic-debugging` 查，不再只登记。

### 已修、不再豁免的（再红就当新问题查）

- **`fatal: failed to read …/worktrees/<名>/commondir`（`handoffE2E*`、`executionDriverE2E` 等多处登记过）—— 已查清（2026-12-23，会话 `e9fcad69`；修复主题行 `fix(git): a worktree command that meets one being created asks again`）**：是产品竞态，不是负载。`git worktree` 的每个子命令都先读仓库里所有工作树的管理文件，撞上别的进程正在新建的那个就直接退出（此时还没改任何东西），真实 run 会因此停住等人。现在 `gitExec.ts` 只对这一种报错短暂重试。

- **`handoffE2EResume` H5 `expected 2 to be 1` —— 已查清（2026-12-09 第八轮，会话 `20e64d09`；修复主题行 `test(control): hold b 60 s in H5 so the stop reaches it mid-execute, and name a lost premise (#644 round eight)`，在分支 `fix/644-r8-h5` 上做、已合入 main）**：根因是 harness 时间窗，和上面 H2／C3 同一类。b 的 execute 只 hold 20 s，负载高时 stop 到达 b 之前 hold 已经用完。本轮之前的树（历史锚点 `b7bf4100`）同样会红：三份并发跑时 1/3 红。修法：`LANDING_STOP_HOLD_MS` 改为 60 s，并加前提检查，再用完会报 premise lost。证据在 `/private/tmp/claude-501/s/957305457100/scratchpad/h5/`（会话 scratchpad，清理前要留就拷走）。

- **`handoffE2E` H2／`agentSelectionE2E` C3 —— 已查清（会话 `9ec98639`，2026-10-21，修复主题行 `test(control): hold parallel predecessors 30 s so one stop reaches all three mid-execute, and name a lost premise`）**：根因是 harness 时间窗，不是产品。driver 逐个派发三个 run、逐个投递 handoff 请求；实测（负载 20–30）首个进 execute 到最后一个 3.2–5.5 s、最后一次投递再晚 0.6–1.0 s，原 8 s execute 只剩 1.6–3.8 s；负载再高就用完 ⇒ 首个 predecessor 跑完 execute、进 verify／落地（spec §3「stop 前已完成」），产生 `expected 1 to be +0`、`[8,8,4]`、「three requests to settle recoverable」超时三种形态。clone 里用 `wrapPort` 推迟第三次 accept 9 s 可确定复现。修法：hold 改 `PARALLEL_STOP_HOLD_MS`＝30 s，并加 `parallelStopPremise`——再用完会报「premise lost: …」。`commondir` 那一形态（n＝1）不属此机制，未复现，仍登记。

- `tests/control/driverSettle.test.ts` 真 git 场景：全量＋并发下撞 5 s，已给 30 s。再红要查。
- `tests/control/estimateE2E.test.ts` › E2：曾以 `SyntaxError: Unexpected end of JSON input` 红（夹具读到 fake 已建未写的日志），已由
  `test(fixture): read a fake CLI log created but not yet written as no lines` 修（`logLines` 跳过空行，判据 `ccloopWorldLogLines.test.ts` 对旧读法见红）。
  机制是读码得出、撕裂读本身没复现过 ⇒ **若再红，说明还有别的原因（例如半行），要重新查**。

### 环境依赖的红（不是 flake，换对环境就绿；不要登记成 flake）

- 没 `npm run build --workspace web` 就跑 `tests/panel` ⇒ `panel-dist-missing`。
- `ORCA_AGENTS_TABLE` 的 fake codex 不是 `integration` 模式，或用了真实 agent 表 ⇒ `tests/control/ccloopProtocol.integration.test.ts` 红。
- `taskResultPaired` 两条硬编码旧配对二进制路径；用本地 ccloop 构建（如 OMP 分支）跑会红（2026-10-12～13 观测）。⚠️ 更正（会话 `026d10e3`，2026-10-15 现测）：**不设 `ORCA_CCLOOP_BIN` 也红**（`expected [...] to include undefined`）——它只在变量恰好等于那两条 `/private/tmp/…` 路径之一时才绿，任何正常的门里都是固定红。
- 不设 `ORCA_CCLOOP_BIN` 跑根级全量或 `verify:scheduler` ⇒ `tests/scheduler/**` 与 `schedulerBridge` 约 39–43 条红（`ccloop bin not found at …/Orca-wt/ccloop/dist/cli.js (from the sibling-directory default)`）；要指一份 ccloop build clone。
- `tests/control/ompSkillsE2E.test.ts` 以 `ZodError … payload.selectionsHash … received null` 红：会话 `1f3cceb2` 2026-10-14 用 `ORCA_CCLOOP_BIN` 指向本机 ccloop 构建时，分支与 main 基线上都 3/3 红 ⇒ 真 ccloop 版本与夹具不配套，不是 flake，也不是 UI 改动造成。
- `ORCA_CCLOOP_BIN` 指姊妹仓工作树的 `dist`（不等于 pin）⇒ `ccloopModels`、`codexRequirementOpen`、`decisionsContract`、`ompSkillsE2E`、`webCcloopSmoke` 等真 ccloop 文件红；会话 `3d229487` 用 pin 那笔的 build 复核 5 文件 11/11 绿。**门一律用 pin 那笔的 clone build。**
- 普通沙箱下 `spawnSync ps EPERM`／`listen EPERM` 大面积红（2026-10-10、10-12）⇒ 用本机进程权限重跑。
- `TMPDIR` 太长（tsx socket 超 104 字节、`EADDRINUSE`）或是软链（git 报真实路径）⇒ 各约 7 条假红；用短真目录。
- `check-tmp-leak.mjs` 每次留 1 个只含空 `orca-ccmem-*`／`orca-test-control-*` 的 `orca-tmp-*`：`agentUpdatePaired` 用 `describe.skipIf` 在收集期整文件跳过（没设 `ORCA_TASK9_*` 时）⇒ 由提交 `test(control): skip the paired update criterion at run time …` 修（2026-10-14 `b39a5527`，在 repin 分支上，随它合进 main）。再见就找别的收集期整文件跳过。

> **2026-12-26（会话 `1eec4433`）**：`driverSettleLane`「the dependent starts while…」（写死 5 秒）和 `taskResultCollector`「core usage and terminal settle…」（写死 1.5 秒）的时限改成随负载放大；上文对这两条的登记到此为止。真面板写 `artifacts-size.json.tmp` 时，`relocateUserData` 的守卫会偶然报 `~/.orca` 变了，单跑即过。

## ccloop 侧（历史观测，供对照）

> **2026-12-26（会话 `1eec4433`）**：红名单 `check-known-reds` 退役，下文凡说「名单内／名单外」都是当时的事。查清并修了 5 处测试时限：`codexAdapter`「outer watchdog kills…」和它的 `beforeAll` 构建、`claudePhaseRunner`「waits for close before interrupting…」、`runLoop`「persists phase usage evidence…」、`runCodexPhase`「kills a TERM-ignoring process…」。改完在负载 43–61 下 18 份、每份 131 条全绿。

- **会话 `9ec98639`（2026-10-21，负载 10–80）**：ccloop 全量在高负载下当门不可靠——`savedResultRecovery.native`（`ENOTEMPTY`、marker 未出现）、`runCodexPhase`「`expected 'timeout' to be 'output-limit'`」、`ompPhase` 超时、`phasesCompleted` 5 s 超时，在**未改动的 main** 上交错对比同样红（如负载 42 时 `savedResultRecovery.native` 10/28）。`verifySavedResult`「r1 command interruption」不是负载，是真缺陷，已修（ccloop 主题行 `fix(recovery): a saved-result check's group answering kill() with EPERM is gone, not a failed check`）。

- 2026-10-13 会话 `808feb6a`，`codex/omp-agent-integration` 原生全量（1632/1639、1635/1639、1635/1639）里红过、单跑 3/3 绿（负载 10–33）的文件：
  `verifySavedResult`、`codexAdapter`、codex adapter、`cli parseArgs`、`savedResultRecovery.native`（dist 重建竞态）。
- 2026-10-13 会话 `7f37d261`，`codex/codex-rate-limit-backoff` 全量 1627/1669、35 红（与 Orca 全量并跑，负载峰值 205）：14 个红文件逐个单跑，12 个 3/3 绿；
  `ompUpdates`（下条那条）2/3；`verifySavedResult` › "r1 command interruption modified=true …" 2/3（一条匹配断言，不是超时；文件不含 codex 代码；之后 main 3/3、分支 3/3 绿）⇒ **n＝1、未证成的候选 flake，不归因 C**。
- 2026-10-14～15 会话 `02f047f6`（ccloop `codex/omp-single-call` 各 Task 与门；负载 10–116，与 Orca 门并跑）：
  `ompPhase` › "stopped phase" 组合命令下 2/2 红、**BASE clone 上同样红**、单跑 3/3 绿；Task 5 扫描 11 红在 5 个未改文件（`updates`、`phasesCompleted`、`runLoop.integration`、`verifySavedResult`、`savedResultRecovery.native`），各单跑 3/3 绿——⚠️ 其中三种**不是超时**：`verifySavedResult` 值不符、`runLoop` ENOENT、`savedResultRecovery.native` ENOTEMPTY；
  门：`savedResultRecovery.native` ×2 30 s 超时（单跑 3/3，负载 80／20／10）；`verify:control` 里 `runCodexPhase` › "kills a TERM-ignoring process before returning abort" **断言形状** `expected 'io-error' to be 'aborted'`（241 ms，单跑 3/3 绿，分支不碰 `src/runtime/codex`）⇒ n＝1 候选，未豁免。
  分支头门（2026-10-15，负载 15–27）：`phasesCompleted`「writes one count per phase…」5 s 超时、`extractFinalObject` 3 s 性能阈值 ×2（plan／execute）、两条断言形状 n＝1 候选（`phaseTimeoutUsage` codex 得 `codex-io-error` 而非 `codex-timeout`；`skillsController`「preserves plan skill cleanup failure across handoff-abort」`fixture marker missing`），4 个文件单跑各 3/3 绿（负载 13–24）。
  ⚠️ `tests/cli/cli.test.ts` › "returns 0 for the example contract run" 在**主仓 ccloop 的工作树**里 3/3 红是**环境**不是 flake：attempt 的 `git commit` 跑了主仓 `.git/hooks/post-commit`（Qoder，每次约 2 s），clone 里不慢（`.superpowers/sdd/2026-10-14-omp-single-call/debug-cli-slowdown.md`）⇒ **ccloop 门在 `clone --local` 里跑**。
- 2026-10-15～16 会话 `a852f96a`（ccloop `codex/every-agent-chain`，门 run 1–4 都在 clone 里；明细在 Orca 台账目录 `.superpowers/sdd/2026-10-15-every-agent-requirement-chain/` 的 `task-9-gate3-report.md`、`task-9-gate4-report.md` 与台账行）：
  - run 2、run 3 都红、每次单跑 3/3：`verifySavedResult`「r1 command interruption modified=true…」、`codexAdapter`「outer watchdog kills a previously observed TERM-ignoring detached Codex」（1500 ms 计时）⇒ **提议进 `check-known-reds.mjs`**。**人 2026-10-16 裁（会话 `4de777f4`）**：只有 `codexAdapter` 那条进名单（ccloop 分支 `codex/known-reds-outer-watchdog`，主题行 `test(roster): add the outer-watchdog load flake to the known reds (ERRATUM)`，待人合推）；`verifySavedResult` **不进**——断言形状、曾单跑 2/3、`modified=false` 同族也红过，疑为 saved-result 恢复的真竞态，进名单会把它放过去。
  - run 4（负载 7→19、5 分钟 28，与 Orca web 检查重叠）16 红，10 个文件单跑各 3/3（负载 11–21）：`ompUpdates`（3 条 5 s 超时）、`updates`（4 条 5 s 超时）、`accept` 与 `skillPluginDirAccept`（**断言形状** `expected 'unknown' to be 'accepted'`）、`worker`（**断言形状** `'exhausted'` 而非 `'succeeded'`）、`runLoop.integration`（ENOENT `attempts/1/plan.json`）、`taskResultOutcome`（5 s 超时）、`verifySavedResult`（r1 modified=false）、`extractFinalObject`（plan 8380 ms／execute 8262 ms，阈值 3000）、`claudePhaseRunner`（已在名单）。三个断言形状的是 n＝1 候选，未豁免。
  - **2026-10-20 会话 `3831d12f`**（ccloop `orca-dev/reported-decisions` 合入前的镜像目录跑：`tests/runtime tests/control tests/controller` 118 文件，1187 过／1 红，日志 Orca 会话 scratchpad `logs/ccloop-rd/mirror.json`）：`skillsController`「preserves plan skill cleanup failure across handoff-abort」又红，同形 `fixture marker missing … marker.closed`（5348 ms）、单跑 3/3 绿 ⇒ **这条断言形状候选现在 n＝2**，仍未进名单（下次再红先在 clone 里按 `systematic-debugging` 查 fixture marker 的写入时序）。
  - run 1（负载到 184，陈旧 tip）不计：7 红＋`verify:control` 32 红＋tmpleak 1 项，每个红文件单跑 3/3 绿（其中 2 个要等负载降到 12 再跑）。
  - 各 Task 实施期间见到、单跑绿：`updates`「replays… unreadable current table」5037 ms 超时（单跑 15/15）、`command`「validate」5005 ms（单跑 510 ms）、`ompPhase` ready-file 轮询 1000 ms＋afterEach 删目录后才写 `outcome.json` 的 ENOENT（`ompPhase.test.ts:156-168` 既有 teardown 竞态）、`agentsControl`「accepts a claim frozen before the CLI was upgraded」（单跑 2/2）、`runCodexPhase` TERM-ignoring（上表已有的 n＝1）。
- **2026-10-28 会话 `3cd8fb02`**（ccloop main 全量 2429 条，负载 39）：`ompPhase`「keeps a stopped phase's completed-message tokens diagnostic」1 s 轮询超时，单跑 21/21，phase 路径那轮未动 ⇒ 判负载，与上面 `02f047f6` 的「stopped phase」同一族（会话 `e236bbe4` 按 ccloop handoff 的建议登记在此；未进 `check-known-reds.mjs`，进名单要在 ccloop 仓另行决定）。
- `ompUpdates` › "preserves the unavailable reason…"：单跑 3.1–3.3 s，负载下超时一次；**未改写**（不在人的授权内），改写要人点名。
- 2026-10-12 OMP 一轮：一条 5 s 更新判据全量与整文件都超时、单例 4.3 s 过；四条 saved-result worker 全量里未及时封口、整文件 28/28。
- 更早：`codexWatchdog` 在负载 33 下红过（ccloop 人裁 139：负载下 1.5 s 太紧）；`runLoop.integration.test.ts` 里 19 条 `perAttemptTimeoutMs: 20` 的真 plan／verify 判据
  在重负载下可能红，特征 "… phase exceeded per-attempt timeout of 20ms"（agent 选择台账 §18）。

## 会话 `b37f7ce9`（2026-10-22）新见、尚未满足「个位数负载 3/3」的形状（n 很小，**下次红先对照，不豁免**）

> 本会话多 agent 并行，负载长期 10–200，没有一次降到个位数；以下每条都是「全量里红、单文件重跑绿」，判负载只是暂定。出处：会话台账同名行（`.superpowers/sdd/2026-10-22-session-b37f7ce9/progress.md`）。

| 仓 › 文件 › 现象 | 观测 |
|---|---|
| Orca › `tests/panel/panelSocketE2e.test.ts` | 检查分支全量（负载 95–200）红；单跑 3/3 绿（负载 18–40） |
| Orca › `tests/control/debugRepro.test.ts` | 同上 |
| Orca › `tests/control/taskResultCollector.test.ts` › 「flushes owned queued results…」 | `control-peer-timeout`／`:282` 断言形状；多次全量红，单跑绿（负载 24–40） |
| Orca › `tests/control/tokenPolicyRuntime.test.ts` | 检查分支全量红；单跑 3/3 绿 |
| Orca › web `tests/followupApp.test.tsx` | 同上，单跑 4/4 |
| Orca › web `tests/reviewApp.test.tsx` | 流程分支全量红 2 条（负载约 37）；单跑 15/15、3/3 |
| Orca › `tests/control/executionDriverE2E.test.ts` › E2/W1 | `fatal: failed to read .git/worktrees/attempt-1/commondir`（已登记的 commondir 形状、新文件）；单跑 10/10（负载 33） |
| Orca › `tests/control/criteriaBaseRun.test.ts` › 「a restart while the re-run is in flight…」 | `index.lock`；单跑 3×10/10（负载 29.8） |
| Orca › `tests/control/agentSelectionE2E.test.ts`、`driverReconcile*`、`schedulerBridge`、`driverSettle`、`handoffE2E` | 已登记形状在本会话多次再见，单跑全绿 |
| ccloop › `tests/runtime/codex/abortedUsage.test.ts` | 断言形状「expected null to be a CodexPhaseAborted」，n＝1；单跑 3/3 绿 |
| ccloop › `phasesCompleted`、`savedResultRecovery.native` | 在未改动的 main 上同样红（负载 37–66）；负载约 13 时两边各 3/3 绿 |

## 会话 `0e13a9b7`（2026-10-23）新见形状（同样未满足「个位数负载 3/3」，**下次红先对照，不豁免**）

> 出处：`.superpowers/sdd/2026-10-23-flow-phase1-gaps/progress.md` 同名行（flow-gaps 分支各任务的全量）。每条都是全量里红、改动不涉及该文件、单跑绿。

| 仓 › 文件 › 现象 | 观测 |
|---|---|
| Orca › `tests/control/taskResultCollector.test.ts` › 「caches only old command refusal…」 | `control-peer-timeout`（与上表同文件同形状，另一条用例）；全量负载约 24–32 时红，单跑 30/30 |
| Orca › web `tests/settingsScopes.test.tsx` › 「default saves preserve…」 | 一次读取里多出一行「decisions could not be read (route-not-found)」；与变异跑同机时红，单跑 12/12 |
| Orca › web `tests/controlCommandRecovery.test.tsx` › 「parks a missing group once…」 | 断言形状（不是超时），n＝1；单跑 3/3，同提交第二次全量绿 |

## 会话 `ffec7b28`（2026-10-24）新见形状（未满足「个位数负载 3/3」，**下次红先对照，不豁免**）

> 出处：`.superpowers/sdd/2026-10-24-session-ffec7b28/progress.md`（R2 server／web、repin 三条分支的全量；三条分支互不相干却红同一组文件）。

| 仓 › 文件 › 现象 | 观测 |
|---|---|
| Orca › `tests/flow/startForm.test.ts` › 「answers the templates and a folder's images…」 | `fetch failed`／ECONNRESET 或约 14 s 超时；全量负载 28–80 时红（R2 server、R2 web、repin 三条分支都见过）；分支单跑 3/3（负载 8–16），未改动 main 单跑绿 |
| Orca › `driverReconcileN`、`handoffE2E`、`schedulerBridge`、`taskResultPaired`、`criteriaBaseRun`、`driverReconcileDecisions` | 22–113 s 超时，全量负载约 50–80 时红；R2 web 分支单跑全绿，未改动 main 同 6 文件单跑 48/48（负载 10–17） |
| Orca › `tests/control/criteriaBaseRun.test.ts` › 「a restart while the re-run is in flight restores the workspace and runs it again」 | 断言形状（不是超时）：`index.lock File exists`（上一驱动仍在写）；dir-requirements 全量（负载约 60–66）红一次，同 env 单跑 3/3（负载 11–12）、未改动 main 单跑 1/1 绿 |
| Orca › 全量里一批文件级失败「~/.orca write guard」 | 测试期间**真面板**往 `~/.orca/panel/logs/panel.err.log` 追加（9453 → 10764 B），不是测试写的；那 13 个文件单跑全绿。全量跑时面板在线就会撞上 |
| ccloop › `tests/runtime/taskResults` 「pages at most 64…」、`ompUpdates`、`savedResultRecovery.native`、`skillsController` 等 | 负载 49–102 时红；单跑绿或未改动 `f4de340` 同形；明细在 `/private/tmp/orca-ffec7b28/lt/flake-table.txt` 与 ccloop 分支报告 |
| Orca › `tests/control/schedulerBridge.test.ts` › 「runs a real conflicting graph through durable control: success」 | 30 s 超时；`feat/scheduled` rebase 前全量（负载 44.9）红一次，同 env 单跑 9/9（该用例 8.8 s）；形状与上表 `schedulerBridge` 行相同 |
| Orca › `web/tests/reviewApp.test.tsx` › 「records an Agree with 'a', moves with 'j', and ignores both outside Decisions」 | `posts("/api/reviews")` 为 0（期望 1）；本会话第一轮全量红一次（负载高），分支与未改动 main 单跑均绿（分支 3/3、main 2/2）；`ControlPanel.tsx` 的本分支 diff 不涉及 Decisions 键盘逻辑 |
| Orca › `tests/flow/childToolRulesReal.test.ts` › 「a landed step's tool-rule report (T18 acceptance finding）」 | `timed out waiting for the run to complete`；O5 全量（6266 tests）红一次，同 env 两文件单跑绿（该用例 10.7 s，`until` 的截止时间对全量负载敏感） |
| Orca › `tests/control/taskResultCollector.test.ts` › 「core usage and terminal settle independently during a blocked optional RPC」 | **断言形状**（不是超时）：`expected 'metadata-gated' to be 'core-progress'`（`:197`）。用例用 `node:timers/promises` 的 1500 ms **实时**竞速（fake timers 只接管全局 `setTimeout`），全量负载 30.9／46.7／51.4 时红；同 env 单跑 3/3（30/30，负载 19–31）。观测树为 H7 O6 未提交工作树，O6 的 `executionDriver` 改动只在 multi 分支，单仓路径不变 ⇒ 判负载，但断言形状**未豁免**，下次再见先按 `systematic-debugging` 查 |

**`a98b77d2`（2026-10-26／27，panel small-gaps 门；Node 22.13.1；负载 19–25）**：最终门根 578 文件 1 红（`startForm` ECONNRESET）、web 159 文件 1 红（`memoryLayout` scroll 时序），都是上表已登记的同形状；单文件各连跑 3 次 3/3 绿（负载 14–17）。同门前几轮还红过三条，都不是负载：`web/tests/schedules.test.tsx` 的导入用例**单跑必红**（jsdom 的 `File.arrayBuffer()` 给另一个 realm 的 `ArrayBuffer`，Node 的 `SubtleCrypto` brand check 拒收；`sha256Hex` 改喂本 realm 视图后 39/39）；`tests/service/command.test.ts` 的 skill 字面量停在 75f17f14 之前（skill 已把 `status|logs` 并入同一句，改断言）；`projectSwitcher` C（上表已登记的时序）在 Requirements 表单挂载前就读 select，初始断言改为 `waitFor`。

## 会话 `a9f9d6de`（2026-10-28／29，测试者反馈轮；七条 UI 线并跑、门串行、负载约 20–30）新见形状（**下次红先对照，不豁免**）

| 文件 › 测试 | 现象与观测 |
|---|---|
| Orca › `tests/control/correctionCoarseDebug.test.ts` | **挂住**（不是超时）：两次门里 worker 卡在一个 `git hash-object -w` 子进程上 22–35 分钟、0% CPU，占着门锁；杀掉该 git 子进程后门继续（报 1 error）。单跑 3/3 绿、各约 19 s。根因未查。再见时：先 `ps` 找 `git hash-object`，杀的只能是本会话起的那个。**第三次（会话 `65b4d067`，2026-10-30，Radix 合入前的 `npm test`，Node 22.13.1）**：挂了约 7 h（02:56→09:58，worker 子进程 `git … hash-object -w --stdin`，cwd 在 `orca-control-*/repo` 临时目录，stdin 是 unix socket，0% CPU），用例是「caps the diff at the inline limit and records the cut」（`commitAt` 喂 16,385 B）。找法：vitest 参数里的文件对照已报告的文件（684 里只有它没报告）。杀掉后单跑 3/3 绿（约 18.5 s）。串行探针（同样的 `execFileSync`，16 KiB 输入 4×400 次、100 B 400 次，负载 9–20）全通过、最长 30 ms；第一次没有逐次日志的尝试 120 s 内没跑完，无法判断。⇒ 不是负载慢，是死锁（台账 `.superpowers/sdd/2026-10-30-session-65b4d067/progress.md`）。**已查清触发条件、已绕开（会话 `4ed8eb65`，2026-10-31，主题行 `test(control): the coarse-debug fixture stops feeding git a 16 KiB stdin …`）**：与 Orca 代码无关，裸脚本可复现（`execFileSync("git",["hash-object","-w","--stdin"],{input})`，8 个并行＋4 个 vitest 循环，负载约 17）。现场：git 阻塞在 `read(0)`，node 阻塞在 `SyncProcessRunner` 私有循环的 `kevent`，那条 socket 只有这两个进程握着。矩阵（hangs／calls）：Node 22.13.1＋git＋16 KiB **32／20401、46／10149**；同条件下 4 KiB 0／53364、100 B 0／29637、`cat` 代替 git 0／157166、**Node 24.13.0 0／52631**、stdin 走文件 0／53852、路径参数 0／53654、异步 `execFile`＋`stdin.end` 0／30681。`src/` 没有同步带 `input` 的调用。⚠️ 没查进 node／libuv 内部，不知道是哪一层丢了唤醒；其它测试里小输入的同形调用未改 |
| Orca › `tests/flow/startForm.test.ts` › 「answers the templates…」 | 上表那条，本轮更频繁：**基线分支单跑也 3/4 红**（负载约 25，`fetch failed`／ECONNRESET 或 hook 10 s 超时），负载降下来后的单跑 9/9 绿。不是本轮改动带来的 |
| Orca › `progressE2E`、`dispatchedRunMarkerE2E`（`checkpoint-usage-high-water`）、`multiDirCollect`（`control-peer-exit … Unexpected end of JSON input`）、`agentUpgradeE2E`（`timed out waiting for b to land`，负载 29.5） | 各在一次全量里红一次，其余门里绿；`progressE2E`、`agentUpgradeE2E` 单跑 3/3 绿，另两条未单跑 |
| ~~Orca › web `tests/controlCommandRecovery.test.tsx`~~ | **已修，不再是 flake**：三处在文字出现后立刻读 sessionStorage，与 App 的写入 effect 竞速；改为 `waitFor`（主题行 `test(web): the uncertain-command reads wait for App's storage effect…`）。上面几行旧登记里的这个文件以此为准 |

## 会话 `4ed8eb65`（2026-11-01，负载 16–43）再见的形状（**下次红先对照，不豁免**）

| 文件 › 测试 | 现象与观测 |
|---|---|
| Orca › `tests/control/criteriaBaseRun.test.ts` › 「a restart while the re-run is in flight…」 | 这次是 `expected { state: 'blocked', … } to deeply equal { state: 'landed', blocked: null }`（与上面 `index.lock` 同用例、不同断言文字）；单跑 3/3 绿（负载 5–6） |
| Orca › `tests/control/handoffE2E.test.ts` › H6 | `blocked: a=checkpoint-usage-high-water`（临时 HOME 的整套里一次，负载约 20）；最终门里绿，单跑 3/3 绿。同一原因串见 `dispatchedRunMarkerE2E`（`a9f9d6de` 行） |
| Orca › `tests/flow/startForm.test.ts` | 上表那条，负载 20–40 时再红；单跑 3/3 绿 |

### 会话 `af2ceee1`（2026-11-05，task-setup 三个门；观测提交 Part A `c7654444` 前后、Part C `94ef67be`）

| 测试 | 形状与判别 |
|---|---|
| Orca › `web/tests/flowBoard.test.tsx` › 「picks an image param from the folder's images and shows each param's effective default with its source」 | 新见：`Unable to find an element by: [data-testid="flow-start-default"]`；全量负载 22–30 时红一次，同提交单跑 3/3 绿（负载约 10–20，日志 scratch `logs/solo-fb-*.log`，会话结束即失） |
| Orca › `tests/control/criteriaBaseRun.test.ts` › 「a restart while that re-run is in flight recomputes its files with the setup commands」 | **不是负载**：本轮新判据，单跑 2/3 红（收到 `criteriaBase` null）；已改成等状态而非等时间（`test(control): the restart-during-re-run criterion waits on state, not time`），单跑 10/10 绿、变异仍红。以后再红按回归查 |
| Orca › `tests/flow/startForm.test.ts`、`tests/control/schedulerBridge.test.ts` 「…: success」 | 上表已登记的同形状（ECONNRESET／30 s 超时）；后者对 ccloop 5e10091 单跑 3/3 绿（负载约 6–16） |

### 会话 `e2ad4802`（2026-11-05，Part C／A4／friction／failover 四个门与 ccloop 门；负载约 13–35）

| 测试 | 形状与判别 |
|---|---|
| Orca › `tests/flow/startForm.test.ts` › 「answers the templates…」 | 上表那条：四个门里每个都红一次（14–30 s 超时）；每次同提交单跑 9/9 绿 |
| Orca › `tests/control/criteriaBaseRun.test.ts` › 「a restart while the re-run is in flight restores the workspace and runs it again」 | 上表已登记的 `index.lock File exists` 形状（failover 门第二轮，负载约 21–23）；同提交单跑 3/3 绿；同一分支前一轮门里是绿的 |
| Orca › `tests/control/ccloopProtocol.integration.test.ts` | **不是 flake，是环境**：`ORCA_AGENTS_TABLE` 指了真实 agent 表（本会话开头误用）；换 fake-codex `integration` 表后绿（上节「环境依赖的红」第二条） |
| ccloop › `runLoop` 「persists phase usage evidence…」 | 名单内（`check-known-reds` RC 0），ccloop 门 2494 条唯一红 |

### 会话 `3cfc2e73`（2026-11-05／06，十余个门、多个 agent 并行；负载 15–190）

> 本会话多数门是在多个 agent 同时跑测试时跑的（负载 50–190），红多是这个原因；每条都在栈顶与**未改动 main 的 clone** 上交替单跑对照过（台账 `.superpowers/sdd/2026-11-05-session-3cfc2e73/progress.md` 有逐次记录）。两次真回归也是这样抓出来的（见下「不是 flake」）。

| 测试 | 形状与判别 |
|---|---|
| Orca › `tests/flow/driftLock.test.ts` › D15「the snapshot waits…」「a pending copy-back and the snapshot…」 | **新登记**：5 s 超时；负载约 83 时在**未改动 main（606b2ebd）上单跑 2/2 也红**，负载约 28 时单跑绿 |
| Orca › `tests/control/archivedWakePerformance.test.ts` | 20 s 超时；只改 pin 的分支上也红，单跑 24/24 两边都绿 |
| Orca › `tests/control/driverReconcile*.test.ts`、`handoffE2E`、`schedulerBridge`、`reconcileFlowDecisions`、`chainsApi`、`gateCheck`、`correctionCoarseDebug`、`multiDirOverview`、`multiDirSites`、`panel/security` | `ENOTEMPTY`／deadline／hook 或 20 s 超时／面板未自退；负载 40–125 时红，负载 4–30 单跑两边全绿 |
| Orca › web 多个轮询类（`resultsApp`、`overviewDecisionNavigation`、`projectScope*`、`requirementsApp` 等 18 个文件） | 负载约 125 时 37 条红；负载 16 时 247/247 两边全绿 |
| ccloop › `updates`、`savedResultRecovery.native`、`phasesCompleted`、`skillsController`、`setupCommands`（time limit）、`extractFinalObject`（3 s perf）、`parseArgs` | 负载 50–116 时红；未改动 963b856 上同形状或更多；负载约 10 单跑分支 39/39 绿 |
| **不是 flake** › Orca 90 个文件加载失败（`TypeError … 'attempts'`）与 25 条 `multiDir*`（`multi-dir-precheck-failed`，`… reading '_parse'`） | 真回归：`webDispatch.ts`／`stopIntent.ts` 新加对 `groupEdges` 的静态 import 改变了控制模块 import 环的求值顺序。`git bisect` 定位，修在 `fix(control): the default allocations live in a leaf module…` 与 `fix(control): start and resume get the prerequisite reader from webService…`。**教训：控制模块（estimator→commands→fundedAllowance→budget→stopIntent→webDispatch→…）上不要新加静态 import，函数经 deps 传入；改完必跑按改动选测试的整套** |

### 会话 `86352010`（2026-11-06，八个门、五个实施 agent 并行；负载 10–150）

> 每条都在分支与**未改动 main 的 clone** 上交替单跑对照过（台账 `.superpowers/sdd/2026-11-06-session-86352010/progress.md`）。新见的环境假红一并记下。

| 测试 | 形状与判别 |
|---|---|
| Orca › worktree 里约 30 个面板测试文件（`controlMount`、`integrationApi`、`person`、`controlSocket*` 等）`panel-dist-missing` | **环境，不是 flake**：worktree 里没有 `web/dist`。`ln -s <主仓>/web/dist web/dist` 后 30/30 绿 |
| Orca › `tests/control/handoffE2E.test.ts`（`afterAll` hook 10 s 超时；H2 wait timed out；H5 `['collected','collected']`）、`multiDirLandingD`「swaps nothing…」(`'C'` vs `'D'`) | 负载 20–60 时红；单跑 18/18 绿 |
| Orca › `driverReconcile`／`driverReconcileN`（`ENOTEMPTY`、deadline）、`multiDirDue`、`schedulerBridge`（30 s）、`panel/chainsApi` C1（500）、`flow/startForm`（timeout／`fetch failed`／ECONNRESET）、`taskResultPaired`（revision） | 负载 28–150 时红；单跑两边全绿；`startForm` 在未改动 main 的 fresh clone 上也红过 |
| Orca › `tests/setup/relocateUserData.ts` 报真实 `~/.orca` 被写 | **不是测试写的**：是 7777 的 launchd 服务在跑时自己写 `control.sqlite`／日志；持有者 pid 可查（`lsof`） |
| Orca › `tests/setup/relocateUserData.ts` 的 afterAll `Hook timed out in 60000ms`（断言全绿、整文件报红） | **已修**（2026-12-21 会话 `e0f05c56`，`test(setup): the Rule 17 snapshot records built releases by their top-level entries`）：快照曾逐个遍历只读的 `panel/releases`（开发机约 10 万个文件，一次 2–3 s），负载高时超时；现在只记顶层条目（24–44 ms）。若再出现，先看 `~/.orca` 里是否又有别的大目录被逐个遍历 |
| ccloop › `savedResultRecovery.native`（`ENOTEMPTY`、worker did not seal、30 s）、`phasesCompleted`、`setupRunLoop` continuation、`endToEnd`、`ompPhase` grandchild、`cli`／`endToEnd`（main clone 软链依赖时两边都挂） | 负载 40–110；与未改动 main clone 交替单跑，两边同形 |
| Orca › `tests/control/criteriaBaseRun.test.ts`「a restart while the re-run is in flight restores the workspace and runs it again」(`blocked` vs `landed`) | **新形状 n＝1**：repin 门全量负载约 20 时红；新旧 ccloop pin 交替单跑 4/4 绿 |

### Codex 会话 2026-11-06（D1；基线 `c65fe9d5`，D1 未提交 diff）

D1 工作树跑 `npm test`，选中 552 个根测试文件：550 过、2 红；4,882 条过、32 条跳过。两条红都是上文已登记的形状。
用同一份 fake-codex `integration` 表、pin 的 ccloop clone build 和 scratch cache，按「D1 工作树 → 未改动
`c65fe9d5` clone」的顺序逐文件单跑：

| 文件／全量红的形状 | D1 工作树单跑 | 未改动 main clone 单跑 |
|---|---|---|
| `tests/flow/startForm.test.ts` — `fetch failed`, `ECONNRESET` | 9/9 | 9/9 |
| `tests/control/criteriaBaseRun.test.ts` — `index.lock`, `blocked` instead of `landed` | 18/18 | 18/18 |

全量日志在 `/private/tmp/orca-d1-kMINyw/affected.log`，四份单跑日志在同目录。对照支持负载敏感的判断，不能把
全量两条红算成通过，也没有证据表明它们由 D1 改动引起。

### Codex 会话 2026-11-06（D2 ccloop 生产端；基线 `c471b2e`）

ccloop 工作树跑 `vitest run --reporter=json --outputFile=/private/tmp/orca-d1-kMINyw/ccloop-full.json`：2,554 条过、2 条红；
`check-known-reds` RC 1（`runLoop` 在名单内，`ompPhase` 在名单外）。同一隔离 HOME/XDG/TMPDIR/cache、真实 `npm ci`
依赖下，按「改动工作树 → 未改动 `c471b2e` clone」逐条交替单跑：

| 全量红 | 改动工作树单跑 | 未改动 main clone 单跑 |
|---|---|---|
| `runLoop.integration`「persists phase usage evidence…」缺 `attempts/1/plan.json` | 1/1 | 1/1 |
| `ompPhase`「keeps a stopped phase's completed-message tokens diagnostic…」1 秒等待超时 | 1/1 | 1/1 |

全量日志、JSON 与四份单跑日志都在 `/private/tmp/orca-d1-kMINyw/`。后一条仍是名单外红；这里只记录对照证据，
不把 RC 1 宣称为过门，也不改红名单。

同代码／同隔离环境的第二次全量：2,555 条过、仅上表 `runLoop` 一条名单内红；`check-known-reds` RC 0，
`unexpected: 0`（`/private/tmp/orca-d1-kMINyw/ccloop-full2.json`）。第一轮的名单外红保留为现场证据。

### Codex 会话 2026-11-06（Orca #180／追加额度上限；基线含 D1 `4c287445`）

`npm test` 选中 635 个根测试文件：633 过、2 红；5,517 条过、32 条跳过。`agentWalk` 的红**不是负载**：
旧 main clone 单跑 1/1，修复 #180 后的工作树单跑必红（自动阶梯先接走失败任务）；其夹具改成真正需要人工
retry 的 `setup-failed` 后，工作树单跑 1/1。另一条 `startForm` 是已登记的 `ECONNRESET`，工作树与未改动
`c65fe9d5` clone 交替单跑各 9/9。全量与单跑日志在 `/private/tmp/orca-d1-kMINyw/`。全量原始 RC 1 不改写。

### Codex 会话 2026-11-07（D2 接收端；Orca 基线含 D1／#180／额度上限）

`npm test` 选中 637 个根测试文件：635 过、2 红；5,537 条过、32 条跳过。两条全量红分别为
`driverReconcileN`「lands all three…」的 deadline，以及 `schedulerBridge`「…success」30 秒超时。
用户在对照前告知另一个 agent 正重装三仓与 Node；对照时两棵树已各自 `npm ci`、不再依赖主仓
`node_modules` 软链，Node 现测 v22.13.1。按「D2 工作树 → 未改动 `c65fe9d5` clone」逐条单跑，四次都 1/1 绿。
全量日志 `/private/tmp/orca-d1-kMINyw/orca-evidence-affected.log`，四份单跑日志同目录。此证据支持已登记的
负载形状，不把原始全量 RC 1 改称通过；重装对全量跑时环境的影响无法从这份日志完全排除。

### Codex 会话 2026-11-07（D2 合同修订；Node 22.23.4 隔离重跑）

用私有 HOME/XDG/TMPDIR、fake-codex 表、pin 的 ccloop clone build、独立 `npm ci`，且无并行大门跑 `npm test`：
638 个文件中 637 过、1 红；5,547 条过、32 条跳过。唯一红是已登记的 `flow/startForm` `fetch failed`/
`ECONNRESET`；随后按「D2 工作树 → 未改动 `c65fe9d5` clone」交替单跑各 9/9。原始全量 RC 1 不改写；
日志 `/private/tmp/orca-d1-kMINyw/orca-path-task3-clean-affected.log` 与同目录 `{branch,main}-startform3.log`。
前一轮与外部重装测试并跑的全量曾有 26 个文件红（包括真实 `~/.orca` 快照守卫与 `git ENOENT`），
没有逐文件对照，**不登记为产品 flake**；原始日志仍保留在 `orca-path-task3-affected.log`。

### Codex 会话 2026-11-07（D2 最终 ccloop repin；Node 22.23.4）

隔离 HOME/XDG/TMPDIR、fake-codex 表、ccloop 远端提交的独立 clone build 下，`npm test` 根测试 740 文件：738 过、
2 红；6,944 条过、34 跳过；Web 182/182 文件、1,669 条全过。根测试原始 RC 1、日志
`/private/tmp/orca-d1-kMINyw/task7-full.log`。`criteriaBaseRun` 的 Git `index.lock` 时序红在 D2 分支与未改动
`c65fe9d5` main clone 上交替单跑各 2/2 绿，四份日志 `task7-criteria-{branch,main}{1,2}.log`；按既有锁时序
负载波动登记，**不把原始全套改称通过**。另一条是新增 `observedPathRetryE2E` 的测试错误：按随机 run ID 的
字典序取“第二条”，而实际后继已经结算；已改为按源 run ID 排除查找，修后单跑 1/1 绿
（`task7-e2e-fixed.log`）。它是判据错误，不登记为产品 flake。

### Codex 会话 2026-11-07（D2＋O19 最终 pin，Node 22.23.4）

最终 ccloop clone build、私有 HOME/XDG/TMPDIR 下的 `npm test`：根 740 文件中 739 过、1 红，6,945 条过、
35 跳过；Web 182/182 文件、1,669 条全过。唯一红是已登记的 `flow/startForm` `fetch failed`/
`ECONNRESET`，在分支与未改动 `c65fe9d5` main clone 上交替单跑各 2/2 绿；四份同环境日志是
`/private/tmp/orca-d1-kMINyw/o19-startform-{branch1,main1,branch2,main2-corrected}.log`。整套原始 RC 1
保持原样，`/private/tmp/orca-d1-kMINyw/o19-orca-final-full.log`；D2 的真实 ccloop 用例和 O19 的默认跳过
条件均按预期，O19 另用 `ORCA_SAVED_RESULT_VERIFY=1` 单跑通过（`o19-final-pin-e2e.log`）。

### 会话 `7e164691` 2026-11-12→13（测试者反馈 H 轮；负载 20–180，三席并行时常在 50 以上）

新见到、单跑能过的（各门日志在 `/private/tmp/orca-h1112/`，单跑日志同目录 `*rerun*`／`*-alone*`）：
`driverSettleLane`（5 s 超时放行定时器，负载 60 下单跑红一次、随后 5/5×2，未改 main 同样 5/5）、`handoffE2E`
（只有 `afterAll` 的 10 s hook 超时，12/12 条都过）、`skillsE2E`、`taskResultCollector`（`metadata-gated` 对
`core-progress` 的时序断言，新旧 pin 各 30/30）、`correctionCoarseDebug`、`driverPostMergeRecord`、`agentWalk`、
`driftLock`、`panel/security`、`chainsApi`。门在跑时人做 `orca auth login`／`orca project add` ⇒ Rule 17 守卫
（真 `~/.orca` 的 `person/token.json`、`projects.json` 变了）让一批文件整文件红——不是 flake，不是代码问题。
**不是 flake、已查清的**：`agentSelectionE2E` C3 在预算新模型下 3/6 红 ⇒ ccloop live-ceiling 轮询停止竞态（ccloop 已修，
Orca pin `26b3127`）；`handoffE2E` G 在 ccloop `d5a4bd2`＋旧 Orca 下稳定红 ⇒ 严格解析拒 `worker` 键（与 #273 Orca 半边同合）。

### 会话 `d467cbd2` 2026-11-13（测试者反馈 I 轮；负载 5–160，最多 5 席并行）

整轮门（`test-affected --base=<本轮起点>`，1047 文件）红的 8 个文件逐个单跑（`/private/tmp/orca-i1113/round-rerun/`）：
`panelSocketE2e`（C3 SIGTERM 删 socket）、`driftLock`（D15）、`panel/security`、`allowanceHeldSettlement`、
`driverSettleLane`、`schedulerBridge` 单跑全过；`startForm`（`fetch failed`／`ECONNRESET` 后 hook 10 s 超时）单跑仍红，
**与本轮起点的 clone 交替各三次同形**（基线 失败,失败,通过／main 失败,失败,通过；`/private/tmp/orca-i1113/ab-startform/`）
⇒ 负载。各席门里另见：`correctionCoarseDebug`、`schedulerBridge`（负载 80–140 超时，负载 22 下 19/19）、`chainsApi` C1
（500，单跑过）、`security`、`criteriaBaseRun`、`driverReconcileN`、`tokenPolicyRuntime`、`debugRepro`、`taskResultPaired`、
`multiDirOverview`、`controlOverviewApi`、`driverReconcile`、`handoffE2E`（单跑都过）。
ccloop：`tests/runtime/codex/stalledCauseAndFloor.test.ts`「throws the stall instead of answering null」（前提 `io-error`
对 `stalled`）在本轮之前的 `b43e29b` 上同样时过时红（`/private/tmp/orca-i1113/stalled-ab/`：a0901e4 过,过／2151aeb
过,红／b43e29b 红,过）⇒ 既有负载 flake，**不在 `check-known-reds` 名单**（进不进归人）。
**不是 flake、已查清的**：`savedResultRecovery.paired` 的 V10／exhausted 在 H 轮默认期望模型后源 run 直接 succeeded（夹具漂移，
已改 `preRelease`）；V11／O19 是 ccloop saved-result 校验不认 handoff 目录的真回归（ccloop 本地 main 已修，等 repin）。
配对文件整份跑会有 19 条 `saved-result-integration-prerequisites-missing`——它们要旧构建，不是红。

### 会话 `c8b75eac` 2026-11-13→14（测试者反馈 J 轮；负载 18–45，最多 3 席并行）

- `tests/control/workerLostE2E.test.ts`「a worker that died after writing a successful candidate…」：三次门（控制批席、用量席、
  合并后 main 的 `test-affected --base=d382ebdf`，1050 文件）都红在测试自己的 240 s 等待「worker 写完 candidate 后停下」；
  在负载 40 下单跑 3/3 全过（整文件 7/7，每次约 145 s；`/private/tmp/orca-j1113/wl-solo-{1,2,3}.log`）⇒ 负载。
  它要整轮 fake plan／execute／verify 在 240 s 内走完，门里 800 文件并发时撑不住。
- 同轮各席门里另见、单跑都过：`acceptAttemptLanding`、`driverReconcileN` N2、`taskResultCollector`「caches only old command
  refusal」、`chainsApi` C1（500）、`startForm`（ECONNRESET）、`handoffE2E`／`sleepBlockedResumeE2E`（P0 席门里；控制器在同一
  分支上分别用 pin `ccb0656` 与 ccloop `c7db270` 的构建各跑一次 22/22）。
- **环境、不是代码**：本会话 `allow-push` 授权文件 `~/.orca/gate/push-grants/<session>.json` 在门运行中被钩子写入 ⇒ Rule 17
  真 `~/.orca` 守卫在 `handoffE2E`／`workerLostE2E` 文件级报红；面板运行中 `control.sock` 出现也会让 `debugGroup` 守卫红。
- ccloop（J 轮三席全量各一次，负载下）：`updates.test.ts`、`cli`、`runLoop.integration`、`setupCommands`／`runSetupCommands`
  「a command over its time limit is killed」、`ompVerificationOnlyRecovery`、`extractFinalObject` perf、`skillsController`、
  `parseArgs`「returns 0 for the example contract run」、`ompPhase`「keeps a stopped phase's…」——都在未改动 main clone 上同形或单跑过
  （`/private/tmp/orca-j1113/ccloop-seat{,2,3}/ab-*.log`）。都**不在 `check-known-reds` 名单**（进不进归人）。
- Orca（L 轮，会话 `6b727312`，2026-11-14，负载 21–41；门用 pin 9c83b38 的 build）：`tests/control/executionDriverE2E.test.ts`
  「R-F: retry-task after a ccloop failure…」得 `task-not-retryable:run-state:settled-failed`（新形状，n＝1），单跑 3/3；
  web `memoryLayout` scroll 时序（已登记）单跑 3/3；`criteriaBaseRun`「a restart while the re-run is in flight…」`index.lock`
  （已登记）负载 36–40 单跑 1 红 2 绿；K1 那 12 个负载文件＋`workerLostE2E`＋`schedulerBridge` 各单跑 3/3（42/42）。
- Orca（会话 `0e0846ae`，2026-11-17 晚，交付尾分支的日常门，负载结尾 94）：`tests/panel/security.test.ts`「refuses a missing --by
  through the REAL process」「refuses an unconfirmed external bind…」各 5 s 超时（**新登记**，真进程启动受负载拖慢）；
  `startForm`、`schedulerBridge`「…: success」30 s、`workerLostE2E`「a worker that died after writing a successful
  candidate…」242 s 同形。四个文件负载降到 18 后同时单跑 36/36（`acceptAttemptLanding`／`executionDriverE2E` 含 R-F 另在负载
  2.6–8.7 各两次 35/35）。R-F 的 `task-not-retryable` 两次之后本轮没再见。

### 会话 `20e64d09` 2026-12-09（#644 第八轮；负载最高约 95）

- **新登记** `tests/control/savedResultUnmeteredLineage.test.ts` › 「admits a recovery after an interrupted, released recovery…」：30 s 超时，出现在脊柱 R8-1 合入 main 的门上（负载约 93）。同一跑另有两条时序红，`npm test -- --rerun-failed` 重跑失败文件 81/81 绿（重跑，不是门）。n＝1，个位数负载 3/3 还没做，**下次红先对照，不豁免**。

### 会话 `83785f19` 2026-12-25：`driverPostMergeRecord` 不是负载 flake，已修

旧条目把它记成「单跑能过」。根因在夹具：「第一次红、第二次绿」靠一个共享计数器，先落地的任务触发的落地观察（`landing-watch-*`）也跑同一条检查，负载高时抢先推进计数。同样 12 路并发，修前 48 次红 10 次，修后 0 次。**再红就当新问题查。**

### 2026-12-29：`taskResultPaired` 的 live verifier 未到达

- Web 按需报价合入前，精确 pin 的 23 文件补跑中，`proves live saved results before a terminal candidate using the exact selected CLI` 等满 120 秒；执行清单已存，只有 `plan/execute` 重复，没有 verifier 证据，run 在 C `terminal:failed`。候选和未改 Web 的 #823 基线各单跑一次同形失败（等待开始时负载约 56／71）；候选原样复跑整文件 2/2 过（同期负载约 29）。细节在 `2026-12-29-on-demand-single-call-quote` SDD。尚未找到触发机制，不把超时当解释、不豁免，也未改判据。再次发生先抓 ccloop 停在 verifier 之前的证据。
