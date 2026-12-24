# Orca Handoff

> ⚠️ **这份文档是多 agent 共享的，而且【它不该无限膨胀】。**
> *** **本文允许就地改、允许删、允许整节替换**（Rule 13，2026-09-22 由人放宽）。 ***
> 动别的 agent 落下的条目要**同时**满足三条：(a) 指得出**是什么让它过期的**（提交主题行／哪一次实测）；
> (b) 它承载的**结论**在留下来的段落里活着 —— **删的是过程，不是结论**；(c) 不把已知为假的说法带下去。
> **三条里有一条不确定就留着。**
> ⚠️ **放宽的只有本文。** `.superpowers/sdd/**` 与已发布的 spec／注释**仍然一个字不改**，只能追加具名更正。
> ⚠️ **本文不写任何当前哈希**——提交本文这个动作本身就会改 HEAD，而人也会自己推远端。
> 要指代某一笔就**引提交主题行**，要指代材料就**引路径**。固定的历史锚点（旧 pin、旧观测提交）可以写，但要标明是历史。

> 📄 **方向性的问题**（我们到底要造什么、某条诉求能不能做、先后怎么排）去读 `docs/handoff/goal.md`。**每轮交接不需要读它。**
> 📄 本文于 2026-10-13（会话 `808feb6a`）由约 1540 行压缩；2026-10-18（会话 `a3b2a7a7`）再把 §三／§四／§八 的历轮过程压成结论（约 517 → 见 `wc -l`）。删掉的过程原文在 git 历史里，取回方式见 §十。
> 📄 2026-11-11（会话：2026-11-11 Orca 会话派出的子 agent）再压一次（约 1,137 行／285 KB → 见 `wc -lc`）：§三 的 40 余个历轮小节压成 §3.A「仍成立的结论」，§四 只留一份接手顺序，§八 删去已了结项、合并重复，历轮登记的残余移进 §八「已知缺口」；§五／§六／§七 未动。删掉的原文按 §十 取回（提交主题行 `docs(handoff): condense the Orca handoff -- drop finished rounds' process, keep rulings, traps and open items` 的父提交）。
> 📄 2026-12-18（协调会话 `c371d66d` 派出的子 agent）再压一次（658 KB／1,932 行 → 见 `wc -lc`）：§三 的约 115 个历轮小节（95 个「3.上一轮」、4 个旧「3.最新」与更早的 3.前几轮／3.0／3.L…3.B／3.A／3.3）压成按主题组织的 §3.B；§八 只留 000 条原样，其余并成仍未了结的短清单。取回方式见 §十。

**目录**：§一 是什么／仓库在哪 · §二 开工先跑 · §三 当前状态与诚实边界 · §四 ⛔ 下一件事 · §五 不要重开 · §六 坑 · §七 代码／协议 · §八 等人的 · §九 本目录其他文件 · §十 旧文取回。
**已登记的 flake 不在本文**：看 `docs/handoff/known-load-flakes.md`。

---

## 一、Orca 是什么、仓库在哪

**系统层**：决定跑哪些任务、怎么排、并行还是串行；持有决策台账工具、调度器、执行驱动、Web 面板（面板是人的主要入口）。

| 仓库（**2026-10-13 起的路径**） | 角色 |
|---|---|
| **Orca** `/Users/biran/code/skills/orca/Orca` | **系统** —— 工头＋工地记录＋看板 |
| **ccloop** `/Users/biran/code/skills/orca/ccloop` | **一个工具** —— 把单个任务跑成循环；agent 适配（claude／codex／omp）都在这里。Orca 经 npm GitHub 依赖钉它 |
| **ccmem** `/Users/biran/code/skills/orca/ccmem` | **记忆层** —— Claude Code 插件，Orca 只走它的 CLI（`ccmem export --json`），**一个字都不 vendor** |
| **syncskill** `/Users/biran/code/skills/orca/syncskill` | skill 管理；Orca 用它把每个 run 的 skill 集冻结成只读快照 |

⚠️ 旧路径 `/Users/biran/code/skills/loop/{Orca,ccloop}`、`/Users/biran/code/skills/ccmem` **已不存在**（人 2026-10-13 搬迁）。
旧台账／spec／归档里的旧路径是历史文本，不改；要找搬走的东西问人或 `sourceget find`。
旧归档目录现在在 `/Users/biran/code/skills/orca/orca_archived_files/`。

⚠️ **最容易搞混的一点**：`.decisions/` 台账**住在被干活的那个目标仓库**里，不住 Orca 也不住 ccmem。
*** **Orca 必须能对任意目标仓库工作，不能假设自己在那个仓库里。** ***
**Orca 调用 ccloop，一个任务一个 ccloop run。ccloop 不知道 Orca 存在。**

---

## 二、先跑这些，以输出为准

```bash
cd /Users/biran/code/skills/orca/Orca
for r in Orca ccloop ccmem syncskill; do
  /usr/bin/git -C /Users/biran/code/skills/orca/$r ls-remote origin refs/heads/main   # 开工核一次、收尾【必须】再核一次
  /usr/bin/git -C /Users/biran/code/skills/orca/$r status --short --branch
  /usr/bin/git -C /Users/biran/code/skills/orca/$r worktree list
done
/usr/bin/git log --oneline -8
ls ~/.orca                                        # Rule 17 的开工核对项
node_modules/.bin/tsx src/cli.ts resume           # 从最近的检查点接手
```

- ⚠️ **判断远端只能 `ls-remote`**，`git status` 的 `ahead N` 是缓存 ref。同一会话内远端被人推动 3–4 次是常态。
- ⚠️ *** **所有 git 核对一律用 `/usr/bin/git`** *** —— rtk 会改写 git 并骗人（§六.6）。
- ⚠️ **验证性跑一律重定向到文件再整份读回**。日常用 `npm test`（按改动选测试，`AGENTS.md` Rule 18）；`npm run verify` 是发版门、只在人说打 tag 时跑（没有 `ORCA_RELEASE_TAG` 它自己 exit 2）。一次整套也要十几分钟（会话 `3831d12f` 现测：rebase＋web build＋选中 411 个根文件＋132 个 web 文件的 `npm test` 合在一条命令里超过 Bash 的 600 s 上限）⇒ **放后台跑**，不要指望 Bash 的 600000 ms。
- ⚠️ 普通沙箱下全量会大面积红成 `spawnSync ps EPERM`／`listen EPERM`（2026-10-10、10-12 两次实测），那不是业务红；要用本机进程权限、私有 HOME/XDG/`CCMEM_DATA_ROOT`、短 `TMPDIR` 重跑，原失败日志照留。

---

## 三、当前状态

> 2026-12-18 压缩（协调会话 `c371d66d`）：`3.最新` 原样保留；其下 95 个「3.上一轮」小节（2026-11-14 → 12-18；另有 4 个当时也标作「3.最新」的旧节），以及更早已压过的 3.前几轮、3.0、3.L…3.B、3.A、3.3，合并成 §3.B「仍成立的结论」（按主题，每条带 spec／提交主题行／会话出处）。删去的是过程：门与测试计数、变异清单、付费明细、push／repin／清理请求、worktree 与日志路径、各轮「已本地合入／已推」状态；被后来轮次取代或现查为假的说法不再带下（例：旧 round 删除「阻在不可变回退包」、自动续跑候选 `work/2026-12-17-reusable-capacity-a`、「Board/Requirements 仍用原 reader」、`taskResultPaired` 的固定环境红、ccmem 矛盾审计 700 次／周的旧规模）。压缩时无法廉价核实的保留并标「未现核」。原文：在 `git log --oneline -- docs/handoff/handoff.md` 里找主题行 `docs(handoff): condense section three into topic conclusions and fold old awaiting-human items` 的那一笔，取它的**父提交**里的本文（§十）。§3.1／§3.2 原样保留（只改了指向已删小节的引用），§3.4 只留门的规则。

### 3.最新（2026-12-24 第二批，会话 `3cfef477`）—— 所有组的测试改动都由同一个评审读，判官整套删除；做完的组不再喊人；`orca status` 直接列出等人的组和下一条命令

- **人裁（本会话）**：按 agent 建议走；授权改写判据、必要付费真跑、本地合入、推四仓。
- **判官没了**（spec `2026-12-24-one-reader-for-every-group-design.md`，独立评审后定稿）：
  - 没有需求评审的组（导入计划）有待定的测试改动时，由同一个评审读一次，只问「计划要不要这处改动」，每个末端一轮。检查通过、没有削弱信号、不超过 40 个文件、每处改动都能引到计划里的一条（`goal`／`S1…`／`task:<id>`），就自动放行；否则等人，并给出接受与重读两条命令。评审失败、没钱、被停都一样收尾，不开修复任务，不会每轮重试。
  - 开关仍是 `orca project set-criteria-review`／`orchestration set --criteria-review`，现在管的是这一轮评审。
  - 判官组、它的预算、判决、父组上的摘要、`group archive --derived-of`、`orchestration set --criteria-review-tokens` 都删了。旧版留下的未结判官组由驱动自动归档（有活跃 run 的等它结束）；以前的判决仍可读。
  - 代价：归档的判官组不能再从链接打开；退役时父组上还没关的旗保持红，不补批。系统调试组、流程子组、文件夹组不走这一轮，测试改动照旧留给人或只作记录。
- **做完的组**：`done` 且没有活跃 run 的组，里面以「阻塞」结束的任务只算历史，不再计入等人。
- **`orca status`**：每个等人的组一行：组、原因、下一条命令；计数就是这张表的长度。
- **ccmem／syncskill**：ccmem 删掉 `path_list` 质量规则（见 ccmem handoff §1.最新）；`syncskill status` 没配服务器时会说一句并给出添加命令。
- **付费真跑**：组 `one-reader-20261224`（验收仓库 `orca_dogfooding/fanout-acceptance-20261224`，导入计划、一个任务，claude sonnet，组上限 100 万）从确认到 `done` 约半分钟，没有人介入，没开判官组：任务改了一处旧断言，评审一轮引用 `S1`／`task:singular-second`／`goal` 放行，旗随之结清。工具报数共 194,145 token，其中评审 6,041；以前判官实测一次 216,263（各只有一次，任务也不同，只当量级看）。同时跑到了 repin 后的 ccloop 的成功路径；「停止记录写当时的上限」那笔没在真跑里走到。没真跑过「评审判不清」和「有削弱信号」，只有用例。
- **验证**：整份受影响门：根 592 文件 5,691 过／1 跳，web 162 文件 1,524 过，但 exit 1——新文件和 `requirementReview.ts` 之间多了一条类型循环引用。改成只声明所需字段（编译产物不变）后，类型与引用检查过，相关 2 文件 20 过；增量门 exit 0，但它选中 0 个文件，不算测试通过。所以最终提交没有一份从头到尾 exit 0 的整门。22 个 deferred 文件在最后两笔之前直接跑过：140 过／5 跳（最后两笔是一处判据和上面的类型改动）。变异 27 条：26 条直接见红，1 条存活（再问一次时丢了 `scope`），补强判据后见红。`test:full` 没跑。ccmem 整套 2,301 过／2 跳；syncskill 1,397 过／15 跳，另有 `profile-inject-cli.test.ts` 在高负载下 10 秒超时红一次，单独重跑 14/14。
- **现场**：面板已换到含上述改动的制品（以 `orca status` 为准），schema 仍 31、没有迁移；退回旧制品会重新开判官。旧制品读不读得了带新评审记录的组没有验过，退回前先在库副本上试。读回「0 needing you」。切换前快照 `control-2026-12-24T03-20-37-059Z.snapshot`，会轮转。
- **方法**：驱动循环类用例用 `pending` 回答时不会记进 `calls`，等它会白等到超时；等状态。变异副本三份并行，跑一轮约 15 分钟，慢在每条变异要等满几个 30 秒截止。

### 3.上一轮（2026-12-24，会话 `0bf4bcd6`）—— 被拒决定不再有等人项，旧审批流整块删除（schema 31）；ccloop 两件做完并 repin；ccmem 只让人的话触发召回、同会话后说的替换先说的

- **人裁（本会话）**：按 agent 建议走；授权改写判据、必要付费真跑、本地合入、推四仓。旧审批流：自动结清旧行并整块删除。
- **旧审批流已删**（主题行 `feat(control): nobody answers a refused decision; schema 31…`，spec `2026-12-23-landed-undo-and-shared-criteria-design.md` Correction 1 及其 revision 1）：
  - 迁移 30→31 把仍在等人的行结成「只保留在这里（未写入台账）」，原文不动；正文读不出 JSON 的只改状态，不挡开库。
  - `orca decision approve|reject`、两条路由、网页表单、「需要人确认」标记、组卡 `tier0Pending`、历史验收里的 `history-decision-pending` 都没了。以前存下的命令结果、批准／驳回答案、放行记录仍可读；纠正仍可指向被驳回的行。
  - 台账的撤销三项全由 Orca 写，不再读 agent 报的 `undo`。
- **ccloop 两件做完、已推、已 repin**：停止记录写当时据以停止的上限；提示词不再要 `undo`。同一 pin 还带进 worker 只管自己写的来源那笔修复。
- **ccmem**：三件上线、一件没上线，细节与数字看 ccmem handoff §1.最新，本文不复述。`ccmem list --json` 的形状没变，面板不受影响。
- **复核过、可关**：#725／#765／#774／#776 对照当前代码与现场成立。`claude ENOENT` 是 CLI 自更新的瞬间，重试已补上，不用改。
- **验证**：功能与 pin 两笔的门 exit 2：641 文件，根 4,435 过／2 红／16 跳，web 1,193 过／4 红；红的 3 个文件都是漏改的旧判据，另有 2 处 web 类型错误。修正后重跑 3 个文件全过（重跑，不算门），36 个 deferred 文件直接跑 774 过／0 跳；只针对修正那一笔再跑门 exit 0（6 文件）。整支没有一次从头到尾全绿的门。变异在 clone 里逐条见红，其中 2 条起初没红，补强判据并去掉一处重复判断后才红。ccloop 门 1,534/1,535，唯一的红是高负载下清理临时目录的 `ENOTEMPTY`（`savedResultRecovery.native.test.ts`），该文件单独重跑 28/28。没有付费真跑 repin 后的 ccloop；`test:full` 没跑。
- **现场**：面板已换到含上述改动的制品，control schema 31，读回：那条待审行（归档组 `wordkit-paid-c9926f89`）已结清、原文还在，`quick_check` ok，迁移只改了这一行和版本标记（先在库的副本上演练过）。迁移前快照：`control-2026-12-24T01-44-17-355Z.snapshot`（切换时）与 `control-2026-12-24T01-44-18-867Z.snapshot`（迁移时），会按保留规则轮转掉。四仓工作树本会话的都已删。
- **本会话犯过的错**：付费对照超自定上限 0.82 美元，因为后几臂开跑前没核余额；以后每臂开跑前先读工具报数，余额不够就停。检查点草稿的 `measure` 会被真的执行，别写成散文。命令末尾的 `echo` 又一次把 ccloop 门的红盖成 exit 0；看日志里的失败数，不看包装命令的退出码。

### 3.上一轮（2026-12-24，会话 `9204b9d7`）—— ccmem 的记忆直接进对话；真 fan-out 验收做完并修掉四处；面板只读 ccmem 的一个分数

- **人裁（本会话）**：按 agent 建议走；授权改写判据、必要付费真跑、本地合入、推四仓。
- **ccmem**（#701 #795 #796 #798 #799）：投递、排序、过期判定重做，结论与数字看 ccmem handoff §1.最新，本文不复述。Orca 侧只有一处配合（主题行 `refactor(memory): read only the ccmem score the panel uses`）：面板对 `ccmem list --json` 的 `score` 只认 `fused`，新旧 ccmem 都读得了。**比它旧的面板制品读不了新 ccmem 的查询结果**，退回旧面板时记忆页的搜索会报 `ccmem-output-invalid`。
- **真 fan-out 验收**（组 `fanout-cap-20261224`，仓库 `/Users/biran/code/skills/orca/orca_dogfooding/fanout-acceptance-20261224`）：#717、#762 读回通过；#718 对一次提问、一次抬限通过，「打印的恰好限额」与「两个任务同时重启」没走到；「需求评审直接答复测试改动」通过。工具报数 2,769,564 token，**超出人给的约 2M 与 agent 自定的 2.5M 上限**。
- **验收找到并修掉的四处**（spec `2026-12-18-funding-derived-cap-wait-design.md` Correction 1）：
  - 兄弟任务退回的预算先给停放的续跑，再给新任务（I8，`freshClaimWaitsForParked`）；停放的活若没有办法恢复，就不拦新任务。
  - 草稿的资金预览不再把目标评审的额度减两次。
  - `requirement accept` 打印的改限额命令，草稿真的收（以前打印的 `group set-limit` 会被拒）。
  - 只等兄弟结算的任务不再叫人去 `accept-attempt`：`next` 为空，写明不用做什么，可选动作放进新字段 `alternatives`（CLI 打 `or:`；网页只显示说明文字，不显示这个字段）。
- **查过、没改的两处**：①导入计划的组没有需求评审，判官说 `justified` 只关 run 上的旗，组的测试改动仍要人答，这是既定设计；②ccloop 在 agent 退出后才读当前上限，停止记录可能写成抬高后的上限（`liveCeilingStopOf`）；极窄情况下会让本可续跑的任务按用尽结束，只从代码推出，没复现。②已由会话 `0bf4bcd6` 修掉；①已由会话 `3cfef477` 改掉。
- **验证**：修复分支的门 exit 0（279 文件／2,408 过／0 跳），77 个 deferred 文件另行直接补跑，全过（69 个 1,172 过／5 跳，8 个 131 过）。变异在 `git clone --local` 副本逐条见红。没有用付费真跑重放修复后的场景；`test:full` 没跑。
- **现场**：面板已换到含上述改动的制品（以 `orca status` 为准），当时 schema 是 30。没有 repin ccloop。测试者台账没写：它的归档 `issue-20261023.archive.md` 不在本机。

### 3.上一轮（2026-12-23 夜，会话 `df795fb6`）—— 测试者 #781–#794 全部做完：撤销命令由 Orca 写、三个 CLI 各有一个统一出口、ccmem 任务结果落列

- **人裁（本会话）**：按 agent 建议走；授权改写判据、必要付费真跑、本地合入、推四仓。**推翻 10-18 裁定**：已合入任务的撤销命令不再要求 agent 写对、写不对就等人，改由 Orca 生成（10-18 spec 末尾有具名更正）。
- **#785**（主题行 `feat(control): Orca writes the undo of landed work…`，spec `2026-12-23-landed-undo-and-shared-criteria-design.md`）：
  - 一个任务＝一个带 `Orca-Run` trailer 的提交，所以撤销命令由 `src/control/landedUndo.ts` 写：仓库用 `git revert`，文件夹从 vault 取该任务的 diff 反向应用，多目录逐个写。`validateLine` 唯一会降级的就是撤销命令不可执行，所以**新落地的决策不再有等人项**；格式坏的条目只留在本库，显示「kept」。
  - 多个任务共用一条验收标准时，计划写明 `shared with`、各自负责什么、别人写哪些文件；判官不得因别人的部分判失败。
- **#790–#793 CLI 出口**（主题行 `refactor(cli): a local command returns its answer, and one place prints it`，spec `2026-12-23-cli-one-output-exit-design.md`）：本地命令拿不到 stdout，只返回结果，由 `printLocal` 打印；要自己写流的命令标 `kind: "stream"`。规则：`--json` 优先于 `--quiet`；`--quiet` 只省掉 exit 0 的文本。新增本地命令必须在 `tests/commands/fixtures/resultWorlds.ts` 加一条，否则 `resultWalk` 红。**破坏性变化**：`decision metrics --json` 的报告移进 `.body`；登录码与网址改走 stderr。
- **#784／#786／#787**：拆分退回原因只有 `src/shared/splitReasonMeaning.ts` 一张表（CLI、JSON 的 `reasonMeanings`、提示词、面板共用，中文表键必须一致）；检查点读取端忽略不认识的字段，草稿端仍严格；编排设置清空＝从未设置。
- **ccmem #781–#783、syncskill #788／#789／#794**：见各仓 handoff／CHANGELOG v2.7.12。
- **验证**：
  - #784–#787：受影响门根 3,472 过／5 跳、web 1,425 过，但**那次门 exit 1**——`check-imports` 抓到我引入的循环依赖；`e1a74590c` 只挪了一个类型定义并补一条测试，三项静态检查随后全绿，**没有重跑整门**；另直接补跑 13 个 deferred 文件，119 过／3 跳。其余 71 个 deferred 文件没跑。
  - CLI 出口：门 exit 0（70 文件／808 过），21 个 deferred 文件补跑过，其中 4 条因漏设 `ORCA_CCLOOP_BIN` 先红、设上后 4/4 过。`test:full`、`verify-panel.ts`、`drill-release-ab.mts` 没跑。
  - 真 Claude（sonnet）隔离验收：3 个任务全落地、0 个等人项，在副本里执行台账给出的撤销命令成功；$0.75，另有一次因夹具没设全量测试命令被正常拒绝，$0.14。
- **现场**：面板已换装本轮制品（以 `orca status` 为准），当时 schema 是 30。没有 repin ccloop，测试者台账未写。
- **本会话犯过的错**：①门的退出码先被 `echo` 盖成 0，其实一个测试都没跑；②Orca 合入 main 时 13 个 deferred 文件只跑了 10 个，漏的 3 个合入后补跑为绿；③**ccmem 合入 main 就等于上线**（`current` 指主检出，daemon 自动换代码并迁移），合 027 时没意识到，生产库随即被自动迁移——有自动备份、核对无损，但顺序应是先在副本验完再合。

### 3.上一轮（2026-12-23，会话 `e9fcad69`）—— 已压成结论（2026-12-24 会话 `9204b9d7`；原文取本次提交的父提交）

- **#763/#764**（spec `2026-12-23-one-reader-for-test-changes*`）：有需求评审的组，测试改动只由评审判断，不再开判官；评审判不清或有削弱信号的改动直接等人。没有评审的组当时照旧开判官（2026-12-24 起判官已删，见 §3.最新）。
- **#777**（spec `2026-12-23-review-split-on-output-cap*`）：只在 codex 精确报 `max_output_tokens` 且条件 ≥2 条时对半问两次，一轮最多 4 次调用；omp 不报原因，不拆。真实截断没有复现过。
- **#766／#769／#772／#773**：已结束的评审与拆分 run 按自己冻结的 agent 读；`release use --artifact` 收 `newest`／名字／路径；`orca orchestration show` 给出每项设置的生效值，并列出仍是默认的项。
- **syncskill #758/#629**：比较与指纹忽略 `.git`；要替换或删除含 `.git` 的目录时移到 `replaced/`，不自动清理。
- **水位 hook**：没登记的模型用同系列同大版本已登记模型的窗口（全部一致才用），并写明取自谁。
- **会永久卡住的组**（spec `2026-12-23-group-dead-ends-design.md` D1–D9）：导出写不出只影响自己的组；关机不冻结可被接管的 run；单次调用的未知用量都能结算；`handoff-partial` 可以 resume 后 `task retry`；等已归档前置组会进「需要你」；快照缺 submodule／LFS 的已合入任务也算 done。**仍无解**：有 token 上限的组里，冻结的 run 同时「用量未知」又「快照不完整」，只能归档该组。
- `git worktree` 撞上别处正在新建的工作树会短暂重试，不再停 run。
- 归档清单：`/Users/biran/code/skills/orca/orca_archived_files/worktrees-20261223/`。旧的 control schema 29 制品打不开现在的库，退回要先还原 `~/.orca/control/panel/control-2026-12-23T03-26-47-694Z.snapshot`。

### 3.上一轮（2026-12-23，会话 `36606d77`）—— 已压成结论（2026-12-23 夜会话 `df795fb6`；原文取本次提交的父提交）

- **#768**：`OUTBOX_QUEUE_KINDS` 与 `OUTBOX_RECORD_KINDS` 共用一个谓词；只有未投递的 QUEUE 算待投，只有 QUEUE 与未知 kind 挡 prune。
- **#777**：精确匹配 `max_output_tokens` 的评审失败写有界、脱敏的 `run.drive.failureCause`；用量显示区分已记账、供方证实、未知与下限。拆半见上一节。
- **syncskill #771**：refresh 先校验目标再扫描或写；status/diff 把未配置的历史 manifest 标为 historical/cached。
- **ccmem**：#701 只有稳定前缀时，SessionStart 仍保留一次动态文件提示。CLI 参数边界与失败分类两项已被本日夜的命令表与 `tasks.outcome` 列取代。
- **仍未实施**：Board 预算回退（设计草稿 `2026-12-22-board-budget-evidence-fallback-design.md`，三处未决）；#764 普通 required check 的取消与可信启动。

### 3.上一轮（2026-12-22，会话 `49039e43`）—— 退役估算恢复与判据审查收尾候选

- 预算核心和真实离线 Orca 记忆消费者已经在本地及远端 `main`；下方旧轮「未快进」是历史。`worktree-1222-budget-live-contract` 窄 Board 候选仍不合：坏前驱会让显式 HTTP 读失败，共享额度不可证时会丢已证的历史原因与接受尝试入口。旧宽 Web 也不合。水位批读可以另摘另验，不为此启用默认 Web。
- **#765/#763 已快进本地 main**（主题行 `fix(control): distinguish recovery obligations and unfinished judges (#765 #763)`），设计 `2026-12-22-recovery-obligations-and-judge-outcomes-design.md`，两个同日计划以 `retired-estimate-recovery`／`finished-criteria-judge` 命名。#765 保留历史行与用量，只有身份、结算与用量水位对齐的退役记录不挡派发，真实闭锁有结构化诊断；诊断不是重试授权。修复发布重试后不解闸、悬空发布归属阻断开机、坏 run 吞诊断三条复审缺口。#763 审查结束但未出 verdict 不再给 judge 伪待办，保留真正可恢复的 checkpoint 冲突和父任务 flag，不变更额度。11 条指定变异在隔离副本见红，恢复后两份 diff 0 B；复审缺口先打红再修，修后定向 7 文件 78 过，类型与导入门通过。判据 `controlReadApi` 的严格 recovery 正例改为包含新增 `dispatchObligations`，保留完整对象和 blocker 顺序；只重跑该文件 21/21、退出 0，是重跑不是门。合入后在独立 `git clone --local` 的 `main` 上重新构建并跑受影响门：构建退出 0、root 397 文件／4,169 过／3 跳（`ccloopProtocol.integration` 主协议、after-archive、before-projection）、Web 40 文件／453 过、0 失败，退出 0。合前同固定产品树曾直接补 18 个延后的 ccloop 配对文件，92 过／5 跳；合后又在实际合入 `main` 的副本直接补 45 个延后文件，704 过／5 跳（`agentSelectionE2E` C3/D1 与 `executionDriverE2E` R1 等 release-only 中断点），不计为付费真跑。日志 `/tmp/orca-merged-main-1222.GAQmoA/`。未推送、未部署真面板。#765 的 Web 全局 epoch 提示和 driver 运行时全局闭锁不在本刀；#763 未让耗尽审查产出 verdict。
- **尚未实施**：ccmem #776/#774/#779/#780 和独立 #701；SyncSkill #771/#758。旁仓产品子会话无法访问各自工作区，不更换入口绕行。ccmem 优先明确范围及输入再开库，保留裸导出兼容。SyncSkill 先拒未知目标再写 manifest；污染副本不应拖住无关服务器，但旧 receiver 会扫链接，不能只看本地 include。#777 不盲抬 32k，先透传截断与未知用量。ccloop #764 普通 required check 取消和可信启动均未实施，pin 未动。
- 本轮未推送、部署、付费、迁移或修改测试者台账。真 #717/#762/#718 仍缺人登录、匹配制品和兼容快照；本机只读当时可见 schema 29。台账 43 条开放可读，归档附件缺失，全校验不通过。

