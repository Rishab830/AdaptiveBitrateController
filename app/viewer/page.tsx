"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Header } from "@/components/header";
import { Metric } from "@/components/metric";
import { useSignalPoll } from "@/hooks/use-signal-poll";
import { formatBitrate, QUALITY_LEVELS } from "@/lib/levels";
import { beaconLeaveRoom, getIceServers, joinRoom, leaveRoom, sendSignal, SignalingError } from "@/lib/signaling-client";
import type { PeerTelemetry, RoomSession, SignalEnvelope, SourceState } from "@/lib/types";
import { collectTelemetry } from "@/lib/webrtc";

const initial: PeerTelemetry = { timestamp: 0, outboundBitrate: 0, inboundBitrate: 0, rtt: 0, packetLoss: 0, jitter: 0, framesDropped: 0, framesDecoded: 0, freezeCount: 0, jitterBufferDelay: 0 };

const SOURCE_NOTICES: Record<Exclude<SourceState, "live">, string> = {
  "audio-ended": "The host's audio stopped. Video continues, and audio returns if the host picks a source again.",
  "video-ended": "The host's video stopped. Keep this page open to resume when the host picks a new source, or leave the room.",
  ended: "The host's source stopped, but the room is still open. Keep this page open to resume when the host picks a new source, or leave the room.",
};
const NO_PATH_MESSAGE = "No peer-to-peer path could be established. The host should configure a TURN relay for this network.";

