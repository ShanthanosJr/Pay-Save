import { createVerify, generateKeyPairSync } from 'node:crypto';
import { FcmPushTransport } from './push.transports';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const cfg = {
  provider: 'fcm' as const,
  fcmProjectId: 'pay-and-save-test',
  fcmClientEmail: 'push@pay-and-save-test.iam.gserviceaccount.com',
  fcmPrivateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
};
const message = {
  token: 'device-token-123',
  title: 'Payment verified',
  body: 'PS-1003 · cycle 1',
  data: { kind: 'payment_verified', circleId: 'c1' },
};

describe('FCM push transport', () => {
  const fetchMock = jest.fn();
  const realFetch = global.fetch;
  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });
  const respond = (...replies: [number, unknown][]) => {
    for (const [status, body] of replies)
      fetchMock.mockResolvedValueOnce({
        status,
        text: () => Promise.resolve(JSON.stringify(body)),
      });
  };

  it('signs a valid RS256 assertion for the messaging scope', () => {
    const jwt = new FcmPushTransport(cfg, () => 1_800_000_000_000).assertion();
    const [h, c, sig] = jwt.split('.');
    const claims = JSON.parse(Buffer.from(c, 'base64url').toString()) as Record<
      string,
      unknown
    >;
    expect(claims).toMatchObject({
      iss: cfg.fcmClientEmail,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: 1_800_000_000,
      exp: 1_800_003_600,
    });
    const v = createVerify('RSA-SHA256');
    v.update(`${h}.${c}`);
    expect(v.verify(publicKey, Buffer.from(sig, 'base64url'))).toBe(true);
  });

  it('gets a token once, then sends with notification and data', async () => {
    respond(
      [200, { access_token: 'ya29.t', expires_in: 3600 }],
      [200, {}],
      [200, {}],
    );
    const t = new FcmPushTransport(cfg);
    expect(await t.send(message)).toBe('sent');
    expect(await t.send(message)).toBe('sent');
    expect(fetchMock).toHaveBeenCalledTimes(3); // token reused
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe(
      'https://fcm.googleapis.com/v1/projects/pay-and-save-test/messages:send',
    );
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer ya29.t',
    );
    expect(JSON.parse(init.body as string)).toMatchObject({
      message: {
        token: 'device-token-123',
        notification: { title: 'Payment verified', body: 'PS-1003 · cycle 1' },
        data: { kind: 'payment_verified', circleId: 'c1' },
      },
    });
  });

  it('reports dead tokens and retries temporary failures', async () => {
    respond(
      [200, { access_token: 'ya29.t', expires_in: 3600 }],
      [
        404,
        {
          error: {
            status: 'NOT_FOUND',
            details: [{ errorCode: 'UNREGISTERED' }],
          },
        },
      ],
      [
        400,
        {
          error: {
            message:
              'The registration token is not a valid FCM registration token',
          },
        },
      ],
      [503, { error: { status: 'UNAVAILABLE' } }],
    );
    const t = new FcmPushTransport(cfg);
    expect(await t.send(message)).toBe('invalid');
    expect(await t.send(message)).toBe('invalid');
    expect(await t.send(message)).toBe('retry');
    fetchMock.mockRejectedValueOnce(new Error('network down'));
    expect(await t.send(message)).toBe('retry');
  });
});
