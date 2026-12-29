# #823 Task 1 实施报告

2026-12-29 · run `orphan-reference-observation / Task 1` · Orca 基线 `83adede6facb5fe1742ce34861f95ba00f9335d8`。

**DONE。** 实现、目标测试、构建、类型检查、冻结输出比对和克隆变异均已完成。改动留在绑定工作树，索引为空。受影响门、门的延后文件和 Task 2 面板响应延迟归主控制器。

## 改动

- `src/control/artifactContentScan.ts`（新增 159 行）提取原来的定界分词规则。孤儿规划按需读取可达文件，对制品索引与组索引的键并集分词，以当前索引解释原顺序的匹配。每个键记录首次进入覆盖的版本。新一轮用一次索引遍历建立范围，缺覆盖的可达文件才重新扫描。缓存注册 hash、文件身份和匹配键。缺失与不可读只在本轮记忆。
- `src/control/artifactReclaim.ts`（`+27/-52`）接入轮次观察，制品边仍通过原制品索引解析。独立制品回收沿用原读法和分词语义。用于自动批处理的根、回执、内容和索引仍只在请求批处理事实时收集。
- `src/control/orphanGc.ts`（`+41/-33`）让手动固定点及兼容的自动 outlook 共享一次规划中的观察，独立自动择批也复用其各轮。组键沿用原有映射来源，自动预规划使用筛选过的行索引。文件阶段结束后，在原同步准入内新建观察，让制品走查与最后的组引用走查共享这轮读数。固定点交给外层的产物只保留实际计划回收的制品清单。
- 测试改动覆盖多轮保留原因、自动 outlook、真正读取与分词次数、增长后的匹配顺序、同大小且恢复 mtime 的改写、符号链接、硬链接、缺失或不可读后恢复、读取中改写或重链，以及文件阶段后已 pin 制品的恢复和改写。现有 `orphanAuto` 用例复核留存 outbox、批排序和部分副作用。`gcOrphans` 的实际面板进程用例新增独占制品，校验预览和应用的清单、磁盘文件、索引行与组导出。

成功复用前重新 `lstat` 校验制品根、父目录、普通叶文件。根和父目录以 `dev/ino/birthtimeNs` 识别，叶文件还校验 `size/mtimeNs/ctimeNs`，兄弟目录写入因此无须使本文件失效。首次读取使用同一个 `O_NOFOLLOW | O_NONBLOCK` fd，并校验读取前后的 `fstat` 与当前路径。旧的引用匹配顺序、独立制品回收、自动批事实和文件实时准入均由其原来路径决定。

## 执行命令与实际结果

在绑定工作树下执行。日志与临时 fixture 位于 `/tmp/o823.Evahs3`，也即 `/private/tmp/o823.Evahs3`。下列 `run` 展开每条验证命令共用的环境。实际测试进程从 `env -i` 启动，未传递 provider 环境。CLI 测试内现有 `spawnPanel` fixture 有意将 `ORCA_CCLOOP_BIN` 置空以运行无执行端口的真实面板，该用例证明回收的面板路径与效果。