### 3.上一轮（2026-12-22 反馈续轮）—— 共享承诺量、离线记忆消费者和两条未启用的候选

- **Orca 核心候选保留在隔离分支，未快进 main。** `perf(control): bound and share spend commitment reads (#718)` 与 `feat(memory): expose the real Orca consumer to offline replay (#697)` 一族在核心树、未含 Web 候选；提交标题 `docs(handoff): record feedback tranches and unqualified follow-ups` 及本条校验补记是核心交接边界。Orca 主检出受当前会话的 worktree 隔离保护，实际 `merge --ff-only` 被拦，未绕路重试。最终独立核心树受影响门 exit 0：61 选，运行 57 文件 719 过、2 条真 ccmem 跳过（`ccmemReal`/`correctionExport`），4 文件命中已验证缓存；2 个延后文件 `testAffectedTiers`/`testDedupFixture` 在同树直接补 57/57，构建 exit 0。先前 771 过的门因 Web 类型图 69 超 68 退出 1；把谓词归回现有迁移模块恢复 68，未抬预算。承诺量 active/未结算走两条索引路径并共用跨作用域读，保留 JSON5 未拨款跳过及畸形拒绝；变异见红并恢复。合成历史 SQL 对照见 `2026-12-22-live-budget-projection-design.md`，不是生产时延。
- **Orca #718/#762 的跨组/跨周期 Web 切片仍是候选，不启用。** `worktree-1222-feedback-continuation` 上的候选能验证 A 无 journal 时的周周期翻转和共享额度变化、普通与预算游标分离，及部分 reducer／不可用行为。二次复审指出仍需 browser-safe 窄投影严格协议、详情实际渲染/回退/回拨与外部提交资格；不能直接把 `webProtocol.ts` 链进浏览器。确切下一步在设计尾部；不要套用静默全组 reload 或给所有组写 journal。冻结旧候选门曾因已知缺陷主动中止，不记通过。最终产品范围以分支提交主题和实际门日志为准。
- **#764** 新结构化 stdout spec 与 plan 已复审；`candidate/1222-structured-cli-smoke` 的未接线编译器以真实 Node 定向 2/2 与 typecheck 验证字节断言、退出码、参数和输出边界。精确 schema 30 制品重新通过 manifest 校验；**未**做新格式/旧 reader 恢复。固定 ccloop 的普通 check 在 abort 后未证明后代退出，且 launch runtime/preload 需绑定；先补取消和独立 verifier 资格，再谈启用与 repin。不放宽 Bash 许可。原测试者的临时文件 smoke 不在 V1。
- **ccmem #697** 已快进本地 main：显式合成回放从只读冻结库走真实导出和同一 Orca 消费逻辑，留原历史结果；串行完整测试集 2,028/2,028，前一次默认并发 2,026 过、`llm-failover` A10 与超时部分输出各一红，未当整门通过。合后配对/旧回放/导出定点 25/25，测试加强的四个变异见红。只交付合成资格；Hook 时钟、真实任务质量基线、默认切换、真实 #761 和 12-26 后 S1 各自待证。
- **SyncSkill #758** 已快进本地 main：共用扫描证据，诊断及推拉/同步点名含 `.git` 的托管目录，健康同批项仍可传输。旧 receiver 无按名挡链接的边界，污染目标整阶段保留远端链接与配置，只发布实际 manifest，明确结果为部分跳过。复审和默认门 104 文件、1,354 过／1 个 Node 条件跳过；合后副本构建和对应诊断定点过。精确 resolve 与目标内容／传输回执、基线更新仍是 `2026-12-22-confirmed-sync-baseline.md` 的下一独立里程碑，不自动迁移旧目录；#629 原误判维持已修待读回真实冲突。
- **发布与现场**：本轮没有生产写入、付费或 repin。`package-lock.json` 的 ccloop pin 不变，ccloop 只滚交接。测试者台账未写。人登录过期；真面板指针仍是支持 schema 29 的制品，#717/#762/#718 等匹配制品、预算与兼容快照再真验。四仓开工远端均与本地一致；本轮只在全部任务完成后才有普通四仓推送授权，未触发，远端以最后一次 `ls-remote` 为准。

### 3.上一轮（2026-12-22，会话 `a58c7dc6`）—— 回收预览、同步证据、续跑读侧与 smoke 资格

- **已授权范围**：本轮按建议推进、独立复审 spec 再写 plan、允许改必要判据及本地快进；不把离线夹具当真跑。四仓开工时各自本地 `main` 与远端 `main` 一致；上一轮出站阻断只作历史，不推断本轮结果。测试者台账未写，开放正文可读，归档附件缺失仍影响全校验。
- **#670** `fix(gc): bind explicit orphan reclaim to its reviewed plan (#670)` 已快进本地 main。显式 `gc --orphans` 预览给 `ifPlan` 与保留作用域的下一条命令；`--apply --if-plan` 到面板重算完整所选清单，旧客户端或过期计划响亮拒绝。目标绑控制库实体、筛选、组身份、计划拥有的目录、登记和制品；进入执行后只收缩，记录已做的部分效果。新 pin、数据库变更或目录被换主时停止剩余删除。单个外部文件操作已经发起后不承诺原子性；自动 TTL 仍独立，显式回收不隐式剪旧导出。说明见 `2026-12-22-orphan-preview-binding-design.md`；原说明 R6。合后独立门 176 文件通过、1 文件红（`panelSocketE2e.test.ts` 的 C3：SIGTERM 后 socket 仍留；`known-load-flakes.md` 已有同名记录），同一合入树只重跑该文件 3/3 通过，基线构建后再与合入树交错各三次同 C3，均过、未复现，**均是定点、不是门**；当次另有 41 个文件延后。冻结功能定向 78 过，变异 5 条分别见红，两份 diff 0 字节。合前末次门 195 文件／1,887 条测试断言过但签入期间输入变更，整个门退出 1、不算绿。
- **#762/#718 读侧已合本地 main** `fix(control): explain ready continuation funding waits` 一族，先用 normal 队列证明确实拒资助，再投影任务详情、组卡、Overview、recovery；历史停点原因照旧。组额度和外层 cap 可同时具名，无法验证试算就只给只读指路；对尚可抢占的停泊候选不推荐未证提额。不改 scheduler/协议/组账或已用 sessions。复审补了坏组降级、多个读入口共享请求内试算和 Problems 显示下一步。已验 ready 的非 token、外层与混合拒绝；跨组／跨周期增量投影仍是下一阶段，非重叠且已证明未启动的前驱暂不投影。候选主题末笔 `fix(panel): preserve budget guidance beside a damaged group`；独立冻结综合门 441 文件 3,624 条通过、0 跳过，72 个文件按门策略延后，在同一树上直接补验 1,272 过／5 跳（`agentSelectionE2E` C3/D1 与 `executionDriverE2E` R1 三个中断点，均是 release-only）。合后实际产品树再跑预算受影响门：387 文件 3,770 过、0 跳，30 个延后均已包含在合前直接补验中。构建 RC0；另有两条全 Web 单次跑的负载时序红（`agentTranscript.test.tsx`、`memoryApp.test.tsx`），仅失败文件重跑 14/14 过。spec/plan `2026-12-22-budget-wait-freshness*`。
- **#764**：无 `bin` 的 stdout 断言真实分类器候选，见主题 `test(control): qualify a narrow CLI stdout smoke candidate (#764)`、未合入。隔离候选 4 文件 107 过、4 条分别变异见红；未接生产导入、个人确认和执行／验收证据。旧 schema 30 制品的严格计划 reader 实测拒新键，先选并证明兼容旁路或格式围栏和显式恢复，不能只合分类器就关 issue。`2026-12-22-confirmed-smoke-evidence-design.md` 及同名 plan 已在本地 main。
- **SyncSkill #758** `fix(sync): require current remote evidence for baseline updates (#758)` 与 `fix(sync): bind cross-server pushes to verified winner content (#758)` 已快进本地 main，spec `2026-12-22-sync-observation-authority-design.md`。远端不可验证具名跳过，缓存不是基线重记证据，已有链接保留，不误造新链接；健康兄弟项正常推进。跨服选择与胜出端观测摘要绑定，后续发现赢家不可验证就停止尚未执行的落选端传播；已证过的较早项不回撤。不加扫描往返，不改盘上 v1 形状；不清存量 `.git`、不追改旧基线或承诺混版并发原子性。最终候选 build 和隔离默认门 104 文件、1,348 过、1 条既有 Node 选项条件跳过；未连真实远端技能服务。合后四个相关文件 184 过；本轮普通推送已完成，未部署到真实设备。
- **ccmem**：`test(eval): verify the actual Orca memory scope boundary` 已合本地 main。合成配对实际验证外侧 CLI 两路输出均含全局项，Orca producer 两路均不交付它，且无关 ranked goal 的正确结果是 `none-selected`。候选隔离默认门 2,022/2,022，合后直接真实消费者夹具过。只是验收证据，没删 replay 的复制规则、没改 hook 时钟或模型默认。真实 #761、12-26 后 S1 待验。ccloop 只滚动交接，无产品改动，Orca pin 仍 `8f520378`。
- **真实环境**：本轮只读面板仍跑 schema 29；没有部署、迁移、付费或真实回收。`orca auth status` 确认 person token 过期。#717/#762/#718 真 fan-out 等人登录，再核确切制品与预算；#725 当前磁盘报告有 16 个制品、合计 1.8G，只读不触发裁剪，下次真实构建/切换后再验，不能由日期直接断言释放量。

### 3.上一轮（2026-12-21 第九轮，会话 `cccf6387`）—— 续跑与组账、可执行的限额指路、系统审查、跨仓反馈

- **人裁**：按建议与独立 spec 复审推进；本轮授权改必要判据、本地快进 main、按授权推四仓及必要付费。`orca auth status` 现见 person token 12-17 到期，本轮未起真实 fan-out，未调用付费 provider。测试者台账 27 条开放正文可读，`issuemd check` 因归档／导出附件缺失退出 3；未改台账。
- **#762**：`fix(budget): book a resumed work attempt once (#762)` 及相邻修正只改 Orca 的组账。已证同 attempt 续跑保留 ccloop 原始额度、累计、证据和独立 session，认领、实际扣账、释放和守恒都用组的新增 attempts。合法未启动可按保存的来源重领；旧 29 未启动的真实预留只计一次并按证据换账，未冲销历史重复扣费。**schema 30 是格式围栏**：29→30 只改标记，无业务行重写；旧 29 制品不能原地打开新库，回退需明确恢复兼容快照。spec／plan `2026-12-21-resumed-attempt-accounting*`。ccloop pin 不变，真实配对未跑。
- **#718**：联合试算使用最终建议值，不是逐 run 的旧公式；外层 cap 不足时不承诺 `set-limit` 能续跑，CLI／直接读和恢复说实际受什么限制。非 token 承诺也联合扣减，共用 #762 续跑计账。跨组／周期变动还不能保证立即使所有旧增量看板卡失效，直接读是当前状态。预测只决定建议值不保证总成本，LLM 估算退役仍有效。spec D3、plan `2026-12-21-joint-cap-recovery.md`。
- **#763/#760/#764**：criteria-review 不再停在普通任务的半额线，尊重自身批准额度，耗尽写 `unfinished` 并保留原旗。模型审查在打开时绑定来源与操作者，按实际 confirm 拒因显示，终态草稿不再给普通人工 confirm。已有 findings 发布竞争仍是后续。#764 修复确切 Node 语法操作数和有冻结 `bin` 证据的 smoke；真测试变化保护不松，原测试者检出不在，未证明无 `bin` 的字面 smoke 能分类，保守留下。spec `2026-12-21-check-evidence-and-automated-review-design.md`，三个子计划各自留判据。
- **其他 Orca**：#756/#757/#759 已有旧组卡片、时长、中英文来源与无附加 proposal 查询的判据。#725 新清单有自动／具名身份，旧不明副本保留，生成名空间拒显式占用；不承诺与旧清理程序混用安全，不在真库上操作过。选择器只缩窄可证明的 `gate:perf` 别名范围，真实树副本 dry-run 只改已知脚本 1，改依赖 1,149 选中＋47 延后；分裂暂存或未知脚本保守。新根清单参与绿色缓存键，旧键会自然失效一次。选择 dry-run 不等于执行测试。
- **两边仓**：ccmem #761 严格旧库规则输出不再写父列，单簇去重、合成与缓存一并提交；同租约精确重放和生产真跑未做。并发全套出现 hook/failover 时序红，最终完整串行门 2,022/2,022（`/private/tmp/ccmem-1221-weekly-serial.N1BX1l`）。SyncSkill #758 切断新安装与传输 `.git`，存量污染具名保留，不自动改三方基线；最终 build/typecheck 过，单元＋集成 104 文件 1,329 过／1 跳（`/private/tmp/syncskill-1221-milestone-final.lrgPqe`）。#629 原 ignored 根因已不在，正文字段实际分歧仍应冲突。无真实远端技能传输，也不代清用户备份。

- **Orca 门与制品**：冻结候选 `fix(budget): revive reparked continuations after proved no-start (#718)` 跑 `TMPDIR=/tmp ORCA_CCLOOP_BIN=/private/tmp/orca-pin-ccloop-1218/dist/cli.js npm test -- --base 053913eaf -- --reporter=dot --maxWorkers=5`，612 文件、5,245 过／4 跳，exit 0。3 项 `ccloopProtocol.integration` 缺专用 agents table 未启；`driverSkillsReal` 初门跳过，之后与本轮 SyncSkill build 的隔离配对 1/1。上一个候选有 4 条实红（预览严格 schema 两条、旧调试确认、Web 已验证指令判据），修正后以上整门绿；此前直接延后有一次缓存基线等待超时，单项在最终候选重跑过（重跑非整门）。最终同树直接跑完 110 个延后文件，1,587 过／9 跳，exit 0（`/private/tmp/orca-1221-candidate-deferred.KXuoBO`）；跳过没有算通过。日志 `/private/tmp/orca-1221-release-candidate-gate.e1sKa5`。独立 clone 完成 build、用**确切制品路径** verify，6630 文件与 manifest 一致。旧/新真实制品在 scratch SQLite 读回 29→30，回切旧制品于拍照及改指针前拒绝；生产未激活。证明日志 `/private/tmp/orca-1221-real-artifact-fence.jv1MlG`；变异均在 `git clone --local`，本轮选择器/旧预期、停泊 proof、ccmem 事务、SyncSkill 边界见各组临时日志，未改源工作树。

- **合入后复核**：四仓已本地快进 `main`。Orca 在实际合入版本的独立 `git clone --local` 副本上再跑受影响门，681 文件、6,401 过／4 跳，exit 0；合后延后的 41 文件全部包含在合前同产品树直接跑过的 110 文件中。门内跳过的 ccloop protocol 三项和 SyncSkill 配对一项，分别用 pin＋假 provider 以及新 SyncSkill 制品补跑通过（3/3 和 1/1）。这不等于付费 fan-out 或生产部署。
- **推送实际结果**：ccloop 与 SyncSkill 已正常推到远端并用 `ls-remote` 核对。Orca 与 ccmem 的公开出站检查因本地交接细节拦下，均只在本地 `main`，远端仍为本轮开工版本。未重试，也未改写历史。另加一笔删文字并不能阻止之前的提交被发布；下一步是由人确认脱敏发布范围与保留本地历史的做法，再推进。

### 3.上一轮（2026-12-21 第八轮，会话 `e0f05c56`）—— 测试者台账第六十三轮：退役 LLM 估算步骤、一条历史预测给组定价（#718 B2+）；产品读的读预算进 `npm test`（#646/#716）；测试快照不再遍历 release

- **人裁（本会话）**：全按 agent 建议走（含两处推翻旧裁定：B2 不等测试者跑 B1 就做；`estimates` 表删除）；授权改写判据、必要付费真跑（**本轮未用**）、本地合入、推四仓；`orca auth login` 与 #717/#718 真实 cap 停现场改到下一会话；`test-affected` 的 package.json 选择优化放下一会话（见 §4.0）。
- **#718 B2+（Orca 已快进 main 并部署）**：spec `2026-12-21-retire-estimate-history-forecast-design.md` rev2（独立复审 rev1：3 阻断 9 应修 7 小，全部采纳，§8），plan 同名；B1 spec §6 追加具名更正。实现由子 agent 分四段（预测／服务端与 CLI／Web 与生成物／迁移），整体独立代码复审 0 阻断 2 应修 7 小，修 8 条（M6 原说法不对，改核正确的不变量；M7 不改：导入时多一次有界历史读，与确认时相同）。
  - **估算步骤没有了**：任何导入都不再跑估算调用、不写估算行、不排 `budget-estimate` 唤醒；`ESTIMATE_GRANT` 退出默认额度（新组非 token 限额少 30 min／1 attempt／1 session；`legacyCarry`／`stripped` 组 token 限额也少 1M 加 20%）。删了 `orca group estimate`、`orca group apply-estimate`、`src/shared/budgetSuggestions.ts`、估算单次调用目的、估算停泊／重试／修复／超额增长、自动确认条件 7、schedules 规则 8、`estimate-in-flight` 等；面板删了建议列、采用、重新估算、估算列表、组级 estimator 槽。**保留**（spec D2，名字照旧，改名记为 §7 债）：所有单次调用的 `budget-estimate` 工作类型、面板默认 estimator profile／`estimateMode`、操作员级 estimator 偏好（需求澄清用）、`profiles.estimator`、历史 run 的 `phase: "estimate"`、outbox 的 `estimate-*` 记录（可读不写）。服务端仍接受 `proposal-set-agent` 的 `estimator` 槽与 `rolePreviews.estimator`（协议改动，未动）。
  - **一条预测**（`src/control/costForecast.ts`，`taskForecast`／`forecastNeed`）：确认时冻结的参照多了 `meanTokens`（≥5 个任务才有）；任务预测＝人设的数 → 本组已完成任务（≥3）的均值 → 仓库均值 → 仓库中位数；已超出的按已用两倍；未知用量的任务按已知部分作下界。组需要＝已用＋未完成任务的余量＋handoff 分配＋未用的 goal-review。出现在 `group import` 结果（选上限处）、`proposal show`／`group confirm`／`group show` 的 forecast 行、面板预算编辑器与组页、组视图与卡片的 `forecast` 字段（`expectation.expectedTokens` 语义不变；已完成／归档组的卡片不带 forecast）。上限低于它时 `limitCheck` 提示 `limit-below-forecast`（只提示）。撞组上限时唯一的 `set-limit` 取 `max(requiredLimit, forecastNeed)`，`raiseScope` 说明是「预计完成整组」还是「只让停泊任务继续」。
  - **迁移 28→29**：释放排队估算的额度（`budgetBalance.ts` `setCommitted`，与 `moveCommitment` 同一规则）、遗留 `budget-estimate` 唤醒标已投递、删估算 spend-cap 阻塞、`DROP TABLE estimates`。**有估算 run 在跑（活跃、阻塞或行状态 running／start-unknown）时拒绝**（`control-migration-refused`，点名组与 run 及阻塞原因，给出结算／停组／回退命令）：在打开库的只读探针里、写快照之前就拒；`orca release use` 切换前也预检，拒绝时不切换、不拍快照、不重启。开发机部署前现查：4 个估算都是 ready、无在跑。
  - **如实记**：F5 回放（测试者 `blocker-dogfood-20261217-1` 的实测成本、上限 4.5M、参照中位数 1.85M）里人工抬限从只看停泊任务时的 12 次降到 3 次，没到计划的「≤2」；拿到同组已完成任务均值后最多再抬一次（spec 性质成立）。原因是尾部任务 12.7M 远高于仓库中位数。参照只采 `done` 任务、偏低（spec §7 债）。
- **#646/#716（Orca 已快进 main）**：`tests/panel/readBudgets.test.ts` 用真实读路由、生产成员索引模式量产品实际轮询的读并进 `npm test`；删 `scripts/check-read-budgets.mts`（只在 `npm run gate` 跑、量的是产品不用的 `/summary`）。open-groups／overview／work-health-v2 在 12 与 60 个归档组时 SQL 与组体解析相同；单项目 group-history／task-history 一页在 12 或 36 个本项目归档组外加 24 个排在前面的他项目归档组时 SQL 相同（#716）。现测：生产模式 open-groups 4 与 120 个归档组都是 64 条 SQL，旧全量模式 61→177。`group-list-current` 仍逐组现读（有意：清单不信可能过期的投影），开发机 0.22 s，未改。变异 3 条全红。
- **测试快照（Orca 已快进 main）**：`tests/setup/relocateUserData.ts` 的 Rule 17 快照对 `panel/releases` 只记顶层条目（release 只读不再写，#725）。开发机 `~/.orca` 105,314 个文件里 99,559 个在 releases 下，一次快照 2.0–3.0 s → 24–44 ms（各 3 次，负载约 26）；此前负载高时 afterAll 60 s 超时让大批「断言全绿」的文件报红（本轮一次门 149 个、一次延后 60 个）。
- **门**：读预算分支 `--base main` exit 1 只有钩子超时、0 断言红 → `--rerun-failed` 149/149（**重跑**）；延后 473 个直接跑 413 过、60 钩子超时 → 重跑 57+3 全过（**重跑**）。快照分支门 exit 0（571 文件），延后 651 直接跑 650 过、1 个 `groupAcceptanceJudged` driver 等待超时（负载 18）单跑 4/4（**重跑**）。预测分支：第一次门 exit 0（root 117、web 231），延后 608 直接跑 608/608；复审修复后门 exit 1：`controlPollPerformance` 2 红（M3 修复让摘要解码了不该碰的 run，**真回归**，改为只解码计划任务的 run 后过）；再跑门 exit 0（root 647 文件 5,464 过 9 跳、web 231 文件 1,916 过），延后 90 直接跑 90/90。三支都是快进，合入后树与验过的提交相同，沿用门结果。变异：预测 22 条、服务端 8 条、Web/迁移 13 条、复审修复各条，均在 clone 副本里打红，还原后 diff 0 字节。
- **面板**：`npm run build` → `orca release build`（`2af21d6a4550-2026-12-21T09-46-01-823Z`，与上一个共享 6569 文件 162.3M）→ `orca release use --artifact newest`（快照 `control-2026-12-21T09-46-15-979Z.snapshot`，自己重启到 pid 66249）。previous `3a83bde82081-…`。`orca status`：schema 29、除 `work`（真实组在等人）外全 ok；`group show` 读回旧组「no history in this repository yet」。回退：`orca release use --artifact previous`（恢复迁移前快照）。
- **事故（如实记）**：①写 T1 检查点时把完整的门命令写进了草稿的 `measure`，检查点工具真的在主检出上跑了一遍门（exit 0），与别的门叠加把负载推到 70+；`measure` 只放轻量命令。②读预算分支的门在跑时改了检出（修 fixture），那次门作废重跑。
- **worktree**：本轮三支 Orca 分支均已合入，不带 force 删除，分支 `-d`。clone 副本在会话 scratchpad。

### 3.上一轮（2026-12-21 第七轮，会话 `ad3b363e`）—— 测试者台账第六十二轮：任务预期改由仓库历史给出、「超出预期」与成本离群用同一条规则（#718 B1）；ccmem 的 PATH 命令跟随 current，安装不再需要 sudo（#686）

- **人裁（本会话）**：全按 agent 建议走；授权改写判据、必要付费真跑（**本轮未用**；#717/#718 真实现场改到下一会话，需人先 `orca auth login`）、本地合入、推四仓。
- **#718 方向（agent 提出，人同意）**：LLM 给的每任务 token 估算没有信号——测试者 `views-dogfood-20261218-1` 6 个任务 Spearman −0.03（实际/估算 5–30×），开发机 4 组 11 个任务 −0.13（只读 SQL 现算）；按历史中位数作预期反而更准。人原先裁的「按账本校准、LLM 只判相对大小」被数据否定，改为 B1；B2（整体退役估算步骤，约 1,200 行 `estimate*` 模块）写进 spec §6、待人在测试者跑过 B1 一轮后再裁。
- **Orca 已快进 main**（spec `2026-12-21-task-cost-reference-design.md` rev2，plan 同名；spec 独立复审 rev1 2 阻断 7 应修 5 小，全部采纳；实现独立复审 0 阻断 3 应修 6 小，全部处理，记录在提交说明）：
  - 确认时冻结 `costReference {tokens, activeMs, n}`：本仓其它组最新 50 个完成任务的中位数（组按 rowid 倒序、组内倒序、`iterate` 读满即停；以前每次确认和每次可编辑视图都把整个仓库的 run 全解析一遍）；不足 3 个为 null。不再写 `expectationFloorTokens`。
  - 任务预期 = 人设的数（provenance human/system）｜`max(1M, 参照)`｜无（无暂停线，同 follow-up G §2.5）；模型或默认来源的 intent 不算人的数。冻结后不随同组任务完成而漂移（暂停线、claim 上限在两次决定之间不变）。旧组：有 `expectationFloorTokens` 的当作冻结参照；两个字段都没有但提案已确认的，保留 1M 默认（运行中的任务不丢暂停线）。可编辑提案的视图按已读的历史预览参照。
  - 一条成本规则（`shared/taskCost.ts` `taskCosts(runs, now, reference)`）：同组已完成任务 ≥3 时用它们的中位数，否则用冻结参照；3× 标记。Problems 行、`group brief`、`task show`、Web 与实时「超出预期」标记共用（标记还要求超过界面显示的预期；人设的数按 1×）。测试者那组重放：只标 T3（旧规则 5/6）。标记在 `saveRun` 之后算；读不懂或无用量的 run 被跳过，不让记账失败。
  - 视图：`expected.source`（intent｜history｜default｜estimate，后者仅旧版无限组）、组视图 `costReference`、`costOutliers[].basis`。CLI 文案按来源说；`apply-estimate` 的 `floorTokens` 删除，估算的 task token 写成「advice only」。
