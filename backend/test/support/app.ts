import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { OTP_SENDER, OtpPurpose, OtpSender } from '../../src/otp/otp-sender';
import { PUSH_TRANSPORT } from '../../src/push/push.types';
import type {
  PushMessage,
  PushResult,
  PushTransport,
} from '../../src/push/push.types';
import { localDate } from '../../src/circles/domain/schedule';
import { ageOn, nicBirthDate } from '../../src/common/normalize/nic';

/** Today's age of whoever holds `nic`; registration rejects any other age. */
export function ageForNic(nic: string): number {
  return ageOn(nicBirthDate(nic.toUpperCase())!, localDate(new Date()));
}

const baseUrls = new WeakMap<INestApplication, string>();

/**
 * Starts `app` on an IPv4 loopback port, once. Letting supertest call
 * `listen(0)` per request binds `::` and dials 127.0.0.1, and on macOS
 * another process can own that port number on the other address family,
 * so requests reached the wrong server and suites failed at random.
 */
export async function listenOnLoopback(app: INestApplication): Promise<string> {
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();
  baseUrls.set(app, url);
  return url;
}

/** A supertest agent aimed at the URL `listenOnLoopback` bound for `app`. */
export function api(app: INestApplication) {
  const url = baseUrls.get(app);
  if (!url) throw new Error('call listenOnLoopback(app) first');
  return request(url);
}

export class RecordingSender implements OtpSender {
  sent: { purpose: OtpPurpose; target: string; code: string }[] = [];
  send(m: { purpose: OtpPurpose; target: string; code: string }) {
    this.sent.push(m);
    return Promise.resolve();
  }
  last(purpose: OtpPurpose): string {
    const m = [...this.sent].reverse().find((s) => s.purpose === purpose);
    if (!m) throw new Error(`no ${purpose} otp sent`);
    return m.code;
  }
}

/** Records pushes instead of calling FCM; `dead` tokens report as invalid. */
export class RecordingPush implements PushTransport {
  sent: PushMessage[] = [];
  dead = new Set<string>();
  send(m: PushMessage): Promise<PushResult> {
    if (this.dead.has(m.token)) return Promise.resolve('invalid');
    this.sent.push(m);
    return Promise.resolve('sent');
  }
}

export async function createTestApp(push = new RecordingPush()) {
  const sender = new RecordingSender();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PUSH_TRANSPORT)
    .useValue(push)
    .overrideProvider(OTP_SENDER)
    .useValue(sender)
    .compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>();
  configureApp(app);
  await listenOnLoopback(app);
  return { app, sender, push };
}

export interface TestUser {
  id: string;
  token: string;
  auth: { Authorization: string };
}

/** Verifies `phone` by OTP and returns the phone verification token. */
export async function verifyPhone(
  app: INestApplication<App>,
  sender: RecordingSender,
  phone: string,
): Promise<string> {
  await api(app).post('/auth/otp/request').send({ phone }).expect(200);
  const res = await api(app)
    .post('/auth/otp/verify')
    .send({ phone, code: sender.last('phone_register') })
    .expect(200);
  return (res.body as { phoneVerificationToken: string })
    .phoneVerificationToken;
}

export async function registerUser(
  app: INestApplication<App>,
  sender: RecordingSender,
  n: number,
  fullName: string,
): Promise<TestUser> {
  const suffix = String(n).padStart(2, '0');
  const phone = `07711000${suffix}`;
  const token = await verifyPhone(app, sender, phone);
  const res = await api(app)
    .post('/auth/register')
    .send({
      fullName,
      age: ageForNic(`9012300${suffix}V`),
      nic: `9012300${suffix}V`,
      phone,
      email: `user${suffix}@social.e2e.test`,
      password: 'Passw0rdTest',
      phoneVerificationToken: token,
    })
    .expect(201);
  const body = res.body as { accessToken: string; user: { id: string } };
  return {
    id: body.user.id,
    token: body.accessToken,
    auth: { Authorization: `Bearer ${body.accessToken}` },
  };
}

/**
 * Every listed member signs the circle's current agreement, as the app
 * does before a circle can start (CF-CE-09).
 */
export async function signAgreement(
  app: INestApplication<App>,
  circleId: string,
  members: { Authorization: string }[],
): Promise<void> {
  for (const auth of members) {
    const detail = await api(app)
      .get(`/circles/${circleId}`)
      .set(auth)
      .expect(200);
    const { termsHash } = (detail.body as { agreement: { termsHash: string } })
      .agreement;
    await api(app)
      .post(`/circles/${circleId}/agreement`)
      .set(auth)
      .send({ termsHash })
      .expect(200);
  }
}