```sh
umask 077
root=/tmp/o823.Evahs3
run() {
  env -i PATH=/Users/biran/.nvm/versions/node/v22.23.4/bin:/usr/bin:/bin:/usr/sbin:/sbin \
    HOME="$root/h" TMPDIR="$root/t" XDG_CONFIG_HOME="$root/x" XDG_CACHE_HOME="$root/c" \
    XDG_DATA_HOME="$root/d" XDG_STATE_HOME="$root/k" CCMEM_DATA_ROOT="$root/m" \
    ORCA_CCLOOP_BIN=/private/tmp/orca-822-pin.bDVqJH/ccloop/dist/cli.js "$@"
}
run node -v
run npm run build > "$root/e/build-baseline.log" 2>&1
run ORCA_823_BASELINE_DIR="$root/e" node node_modules/vitest/vitest.mjs run \
  tests/control/orphanReclaim.test.ts tests/control/orphanAuto.test.ts tests/commands/gcOrphans.test.ts \
  --maxWorkers=2 > "$root/e/red.log" 2>&1
run ORCA_823_BASELINE_DIR="$root/e/compare" node node_modules/vitest/vitest.mjs run \
  tests/control/orphanReclaim.test.ts tests/control/artifactContentScan.test.ts \
  -t 'observes each reachable artifact|orphan content observation' --maxWorkers=2 > "$root/e/red-focused.log" 2>&1
run node node_modules/vitest/vitest.mjs run tests/control/orphanReclaim.test.ts tests/control/artifactContentScan.test.ts \
  -t 'observes each reachable artifact|orphan content observation' --maxWorkers=2 > "$root/e/green-focused.log" 2>&1
run npm run typecheck > "$root/e/typecheck.log" 2>&1
run npm run build > "$root/e/build-final.log" 2>&1
run npm_config_update_notifier=false NO_COLOR=1 node node_modules/vitest/vitest.mjs run \
  tests/control/orphanReclaim.test.ts tests/control/orphanAuto.test.ts tests/commands/gcOrphans.test.ts \
  tests/control/artifactContentScan.test.ts tests/control/artifactReclaim.test.ts --maxWorkers=2 > "$root/e/green.log" 2>&1
run git clone --local --no-hardlinks --no-tags --quiet "$PWD" "$root/clone" > "$root/e/clone.log" 2>&1
run NO_COLOR=1 /usr/bin/python3 -I "$root/e/mutations.py" > "$root/e/mutations.log" 2>&1
git diff --check
git diff --stat
git diff --cached --stat
git status --porcelain=v1 --untracked-files=all
```

Node 实测 `v22.23.4`。基线构建退出 0。三套基线测试 87 绿、1 红（退出 1），唯一红例是新增制品读次数证据。该例先通过组选择、保留原因、制品计划、outlook、token 格式和重复预览字节断言，最后是以下实际比较。三份正文分别是活制品、随后成为保留证据的制品、独立回收的制品。只计读取成功的 Buffer 和相应 `matchAll` 分词，身份检查未计入正文读取。两次基线红例的数量一致。

```text
- Expected                   + Received
reads: 1, tokenizations: 1   reads: 8, tokenizations: 8
reads: 1, tokenizations: 1   reads: 7, tokenizations: 7
reads: 1, tokenizations: 1   reads: 5, tokenizations: 5
```

首次保留快照落在 Vitest 自动清理的临时目录。第二次基线红例将同样的 fixture 保存在 `e/compare`，同时重现了上述 8、7、5；彼时新观察模块尚未创建，观察器测试文件预期不能导入。保留 fixture 的临时取证代码已移除。实现后的聚焦测试 8 绿、49 由 `-t` 筛掉，退出 0。最终类型检查和构建退出 0，目标测试日志的原文为 `Test Files  5 passed (5)` 和 `Tests  133 passed (133)`，退出 0，零测试跳过。最终固定点用例中的三份制品各为 1 次真实读取、1 次分词。保留了 SQLite 实验警告及既有 Vite chunk 大小警告。`git diff --check` 退出 0。

### 同一文件、同一时钟的完整预览

保存的基线与最终代码用同一个 SQLite 路径、设备 `16777232`、inode `1239508971` 和 `1797552000000` 毫秒的冻结时钟比对。两份序列化结果均为 **1473 字节**，`Buffer.equals` 为 `true`，退出 0。独立组 `orphan-clean` 可回收，`orphan-alpha` 和 `orphan-beta` 的两条依赖继续生效，自动路径继续给后者 `tied-to-held-group`。审批 token 原文如下。

```text
orphan-v1-5598230e984b2464eeba85aba5707d7367f85a4c8a6dbf9201f2f4faf5054e3d
```