- **ccmem #686（ccmem 已快进 main，详见 ccmem §1.最新）**：`bin/ccmem` 经符号链接调用时 exec `<dataRoot>/current` 指向的那份；直接按路径调用跑自己。已有的 `/usr/local/bin/ccmem`（root 所有）不用改、以后切换也永不需要 sudo；`install claude` 每个链接各自写、一个失败不挡另一个；`ccmem install` 跑完所有计划项再汇总失败。开发机已无 sudo 跑过 `ccmem install`，六个面全部经过 current。
- **门（Orca）**：分支 `--base main` 第一次 exit 2：全部选中的测试都过（root 153 文件 868 过、web 46 文件 461 过），失败的只有 web typecheck（新测试用了无效的 category），修后重跑 exit 0（root 77 选中 435 过、web 461 过、0 跳）。被延后的 357 个文件合入前直接跑：357/357，3,741 过 5 跳（负载 28–89，33 分钟）。中途有一次门因「运行中输入变了」作废（边跑边修复审意见），不计。合入后 `git clone --local` 的 main 副本 `npm ci` 后 `--base 86bd90fe0` exit 1：root 414 文件 1 红（`debugRepro.test.ts`，超时，负载 16–42），web 46 全过；该文件 `--rerun-failed` 34/34（**重跑，不是门**）；合后门延后的 20 个文件都在合前直接跑过的 357 个里。变异 10 条全红（clone 副本，还原后 `git diff` 与 `--cached` 均 0 字节）。实现期间发现并修掉一个真问题：没有 `cumulative` 的 run 行（如测试里的 reconciling 兄弟 run）让 `groupCostRuns` 在记账里抛错（`driverDecisionsEmpty.test.ts` 在 main 过、分支红，修后过）。
- **面板（新流程）**：`npm run build` → `orca release build`（`3a83bde82081-2026-12-20T19-16-56-558Z`，与上一个共享 6623 文件 164.0M）→ `orca release use --artifact newest`（快照 `control-2026-12-20T19-17-15-933Z.snapshot`，自己重启到 pid 60564）。previous `9df9743adba7-…`，schema 28 无变更。部署后 `orca status` 除 `work`（真实组在等人）外全 ok；真实组 `group show` 读回 `expected.source` 为 `default`／`history`，无报错。
- **ccmem**：全量 2,018/2,018、变异 9 条全红；开发机无 sudo 完成 `ccmem install`。
- **未做（下一会话）**：#717/#718 真实 cap 停现场（要人先 `orca auth login`，约 2M token 的小 fan-out 组，一次验 #717、#718 与 B1）。B2 待裁。
- **worktree**：Orca、ccmem 各一支，均已合入，不带 force 删除，分支 `-d`。门、变异、合后门的 clone 在会话 scratchpad。

### 3.上一轮（2026-12-20 第六轮，会话 `63ee0d51`）—— 已压成结论（2026-12-21 第八轮，会话 `e0f05c56`；原文取本次提交的父提交）

- 命令行（检出，`npm link`）与面板（release）是两个版本：命令行不再为「较旧面板」留回退，面板缺路由时报「the panel runs a different Orca build」；`orca status` 按 `dist/build-info.json` 的 `treeSha256` 比检出与 release，不同就给部署命令。部署＝`npm run build && orca release build && orca release use --artifact newest`（`release use` 用目标 release 自己的 `panel restart` 重启在跑的面板；`--no-restart` 只切换）。spec `2026-12-20-one-installed-build-design.md`。
- 产品路径不读 `/summary`（只留作测试的完整状态读）；`group list --full` 与 V1 `work-health` 已删。`identifyPanel` 读 `GET health`。
- 教训：变异只在 `git clone --local` 副本里做（那轮在 worktree 里用 `git checkout` 还原时连修复一起还原了）。

### 3.上一轮（2026-12-20 第五轮，会话 `26f94fae`）—— 已压成结论（2026-12-21 第七轮，会话 `ad3b363e`；原文取本次提交的父提交）

- 开发会话检查点存在 `<git common dir>/orca/checkpoints/<run-id>.json`（0600，永不提交，worktree 共享）；脏工作区记录而不拒绝；`orca dev resume` 按 `writtenAt` 取第一个 head 在 HEAD 历史上的。阈值只在人的 `~/.orca/dev/level.json`（`ORCA_DEV_DIR`）。ccmem、ccloop 的 `.claude/settings.json` 带同一条水位 hook（没装 orca 就静默），三仓 Rule 6 统一（spec `2026-12-20-dev-checkpoints-outside-repo-design.md`）。
- `tests/scripts/testAffected.test.ts` 的夹具不再链真 `.vite` 结果缓存（以前 main 上 7 条一直红而门从不选中）。
- ccmem `install` 不带参数按 `readSurfaces` 依次修安装面——其「首错即停」与「bin 要 sudo」两点已被第七轮取代（见 ccmem §1.最新）。

### 3.上一轮（2026-12-20 第四轮，会话 `1b20109f`）—— 已压成结论（2026-12-20 第六轮，会话 `63ee0d51`；原文取本次提交的父提交）

- Orca 控制库的每份副本（迁移、carry-over、release 切换、无名 `store backup`）都是带 manifest、`store restore` 能恢复的快照，一条保留规则：最新 3 份自动＋最近 2 次切换＋调用方保护的；具名快照与人手文件永不删（spec `2026-12-20-store-copies-one-kind-design.md`）。`snapshotStore` 用 `wx`＋0600 预占文件名。代价：126 MiB 的库约 0.4–0.5 s，只在换 schema 或 profile 变化时付。升级前不用再手动 `store backup`。
- ccmem `admin migrate --dry-run [--json]`（复用 daemon 的 `pendingMigrations`，什么都不写）。
- #646/#716 的浏览器时延只能在测试者 200+ 归档组的机器上量。

### 3.上一轮（2026-12-20 第三轮，会话 `3f05b6b8`）—— 已压成结论（2026-12-20 第五轮，会话 `26f94fae`；原文取本次提交的父提交）

- Orca release 打包后文件只读，并与最新 release 同路径同内容（链接到手的 inode 哈希）的文件共享硬链接；`status --disk` 跨 release 按 inode 计一次（spec `2026-12-20-release-shared-files-design.md`）。代价：共享 inode 被就地改写会同时坏掉共享它的 release，只读把它变成「必须显式覆盖」。
- ccmem `release use/rollback` 切换前检查「切过去后还有没有地方跑别的树」，有就拒绝并给出确切命令；迁移备份默认留 2 份。「只有一种安装模式（全部经过 `current`）」是对的设计，dev 模式下 `current → checkout` 照样随 `git pull` 生效。
- ccmem daemon-applies-migrations C1 判据不再依赖墙钟。

### 3.上一轮（2026-12-20 凌晨第二轮，会话 `5eb5da52`）—— 已压成结论（2026-12-20 第四轮，会话 `1b20109f`；原文取本次提交的父提交）

- ccmem daemon 自己应用待迁移（升级不再等人跑 `admin migrate`），026 两个查询索引（#753），`diagnose` 的 `failures_24h`（#635）。推翻 12-19 夜「不为 #753 加 migration」的裁定：去掉的是人工步骤，不是安全性。
- syncskill #629：`resolveLinkedSkillSourcePath` 不认 git 源是**误报**；真缺口是 doctor 对旧 checkout 目录的提示顺序（`SOURCE_GIT_LEGACY_CHECKOUT`：先 `update`＋`link build` 再删）。
- Orca `status --disk` 的 other 行；`orcaRoot(env)` 是根目录唯一定义。

### 3.上一轮（2026-12-20 凌晨，会话 `c7baf892`）—— 已压成结论（2026-12-20 第三轮，会话 `3f05b6b8`；原文取本次提交的父提交）

- #670：自动孤儿回收只用一个时钟 `max(归档, 活动, 首次被发现)＋TTL`；registry 摘要守卫（开启后先等 3 天、会冻结 `seen`）已删，`readAutoState` 只读已知字段。
- ccmem #656 Rev7（每个 hook 都登记 transcript，sweep 补没有 Stop 的会话；不做单写者队列）与 #576（派生记忆继承父记忆一致的 agent）见 ccmem handoff。
- 该轮转给测试者的关闭／延后建议在本轮（`3f05b6b8`）重新复核过，以本轮给人的转发意见为准。

### 3.上一轮（2026-12-19 夜，会话 `720b1b8c`）—— 已压成结论（2026-12-20 凌晨第二轮，会话 `5eb5da52`；原文取本次提交的父提交）

- #670：run 已不在的 usage 事件在每次可写打开时删除（`migrations.ts` 的 `orphanUsageEventRepair`），gc 的 fkRepair 退役（面板回答保留恒空的 `fkRepair: []` 兼容旧 CLI）；doctor 对全是 usage→runs 的违规提示 `orca panel restart`。
- #751：`run show` 对附带记忆只说 `memory: N memories attached`；任务召回下空选择记 `none-selected`；ccmem 导出协议不动（Orca 对它是 `.strict()` 校验）。
- ccmem #752/#750 与 syncskill #629 按需重建 checkout 见各自 handoff。该轮「不为 #753 加 migration」的决定已被 `5eb5da52` 推翻（daemon 自动迁移）。

### 3.上一轮（2026-12-19 晚，会话 `ce93dd9a`）—— 已压成结论（2026-12-23 会话 `e9fcad69` 第二批；原文取本次提交的父提交）

- `orca gc --include-artifacts` 删的是**归档组过了截止期、人还能打开的历史证据**，不是垃圾；无人引用的 artifact 它从不删。#724 只让面板每天自动删「字节已丢」的行（一个谓词 `rowWithoutBytes`、一个删除器 `removeArtifacts`；没有任何行有字节时拒绝，因为那是丢了整个卷）。
- `orchestration set` 是局部更新，缺省字段保留当前值，服务端 `orchestrationCommands.ts` 是唯一合并处（#670）。membership index 设为 off 会真的删掉索引，重开走回填（#671）；此后不能再用「关掉索引」来观察写者，要开着观察。
- #657 只做「同一棵树内相同文件只发布一次」；调用方按自己点名的 id 存，不能跨 id 复用，读者一律拒绝硬链接。
- syncskill #629：git 源的 `path` 恰好等于旧布局位置时按 `"."` 读，只在内存里规整，不写回配置。
- 那一轮发现 7 条红判据从没被门选中（全是判据过期）：门没选中的文件红着不会有人知道。

### 3.上一轮（2026-12-19 下午，会话 `cacc0708`）—— 已压成结论（2026-12-20 会话 `c7baf892`；原文取本次提交的父提交）

- #749：Board 的 needs-you 理由就是服务端 Overview 的第一条 problem 行（`collectGroupAttention` 算 `needsYouStep`，`web/src/StepReason.tsx` 同一措辞）；confirm wait 只有 `src/commands/confirmWait.ts` 一种措辞。
- #748：每个 task run 的 `drive.memory` 都会记录（attached／error／`none: <原因>`），`run show` 会显示（spec `2026-12-19-run-memory-state-design.md`，#751 又改了一次措辞）。
- ccmem 周矛盾审计从代码退役；约束漂移改为 daemon 启动时自动修复（细节在 ccmem handoff）。
- 坑（仍成立）：worktree 里给 `node_modules` 建了软链后不要 `git add -A`，忽略规则 `node_modules/` 不匹配软链；那一轮曾因此把主检出的真实目录换成了软链。

### 3.上一轮（2026-12-19 白天，会话 `c918ac51`）—— 已压成结论（2026-12-23 会话 `e9fcad69` 第二批；原文取本次提交的父提交）

- 台账里写「本机」的读数都是**测试者那台机器**的，不是开发机的；`gc --include-artifacts --apply` 只在那台有意义。
- 水位阈值只要求写检查点，不是停止线；同一档已有检查点时 hook 静默（#709）。#712 的 git pre-push 拦截人裁暂不加。
- needs-you 只有服务端一条规则，读不了的组也算需要人（#668）。membership 设置每次现读，不用重启（#671）。
- `release use` 先自动做库快照，`activation.json` 记下是哪一份；只有「目标就是 previous 且更旧」的单步回退才打印恢复命令；被引用的快照不会被裁剪；`store remove` 删具名快照（#725，spec `2026-12-19-release-store-snapshot*`）。
- run 的记忆包只收目标项目的记忆（#700）：默认包以前对每个任务都是同样 15 条全局「跟人交互」规则，精度 0.18。没有项目记忆就不带，这是接受的结果。
- ccmem 周矛盾审计已停并从代码退役（2,735 条告警零确认）。

### 3.上一轮（2026-12-19 上午，会话 `ad13735d`）—— 已压成结论（2026-12-23 会话 `e9fcad69` 第二批；原文取本次提交的父提交）

- `npm test` 每次都跑 `check-imports`；基线只降不升。`repositorySettingsRecord.ts` 是 repository_settings 唯一读写者。
- id 解析只有面板的 `resolveControlIds`（精确优先，歧义 409）；所有「找不到」＝404＋`<kind>-not-found`＋exit 2（#732，spec `2026-12-19-panel-id-resolution-design.md`）。
- 读视图不拒绝：自身校验失败的 run 进 `unreadableRuns`，查一个 run 只校验那个 run；决策路径照旧拒（spec `2026-12-19-read-views-degrade-design.md`）。
- #720：每个任务落地成一个 squash commit，带 `Orca-Group/Task/Run/Attempt` trailer，`findLanding` 按 `Orca-Run` 找并兼容旧 merge 形状；每次发布前把 attempt 钉在 `refs/orca/runs/<runId>`；撤销用 `git revert`（spec `2026-12-19-squash-landing*`）。
- #721：需求评审能解释的测试改动自动放行，规则只在 `reviewTestChangeDecision`；取代「只能本人批准」，不加 revoke 动词和开关（spec `2026-12-19-review-accepts-test-changes*`；12-23 又由 one-reader 收紧，见 §3.最新）。
- `a3-20261120` 的两次调用读不了是 #604 之前没有 priorAgentSlots 的历史；12-23 的 #766 起按 run 自身冻结的 agent 读。

### 3.上一轮（2026-12-19 凌晨，会话 `d82914f6`）—— 已压成结论（2026-12-23 会话 `e9fcad69` 第二批；原文取本次提交的父提交）

- 证据引用只由 `archive.ts` 的 `evidenceRowState`／`resolveEvidence` 判：行被删与字节不在都算缺失，只有哈希不符才拒（#723）。
- checkpoint 的身份就是它存储的字节，`persistCheckpoint` 是唯一写者（#717，`committedCheckpoint.ts`）。
- ccmem 抽取输入＝用户 prompt＋agent 正文，不收工具调用、结果、thinking；游标不丢内容。#719 按设计关闭：requirement 是唯一来源，不往组里复制。
- brief 不读整组 results；通用文本视图不截断；人类可读时间都走 `isoTime`。

### 3.上一轮（2026-12-18 深夜，会话 `952abb46`）—— 已压成结论（2026-12-23 会话 `e9fcad69` 第二批；原文取本次提交的父提交）

- 自有存储保留由 `ownedStorage.ts` 声明；发行制品的保护名单在 `releaseRetention.ts`：最新 3 个，外加 current、previous、已装服务、运行中面板、激活中目标、3 天内当过 current 的；按 realpath 比较；current 解析不了就不剪，剪枝失败不影响 build/use（#725，spec `2026-12-18-owned-storage-retention-design.md`）。
- 组的预期用同一规则（`groupTaskExpectations`），轮询不得按任务读记录（曾把读次数从 46 推到 86）。
- ccmem 后台 `claude -p` 全部隔离（`--safe-mode` 等），模型跟随当前 provider、不钉死；每次 $0.015–0.074，此前约 $0.36–3。

### 3.上一轮（2026-12-18 晚，会话 `c371d66d` 第二批）—— 已压成结论（2026-12-23 会话 `e9fcad69` 第二批；原文取本次提交的父提交）

- #670 孤儿回收（spec `2026-12-18-orphan-gc-design.md`）：手动 `gc --orphans`＋自动 TTL 30 天，每天最多一轮。注册表只认面板启动时的 projects 文件加已挂载仓库；`--repo` 面板一律拒绝；归属解析不了、有未知用量、仍被引用或在 hold 里都保留；先删文件、行最后删，导出留 `<stateDir>/orphan-reclaim/`。`git worktree remove` 中途退出可能让组卡在 `file-held`，要人处理。
- `textstats-paid-20261203`、`wordkit-paid-c9926f89` 是已移除项目的付费验收证据，会按这条规则自动回收；要留用 `orca orchestration set --orphan-hold <id>`。
- #678：78 次带日志的运行里 3 次红，都在主机负载约 100–170 时，全是 C1 启动 10 s 超时；空闲串行 20/20 绿；没有目录竞态、没有泄漏。
- Qoder 的 git 钩子已改名 `*.qoder-backup.20261218`，改回即恢复。

### 3.上一轮（2026-12-18 下午，会话 `c371d66d` 第一批）—— 已压成结论（2026-12-23 会话 `e9fcad69` 第二批；原文取本次提交的父提交）

- #717/#718（spec `2026-12-18-funding-derived-cap-wait-design.md`）：被组上限停住的任务，每个 driver pass 和 set-limit 都用 `jointFunding` 重判；资助得起就同 attempt 续跑，不问人；组级只有一个 ask（`groupCapWait`）。后来的预计值与抬限改动见 12-21 两节。
- #668：`budgetWaitOf`／`groupProblemsOf` 是服务端唯一推导，CLI 只渲染。#716：group-history 按 Tasks 的归属规则过滤，Board/Requirements 没有改走 task-history（卡片字段不够）。
- 推送：github.com 解析到本机代理 198.18.x，间歇 `Connection closed`，重试即成；这与 Tier 0 闸门、自动模式拒绝是三种不同原因。闸门解析不了 `git -C $VAR`，要用字面路径、一条命令一个 git 动作。
- 坑：在 web workspace 里单独 `npm ci` 会冲掉根依赖。

### 3.B 仍成立的结论（按主题；2026-12-18 会话 `c371d66d` 从 2026-10-18 → 12-18 各轮压成）

> 每条后括号是出处：spec／plan 路径（`docs/superpowers/{specs,plans}/` 下，省略前缀）、提交主题行或会话短 id。**比 3.最新 旧；冲突时以 3.最新 与代码为准。** 标「未现核」的是压缩时没能廉价核实、按 Rule 13 保留的。数字（时延、SQL 次数）都是当时合成负载下的读数，不是线上值。

#### B1 预算／额度／续跑与 group cap（#717/#718/#709/#478/#479/#432/#513 谱系）

- **现行规则见 3.最新**：group cap 停泊每个 driver pass 按 `jointFunding` 重判（spec `2026-12-18-funding-derived-cap-wait-design.md`）；`continueGroupCapStops` 已删。被取代的链：12-17 候选 `fix(control): reuse settled capacity for eligible ceiling waits` 复审拒合、不在 main → `2026-12-18-unified-budget-admission-design.md`（只剩「parked 能否继续与 claim 同一资助判定」这一中心规则仍成立）→ funding-derived rev2。旧拒合理由（worker profile 漂移遗留 start wake、`maxRunningGroups=1` 时占满唯一名额、v2 `attemptRef` 能力退化须在 claim 前具名拒绝）可作复核清单（未现核是否都有判据）。（ac5a8726、2ccd35ef）
- **#718 读侧**：同一次同步决策内 `jointFunding`（`src/control/fundedAllowance.ts`）按 scope/period 复用定义、用量、承诺；下一笔仍重取事实；分摊顺序、有符号余量、排除组、未知用量持有不变（`perf(control): share cap facts within each budget decision (#718)`，plan `2026-12-18-budget-cap-fact-reuse.md`）。单次预览只做一次联合计算、用任务自己的报价比较、不假设均分（`fix(budget): project funding once and compare each task with its own offer (#718)`，spec/plan `2026-12-17-reusable-budget-capacity-*`）。
- **#717/#721**：`task continue` 先验已提交文件、所属 run 与等待，再指向原 `set-limit` 或 `decide-usage`，不替人改额度；allowance wait 不注册为 held handoff；额度休息只认未来、可解析的恢复点，否则原退避，不猜周期（`fix(control): guide budget-stopped work and bind acceptance advice (#717 #721)`，spec/plan `2026-12-17-budget-friction-and-quota-recovery*`）。
- **方向裁定**：Orca 管工作的暂停／归属／续跑，不做 provider 订阅台账、不预测额度余量、不依赖 Magpie；普通需求缺省 `tokens:null`，不限组没有任务暂停线。（24e513fe）
- **#709**：T1/T2 是模型窗口的比例（`fix(level): default T1/T2 to shares of the model window (#709)`），开发会话 70%（`chore(level): give development sessions a 70% window budget (#709)`）；数值看 `.orca/level.json`／`src/level/config.ts`。
- **#478 撞 ceiling 保留工作**：ccloop 给可续跑 ceiling 停止附 allowance continuation，Orca `settleCeilingStop` 用 `validateAllowanceCheckpoint` 校验后续跑；续跑从被打断阶段、在保存的树上接着做、不多扣 attempt（`resumesAttemptOf`，控制器裁定，见 §八）；task 停在 group cap 时出口由 `groupCapRaise()` 给出具体数值；只有 task token 真用尽才给 ceiling top-up（spec/plan `2026-11-25-ceiling-stop-keeps-work-*`；`fix(control): offer ceiling top-ups only when task tokens are exhausted (#478)`）。残余：A2（多目录 snapshot v2）被拦时谱系少计一次 attempt；brief 仍按 run 计 `usedAttempts`。（5d3d0c09、c9926f89）
- **#513**：auto-continued 后 grant 被越界清零报 `live-ceiling-stop:grant-exhausted`，出口 `task retry --work`；不自动补 token（「自动发钱」是 policy 项）。**#528**：ceiling 重试建议先补赤字再留一轮历史均值，从不自动发放。（63396468；`fix(control): account for overshoot in ceiling retry guidance (#528)`）
- **#479**：平分不改；只在「已声明分配之和 > 限额」时拒确认，`--accept-shortfall` 放行（Web 有勾选框），Orca 自己的确认豁免；brief `budget-headroom-zero:<n>`、预览 `budget-slice-zero`。（5d3d0c09，#212 spec Correction）
- **#432**：停在 pause line 的 task 只有 person 能 retry（agent 拒 `usage-stopped-needs-person`），保留被停 run 的工作。**#437/#438**：追加的 ready fix task 统一用 allocationCommitment 计 grant；卡片／brief 的 `reservedTokens`／`headroomTokens` 同出 `groupHeadroom()`。**C-1（人同意）**：socket agent 单次调用 `charge-remaining-grant` 超 250,000 token 拒 `large-charge-needs-person:<n>`。（3.0 / 5d3d0c09）
- **预算模型（G/H 轮）**：组上限是硬的，任务额度只是预期，另设暂停线；不限额组里估算只作预期（服务端拒 `estimate-advisory-in-unlimited-group`）；无完整 checkpoint 的续跑「从头重跑」并照说；`recovery list` 给 `blockedRuns`／`capBlocked[]`。（spec `2026-11-12-tester-followup-g-design.md`）
- **未知用量**：有限组可显式 `--acknowledge charge-observed-floor` 按下界结算；soft（`limit.tokens` null）下单次调用按下界记账标 `usageApproximate`，loop run 由 `settle-approximate-usage` 每轮自动结算（spec `2026-11-03-soft-mode-approximate-usage-design.md` §7、`2026-11-06-soft-mode-loop-run-settlement-design.md` §6）；`release-known-zero` 只在 ccloop `usageKnownZero:true`＋累计 0＋封存 proof 时允许，否则 `known-zero-not-proved`（#210/#215 选 A）。
- **agent 的额度权限**：`orca group cap <g> --tokens <n>` agent 只能调低（`proposal-edit` 的 `capOnly`）；`set-limit` 与普通 `proposal-edit` 只有人；人随时可加额度，agent 在全局 `agentTopUpCap`（只有人能设）内可加；`task retry --work`（表 `work_grant_top_ups`）对 `finite-legacy` 拒 `retry-top-up-unsupported:finite-legacy`。（人裁 2026-11-05／11-08；spec `2026-11-07-verify-only-work-top-up-design.md` Correction 2）
- **人裁保留**：#145/#160 未估算任务带 `complex-1m-default`＋`tokens:null` 仍可 confirm、只打提示（`tests/commands/unestimatedDefault.test.ts`）；#174 criteria-review 判官在源上限 null 时拿有限额度——默认已改 1M（`CRITERIA_REVIEW_TOKEN_BUDGET`，#485，94b2f66d），真实限费另立设计；#212 claim 仍按 headroom 均分，只加只读 `funding-preview`；#224/#266 确认时写一次 `expectationFloorTokens = max(1M, 本仓历史中位数)`，人设 tokenIntent 不抬；#173/#224/#266 估算历史中位数只提示（`src/control/estimateHistory.ts`）；#291 `fundingPreview` 点名阻因，只改显示层。
- **估算指令**：v3＝ledger 口径（input＋output＋cacheRead＋cacheWrite），v4＝v3＋实测 framing（单次 plan 约 43k，单任务下限约 90k，n＝同机两次），wire 不变；超限只警告；不限 token 组导入／接受时不自动估算。
- **启动与槽位**：组 `done` 由 pump 写；只有有活的组占槽；满上限时显式 start 排队 `queued-for-slot`；人创建的不限 token 组 `autoConfirmUnlimitedPass` 自动确认开跑（spec `2026-11-05-review-exit-over-grant-start-queue-design.md`）。
- **`requirement open --limit`** 接受部分预算，缺的维度取 `REQUIREMENT_LIMIT_DEFAULT`；`requirement accept` 抬高人设 limit 属设计（N1 spec §9.1），回执带 `limitChange` 与改回命令。（f2558b8e）
- **context hand-off 自动续跑**最多连续 3 次（`CONTEXT_CONTINUATION_LIMIT`，`src/control/contextContinuation.ts`），超过 held 为 `context-continuations-exhausted`；只在可选 token 策略下生效；每次续跑花一个 attempt（spec `2026-12-09-context-observation-and-handoff-delivery-design.md`）。上下文观测已激活（driver 调 `acceptContextObservationInTransaction`；realtime profile 未声明窗口时 confirm 拒 `context-window-undeclared`；示例 `docs/examples/profiles/worker-context-realtime.json`）。**付费真跑没有**（见 B13）。（20e64d09）
- **Codex 只是响应后软停**，任何地方不得许诺严格封顶（spec `2026-11-16-budget-confidence-proposal.md`、`2026-11-14-codex-live-usage-design.md`）。

