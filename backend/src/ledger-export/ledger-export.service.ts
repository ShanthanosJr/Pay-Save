import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import * as Sentry from '@sentry/node';
import { Pool } from 'pg';
import { CIRCLE_TIME_ZONE, localDate } from '../circles/domain/schedule';
import { CLOCK } from '../common/clock/clock';
import type { Clock } from '../common/clock/clock';
import { PG_POOL } from '../database/database.module';
import { LEDGER_EXPORT_STORE } from './ledger-export.store';
import type { LedgerExportStore } from './ledger-export.store';

const gzipAsync = promisify(gzip);

export const EXPORT_FORMAT = 'payandsave-ledger-export/1';
/** A run catches up at most this many missed days; the next night continues. */
const MAX_DAYS_PER_RUN = 31;
/** A 'running' claim older than this belongs to a container that died. */
const STALE_CLAIM = '1 hour';

export interface ExportResult {
  day: string;
  entryCount: number;
  circleCount: number;
  brokenCircles: { circleId: string; seq: number }[];
  entriesKey: string;
  manifestKey: string;
  entriesSha256: string;
}

interface EntryRow {
  id: string;
  seq: string;
  circle_id: string;
  cycle_id: string | null;
  subject_user_id: string | null;
  actor_user_id: string;
  entry_type: string;
  amount_minor: string | null;
  method: string | null;
  method_provider: string | null;
  receipt_reference: string | null;
  reference: string;
  target_entry_id: string | null;
  note: string | null;
  payload_text: string;
  client_entry_id: string;
  device_created_at: Date | null;
  created_at_text: string;
  prev_hash: string;
  hash: string;
}

/** Calendar day before `day` (YYYY-MM-DD). */
export function previousDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Copies each Sri Lanka day of the ledger to the write-once bucket and
 * re-walks every circle's hash chain (CNFR-02, CNFR-03). Reads only: the
 * ledger itself is never touched.
 *
 * Files per day, under ledger/YYYY/MM/DD/:
 *  - entries.jsonl.gz: one entry per line with every hashed field in the
 *    exact form the hash uses (payload as stored text, created_at in UTC
 *    with microseconds), so anyone can recompute the chain from the file.
 *    People appear only as ids; no names, phones or NICs.
 *  - manifest.json: counts, the entries file's SHA-256, each circle's chain
 *    head at the end of the day, and the re-walk result. Written last.
 */
@Injectable()
export class LedgerExportService {
  private readonly logger = new Logger('LedgerExport');

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(LEDGER_EXPORT_STORE) private readonly store: LedgerExportStore,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** 03:20 in Sri Lanka (UTC+5:30), after the 02:00 database backup. */
  @Cron('50 21 * * *')
  async nightly(): Promise<void> {
    await this.runPending();
  }

  /** Exports every finished day not yet exported, oldest first. */
  async runPending(): Promise<ExportResult[]> {
    const yesterday = previousDay(localDate(this.clock.now()));
    const { rows } = await this.pool.query<{ day: string }>(
      `SELECT d::date::text AS day
       FROM generate_series(
              LEAST($1::date, COALESCE(
                (SELECT min((created_at AT TIME ZONE $2)::date) FROM ledger_entries), $1::date)),
              $1::date, interval '1 day') AS d
       WHERE NOT EXISTS (SELECT 1 FROM ledger_exports x WHERE x.day = d::date AND x.state = 'done')
       ORDER BY 1
       LIMIT $3`,
      [yesterday, CIRCLE_TIME_ZONE, MAX_DAYS_PER_RUN],
    );
    const results: ExportResult[] = [];
    for (const { day } of rows) {
      const r = await this.exportDay(day);
      if (r) results.push(r);
    }
    return results;
  }

  /** Null when another container holds the day or it is already done. */
  async exportDay(day: string): Promise<ExportResult | null> {
    const claim = await this.pool.query(
      `INSERT INTO ledger_exports (day, state) VALUES ($1, 'running')
       ON CONFLICT (day) DO UPDATE
         SET state = 'running', attempts = ledger_exports.attempts + 1,
             started_at = now(), finished_at = NULL, error = NULL
         WHERE ledger_exports.state = 'failed'
            OR (ledger_exports.state = 'running'
                AND ledger_exports.started_at < now() - $2::interval)
       RETURNING day`,
      [day, STALE_CLAIM],
    );
    if (!claim.rowCount) return null;

    try {
      const result = await this.build(day);
      await this.pool.query(
        `UPDATE ledger_exports
         SET state = 'done', finished_at = now(), entry_count = $2, circle_count = $3,
             location = $4, entries_sha256 = $5, broken_circles = $6::jsonb
         WHERE day = $1`,
        [
          day,
          result.entryCount,
          result.circleCount,
          this.store.location,
          result.entriesSha256,
          JSON.stringify(result.brokenCircles),
        ],
      );
      // Stable words for the CloudWatch metric filters in infra/.
      this.logger.log(
        `ledger_export_done day=${day} entries=${result.entryCount} circles=${result.circleCount} to=${this.store.location}`,
      );
      if (result.brokenCircles.length > 0) {
        const detail = result.brokenCircles
          .map((b) => `${b.circleId}@${b.seq}`)
          .join(',');
        this.logger.error(`ledger_integrity_broken day=${day} ${detail}`);
        Sentry.captureMessage(`ledger_integrity_broken: ${detail}`, 'fatal');
      }
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.pool
        .query(
          `UPDATE ledger_exports SET state = 'failed', finished_at = now(), error = left($2, 2000)
           WHERE day = $1`,
          [day, message],
        )
        .catch(() => undefined);
      this.logger.error(`ledger_export_failed day=${day} ${message}`);
      Sentry.captureException(err);
      return null;
    }
  }

