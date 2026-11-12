import { Logger } from '@nestjs/common';
import { createSign } from 'node:crypto';
import type { PushConfig } from '../config/app-config';
import { PushMessage, PushResult, PushTransport } from './push.types';

const TIMEOUT_MS = 10_000;
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

const b64url = (v: string | Buffer) =>
  Buffer.from(v)
    .toString('base64')
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

/** Development: logs instead of sending (never the body, which may be private). */
export class ConsolePushTransport implements PushTransport {
  private readonly logger = new Logger('Push');

  send(m: PushMessage): Promise<PushResult> {
    this.logger.log(`[push] …${m.token.slice(-6)} ${m.data.kind ?? ''}`);
    return Promise.resolve('sent');
  }
}

/**
 * Firebase Cloud Messaging HTTP v1. Android goes direct; iOS goes through
 * FCM to APNs. A service-account JWT is exchanged for an hour-long token.
 */
export class FcmPushTransport implements PushTransport {
  private accessToken: { value: string; expiresAt: number } | null = null;

  constructor(
    private readonly cfg: PushConfig,
    private readonly now: () => number = Date.now,
  ) {}

  /** RS256-signed assertion for Google's OAuth token endpoint. */
  assertion(): string {
    const iat = Math.floor(this.now() / 1000);
    const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64url(
      JSON.stringify({
        iss: this.cfg.fcmClientEmail,
        scope: SCOPE,
        aud: TOKEN_URL,
        iat,
        exp: iat + 3600,
      }),
    );
    const signer = createSign('RSA-SHA256');
    signer.update(`${header}.${claims}`);
    return `${header}.${claims}.${b64url(signer.sign(this.cfg.fcmPrivateKey))}`;
  }

  private async token(): Promise<string> {
    if (this.accessToken && this.accessToken.expiresAt > this.now() + 60_000)
      return this.accessToken.value;
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: this.assertion(),
      }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = JSON.parse(await res.text()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (res.status !== 200 || !body.access_token)
      throw new Error(`fcm auth failed: ${res.status}`);
    this.accessToken = {
      value: body.access_token,
      expiresAt: this.now() + (body.expires_in ?? 3600) * 1000,
    };
    return body.access_token;
  }

  async send(m: PushMessage): Promise<PushResult> {
    let res: { status: number; text: () => Promise<string> };
    try {
      res = await fetch(
        `https://fcm.googleapis.com/v1/projects/${this.cfg.fcmProjectId}/messages:send`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${await this.token()}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            message: {
              token: m.token,
              notification: { title: m.title, body: m.body },
              data: m.data,
              android: { priority: 'HIGH' },
              apns: { payload: { aps: { sound: 'default' } } },
            },
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        },
      );
    } catch {
      return 'retry';
    }
    if (res.status === 200) return 'sent';
    if (res.status === 401) this.accessToken = null;
    const text = await res.text();
    // https://firebase.google.com/docs/cloud-messaging/send-message#rest
    if (
      res.status === 404 ||
      (res.status === 400 && /UNREGISTERED|registration token/i.test(text))
    )
      return 'invalid';
    return 'retry';
  }
}

export function createPushTransport(cfg: PushConfig): PushTransport {
  return cfg.provider === 'fcm'
    ? new FcmPushTransport(cfg)
    : new ConsolePushTransport();
}