#### B2 窄读与读路径性能（#646/#716/#648/#645/#672/#649/#650）

- **#646 已合切片**：快照内复用 debug inventory；full/forced 只枚举一次 summary group id；`runs_by_group` 索引（`perf(control): index historical runs by group (#646)`，不升 schema）；debug 按父组读（`perf(control): bound debug inventory reads by their parent (#646)`，spec `2026-12-14-debug-inventory-read-boundary-design.md`；单纯 `json_extract` 草稿会漏记录，不得用）；`status` 一次读 socket-only V2、只在规范路由缺失时回 V1、不持久化 status、V2 不报历史总数（spec `2026-12-13-current-work-health-design.md`，plan `2026-12-14-current-work-health-activation.md`）；默认 JSON group list 窄化（`group-list-current`，`--json --full` 保留旧输出；spec/plan `2026-12-16-narrow-group-list*`）；Tasks 窄历史默认开（合同 `src/contracts/taskHistoryProtocol.ts`，保留 opt-out 旧路径；spec `2026-12-17-scoped-task-history-design.md`）；`fix(web): ignore history responses from a retired app or epoch (#646)`；Board/Requirements 与单组读见 3.最新。
- **#646 契约边界**：缺 canonical plan 的归档组不计入 V1 总数但其 blocker 仍算 ⇒ 不能拿 membership 计数直接换现有语义；坏历史的精确诊断也不能用 membership 代替；「total 改 open」提案已撤回；权威计数与展示计数冲突时走版本化方案，不加第二份全量缓存（spec `2026-12-13-summary-inventory-read-scope-design.md`、`2026-12-11-cli-open-read-cost-design.md` Correction）。`work-health`（summary＋recovery）是主导成本（`docs/research/2026-12-12-work-health-cost-readout.md`）。窄 evaluator 未切、持久 status 表未建（spec `2026-12-13-group-status-boundary-design.md`）。
- **#646 真浏览器／部署时延没有数据**，人裁交测试者复核。（d7b3d5、93b2c0）
- **#648**：`status`／`group list` 文本或 `--fields` JSON 走 socket-only 紧凑投影、复用 V1 校验；只有老端 `404 route-not-found` 回退一次；截断回复明确报错。（`feat(cli): compact group list responses over the control socket (#648)`、`fix(control): keep work health socket-only and reject truncated replies (#648)`）
- **opt-in 路由**：`/open-groups` 含 `removedGroupIds` 与损坏 mark 诊断；`/group-history` 是 BINARY keyset、每页 ≤128 组＋1 lookahead。open 增量游标 `(epoch, generation, changeSeq)`，generation 取 `PRAGMA data_version`（`src/control/openCursor.ts`）；Web 2 s tick 读 `/open-groups`，开关 `OPEN_READ`（`web/src/controlState.ts`，现 true）（spec `2026-12-08-open-group-deltas-design.md`）。陷阱：`archiveGroup.ts` 会标记 body 未改的来源组、`recordPrune.ts` 可更新 canonical snapshot ⇒ 不能把 `projectionSeq` 当全部诊断的水位；不能拿全局 `changeSeq` 与组 `projectionSeq` 比（未现核）。
- **membership 索引**：设置 `orchestrationSettings.membershipIndex`（缺省开，显式 off／读不出算关；`orca orchestration set --membership-index on|off`）；health 的 `membershipRead` 报 tri-state `configured` 与当前生效的 `readMode`（#671：每次读现读设置，改设置不需重启，`restartRequired` 已删）；关掉后 dirty 每组最多一行，重新打开时排空；退出走离线 `orca control membership-exit`（默认预览，`--apply` 只在 rollback-journal 库、服务锁内单事务）。旧 GC 会把未知表上的组判为 held（`docs/research/2026-12-05-membership-rollback-results.md`）。
- **读路径去平方**：请求级只读 memo `src/control/readScope.ts`（写事务 BEGIN 前丢作用域；`readScope` 必须保持零依赖叶子）；读预算现在是 `tests/panel/readBudgets.test.ts`（随 `npm test`，按 SQL 次数／组体解析次数钉 detail、acceptance、health 与产品实际轮询的 open-groups／overview／work-health-v2／history 页不随历史增长；2026-12-21 会话 `e0f05c56` 取代 `scripts/check-read-budgets.mts`）；`readConfirmedTaskExecution` 每次同步读只验一次组；`/api/control/health` 是有界读。
- **#645**：group body 写入与投影失效同事务；debug 组开／结算同事务更新自身与来源组投影；savepoint 回滚后投影登记保留。
- **#672/#674**：pump 两次扫描排除已保留的终态组（`perf(control): exclude retained terminal groups from two pump scans (#672 #674)`）；bench 量真实 `projectTargets`。**#649**：driver `SCAN runs` 当时判不必加索引；预览与旧 round 执行拆开；生产 pump 已提取；close 时退役并排空 runtime pump；混合访问次序冻结。pump 修复只覆盖 runtime pump，完整请求所有权等另证（spec `2026-12-05-panel-lifecycle-ownership-design.md`，未现核后续）。**#650**：`IS NOT NULL` 要稀疏部分索引，多数行满足的 `IS NULL` 加索引也不会有界。
- **schema 28** 给 `outbox`／`scheduler_wakes` 加 `WHERE delivered=0` 部分索引（判据看查询计划，不看墙钟）；读路径部分索引在 `migrations.ts` `readPathIndexes`，开库时幂等创建。
- **#393/#399**：summary/overview 每请求每组只读一次（`GroupSourceCache`）；overview 支持 `sinceChangeSeq`；隐藏标签页停轮询；静态资源 gzip。`GET /api/control/runs/:runId` 轻量读（#374c）。
- **按数字关掉、带重开阈值**：readGroupFacts／S4、REGISTRY 行、webService 拆分——人的真实组数下冷 p50 > 100 ms、增量 > 10 ms 或负载 ≤10 时每组 > 25 条 SQL 再开（spec `2026-12-09-spine-remainder-design.md` §11、§13）。CLI 冷启动判据 `tests/commands/startupLoadSet.test.ts`。
- **其它性能切片**：agent 目录按需读（`perf(flow): read the agent catalogue only on demand (#644 S14-1)`）；host identity／start time 每进程读一次；登录 scrypt 上 threadpool；归档发布 safe-batch（先全部 stage、并发 fsync、rename、一次根 fsync；spec `2026-12-09-archive-publish-cost-design.md` §8；文件布局方案否决——4 个生产 reader 有 2 个会断）。ec0b2db0 复审提的三条竞态（parked 恢复后 pause 与 dispatch 之间、effect 已落库却记持久拒绝、同 commandId 并发 start）未见声称已修（未现核）。

#### B3 状态／attention／问题单一来源（#668/#667/#552/#543/#719/#721）

- **单一来源**：「需要你处理」服务端唯一规则 `PROBLEM_KINDS`，summary 带 `needsYou`（K2）；#552 加 step kind `confirm-review`（`PERSON_CONFIRM_CODES`），`status.ts` 只按 `needsYou` 计数，看板卡进 Needs you 列、按钮跳到组 preparation 区，不做卡上一键确认；#668 服务端 `budgetWaitOf`／`groupProblemsOf`（3.最新）。
- **#668 V2 `status`** 不从原始 blocked/stopped/refused 或派发锁推断「等人」，只报确定的 `needsYou`、确认等待、可读恢复 blocker；检查不完整另报；V1 字节语义不变（spec/plan `2026-12-17-current-work-action*`）。Overview 逐组生成 attention rows、评估成功后才发布；同请求同 defaults 的确认检查只做一次（`perf(panel): classify attention within each group (#667 #668)`、`perf(panel): reuse the observed draft confirmation within each request (#668)`）。**余项**：Web Overview needsYou 收敛到 groupProblem（3.最新）。
- **#543**：recheck 提示可直接运行并区分分支 tip 与交付提交（`fix(cli): make acceptance recheck advice copyable (#543)`）；Board 诊断只显示一次。同次组验收只复用同树、同 setup、完全相同命令，不跨阶段复用、不加通用 flaky 白名单。**#539**：不做持久 known-flaky 声明，改逐 run `accept-attempt --accept-red`（人裁，94b2f66d）；仍缺原 runner、完整 TAP 和绑定回执，不能用合成材料补。
- **#719 仍开放**：须保留其它 task 同命令确认失败与组级验收红；旧命令键可能截断，当前合同不能替旧 run 授权；不从 `verificationNote` 或自然语言猜权限；`2026-12-18-baseline-evidence-and-policy-design.md` 不在 main（只在预算候选工作树）。（ac5a8726）
- **#721**：审批命令带完整 tip/digest 与 `--as-person`；占位符由服务端单一来源输出（偏离 12-17 裁定，人已接受）。**#609**：`src/control/asPerson.ts` 唯一 helper，`tests/control/asPerson.test.ts` 扫字面量缺 `--as-person` 即红。
- **#616/#618**：`groupBriefV1Schema` 带 `explanations` 不能 strip；group show 与 brief 的 `--json` 形状都不改（共用 zod schema，summary 键 ⊆ brief 键），show 是 `.body.summary.acceptance.tip`、brief 是 `.body.acceptance.tip`。
- **#468/#611/#523/#512/#497**：status 在 artifacts ≥1 GiB 时 warn（面板每 15 min 写 `<stateDir>/artifacts-size.json`，status 只读缓存）；`service-code` 行分报 `dist-stale`／`panel-stale`；Web bundle 用 `web/build-stamp.mjs` 的 sha256 比内容；`displayRunState` 把 `settled` 投影为 `settled-succeeded`；组名前缀解析读 `GET /api/control/group-ids`。
- **#564 Phase 1**：只读 `suite-count-evidence`（`src/shared/suiteCountEvidence.ts`）显示「计数完整性未验证」，不改判定；Phase 2（可信零计数阻断等）未实现。**#605**：最终失败的 required check 命令只在 collector 接纳完整 verification 时展示，按 `drive.finalAttempt` 读（spec `2026-12-01-final-required-check-command-design.md`）。#604／#603／#599 的出口与文案规则见各自 issue（3fed6364）。
- **#434**：working-tree 只有真写了才算交付；`delivery-blocked:<scheme>:<code>`；`localDeliveryCaughtUp`。**#467**：settle 时把仍 ready 的 ladder/judge 组推到 review。**#341**：已有失败四层（clarify v4、表 `base_check_results`、`brief.knownRedAtBase`、Problems 三个答案）。**#313**：缺 `liveCeilingStop` 的旧行停 `live-ceiling-usage-unknown`，不发明零用量。
- **handoff-stop**：`saveHandoffRequest` 在请求结算同事务把 handoff-request outbox 行标 delivered；`deliverHandoffStop` 已删（#170 旧「src 无消费方」结论作废）；recovery 的可选 `handoffOutbox` 分四类。group reader 按行 `id` 给 work 行建索引；wrapper schema 漂移答 `recovery-blocked`。（`fix(control): mark a stop's or context's handoff-request row delivered when its request settles (#644, #170)`）
- **close-run**：`orca group close-run` 是显式命令、不自动巡检；只收当前最新 `blocked/C` 非成功普通 work run，要原始 report、封存 stop proof、完整已知用量、无未决 handoff；用量未知拒 `run-closure-evidence:usage-unknown`（spec `2026-11-07-terminal-run-closure-design.md`）。权限人裁「暂时不用收窄」（Web member 与无 person token 的 socket 客户端可关）。

#### B4 验收、review 与 flaky（#544/#542/#548/#564/#498/#377/#365/#337）

- **flaky v1**：支持 node:test TAP／vitest／jest／pytest；红了整条原样重跑 ≤2 次，某次 exit 0 且失败测试都不归改动所有才放行记 `intermittent`；新测试自己 flaky 判 `intermittent-introduced`；有意放宽：生产竞态让未改动测试首跑红重跑绿会放行（spec `2026-12-02-test-outcomes-across-runners-and-flaky-design.md` §9）。实现在 ccloop `ccloop/test-outcomes`，Orca 的 `testOutcomes.ts` 已删；loop plan v5 带 `intermittentChecks:"rerun-v1"`。未做：面板展示 `checkOutcomes`；非 loop-plan 合同不带该字段（未现核）。
- **#544 评审证据**：每条必填 `checked`；禁止型判据 met 时列 `inspected` 原文；L1–L4 lint 不合格永不停组（重问一次，仍不合格标 unverified）；输出上限 `REVIEW_MAX_OUTPUT_TOKENS`（spec `2026-12-02-review-evidence-checked-design.md`）。仍是模型判断。**#689**：只认真实送出的 changed-file 列表、逐行核引文（spec `2026-12-11-review-changed-files-design.md`）。
- **#542**：`orca requirement amend-criterion` 人专用、只在 review not-passed 时、追加式；folder／多目录组无此出口（spec `2026-12-02-edit-accepted-criterion-lite-design.md`）；最后一轮有自由文本答案时排 `closing: true` 轮（spec `2026-12-01-final-answers-reach-criteria-design.md`）。
- **#548/#617**：共识时冻结 `deliveryOrder`（单目录 clarify v5／split v10，多目录 v2／split v7）；Delivery order 需要的边不列为并行候选，`--pair` 指向它拒 `draft-edit-delivery-edge:…`；判据 1、2 按 Rule 5 不做（spec `2026-12-01-delivery-order-at-consensus-design.md`、`2026-12-02-multi-dir-delivery-order-design.md`）。**#640**：只有明确肯定的 JS/TS 函数声明才能拦 accept，其余并列显示两种形状作 advisory（spec `2026-12-12-requirement-shape-gate-design.md`）。#551 点名全量测试而项目未设拒 `requirement-full-suite-unset:<suite>`。
- **套件计数与测试变更**：schema 27 表 `acceptance_suite_baselines`（kept 类，只能原地 UPDATE）；全绿 tip 任一套件调用少于基线一半判 failed（未现核此后是否原样）；任何对 base 已有测试的修改／删除使 acceptance 进 `test-change-pending`，`group accept-test-changes` 人专用并绑 tip＋digest（spec `2026-11-26-acceptance-baselines-and-test-changes-design.md`）。「零测试／无摘要即失败」不能按原形状上线（非 node:test 套件会永久假红）。
- **组验收基线（#377，人同意）**：tip 全量命令红两次时在组 base 重跑同一命令；base 也红记 `passed-relative`，base 绿记 failed；只分类全量命令（spec `2026-11-16-baseline-aware-group-acceptance-design.md`）。组级验收跑人采纳的全量命令（spec `2026-11-12-group-acceptance-full-suite-design.md`）；`orca group recheck|waive-acceptance` 每次独立 worktree。
- **完成态接受**：`accept-attempt` 接受 settled-recoverable/exhausted 与 blocked/E/succeeded，已落地记 already-landed（spec `2026-11-16-completed-attempt-acceptance-design.md`）。**P0 卡死 run**（spec `2026-11-17-stuck-runs-and-impossible-fixes-design.md`，人未逐条审）：判据按 fixableBy 分 work|plan|person，只有 work 开自动修复，全非 work 停 `not-fixable-by-work`；自动修复上限 max(2×源用量, 1M) 且不超源 grant；`orca run abandon` 人专用。
- **#365 working-tree 交付**：写进注册仓工作树不提交，逐路径按 (type,mode,oid) 守卫，人的改动一律拦；首次使用问人；项目默认只能由人设；与人存默认逐字节相同的组仍自动确认（改了已发布 H4，人已同意，会话 57896c64）。**#337**：folder／多目录组修复轮后仍不过记 noted、只许 review-accept。
- **no-change 与已存结果**：独立 checks 只有合同显式声明 `verification.commandChecksDecideGoal`（仅 command verifier／单仓／无 setup）时才可判完成；no-change undo 证明由控制器填，保留字串永不作数（spec `2026-11-08-omp-verdict-recovery-and-noop-undo-design.md` Correction 2）。可恢复的已存结果只有 `execution-complete-before-verification-v1` 与 `ccloop-execution-without-final-v1`；不放宽严格解码、不伪造 normalized hash（spec `2026-11-07-exhausted-attempt-recovery-design.md`）。

#### B5 ccmem（#694 召回谱系、#686、#656、#661、#698、daemon）——细节以 ccmem handoff 为准

- **#694 A（Orca 侧）**：纠正只从选定 ref 的确定 commit 取闭合、原决定和替代边，发送时过滤 `GIT_*`，单条拒绝不拦其它（spec `2026-12-16-landed-decision-publication-design.md`）。run 记忆用 `ccmem export --json --current-for-run`，只认 `orca-run-memory-v1`，旧 0.7 即使 exit 0 也记 `ccmem-run-export-unsupported` 并省略记忆 ⇒ **生产部署先更新 ccmem 再切 Orca**。任务排序记忆 opt-in `ORCA_CCMEM_TASK_RECALL=1`，只认 `orca-task-memory-v1`，默认不开。
- **#694 B／#656 不启**：旧 `save --replaces` 对受管行 exit 1 后新行已提交、`export --current-for-run` 同时返回新旧两行 ⇒ 按行围栏不构成接纳；v1 保持同步，不开第二 writer（`docs/research/2026-12-17-correction-writer-negative-qualification.md`）。`recordWriteHistory` 保持同步；持久 intake 前置是 writer-exclusion gate（旧 CLI、wrapper、loaded job、旧 hook 都不能越权），过不了就改服务身份或数据根，不长期双写（ccmem spec `2026-12-04-ccmem-durable-intake-design.md`，master spec §9.17.H）。
- **ccmem 召回系列已在 ccmem main**；大库超预算报 unavailable；「继续」没有可靠活动分支来源，不启用；Pi 任务谱系候选拒合（同 leaf 不能证明同一请求）；#699 Pi 1.7.0 的 `before_agent_start` 缺 `input` 来源。#696 评测重建：两候选大库饱和返回 0 行，默认不切（3.最新）。
- **#686/#685**：release 路由只读检查、改动前预检目的地、发布前核完整快照、`use`/`rollback` 不覆盖无法证明可恢复的旧 `.next`；现为 `<dataRoot>/current` 单链安装（真机迁移待人，§八）。实际加载身份、真机 A→B→A、断电、旧 writer 退场都没有证明。
- **#635/#661/#693**：只读诊断与有界 legacy schema 差异报告已合；真实库不修、不普迁；等测试者脱敏 DDL／verdict；#661 非加法迁移需单独授权。#593 stash 不应用。
- **daemon**：hook ready 慢的真因是 launchd 默认调度把 daemon 钳在 PRI 20（不是串行队列）；修复为 acceptor 线程＋准入队列＋协议 v2（`refused:busy`）、plist `ProcessType Interactive`、`claude -p` 用 `taskpolicy -c utility`、`embedding.ollama_keep_alive` 默认 30m（ccmem spec `2026-12-09-hook-service-concurrency-design.md`）。warm-hook 服务：0600 socket、100 ms 内不 ready 就 inline，`ready`/`go` 握手保证一条 prompt 不处理两次，回退 `"hook_service":{"enabled":false}`（ccmem spec `2026-12-09-warm-hook-service-design.md`）。LIKE 回退加 ESCAPE、去 `LOWER()`；trigram 帮不上 2 字 token，「做 trigram FTS 迁移」已证伪；BM25 CJK 排序未过「不变差」不合。
- **其他**：FTS 默认 AND、`retrieval.gate.lexical_rescue` 默认 true（#583）；失败切下一个健康后端（推翻 #445「只报不切」）；矛盾审计的规模／上限旧数字作废（现 `max_llm_calls_per_week: 100`、`neighbours_per_memory: 3`，周审计去留见 ccmem 写入收敛 spec Q5）；按签名阈值建议未实现；`ccmem install pi` 会写 `~/.pi`，留给人。
- **Orca 对 ccmem 的边界**：#417/#418 `work.memory` bundle 只在 ccloop 宣告 `features.memory:"v1"` 时发、上限 8 KiB／1200 token、dir 项目拒；run-outcome 回写走 outbox 默认开（`--no-ccmem-outcomes`）；`orca status` 的 ccmem 行常驻 warn（Orca 派出的 agent 不加载 ccmem hook）。（3.0，未现核细节）

#### B6 #644 四仓架构轮

- **权威链**：`2026-12-04-architecture-consolidation-design.md` → `2026-12-05-four-repository-master-design.md`＋`docs/research/2026-12-05-master-qualification-corrections.md` → master spec `2026-12-07-four-repository-refactor-master-design.md`（§9.14、§9.15 Correction、§9.16 G–H、§9.17.H、§9.18 按更正版读）＋ plan `2026-12-07-refactor-spine.md`；减法教义 `2026-12-06-evidence-led-retirement-design.md`（可退役单元成批推进、一批一评审）。
- **人裁**：优先级 性能 > 技术债少 > 算法好 > 好维护 > 代码量少；「代码减半」「100×」是方向不是验收线（ec0b2db0、8934914f）。四仓按权威边界：Orca 编排／结算／显式依赖／人闸，ccloop 单 run 执行与原始证据，ccmem 记忆与写入权，SyncSkill 技能版本与交付；删平行实现与重复见证，不删能力与边界。
- **明确不做／不重开**（除非新真实负载推翻）：R10-A 放宽测试缓存、R10-B 归档文件布局、R10-D 读命令收进描述表、S4 抽读取层、按大小拆 `webService`、commandScope 折叠、ccloop 账本换格式（同等耐久下没有速度可买）、ccmem 继续抠向量循环、SyncSkill 全局快照库、常驻 reader、跨报告批读、live collect 缓存、生产侧 git shim、ccmem 项目 key 缓存（project-key 缓存一次出错记忆就进错项目）。（§9.14 Closed、§9.16/E）
- **已落地**：旧 round 引擎退役（`refactor(scheduler): retire the legacy round engine and its dead helpers (#644 S5)`；`src/scheduler/run.ts` 等已删；`runPreparedRound` 只剩注释，plan preview 是唯一幸存调用者——旧「删除阻在不可变回退包」作废）；driver 4 个 crash point 判据 `tests/control/driverSettleRecovery.test.ts`；kernel 环与两个具名环已破（S11-6a/6b）；层向 gate `check-imports` 的 `LAYER_RULES`（3 条 control→panel 只降不升基线）；`scripts/check-imports.mjs` 只拦同 SCC 新边与自环，存量环未减（未现核当前环数）；删除台账 `scripts/check-deletion-ledger.mjs`（空台账拦不住未登记删除）。
- **操作描述表**：`OPERATIONS`（`src/panel/operations.ts`）是生成物——改 CLI flag 改 descriptor cli 段后用 `snapshot-cli-registry.mts` 重新生成，改 payload 形状用 `snapshot-verb-schemas.mts`；权限表派生（`src/panel/derivedAccess.ts`）；Web 命令路径生成在 `src/shared/controlCommandPaths.ts`；`materialize-operations --check` 发现不了手改 CLI 字段，cli 段等价由 `tests/panel/cliRegistry.test.ts` 守。`web/src/controlTypes.ts` 是有意收窄的部分镜像，不能整体改成 `z.infer`；zod 不进浏览器包。
- **控制库**：保持 DELETE+FULL（`src/control/store.ts`）；切 WAL 需要 durable acknowledgement 与 membership/WAL 联合退出（#653）；SIGKILL 零丢失不是掉电证据。`ORCA_CONTROL_DIR` 是 control root 不是 state dir（人裁，唯一解析点 `src/entry/stateDir.ts`）。
- **完成线**（master §9.16）：能力全保、性能杠杆要量到、四仓各有 release unit 含回滚演练、ccmem 持久 intake、结构债分阶段（不硬追 0，剩余记 reopen）。§9.16.D 的未做项见 §八。§9.18 第一步「限定真实 driver 候选查询的历史开销」（未现核是否已合）。
- **#654 反例**：真实 reader `inspect` 拒绝格式时 `stepCleanupFailed` 仍返回 true 并删 workspace（`tests/control/failedCleanupNoReport.test.ts`，合成反例）；证明撤权前必须先修（未现核是否已修）。

#### B7 #678 测试清理与所有权

- 已合：`test(panel): isolate chain cleanup queues (#678 sub-slice)`、chain status/auth/refusal 夹具减重（spec `2026-12-17-chain-test-boundaries-design.md`）、3.最新 的 `test(panel): run every chain teardown step and wait for supervisor groups to exit (#678)`。
- **已知反例**：真实 gate probe 在 `checkGate` 内部 `finally` 已先删，独立后代仍可写 ⇒ 只修外层 cleanup 不够（`src/chain/gateCheck.ts` 的 stderr drain 不是 writer 退出证明，`tests/setup/scopeTmpdir.ts` 的 `afterAll` 又递归扫尾）。方向：spawn 前让 probe 与外层取得同一保留权，未证退出就保留 case/file 根；不信 PID、不抬超时冒充退出、不为任意 shell 建跨平台进程追踪器；私有试验 launcher 不得合入。上述边界是否已被新 teardown 提交关闭未现核。（0a258309 → 2ccd35ef）
- 测试去重工具（spec `2026-12-09-test-dedup-tool-design.md` §13–§16）：要见证的跑法必须带 `--witness`，否则 `inconclusive`；只记录白名单环境变量（曾泄露过密钥）；全量逐文件裁决仍开（未现核）。

#### B8 门与测试规则（补 §六；规则以 AGENTS.md Rule 18 为准）