```sh
run node --import tsx --input-type=module -e '
import { readFileSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { dryRunOrphansAt } from "./src/control/orphanGc.ts";
const evidence = process.argv[1];
const state = readFileSync(join(evidence, "fixture-path"), "utf8");
const preview = await dryRunOrphansAt(state, { olderThanDays: 30, now: Date.UTC(2026, 11, 18) });
const bytes = Buffer.from(JSON.stringify(preview));
writeFileSync(join(evidence, "candidate-final.json"), bytes, { mode: 0o600, flag: "wx" });
if (!bytes.equals(readFileSync(join(evidence, "baseline.json")))) process.exitCode = 1;
const db = statSync(join(state, "control.sqlite"), { bigint: true });
console.log(JSON.stringify({ state, databaseDevice: String(db.dev), databaseInode: String(db.ino), frozenClock: Date.UTC(2026, 11, 18), bytes: bytes.length, ifPlan: preview.ifPlan, equal: process.exitCode !== 1 }));
' "$root/e/compare" > "$root/e/compare-final.log" 2>&1
```

### 克隆变异

`e/mutations.py` 仅将本轮实现与测试复制到 `git clone --local`，依次替换一处并执行 `node node_modules/vitest/vitest.mjs run <文件> -t <用例选择> --maxWorkers=1 --reporter=dot`。`e/mutations.log` 保存每条实际命令与退出码。改动前与还原后同一固定点测试退出 0。变异均各触发一个断言失败并退出 1。

| 变异 | 观察到的失败 |
| --- | --- |
| 扫描范围移除组索引 | 从仅 `orphan-clean` 变成 `orphan-alpha`、`orphan-beta`、`orphan-clean` |
| 每轮清空成功观察 | 结果顺序等断言通过，每份制品的读取、分词从 `1/1` 变成 `5/5` |
| 跳过覆盖版本检查 | 新纳入覆盖的 `early-shared` 消失 |
| 跳过缓存路径身份比较 | 同大小重写继续返回 `first-key`，预期 `other-key` |
| 缺失或不可读跨轮缓存 | 已恢复的字节仍报 `{ missing: true }` |
| 跳过读取后的路径再检查 | 读取中父目录重链仍返回旧匹配，预期 `data-changed` |
| 跳过手动最后的制品持有检查 | 文件阶段后改写出引用，组 `gone` 被删除 |

变异前后 `git diff / git diff --cached` 字节分别一致。绑定树 `37852/0`，克隆 `34834/0`。脚本额外逐字节核对了复制的源码与测试，包括新文件。表格是定向变异，未逐个移除前后的 `fstat` 和同一个叶身份的等价防线。临时克隆与日志留在隔离根内以供控制器复核。

## 剩余验证与风险

主控制器负责 `npm test -- --base 83adede6facb5fe1742ce34861f95ba00f9335d8` 的精确 pin 影响门及该门实际报告的延后文件。本轮没有运行影响门、整仓门或延后文件，因此没有它们的结果或名单。测试复核了合成 fixture 与真正面板进程的回收效果，面板轻请求延迟、大制品分词和同步 SQLite 路径仍由 Task 2 实测。一次操作的键并集可能随范围增长，临时内存保留已发现的匹配和身份。读取阶段仍同步读完整个单件制品；重复次数证据不等同于吞吐或尾延迟证据。

## 第一轮复审修正 · Task 1

2026-12-29 · run `orphan-reference-observation / Task 1 / first review fixes` · Orca 基线 `83adede6facb5fe1742ce34861f95ba00f9335d8`。

最终制品准入在授权回调之后重查本轮使用过的路径身份。缺失结果保留已观察到的根和父目录身份。正文改写、缺失字节恢复或路径异常都会拒绝整段制品回收，并通过 `artifact-scan-incomplete` 保留相关组。回收候选的读者即使还有其他根直接指向它的目标，扫描到 `data-changed` 或 `root-symlink` 时也阻断整段删除。尺寸分类一度观察到不安全路径时，同样阻断删除，避免晚一步恢复常规路径后仍删掉该读者的目标。验证使用元数据，正文仍每轮共享一次。缓存中的键取自索引覆盖表，维持匹配顺序，不保留指向 Latin-1 正文的切片。