export default function ViewerPage() {
  const router = useRouter();
  const video = useRef<HTMLVideoElement>(null);
  const pc = useRef<RTCPeerConnection | null>(null);
  const channel = useRef<RTCDataChannel | null>(null);
  const sample = useRef<{ at: number; bytes: number } | undefined>(undefined);
  const connectionId = useRef("");
  const pendingIce = useRef<{ connectionId: string; candidate: RTCIceCandidateInit }[]>([]);
  const iceServers = useRef<RTCIceServer[]>([]);
  const [code, setCode] = useState("");
  const [session, setSession] = useState<RoomSession | null>(null);
  const [status, setStatus] = useState("Enter a room code");
  const [quality, setQuality] = useState(0);
  const [fallback, setFallback] = useState(false);
  const [mode, setMode] = useState("balanced");
  const [metrics, setMetrics] = useState(initial);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [streamEnded, setStreamEnded] = useState(false);
  const [sourceState, setSourceState] = useState<SourceState>("live");
  const [interrupted, setInterrupted] = useState(false);
  const [removed, setRemoved] = useState(false);

  async function perform(label: string, action: () => Promise<void>) {
    if (busy) return;
    const started = performance.now();
    setBusy(label);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    try { await action(); } finally {
      const remaining = Math.max(0, 450 - (performance.now() - started));
      if (remaining) await new Promise((resolve) => setTimeout(resolve, remaining));
      setBusy("");
    }
  }

  const closePeer = useCallback(() => {
    pc.current?.close(); pc.current = null; channel.current = null;
    connectionId.current = ""; pendingIce.current = []; sample.current = undefined;
  }, []);

  const makePeer = useCallback((room: RoomSession, id: string) => {
    pc.current?.close();
    const connection = new RTCPeerConnection({ iceServers: iceServers.current }); pc.current = connection;
    connectionId.current = id; sample.current = undefined; channel.current = null;
    const superseded = () => pc.current !== connection;
    connection.ontrack = (event) => { if (video.current) { video.current.srcObject = event.streams[0]; void video.current.play().catch(() => undefined); } };
    connection.ondatachannel = (event) => {
      channel.current = event.channel;
      event.channel.onmessage = (message) => { try { const data = JSON.parse(message.data); if (data.type === "quality") { setQuality(data.level); setFallback(data.fallback); setMode(data.mode ?? "balanced"); } } catch { /* ignore */ } };
    };
    connection.onconnectionstatechange = () => {
      if (superseded()) return;
      const state = connection.connectionState;
      setStatus(state === "connected" ? "Live" : state);
      if (state === "connected") { setInterrupted(false); setError(""); }
      if (state === "disconnected" || state === "failed") setInterrupted(true);
    };
    connection.oniceconnectionstatechange = () => {
      if (superseded()) return;
      if (connection.iceConnectionState === "failed") setError(NO_PATH_MESSAGE);
      else if (connection.iceConnectionState !== "new") setStatus(connection.iceConnectionState === "connected" || connection.iceConnectionState === "completed" ? "Live" : `ICE ${connection.iceConnectionState}`);
    };
    connection.onicecandidate = (event) => {
      if (event.candidate && !superseded()) void sendSignal(room, "host", { type: "ice", candidate: event.candidate.toJSON(), connectionId: id })
        .catch(() => setError("Could not deliver an ICE candidate. Check the signaling service."));
    };
    return connection;
  }, []);

  function resetStreamState() { setSourceState("live"); setInterrupted(false); setRemoved(false); setStreamEnded(false); }

  async function join() {
    setError(""); setRemoved(false);
    if (!/^[A-Z2-9]{6}$/.test(code.toUpperCase())) { setError("Enter the six-character room code."); return; }
    try { iceServers.current = await getIceServers(); const room = await joinRoom(code.toUpperCase()); resetStreamState(); setSession(room); setStatus("Connecting"); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not join room"); }
  }

  const onSignal = useCallback(async (signal: SignalEnvelope) => {
    if (!session) return;
    try {
      if (signal.payload.type === "offer") {
        const id = signal.payload.connectionId;
        const connection = makePeer(session, id);
        await connection.setRemoteDescription(signal.payload.sdp);
        const early = pendingIce.current.filter((entry) => entry.connectionId === id);
        pendingIce.current = pendingIce.current.filter((entry) => entry.connectionId !== id);
        for (const entry of early) await connection.addIceCandidate(entry.candidate);
        const answer = await connection.createAnswer(); await connection.setLocalDescription(answer);
        await sendSignal(session, "host", { type: "answer", sdp: answer, connectionId: id });
      }
      if (signal.payload.type === "ice") {
        if (signal.payload.connectionId === connectionId.current && pc.current?.remoteDescription) await pc.current.addIceCandidate(signal.payload.candidate);
        else pendingIce.current = [...pendingIce.current, { connectionId: signal.payload.connectionId, candidate: signal.payload.candidate }].slice(-100);
      }
      if (signal.payload.type === "source-state") setSourceState(signal.payload.state);
      if (signal.payload.type === "source-ended" || signal.payload.type === "leave") { closePeer(); setStatus("Stream ended"); setSourceState("live"); setInterrupted(false); setStreamEnded(true); }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "WebRTC negotiation failed"); }
  }, [closePeer, makePeer, session]);
  const onPollError = useCallback((cause: unknown) => {
    // 401 or 404 means this participant or the room is gone; polling cannot recover.
    if (streamEnded || !(cause instanceof SignalingError) || (cause.status !== 401 && cause.status !== 404)) return;
    closePeer(); setSession(null); setRemoved(true); setStatus("Disconnected");
  }, [closePeer, streamEnded]);
  useSignalPoll(session, onSignal, onPollError);

  async function reconnect() {
    if (!session) return;
    setError("");
    try { await sendSignal(session, "host", { type: "reconnect" }); setStatus("Reconnecting"); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not reach the signaling service"); }
  }

  useEffect(() => {
    if (!session) return;
    const timer = window.setInterval(async () => {
      if (!pc.current || pc.current.connectionState !== "connected") return;
      const result = await collectTelemetry(pc.current, "inbound", sample.current); sample.current = result.sample; setMetrics(result.telemetry);
      if (channel.current?.readyState === "open") channel.current.send(JSON.stringify({ type: "telemetry", value: result.telemetry }));
    }, 2000);
    return () => clearInterval(timer);
  }, [session]);

  useEffect(() => {
    if (!session) return;
    const notify = () => { beaconLeaveRoom(session); };
    window.addEventListener("pagehide", notify);
    return () => { window.removeEventListener("pagehide", notify); };
  }, [session]);

  async function leave() {
    // Drop the session first so polling stops before the server forgets this viewer.
    const room = session;
    if (video.current) video.current.srcObject = null;
    closePeer(); resetStreamState(); setSession(null); setStatus("Left room"); setError("");
    if (room) await leaveRoom(room).catch(() => undefined);
  }
  function backToClient() {
    setBusy("Returning"); closePeer(); resetStreamState(); setSession(null); setError(""); setCode(""); setStatus("Enter a room code");
    router.replace("/viewer");
    window.setTimeout(() => setBusy(""), 300);
  }
  useEffect(() => () => { pc.current?.close(); }, []);

  return <main><Header /><div className="shell viewer-shell"><div className="eyebrow"><i /> CLIENT MODE</div><h1 className="page-title">Join the broadcast.</h1>
    {!session && <section className="join-card"><label>Room code<div className="join-row"><input disabled={Boolean(busy)} maxLength={6} autoCapitalize="characters" value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z2-9]/g, ""))} placeholder="ABC234" /><button disabled={Boolean(busy)} className="button primary" onClick={() => void perform("Joining stream", join)}>{busy === "Joining stream" ? "Joining stream…" : "Join stream"}</button></div></label><p>Media travels over an encrypted WebRTC connection and is not stored by this website.</p>{error && <p className="error">{error}</p>}</section>}
    {session && <><div className="viewer-video"><video ref={video} autoPlay playsInline controls /><div className="live-badge"><i /> {status}</div><div className="quality-badge">{QUALITY_LEVELS[quality].name} · {mode === "manual" ? "manual" : fallback ? `${mode} safe` : `${mode} RL`}</div></div>
      <div className="viewer-metrics"><Metric label="Inbound" value={formatBitrate(metrics.inboundBitrate)} /><Metric label="RTT" value={`${Math.round(metrics.rtt)} ms`} /><Metric label="Packet loss" value={`${(metrics.packetLoss * 100).toFixed(1)}%`} /><Metric label="Jitter" value={`${Math.round(metrics.jitter * 1000)} ms`} /><Metric label="Dropped frames" value={metrics.framesDropped} /><Metric label="Network" value={metrics.networkType ?? "measured path"} /></div>
      {sourceState !== "live" && <p className="warning" role="status">{SOURCE_NOTICES[sourceState]}</p>}
      {interrupted && <div className="warning" role="alert"><p>Connection interrupted. The host retries automatically. If the stream does not return, retry now or leave the room.</p><button disabled={Boolean(busy)} className="button" onClick={() => void perform("Reconnecting", reconnect)}>{busy === "Reconnecting" ? "Reconnecting…" : "Retry now"}</button></div>}
      {error && <p className="error">{error}</p>}<button disabled={Boolean(busy)} className="button danger" onClick={() => void perform("Leaving room", leave)}>{busy === "Leaving room" ? "Leaving room…" : "Leave room"}</button></>}
    {removed && <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="removed-title"><div className="modal"><div className="modal-icon">!</div><h2 id="removed-title">You were disconnected from the room</h2><p>This device was out of contact too long, or the room expired. Rejoin with the same code, or return to the client page.</p><button disabled={Boolean(busy)} className="button primary" onClick={() => void perform("Joining stream", join)}>Rejoin room</button> <button disabled={Boolean(busy)} className="button" onClick={backToClient}>Back to client page</button></div></div>}
    {streamEnded && <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="stream-ended-title"><div className="modal"><div className="modal-icon">■</div><h2 id="stream-ended-title">The server ended the stream</h2><p>You can safely close this window, or return to the client page to join another room.</p><button disabled={busy === "Returning"} className="button primary" onClick={backToClient}>{busy === "Returning" ? "Returning…" : "Back to client page"}</button></div></div>}
  </div></main>;
}
