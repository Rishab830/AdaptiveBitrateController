import { describe, expect, it, vi } from "vitest";
import { sourceStateOf, watchSource } from "./source-state";

class FakeTrack extends EventTarget {
  readyState: MediaStreamTrackState = "live";
  constructor(public kind: "audio" | "video") { super(); }
  end() { this.readyState = "ended"; this.dispatchEvent(new Event("ended")); }
}
class FakeStream extends EventTarget {
  constructor(public tracks: FakeTrack[]) { super(); }
  getTracks() { return this.tracks; }
  getVideoTracks() { return this.tracks.filter((track) => track.kind === "video"); }
  getAudioTracks() { return this.tracks.filter((track) => track.kind === "audio"); }
}
const asStream = (stream: FakeStream) => stream as unknown as MediaStream;

describe("source state", () => {
  it("reports which parts of the source have ended", () => {
    const video = new FakeTrack("video"), audio = new FakeTrack("audio");
    const stream = asStream(new FakeStream([video, audio]));
    expect(sourceStateOf(stream)).toBe("live");
    audio.end(); expect(sourceStateOf(stream)).toBe("audio-ended");
    video.end(); expect(sourceStateOf(stream)).toBe("ended");
    audio.readyState = "live"; expect(sourceStateOf(stream)).toBe("video-ended");
  });

  it("treats a source without audio as live", () => {
    expect(sourceStateOf(asStream(new FakeStream([new FakeTrack("video")])))).toBe("live");
  });

  it("notifies on ended and added tracks until unwatched", () => {
    const video = new FakeTrack("video");
    const stream = new FakeStream([video]);
    const onChange = vi.fn(), onTrackAdded = vi.fn();
    const unwatch = watchSource(asStream(stream), onChange, onTrackAdded);
    video.end();
    expect(onChange).toHaveBeenCalledTimes(1);
    const replacement = new FakeTrack("video");
    stream.tracks = [replacement];
    stream.dispatchEvent(Object.assign(new Event("addtrack"), { track: replacement }));
    expect(onTrackAdded).toHaveBeenCalledTimes(1);
    unwatch(); replacement.end();
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});