- **分档**：`npm test` 是改动部分的门（`scripts/test-affected.mjs`），补丁与合入 main 都用它；≥30 s 文件与真 ccloop E2E 延后到 `npm run test:full`（只在发版前）；`--wide`／`test:wide` 已删（11-17～11-19 的「test:wide 每批合入跑」作废）。延后不等于已验（常见：`dirRequirementE2E`、`multiDirSites`、`workerLostE2E`、`tokenPolicyRuntime`、`reconcileFunding`、`controlWorkHealth`）。
- **`--base`** 必须是候选的父提交或合前 main；`--base HEAD`／`main` 选 0 文件也 exit 0；`npm test --base` 的 flag 会被 npm 吞 ⇒ `node scripts/test-affected.mjs --base=<ref>`。合后门在独立 clone 跑，结论读该 clone 的 `.git/orca-gate/last-run.json`（外层命令可能误报 exit 0），不沿用候选计数；rerun-failed 不算整门；typecheck 红即门红（首冻曾因放在 `node_modules` 下触发 TS2742）。
- **`ORCA_CCLOOP_BIN`**：必须是 realpath（`/tmp/...` 得 `control-binary-invalid`），指 pin 提交的 ccloop clone 的 `dist/cli.js`，不指 `node_modules/ccloop`（缺 fixtures）也不指姊妹仓工作树；配对夹具要求该仓 HEAD＝pin；不设时真 ccloop 文件全跳过，RC0 不算证据；只在设了它时跑的判据会被平时的门跳过 ⇒ 改默认值时带它扫一遍；跑真 ccloop 判据时不要同时 rebuild ccloop。#675：已装 ccloop 的 build-info 必须与 pin 一致。
- **R10-A**：按内容哈希复用测试结果（`scripts/testResultsCache.mjs`），实测只有约 6.8% 文件可缓存（`serviceLock.ts` 一项波及 495 文件），价值是「复用的一定是同输入」，不为速度放宽（`docs/research/2026-12-10-r10a-ceiling/`）。
- **机器级门锁** `/tmp/orca-gate-<uid>.lock`（`ORCA_GATE_LOCK` 可改，`scripts/gateShared.mjs`），门内测试拿嵌套锁；`heldEffectChains` 等只在 `ORCA_RELEASE_GATE=1` 下跑。
- **等待预算**：`tests/helpers/loadScale.ts`（1 分钟负载 / CPU 数，夹在 1–4）；默认超时由 `tests/setup/loadScaledTimeout.ts` 放大；显式超时写 `loadScaledMs(N)`，裸数字会被扫描抓出。`ControlRuntime.close()` 返回 Promise，夹具必须 await（ENOTEMPTY 拆除红的根因）。泄漏守卫 `tests/setup/scopeTmpdir.ts`、`tests/setup/leakedProcesses.ts`。
- **Rule 17 守卫**只排除面板自己的运行写入（`panel/logs`、`panel.json`、`panel.lock`、带 UUID 的临时 accept claim）；人用真面板或面板付费 run／重启时跑门会整批红 ⇒ 挑面板停的窗口。
- **#707**：AGENTS.md 是唯一正文，Claude 入口 `@AGENTS.md`，正文 200 行预算；回执区分选中／延后／复用／未报告／未知 skip（spec/plan `2026-12-16-orca-policy-and-verification*`）。规则加载证据只说明内容进入第一次请求，不说明被遵循。
- **#679/#680**：Git 模板留在文件 temp 根、钉住两种直接 Git PATH 行为；原宽门 exit 143、无 JSON，不改判。`tests/setup/directGit.ts` 直调 git；`useTestScryptCost()` 只在 vitest 进程降 N，`accounts.test.ts` 仍钉 2^17。
- **环境、做法与坑**（原 §3.A，仍成立）：
  - `orchestration.test.ts`「admits a debug group Orca opened itself」（`task-run-moved:ladder-source-superseded`）曾是既有红（未现核是否仍红）；负载形状见 `known-load-flakes.md`。
  - 跑 `npm test` 用 `TMPDIR=/tmp`：socket 路径超 103 字节会造近百条假红。根目录 typecheck 不查 web（另跑 `cd web && npx tsc --noEmit -p tsconfig.json`）。测试运行期间不改源文件、不同时开多个门（负载 100–400 时门失去判别力）；门跑一半不做生产迁移。
  - worktree 没有 `web/dist` 时 panel-socket 测试 `panel-dist-missing` 假红；worktree 的 `node_modules` 若软链到主仓，在 worktree 里 `npm ci`／`rm` 会改坏主仓那份；别的门在跑时不在主检出 `npm ci`；只在 worktree 根 `npm ci`，不在 `web/` 里。
  - 控制模块 import 环上不加静态 import（会话 `3cfc2e73` 曾让 90 个文件加载失败）；store→migrations 环由叶子 `budgetBalance.ts` 切开、`importEachModule` 守。
  - Tier 0 闸门：一条 Bash 一个 git，`/usr/bin/git -C <绝对路径>`；`for`／子 shell／`cd $VAR`／`-C $VAR` 判「不能判定」拦下，被拦就停、不换写法；被拒的复合命令每一步都没执行。push 只认人在自己消息**开头**的 `allow-push`（授权文件 `~/.orca/gate/push-grants/<session>.json`）；发布审查不把粘贴块里的授权算直接授权、含本机路径的公开交接也可能被拒——与代理 fake-IP 的 `Connection closed`（重试即成）是不同原因。
  - `dev checkpoint write`：要干净树；auto 模式审批可能拦（用会话转录当来源），被拦交人；90 s 无输出不等于挂死。
  - 子 agent：报告有时送不到主会话，让它「重发、不做新工作」；hook 报的 `orca level` 是父会话的数。auto 模式分类器会拦「经 agent 转达的人的批准」与改权限的命令，被拦就停、交人。
  - 测试用 fake 安装表（`ORCA_AGENTS_TABLE`，看 `tests/control/fixtures/ccloopWorld.ts` 的 `agentsTable`）：codex 用 `integration` 模式并带 marker，`version` 填 `9.9.9-fake`，不 export `GIT_AUTHOR_*`；误用真实 agent 表会让 `ccloopProtocol` 红。判据夹具的检查命令要真执行检查文件（#198）；本机只有 `python3`。
  - 新 verb 要进 `archiveGroup` CALLS、`accessMatrix`、`refusalCoverage`、`i18nPseudo`；两个分支各自重生成 CLI 文档时 rebase 后重跑 `gen:cli-docs`。全局数字替换（如 27→28）会把「拒绝未来 schema」判据也换掉，逐条读语义。
  - 本机 `npm ci` 卡代理 ⇒ `--fetch-timeout=60000 --fetch-retries=5`；npm 11 会改写 lock 元数据且默认不跑 install scripts ⇒ repin 与 `npm ci` 一律 Node 22／npm 10。性能基准：`ORCA_PERFORMANCE_ROOT=<空目录> npx tsx tests/bench/controlPollPerformance.ts --seed --expect-optimized --output <目录>`。
  - `correctionCoarseDebug` 挂住已查清：Node 22.13.1 下 `execFileSync` 用 `input` 喂 16 KiB 偶发死锁，夹具已改。每条人裁（含否掉方案）当场记进台账。

#### B9 发布与面板换装

- **路径**（取代旧「`npm run build`＋kickstart」；2026-12-19 会话 `c918ac51` 去掉手动备份，#725）：空闲／排空 → `npm ci`（Node 22.23.4／npm 10）→ `npm run build`（写 `dist/build-info.json`）→ `orca release build` → `orca release use --artifact newest`（**它自己先给控制库拍自动快照**并记进 activation；**不要**再 `store backup --name pre-…`，具名快照永不轮换；面板在跑就用新 release 自己的 `panel restart` 子进程重启，2026-12-20 会话 `63ee0d51`；`--no-restart` 只切换）→ `orca status`／读回（检出构建未部署时 `service-code` 会 warn）。回退 `orca release use --artifact previous`（同样自动重启）；单步回退时 `use` 会打印恢复那份快照的完整命令（带代价），只在新版写了旧版读不了的记录时才需要执行。删快照用 `orca store remove <名字>`（默认只列，`--apply` 才删）。重跑 `orca panel install` 用干净 env、先读已存 `service.json`。12-18 人裁：换装由 agent 做。
- **制品不变量**（`src/service/release.ts`）：lockfile 生产闭包、`flows/builtin`、`skills/orca-control`（缺 `release-closure-missing`）；manifest `artifactTreeSha256`，未列文件 `release-file-unlisted`；缺 ccloop build-info `release-pin-missing`；原子 `activation.json`；旧制品打不开当前 schema `release-store-schema-incompatible`。schema 27→28 是单向门。
- **store**：`orca store backup|restore|list|scrub`（VACUUM INTO＋完整性＋manifest；裸 cp 会漏 WAL 已提交页）；restore 自取服务锁、`{recovery:true}` 接管死 owner、活 owner 仍拒，`-wal/-shm/-journal` 一起移作 `.replaced-<ms>`，有活 `-wal` 时绝不只读打开活库；恢复覆盖 live 前要求字节证据（`planRestore`，`src/control/storeSnapshot.ts`）。`store scrub` 只报不修；进发布门与 restore 之后的建议未见人裁。
- **launchd**：plist 必须写 `LimitLoadToSessionType`（Aqua＋Background，`src/service/render.ts`），否则非 Aqua shell 安装 bootstrap exit 5；非 Aqua shell 里 label 已在 `gui/<uid>` 加载就用 gui。真 launchd A→B→A 有证据（`docs/research/evidence/644-real-launchd-drill.log`，opt-in `ORCA_SERVICE_REAL=1` 的 `tests/service/realSmoke.test.ts`）；**未证**：激活中途崩溃、systemd、往低 schema 回退、真 supervisor 与在途 run 的跨发布接管。已知 Minor（未现核）：target 目录不存在时激活修复回退旧制品、status 对 Web 哈希只做 `existsSync`、`.restore-*`／`.replaced-*` 无保留期。
- repin 或 `npm ci` 前先停面板（否则每轮 `control-peer-exit:ENOENT`）；`panel restart` 在 dist 或 Web bundle 比源码旧时只告警（#523）。
- **#560**：每日记录裁剪默认关（`--record-prune on|off`），只裁结束 >30 天已结清 single-call 信封的 `work.prompt`，不可逆；本机改前已裁掉的 5 条无法恢复。控制库保留类见 `ARTIFACT_HOLDER_TABLES`（spec `2026-12-02-control-db-retention-remainder-design.md`）；`orca gc --include-artifacts` 默认关、`--apply` 由面板在准入门内重算后删、未知表永远视为持有。**#670** 终态回收：可重建性与正向归属划线、作者历史缺省保留；12-18 人裁「手动＋自动 TTL 30 天」（spec `2026-12-14-ccmem-intake-admission-and-retention-design.md` 只交付设计）。

#### B10 ccloop（pin 史与 ccloop 侧结论）

- **当前 pin 以 `package.json` 为准**（2026-12-24 换到 `8d16770`；12-18 为 S14 `8f520378…`，`chore(deps): pin the report-scoped ccloop evidence reader (#644)`）；12-18 ccloop 只改了文档，无需 repin。历史 pin（只作锚点）：…→`1c429d6`（context usage）→ S14。repin 做法与 npm 10 要求见 B15、§5.2 第 4 条；本机代理下 npm 对 `github:` 走 ssh 会挂 ⇒ 只对该命令设 `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=url.https://github.com/.insteadOf GIT_CONFIG_VALUE_0=ssh://git@github.com/`；repin 用 `rev-parse` 取 sha，不手拼；新建 ccloop worktree 先 `npm run build`。
- **有界会话 evidence reader** 只在 `ORCA_EVIDENCE_READER=1` 时启用（`src/panel/controlAssembly.ts`），默认逐项 unary；service 环境不捕获该变量，激活是另一项决定。普通 `collectInto` 绑定原完整 envelope。
- **ccloop 侧**：每次调用写 context-usage 文件（`ccloop/src/runtime/contextUsage.ts`），只有 envelope `work.contextUsage:"v1"` 时 collect 才返回；worker 源目录被删／换后停止并 exit 1；状态字节不变不重写；存活探针遇 EPERM 用 ps 确认组内无活成员才判死（`fileStore.ts` 锁探针不改，人裁）；Orca 在 ccloop 报 worker lost 后再 collect 一次仍 lost 才 settle（#273）；`CCLOOP_WORKER_RECEIPT_TIMEOUT_MS=10000`（#439）；`#235` 命令检查失败后 `safeToRetry` 从第 2 次 attempt 起机械为 false，不当「判不可重试」。
- **去掉复制**：ccloop 宣告 `attemptRef` 时 Orca 在目标仓建只增的 `refs/orca/runs/<runId>`、check worktree 检查、update-ref 落地、step E 写 snapshot v2；不宣告时逐字节不变。
- **ccloop 判据规则**：改 ccloop 既有判据必须人逐条点名，转述的一揽子授权不算（ccloop 人裁 88）。

#### B11 syncskill

- 已合：#691、#486、#687（最终制品身份；不另造 release／rollback 子系统，A→B→A 只在私有替身上做过）、#626（doctor include-presence）、#629（Git checkout 作只读来源）、#632、#636（只承诺受信目录内单文件原子可见，不是整轮事务）、批量 pull（R10-E）、build-info；push 往返现成远端 9→5、新远端 11→7（spec `2026-12-08-push-round-trips-design.md`）。receiver 没有 resume，重试是全新发布。
- 退出码以 spec §11.3 为准（2 用法／3 配置／4 需输入／5 网络／6 dirty／7 冲突／8 远端不一致），`ERROR_EXIT_CODES` 有判据；JSONL：全部源失败非零且 `ok:false`，用法错误 exit 2，strict 混合成败 exit 6。
- 本地／远端真相（spec `2026-12-02-local-and-remote-truth-design.md`）：legacy manifest 停住 push/pull；空扫描报 `E_REMOTE_SCAN_EMPTY`，唯一出口 `refresh --remote --accept-empty`；source-backed 技能以本地为真相，任一 source 读不到就整台 server 不删；dry-run 与真跑共用计划；**共用一台服务器的所有机器要一起升级**。只读命令与 pull/refresh 不改写远端 `receiver_config.json`。
- **未证**：真实 SSH（#538 ControlMaster 复用、#486/#518/#554/#619/#620/#621、跨主机断连）——请测试者用隔离远端根复核。syncskill vitest 排除 `**/.claude/**`（在 `.claude/worktrees` 下跑门选 0 文件）；全局 syncskill 是 `npm link` 到主检出的软链。下一步建议：skill 名输入／输出边界 P3（3.最新）。

#### B12 其它单 issue 结论（判过的不要重判）

- **#670 Slot A**：orphans 只读 SQL 分类与声明 FK，不删、不扫文件（spec `2026-12-12-orphan-slot-a-contract-correction.md`）。**#692**：`group orphans --details` 与 `doctor --storage` 共用只读检查、拒因先于读 registry。**#688** 文本列表 goal ≤120 UTF-8 字节。**#690** 失败清理与 legacy bridge 用逐报告 unary（spec `2026-12-11-recovery-report-evidence-design.md`）。#538、#561 收益低延后；#695 不搬库、#702 不建 wiki、#705 不退仍在用的路径；#696/#697 等具名私有样本。
- **#594** 嵌套拿已持有目录锁抛 `dir-lock-reentered`；**#592** `leftoverProcesses` 是 `number|null`；**#640/#606/#501/#537/#617** 余项见 tester-update 与各台账（#537 反引号四条残余、#606 跳层 lane 几何，未现核）。
- **#466**（控制器裁定，§八待审）：agent 自报命令逐字等于已确认 required check 时在组 base 跑一次，绿则 `notConfirmedAtBase`。**#385** 拆分指令 v9（可选 deliveryGraph），付费评测未跑。**#346** loop plan v4 不用 allowlist、并行兄弟写集冻结进 denylist（spec `2026-11-17-off-plan-writes-design.md`）。**#352** salvage-accept 不做（spec `2026-11-18-salvage-accept-design.md`）。**#265** 单仓 split 自动加 implied 路径（`impliedPathsAdded`），多目录仍手动（spec `2026-11-16-implied-write-paths-design.md`）。**#328** 历史交付整链一次 CAS 发布、无真付费验收（spec `2026-11-16-history-delivery-design.md`）；worktree 里自建 `.git-*` 的提交拒 `workspace-git-readonly`。**#296** `src/control/planOrder.ts` 依赖分层序。**#314/#312** review 等 acceptance 有结果再评。**#229** archive `publish()` 只进程内排队。**#261** 私有恢复目录接受 `/var→/private/var` 别名。多目录草稿 `draftHash` 覆盖 {plan, output}（`src/control/requirementDraftHash.ts`）。
- **failover 与额度探针**：`quota` 失败由 orca-auto 换下一个安装（`orchestration set --failover-order|--failover-off`），人或计划文件选的 agent 不换；休息按 codex 重置时间，否则 15 分钟翻倍封顶 8 h（spec `2026-11-06-quota-rest-probe-retry-design.md` rev2）；单次调用与 flow 调用的改派未做。**观测路径重试** `task retry --allow-observed-paths`（≤128 条，spec `2026-11-06-observed-path-retry-design.md`）。**任务 setup** 由拆分推断，`setup-failed`／127／126 不重试，检查共用 `runAsCheck`（`src/control/checkCommand.ts`）。
- **纠正 ⇒ debug**：「已关闭」只看目标 ref 树里的关闭行（`src/control/correctionState.ts`），`alreadyCommitted` 排除 `refs/heads/orca/*`、`refs/orca/*`、`refs/ccloop/*`；不加「等待合并」状态。**代码事实**（2026-10-18，未现核）：派活只看显式 `dependsOn`；`undoHowIsExecutable` 是词法谓词；`git log --all` 会命中 group 分支，不能当「已合入」判据。**流程引擎**：`flow-start` 只接受已登记 `dir` 项目；释放被扣住的对外效果每条路径都要 owner（spec `2026-10-22-flow-engine-design.md` §25）。
- **判过不是缺陷／不改**：#112、#99/#110、#105、#165、#92/#78/#200（产品选择）、#20/#24/#29/#38、#60、#219、#229、#230、#246、#247/#248/#259/#260、#261、#274、#386；#237 先放下；#191 按「拿不到测试者原始数据」处理（复现不出 232k 隐藏前缀）；#196 plan 占小任务 22%–34% 未改。**需要先量再说**：#193／#197、#194、#195（无精确上下文占用生产者）。
- **方向人裁**：不做跨调用 session 复用；Board 不加批量／触摸／列／WebSocket；组间依赖边 v2 只定方向暂不实施；overview (b) 未做；flow 池保持有限、不默认 soft；I3 只拒「已归档且没做完」的前置组；`THEME_PREFS`＝system/light/dark/frost/rose/violet/dusk/ember；署名按实际模型写或不写。

#### B13 真 agent／付费证据边界（补 §3.2）

- 2026-12-06 → 12-18 各轮**没有付费真跑**（12-18 ccmem #696 评测重建除外，工具报 2.515945 USD）；所有时延是合成夹具读数（如 2,000 归档时 socket p50 715→32 ms）。上下文激活的付费验收命令已写好但未跑：`scripts/live-driver-acceptance.ts --scenario context-handoff --handoff-at-context-tokens 40000`（未现核）。
- 12-03 付费组合验收（c9926f89／f2558b8e）：#543 现场通过（flaky 判 intermittent 并点名测试）、#548/#617 现场通过、#551 只过 accept 那一半；#539/#519/#520/#553/#605 没自然出现；工具没报 USD。
- 只在夹具／假 ccloop 上验过：P0 S1–S5、#339/#340、passed-relative、#313、#314B、#267/#273、#365 Web 首问；大批 UI 只在 jsdom 或截图里测过。A3 付费面板小任务 2026-11-20 失败未重跑。真 `quota-probe` 从未自然触发；claude `limit reached|<unix>` 无真样本。
- 真 claude 调用必须用 `~/.orca/agents.json` 的 command 数组（`--setting-sources project,local --strict-mcp-config --disable-slash-commands`；漏带过一次浪费 2.47 USD）；PATH 上 `/opt/homebrew/bin/claude` 2.0.19 不认 `--json-schema`。claude/codex/omp 三家都不遮蔽密钥、能读工作区外绝对路径、能在 `--add-dir` 里写（ffec7b28）。codex 0.167.0：失败调用也落盘 prompt、CLI 没有线程删除命令（spec `2026-11-14-codex-live-usage-design.md`）。

#### B14 仓库外的写（Rule 17 记录；备份留不留归人，见 §八）

- `~/.orca/profile.json` 的 `estimatorPreflight.instructionVersion`：2 → 3（备份 `.bak.1794052467224`）→ 4（备份 `.bak.20261109-v4`）。
- `~/.orca/agents.json`：claude／codex 指 nvm 22.23.4、codex `version` 0.167.0（备份目录 `~/.orca/backups/node-22.23.4-switch-1793982205000/`）；三个 `timeoutMs` 为 7200000（原字节在 `<table>.bak-pre-2h-timeout`；迁移只在 `mode.service === true` 跑）；更早 `bypassPermissions`（`.bak-20261020`、`.bak-20261020-perm`）；12-02 另有 `agents.json.bak-20261202-node24`（指 node v24 的说法未现核）。
- 控制库升级前备份（`~/.orca/backups/`）：`schema14-cutover-…` 至 `pre-schema24-20261114/` 各一份，及库旁 `control.sqlite.pre-v*-*`、`~/.orca/control-bak-20261020`；之后的升级用 `orca store backup`。当前 schema 28。
- `~/.zshrc` 加 `ORCA_CCMEM_BIN`（备份 `~/.zshrc.bak-20261023-orca`）；orca-control skill 经 syncskill 装上（备份 `~/.syncskill/config.json.bak-20261023-orca`）；`~/.claude/skills/orca-control` 是指向仓内的软链；`~/.claude/skills/tech-writer{,-deslop,-voice}` 软链指 `/Users/biran/code/skills/skills/runskills/skills/*`。
- 更早（2026-10-17，会话 `d0843ec0` 前后，人授权）：`~/.orca/agents.json`（备份 `~/.orca/backups/agents.json.bak.20261017`；claude／codex 用 nvm 稳定路径，不用 cmux 临时 shim）、新建 `~/.orca/projects.json`（0600）、`~/.orca/profile.json`（备份 `profile.json.bak-20261017-v1`）；ccmem 的 `core.hooksPath` 已 unset。
- push 授权文件 `~/.orca/gate/push-grants/<session>.json`（0700／0600，`UserPromptSubmit` 钩子写）。面板启动在服务锁后清 `<stateDir>/staging`（#364b）。
- 真 codex 每跑一次往 `~/.codex/config.toml` 追加 `[projects."<路径>"] trust_level="trusted"`（登记未修，未现核）⇒ 跑前备份、跑后按人裁删；历次备份 `.bak-o9-20261026{,b}`、`.bak-af2ceee1-*`。沙箱必须 export `CCLOOP_CACHE_DIR`；sqlite 打开源库一律 `file:<path>?mode=ro`。
- ccmem／ccloop 的 Qoder `post-commit` 已备份后移除；ccmem `post-checkout` 由 12-18 人裁「备份后移除」处理；提交前仍先查 hooks（它回来过一次）。
- 跨仓 fetch 一律 `git -C <目标仓> fetch --no-tags`（曾把 ccmem 的 `candidate/635-661-repair-preflight` 带进 Orca 本地，未现核是否仍在）。`orca doctor` 的 `agent-path` 目录解析跟调用者 PATH（`src/service/config.ts`），旧终端会误报（未现核）。

#### B15 早期结论（原 §3.3，2026-10-18 会话 `a3b2a7a7` 压出；仍成立）

- ⚠️ **R7 已生效**：真实 profile 下 omp 与 claude-1M 的导入**真跑付费估算**；`framingTokenOverhead`＝12000（人裁，#381），`contextWindowTokens` 仍 null（改它会让所有 kind 都真跑估算，归人）。
- **排队估算的 `withdrawn` 终态已实施**（会话 `3d229487`；spec `2026-10-17-estimate-usable-answer-design.md` 末尾 Correction 节）。停在开跑前的组的排队估算已改为「挂起」（会话 `9ec98639`，spec `2026-10-21-estimate-parking-design.md`）。
- **Codex single call 残余**（spec `2026-10-15-every-agent-requirement-chain-design.md` **§11 优先于正文**）：refresh token 经软链轮换未验；keyring 存凭据时 fail closed；worker 的 `ccloop-agent-catalog:` 日志无生产 sink；一行提示的框架开销工具报 **10109–11590 token**（OMP 约 2047）；`notify=[]` 是否真挡住人的 notify 程序未量。
- **OMP**：omp 18.10.1 对 `127.0.0.1` 也走 `HTTP_PROXY`、启动时探测本地 ollama（fake 上游要吃掉意外请求）；**不把任何本机选择器设为默认**；一次验收是 pilot 不是可靠性。
- **谱系与用量**：`lineageWorkUsage()`（`src/control/usageSettlement.ts`）是谱系求和唯一规则；work 剩余为 null 只在三层上限都缺时出现；spawn 前中止 ⇒ `neverStarted` 记 0，目录行不可解析 ⇒ 用量 null。
- **repin 的做法**：只在装了真实 `node_modules` 的工作树里 `node scripts/pin-ccloop.mjs <40 位 sha>`（它会 `npm install`；别在软链 `node_modules` 的树或主仓跑），且只在人推了 ccloop 之后；必须用 npm 10（npm 11 会重写锁文件里与本 pin 无关的 `peer` 标记，锁检查因此红）；repin 门要拿那个 sha 的 ccloop build 作 `ORCA_CCLOOP_BIN` 跑 `verify:scheduler` 与真 ccloop 特性文件（JSON reporter 证明 passed 不是 skipped）；全新 clone 跑门先 `npm run build --workspace web`。
- **Codex 隔离的付费教训**（P1／P1b，会话 `a852f96a`）：MCP 名单必须在同一套隔离下列；codex 的 `error` item 当诊断、不当失败；按已装 codex 的 `features list` 过滤要关的 flag。
- known-reds 名单只加了 `codexAdapter` outer watchdog；`verifySavedResult`「r1 command interruption…」已在 ccloop 修掉（macOS 对已退出未回收的进程组 `kill()` 回 EPERM）。
- 本机：`/opt/homebrew/bin/node` 坏（缺 libsimdjson）；nvm default 22.23.4（有 fts5；旧终端里 22.13.1 可能仍在 PATH 首位）；`/usr/local/bin/node` 曾是 24.x（正式服务用它，版本引用前现测）。每次付费先问人（本轮人另有授权时按授权）。

