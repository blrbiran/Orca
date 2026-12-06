import { monitorEventLoopDelay } from "node:perf_hooks";

/**
 * P0.3: an event-loop lag sampler the panel keeps for its whole life. `monitorEventLoopDelay` samples the event loop
 * independently on a fixed resolution; the percentile accessors return nanoseconds since the last `reset()`. We reset
 * on every read so each health request reports the lag since the previous one, not since process start.
 *
 * Resolution 20 ms: the sampler's interval is the smallest delay it can observe; a 20 ms resolution reports real
 * stalls (a request that spent 200 ms reading history) without polling the loop so often it is itself a cost.
 */
export interface LoopLag { p50: number; p95: number; max: number }
export function createLoopLagSampler(resolutionMs = 20): { sample(): LoopLag } {
  const histogram = monitorEventLoopDelay({ resolution: resolutionMs });
  histogram.enable();
  const ms = (ns: number): number => Math.round((Number.isFinite(ns) ? ns : 0) / 1e6);
  return {
    sample(): LoopLag {
      const lag = { p50: ms(histogram.percentile(50)), p95: ms(histogram.percentile(95)), max: ms(histogram.max) };
      histogram.reset();
      return lag;
    },
  };
}