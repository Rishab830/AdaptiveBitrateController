import { describe, expect, it } from "vitest";
import spec from "../../shared/obs-spec.json";
import { buildObs, type ViewerRaw } from "./spec";

const first: ViewerRaw = {
  headroom: 1.5, delivery: 0.9, rttMs: 100, loss: 0.02, jitterSec: 0.03, freeze: true, level: 3, switchAgeSec: 5,
  deliveryHist: [0.6, 0.7, 0.8, 0.9], rttHist: [40, 80, 120, 160],
};

const second: ViewerRaw = {
  headroom: 2.4, delivery: 1.1, rttMs: 200, loss: 0.05, jitterSec: 0.06, freeze: false, level: 1, switchAgeSec: 12,
  deliveryHist: [1.0, 1.1, 1.2, 1.3], rttHist: [200, 240, 280, 320],
};

/** Keys a vector by the feature names in shared/obs-spec.json. */
function byName(obs: number[]) {
  return Object.fromEntries(spec.features.map((name, index) => [name, obs[index]]));
}

function expectFeatures(obs: number[], expected: Record<string, number>) {
  expect(obs).toHaveLength(spec.features.length);
  const named = byName(obs);
  for (const [name, value] of Object.entries(expected)) expect(named[name], name).toBeCloseTo(value, 10);
}

describe("buildObs", () => {
  it("emits every feature in the order given by shared/obs-spec.json", () => {
    const expected = {
      viewer_count: 1,
      headroom_0: 0.5, headroom_1: 0.8,
      delivery_0: 0.9, delivery_1: 1.1,
      rtt_0: 0.25, rtt_1: 0.5,
      loss_0: 0.02, loss_1: 0.05,
      jitter_0: 0.2, jitter_1: 0.4,
      freeze_0: 1, freeze_1: 0,
      level_0: 0.75, level_1: 0.25,
      switch_age_0: 0.25, switch_age_1: 0.6,
      aggregate_headroom: 0.7,
      delivery_hist_0_0: 0.6, delivery_hist_0_1: 0.7, delivery_hist_0_2: 0.8, delivery_hist_0_3: 0.9,
      delivery_hist_1_0: 1.0, delivery_hist_1_1: 1.1, delivery_hist_1_2: 1.2, delivery_hist_1_3: 1.3,
      rtt_hist_0_0: 0.1, rtt_hist_0_1: 0.2, rtt_hist_0_2: 0.3, rtt_hist_0_3: 0.4,
      rtt_hist_1_0: 0.5, rtt_hist_1_1: 0.6, rtt_hist_1_2: 0.7, rtt_hist_1_3: 0.8,
      mode_balanced: 1, mode_quality: 0, mode_stall_avoidant: 0,
    };
    expect(Object.keys(expected)).toEqual(spec.features);
    expectFeatures(buildObs({ viewers: [first, second], aggregateHeadroom: 2.1, mode: "balanced" }), expected);
  });

  it("fills the second slot with neutral values for a single viewer", () => {
    const neutralRtt = spec.neutralSlot.rtt / spec.normalization.rttMsScale;
    const expected: Record<string, number> = {
      viewer_count: 0.5,
      headroom_0: 0.5, headroom_1: spec.neutralSlot.headroom / spec.normalization.headroomScale,
      delivery_1: spec.neutralSlot.delivery,
      rtt_1: neutralRtt,
      loss_1: spec.neutralSlot.loss,
      jitter_1: spec.neutralSlot.jitter / spec.normalization.jitterSecScale,
      freeze_1: spec.neutralSlot.freeze,
      level_1: spec.neutralSlot.level / spec.normalization.levelMax,
      switch_age_1: spec.neutralSlot.switchAge / spec.normalization.switchAgeSecScale,
    };
    for (let i = 0; i < spec.historyLen; i++) {
      expected[`delivery_hist_1_${i}`] = spec.neutralSlot.delivery;
      expected[`rtt_hist_1_${i}`] = neutralRtt;
    }
    expectFeatures(buildObs({ viewers: [first], aggregateHeadroom: 1, mode: "balanced" }), expected);
  });

  it("pads short histories at the front and keeps only the newest entries of long ones", () => {
    const obs = buildObs({
      viewers: [
        { ...first, deliveryHist: [0.4], rttHist: [200] },
        { ...second, deliveryHist: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6], rttHist: [40, 80, 120, 160, 200, 240] },
      ],
      aggregateHeadroom: 1, mode: "balanced",
    });
    expectFeatures(obs, {
      delivery_hist_0_0: 1, delivery_hist_0_1: 1, delivery_hist_0_2: 1, delivery_hist_0_3: 0.4,
      rtt_hist_0_0: 0, rtt_hist_0_1: 0, rtt_hist_0_2: 0, rtt_hist_0_3: 0.5,
      delivery_hist_1_0: 0.3, delivery_hist_1_1: 0.4, delivery_hist_1_2: 0.5, delivery_hist_1_3: 0.6,
      rtt_hist_1_0: 0.3, rtt_hist_1_1: 0.4, rtt_hist_1_2: 0.5, rtt_hist_1_3: 0.6,
    });
  });

  it("clamps out-of-range measurements", () => {
    const high: ViewerRaw = {
      ...first, headroom: 100, delivery: 9, rttMs: 5000, loss: 3, jitterSec: 2, switchAgeSec: 600,
      deliveryHist: [9, 9, 9, 9], rttHist: [5000, 5000, 5000, 5000],
    };
    const low: ViewerRaw = {
      ...first, headroom: -1, delivery: -1, rttMs: -1, loss: -1, jitterSec: -1, switchAgeSec: -1,
      deliveryHist: [-1, -1, -1, -1], rttHist: [-1, -1, -1, -1],
    };
    expectFeatures(buildObs({ viewers: [high, low], aggregateHeadroom: 100, mode: "balanced" }), {
      headroom_0: 2, delivery_0: 2, rtt_0: 2, loss_0: 1, jitter_0: 2, switch_age_0: 1, delivery_hist_0_3: 2, rtt_hist_0_3: 2,
      headroom_1: 0, delivery_1: 0, rtt_1: 0, loss_1: 0, jitter_1: 0, switch_age_1: 0, delivery_hist_1_3: 0, rtt_hist_1_3: 0,
      aggregate_headroom: 2,
    });
  });

  it("one-hot encodes the reward mode", () => {
    const flags = (mode: "balanced" | "quality" | "stall-avoidant") =>
      buildObs({ viewers: [first], aggregateHeadroom: 1, mode }).slice(-3);
    expect(flags("balanced")).toEqual([1, 0, 0]);
    expect(flags("quality")).toEqual([0, 1, 0]);
    expect(flags("stall-avoidant")).toEqual([0, 0, 1]);
  });
});