### 3.1 已经做成的（都在 Orca／ccloop main 上）

- **CLI**（CLI v2 Task 7 起，`src/commands/registry.ts`）：`orca decision validate|metrics|compact-reviews`、`orca plan preview`、`orca agent init|show|refresh`、`orca dev level|gate|checkpoint write|resume|chain start|stop|unlock|check-append-only|correct`，加 `panel／control／mcp serve／user`；旧顶层名到 Task 14 删除；**Task 7 之前分出的 worktree 过不了链的闸门检查（`src/chain/gateCheck.ts`），须重建或 rebase**；全局 `orca` shim（跑 `dist/`，pull 后先 `npm run build`；新 pin 后主仓先 `npm ci`）。**`orca run` 已退役**，跑一轮只走面板／控制路径。
- **面板服务**：`orca panel install|uninstall|start|stop|restart|status|logs`；整站登录（owner／member、CSRF）；`<stateDir>/control.sock` 给 agent（`orca control get|send`、`orca mcp serve`、`skills/orca-control/`）。重装服务只记录当前 shell 里具名的 `ORCA_*`，先 `--dry-run` 比 `service.json`。
- **执行链**：执行驱动（worktree／clone、落地 `orca/<group>`、解冲突 run、N 路并行落地）、handoff 投递与续跑（含交接停止＋未知用量的 `recovered` 出路，spec `2026-10-14-handoff-stop-unknown-usage-design.md`）、single-call 预估链、N1 澄清→拆分→确认、loop 方案层、合入方案（`local`／`push-target`／`push-branch`／`github-pr`）、花费上限、Results、Activity。
- **估算**：确定性修复＋一次自动重试＋指令 v2（spec `2026-10-17-estimate-usable-answer-design.md`；台账 `.superpowers/sdd/2026-10-17-estimate-usable-answer/`）。之后升到指令 v3（ledger 口径）与 v4（实测 framing），`~/.orca/profile.json` 现为 `instructionVersion: "4"`（2026-11-09，见 §3.B B1、B14）。
- **agent kind**：claude、codex、omp；三种 skill 注入（claude `--plugin-dir`、codex `codexSkillsDir` 每 phase 临时链、omp `ompSkillsDir` 的 `<skills>` 清单，**OMP 永远 `--no-skills`／`--no-extensions`**）。single-call：claude `"v1"`、codex `"v1-soft"`（输出上限事后核对、只在 soft 估算模式接受）、omp 按目录行（方案 A＋按目录上限预占）。
- **ccloop 目录缓存**：`$CCLOOP_CACHE_DIR`（缺省 `~/.cache/ccloop`），键含二进制与配置 stamp、30 分钟、版本号也缓存；codex single call 在**每个安装键一对复用的私有 `HOME`／`CODEX_HOME`**（`<cache>/codex-home/<sha256>/`，链 `auth.json`／`config.toml`、从不删正规凭据，挪成 `.displaced-<ms>`）。模型清单 API 与 web datalist。
- **错误码**：ccloop 进程失败答 424 `ccloop-failed:<码>[: 细节]`（例外：`apply-agent-update` 仍 500）；「组在执行」单一判定（`src/control/executionPending.ts`），执行中 `start` 答 409 `group-execution-pending`。`set-task-loop` 在组 `running`／`review`／暂停时也能改**未开始**的任务。omp clarify／split 的上限拒绝不自动重试，人点 group 重试时按冻结的 `agentSlot.selection` 重算上限。web 统一经 `web/src/ccloopCodes.ts` 解释码（兜底文案不说「ccloop」）。
- **纠正 ⇒ debug task**（会话 `3d44b2fb`／`f3a75a90`，spec `2026-10-18-correction-debug-task-design.md`）：纠正开独立 debug group、复现优先检查、落地带关闭记录、「已关闭」＝目标 ref 的树里有关闭行、只限人的记录／人工关闭／撤回 verb、Decisions 页里的纠正列表。**付费端到端与推送类合入方案的关闭都没验过**。
- **Decisions 页撤回**：撤回自己的审阅／未关闭的纠正（spec `2026-10-18-decisions-review-withdraw-design.md` §10 优先）；撤回记录在 `reviews.jsonl` 的 `withdrawn` 行与 `~/.orca/correction-withdrawals.jsonl`。
- 控制库：**单向迁移**，代码当前 `schemaVersion = "28"`（`src/control/migrations.ts`，2026-12-18 现核；27→28 是单向门，见 §3.B B9）；真实 `~/.orca` 的版本引用前现测（24 是 2026-11-14 会话 `c8b75eac`、23 是 2026-11-06 会话 `86352010` 的历史；各次升级前的备份清单见 §3.B B14）（切换与回退：`2026-10-12-live-service-cutover.md`）。Linux systemd 用户服务跑通过一次（两仓全量没在 Linux 跑过；`2026-10-12-followup-acceptance.md`）。

### 3.2 还不能说的（**诚实边界，原样保留**）

*** **「Web 派活可用」「claude 可用」「分层选择可用」「OMP 可用」都不是事实。** *** 能说的只有下面这些 **n＝1** 的跑通，各以所列台账为唯一可引表述：

| 什么在真 agent 下跑通过一次 | 时间／会话 | 唯一可引的表述 |
|---|---|---|
| 真 codex 单任务主链（gpt-6-luna，服务层不含 HTTP） | 2026-09-25 `af3dc0d3` | `.superpowers/sdd/2026-09-25-live-acceptance/progress.md` §5 |
| 真 claude 单任务主链（2.1.283、claude-opus-5-5） | 2026-09-27 `43e3e1d8` | `.superpowers/sdd/2026-09-26-agent-selection/progress.md` §14 |
| 真 claude 1M 窗口单任务；两任务一处冲突经 `ccloop run --agents` 解开 | 2026-09-27 `4d2e426e` | 同一台账 §20 |
| claude 阶段中止前的 stream 用量 | 2026-09-27 `5b01dbd9` | `.superpowers/sdd/2026-09-27-claude-stream-usage/progress.md` §3 |
| N1 澄清→拆分→确认→导出 | 2026-10-02 `b5e8d368` | `.superpowers/sdd/2026-10-02-requirement-to-split/progress.md` |
| 杀掉 ccloop → runner 自退 → `ccloop resume` 续跑 | 2026-10-02 `ece96b67`／`7fe6d61b` | ccloop 仓 crash-resume 台账末节 |
| 面板 HTTP 路径单任务（claude 2.1.288） | 2026-10-03 `16ab00f2` | `.superpowers/sdd/2026-10-03-panel-http-live/progress.md` |
| 带 syncskill 的 claude 单任务 | 2026-10-03 `9d95e6c8` | spec `2026-10-03-syncskill-integration-design.md` §12 |
| 真 Codex plan／execute／verify 落地（ccloop 本地修复构建） | 2026-10-12 | `docs/handoff/2026-10-12-followup-acceptance.md` |
| 真 OMP plan／execute／verify 落地 | 2026-10-12～13 | `docs/handoff/2026-10-12-oh-my-pi-acceptance.md` |
| 真 OMP single-call：clarify、split 通过；estimate 被判 `estimate-output-invalid` | 2026-10-15 `026d10e3` | `.superpowers/sdd/2026-10-15-omp-single-call-acceptance/progress.md` |
| 真 Codex single-call（不经 Orca）P1c／P1d 通过 | 2026-10-16 `a852f96a` | `.superpowers/sdd/2026-10-15-every-agent-requirement-chain/p1c-report.md`、`p1d-report.md` |
| 真 OMP 需求链（隔离世界）open／clarify／split 通过、estimate 冷 `ready` 热 invalid | 2026-10-16 `a852f96a` | 同目录 `p2-report.md` |
| 估算付费验收：omp ×5（4 首调 ready＋1 重试后 ready）、claude 1M ×1 ready；**codex 未测（额度）** | 2026-10-17 `d0843ec0` | `.superpowers/sdd/2026-10-17-estimate-usable-answer/paid-acceptance-report.md` |
| 真 claude `--scenario decision`（claude-opus-5-5）：1 条 major 决定落账 | 2026-10-21 `8b1469ea` | `.superpowers/sdd/2026-10-21-session-8b1469ea/progress.md` |
| 公众号流程沙箱验收后推草稿（第三次成功，人在草稿箱确认） | 2026-10-22 `b37f7ce9` | `.superpowers/sdd/2026-10-22-session-b37f7ce9/progress.md` |
| H7 多目录端到端（alpha 发布后驱动崩溃→重启回放→`partial`→`retry-rest`→三成员落地）：codex `gpt-6-luna`（`o9-codex-7`）、omp `local-litellm/deepseek-flash`（`o9-omp-5`）、claude（`o9-claude-2`，22/22）各一次 | 2026-10-26／27 `ffec7b28`／`7753e97d` | `.superpowers/sdd/2026-10-24-session-ffec7b28/progress.md`、`.superpowers/sdd/2026-10-27-session-7753e97d/progress.md` |
| omp 全链 open→clarify→consensus→跨目录 split→估算→开跑→崩溃→retry-rest→落地，20/20 checks | 2026-10-27 `3cd8fb02` | `.superpowers/sdd/2026-10-27-session-3cd8fb02/progress.md` |
| 付费自举（codex `gpt-6-luna`，Orca clone 当目标）：带 `setup:["npm ci"]` 的单 bug 组 1/1 落地 | 2026-11-05 `af2ceee1` | `.superpowers/sdd/2026-11-04-session-af2ceee1/progress.md` |
| codex 0.167.0 经 ccloop 跑一个 loop `succeeded`（`gpt-6-luna`，隔离 HOME／CODEX_HOME） | 2026-11-07 `b5e3c5a8` | 只在本文该会话原节（git 历史，§十） |
| CLI＋skill dogfood（Codex 0.167.0 `gpt-6-sol`）：clarify→split→accept→设额度→hold confirm→start→`done 1/1` | 2026-11-07（Codex 会话） | `.superpowers/sdd/2026-11-06-observed-path-retry/progress.md` |

**没在真 agent 下验过**：依赖、崩溃恢复、strict 组、真 codex 下的 handoff 与冲突、真 claude 的 single-call 估算、混 kind、带 skills 的 verifier／多任务、OMP 带 skills 的真 provider 跑、正式 owner 登录后的 Results／Memory、`push-*`／`github-pr` 合入。
（2026-11-11 注：「崩溃恢复」里只有上表 H7 那条「驱动崩溃→重启回放→partial→retry-rest」在三家真 agent 下各跑通一次；这一行其余各项未见新证据。）
**Codex 只支持 `phase-end`＋`soft`：任何地方不许宣称 strict token 封顶**；软 token 预算也不能说成严格金钱上限。

### 3.4 门（**历史观测，引用前现测**）

- 最近一次整条发版链（旧 `npm run verify`）exit 0 的记录仍是会话 `f3a75a90`（2026-10-19，观测提交＝历史锚点 `05a191c2`，`ORCA_CCLOOP_BIN`＝旧 pin `02cbacc` 的 build）：全量 4273 过／33 跳过／0 红，`~/.orca` 哈希不变。之后有过整套 `verify-suite`／`test:all`（如会话 `ffec7b28` 的 H7 与流程边界批，见其台账），但没有再跑整条链。**按人裁（`AGENTS.md` Rule 18），下一次全量门在人说打 tag 之前**，用 `ORCA_RELEASE_TAG=<tag> npm run verify`。
- 各轮 `npm test` 的计数只对它当时的树成立，2026-11-11 已从本文删去（在各轮台账与 git 历史里）；最近一次见 3.最新「门」条。flake 判别在 `known-load-flakes.md`。

---

## 四、⛔ 下一件事（按顺序）

### 4.0 接手顺序

**当前入口（2026-12-24 第二批，会话 `3cfef477`）**：先读 §3.最新与 §八首条，再现核四仓远端与面板制品。没有必须马上做的 agent 活。按价值排：①12-26 后读 #742/#743，12-31 后读 ccmem 会话内替换的一周数据（#698），同时决定攒批重不重开；②看一周 `ccmem admin diagnose --injections`：多少 prompt 收到记忆、多少因已送过而省下、每次多大；③看几个真实导入计划的组：测试改动自动放行了几次、留给人几次、有没有放错；④Board 预算回退与 #764 的取消／可信启动没有真实需要先别开工。#761 在本机验不出来（见 §八），不要再等本机的周任务。

> 更早的「上一入口／历史入口」、2026-12-14 的「下一批建议」和 12-10 的「直接入口」已删（2026-12-23 会话 `e9fcad69`）：都是被当前入口取代的指路。各条的结论在 §三，待人的在 §八；原文取本次提交的父提交。

长期有效的做法：

1. 用 `/usr/bin/git ls-remote` 核四仓；本地 `origin/main` 是缓存。Tier 0 每条命令放一个 git 动作、路径用字面量；硬拒后不改写命令绕开。
2. **门**：`TMPDIR=/tmp ORCA_CCLOOP_BIN=<pin 检出构建的绝对 realpath>/dist/cli.js npm test -- --base <早于 HEAD 的提交>`，再直接跑它列为 deferred 的文件；**以退出码为准，存日志再看**。缺构建：`git clone --local` ccloop、checkout 对应 pin、`npm ci && npm run build`，不指主检出的 `node_modules/ccloop`。只重跑失败文件要标「重跑，不是门」。有门在跑不改它在读的检出，不在主仓 `npm ci`。新工作树先 `npm run build`，否则起真面板的用例会因缺 `web/dist` 红。
3. 改 CLI 帮助文字：`npm run gen:cli-docs`，并看 `tests/panel/cliRegistry.test.ts` 的冻结快照。
4. **部署**：`npm run build && orca release build && orca release use --artifact newest`，它自己做库快照并重启面板。
5. 不做的：旧 #542；zod 3→4（Orca/ccloop 共同）、syncskill Vitest 大版本、brief 的 agent chose 字段余项都没排期。syncskill #632 先补已评审的安全设计再实现；#554 残余、#636、JSONL 分支保持隔离。

### 4.1 人保留的操作与授权边界

- **push** 由人择时做，或人在消息开头授权且闸门识别后由 agent 做；`365ff5f9` 那轮的拒绝只限那次会话，本轮人的 `allow-push` 已被闸门识别，Orca 普通 main push 成功。授权不跨会话；远端一律以 `/usr/bin/git ls-remote` 现测（本文不写当前哈希）。
- **审与裁**：见 §八「待人审的控制器裁定」。
- 已办（会话 `ffec7b28`，人授权）：`~/.orca/control/flow-attachments` 的 5 个测试残留已删；`~/.cache/ccloop/agent-catalog` 只删了能归到 0e13a9b7 沙箱时段的两条缓存行（`codex-home/` 与其余行保留）。
- `~/.syncskill/config.json` 的 `runskills`、`aifusion` 本地源仍指已搬走的路径（人的文件未动）；ccmem embedding 账号无额度；想开「纠正写回 ccmem」用面板 flag `--ccmem-corrections`。

### 4.2 agent 的活

见 §4.0 当前入口；付费验收（每次先问人）的候选在 §八。

## 五、已经拍板过的事（**不要重开**）

### 5.1 语言与记法

- **对话与 `docs/handoff/**` 用中文；代码、注释、CLI help、README、commit message、新建的 SDD 台账／spec／plan 一律英文**（人 2026-09-29 收窄）。已有的中文台账／spec／plan 不翻译，追加更正保持原语言。
- **handoff 不是给人读的** —— 人读对话里的摘要。本文不写 HEAD、不写「领先几笔」；唯一例外是标明了的**观测锚点**。
- 计划里的 `- [ ]` 照勾；改某个 Task 的内容才要另起具名更正。**skill 与 `CLAUDE.md` 冲突 ⇒ `CLAUDE.md` 优先；计划与 spec 冲突 ⇒ spec 优先。**
- **Orca 在 ccloop／ccmem 的 handoff 里只保留一节，就地滚动，不新增编号章节**（人 2026-09-02）。

### 5.2 系统设计

1. **方向不重开**（人 2026-09-19）：Orca 控制 ccloop，agent 适配留在 ccloop；Web 是人的主要入口（Web > CLI）；ccmem 是决策记忆系统。长期 agent 优先级 Claude Code > Codex CLI > OpenCode > oh-my-pi > pi。G1–G6 全文在 `goal.md` §8（引用引编号）。
2. **权限模型**：Tier 0 机制禁止／Tier 1 自决留痕／Tier 2 不记录；`undo.how` 说不清 ⇒ 降级 Tier 0。**人裁的触发条件是「两个事实打架且能摆出两边」**，不是「agent 不确定」。
3. **台账**：git 为真相源＋DB 做索引；每个 agent 只写 `.decisions/<run-id>.jsonl`（⚠️ 2026-10-18 的决定 spec 改为 **agent 在结果里报、由 Orca 写**，agent 不直接写账本）；不存 commit hash——**已收窄**（人 2026-10-18 会话 `1710772d` 同意：Orca 落地时写的不动 sha `attemptSha` 可进 `evidence` 与生成的 `undo.how`，agent 自填 hash 仍禁；台账 spec ERRATUM 8）；按做决策那轮的 run id 署名。**`overturned` 不许 agent 写**（要 `correctionId`，correction 是人的日志）。对照样本由 decision＋correction 拼出。`projectKey`＋`decisionId` 联合键；⚠️ Orca 抄了一份 `normalizeRemoteUrl`，**改任一侧要双方核对**。
4. **依赖**：ccloop 走 npm GitHub 依赖（`github:blrbiran/ccloop#<commit>`，只用 `scripts/pin-ccloop.mjs` 重钉，**且只在人推了 ccloop 之后**——npm 装不到 GitHub 没有的东西）；`ORCA_CCLOOP_BIN` 只是本地覆盖。ccmem 不 vendor；都不用 submodule。`CLAUDE.md` ≤ 200 行（verify 断言）。
5. **并行**：写集＝`targetPaths ∪ allowlistPaths`，相交 ⇒ 串行；但冲突检测／分类／解决／验证才是主干，写集判据只是优化。解冲突的不能是当事任务本身。合并进集成分支＝Tier 1，进 main／push＝Tier 0。
6. **面板**：后端 express、前端 React；~~六个分区始终挂载，非当前区只由 CSS 隐藏~~ **已被人裁 R1（#219，2026-11-10「同意改裁定」）取代：非当前分区与 Settings 分类卸载**（`Shell.tsx` 只渲染当前区；`web/DESIGN.md` 已更正）；组详情只渲染当前 region 的内容，其余是空的 `hidden` marker（`web/DESIGN.md` §Layout、`web/src/GroupDetailRegions.tsx`；2026-11-12 更正）；有副作用的分区按「第一次激活」才请求。`orca panel` 的 ready 行一个字节都不能改（`verify-panel.ts` 正则、`endToEnd`、`controlShutdown` 都钉着），给人看的提示写 stderr。深色 token 被 `web/tests/contrast.test.ts` 按 WCAG 比值钉着，**别往暗里调**。kind 重要性只是 UI 序（`web/src/kindRank.ts`）。**改 UI 先读 `web/DESIGN.md`**（2026-10-14 精修两轮的规则本）：颜色只由 `data-tone="info|ok|warn|danger"` 给（role 只管语义，无 tone 的 `role=alert` 仍红）；只有 `.btn-primary` 填色、每个视图一个主按钮；字号 14/18/22；浅色暖纸被 `lightTheme.test.ts` 钉、深色中性石墨被 `contrast.test.ts` 钉。导航红点只对真告警亮：「无执行端口」是琥珀 note，连它引出的 agents 读 422 也不算面板告警；info 色的 `refetchRequired` 也不点红点（提交 `fix(web): stop a projection refetch from lighting the red tasks dot`）；唯一已知例外：每次加载头 3–5 s 闪一下红色「server reset required」（首次 summary 读按规格就是 resetRequired；人在会话 fb98aa31 裁定保留规格行为）。
7. **控制面**：读视图排序用 `compareText`（code unit），**不用 `localeCompare`**；会持久化或进哈希的排序不动。不带 `sinceChangeSeq` 的 summary 恒回`resetRequired:true` 是规格，前端对「自己要的完整重读」不 purge。
8. **Orca 不许自造对端观测**；跨仓的空值／词表语义修在**产生观测的那一端**（ccloop）。`ContextObservationV1` 在 Orca 无生产者 ⇒ 真 ccloop 下`contextWindowTokens:null`，预估是 `estimate-blocked-capability`（人裁：等 ccloop 能实时观测上下文时加显式关闭值，不放宽 `null`）。G1：`targetVersion` 是正安全整数，写字符串的 plan 被 `loadPlan` 以 `malformed` 拒，不做静默转换；`handoffControl:"durable"`、`handoffExecution:"mechanical-in-run-v1"`；旧的 `durableAccept`／`ownershipIsolation`／`evidenceRetention` 是删掉的，不是迁到别的字段。
9. **预算**：`--task-tokens` 是一个任务全部阶段／尝试／续跑的**累计**上限，实际工作设 ≥1,000,000；估算 grant 是常量 `ESTIMATE_GRANT`（250k／900 s）。⚠️ Web 派活在 `blocked-capability` 时给每个任务 `complex-1m-default`（3M token、3 attempts、4 h）并覆盖 contract ⇒ **真钱跑前先 `proposal-edit` 封顶，并在 ccloop 实际收到的 `loop-contract.json` 里核**。花费上限命令只进命令台账；对账花费记 `unattributed`；`POST /api/chains` 不受花费上限约束（政策问题，未改）。
10. **skills**：只对带 skill 集的 claude run 去掉 `--disable-slash-commands`；skill 集声明在 loop 方案上、不进 ccloop 合约；profile 在 confirm 时冻结；已确认任务上声明没变就沿用冻结名单、不起 syncskill；agent kind 取自 ccloop `listAgents`，在 confirm／set-task-loop 就拒不支持的 kind。三个 skill 字段（plugin／codex／omp）互斥。**OMP 永远带 `--no-skills`／`--no-extensions`**：开 OMP 自己的发现会加载操作者机器上的任意 skill，run 不可复现。claude 下 plugin skill 以 `orca-run-skills:<名>` 出现，提示词要点名 skill 就得用这个带前缀的名字。
11. **OMP**：作为可选安装进 detect、精确模型解析、受保护 preview/apply、面板选择；模型从每台机器的 OMP 配置探测，**不把任何本机选择器（如 `local-litellm/…`）设为默认**。Git 忽略文件与主机侧写入不在 changed-path 检查内 ⇒ **不是沙箱**；一次验收是 pilot，不是可靠性。**OMP single-call（estimate／clarify／split）**：旧结论「OMP 没有逐次输出上限、会自动重试 ⇒ `singleCallExecution` 保持 null」已被人 2026-10-14 选定的方案 A＋Orca 按目录上限预占取代（选项调研 `docs/superpowers/specs/2026-10-14-omp-single-call-options.md`，设计 `…-omp-single-call-design.md` §1）：**不建计量代理**（很多人的 omp 直连 https provider，正向代理拒 `CONNECT` 会全挂）；上限与窗口**信 `omp models --json` 所选行**（含 omp 自己编的默认值，人知情）；spawn 前复核、叠加配置关掉重试／回退；omp 只服务 soft 模式。实现已在 main（原 §3.3c 小节已压缩，见 git 历史，§十）。
12. **合入方案**：仓库默认＋组拷贝＋确认即批准；方法只有 `merge`／`squash`；冲突经 owner 批准后派 agent 解。改密码成功作废该用户全部会话。
13. **Results／保存成果**：按真实 owner／attempt／revision 展示；可选 token 的 `null` 只表示上限无限，不表示用量为零；保存验证只跑新的 check／verifier、只记新用量，不改写原失败与历史；旧 archive 缺真实发布命名空间 ref 时明确不可用，**不能从当前仓伪造历史证据或批准**；缺 marker／ready／worker 不证明零用量或自动执行授权。
14. **D-launch（`orca chain`）**：外部监督进程；`--goal` 必填；四条硬上限；停链＝当前会话跑完再停；闸门被改即停；拒绝嵌套；`--max-budget-usd` 是**软上限**。

### 5.3 边界

- *** **push 由人做，或人在消息开头敲 `allow-push` 后由 agent 做**（人统一择时推，agent 不提醒；2026-11-13 起，闸门 spec §12）。*** 自 `feat(gate): let agents do the forms git protects; …` 起，agent 在 Orca 里可以 `git merge --ff-only`（含进 main）、`git branch -d`、不带 force 的 `git worktree remove`；强制形式（`-D`、`-d -f`、`remove --force`、`prune`、非 ff 合入 main、`gh pr merge`）仍被闸门拦（AGENTS.md Rule 15，闸门 spec §11）。ccloop／ccmem 已对齐同一组形式（会话 `1710772d`）。
- **操作原则**（`goal.md` §1.1、§1.2，人 2026-10-18）：agent 能做的替人做、人少填、保留改默认值；所有动作在 Web UI 能完成、agent 通路能走完，不依赖命令行。
- **本仓库的规则不外溢**到 ccloop／ccmem／syncskill；对姊妹仓**先报再动、守它们自己的规则**（人 2026-09-03「需要时允许改」），push 仍每次单独授权。ccloop 改既有判据要人**逐条点名**（ccloop 人裁 88／Rule 15）——「按你的建议办」不是改判据的授权。
- **Rule 17**：写仓库外（`~/.orca`）的判据必须改道；新建目录 0700、文件 0600 显式给；已存在的文件不改 mode。仓库外路径的缺省值一律从**传入的 env** 推，不用 `os.homedir()`。
- 付费 claude、真 codex、真 provider、删用户数据、杀非己进程：**每一次都要人重新开口**；授权不跨会话延续。

---

## 六、坑（**每一条都真栽过**；出处在 git 历史，见 §十）

### 6.1 「绿」为什么会是空的

