# Orca Handoff

> ⚠️ **多个 agent 共用这份文档，每个新会话开头都整份读它，所以它不许变长：上限 40,000 字节（`wc -c` 核）。** 只在某个主题里才用得到的结论，写进 `docs/handoff/reference.md`（下称「参考」，章号 R1–R21，索引在 §十一）。
> **可以就地改、删、整节替换**（Rule 13，2026-09-22 由人放宽）。动别的 agent 的条目，要**同时**满足三条：(a) 指得出是什么让它过期的（提交主题行或哪一次实测）；(b) 它的**结论**还活着——删的是过程，不是结论；(c) 不把已知为假的说法带下去。**有一条不确定就留着。**
> **放宽的只有本文和参考。** `.superpowers/sdd/**` 与已发布的 spec 一个字不改，只能追加具名更正。
> **不写任何当前哈希**：提交本文就会改 HEAD，人也会自己推远端。指代某一笔就引提交主题行，指代材料就引路径。历史锚点可以写，要标明是历史。
> 📄 2026-12-25 由 Orca 会话 `c0a392e9` 拆成两份。拆分前的全文，是主题行 `docs(handoff): split the handoff into current state and a reference by topic` 那一笔的**父提交**里的本文（取法见 §十）。
> 📄 方向性的问题（要造什么、先后怎么排）读 `docs/handoff/goal.md`，不用每轮读。已登记的 flake 只在 `docs/handoff/known-load-flakes.md`，**看到红先查它**。

**目录**：§一 是什么／在哪 · §二 开工先跑 · §三 当前状态 · §四 下一件事 · §五 不要重开 · §六 坑 · §七 代码在哪 · §八 等人的与已知缺口 · §九 本目录其他文件 · §十 旧文取回 · §十一 参考的索引

---

## 一、Orca 是什么、仓库在哪

**系统层**：决定跑哪些任务、怎么排、并行还是串行；持有决策台账工具、调度器、执行驱动、Web 面板（人的主要入口）。

| 仓库 | 角色 |
|---|---|
| **Orca** `/Users/biran/code/skills/orca/Orca` | **系统**：工头＋工地记录＋看板 |
| **ccloop** `/Users/biran/code/skills/orca/ccloop` | 把单个任务跑成循环；agent 适配（claude／codex／omp）都在这里。Orca 经 npm GitHub 依赖钉它 |
| **ccmem** `/Users/biran/code/skills/orca/ccmem` | 记忆层，Claude Code 插件。Orca 只走它的 CLI，**一个字都不 vendor** |
| **syncskill** `/Users/biran/code/skills/orca/syncskill` | skill 管理；Orca 用它把每个 run 的 skill 集冻结成只读快照 |

- 旧路径 `/Users/biran/code/skills/loop/{Orca,ccloop}`、`/Users/biran/code/skills/ccmem` **已不存在**（人 2026-10-13 搬迁）。旧台账里的旧路径是历史文本，不改。旧归档在 `/Users/biran/code/skills/orca/orca_archived_files/`；找别的东西问人或 `sourceget find`。
- ⚠️ `.decisions/` 台账**住在被干活的目标仓库**里，不住 Orca 也不住 ccmem。**Orca 必须能对任意目标仓库工作，不能假设自己在那个仓库里。**
- **一个任务一个 ccloop run。ccloop 不知道 Orca 存在。**

## 二、先跑这些，以输出为准

```bash
cd /Users/biran/code/skills/orca/Orca
# 对 Orca ccloop ccmem syncskill 各跑一遍；路径写字面量，一条 Bash 一个 git（闸门拦循环和变量）
/usr/bin/git -C /Users/biran/code/skills/orca/Orca ls-remote origin refs/heads/main   # 开工核一次、收尾【必须】再核一次
/usr/bin/git -C /Users/biran/code/skills/orca/Orca status --short --branch
/usr/bin/git -C /Users/biran/code/skills/orca/Orca worktree list
/usr/bin/git log --oneline -8
ls ~/.orca                                        # Rule 17 的开工核对项
node_modules/.bin/tsx src/cli.ts dev resume       # 从最近的检查点接手
```

- **判断远端只能用 `ls-remote`**；`git status` 的 `ahead N` 是缓存。同一会话里远端被人推动几次是常态。
- **所有 git 核对用 `/usr/bin/git`**，rtk 会改写输出并骗人（§六）。
- **验证性的跑一律重定向到文件，再整份读回，并放后台跑**：一次门可能超过 Bash 的 600 秒上限。
- 普通沙箱下全量会大面积红成 `spawnSync ps EPERM`／`listen EPERM`，那不是业务红。用本机进程权限、私有 HOME／XDG／`CCMEM_DATA_ROOT`、短 `TMPDIR` 重跑，原失败日志留着。

---

## 三、当前状态

### 3.最新（2026-12-29）—— 回收扫描与单次调用结账

- **#823 已本地合**：一次规划共享稳定证据的引用匹配，不缓存正文；索引前缀匹配保持旧顺序，文件/制品效果前重验。冻结预演含 `ifPlan` 字节一致；干净副本门 228 条无延后。72 MB 隔离面板最慢请求仍 0.54–0.64 秒；后续量多文件效果与大库，未做离线程。见 `2026-12-29-orphan-reference-observation-design.md` 和同名 SDD。
- **#822**：坏下界只禁下界法；grant 须与额度及已记账量一致，非 flow 大额仍需本人。坏证据留原记录，不进报价／收据，观测总量与补记分开；列表、预算、pin 不变。Web 两处按需报价候选见 §八。
- **#670**：共享行/成环同批，单向先引用方；日计数与删组同事务。空暂停/已清交接随组导出，活交接/失败/未知用量/坏证据/活引用保留。`doctor --storage` 报日期下界与行级理由，详细预演走同库 `gc --orphans --json`；权限不变。测试者已切诊断，本机未执行真实回收。

