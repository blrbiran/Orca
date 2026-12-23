# Board budget evidence fallback

2026-12-22 · feedback continuation · base `e0da91e6c` · follow-up to `2026-12-22-live-budget-projection-design.md` · #718/#762.

## Intent

An unavailable or malformed live budget calculation must not erase facts already proved from the stored task/run evidence, and must not fail an ordinary Board response. The view should retain genuine ordinary blockers and any still-valid historical stop/accept action while removing only unverified current funding advice.

## Approaches

1. Catch every exception at `/open-groups` and return `unavailable`. This protects HTTP availability but can drop good groups and clear useful static history.
2. Return the last cached budget answer. This can preserve obsolete cap actions after another group spends, a period rolls, or the clock moves backward.
3. **Recommended:** separate the projection into independently verified historical stop evidence, ordinary group facts and current funding advice. Compute each in one request-scoped snapshot. On evidence/decode failure, suppress only current funding advice for the affected owner; return ordinary facts and verified stop/accept evidence with a named unavailable state. Do not reuse prior advice as current. Keep the narrow browser-safe strict protocol and existing opt-in/cursor/epoch guard.

## Evidence levels and projection

- `historicalStop`: established only by a valid stored work item and run identity, matching group/work IDs, inactive settled-recoverable run, exhausted terminal outcome and allowed stop cause; accepted action also requires the existing current/newest-run rule. A malformed, JSON-null, mismatched, superseded or missing run never becomes positive evidence.
- `ordinaryFacts`: current non-budget task failures/problems read through the existing group reader. These remain visible when budget evidence fails. Same-task ordinary failure takes precedence as a fallback if it coexists with a budget stop.
- `fundingAdvice`: current allocator, group cap and outer cap evidence calculated at the same SQLite snapshot and clock observation. If unavailable, no set-limit/continue action is presented as current.

The strict budget slice may return a named replacement, unchanged for a previously accepted token, or unavailable. Unavailable removes only budget-owned dynamic fields on covered owners. It must not clear the baseline ordinary problem, historical cause, valid `accept-attempt`, ownerless warnings, tier-0 state or unrelated group facts. A legacy response missing the new field is not interpreted as empty. A bad candidate must not poison the full ordinary response. If ordinary evidence itself is unreadable, preserve the existing explicit group-degradation behavior.

Keep response ordering and same-task key/dedup behavior. Exact detail and recovery reads remain authoritative; a Board slice cannot remove a flow-child/direct-read owner it did not include. The UI must clear obsolete live funding advice on unavailable/replaced reads and restore ordinary fallback, including on capability downgrade, cold retry and out-of-order responses. Do not display a stale action while waiting for an unavailable read.

## Boundaries

No group journal or scheduler writes, no lease/session/accounting changes, no transport to ccloop, no budget solver duplication, no full reload for one budget read, no default Web enablement until this protocol is qualified. Existing strict contract should live in a browser-safe `contracts/` leaf; Web must not import Node-only `webProtocol.ts` or trust a shallow cast.

## Acceptance evidence

On an isolated real SQLite route fixture, exercise invalid predecessor body `{`, `null`, array, wrong IDs, missing run, superseded stop, damaged competing group, unverified shared cap, and actual funding change. Ordinary HTTP stays successful when only budget facts fail; the affected budget status is named unavailable; verified stop/accept and ordinary same-task/other-task problems remain. A valid but obsolete historical stop cannot retain accept. Verify direct detail/CLI ownership separately.

In the browser, test accepted replacement, `unchanged`, explicit empty replacement, unavailable clearing, legacy response, unsupported capability, cold retry, ordinary fallback, detail focus, generation/epoch mismatch and both response orders. Prove budget-only changes do not trigger a full open-groups reload and do not resurrect an action after a newer unavailable result. Use the actual narrow strict schema in browser code. Run explicit protocol 30 deployment/artifact qualification and rollback fixture before exposing capability; no live release is part of this design.

## Cost and decision

The change adds a small typed evidence result and UI reducer path but does not add polling or writes. It performs only the already scoped owner reads and reuses existing budget functions. A damaged budget candidate can reduce live advice availability; it cannot suppress other problems or create an unsafe action. Keep the feature opt-in until the complete fallback and compatible-artifact gates pass.

## 独立复审后的实现边界（2026-12-23）

- 普通 baseline 保留有效静态停点及 Accept：不能因预算模式清理历史 stop 后，又让项目级 unavailable 丢掉它。同一任务已有普通失败时按原有优先级显示普通失败；不同任务／该组的其他问题仍各自保留。停止与 accepted 资格只从结构校验过的权威 `work_items` 行、其 row ID、对应 body 和 run 的 workItemId 绑定决定，不按 JSON 内自报 identity 单独授权。无效、缺失、JSON null、数组、字符串、跨任务或 superseded run 不产生可执行证据。
- 动态建议与静态事实从同一 snapshot、同一时间观测。预算候选的 decode、读取异常或严格输出校验失败只产生预算侧不可用，不能冒泡为整个 `/open-groups` 500；ordinary 能读则成功返回。unavailable 是本次动作的输出状态，不是对历史证据“不成立”的断言。保留既有预算所有者资格和 stop 事实，只撤无法证明的当前资金结论。
- frontend 是一个完整 opt-in 协议，不是只加一个 HTTP 字段。启用前实现窄 schema 在 browser-safe matcher、带请求身份／观测 token 的 budget reducer，并让 ordinary 空 delta 也消费同一响应的 budget 结果。丢弃过时响应；预算不可用清掉旧建议并回到当前普通原因，历史静态事实可恢复，不让迟到结果复活动作。服务端能力取消或旧服务 `query-invalid` 后清理 live budget 状态并做一次 ordinary 冷读；重试有界，不自动重复新查询。不要把旧的宽 `webProtocol.ts` 引入浏览器。现有 `openPollSerial` 只可作为一个已有请求身份；规范必须固定使用它的索引/取消语义，不能仅靠 JSON 响应无请求 ID 假定顺序。
- 新旧制品的部署／回退资格最终必须验证：旧服务端、旧读取器、新查询被拒后降级、恢复后重新升级、既有预算与兼容快照。只有确认 schema 30 存储边界与明确恢复步骤，才能公告能力并启用浏览器；未完成保持候选和 HTTP-only，不让用户误以为线上已支持。