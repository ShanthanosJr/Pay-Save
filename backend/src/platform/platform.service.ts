import { Inject, Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { createHash } from 'node:crypto';
import { Pool } from 'pg';
import { CryptoService } from '../common/crypto/crypto.service';
import { AppException } from '../common/errors/app.exception';
import { APP_CONFIG } from '../config/app-config';
import type { AppConfig } from '../config/app-config';
import { PG_POOL } from '../database/database.module';
import { cleanProps, isKnownEvent } from './analytics';
import { compareVersions } from './semver';

export const PLATFORMS = ['android', 'ios', 'web'] as const;
export type Platform = (typeof PLATFORMS)[number];

export const SUPPORT_CATEGORIES = [
  'payment',
  'circle',
  'account',
  'safety',
  'app_problem',
  'other',
] as const;
export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number];

type Versions = Partial<Record<Platform, string>>;

export interface StatusBanner {
  level: 'info' | 'warning';
  en: string;
  si?: string;
  ta?: string;
}

export interface AppConfigView {
  platform: Platform;
  minSupportedVersion: string;
  latestVersion: string;
  /** The installed app is too old to use safely: block until it updates. */
  updateRequired: boolean;
  updateAvailable: boolean;
  /** Where "Update now" goes; null hides the button. */
  storeUrl: string | null;
  statusBanner: StatusBanner | null;
  support: { email: string | null; whatsapp: string | null };
  /** Flags switched on for everyone. Per-person rollouts come from /app/flags. */
  flags: Record<string, boolean>;
}