### 3.2026-12-27 早一轮（会话 `bb37f3c7`）—— 收结果加速；接受失败的 run 也排队

- **收报告用一个 ccloop 进程，无开关。** 每个可执行文件只探一次，旧版／无提交号退回逐条；交接、恢复、存档重收仍逐条。速度与证据见 `2026-12-11-report-scoped-evidence-reading-design.md` Correction 2026-12-27；pin 没变。
- **普通合并和 `accept-attempt` 同组共用一个检查位**，结束立即唤醒；组停止或两个已完成的 run 不再互等（`src/control/landingTurn.ts`、`2026-12-25-one-landing-check-at-a-time-design.md` Correction）。
- ccmem 删三个无人处理的队列，表等后续迁移（ccmem handoff §1）。复合 git 命令曾被拦，以 §六单动作口径为准。

### 3.2026-12-26（会话 `83b17c90`、`1eec4433`）—— 仍要知道的

- **回收与驱动共用 run 清理资格**（#670、#813；spec `2026-12-26-gc-driver-scope-design.md`）：问 `src/control/driverScope.ts` 的 `driverWork`；run 的临时目录一起清。仍保留无停止证明，或仓库已删又没归档完的失败 run。库副本拨时钟演算过；没有真实自动删除回执。
- **ccloop 里所有命令走同一个执行器**（ccloop spec `2026-12-26-one-command-runner-design.md`）：成败只看退出码，输出多不判红（留头尾）；停止、超时会立刻杀掉检查（SIGKILL，测试框架自己的清理不跑）；检查在后台留下的进程随检查结束被杀；检查的 stdin 是关着的。
- **推送目标被别人推动，Orca 自己一直重试**：第一次立刻重算，之后 30 秒、60 秒……最长隔 10 分钟；远端暂时连不上也一样等。合并冲突、检查红、推送被拒、有未提交改动仍问人。
- **ccloop 没有红名单**，红就是红，先查是不是写死的时限。
- **真 codex 跑通**（默认 `group/all-deepseek`，1 个小任务，n＝1）。框架开销 5610 token，默认 12000 够用，不改。

### 3.2026-12-26 更早一轮（会话 `bb3525a7`）—— 仍要知道的

- **ccloop 从 git 读一次尝试改了什么，不再问 agent**（#821；ccloop spec `2026-12-26-observed-execution-design.md`）：答案只说跑了什么、还剩什么没做，成败由检查决定。通过检查之后，再按要发布的那棵树判一次路径和文件数，所以检查留下的、没被忽略的文件会让任务停下等人 ⇒ 加进 `.gitignore`。
- **做完的组就是 done**（#808、#811、#812）：任务都做完并交付，组就是 done；做完或已结束的组不列进「等人」、不报预算；归档清掉需求导出以外的所有待办唤醒。
- **准备失败、检查又红时，也给出 `--setup` 更正**（#809）。时区换算只剩 `src/control/wallClock.ts` 一份（#818）。
- **ccmem**：旧库的旧 CHECK 自动修好（#810，也是 #761 的来源）；统计读的时候现算。

### 3.2026-12-25 第三轮（会话 `c0a392e9`）—— 仍要知道的

- **驱动提前并行收结果**（spec `2026-12-25-collect-ahead-design.md`）：每轮最多提前读 4 个 run 的报告，处理仍按原顺序一个一个来；提前读失败就丢掉，由处理时再问。
- **同组一次只检查一个待落地的合并**（spec `2026-12-25-one-landing-check-at-a-time-design.md`）：其余的等着，检查一结束驱动立刻起一轮。代价：检查失败时，下一个才开始自己的检查。
- **实测**（`docs/research/2026-12-25-concurrent-runs.md`）：24 个真 claude 同时跑没有起不来的；全部落地由 270 秒降到 88 秒（各一次）。每个任务约 0.42 GB，32 GB 机器估计约 50 个，真 agent 只测到 24 个。

### 3.2026-12-25 第二轮（会话 `c0a392e9`）—— 仍要知道的

- **停止时用量未知、快照又不完整的 run 能结账了**：`orca task settle-usage` 之后 `orca task retry`；没有 token 上限的组由 Orca 自己结。规则：结账后的状态＝用量已知时停止会得到的状态。证据文件本身没了，或 run 已被人放弃，才仍只能归档。
- **多目录组推远端移出驱动的一轮**：远端通道只**问**，记录和落地仍只在轮次里写。目标被别人推动由 Orca 自己重试。
- **`npm test -- --rerun-failed`** 会补跑红过的构建和类型检查（`last-run.json` 的 `buildStatus`、`typechecks`）。`src/` 任何改动都会跑 `startupLoadSet`（`scripts/guardTests.mjs` 的 `TREE_SCANS`）。
- **run 的记忆＝目标匹配＋本项目常驻规则**（人裁，已在 ccmem 上线；协议没变，Orca 没改）。盲评没过事先写好的线，是人看过数据后定的。
- `docs/handoff/handoff.md` 超过 40,000 字节会提示，不拦。

