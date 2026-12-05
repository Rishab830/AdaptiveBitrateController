import { describe, expect, it } from "vitest";
import type { MlpPolicyArtifact, PeerTelemetry, RewardMode } from "../types";
import { decidePpo } from "./ppo";
import { OBS_SPEC, type ViewerRaw } from "./spec";

/** A one-layer policy with zero weights, so its logits equal `logits` for any observation. */
function policy(logits: number[]): MlpPolicyArtifact {
  return {
    schemaVersion: 3, kind: "mlp", id: "test", createdAt: "2026-01-01T00:00:00.000Z",
    profile: { name: "Test PPO", rewardModes: ["balanced"], viewers: [1, 2] },
    obsSpec: OBS_SPEC as MlpPolicyArtifact["obsSpec"],
    layers: [{ W: logits.map(() => Array(OBS_SPEC.features.length).fill(0)), b: logits }],
    evaluation: { averageReward: 0, averageLevel: 0, freezeRate: 0, switchRate: 0, underutilization: 0 },
  };
}

/** Logits for one viewer block that rank `order` from best to worst. */
function ranked(...order: number[]) {
  const block = Array(OBS_SPEC.actionLevels).fill(-10) as number[];
  order.forEach((level, rank) => { block[level] = 10 - rank; });
  return block;
}

const telemetry: PeerTelemetry = {
  timestamp: 1, outboundBitrate: 900_000, inboundBitrate: 880_000, availableOutgoingBitrate: 2_000_000,
  rtt: 60, packetLoss: 0, jitter: 0.01, framesDropped: 0, framesDecoded: 60, freezeCount: 0, jitterBufferDelay: 0.1,
};
const frozen: PeerTelemetry = { ...telemetry, impairmentSeverity: 0.5 };

const viewer: ViewerRaw = {
  headroom: 1.5, delivery: 1, rttMs: 60, loss: 0, jitterSec: 0.01, freeze: false, level: 2, switchAgeSec: 6,
  deliveryHist: [], rttHist: [],
};

const ALL = [0, 1, 2, 3, 4];

function decide(
  logits: number[], current: number[], allowed: number[][],
  { sample = telemetry, mode = "balanced" }: { sample?: PeerTelemetry; mode?: RewardMode } = {},
) {
  const viewers = current.length as 1 | 2;
  return decidePpo(policy(logits), { viewers: current.map(() => viewer), aggregateHeadroom: 1.5, mode },
    current.map(() => sample), current, 6, viewers, allowed);
}

describe("decidePpo source masking", () => {
  it("takes the best logit when every level is allowed", () => {
    const result = decide(ranked(4, 2), [2], [ALL]);
    expect(result).toMatchObject({ levels: [4], source: "ppo", qValue: 10 });
  });

  it("takes the best allowed level when the top choice exceeds the source", () => {
    expect(decide(ranked(4, 3, 1, 2), [2], [[0, 1, 2]]).levels).toEqual([1]);
  });

  it("slices and masks each viewer's logit block independently", () => {
    const logits = [...ranked(4, 3, 0), ...ranked(0, 4, 2)];
    expect(decide(logits, [2, 2], [[0, 1, 2, 3], [2, 3]]).levels).toEqual([3, 2]);
  });

  it("returns one level for a single viewer even if the model has two blocks", () => {
    expect(decide([...ranked(1), ...ranked(3)], [2], [ALL]).levels).toEqual([1]);
  });

  it("leaves a viewer unmasked when it has no allowed list", () => {
    expect(decide([...ranked(1), ...ranked(4)], [2, 2], [[0, 1]]).levels).toEqual([1, 4]);
  });
});

describe("decidePpo safety handoff", () => {
  it("allows a large jump when nothing is frozen", () => {
    expect(decide(ranked(4), [0], [ALL])).toMatchObject({ levels: [4], source: "ppo" });
  });

  it("allows a two-level move during a freeze", () => {
    const result = decide(ranked(2), [4], [ALL], { sample: frozen });
    expect(result).toMatchObject({ levels: [2], source: "ppo" });
    expect(result.state.freeze).toBe(1);
  });

  it("hands a larger jump during a freeze to the safety controller", () => {
    const result = decide(ranked(0), [4], [ALL], { sample: frozen });
    expect(result).toMatchObject({ levels: [3], source: "safety" });
    expect(result.qValue).toBeUndefined();
    expect(result.state).toMatchObject({ freeze: 1, currentA: 4 });
  });

  it("passes the reward mode to the safety controller", () => {
    expect(decide(ranked(0), [4], [ALL], { sample: frozen, mode: "stall-avoidant" }).levels).toEqual([2]);
  });

  it("steps both viewers from their own levels when only one jumps too far", () => {
    const result = decide([...ranked(0), ...ranked(0)], [4, 0], [ALL, ALL], { sample: frozen });
    expect(result).toMatchObject({ levels: [3, 0], source: "safety" });
  });
});
