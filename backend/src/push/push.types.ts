export const PUSH_TRANSPORT = Symbol('PUSH_TRANSPORT');

export interface PushMessage {
  /** FCM registration token of one app install. */
  token: string;
  title: string;
  body: string;
  /** String values only (FCM rule); used by the app to open the right screen. */
  data: Record<string, string>;
}

/**
 * sent: delivered to FCM. invalid: the token is dead, stop using it.
 * retry: a temporary failure (network, quota, FCM 5xx).
 */
export type PushResult = 'sent' | 'invalid' | 'retry';

export interface PushTransport {
  send(message: PushMessage): Promise<PushResult>;
}