### 3.2026-12-25 第一轮（会话 `c0a392e9`）—— 仍要知道的

- **#806**：活儿要读别的程序写的数据、而且知道在哪时，验收里有一条是拿成品命令对真实数据只读地跑一次。它抓得到「跑不起来」，**抓不到「跑了但漏了」**：真跑那次 40 条日志记录里 14 条读不了，检查照样绿。检查变红后的重试没有走到过。
- **run 的记忆由 ccmem 按目标挑**：Orca 把目标从 stdin 交给 `ccmem export --json --current-for-run --query-stdin`，只认 `orca-run-memory-v2`。失败只记固定代码 `ccmem-failed:<…>`。两边版本要配套（部署先 ccmem 后 Orca），任一边旧就不带记忆，不会失败。配了远端 embedding 时目标会发给它。
- **门的结论看日志末尾的 `exit` 和 `orca-gate/last-run.json` 的 `status`／`typecheckStatus`**，不看外层命令的退出码（导入检查曾因此红了一轮没人发现）。

### 3.上一轮（2026-12-25 `1ada9bbd` 及更早几批）—— 只留最容易撞上的，全文在参考

- **写错的检查／准备命令，在结束那次运行的命令里改正**（R3）：`orca task accept-attempt … --check <命令>… --as-person` 或 `orca task retry … --setup|--check <命令>…`。每个参数给的是**整张新清单**，不是追加。文件夹组和多目录组不支持。
- 要读任务的合同就走 `effectivePlanTaskOf`／`effectivePlan`，**不要直接读归档计划**（R3）。
- **准备命令只准备，检查命令判定**（R2）：准备留下的、Git 看得见的改动会还原，再跑检查；检查若依赖准备生成的文件，要把它加进 `.gitignore`。检查和准备一律 `sh -c`；面板的 PATH 在 `panel install`／`restart` 时读，改了 shell 配置后 `orca panel restart` 一次。准备命令暂时不再加功能。
- 目标评审花完额度就以 `errored: budget: tokens` 结束，评审组转 `done`，不等人（R1）。
- 推远端的组通常先显示 `done`，推送随后完成；欠着交付时 `close-group` 会拒绝（R4）。
- syncskill 合入 main 就自动构建（R12）。**ccmem 合入 main 就等于上线**：`current` 指主检出，daemon 自动换代码并应用迁移；带迁移的改动先在库副本上验（R7）。
- **LLM 估算步骤已整体退役**（R1），旧文里说「导入真跑估算」的都作废。
- 真 agent 证据都是 n＝1（R14）：**「Web 派活可用」「claude 可用」「OMP 可用」都不是事实**；Codex 只有软停，任何地方不许宣称严格 token 封顶。

---

## 四、⛔ 下一件事

### 4.0 接手顺序

**当前入口（2026-12-29）**：先核四仓远端、面板制品和 §八。
1. Web 按需报价见 `2026-12-29-on-demand-single-call-quote-design.md` 与同名 SDD。#823 剩大库面板延迟，不上持久索引；#670/#813 从 2027-01-19 起三轮核真实删除、导出和 FK，日期是下限。
2. #822 等现场结账回执；#777 等 15 条验收项脱敏事件；#761 等严格旧库周综合；#806 等具名消费者。12-31 后看 #698 替换、撤回、同会话近似条目与 `ccmem admin diagnose --injections`；不合攒批。
3. #758 从 SyncSkill 的 `work/confirmed-sync-758` 自己开会话，见 `2026-12-29-guarded-sync-effects.md` 与同名 SDD。补锁／恢复、批内截止、确认基线与整体验收，未验不启用或合入。

Board 预算回退、#764 剩下的可信启动没有真实需要（普通检查的取消已由 ccloop 做掉），先别开工（设计在 R13）。

### 4.1 长期有效的做法

1. **门**：`TMPDIR=/tmp ORCA_CCLOOP_BIN=<pin 检出构建的绝对 realpath>/dist/cli.js npm test -- --base <早于 HEAD 的提交>`，再直接跑它列为 deferred 的文件；以退出码为准，存日志再看。`--base HEAD` 选 0 个文件也 exit 0。`ORCA_CCLOOP_BIN` 不设时，真 ccloop 的文件全部跳过，那不算证据。缺构建：`git clone --local` ccloop、checkout 对应 pin、`npm ci && npm run build`，不指主检出的 `node_modules/ccloop`。只重跑失败文件要标「重跑，不是门」。
2. `npm run test:full` 只在发版或人点名时跑；`npm run verify` 是发版门，只在人说打 tag 时用 `ORCA_RELEASE_TAG=<tag>` 跑（Rule 18）。
3. 改 CLI 帮助文字：`npm run gen:cli-docs`，并看 `tests/panel/cliRegistry.test.ts` 的冻结快照。
4. **部署**：`npm run build && orca release build && orca release use --artifact newest`。它自己拍库快照并重启面板；`--no-restart` 只切换。由 agent 做（人裁 12-18）。回退 `orca release use --artifact previous`。详见 R8。
5. **repin ccloop**：只在人推了 ccloop 之后，用 `scripts/pin-ccloop.mjs`，npm 10。repin 之后主检出要跑 `npm ci`；`npm install` 说「up to date」却不换文件。详见 R11。
6. 新工作树先 `npm run build`，否则起真面板的用例会因缺 `web/dist` 红（`panel-dist-missing`）。
7. 不做的：旧 #542；zod 3→4（Orca／ccloop 共同）、syncskill Vitest 大版本、brief 的 agent chose 字段余项都没排期。
8. 「纠正写回 ccmem」默认开：条件是 `ORCA_CCMEM_BIN` 为绝对路径、控制面开着。关用面板 flag `--no-ccmem-corrections`。