export interface SupportTicket {
  id: string;
  reference: string;
  category: SupportCategory;
  message: string;
  status: 'open' | 'answered' | 'closed';
  reply: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Same person, same flag → same answer, without storing anything. */
export function inRollout(
  key: string,
  userId: string,
  percent: number,
): boolean {
  if (percent >= 100) return true;
  if (percent <= 0) return false;
  const h = createHash('sha256').update(`${key}:${userId}`).digest();
  return h.readUInt32BE(0) % 100 < percent;
}

@Injectable()
export class PlatformService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly crypto: CryptoService,
  ) {}

  private async settings(): Promise<Record<string, unknown>> {
    const { rows } = await this.pool.query<{ key: string; value: unknown }>(
      'SELECT key, value FROM app_settings',
    );
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  }

  async config(
    platform: Platform,
    version: string | undefined,
  ): Promise<AppConfigView> {
    const s = await this.settings();
    const min =
      (s.min_supported_version as Versions | undefined)?.[platform] ?? '0.0.0';
    const latest =
      (s.latest_version as Versions | undefined)?.[platform] ?? min;
    const v = version ?? latest;
    const { rows } = await this.pool.query<{ key: string }>(
      'SELECT key FROM feature_flags WHERE enabled AND rollout_percent = 100',
    );
    return {
      platform,
      minSupportedVersion: min,
      latestVersion: latest,
      updateRequired: compareVersions(v, min) < 0,
      updateAvailable: compareVersions(v, latest) < 0,
      storeUrl:
        (s.store_urls as Record<string, string | null> | undefined)?.[
          platform
        ] ?? null,
      statusBanner: (s.status_banner as StatusBanner | null) ?? null,
      support: {
        email: this.cfg.support.email || null,
        whatsapp: this.cfg.support.whatsapp || null,
      },
      flags: Object.fromEntries(rows.map((r) => [r.key, true])),
    };
  }

  async flagsFor(userId: string): Promise<Record<string, boolean>> {
    const { rows } = await this.pool.query<{
      key: string;
      enabled: boolean;
      rollout_percent: number;
    }>('SELECT key, enabled, rollout_percent FROM feature_flags');
    return Object.fromEntries(
      rows.map((r) => [
        r.key,
        r.enabled && inRollout(r.key, userId, r.rollout_percent),
      ]),
    );
  }

  // ---------- support ----------

  async createTicket(
    userId: string,
    t: {
      category: SupportCategory;
      message: string;
      circleId?: string;
      platform?: Platform;
      appVersion?: string;
    },
  ): Promise<SupportTicket> {
    const { rows: open } = await this.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM support_tickets WHERE user_id = $1 AND status = 'open'`,
      [userId],
    );
    if (open[0].n >= 5)
      throw new AppException(
        429,
        'TOO_MANY_OPEN_TICKETS',
        'You have several open requests. We will answer those first',
      );
    if (t.circleId) {
      const { rowCount } = await this.pool.query(
        'SELECT 1 FROM circle_members WHERE circle_id = $1 AND user_id = $2',
        [t.circleId, userId],
      );
      if (!rowCount)
        throw new AppException(404, 'CIRCLE_NOT_FOUND', 'Circle not found');
    }
    const { rows } = await this.pool.query<TicketRow>(
      `INSERT INTO support_tickets (reference, user_id, category, message, circle_id, platform, app_version)
       VALUES ('SR-' || nextval('support_ticket_seq'), $1, $2, $3, $4, $5, $6)
       RETURNING ${TICKET_COLUMNS}`,
      [
        userId,
        t.category,
        t.message,
        t.circleId ?? null,
        t.platform ?? null,
        t.appVersion ?? null,
      ],
    );
    return toTicket(rows[0]);
  }

  async myTickets(userId: string): Promise<{ tickets: SupportTicket[] }> {
    const { rows } = await this.pool.query<TicketRow>(
      `SELECT ${TICKET_COLUMNS} FROM support_tickets WHERE user_id = $1
       ORDER BY created_at DESC LIMIT 50`,
      [userId],
    );
    return { tickets: rows.map(toTicket) };
  }

  // ---------- analytics ----------

  /**
   * Stores known events under a keyed hash of the person, never their id.
   * Returns how many were kept.
   */
  async track(
    userId: string | null,
    b: {
      sessionId: string;
      platform: Platform;
      appVersion?: string;
      events: { name: string; at?: string; props?: unknown }[];
    },
  ): Promise<{ accepted: number }> {
    const actor = this.crypto.lookupHash(
      userId ? `analytics:${userId}` : `analytics-anon:${b.sessionId}`,
    );
    const now = Date.now();
    const kept = b.events
      .filter((e) => isKnownEvent(e.name))
      .map((e) => {
        const at = e.at ? Date.parse(e.at) : now;
        // a phone with a wrong clock must not write the future or ancient history
        const ok =
          Number.isFinite(at) &&
          at <= now + 300_000 &&
          at >= now - 7 * 86_400_000;
        return {
          name: e.name,
          at: new Date(ok ? at : now).toISOString(),
          props: JSON.stringify(cleanProps(e.props)),
        };
      });
    if (kept.length > 0)
      await this.pool.query(
        `INSERT INTO analytics_events (name, actor, session_id, platform, app_version, props, occurred_at)
         SELECT n, $2, $3, $4, $5, p, a
         FROM unnest($1::text[], $6::jsonb[], $7::timestamptz[]) AS x(n, p, a)`,
        [
          kept.map((e) => e.name),
          actor,
          b.sessionId,
          b.platform,
          b.appVersion ?? null,
          kept.map((e) => e.props),
          kept.map((e) => e.at),
        ],
      );
    return { accepted: kept.length };
  }

  /** 13 months is enough to compare a season with last year's. */
  @Cron('41 3 * * *')
  async pruneAnalytics(): Promise<void> {
    await this.pool.query(
      `DELETE FROM analytics_events WHERE received_at < now() - interval '13 months'`,
    );
  }
}

interface TicketRow {
  id: string;
  reference: string;
  category: SupportCategory;
  message: string;
  status: SupportTicket['status'];
  reply: string | null;
  created_at: Date;
  updated_at: Date;
}

const TICKET_COLUMNS =
  'id, reference, category, message, status, reply, created_at, updated_at';

const toTicket = (r: TicketRow): SupportTicket => ({
  id: r.id,
  reference: r.reference,
  category: r.category,
  message: r.message,
  status: r.status,
  reply: r.reply,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});
