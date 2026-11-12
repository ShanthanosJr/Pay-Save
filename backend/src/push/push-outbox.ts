import type { Db } from '../database/transaction';

export interface PushItem {
  userId: string;
  kind: string;
  circleId?: string | null;
  payload?: Record<string, unknown>;
}

/**
 * Queues push notifications inside the caller's transaction: if the action
 * rolls back, nothing is pushed. `PushService` sends committed rows.
 */
export async function enqueuePush(db: Db, items: PushItem[]): Promise<void> {
  if (items.length === 0) return;
  await db.query(
    `INSERT INTO push_outbox (user_id, kind, circle_id, payload)
     SELECT * FROM unnest($1::uuid[], $2::text[], $3::uuid[], $4::jsonb[])`,
    [
      items.map((i) => i.userId),
      items.map((i) => i.kind),
      items.map((i) => i.circleId ?? null),
      items.map((i) => JSON.stringify(i.payload ?? {})),
    ],
  );
}