---

## 五、已经拍板过的事（**不要重开**；系统设计裁定全文在 R17，单条旧裁定在 R13）

### 5.1 语言与记法

- **对话与 `docs/handoff/**` 用中文；代码、注释、CLI help、README、commit message、新建的 SDD 台账／spec／plan 一律英文**（人 2026-09-29 收窄）。已有的中文台账不翻译，追加更正保持原语言。
- **handoff 不是给人读的**，人读对话里的摘要。不写「领先几笔」。
- 计划里的 `- [ ]` 照勾；改某个 Task 的内容才要另起具名更正。**skill 与 `CLAUDE.md` 冲突 ⇒ `CLAUDE.md` 优先；计划与 spec 冲突 ⇒ spec 优先。**
- **Orca 在 ccloop／ccmem 的 handoff 里只保留一节，就地滚动，不新增编号章节**（人 2026-09-02）。
- 每条人裁（含否掉的方案）当场记进台账。

### 5.2 系统设计（摘要，动手前读 R17）

- Orca 控制 ccloop，agent 适配留在 ccloop；Web 是主要入口（Web > CLI）。
- 权限：Tier 0 机制禁止／Tier 1 自决留痕／Tier 2 不记录。人裁的触发条件是「两个事实打架且能摆出两边」，不是「agent 不确定」。`overturned` 不许 agent 写。
- 跨仓的空值与词表语义，修在**产生观测的那一端**；Orca 不许自造对端观测。
- 写集相交就串行；进集成分支是 Tier 1，进 main／push 是 Tier 0。
- `--task-tokens` 是一个任务全部阶段的**累计**上限，实际工作设 ≥1,000,000。Web 派活可能给每个任务 3M token 的默认值 ⇒ **真钱跑前先 `proposal-edit` 封顶，并在 ccloop 实际收到的 `loop-contract.json` 里核**。
- 改 UI 先读 `web/DESIGN.md`。`orca panel` 的 ready 行一个字节都不能改。会持久化或进哈希的排序不动，不用 `localeCompare`。
- OMP 永远带 `--no-skills`／`--no-extensions`；不把任何本机选择器设为默认；它不是沙箱。
- 四仓优先级（人裁）：性能 > 技术债少 > 算法好 > 好维护 > 代码量少；「代码减半」「100×」是方向，不是验收线。很多重构方向已判过不做，提之前读 R10。
- Orca 不做 provider 订阅台账、不预测额度余量。

### 5.3 边界

- **push 由人做，或人在消息开头敲 `allow-push` 后由 agent 做**（人统一择时推，agent 不提醒；授权不跨会话）。agent 可以 `git merge --ff-only`（含进 main）、`git branch -d`、不带 force 的 `git worktree remove`；强制形式、非 ff 合入 main、`gh pr merge` 被闸门拦（Rule 15）。ccloop／ccmem 用同一组形式。
- **操作原则**（`goal.md` §1.1、§1.2，人 2026-10-18）：agent 能做的替人做、人少填、保留改默认值；所有动作在 Web UI 能完成、agent 通路能走完，不依赖命令行。
- **本仓库的规则不外溢**到 ccloop／ccmem／syncskill；对姊妹仓**先报再动、守它们自己的规则**（人 2026-09-03「需要时允许改」），push 每次单独授权。ccloop 改既有判据要人**逐条点名**，「按你的建议办」不算授权。
- **Rule 17**：写仓库外（`~/.orca`）的判据必须改道；新建目录 0700、文件 0600 显式给；已存在的文件不改 mode。缺省路径从**传入的 env** 推，不用 `os.homedir()`。已写过什么、备份在哪见 R15。
- 付费 claude、真 codex、真 provider、删用户数据、杀非己进程：**每一次都要人重新开口**，授权不跨会话。付费真跑每一臂开跑前先读工具报数，余额不够就停。真 claude 调用必须用 `~/.orca/agents.json` 的 command 数组（R14）。

---

## 六、坑（只留日常最常踩的；**每一条都真栽过**；全文在 R9、R11、R18）

**证据**
- **一条判据在被看到打红之前，它不是判据。** 期望值写字面量，不由被测函数算。排在被测调用之前、读回自己刚写的值的断言永远不会红。八种「空绿」的形状在 R9。
- **变异只在 `git clone --local` 副本里做**，主工作树不许 `stash`／`reset`／`checkout`。曾在工作树里用 `git checkout` 还原，连修复一起还原了。还原证明看 `git diff` 与 `git diff --cached` 的字节数。
- 命令末尾的 `echo` 和管道会把红盖成 exit 0：真实退出码写进日志再读。
- 门没选中的文件红着不会有人知道；改 runner／fixture 后跑它的整个镜像目录。改 web 文案后还要跑根目录的 `tests/metrics` 和 `tests/panel/scanPanelText.test.ts`。
- 改线上 schema 或共享形状，收尾在最终树上跑被改代码的整个镜像目录。