*** **一条判据在被【看到】打红之前，它不是判据。** *** 已知的独立形状（不要合并它们）：
1. 判据本身空（断言 `status >= 400`，POST 的根本不是路由，404 照绿）。
2. 守卫冗余：旁边还有一道 ⇒ 写变异表先问「这个分支是不是【唯一】挡住它的东西」，钉不住就**登记为冗余守卫，不编假判据**。
3. 从错的地方看（按事件名选 schema 的路上 literal 不可观测）⇒ 有办法看见就不许登记成看不见。
4. 链式依赖证明不了一行路由承重 ⇒ 要一个只有那一行会挡住的对象。
5. 判据拿代码和自己比（断言 == 被测代码里的常量）⇒ 钉字面量。**期望值一律写字面量**，不由被测函数算。
6. 中间隔着一条先炸的断言 ⇒ 用**故障注入**，不是删除式变异。**「红在哪条断言」不可靠，要量什么就直接量什么。**
7. 一个变量同时「被判断」又「被展示」：任一端的规范化会静默解除另一端的守卫 ⇒ 拆成两个变量；判别法：删掉新守卫，看行为变不变。
8. 一个守卫可以被它前面的 schema 完全遮蔽 ⇒ 变异打承重的那一处（schema literal）。「对生产对端恒真」≠「无判据覆盖」，中间隔着夹具。
- 涉及时钟的判据只断言「拒绝了」一定空 ⇒ 断言**哪个时钟被问了**。形状断言旁边要有**值**断言。只断言 verdict 不断言理由的看不见整支变异。
- 「什么都没发生」没法轮询到完成 ⇒ 观测有界窗口；立刻读「0」对异步写入稳定假绿（vitest 里 fire-and-forget 写约 500 ms 才落盘）。
- 排在被测调用【之前】、读回测试自己刚写的值的断言，永远不可能红。RED 阶段就绿的判据几乎一定是空的。
- 夹具对所有输入答同一常量会让「张冠李戴」不可见；夹具默认值要两个方向都量（删闸门见红、翻转默认值见红）；夹具要覆盖**默认路径**。
- fake 只认形状，不认真 API 的约束（fake claude 不校验 `--json-schema`）⇒ 交给真 CLI 的参数至少一条判据直接读 runner 实际传了什么；真付费跑前先让 tee 留原始回包。

### 6.2 变异怎么做才算证据

- **变异只在 `git clone --local` 副本里做**，主工作树全程零触碰（不许 `stash`／`reset`／`checkout`）；还原证明看 `git diff` 与 `git diff --cached` 的**字节数**。副本只克隆**已提交**状态；副本无 `node_modules`（软链主树，删副本前 `/bin/rm -f` 软链本身）；副本里跑 spawn 场景要带 `ORCA_CCLOOP_BIN`。
- 变异落没落上去用 `shasum -a 256` 前后比；每组变异先跑出一次**绿基线**；靠崩溃（`no tests`、模块加载失败）变红不是证据。
- 表齐 ≠ 覆盖齐：每个 `finally`／失败路径也点名变异；变异表带「喂它的场景」一列；改构建配置的变异要量**产物**。
- 「零杀伤」只相对于跑过的文件范围成立 ⇒ 判「无覆盖」前在全套上跑一次。跨 Task 的红证要两个 Task 都落地后**真的重跑一次**。
- 变异会留孤儿进程 ⇒ 前后各 `pgrep -fl "ccloop-agents-version|worker.js"`，杀进程要人授权。变异运行器自己会坏 ⇒ 先喂坏输入自检。
- Tier 0 闸门在 clone 里也拦 `git pull`／`merge`／`reset`／`restore`／`checkout`／`clean`／`worktree remove` ⇒ 要新版本就重新 clone；还原用 `cat 原文件 > 目标`；合并预演用只读 `git merge-tree --write-tree`。被当作 `ORCA_CCLOOP_BIN` 的 clone 不许同时做变异。
- 写实现与验变异不能是同一个上下文。改写既有判据的注释要写「这条现在编码什么」，复审对可疑改写跑 BASE vs HEAD 同一变异。验收改写类提交时扫 diff 里被删的注释行：已发布的只许追加（ERRATUM），不许替换。

### 6.3 预言「红在哪」

防假（脑内跑到底，X 之前有没有别的断言先炸）、防不全（被删的那一行还有谁在走；写「红在 X 且仅 X」，不留「至少」）、防同名（点名断言里的字面量从哪个字段来）。
**普查写成命令，不靠脑补。** 条件预言（「若…也会红」）要量；「冗余守卫」的预言两个方向都会错。

### 6.4 spec／计划／评审／派席

- 凡是够不着的动作只能**检测＋降级**，不能声称禁止。多子句谓词每一支要有独占判据。「照抄 X」是可现测的断言；措施对 ≠ 理由对，分别验。
- 同一轮的修法会互相拆台 ⇒ 修完一批两两对撞；评审修法本身；评审员的修法与顺带论断都要现测，**不照抄评审员的数字**。
- 计划正文里的 shell 自审看不见：未赋值变量用 `"${VAR:?msg}"`；`<占位符>` 会被当重定向。计划代码块会 import 未来、调用不存在的 helper、用不存在的 API ⇒ 开工逐个现核。
- 扫描器要有**必抓**与**必不抓**两组样本；恒命中全部行与恒返回 0 一样没用（`grep` 配 NUL 会截断模式）；扫控制字节用 python 读字节；扫描词要覆盖语料的语言（中文活文档）。
- 改线上 schema 的轮次，收尾要在最终树上跑**被改代码的整个镜像目录**（不是逐文件挑），改哪个仓就在那个仓跑。⚠️ 全量门只在人说打 tag 前（`AGENTS.md` Rule 18，人裁 2026-10-19／20；本条旧文「收尾全量门不能省」被它取代，会话 `3831d12f`）。
- 跨模块新流程至少一席复审＋一席终审；**别跳过全分支终审**——它找的全在任务之间的缝上（「两条合理设计叠出死路」分开审看不见）。
- 子代理：会动主树（stash、临时撤文件）、会杀进程、会试 amend、会替人署名、会把自己的模型写进 `Co-Authored-By`、会自扩范围（无上限轮询）、报告的计数／行号／「跑过变异」会错 ⇒ 派发里写死禁令、提交消息用 `git commit -F` 给全文、收货时核原始日志、`git status` 与 `git log -1 --format=%B`。子代理写不了报告文件，让它放在最终消息里。API 周额度会中途打断子代理（429）⇒ 先现核两仓状态，零改动就原样重派。
- 给人建议前，理由里的每个事实都现核；给人审的清单要落盘、带编号、计数可复算；erratum 里不写计数，点名。
- 成本形状（只抄工具报数）：单席 60k–850k token；一个 Task 三到五席；SDD 一轮约 40 席；历轮钩子报 $60–$277。控制器做 2–3 个 Task 就该交接。大动作前先跟人报工具给出的预估。

### 6.5 文档与「写下即过期」

- 「本文未发布」「现测 X 不存在」写下那一刻就开始过期 ⇒ 引用前去来源现看。改任何文档前先 `ls-remote`＋`merge-base --is-ancestor` 判发布，检查失败即停写。
- 「已就地更正」「已修」也是预言 ⇒ 引用前去被修的那一行看。「顶层找不到」不是「已离开」：据缺席移走／删除人的数据要正向证据。
- 🔴 **压缩活文档最常见的错是丢结论** ⇒ 写完整节替换，必须把 `git diff` 的 `-` 行单独抽出来逐条过一遍（不是可选项）。撤回一条规则要 grep 全文逐处改。
- markdown 表格中间插内容会切断表 ⇒ 改表后整份读回。注释里写「会答 500」之前先量。

### 6.6 工具骗法

- **rtk**：`git status --porcelain` 空时打印 `ok`（`| wc -c` 下 rtk 报 2、`/usr/bin/git` 报 0）；`git diff | wc -c` 把 0 报成 1；长 `grep` 截断成 `[+N more]`；含括号的正则报错；`rtk proxy git log` 会漏 HEAD 那一笔；目录列表漏 `dist/`；**`grep` 会静默漏行且不提示**（1 行 vs 实际 5 行）。⇒ *** **验证性 git 一律 `/usr/bin/git`；目录列表与计数一律 `rtk proxy`／python＋重定向＋整份读回。派给子代理的 brief 里也写明。** ***
- **git**：`git checkout -- <file>` 从索引恢复不是 HEAD；`git diff` 看不见未跟踪文件 ⇒ `shasum`；`git add <已跟踪> <被 ignore>` 加一半且非 0 退出 ⇒ **`.superpowers/sdd/**` 必须单独 `git add -f`**；`rev-parse --absolute-git-dir` 返回 realpath（`/tmp`→`/private/tmp`）；监督进程的 git 一律`-c core.hooksPath=/dev/null -c core.fsmonitor=false`；`core.hooksPath` 是本地 config，由 `npm prepare` 装、`verify` 断言；`orca checkpoint write` 要求干净树。
- **shell**：zsh 吃掉无引号 glob、对无引号变量不分词（`kill $pids` 一个都没杀）⇒ 后台进程写成 bash 脚本＋数组，结束逐个 `ps -p`；管道与复合命令吞退出码；shell 状态不跨 Bash 调用；**本机 `rm`／`cp` 有 `-i` alias ⇒ 一律 `/bin/rm -rf` 与 `cat 原件 > 目标`**；`rm -rf $(…)` 被安全检查拦，先打印再删字面路径；macOS 没有 `timeout(1)`；后台任务通知报的退出码是最后一条命令的，真 RC 写进日志再读。
- **字节**：工具调用里写 NUL 类转义会落成裸字节（git 判二进制，评审包只剩 `Binary files differ`）；写文件工具会把 NFD 规范成 NFC、把 `\u` 转义换成字面字符⇒ 这类源码用 python 写并按字节核。读人的配置只打印需要的键，**不打印 `env`**。
- **Claude Code 钩子**：子代理工具调用的钩子 stdin 里 `session_id`／`transcript_path`／`cwd` 都是父会话的，只有 `agent_id`／`agent_type` 能区分；PreToolUse `exit 2` 拦父子代理，钩子出错／超时则放行；`deny` 看得穿 `&&`、看不穿 `sh -c`。transcript 的 `message.model` 分不出 1M。
- **SQLite**：`mode=ro` 仍会改 `-shm` 的 mtime，不是零触碰证明。真实库只用 backup API／`VACUUM INTO` 做副本再动。

### 6.7 测试与构建

- 全新 clone／worktree 跑 `tests/panel` 前先 `npm run build --workspace web`，否则 `panel-dist-missing` 假红；改了 web 要重 build 再重起面板（旧进程服务旧 `web/dist`）。
- *** **worktree 的软链 `node_modules` 永远不要 `git add -A`。** *** 并行时收工前看一眼 `git status`（后台进程曾往工作树写重复行）。
- 🔴 *** **软链着主仓 `node_modules` 的 worktree 里绝不能跑 `npm ci`：它会穿过软链清空主仓的 `node_modules`**（会话 `3ea8a21e` 实测：主仓只剩空目录，钩子的 `tsx` 消失、面板服务靠已加载模块撑着），之后才删软链、往 worktree 自己装。⚠️ 那次的 `unlink` 本来写在同一条命令里，但闸门因为子 shell／分组**整条拒掉**，`unlink` 根本没跑——**被闸门拒的复合命令里每一步都没执行**，重发前先核前置状态。恢复：主仓 `npm ci`（锁文件相同即可复现）＋重启面板。worktree 要真依赖：`/bin/cp -Rc <主仓>/node_modules <wt>/node_modules`（APFS 克隆，秒级），再 `npm install <包> --prefer-offline`（不加 `--prefer-offline` 时 npm 卡住 >10 分钟无子进程）。
- **临时目录泄漏护栏**：每个测试文件一个临时根（`tests/setup/scopeTmpdir.ts`），`node scripts/check-tmp-leak.mjs`（两仓都有）要 0 残留；`TMPDIR` 要**短、真目录**（如 `mktemp -d /private/tmp/cl-XXXX`）——放 scratchpad 下 tsx socket 超 104 字节、用软链则路径判据红。
- `verify:control` 必须配**只指向 fake** 的 `ORCA_AGENTS_TABLE`，fake codex 用 `integration` 模式（`ok`／`script` 会让 `ccloopProtocol.integration` 红）。
- `npm run verify` 是 `&&` 链：有预期红时**逐段单跑各取 RC**；它打印多档计数，别混着比；跨 Task 比红集合要同一套 env（skip 变 run 不是新红）。
- 改 runner／fixture 后跑它的整个镜像目录（`npm test` 会按镜像目录选；会话 `3831d12f` 实测：只挑点名文件漏了 ccloop `claudeSkillPluginDir.test.ts` 里嵌着的 `--json-schema` 金样）；逐 Task 只跑点名文件会漏别处嵌着的同形夹具。「少跑一条」在 vitest 里是绿的 ⇒ 另加 `.length` 判据。
- vitest 5 不认 `--minWorkers`；`useEffect` 在 `renderToStaticMarkup` 下不跑；`vi.resetModules()` 后类身份不同；jsdom 不加载 CSS ⇒ 只靠 CSS 的行为要直接读样式表；i18next `addResourceBundle` 会改写你 import 的对象；伪语言判据会被插值剥掉；新 `t()` 位置要在中文下断言完整文字并跑「放回英文」变异。
- web 测试默认超时 15 s（`web/vite.config.ts`）；Node `setTimeout` 超过 2,147,483,647 ms 变 1 ms，「不设限」的时长要先截断。
- `fetch` 测不了路径穿越（客户端折叠 `..`）⇒ 用 `node:http` 发原始 path；省略 `bind` 会绑所有网卡；「空 env」在本仓库等于真的 `~/.orca` ⇒ 起服务器的判据显式改道。
- express 5：注册在错误处理器之后的路由照样匹配（`src/panel/api.ts` 里相反的那句注释实测为假，按 Rule 3 没动，别据它改路由顺序）。
- Node 22.13.1 上 `execFile` 的 ENOTDIR／ENOEXEC 同步抛，ENOEXEC 的 `code` 是 `"Unknown system error -8"`；判 spawn 失败看 `error.syscall === "spawn"`。
- `npm audit` 文字报告会折叠 high／critical ⇒ 用 `--json`。真进程判据要显式 teardown，「杀掉 tsx」≠「杀掉在监听的进程」⇒ detached＋对负 pid 发信号。
- 本机 claude 会被随时重装（同版本也会）⇒ 付费跑前后记装目录 mtime；ccloop 不留结果包，报花费套 `scripts/claude-tee.mjs`。`--no-session-persistence` 仍会建空 `~/.claude/projects/<cwd>/memory/`。把 `ANTHROPIC_BASE_URL` 指向无人监听端口可零成本量启动期副作用。
- 手动起面板时 `ORCA_*=…` 不 `export` 就传不进子进程，会写进真 `~/.orca`。
- **web 文案受两处跨包判据约束**：web 的英文 metrics 说明必须与服务端句子逐字一致（根 `tests/metrics/noteCodes.test.ts`，句子在 `src/metrics/compute.ts`，金样 `tests/fixtures/metrics/golden.json` 跟着变）⇒ 改 web 文案后跑根 `tests/metrics`；根测试 `tests/panel/scanPanelText.test.ts`（`scripts/scan-panel-text.mjs`）把 `web/src` 里带空格的字符串字面量当未翻译文案（CSS 选择器也算）——**只跑 `--ws check` 看不见这两条**。jsdom 不实现 `isContentEditable`；新 DOM 测试文件首行要 `// @vitest-environment jsdom`（web 默认 node）；locale 是具名导出。
- **别在有门在跑时对主检出 `npm ci`**（会话 `f2558b8e` 实栽）：各 worktree 的 `node_modules` 多是软链到主检出；另一个门正写 `node_modules/.vitest-cache` 时 `npm ci` 删到一半 ENOTEMPTY 失败，主检出（连 hook 用的 `tsx`）坏约 3 分钟。先 `ps` 确认无 vitest，或在 worktree 里删掉软链（`/bin/rm -f node_modules web/node_modules`，只删链接）后独立安装；repin 一律这样做（`pin-ccloop.mjs` 会 `npm install`，软链会改到主检出）。

- **syncskill 的 vitest 排除 `**/.claude/**`**：在 `.claude/worktrees/…` 下跑 `npm test` 选中 0 文件，看起来是绿（会话 `c9926f89` 一个子 agent 报过「1160 passed」，实际是别处跑的）。syncskill 的 worktree 建在 `.claude` 之外。
- **Orca 的 Tier 0 闸门 hook 判不了「一条命令里多个 git 调用」或 `git -C "$var"`**，会整条拦下（「Could not decide」）——每条 Bash 只放一个 git 动作、路径写字面量（会话 `c9926f89` 实测）。
- **「拆除时 ENOTEMPTY」先查谁还在写**：会话 `c9926f89` 四次门里的这类红，根因是面板 `close()` 之后后台测量还在写 state dir（产品缺陷），不是负载。

### 6.8 ccloop 侧（Orca 用到时要知道）

- `run`／`resume` 退出码 `succeeded ? 0 : 2`，四个非成功终态压成 2 ⇒ 读 `loop-state.json` 的 `status`；`blocked_waiting_human` 是终态且不可 resume。
- `scripted` adapter 不产 `diffPatch`；`readDiffPatch` 有三条静默空补丁路；`evaluatePathPolicy` 是纯事后检测器，`denylistPaths`／`maxFilesTouched` 只查 agent 自报。
- 驱动正常落地的 run 在视图里显示为 `settled-recoverable`（`landed` 是中间态），落地看 `RunViewV1.git.landedCommit`。
- 两仓 canonical JSON 排 key 算法不同（ccloop `localeCompare`，Orca 按 code unit），且 ccloop accept 会按自己的算法重写 envelope ⇒ 跨仓比哈希只对单个字符串可靠。
- ccloop 的安装表读取要求文件 0600、属主是自己、组／他人不可写（父目录同样）、`realpath` 等于自身（写 `/private/tmp/…`）；`version` 必须等于 fake 对 `--version` 的回答。
- 本机 `kern.maxprocperuid` 5,333、`kern.maxfiles` 245,760（2026-10-02 现测）；每个在飞任务至少 3 个进程；约 1,700 并发是**推算**——大规模并行前要实测定「同时启动任务数上限」。
- fake codex 恒报改了 `answer.txt` ⇒ loop task 的 E2E 要把它放进 `targetPaths`；CLI 遇到 loop task 拒 `loop-plan-cli-unsupported`。
- 按工作目录找夹具的判据（`subprocessClaudeAdapter` 的 `fake-claude.mjs`）在别处用 `--root` 跑会假红 ⇒ 变异和全量一律 `cd` 进 clone 再跑。

### 6.9 其它单条教训（各栽过一次，仍成立）

- 🔴 **`/tmp` 会被 macOS 周期清理吃掉整棵树**（2026-09-24 实测一棵树只剩目录骨架、`.git` 没了）——**本会话的两个分支工作树就在 `/private/tmp`**，长期不合会丢。
- 任何 catch 兜底都要问「它吞的是不是会连锁的失败」（曾让全 store 发布卡死）；判据要正向观测副作用（outbox `delivered=1`），不只看终态。
- 跨仓词表／空值语义不一致反复是根因（`null` 用量、`missing`、`complete`／`partial`、「isolated」、退出码约定）⇒ 接字段前逐个问「对端这个词是什么意思」。
- 宣称一条链路「能跑」前，逐个函数数 `src/` 里的调用方（只有测试调用的函数会让冒烟绿、生产到不了）。同名不同义是一类根因（`targetVersion`）。
- `capabilitiesSchema` 住在 `src/control/webProtocol.ts`，不是 `schema.ts`——反过来 import 会成运行期 ESM 环（typecheck 看不出）。
- 写验收判据前先问：这条判据的红因在本轮范围内吗（会从描述改动前状态的基线继承到达不成的目标）。核守卫先核终点走的是哪个守卫。「1:1」假设去数两边的字段。
- 「已知红名单」本身会过期 ⇒ 名单机械判（ccloop `scripts/check-known-reds.mjs`），引用前确认是哪一轮测的。
- 在「关闭某类缺陷」的那一波里顺手多修一处，正是新引入该类缺陷的地方 ⇒ 派发写明「看见了就报，不要顺手修」，收货问「有没有修清单之外的东西」。
- 「BASE 红、HEAD 绿」也会把设计上有意去掉的交叉核对判成放宽；改夹具转绿的既有判据没有机械检查 ⇒ 夹具 diff 单列给人。
- 并行写计划 ⇒ 后面 Task 的 before 锚点是前面 Task 落地前的代码 ⇒ 写「树是真相：增量改、不重建」。两席并行起草要先写共享接口契约。
- 声称「不改持久化 schema」前数一遍所有写入点（展开 `{...x}` 还是逐字段）。修「某检查挡住了 X」要找齐所有同类检查，判据量被宣称的那一层。
- 计划给的夹具可能在方法已被绑定走之后才替换 ⇒ 「先红」这一步是在量夹具本身。子代理建议的修法里用到的 API 先在本机量。
- 传输类判据至少放一个跨读块边界的多字节字符；清理派生进程的判据先等进程退出；人给的判据也可能量不出来 ⇒ 先跑修复前的量测确认能分出修前修后。
- 能在一处兜住的不要逐个改（一个 setup 文件让泄漏归零）；模块顶层副作用随 import 扩散。
- 「env 原样透传」这类标题承诺要用只可能从错误来源出现的哨兵值去量。真 verifier 会引用规则原文 ⇒ 子串匹配的 `rejectOn` 是毒药（已改为交 verifier 判断）。
- 在 worktree 里改代码时别同时在同一棵树上跑全量（基线作废）；按子串做锚点的替换会误中更深缩进的同形行 ⇒ 整行相等匹配。
- `Record`＋`as` 构造的对象类型里的必填字段是空话 ⇒ 展开进带类型的字面量，用「删字段」变异确认 tsc 真红；调用方给「没有」是 `null` 还是 `undefined`，先读调用方。
- 「期望零命中」的扫描先排除本轮故意喂的反例；正则定位 helper 不准时换 AST（`beforeEach` 间接调用仍是盲区）。
- 生成 golden 后整份读一遍对着夹具条数核（宽容读取器会悄悄吞坏行）；数判据条数按行首匹配。
- git 细节：`commit -m … -- <未跟踪>` 报 pathspec ⇒ 先 `git add`；cherry-pick／merge 进行中 `commit -- <path>` 得 exit 128；带路径时 `--only` 本来就是默认；没配身份不足以让 commit 失败（要 `user.useConfigOnly=true`）。Claude Code 只记有 stdout 的钩子；`ls -t | head -1` 取「最新 transcript」会选到别的会话。

---

## 七、代码／协议在哪

- `src/{agents,chain,checkpoint,control,corrections,entry,gate,ledger,level,memory,metrics,panel,scheduler,service,skills}/`＋`src/cli.ts`；前端 `web/`（根 `workspaces`）；agent 用的 skill 在 `skills/orca-control/`。CLI 退出码 0/1/2，另有 3（plan 级）、5（提交被钩子拒）、6（metrics 有坏行）。
- `npm run verify`（发版门，spec `2026-10-20-test-scope-and-release-gate-design.md`，会话 `3831d12f`）串：`check-release-gate`（无 `ORCA_RELEASE_TAG` 即 exit 2）、typecheck、build、`check-gate-env`、`verify-suite`（整套只跑一遍，带 `ORCA_CONTROL_VERIFY=1` 与 chain 两变量）、台账校验、`CLAUDE.md` 行数、hooksPath、web build、`verify:ccloop-pin`、`verify:panel`、`--ws check`。`verify:control`／`verify:scheduler`／`verify:chain` 仍可按名单跑，已不在链里。日常 `npm test`＝按改动选测试（`scripts/test-affected.mjs`），整套是 `npm run test:all`。另有 `verify:saved-result`。
- ⚠️ **`.superpowers/sdd/` 整个被 gitignore** ⇒ 留存物必须单独 `git add -f`。不删 SDD 工作区。
- **ccloop 测试副本**（不要建 worktree）：
  ```sh
  /usr/bin/git clone --local /Users/biran/code/skills/orca/ccloop "${DEST:?set DEST}"
  ln -s /Users/biran/code/skills/orca/ccloop/node_modules "${DEST}/node_modules"
  cd "${DEST}" && npm run build      # dist/ 被 gitignore，不 build 会假红
  ```
  安装表 `ORCA_AGENTS_TABLE`（schema `ccloop-agents-table-v1`）的 `command` **只能指向副本里的 fake**（`tests/fixtures/fake-codex.mjs`／`fake-claude-cli.mjs`／OMP 的 `tests/fixtures/fake-omp.mjs`）；现成写法看 `tests/control/fixtures/ccloopWorld.ts` 的 `agentsTable`。
- **控制协议**：ccloop `control` 方法集 `capabilities`／`accept`／`inspect`／`handoff`／`collect`／`read-evidence`，一次一进程的 JSON-over-stdio，状态全在文件里。`capabilities` 答 v2 八字段；唯一的 schema 例外：ccloop `requestBoundProof.*Dimensions` 是任意字符串数组，Orca 要求排序去重的枚举（将来非 null 写错时 fail closed）。envelope protocol 3／4，`work` 分 `loop`／`single-call`，`singleCallExecution` 兄弟字段（claude `"v1"`，codex `null`；omp 在 single-call 分支上按目录行给 `"v1"`／`null`，并多一个 `singleCallOutputCap`，Orca 侧 `.nullable().optional()`）。
- **水位／检查点**：水位＝transcript 最近主链消息的 input＋cache_read＋cache_creation，T1 330,000／T2 450,000；`orca dev level --hook claude-code` 挂 PostToolUse；子代理调用完全静默、自己的水位不测。`orca dev resume` 重跑检查点里记录的 shell 命令。
- **Tier 0 闸门**：`.claude/settings.json` 的 PreToolUse `orca dev gate --hook claude-code`＋`permissions.deny`，拦 push、非 fast-forward 合入 main、强制删分支（`-D`／`-d -f`／删 main）、强制删 worktree／`prune`、`gh` 对外写；`merge --ff-only`、`branch -d`、不带 force 的 `worktree remove` 放行（2026-10-18）。改 deny 列表要同步 `src/gate/settings.ts`，`tests/gate/settings.test.ts` 钉着它的 sha256。已知放行：写成脚本再执行、`python3 -c`、git alias、`-c core.hooksPath=`、`--no-verify`、`ExitWorktree`、`rm -rf` worktree 目录；有 `allow-push` 授权时放行普通 `git push origin <ref>`（2026-11-13，`src/gate/pushGrant.ts`；`permissions.deny` 已不含 push）；已知过度拦：main 上 `git branch -f`、`merge --abort`、`rebase --continue`。威胁模型是合作型 agent 的失手，不是对抗。
- **关键环境变量**：`ORCA_CCLOOP_BIN`（本地覆盖）、`ORCA_AGENTS_TABLE`、`ORCA_SYNCSKILL_BIN`、`ORCA_CCMEM_BIN`、`ORCA_CORRECTIONS_DIR`（都是绝对路径，空＝未配置）。

---

