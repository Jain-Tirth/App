import { createHmac } from 'node:crypto';
import { RtcRole, RtcTokenBuilder } from 'agora-token';
import { env } from '../config/env';

export interface RoomToken {
  provider: 'agora' | 'dev';
  /** The Agora App ID the browser SDK needs. Empty for the dev provider, which carries no real media. */
  appId: string;
  channel: string;
  /** Numeric Agora uid for this member in this room. */
  uid: number;
  token: string;
  expiresAt: string;
  /** False for a listen-only token (a muted event participant). */
  canPublish: boolean;
}

export interface VideoProvider {
  issue(input: { channel: string; uid: number; canPublish: boolean; ttlSeconds: number; now: Date }): RoomToken;
}

/** A stable positive 31-bit uid for a member in a room, so the same member always has the same uid. */
export function uidFor(userId: string, channel: string): number {
  const digest = createHmac('sha256', channel).update(userId).digest();
  return (digest.readUInt32BE(0) & 0x7fffffff) || 1;
}

/**
 * Real Agora tokens (spec/06 section 8: short-lived, scoped to one room). Needs AGORA_APP_ID and
 * AGORA_APP_CERTIFICATE; the certificate never leaves the server.
 */
export class AgoraVideoProvider implements VideoProvider {
  constructor(private readonly appId: string, private readonly certificate: string) {}

  issue({ channel, uid, canPublish, ttlSeconds, now }: Parameters<VideoProvider['issue']>[0]): RoomToken {
    const expireAt = Math.floor(now.getTime() / 1000) + ttlSeconds;
    const token = RtcTokenBuilder.buildTokenWithUid(
      this.appId,
      this.certificate,
      channel,
      uid,
      canPublish ? RtcRole.PUBLISHER : RtcRole.SUBSCRIBER,
      expireAt,
      expireAt,
    );
    return { provider: 'agora', appId: this.appId, channel, uid, token, expiresAt: new Date(expireAt * 1000).toISOString(), canPublish };
  }
}

/**
 * Used until Agora credentials exist. The token is signed so the API and tests behave exactly as with Agora,
 * but it connects to nothing: the web app shows "video not connected yet" instead of opening a call.
 */
export class DevVideoProvider implements VideoProvider {
  constructor(private readonly secret: string | Buffer) {}

  issue({ channel, uid, canPublish, ttlSeconds, now }: Parameters<VideoProvider['issue']>[0]): RoomToken {
    const expireAt = Math.floor(now.getTime() / 1000) + ttlSeconds;
    const body = `${channel}.${uid}.${canPublish ? 'p' : 's'}.${expireAt}`;
    const signature = createHmac('sha256', this.secret).update(body).digest('base64url');
    return { provider: 'dev', appId: '', channel, uid, token: `dev.${body}.${signature}`, expiresAt: new Date(expireAt * 1000).toISOString(), canPublish };
  }
}

export const VIDEO_PROVIDER = Symbol('VIDEO_PROVIDER');

export function createVideoProvider(): VideoProvider {
  const video = env.video;
  if (video.provider === 'agora') return new AgoraVideoProvider(video.appId, video.appCertificate);
  return new DevVideoProvider(env.kycEncryptionKey);
}