**工具**
- **rtk**：`git status --porcelain` 空时打印 `ok`；`grep` 会静默漏行；长输出被截断；目录列表漏 `dist/`。⇒ 验证性 git 用 `/usr/bin/git`；列表与计数用 `rtk proxy`／python＋重定向＋整份读回。派子代理时也写明。
- **Tier 0 闸门**：一条 Bash 一个 git 动作，路径写字面量；`for`、子 shell、`cd $VAR`、`-C "$VAR"` 判「不能判定」整条拦下。**被拦的复合命令里每一步都没执行**，重发前先核前置状态。被拦就停，不换写法绕。
- 推送失败分三种原因：代理间歇 `Connection closed`（重试即成）、Tier 0 闸门、自动模式拒绝。不要混为一谈。
- **shell**：本机 `rm`／`cp` 带 `-i` ⇒ 用 `/bin/rm`、`/bin/cp`；macOS 没有 `timeout`；zsh 对无引号变量不分词、会吃掉无引号 glob；后台任务通知里的退出码是最后一条命令的。
- `.superpowers/sdd/` 被 gitignore ⇒ 留存物单独 `git add -f`；不删 SDD 工作区。
- 不打印 `env`；读人的配置只打印需要的键。
- 真实库只碰副本：先用 backup API／`VACUUM INTO` 做出来。`mode=ro` 仍会动 `-shm`，不是零触碰。
- 提交前查 hooks：Qoder 的 git 钩子已改名 `*.qoder-backup.20261218`，它回来过一次。

**工作树与依赖**
- 🔴 **软链着主仓 `node_modules` 的 worktree 里绝不能跑 `npm ci`**：它会穿过软链清空主仓那份，钩子和面板一起坏。要真依赖：`/bin/cp -Rc <主仓>/node_modules <wt>/node_modules`，再 `npm install <包> --prefer-offline`；或先 `/bin/rm -f node_modules web/node_modules`（只删链接）再独立安装。repin 一律这样做。坏了就在主仓 `npm ci`＋重启面板。
- **软链 `node_modules` 的 worktree 里永远不要 `git add -A`。** 只在 worktree 根 `npm ci`，不在 `web/` 里（会冲掉根依赖）。并行时收工前看一眼 `git status`（后台进程曾往工作树写重复行）。
- **有门在跑时**：不改它在读的检出（否则作废），不在主检出 `npm ci`（先 `ps` 确认没有 vitest），不同时开多个门，不做生产迁移。
- 工作树的 `web/dist` 若软链到主检出，跑门会把网页构建写进主检出（未跟踪，重新构建即可）。
- `TMPDIR` 要**短、真目录**（`/tmp` 或 `mktemp -d /private/tmp/cl-XXXX`）；放 scratchpad 下 socket 路径超长，会造近百条假红；用软链则路径判据红。
- `/tmp` 会被 macOS 周期清理吃掉整棵树，工作树不要长期放那里。
- syncskill 的 vitest 排除 `**/.claude/**`：在 `.claude/worktrees` 下跑门选中 0 个文件，看起来是绿。它的 worktree 建在 `.claude` 之外。
- 手动起面板时 `ORCA_*` 不 `export` 就传不进子进程，会写进真 `~/.orca`。
- 「拆除时 ENOTEMPTY」先查谁还在写，不要先怪负载。

**文档、检查点、子代理**
- 🔴 **压缩活文档最常见的错是丢结论** ⇒ 把 `git diff` 的 `-` 行单独抽出来逐条过一遍。
- 检查点在 `<git common dir>/orca/checkpoints/`，脏工作区也能写；阈值只在人的 `~/.orca/dev/level.json`。草稿的 `measure` 会被**真的执行**，只放轻量命令。写入被自动模式拦了就交给人。
- 子代理会动主树、杀进程、自扩范围、署错模型名、报错计数 ⇒ 派发里写死禁令，提交消息给全文，收货时核原始日志。跨模块新流程不要跳过全分支终审。
- 给人建议前，理由里的每个事实都现核。

---

## 七、代码在哪（控制协议、闸门放行表、ccloop 测试副本的做法在 R19）

- `src/{agents,chain,checkpoint,control,corrections,entry,gate,ledger,level,memory,metrics,panel,scheduler,service,skills}/`＋`src/cli.ts`；前端 `web/`；agent 用的 skill 在 `skills/orca-control/`。
- CLI 退出码 0/1/2，另有 3（plan 级）、5（提交被钩子拒）、6（metrics 有坏行）。
- 环境变量（都是绝对路径，空＝未配置）：`ORCA_CCLOOP_BIN`（本地覆盖）、`ORCA_AGENTS_TABLE`、`ORCA_SYNCSKILL_BIN`、`ORCA_CCMEM_BIN`、`ORCA_CORRECTIONS_DIR`。

---

## 八、什么在等人（awaitingHuman）

**等人定（2026-12-26 更新）**
- 被放弃的 run 停在用量未知上，要不要也允许结账（建议不动，没人碰到过）。

