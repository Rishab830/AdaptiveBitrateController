import type { SourceState } from "./types";

const hasLive = (tracks: MediaStreamTrack[]) => tracks.some((track) => track.readyState === "live");

export function sourceStateOf(stream: MediaStream): SourceState {
  const video = hasLive(stream.getVideoTracks());
  const audio = hasLive(stream.getAudioTracks());
  if (!video) return audio ? "video-ended" : "ended";
  return !audio && stream.getAudioTracks().length ? "audio-ended" : "live";
}

// "ended" fires only when a track stops on its own (browser stop-sharing bar,
// unplugged device, finished file), never for our own track.stop() calls.
export function watchSource(stream: MediaStream, onChange: () => void, onTrackAdded: () => void) {
  const watched = new Set<MediaStreamTrack>();
  const watch = (track: MediaStreamTrack) => { watched.add(track); track.addEventListener("ended", onChange); };
  // A replayed file adds fresh tracks to the same captured stream.
  const added = (event: MediaStreamTrackEvent) => { watch(event.track); onChange(); onTrackAdded(); };
  stream.getTracks().forEach(watch);
  stream.addEventListener("addtrack", added);
  stream.addEventListener("removetrack", onChange);
  return () => {
    watched.forEach((track) => track.removeEventListener("ended", onChange));
    stream.removeEventListener("addtrack", added);
    stream.removeEventListener("removetrack", onChange);
  };
}