## 八、什么在等人（awaitingHuman）

**当前待人（2026-12-24 第二批，会话 `3cfef477` 更新；取代此前各轮的同名条目）**：
   - 请人过目会话 `3cfef477` 的可逆决定：没有需求评审的组由评审自动放行「计划要的」测试改动（关：`orca project set-criteria-review --off`）；系统调试组与流程子组的测试改动留给人；归档判官组的链接不再打开；`--derived-of` 与 `--criteria-review-tokens` 删除；退役时父组未关的旗保持红；做完的组不再因任务状态喊人；ccmem 删 `path_list`。
   - `orca_archived_files` 仓库里有 221 条未提交的删除（归档 `worktrees-20261223/` 已进废纸篓，清空才释放约 1.6 GB）：提交还是恢复由人定。
   - #761 要在测试者的机器，或带严格旧 schema 的库副本上验：本机的 `memories` 表没有那条 CHECK，修复前后都成功。
   - 请人过目会话 `0bf4bcd6` 的可逆决定：放行规则只留 `sameDecisionKind` 一处判断；ccmem 会话内替换默认开（`converge.mode: "shadow"` 可停）；规则被事实纠正后仍是规则；替换不带过去的信任分；插件转来的消息也不触发召回；`ccmem list` 文本多一行总数；两条负载敏感测试放宽时间。
   - 请人过目 2026-12-24 的可逆决定：记忆直接进对话且 20 条 prompt 内不重复；置顶记忆在检索里不再优先（它们在开局稳定段里）；撤回的过期标记永久不再自动标；没有 embedding 时不设下限；停放的续跑优先于新任务。
   - 请人过目本会话的可逆决定：撤销命令改由 Orca 写（推翻 10-18 裁定）；`decision metrics --json` 的报告移进 `.body`；ccmem 参数错误一律 exit 64；syncskill 的 `--json` 从不提问、要人决定时 exit 4；web 类型图上限 68→70、`--help` 加载上限 163→165、`startupLoadSet` 上限 37。
   - `textstats-paid-20261203`、`wordkit-paid-c9926f89` 两个孤儿付费组最早约 2027-01-20 起会被自动回收；要留就 `orca orchestration set --orphan-hold <id>`。
   - ccmem 攒批抽取没上线，人裁（2026-12-24）12-31 看完一周数据再定要不要重开：约可省三到四成抽取费用，代价是再花一笔对照（用新片段、方案先定）并接受条数变多；依据在 ccmem spec `2026-12-24-batched-extraction-design.md` §10，代码在 ccmem 分支 `work/2026-12-24-batch-extraction`。Q3 存量付费计划（外推 130–510 USD）要另行授权。
   - 测试者那台机器：拉新代码后 `ccmem admin daemon restart` 一次；`gc --include-artifacts --apply` 与 `pre-…` 具名快照清理由测试者决定。
   - 请人过目的裁定：#766 判据放宽、有削弱信号的测试改动直接等人、syncskill `replaced/` 不自动清理、水位 hook 用同系列模型的窗口估算；第三批的 D1（导出写不出不再停全店）、D2（关机不冻结可接管的 run）、D9（缺 submodule／LFS 内容也算 done）。
   - 已裁、不再列为待办：`estimator` 改名不做；归档组证据默认不自动删；#712 pre-push 拦截暂不加。
   - 台账（意见已在会话 `3cfef477` 交人转发；归档伴随文件不在本机，别在本机关条目）：可关 #717 #725 #762 #763 #765 #774 #776 #795 #796 #798 #799；#718 只剩「打印的恰好限额」「两个任务同时重启」没走到；等数据 #670（最早 2027-01-19）#698 #742 #743 #760 #777；等测试者 #629 #686 #758 #761。
   - 建议搁置：Board 预算回退新协议、#764 的取消／可信启动、结构化 smoke，以及 #644/#646/#716/#686/#694/#696/#697/#699/#700。

**回退与行为提醒（仍成立）**：
   - control schema 已是 31：schema 30 及更早的制品打不开这个库（`release-store-schema-incompatible`）。退回：先停面板，用 `orca store restore --from <快照>` 还原迁移前的快照（文件名见 §3.最新；会被轮转，要长期留就先改名复制一份），再选旧制品；快照之后的工作会丢。更早的制品还会拒读带 #721 新字段的组。
   - `orca release use` 会重启正在运行的面板，只切换不重启用 `--no-restart`；CLI 不兼容比它旧的面板。
   - ccmem 的迁移由 daemon 自己做（先备份、写 audit；失败记在 `<dataRoot>/daemon-migration.json`，同一代码不重试）；人工 `admin migrate` 只在没有 daemon 时用。迁移备份默认留 2 份。
   - 面板每次打开会删 run 已不在的 usage 事件；库快照统一保留最新 3 份＋最近 2 次切换，具名快照永不自动删。
   - ccmem 的 `sharp` install script 被 npm 策略拦下，只有改用 transformers 嵌入才需要人批准。

> 2026-12-23 压缩（会话 `e9fcad69`）：此前 `000…` 编号的 20 条按上面两段合并，已了结、已被取代和「意见已转给测试者」的删去；原文取本次提交的父提交。

00. **更早各轮仍未了结的待人项**（2026-12-18 会话 `c371d66d` 压缩：各轮的推送请求都已了结——2026-12-18 四仓本地 main＝`origin/main`；P1 泄露的三个密钥已轮换（原 00 条自述）；已做完或已被取代的项删去：旧 round 删除（已由 `refactor(scheduler): retire the legacy round engine and its dead helpers (#644 S5)` 完成）、R10-A/B/E/F、ccmem release unit、Orca 本地主线对齐、syncskill rebase 与 #426/#427 推送、4 个旧 Orca worktree 与 `docs/spec-337`／`docs/spec-365` 两支（2026-12-18 现查已不存在）、多处已不存在的临时目录、各轮「请测试者更新」请求、已答复的控制器裁定。原文按 §十 取回。）
   - **#644 完成线未做项**（会话 `c6ce913e`，master spec §9.16.D 各带 oracle；未现核后续是否已做）：ccmem 持久 intake 第一生产者（先过 writer-exclusion gate）；ccmem `release use` 的真 daemon A→B→A（真 launchctl 由人执行）；两个退环（`flow/kinds+kernelBase`、`executionDriver/driverHandoff`）的剩余部分；双门测试裁决（`test:dedup --witness` 长跑）；SyncSkill 独立回滚演练、跨主机断连；ccloop 线上排空回切（`ee3ad0ac`）。
   - **第八轮遗留**（会话 `20e64d09`，未现核）：把 `docs/examples/profiles/worker-context-realtime.json` 装成 profile 并重启面板；付费 context-handoff 验收（命令见 §3.B B13）；`context-continuations-exhausted` 要不要单独 UI；远端分支 `646e-terminal-counts` 删除（`de02cde1`）。
   - **ccmem #661 非加法迁移**需单独授权（`2d3079f6`、`48bf06d4`）。`orca store scrub` 是否进发布门（`8934914f`）。
   - **ccloop #634**：Rule 15 下四条既有判据的改写仍需人逐条点名，修复分支保留、不合入（`74135111`，未现核）。
   - **syncskill 真 SSH 复核**（#486/#518/#554/#619/#620/#621、upgrade、只读预检、接收端备份保护）：请测试者用隔离远端根跑（`74135111`）。#630 双旗标语义仍未上线。
   - **#417 `work.memory` bundle 余项、#413 真实 Ollama 链路、#363 settle lane 分片、#419 `--all-derived`、#416 codex P0**（`cc03e171`，未现核）。
   - **残留删不删归人**：`/private/tmp/claude-501/s/246049340631/scratchpad`（第七轮，含约 4 GB ccmem 库副本，未现核是否还在）、`~/.claude/ccmem/global.db.bak.*` 与 `com.ccmem.daemon.plist.bak.20261013`、`~/.orca/backups/` 下备份集（清单见 §3.B B14）、`/Users/biran/code/skills/orca/` 下仍在的 `.wt-ccloop-305dad1`、`.wt-paid-acceptance-20261203`、`.wt-paid-acceptance-c9926f89`（2026-12-23 `ls` 现查）、`~/.codex/worktrees/` 下多支（强制清理需人点头）、本地分支 `feat/644-r8-lexical-bm25`（BM25 记录）。nvm 的 22.13.1 可以卸（先关旧终端）。`~/.codex/config.toml` 里失效的 `features.rmcp_client` 行（未现核）。

2. **看真面板**（人此前「先默认通过，之后有问题我会再找你」——不催）：G 轮起的新 UI——Settings → Agents 首次使用检测与安装、`--repo` 面板的「怎么换多项目」、模型不在目录时禁用提交、「按零结算并关闭」、accept-attempt 表单、组详情只渲染当前区域、依赖图层内排序、无改动标记、需求复核面板、Problems 落地回归行、本组放行——以及 F、E、D 轮 UI，都只在 jsdom 测过。#646/#716 窄历史的真实浏览器时延交测试者。
3. **付费真跑（每一次先问）**：
   - #162／#173：一次真跑比较 v4 估算与 task run 的实际用量（v4 至今没被付费验证）。
   - prompt-mode exhausted 的验收：需人先在 agents 配置里加一个 `structuredOutput:"prompt"` 的 codex 安装。
   - `orca chain` 真钱活体验收：要人提交 `.orca/chain.json` 选 model（不存在时开链被 `chain-config-missing` 拒）。
   - 纠正 ⇒ debug task 的付费端到端，推送类合入方案（`push-*`／`github-pr`）的关闭（§3.1 记为没验过）。
   - #385 拆分指令 v9 的三现场评测（`ec9efff6`；goal 原文 `orca_archived_files/evidence-385-goal-text.md`）；#478 付费验收；A3 面板小任务重跑。
4. **只能等外部事件／证物**：自然额度耗尽时的真 `quota-probe`；第三方 provider 的 `structuredOutput:"prompt"`；#237（测试者在自己的 magpie 开请求存档复现一次，看实际发出的 `reasoning.effort`）；#241 后半（测试者 T7 的 `loop-contract.json`）；#191（定论仍缺真样本）；#195（同配置 live 样本）；25 万 input 差的那部分；#539/#543 原 runner、完整 TAP 与回执；#635/#661/#693 测试者库脱敏 verdict／DDL；#696/#697 具名私有样本。
6. **magpie 实验**：「请求存档」人 2026-11-11 已打开；实验按 ccmem handoff §6.5 在**干净会话**里跑（真模型调用每次先问），做完关存档、删目录（未现核是否已做）。
7. **检查点写入**：`dev checkpoint write` 曾被 auto 模式审批拦（2026-12-08 起被允许过；被拦就交人在终端跑或加 Bash 允许规则）。
8. **待人审的控制器裁定**（人回复后删对应项；人此后多次说「有问题先按你的建议执行，最后报给我审核」，但下列未见逐条答复，全文在各会话台账／git 历史）：
   - 会话 `5d3d0c09`：①#478 续跑不多扣 attempt；②#479 只在「已声明分配之和 > 限额」时拒确认；③syncskill #474 `status` 只读；④#477 dry-run 的 `pushed` 改列计划推送（JSON 破坏性变化）；⑤#469 决策路径保留拒绝码；⑥#468 `--apply` 不要 person token；⑦#470 closed 组算已归档；⑧ccmem #475 `daemon.wake.now` 立即唤醒、Stop 去抖 30 s；⑨ccmem #452 off/shadow 时不计数；⑩FTS OR 校准后不翻默认；⑪#289 path B 判据改写；⑫ccmem plist `PATH` 保留新值。
   - 会话 `6add92a5`：#466 只核实逐字等于已确认 required check 的报告命令；launchd 非 Aqua shell 先探 `gui/<uid>/<label>`；ccmem #445 阈值（后被「切下一个健康后端」推翻）；ccmem #452 以「hook 是否跑到」判定；syncskill #462 doctor 认 `agents` 链。
   - 会话 `48bc4690`：#417 明确不支持＋`orca status` ccmem 行常驻 warn；#419 卡在 group cap 的 judge 读成 `failed`；syncskill #404 未声明 links/include 时维持「全部本地」；#411 `--config` 只接受两类文件名。
   - 会话 `c8fc876f`／`9299e610`／`57896c64` 的可逆决定（#401/#402/#387/#385/#370/#395、#400/#393/#390/#389/#383/#369、#382/#384/#392/#394/ccloop #397）。
   - 会话 `0e0846ae`：stuck-runs spec（`2026-11-17-stuck-runs-and-impossible-fixes-design.md`）人未逐条审。会话 `8fa3052e`：「测出的测试条数缺口不可豁免」（未现核）。会话 `74135111` 的可逆决定（#640 仅明确声明可挡、#606 密集图退轻量布局、close 的 TERM-resistant 子进程 SIGKILL、#635 只读诊断不带自动修表、syncskill 先保接收端备份）。
   - 更早：`ffec7b28`、`9ec98639` 各台账 `Ruling:` 行；F13 前台 `orca panel` 是否拒启；门提速候选 `.superpowers/sdd/2026-10-20-repin-w2-test-split/gate-speed-survey.md`；面板项目过滤、Task control 刷新、syncskill 跟进、面板 HTTP＋syncskill 三件、UI 一轮改写四条判据、`b39a5527` 六条可逆决定。
   - ccmem 矛盾审计按签名阈值（`3fed6364`）。
9. **一揽子／历史决定**：「第二个 panel 不挂控制面」维不维持；裁决甲 `plan` 那一半未获指名授权；子系统 B 暂缓到有 `not_my_taste` 行；`import-plan` 的上限按 agent 定的 task 数算；ccloop 的 `setTimeout` 溢出防护要不要对别的客户端也设。
10. **归属行**：若干提交的 `Co-Authored-By` 写的是实施席自己的模型；两笔 trailer 格式小瑕疵——**都不 amend，由人决定**。
11. **安全**：2026-09-17 一把 API key 明文进过 transcript ⇒ 建议轮换（是否在 12-10 轮换的三把之中未现核）；人 2026-12-24 说 ccmem 配置里的 key 已轮换。
13. **ccmem embedding 账号无额度**。
14. `docs/handoff/handoff_ui.md`：UI 的活交接（§七＝当前 UI 状态与待人项）。


### 已知缺口（挂账，登记不修；出处在各台账）

- 执行驱动／④：（卡死类条目 2026-12-23 会话 `e9fcad69` 逐条核对，已不存在或已修的删去，见 §3.最新「第三批」）损坏的 runs／groups 行仍会让整轮驱动失败；有 token 上限的组里，冻结的 run 同时用量未知又快照不完整时只能归档；冻结的 `budget-estimate` run 的 handoff 请求在 `src/` 无消费方（只静态核过）；`continuation-input.json` 不进 ccloop 任何 prompt。
- 用量：有上限的组里，stop 关掉一个因额度被拒的探针时不会记成零，要人结算；冻结时已完成的估算调用照样记 `interrupted`。
- 26(a)（⑤ 一轮，要先做设计）；单 profile 给所有角色时 confirm 强制数值 handoff 阈值（今天的绕法：estimator 与 worker 选不同 profile）。
- agent 选择：`ccloop resume`／`sweep` 不支持 `--agents` 起的 run；claude 工具进程另开进程组时杀不到；claude model 以 `[1m]` 结尾可绕过上下文档位；派活不与确认快照比对。
- 生产部署的 execution profile 快照：spec §5.3 要求、计划与执行都没接（真实环境有 `~/.orca/profile.json` v2 快照，`contextWindowTokens:null`）。
- 面板：web 生产 build 单 chunk 709 kB（gzip 215 kB）超 Vite 500 kB 提示——人裁不修（本机面板，依赖只有 react／i18next；要放公网或 gzip 过 500 kB 再看）；Memory 页曾报 `ccmem-failed:1`（ccmem 侧缺陷，未修）；Web `BudgetEditor` 不显示决定派活的 `handoffControl`／`handoffExecution`；N2 延后小项（socket 属主 uid 不校验、状态目录可写不告警、mcp stdin 结束不 close 等，见 `.superpowers/sdd/2026-10-07-agent-entry/progress.md`）；整合时卡住的远端会让驱动等到 `ORCA_INTEGRATION_TIMEOUT_MS`。
- loop 方案：`evidenceRequired` 子串问题；分钟级收尾窗口要和 ccloop 一起改；`reconcile.ts` 的 `rejectOn: ["nonzero exit"]` 无效（无害）。
- ccloop 侧：恢复窗口不可用时 60 s 不是真上限；`PARTIAL_FLUSH_MARGIN_MS` 在 Orca 手抄一份；`agent-selection.json` 只冻结选择与 hash；stream 用量一轮有四处删了不红（`setEncoding`、写观测的 `catch`、`total !== null`、`observedUsagePath`）、`message_delta` 配对不看 `parent_tool_use_id`；`src/runtime/codex/protocol.ts`／`types.ts` 注释把「真 codex 只在阶段末报 usage」写成事实（已发布，只能追加具名 ERRATUM，未做）；Codex skills 在真模型被杀后的续跑未验。
- 判据层（登记为冗余或弱，未编假判据）：`webFixture`／`createHarness` 的 `capabilities()` 没有独立钩子，用 `setObserved` 写「认领时能力不符」会假绿；`assertCapabilities` strict 分支不查 `requestBoundProof.workDimensions.includes("tokens")`；`ccloopPort.ts` 已发布 ERRATUM 指错段落；`webProtocol` 外层 `.strict()` 冗余；`capabilitySchema.test.ts` 标题证伪不了；旧 `ControlService` claim／continue 路径生产不可达无判据；handoff 宽限在冻结值无效时退回 0；`recoveryBlockers` 等几处换比较器无会红的判据；ccloopProtocol 的 SIGKILL 两行、controlReadApi 键数、controlConfigPort `defaults` 本来就弱；各轮 `minor (deferred)` 行（syncskill 集成、项目过滤、N1 概况串行等）见各自台账。
- 看板：图上不画写集冲突；`orca/<组>` 是否已并入 main／已 push 不显示；run 无开始时间戳故无耗时。Linux `status`／`logs` 不顺手 `enable-linger`。
- 容量：大规模并行前需要实测出的「同时启动任务数上限」（§六.8）。性能：M5／M6 已按 `docs/superpowers/specs/2026-10-09-control-poll-performance-design.md` 做完，其它 N+1 按实测单列。
- **2026-10-18 → 11-10 各轮登记、未修的残余**（2026-11-11 从 §三 的历轮小节移来；后来已修的不再列）：
  - 任务准备命令（会话 `af2ceee1`）：setup 超时的 stop reason 一律 budget 措辞；`setup` 的 `-w` 只认 npm；npm 默认脚本 `start`／`restart` 未豁免；多目录 `writes[].checks` 不核对；嵌套 git 仓库躲过清理会进归档；失败检查命令／证据尾巴之外的详情只在归档里；目标仓 `npm ci` 的 prepare 会改 clone 共享 git config 的 `core.hooksPath`。
  - 依赖与唤醒（会话 `86352010`）：额度探针 P11 没做、P14 的护栏在实际流程里到不了；`recovery list` 的 `deferredWakes[]` 没有年龄（`scheduler_wakes` 无时间列，加列是迁移）。
  - 面板／转录（会话 `4ed8eb65`、`b999cc81`、`e236bbe4`）：转录自动读取在飞时按展开，答案回来仍打开最新一条；Task control 面板加载中也说「不可用」（`App.tsx` 约 1781）；`fetchRunTranscripts` 不校验空响应体；Radix 的滚动按钮没在截图里见过（种子世界没有长列表）；需求页每行「…」按钮压出行边框；ChecksSettings 没有「选了什么值」的判据；FlowSettings 预设与 AgentFields 上下文在值不在选项里时显示空触发器、不加占位；项目设置刚保存后「Run now」报 `revision-conflict` 且文案说「this group」；`requirement-next` 的 `<p data-tone>` 无内边距／圆角；需求文档开头标题是 h6、低于 h5 小节标题；`.btn-danger` 未接到任何危险操作；隔离 QA 环境里一次见过面板重启后驱动归档整 clone 工作区耗时数分钟、SIGTERM 80 s 停不下（未复现）。
  - 拆分（会话 `a9f9d6de`）：flow 宿主的 clarify 轮次编号未跟随链上位置；omp／openrouter 走 `context-unavailable` 的边角；多目录拆分非主仓的路径形状只按主仓规则核（`2026-10-28-split-prompt-v3-design.md` §6、`2026-10-28-recovery-cli-design.md` §4）。
  - 多目录／流程／定时（会话 `7753e97d`、`ffec7b28`）：暂停中 run 被 stop 时已落地子任务的结果记在 vault、不复制回人的文件夹；`.orca-<hex>` 临时名不从快照排除；完成的 take-folder 的 resolution 下一轮被清（trailer 与 drift ref 仍在）；定时 condition-8 的 waiting fire 在人确认后不收尾；流程边界留言：accept 的超时分支无独立变异保护、两个并发 accept 可重复应用 mid-run 通道、已停／已完成 run 的 `lastError` 不清；dir-requirements 的 6 条 minor 与 H7 接受的偏差在各自计划文末；测试者 #22 延后；ccmem 没有 un-archive 命令。
  - 控制 run 写决定（会话 `1710772d`，台账 `.superpowers/sdd/2026-10-18-control-run-decisions/progress.md`）：不同身份并发 reject 可各记一条、reject 输给 approve 时留孤儿 correction（交给了 debug 计划，未逐条核是否已收）、E/D 的 reconciling 检查与 CAS 之间有窗口、approve/reject 串行只在单进程内。纠正 ⇒ debug：reconcile 后自动生成的 `git revert --no-edit <attemptSha>` 可能撤不干净。Decisions 页撤回：写入方并发守卫变异 M4b/c/d 无确定性判据等延后 minor 在台账 `.superpowers/sdd/2026-10-18-decisions-review-withdraw/progress.md`。

---

## 九、本目录其他文件

| 文件 | 是什么 | 状态 |
|---|---|---|
| `known-load-flakes.md` | 全部已登记的负载型 flake 与判别规则 | 现行，**看到红先查它** |
| `2026-10-12-oh-my-pi-acceptance.md` | OMP 隔离真任务验收的证据索引（成功与两次中间失败） | 证据索引，保留 |
| `2026-10-12-live-service-cutover.md` | 正式服务切换：备份清单、schema 升级、launchd、**回退步骤** | 证据索引，保留 |
| `2026-10-12-followup-acceptance.md` | ccmem 迁移备份修复、真 Codex strict wire、Linux VM、GitHub 验收的证据 | 证据索引，保留；其「尚未完成」一节以本文 §四 为准（ccmem 已 push、strict wire 已进 OMP 分支） |
| `2026-10-10-ccmem-local-integration.md` | ccmem 本地整合归档包的 SHA256 索引（唯一人可读的那份） | 证据索引，保留 |
| `2026-10-14-feedback-triage.md` | 外部反馈 `issue-20261008.md`（10-14 版）对照当时 main 的分诊、优先级 1–7 与不采纳理由 | 历史分诊参考 |
| `2026-10-10-feedback-status.md` | 37 条外部反馈的分诊与延后清单 | 保留，历史分诊参考 |
| `goal.md` | 方向与诉求 | 按需读 |
| `handoff_ui.md` | UI 各批的过程交接 | 现行（§七＝当前 UI 状态与待人项）；稳定结论已并入本文 |
| `worktree-archives/`（本目录与仓库根各一个） | 清理前保全的 review diff、ccmem 合并证据、旧 worktree 的忽略证据（各带 manifest） | 只读归档 |

旧 Results 5 WIP 的归档：`/Users/biran/code/skills/orca/orca_archived_files/results5-wip-20261012.tar.gz`（同名 `.manifest.json`）——main 已含其全部功能与更新的保护，无独有代码。

---

## 十、旧文怎么取回

本文每一轮被删掉的过程原文都在 git 历史里（`.superpowers/sdd/**`、`docs/superpowers/{specs,plans}/**` 从没动过——**那些才是证据链，本文只是索引**）。
取回某次压缩之前的完整版：先找到那次压缩的提交，再看它的父提交里的本文（两步分开跑：一条 Bash 一个 git，Tier 0 闸门会拦 `$(…)` 子 shell）。

```bash
/usr/bin/git log --oneline -- docs/handoff/handoff.md          # 挑出压缩那一笔，记下它的短哈希 <c>
/usr/bin/git show <c>^:docs/handoff/handoff.md
```

各次压缩的主题行（用 `/usr/bin/git log --oneline --grep='<主题行片段>' -- docs/handoff/handoff.md` 直接定位）：
- 2026-12-18（协调会话 `c371d66d` 派出的子 agent，§三 的约 120 个历轮小节压成 §3.B，§八 旧条目并成短清单）：`docs(handoff): condense section three into topic conclusions and fold old awaiting-human items`。
- 2026-12-09（会话 `20e64d09`，只压了 §三 里 12-08 第二至五轮）：`docs(handoff): Orca round eight -- ccmem acceptor live, handoff delivery, context activation, spine remainder; condense 12-08 rounds (#644)`。
- 2026-11-11：`docs(handoff): condense the Orca handoff -- drop finished rounds' process, keep rulings, traps and open items`（§三 的历轮小节 2026-10-18 → 11-10、旧 §4.0／§4.2、§八 已了结项都在它的父提交里）。
- 2026-10-18（会话 `a3b2a7a7`）：`docs(handoff): roll session a3b2a7a7 in and condense the history into conclusions`。
- 2026-10-13：`docs(handoff): condense Orca handoff and roll in OMP skill injection`。

某一轮原节的更早版本：同样先 `git log --oneline` 挑那一笔，再 `/usr/bin/git show <那一笔>:docs/handoff/handoff.md`。
**如果你发现某条结论在这里找不到、而你记得它存在——先去 git 历史里找，再补回来。补回来不需要授权；那正是本文允许就地改的用途。**

### Suggested skills

`superpowers:verification-before-completion`（每次说「做完了／绿了」之前）、`superpowers:brainstorming`（开新能力之前）、`superpowers:writing-plans`、
`superpowers:subagent-driven-development`（值这个钱，但是主要开销）、`superpowers:systematic-debugging`（出现红先用它）、`superpowers:receiving-code-review`
（评审员的承重主张自己复核）；UI 轮先读 `web/DESIGN.md`、跑 impeccable 检测器，可用 `frontend-design`、`playwright`（截图对比）；P0 修复先 `superpowers:test-driven-development`。skill 与 `CLAUDE.md` 冲突时 `CLAUDE.md` 优先。