  private async build(day: string): Promise<ExportResult> {
    const range = [day, CIRCLE_TIME_ZONE];
    const window = `e.created_at >= ($1::date::timestamp AT TIME ZONE $2)
                AND e.created_at <  (($1::date + 1)::timestamp AT TIME ZONE $2)`;
    const entries = await this.pool.query<EntryRow>(
      `SELECT e.id, e.seq, e.circle_id, e.cycle_id, e.subject_user_id, e.actor_user_id,
              e.entry_type::text AS entry_type, e.amount_minor, e.method::text AS method,
              e.method_provider, e.receipt_reference, e.reference, e.target_entry_id, e.note,
              e.payload::text AS payload_text, e.client_entry_id, e.device_created_at,
              to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_text,
              e.prev_hash, e.hash
       FROM ledger_entries e WHERE ${window}
       ORDER BY e.seq`,
      range,
    );
    const heads = await this.pool.query<{
      circle_id: string;
      seq: string;
      hash: string;
    }>(
      `SELECT DISTINCT ON (e.circle_id) e.circle_id, e.seq, e.hash
       FROM ledger_entries e
       WHERE e.created_at < (($1::date + 1)::timestamp AT TIME ZONE $2)
       ORDER BY e.circle_id, e.seq DESC`,
      range,
    );
    // Full re-walk of every chain, not just today's entries: an edit to an
    // old row (bypassing the triggers) must not go unnoticed.
    const walked = await this.pool.query<{
      circle_id: string;
      seq: string | null;
    }>(
      `SELECT x.circle_id, ledger_chain_break(x.circle_id) AS seq
       FROM (SELECT DISTINCT circle_id FROM ledger_entries) x
       ORDER BY x.circle_id`,
    );

    const lines = entries.rows.map((r) =>
      JSON.stringify({
        id: r.id,
        seq: Number(r.seq),
        circleId: r.circle_id,
        cycleId: r.cycle_id,
        subjectUserId: r.subject_user_id,
        actorUserId: r.actor_user_id,
        type: r.entry_type,
        // a string: minor units can exceed what JSON readers keep exact
        amountMinor: r.amount_minor,
        method: r.method,
        provider: r.method_provider,
        receiptReference: r.receipt_reference,
        reference: r.reference,
        targetEntryId: r.target_entry_id,
        note: r.note,
        payload: r.payload_text,
        clientEntryId: r.client_entry_id,
        deviceCreatedAt: r.device_created_at?.toISOString() ?? null,
        createdAt: r.created_at_text,
        prevHash: r.prev_hash,
        hash: r.hash,
      }),
    );
    const body = await gzipAsync(
      Buffer.from(lines.length ? `${lines.join('\n')}\n` : '', 'utf8'),
    );
    const sha256 = createHash('sha256').update(body).digest('hex');
    const prefix = `ledger/${day.slice(0, 4)}/${day.slice(5, 7)}/${day.slice(8, 10)}`;
    const entriesKey = `${prefix}/entries.jsonl.gz`;
    const manifestKey = `${prefix}/manifest.json`;
    const brokenCircles = walked.rows
      .filter((b) => b.seq !== null)
      .map((b) => ({ circleId: b.circle_id, seq: Number(b.seq) }));
    const circleCount = new Set(entries.rows.map((r) => r.circle_id)).size;

    const manifest = Buffer.from(
      JSON.stringify(
        {
          format: EXPORT_FORMAT,
          day,
          timeZone: CIRCLE_TIME_ZONE,
          generatedAt: this.clock.now().toISOString(),
          hashFields:
            'sha256(prevHash|id|circleId|cycleId|subjectUserId|actorUserId|type|amountMinor|method|reference|targetEntryId|createdAt|payload|provider|receiptReference), nulls skipped',
          entries: {
            key: entriesKey,
            count: entries.rows.length,
            circles: circleCount,
            sha256,
          },
          chainHeads: heads.rows.map((h) => ({
            circleId: h.circle_id,
            seq: Number(h.seq),
            hash: h.hash,
          })),
          integrity: {
            checkedCircles: walked.rows.length,
            broken: brokenCircles,
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    await this.store.put({
      key: entriesKey,
      body,
      contentType: 'application/x-ndjson',
      contentEncoding: 'gzip',
      sha256,
    });
    await this.store.put({
      key: manifestKey,
      body: manifest,
      contentType: 'application/json',
      sha256: createHash('sha256').update(manifest).digest('hex'),
    });

    return {
      day,
      entryCount: entries.rows.length,
      circleCount,
      brokenCircles,
      entriesKey,
      manifestKey,
      entriesSha256: sha256,
    };
  }
}
