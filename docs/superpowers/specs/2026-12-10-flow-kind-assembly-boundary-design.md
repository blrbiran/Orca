# Flow kind assembly boundary (#644 S11-6a)

Author: Orca session `940dc1de`, 2026-12-10. Base: `32a2187a` (`docs(handoff): ccmem release use/rollback landed; real-daemon drill, intake, cycles and dual-layer tests carry oracles`). This is the first of the two named cycle cuts in the four-repository master design §9.16. It is a behavior-preserving dependency change, not a new flow engine.

## Problem and approaches

`kernelBase` reaches `builtinKinds` through `kinds/registry`, which imports all implementations. The kinds reach `kernelBase` through interactive handling, params and rerun; they also refer to the registry's contracts. The graph counts type imports, including the registry's type import from `work`. At this base the resulting SCC has 10 members and 22 edges. Merely moving the builtin array behind a helper called by `kernelBase` preserves the back-edge. Moving the interactive behavior or introducing a generic plugin loader would also change too much. Instead, make builtin assembly an explicit input at the existing composition boundary, like the existing call and child ports.

## Change

- Put `builtinKinds` and its six existing runtime imports in `flow/kinds/builtins.ts`, order unchanged. The registry keeps the port/behavior contracts and duplicate-kind check; it never imports a kind implementation. Place the child contract currently declared in `work` in `flow/childContract.ts`, referenced by both `work` and `registry`. No adapter imports from the contract.
- `FlowDeps.registry` is a required kind registry. `kindFor` reads it directly, with no hidden fallback. `panel/flowAssembly` supplies the default builtins; the test fixture supplies builtins unless given its existing explicit override. Direct users of the builtin factory import the new module. `kernelBase` must not assemble any kinds itself.
- Keep kind selection, versions, fingerprinting, call and effect ordering, storage schema, declined/missing-kind behavior and CLI/Web results unchanged. No new registry API or cross-repository contract. Neither the handoff cycle nor any other SCC is in scope.

## Qualification

- The actual dependency gate's baseline must lose every edge of the original 10-member cluster, without adding cyclic or forbidden edges. Add a ratcheted rule to reject a value dependency from `kernelBase` to the builtin assembly, with a deliberate back-edge fixture. Run the proposed rule and an unchanged-baseline subset oracle before the cut; witness red on the old SCC. Reintroduce a back-edge in a local clone and witness the gate reject it. Check other layer violations do not grow.
- Existing kind-registry, flow restart, custom registry, and panel flow assembly scenarios keep their existing checks; add a production-assembly criterion only if the current scenarios do not exercise default kind construction. No assertion may be made less strict. Run the affected gate in the candidate and integrated main trees. No full gate is required absent a release.

## Independent review disposition (same session)

The review confirmed the cut, the 10-member component, and the only two real composition roots. It requested explicit type direction and executable removal evidence. Apply these clarifications:

- Name the module `kinds/assembly.ts` to distinguish it from template builtins. Only `panel/flowAssembly` and test callers import its factory; do not re-export it from `registry`. Register once at panel composition (fail-fast if a builtin is duplicated). Test roots use `opts.registry ?? builtinKinds()`.
- Move all five `FlowChild{Open,Status,StopState,Resume,Port}` declarations together. `work` and `registry` may re-export the types for their existing importers; the adapter `childPort.ts` should import the contract directly. The contract never imports `work` or `registry`. Its referenced modules were already reachable from `work` and are outside the old component, so none could reach back to `registry`.
- Direct factory imports change in `kindRegistry`, `restartMidExecution`, `askWriteTo`, and `unattendedSkills`; the fixture adds the default. `flowRunE2E` and `roleLessWorkStep` already cover the production root. The cast used in `multiDirAccess` is a refusal-path stub, not a constructor.
- The added gate rule is a direct value-edge tripwire from `kernelBase.ts` to `kinds/assembly.ts`, not a claim of transitive enforcement on its own. Its permanent fixture first passes without an import, then fails with the import and names that edge. A deliberate real back-edge in a local clone must fail the new rule and bring back cyclic edges.
- Build an expected baseline by subtracting exactly the old 22 intra-component edges from the base. Use it in a private clone against the old tree (exit 1, precisely those edges) and the candidate (exit 0). Compare the newly generated baseline to the expected one, including no growth in the browser type graph or existing layer violations. The expected component count is 20 → 19, files 109 → 99, and largest 20 unchanged; measure these rather than updating them merely to get green.
