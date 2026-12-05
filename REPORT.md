# Technical Report: Adaptive Device-to-Device Bitrate Selection

## Abstract

Flux treats WebRTC encoding selection as a sequential decision problem. Network capacity, contention, latency, loss, and decoding health evolve during a stream, while each bitrate decision affects immediate visual quality and subsequent congestion. Two learned controllers map connection state to one or two simultaneous bitrate levels: a tabular Q-learning policy trained in the browser from seeded synthetic traces, and a PPO policy trained offline in Python. Runtime sessions perform inference only.

## Architecture and privacy

The application has Server and Client modes. Short-lived API requests exchange SDP and ICE metadata through Redis, or through process memory when Redis is not configured. Each viewer then establishes a separate encrypted WebRTC peer connection with the server browser. Receiver statistics return over the connection's data channel. No media is sent to Redis or Vercel, and policies remain in browser IndexedDB unless explicitly exported.

Separate peer connections make per-viewer bitrate control possible, at the cost of encoding and uploading one stream per viewer. Version one therefore caps a room at two viewers. TURN is optional for networks on which NAT traversal cannot form a direct path.

## Markov decision process

Every two seconds the Q-table controller represents the environment by bins for available-to-target bandwidth ratio, delivered-to-sent ratio, round-trip time, packet loss, jitter, recent freezes, current levels, time since the last switch, and aggregate headroom. With two viewers, the network features take the worse of the two. When the browser gives no capacity estimate, capacity is assumed equal to the current target; measured RTP byte deltas, packet health, and frame health carry the remaining signal.

There are five joint audio/video levels. A one-viewer table has five actions. A two-viewer table has 25 ordered action pairs, allowing the controller to reason about aggregate upload contention rather than running independent agents.

The reward is:

`quality reward - impairment penalty - switching penalty - underutilization penalty`

The quality term rewards higher levels and the underutilization term penalizes unused capacity, so both discourage remaining low when the path can sustain more. The switching term discourages oscillation and large jumps. Impairment is proportional rather than binary: a few isolated dropped frames are tolerated, while concentrated frame loss, long freezes, jitter-buffer delay, and capacity overload receive progressively larger penalties. Three weight sets expose Balanced, Quality, and Stall Avoidant objectives (values in [PLAN.md](./PLAN.md#reward)). The TypeScript trainer and the Python PPO environment use the same weights and reward formula, though each estimates impairment from its own simulator.

## Learning and deployment

### Tabular Q-learning

Training uses epsilon-greedy tabular Q-learning with learning rate 0.1, discount factor 0.95, and epsilon decaying linearly from 1.0 to 0.05. It is one continuous run, 10,000 transitions by default. A seeded generator moves bandwidth within the profile's range and adds noise to RTT, loss, and jitter; volatility, base latency, and base loss are fixed by the profile. In two-viewer training both viewers see identical conditions and an equal bandwidth share, so the table gets no experience of viewers with different downlinks. Tables are sparse maps keyed by the discretized state, making export and inspection straightforward.

An unseen or unlearned live state invokes the rule-based safety controller and is visibly labelled as such. This is preferable to interpreting an all-zero row as evidence for an arbitrary action. Live inference never mutates an active policy.

### PPO

The PPO controller uses sb3-contrib MaskablePPO with a 128×128 tanh MLP and five logits per viewer. A separate model is trained for each room size, each for about 1.5 million steps across eight environments (learning rate 3e-4, discount factor 0.99, GAE lambda 0.95, entropy coefficient 0.01).

The simulator steps once per two-second adaptation cycle, with regime-switching uplink and downlink traces and a simplified GCC-like capacity estimate that rises slowly toward the uplink rate and falls quickly. Episodes last 200 steps. The environment currently reports this time limit as termination rather than truncation, so value bootstrapping is cut off at the end of each episode.

Unlike the Q-table, PPO consumes continuous, normalized features, including short delivery and RTT histories. The feature order and normalization constants live in `shared/obs-spec.json`, which both the Python environment and the TypeScript runtime read, and one model serves all three objectives through a one-hot mode input. The actor network is exported as plain weight matrices and evaluated in the browser without an ML runtime. At decision time the network's choice is restricted to levels the source supports, and a guard hands control to the safety controller when it proposes a jump of more than two levels during a freeze. Logit magnitudes are shown as a score in the decision table; they are not Q-values.

### Differences between simulation and live use

- The simulator flags a freeze when delivery falls below 0.6; the browser flags it when measured impairment severity reaches 0.25.
- The simulator derives headroom from one shared capacity estimate; the browser uses each peer connection's available outgoing bitrate, or assumes headroom of 1 when it is missing.
- Source-capability masking is applied only in the browser; every level is legal in training.
- The environment does not clear the last delivery, RTT, loss, and jitter values on reset, so the first observation of an episode can carry values from the previous one.

These gaps may make live PPO behavior differ from simulated behavior. Their effect has not been measured.

## Evaluation

### Q-table

After training, each table is run for 1,000 simulated steps with a different seed and added bandwidth shocks, using the same profile. This computes mean reward, mean level, freeze rate, switch rate, and underutilization. The Policies page displays mean reward, freeze rate, and visited state count. Unseen states in this evaluation use a simple headroom rule, not the live safety controller.

### PPO

`training/evaluate.py` runs 200 episodes per room size with seeds disjoint from training, in the Balanced mode only. It prints mean episode reward, freeze rate, and switch rate for PPO, a Python approximation of the safety controller, and a rate-based heuristic that reads the simulator's capacity estimate. It does not save the results, and `export_policy.py` writes zeros into the exported policy's evaluation fields. The zeros shown for imported PPO policies are therefore placeholders. This report records no measured PPO results.

### Tests

Unit tests cover state bins, joint-action encoding, reward ordering, impairment severity, Q-table reproducibility, table lookup versus safety fallback, and manual quality application. Signaling tests cover targeted messages, the participant limit, authentication, slot reuse, signal ordering, and room ending. A separate Chromium smoke test exercises a live session. PPO runtime tests cover observation feature order, history padding, clamping, and the neutral second slot; the MLP forward pass; masked argmax; per-viewer source masking; and the safety handoff. They use small hand-built policies, so they do not check the exported models or parity with the Python training environment.

### Live experiments

A suggested protocol is to train all three reward modes with the same profile and seed, then repeat the same browser-throttling schedule for each. The host dashboard shows per-viewer level, outbound bitrate, RTT, and loss, and the last 12 decisions; it does not keep totals or export a log, so longer comparisons need added instrumentation. The hypothesis is that Quality holds higher average levels, Stall Avoidant has fewer overload events, and Balanced lies between them. This has not been verified here.

## Limitations and future work

- Browser-reported bandwidth estimates and Network Information hints are not universally available.
- WebRTC has its own congestion controller, so the selected level is an upper bound rather than the exact wire bitrate.
- Local media and screen capture support differs by mobile browser.
- Synthetic training traces may not represent every real network or encoder, and both simulators greatly simplify real congestion control.
- The safety controller moves both viewers by the same step from their own levels, based on the worst viewer's network health, so one poor path holds back or downgrades the other.
- Peer-to-peer fan-out does not scale beyond a small room; larger broadcasts should introduce an SFU.
- Future work: record PPO evaluation results, align the PPO simulator with live telemetry, report time limits as truncations, train on recorded real traces, issue expiring TURN credentials, and synchronize policies across authenticated devices.