在绑定工作树使用 Node `v22.23.4`。命令沿用上文 `run` 的隔离环境，`root=/private/tmp/orca-823-review1.SFMitR`，`ORCA_CCLOOP_BIN` 精确指向 `/private/tmp/orca-822-pin.bDVqJH/ccloop/dist/cli.js`。日志位于该隔离目录的 `e/`。

```sh
run NO_COLOR=1 node node_modules/vitest/vitest.mjs run tests/control/orphanReclaim.test.ts \
  -t 'refuses final artifact removal|keeps a retired reader' --maxWorkers=1
run NO_COLOR=1 node node_modules/vitest/vitest.mjs run tests/control/orphanReclaim.test.ts \
  tests/control/orphanAuto.test.ts tests/control/artifactContentScan.test.ts \
  tests/control/artifactReclaim.test.ts --maxWorkers=2
run NO_COLOR=1 npm run typecheck
```

`red.log` 记录原实现的四个红例。最终阶段改写活读者、恢复活读者缺失字节、读取回收候选时改写以及制品根为符号链接，均在同一个目标制品存在断言失败。加入正文观察复核后，`red-classification.log` 记录原四例转绿，且尺寸分类短暂观察到父目录符号链接的新增用例仍会误删目标。`green-regressions.log` 记录五个回归全部通过，其余 52 例由 `-t` 筛掉。最终 `green.log` 为四个文件的 126 例全部通过，无跳过。`typecheck.log` 与 `git diff --check` 均退出 0。索引为空，HEAD 未移动。

本轮验证范围是定向套件与类型检查，精确 pin 影响门、延后文件、CLI 子进程套件和 Task 2 延迟实测仍在本次修正范围之外。准入复核覆盖删除开始前已经观察到的变化，外部进程在最后一次验证之后仍有独立的文件系统竞态窗口。

## 复审补充修正 · 文件阶段准入

2026-12-29 · run `orphan-reference-observation / Task 1 / file admission fix` · Orca 基线 `83adede6facb5fe1742ce34861f95ba00f9335d8`。

应用规划将最后一个固定点轮次的制品观察交给原有文件准入。文件批次核对清单后重验路径，每次删除或注销前在准入回调内再重验。字节恢复等变化即使未改 DB 和 pin，也会拒绝操作。手动 token 在批次准入失败时沿用 `orphan-plan-changed`。逐项准入发现变化时停止后续文件效果，以 `artifact-scan-incomplete` 保留组和制品。检查最多遍历当轮已观察的路径，逐项重复检查覆盖等待中的变化，未增加正文读取、分词或数据库扫描。复核与实际的异步文件系统调用之间仍有外部进程竞态窗口。

Node `v22.23.4` 与上文隔离 `run` 环境，`root=/private/tmp/orca-823-file-guard.qH1CJU`，精确 ccloop pin `/private/tmp/orca-822-pin.bDVqJH/ccloop/dist/cli.js`。在 `e/red.log` 中，已 pin 的缺失读者分别在首轮制品扫描中和批次准入后恢复，两例都在 run 文件存在断言失败。修正后 `e/green-focused.log` 两例通过，并验证目标文件、制品行和组行均保留。`e/green.log` 为四个文件的 129 例全部通过，无跳过。`e/typecheck.log`、`git diff --check` 和索引检查退出 0。此次仅改 `orphanGc.ts`、`orphanReclaim.test.ts` 及本报告。四套验证包含同期工作树中的 11 个观察器用例。

```sh
run NO_COLOR=1 node node_modules/vitest/vitest.mjs run tests/control/orphanReclaim.test.ts \
  -t 'keeps run files when a pinned reader' --maxWorkers=1
run NO_COLOR=1 node node_modules/vitest/vitest.mjs run tests/control/orphanReclaim.test.ts \
  tests/control/orphanAuto.test.ts tests/control/artifactContentScan.test.ts \
  tests/control/artifactReclaim.test.ts --maxWorkers=2
run NO_COLOR=1 npm_config_update_notifier=false npm run typecheck
```
