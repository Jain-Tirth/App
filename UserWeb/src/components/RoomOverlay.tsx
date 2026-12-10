import { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, PhoneOff, Video, VideoOff, Flag } from 'lucide-react';
import { joinRoom, renewDelayMs, RoomError, type RoomHandle } from '../lib/room';
import type { RoomToken } from '../types';
import { Button } from './ui/button';

/**
 * The in-call screen (calls and events). Mute, camera off, end and report are always on screen; if the camera or
 * microphone is blocked we say how to fix it, and fall back to audio only. Nothing is recorded.
 */
export function RoomOverlay({
  title,
  room,
  video,
  refresh,
  onLeave,
  onReport,
}: {
  title: string;
  room: RoomToken;
  video: boolean;
  /** Fetches a fresh token for the same room; called shortly before the current one expires. */
  refresh: () => Promise<RoomToken>;
  onLeave: () => void;
  onReport?: () => void;
}) {
  const remote = useRef<HTMLDivElement>(null);
  const local = useRef<HTMLDivElement>(null);
  const handle = useRef<RoomHandle | null>(null);
  const [state, setState] = useState<'joining' | 'live' | 'error'>('joining');
  const [problem, setProblem] = useState<string | null>(null);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(video);
  const [audioOnly, setAudioOnly] = useState(!video);
  const [connected, setConnected] = useState(true);
  const [expiresAt, setExpiresAt] = useState(room.expiresAt);

  useEffect(() => {
    let cancelled = false;
    joinRoom(room, { video, remoteContainer: remote.current, localContainer: local.current }).then(
      (h) => {
        if (cancelled) {
          void h.leave();
          return;
        }
        handle.current = h;
        setConnected(h.connected);
        setAudioOnly(h.audioOnly);
        setState('live');
      },
      (error) => {
        if (cancelled) return;
        setState('error');
        setProblem(
          error instanceof RoomError && error.kind === 'permission'
            ? 'We could not use your camera or microphone. Allow access in your browser settings, then try again.'
            : error instanceof RoomError && error.kind === 'network'
              ? 'The connection is poor. Check your internet and try again.'
              : 'We could not join the call. Please try again.',
        );
      },
    );
    return () => {
      cancelled = true;
      void handle.current?.leave();
      handle.current = null;
    };
    // The room is joined once per overlay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      refresh().then(
        (next) => {
          void handle.current?.renew(next.token);
          setExpiresAt(next.expiresAt);
        },
        () => onLeave(),
      );
    }, renewDelayMs(expiresAt));
    return () => window.clearTimeout(timer);
  }, [expiresAt, refresh, onLeave]);

  async function toggleMic() {
    await handle.current?.setMic(!micOn);
    setMicOn(!micOn);
  }
  async function toggleCamera() {
    await handle.current?.setCamera(!camOn);
    setCamOn(!camOn);
  }

  return (
    <div role="dialog" aria-modal="true" aria-label={title} data-testid="room-overlay" className="fixed inset-0 z-50 flex flex-col bg-brand-charcoal text-white">
      <header className="flex items-center justify-between px-4 py-3">
        <h2 className="truncate font-semibold">{title}</h2>
        <span className="text-xs text-white/70">Not recorded</span>
      </header>
      <div className="relative flex-1">
        <div ref={remote} className="absolute inset-0" data-testid="room-remote" />
        <div ref={local} className="absolute bottom-3 right-3 h-32 w-24 overflow-hidden rounded-xl bg-black/40" data-testid="room-local" />
        <div className="absolute inset-0 flex items-center justify-center px-6 text-center" aria-live="polite">
          {state === 'joining' ? <p data-testid="room-joining">Connecting…</p> : null}
          {state === 'error' ? (
            <p role="alert" data-testid="room-error" className="max-w-sm rounded-xl bg-white/10 p-4">
              {problem}
            </p>
          ) : null}
          {state === 'live' && !connected ? (
            <p data-testid="room-not-connected" className="max-w-sm rounded-xl bg-white/10 p-4">
              Video is not connected yet on this server, so no picture or sound is sent. Calls will work as soon as the video service is switched on.
            </p>
          ) : null}
          {state === 'live' && connected && audioOnly ? (
            <p data-testid="room-audio-only" className="rounded-xl bg-white/10 px-3 py-1 text-sm">
              Audio only
            </p>
          ) : null}
        </div>
      </div>
      <footer className="flex items-center justify-center gap-3 px-4 py-4">
        <Button type="button" variant="outline" size="sm" data-testid="room-mic" aria-pressed={!micOn} className="gap-1.5 text-brand-charcoal" onClick={() => void toggleMic()} disabled={!room.canPublish}>
          {micOn ? <Mic className="h-4 w-4" aria-hidden="true" /> : <MicOff className="h-4 w-4" aria-hidden="true" />}
          {micOn ? 'Mute' : 'Unmute'}
        </Button>
        {video ? (
          <Button type="button" variant="outline" size="sm" data-testid="room-camera" aria-pressed={!camOn} className="gap-1.5 text-brand-charcoal" onClick={() => void toggleCamera()} disabled={!room.canPublish || audioOnly}>
            {camOn ? <Video className="h-4 w-4" aria-hidden="true" /> : <VideoOff className="h-4 w-4" aria-hidden="true" />}
            {camOn ? 'Camera off' : 'Camera on'}
          </Button>
        ) : null}
        {onReport ? (
          <Button type="button" variant="outline" size="sm" data-testid="room-report" className="gap-1.5 text-brand-charcoal" onClick={onReport}>
            <Flag className="h-4 w-4" aria-hidden="true" />
            Report
          </Button>
        ) : null}
        <Button type="button" size="sm" data-testid="room-end" className="gap-1.5 bg-red-600 text-white hover:bg-red-700" onClick={onLeave}>
          <PhoneOff className="h-4 w-4" aria-hidden="true" />
          Leave
        </Button>
      </footer>
    </div>
  );
}
