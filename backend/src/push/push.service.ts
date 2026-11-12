import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, Interval } from '@nestjs/schedule';
import { Pool } from 'pg';
import { AppException } from '../common/errors/app.exception';
import { PG_POOL } from '../database/database.module';
import { withTransaction } from '../database/transaction';
import type { Language } from '../users/users.repository';
import { pushData, pushText } from './push-templates';
import { PUSH_TRANSPORT } from './push.types';
import type { PushTransport } from './push.types';

export const PUSH_PLATFORMS = ['android', 'ios', 'web'] as const;
export type PushPlatform = (typeof PUSH_PLATFORMS)[number];

/** Give up on one notification after this many temporary failures. */
export const MAX_PUSH_ATTEMPTS = 5;
/** A push older than this is no longer news; it stays in the inbox only. */
const STALE_AFTER = '6 hours';
const BATCH = 50;

interface OutboxRow {
  id: string;
  user_id: string;
  kind: string;
  circle_id: string | null;
  circle_name: string | null;
  payload: Record<string, unknown>;
  attempts: number;
  language: Language;
  tokens: string[] | null;
}

@Injectable()
export class PushService {
  private readonly logger = new Logger('Push');
  private draining = false;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(PUSH_TRANSPORT) private readonly transport: PushTransport,
  ) {}

  /** Called by the app after sign-in and whenever FCM rotates the token. */
  async register(
    userId: string,
    d: { token: string; platform: PushPlatform; appVersion?: string },
  ): Promise<void> {
    // a token moves with the phone: the latest signed-in person owns it
    await this.pool.query(
      `INSERT INTO push_devices (token, user_id, platform, app_version)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (token) DO UPDATE
         SET user_id = EXCLUDED.user_id, platform = EXCLUDED.platform,
             app_version = EXCLUDED.app_version, last_seen_at = now(), disabled_at = NULL`,
      [d.token, userId, d.platform, d.appVersion ?? null],
    );
  }

  /** Sign-out on that phone. Only the owner can switch their token off. */
  async unregister(userId: string, token: string): Promise<void> {
    const { rowCount } = await this.pool.query(
      `UPDATE push_devices SET disabled_at = now() WHERE token = $1 AND user_id = $2`,
      [token, userId],
    );
    if (!rowCount)
      throw new AppException(404, 'DEVICE_NOT_FOUND', 'Device not found');
  }

  /** True when one of the person's phones was seen in the last 30 days. */
  async reachable(userId: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `SELECT 1 FROM push_devices
       WHERE user_id = $1 AND disabled_at IS NULL AND last_seen_at > now() - interval '30 days'
       LIMIT 1`,
      [userId],
    );
    return (rowCount ?? 0) > 0;
  }

  @Interval(5_000)
  async tick(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      await this.drain();
    } catch (err) {
      this.logger.error((err as Error).message);
    } finally {
      this.draining = false;
    }
  }

  /**
   * Sends one batch of committed pushes. Rows are locked with SKIP LOCKED,
   * so several API instances can drain the same outbox without doubles.
   * Returns how many rows were settled.
   */
  async drain(): Promise<number> {
    return withTransaction(this.pool, async (tx) => {
      await tx.query(
        `UPDATE push_outbox SET state = 'skipped'
         WHERE state = 'pending' AND created_at < now() - interval '${STALE_AFTER}'`,
      );
      const { rows } = await tx.query<OutboxRow>(
        `WITH batch AS (
           SELECT id FROM push_outbox WHERE state = 'pending'
           ORDER BY id LIMIT ${BATCH} FOR UPDATE SKIP LOCKED
         )
         SELECT o.id, o.user_id, o.kind, o.circle_id, c.name AS circle_name, o.payload,
                o.attempts, u.language,
                (SELECT array_agg(d.token) FROM push_devices d
                 WHERE d.user_id = o.user_id AND d.disabled_at IS NULL) AS tokens
         FROM batch JOIN push_outbox o ON o.id = batch.id
         JOIN users u ON u.id = o.user_id
         LEFT JOIN circles c ON c.id = o.circle_id
         ORDER BY o.id`,
      );
      for (const r of rows) {
        const tokens = r.tokens ?? [];
        if (tokens.length === 0) {
          await tx.query(
            `UPDATE push_outbox SET state = 'skipped' WHERE id = $1`,
            [r.id],
          );
          continue;
        }
        const ctx = { kind: r.kind, circle: r.circle_name, payload: r.payload };
        const { title, body } = pushText(r.language, ctx);
        const data = pushData(Number(r.id), { ...ctx, circleId: r.circle_id });
        let sent = false;
        let retry = false;
        for (const token of tokens) {
          const result = await this.transport.send({
            token,
            title,
            body,
            data,
          });
          if (result === 'sent') sent = true;
          else if (result === 'retry') retry = true;
          else
            await tx.query(
              `UPDATE push_devices SET disabled_at = now() WHERE token = $1`,
              [token],
            );
        }
        const state = sent
          ? 'sent'
          : retry && r.attempts + 1 < MAX_PUSH_ATTEMPTS
            ? 'pending'
            : retry
              ? 'failed'
              : 'skipped';
        await tx.query(
          `UPDATE push_outbox SET state = $2, attempts = attempts + 1,
                  sent_at = CASE WHEN $2 = 'sent' THEN now() ELSE sent_at END
           WHERE id = $1`,
          [r.id, state],
        );
      }
      return rows.length;
    });
  }

  /** Keeps the outbox small: settled rows go after 30 days. */
  @Cron('17 3 * * *')
  async prune(): Promise<void> {
    await this.pool.query(
      `DELETE FROM push_outbox WHERE state <> 'pending' AND created_at < now() - interval '30 days'`,
    );
  }
}