**请人过目的决定（都已生效、可逆；2026-12-27 更新）**
- 会话 `bb37f3c7`：证据读取会话没有开关，也不再核对 ccloop 的发布身份（每条证据仍按报告里的哈希核对）；接受的失败 run 要排队等同组的检查；ccmem 删三个队列和对应命令，表留到下次迁移删，满 60 天的行自动清；安全审计不再因为「和全局规则不一致」隔离记忆。
- 会话 `83b17c90`：删 `--include-uncleaned`；关闭满 30 天的组，停在「可恢复」却没人续的 run，结果副本也会被 `orca gc` 列进可删（默认仍只预演，唯一的一份会标出来）；驱动给已注销的项目清工作区；ccmem 会话开头空出来的地方不拿更多项目规则去填。
- 会话 `1eec4433`：停止和超时直接 SIGKILL 检查，不先发 SIGTERM；检查留下的后台进程一并杀；检查进行中来了交接请求，剩下的检查照跑、验证写完再停；命令组里加了一个小看守，控制者死了就清掉整组；删了两条只测旧内部实现的 native 测试；目标被推动的重试没有次数上限（最长隔 10 分钟，随时可以手动停）；5 处负载敏感的测试改了时限或等待方式，没有放松断言。
- 会话 `bb3525a7`：ccloop 的执行答案只剩两个必填字段，没做完写 `unfinished`；通过后按要发布的树再判一次路径；agent 自己的提交并进这次改动（它建的分支不动），额外仓里自己提交仍停下等人；答案里其余字段写错不再让整次作废。ccmem 放弃了 90 天趋势和 JSON 里的 `rows`，旧日报表留到下次迁移删，记账最多等 300 ms。归档的组里遗留的唤醒由 pump 清掉。
- 会话 `c0a392e9` 第三轮：一次只检查一个待落地的合并，检查失败时后面的要多等一次；ccmem 等额度不消耗重试次数，陈旧检查一直超时会让那一周记为失败，`inject.max_per_prompt: 0` 不再停常驻规则。
- 会话 `c0a392e9` 第二轮：结账规则扩到所有停止；目标分支动过一次由 Orca 自己重算；`src/` 任何改动都跑 `startupLoadSet`；交接超过 40,000 字节只提示不拦。
- 会话 `c0a392e9`：#806 改为做，只加一条规则、不加机器检查；run 的记忆不再含全局记忆，也不再按信任分排；配了远端 embedding 时目标会发出去；run 取记忆时每个 embedding 请求最多等 5 秒，超时改按词排；`ccmem eval build|judge|report` 随旧对照臂删了；网页类型图上限改为 71 个文件（12-26 改为 72）。
- 会话 `1ada9bbd`：更正放在 `accept-attempt`／`retry` 上，不是先前说的 `set-loop`；`accept-attempt` 自己结账；更正在命令执行时就写下，检查红了也保留；`retry --check` 只有人能用、`--setup` 有人值守的 agent 也能用；syncskill 的 `core.hooksPath` 指到仓内钩子。
- 会话 `83785f19`：评审默认预算 1,000,000 → 3,000,000，花完就结束、不问人加钱；重试阶梯按最后的拒绝原因判；codex 的 5xx 原地重试；用例时限随负载放大。
- 第五批：推翻两条旧裁定——准备失败就停（2026-11-04）、「原本就有的失败」要问人（2026-11-18 L2）；检查改用 `sh -c`；面板的 PATH 从登录 shell 读；ccmem 没有向量时的排序变了。
- 第四批：推远端的交付不占驱动的一轮；定时组的「等你确认」在人确认、归档或停止后结束，原因保留；`store restore` 之后自动查一遍记录，有问题 exit 1（还原仍算数）；任何归档都能用 `ccmem unarchive` 恢复，恢复后不再自动过期。
- 第三批：评审预留默认 200,000、认领时整笔还回；坏行跳过并点名一次；续跑限额受硬上限约束；D1（导出写不出不再停全店）、D2（关机不冻结可接管的 run）、D9（缺 submodule／LFS 内容也算 done）。
- 第二批：没有需求评审的组由评审自动放行「计划要的」测试改动（关：`orca project set-criteria-review --off`）；系统调试组与流程子组的测试改动留给人；归档判官组的链接不再打开；做完的组不再因任务状态喊人；ccmem 删 `path_list`。
- 会话 `0bf4bcd6`：放行规则只留 `sameDecisionKind` 一处；ccmem 会话内替换默认开（`converge.mode: "shadow"` 可停）；规则被事实纠正后仍是规则；替换不带过去的信任分；插件转来的消息不触发召回。
- 更早：记忆直接进对话且 20 条 prompt 内不重复；置顶记忆在检索里不再优先；撤回的过期标记永久不再自动标；没有 embedding 时不设下限；停放的续跑优先于新任务；撤销命令由 Orca 写；ccmem 参数错误 exit 64；syncskill 的 `--json` 从不提问、要人决定时 exit 4；#766 判据放宽；水位 hook 用同系列模型的窗口估算。

