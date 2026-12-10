import type { RoomToken } from '../types';

export interface RoomHandle {
  /** False for the dev provider: nothing is connected, the UI says so instead of pretending. */
  connected: boolean;
  /** True when the camera could not be opened and the call carries audio only. */
  audioOnly: boolean;
  setMic(on: boolean): Promise<void>;
  setCamera(on: boolean): Promise<void>;
  renew(token: string): Promise<void>;
  leave(): Promise<void>;
}

export type RoomErrorKind = 'permission' | 'network' | 'unknown';

export class RoomError extends Error {
  constructor(readonly kind: RoomErrorKind) {
    super(kind);
  }
}

/** When a token should be renewed: a minute before it expires (never sooner than 30 s from now). */
export function renewDelayMs(expiresAt: string, now = Date.now()): number {
  return Math.max(30_000, Date.parse(expiresAt) - now - 60_000);
}

function classify(error: unknown): RoomErrorKind {
  const name = `${(error as { name?: string })?.name ?? ''} ${(error as { code?: string })?.code ?? ''}`;
  if (/NotAllowed|PERMISSION|Permission|DENIED/i.test(name)) return 'permission';
  if (/NETWORK|Network|TIMEOUT|DISCONNECT/i.test(name)) return 'network';
  return 'unknown';
}

/**
 * Joins a room. The Agora SDK (large) is only loaded for a real Agora token, so the main bundle never carries it.
 * Nothing is recorded; falls back to audio-only when the camera is unavailable.
 */
export async function joinRoom(room: RoomToken, options: { video: boolean; remoteContainer: HTMLElement | null; localContainer: HTMLElement | null }): Promise<RoomHandle> {
  if (room.provider !== 'agora') {
    return { connected: false, audioOnly: !options.video, setMic: async () => {}, setCamera: async () => {}, renew: async () => {}, leave: async () => {} };
  }
  try {
    const { default: AgoraRTC } = await import('agora-rtc-sdk-ng');
    const client = AgoraRTC.createClient({ mode: 'rtc', codec: 'vp8' });
    client.on('user-published', async (user, mediaType) => {
      await client.subscribe(user, mediaType);
      if (mediaType === 'video' && options.remoteContainer) user.videoTrack?.play(options.remoteContainer);
      if (mediaType === 'audio') user.audioTrack?.play();
    });
    await client.join(room.appId, room.channel, room.token, room.uid);

    let mic: Awaited<ReturnType<typeof AgoraRTC.createMicrophoneAudioTrack>> | null = null;
    let cam: Awaited<ReturnType<typeof AgoraRTC.createCameraVideoTrack>> | null = null;
    let audioOnly = !options.video;
    if (room.canPublish) {
      mic = await AgoraRTC.createMicrophoneAudioTrack();
      if (options.video) {
        try {
          cam = await AgoraRTC.createCameraVideoTrack();
          if (options.localContainer) cam.play(options.localContainer);
        } catch {
          audioOnly = true;
        }
      }
      await client.publish([mic, ...(cam ? [cam] : [])]);
    }
    return {
      connected: true,
      audioOnly,
      async setMic(on) {
        await mic?.setEnabled(on);
      },
      async setCamera(on) {
        await cam?.setEnabled(on);
      },
      async renew(token) {
        await client.renewToken(token);
      },
      async leave() {
        mic?.close();
        cam?.close();
        await client.leave();
      },
    };
  } catch (error) {
    throw new RoomError(classify(error));
  }
}