**要人动手或点头**
- #822 见 `2026-12-29-independent-single-call-settlement` SDD。Web 候选 `worktree-single-call-recovery-action` 按需取价，事务核价与身份；POST 在途不查回执，未知只追原命令。见 `2026-12-29-on-demand-single-call-quote` SDD。未部署或推送。ccmem §6.2 的更新被自动审批拦。
- 真面板上改组的合入方案（`orca group set-integration`）要人的令牌，agent 没有绕过；所以真跑都在隔离目录做。
- **残留**：`~/.Trash/orca-*-20261225`（`Orca/.worktrees`、三个旧克隆、5 个草稿目录）、`~/.Trash/ccmem-backup-1796226062160`（可能有凭据，别打开）要不要清空；`branch-backups-20261224/`（四仓已删分支的 bundle）建议留一两周；ccmem 的 7 份 plist 备份、`~/.codex/worktrees/` 下多支没问过人，先放着。`/private/tmp/claude-501` 里约 21 GB 是别的项目的，没动。
- **没合入的分支**：ccmem `work/2026-12-24-batch-extraction`（留；没过付费对照，不要合入）；syncskill `design/link-editor-grouping`、`prototype/link-editor-on-q1`（设计稿，留）、`fix/source-move-owner-relocate`（可删，备份里有；要人 `git branch -D`）。
- `~/.orca/dev/level.json` 已补 `claude-opus-5-6: 1000000`（备份 `level.json.bak-20261225`）。
- 两个孤儿付费组 `textstats-paid-20261203`、`wordkit-paid-c9926f89` 最早 2027-01-19 达年龄门槛，不保证当天删除；要留用 `orca orchestration set --orphan-hold <id>`。
- **安全**：2026-09-17 一把 API key 明文进过 transcript，建议轮换（是否在 12-10 轮换的三把之中没查清）；人说 ccmem 配置里的 key 已轮换。
- **历史决定**：「第二个 panel 不挂控制面」维不维持；裁决甲 `plan` 那一半未获指名授权；子系统 B 暂缓到有 `not_my_taste` 行。
- **看真面板**：D–G 轮的新 UI 只在 jsdom 测过；人说过「先默认通过，之后有问题我会再找你」，不催。
- **待人审的旧裁定**（人多次说「有问题先按你的建议执行，最后报给我审核」，未见逐条答复；全文在各会话台账与 git 历史）：会话 `5d3d0c09`（#478/#479/#474/#477/#469/#468/#470/#475/#452/#289 等）、`6add92a5`（#466/#452/#462）、`48bc4690`（#417/#419/#404/#411）、`c8fc876f`／`9299e610`／`57896c64`、`0e0846ae`（stuck-runs spec）、`8fa3052e`、`74135111`、`ffec7b28`、`9ec98639`。

**只能等，或要授权、要环境**
- #761 要在测试者机器或严格旧库副本上验，本机无该 CHECK；#629/#686/#758 也等测试者。
- 测试者那台机器：拉新代码后 `ccmem admin daemon restart` 一次；具名快照清理由测试者决定。台账里写「本机」的读数都是**测试者那台机器**的。
- 台账开放 **#670、#698、#823**；#822 标已修但缺现场回执。伴随归档缺，别本地改。#813 随 #670 核；#646/#716/#760/#777 待复测；#816、#764 余项先不做。#806 有消费者才修，不重建旧 `ccmem eval`。
- #644 剩余：ccmem 持久 intake 第一生产者（先过 writer-exclusion gate）；ccmem `release use` 的真 daemon A→B→A（真 launchctl 由人执行）。ccmem #661 的非加法迁移要单独授权。
- syncskill 真 SSH 复核（#486/#518/#554/#619/#620/#621、upgrade、只读预检、接收端备份保护）：请测试者用隔离远端根跑。
- **付费真跑（每一次先问）**：prompt-mode exhausted 的验收（要先加一个 `structuredOutput:"prompt"` 的 codex 安装）；`orca chain` 活体（要人提交 `.orca/chain.json`）；纠正 ⇒ debug task 端到端与推送类合入方案的关闭；#385 拆分指令 v9 的三现场评测（goal 原文 `orca_archived_files/evidence-385-goal-text.md`）；#478；A3 面板小任务。
- **外部证物**：自然额度耗尽时的真 `quota-probe`；第三方 provider 的 `structuredOutput:"prompt"`；#237、#241 后半、#191、#195、25 万 input 差；#539/#543 原 runner；#635/#661/#693 测试者库的脱敏 DDL；#696/#697 具名私有样本。
- 待核：#654（R10）、#678（R9）的残余。
- 查不清、原样留着：`test:dedup --witness` 长跑裁决；SyncSkill 独立回滚演练；ccloop 线上排空回切；#417 `work.memory` 余项；#416 codex P0。

**建议不做**：Board 预算回退新协议、#764 剩下的可信启动、结构化 smoke、#796 的补充去重，以及 #644/#646/#716/#694/#696/#697/#699/#700/#701 的剩余。`estimator` 改名不做；归档组证据默认不自动删；#712 pre-push 拦截暂不加。

### 回退与行为提醒（仍成立）

- control schema 已是 31：schema 30 及更早的制品打不开这个库（`release-store-schema-incompatible`）。退回：先停面板，用 `orca store restore --from <快照>` 还原迁移前的快照（schema 30 的现在只剩具名快照 `pre-fanout-20261224.snapshot`），再选旧制品；快照之后的工作会丢。更早的制品还会拒读带 #721 新字段的组。
- CLI 不兼容比它旧的面板。
- ccmem 的迁移由 daemon 自己做（先备份、写 audit；失败记在 `<dataRoot>/daemon-migration.json`，同一代码不重试）；人工 `admin migrate` 只在没有 daemon 时用。迁移备份默认留 2 份。
- 面板每次打开会删 run 已不在的 usage 事件；库快照保留最新 3 份＋最近 2 次切换，具名快照永不自动删。
- ccmem 的 `sharp` install script 被 npm 策略拦下，只有改用 transformers 嵌入才需要人批准。

### 已知缺口（登记不修，按影响排；判过不值得做的在 R20）

- 被人放弃又停在用量未知上的 run 仍不能结账，只能归档（2026-11-18 裁定「放弃优先」）。
- 停止一个 flow run 时，已落地子任务的结果可能留在 vault，不复制回人的文件夹（目前没有人用到）。
- web 生产 build 是单 chunk，1,526 kB（gzip 455 kB）；人裁不修，到 gzip 500 kB 再看。
- **几个 run 同时做完时，处理仍是一个接一个**，现在每个约 1 秒，不值得再为它做并行。任务结果文件（`readTaskResultEvidence`）仍一条一个进程，12 个 run 合计约 16 秒；要再快先量它。
- Codex skills 在真模型被杀后的续跑未验。
- 控制 run 写决定：E/D 的 reconciling 检查与 CAS 之间有窗口；串行只在单进程内。面板重启后归档整 clone 工作区见过一次耗时数分钟（未复现）。

---

## 九、本目录其他文件（逐份说明在 R21）

`reference.md`（按主题的结论）、`known-load-flakes.md`（现行）、`goal.md`（方向，按需读）、`handoff_ui.md`（UI 各批过程，§七＝当前 UI 状态与待人项，现行）。其余 `2026-10-*.md` 是验收证据与历史分诊；`worktree-archives/` 是只读归档。正式服务切换与回退的证据在 `2026-10-12-live-service-cutover.md`。

## 十、旧文怎么取回

删掉的过程原文都在 git 历史里。`.superpowers/sdd/**`、`docs/superpowers/{specs,plans}/**` 从没动过，**那些才是证据链，本文只是索引**。先找到那次压缩的提交，再看它的父提交（两条分开跑）；历次压缩的主题行在 R21。

```bash
/usr/bin/git log --oneline -- docs/handoff/handoff.md          # 挑出那一笔，记下短哈希 <c>
/usr/bin/git show <c>^:docs/handoff/handoff.md
```

**如果某条结论在两份文档里都找不到、而你记得它存在，先去 git 历史里找，再补回来。补回来不需要授权。**

## 十一、`docs/handoff/reference.md` 的索引：做什么之前读哪一章

用 `grep -n '^## ' docs/handoff/reference.md` 找行号，只读那一章。

| 章 | 什么时候读 |
|---|---|
| R1 预算、额度、续跑、组上限 | 改预算、组上限、`set-limit`、续跑、额度等待、成本预期之前 |
| R2 检查、评审、测试改动、flaky | 改检查与准备命令、需求／目标评审、组验收、测试改动放行、重试阶梯之前 |
| R3 更正检查与准备命令、accept-attempt、retry | 碰 `task accept-attempt`、`task retry`、任务合同读者之前 |
| R4 落地、交付、撤销、决策 | 改落地、推远端、撤销命令、决策账本之前 |
| R5 等人、状态、问题的单一来源 | 改 `orca status`、needs-you、Problems、看板分类、brief／show 形状之前 |
| R6 窄读与读路径性能 | 改读路径、轮询、索引、membership 之前，或有人报慢 |
| R7 记忆与 ccmem | 改 run 的记忆、ccmem 调用、纠正写回之前 |
| R8 CLI、面板制品、发布、快照、回收 | 改 CLI 输出、部署与回退、控制库快照、孤儿与证据回收之前 |
| R9 门、测试、变异 | 门的结果看不懂、写新判据、做变异、改测试基础设施之前 |
| R10 #644 四仓架构轮 | 提架构重构、性能重构、拆大文件、切 WAL 之前（很多方向已判过不做） |
| R11 ccloop：pin、适配、对端行为 | repin、改 agent 适配、接 ccloop 字段、写真 ccloop 判据之前 |
| R12 syncskill | 动 syncskill 之前 |
| R13 单 issue 结论、方向裁定、只有候选或设计的 | 接到旧 issue 号、想重开某个提案之前（判过的不要重判） |
| R14 真 agent 与付费证据的边界 | 要说「某某可用」、安排付费真跑之前 |
| R15 写到仓库外的东西 | 找备份、改 `~/.orca` 下的配置、清理本机之前。备份留不留归人 |
| R16 已经做成的能力 | 想知道某个能力有没有、在哪之前 |
| R17 系统设计裁定全文 | 碰权限模型、台账、依赖、并行、面板规则、控制面、skills、OMP、合入方案、D-launch 之前。handoff §五 只有摘要 |
| R18 坑的全文 | handoff §六 只留最常踩的；写 spec、派子代理、压缩文档、写钩子、改 web 测试之前读这里 |
| R19 代码／协议在哪 | 找代码、控制协议、闸门放行表、ccloop 测试副本的做法之前 |
| R20 判过不值得做的，和判据层的弱点 | 想修一个「小缺口」之前；活着的缺口在 handoff §八 |
| R21 其它文件说明与历次压缩的主题行 | 找旧验收证据、归档，或要取回某次压缩前的原文时 |

**常用 skill**：`superpowers:verification-before-completion`（说「做完了」之前）、`superpowers:brainstorming`（开新能力之前）、`superpowers:writing-plans`、`superpowers:subagent-driven-development`（值，但是主要开销）、`superpowers:systematic-debugging`（出现红先用它）、`superpowers:test-driven-development`（P0 修复）、`superpowers:receiving-code-review`。UI 轮跑 impeccable 检测器，可用 `frontend-design`、`playwright`。
