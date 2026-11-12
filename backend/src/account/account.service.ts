import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { CirclesService } from '../circles/circles.service';
import { CryptoService } from '../common/crypto/crypto.service';
import { AppException } from '../common/errors/app.exception';
import { PG_POOL } from '../database/database.module';
import { withTransaction } from '../database/transaction';
import { UsersService } from '../users/users.service';

export const DELETED_NAME = 'Deleted member';

interface MembershipRow {
  circle_id: string;
  name: string;
  status: 'draft' | 'active' | 'completed' | 'cancelled';
  role: 'organizer' | 'member';
}

/**
 * Data-subject rights (PDPA No. 9 of 2022) and Google Play's in-app account
 * deletion. Deleting removes or blanks everything that identifies the
 * person; their ledger entries stay, because other members' records depend
 * on them, and point at a pseudonymous "Deleted member" (the hash chain
 * covers ids, not names, so it still verifies).
 */
@Injectable()
export class AccountService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly users: UsersService,
    private readonly circles: CirclesService,
    private readonly crypto: CryptoService,
  ) {}

  /** Everything Pay&Save holds about the person, as one JSON document. */
  async export(userId: string): Promise<Record<string, unknown>> {
    const user = await this.users.getOrThrow(userId);
    const q = async <T extends object>(sql: string): Promise<T[]> =>
      (await this.pool.query<T>(sql, [userId])).rows;
    return {
      exportedAt: new Date().toISOString(),
      about:
        'Your Pay&Save data. Ledger entries are shared records of the circles you were in.',
      profile: {
        ...this.users.toPublic(user),
        phone: this.crypto.decryptPii(user.phoneEncrypted, 'phone'),
        nic: user.nicEncrypted
          ? this.crypto.decryptPii(user.nicEncrypted, 'nic')
          : null,
        birthDate: user.birthDate,
      },
      circles: await q(
        `SELECT c.id, c.name, c.public_code, c.status, m.role, m.payout_position,
                m.joined_at, m.left_at
         FROM circle_members m JOIN circles c ON c.id = m.circle_id
         WHERE m.user_id = $1 ORDER BY m.joined_at`,
      ),
      ledgerEntries: await q(
        `SELECT e.reference, c.name AS circle, e.entry_type AS type, e.amount_minor,
                e.method, e.method_provider, e.receipt_reference, e.note, e.created_at, e.hash
         FROM ledger_entries e JOIN circles c ON c.id = e.circle_id
         WHERE e.subject_user_id = $1 OR e.actor_user_id = $1
         ORDER BY e.created_at`,
      ),
      payoutMethods: await q(
        `SELECT kind, summary, is_default, created_at, archived_at
         FROM payout_methods WHERE user_id = $1 ORDER BY created_at`,
      ),
      identityChecks: await q(
        `SELECT tier, provider, status, reasons, created_at, decided_at
         FROM kyc_checks WHERE user_id = $1 ORDER BY created_at`,
      ),
      reportsMade: await q(
        `SELECT reason, details, status, created_at
         FROM user_reports WHERE reporter_id = $1 ORDER BY created_at`,
      ),
      pals: await q(
        `SELECT u.display_name AS name, p.since
         FROM pals p JOIN users u ON u.id = CASE WHEN p.user_low = $1 THEN p.user_high ELSE p.user_low END
         WHERE p.user_low = $1 OR p.user_high = $1`,
      ),
      messagesSent: await q(
        `SELECT conversation_id, kind, body, created_at, deleted_at
         FROM messages WHERE sender_id = $1 ORDER BY created_at`,
      ),
      notifications: await q(
        `SELECT kind, payload, created_at, read_at
         FROM notifications WHERE user_id = $1 ORDER BY created_at`,
      ),
    };
  }

  async delete(userId: string, password: string): Promise<void> {
    const user = await this.users.getOrThrow(userId);
    if (
      !user.passwordHash ||
      !(await this.crypto.verifyPassword(password, user.passwordHash))
    )
      throw new AppException(403, 'WRONG_PASSWORD', 'Wrong password');

    const { rows } = await this.pool.query<MembershipRow>(
      `SELECT c.id AS circle_id, c.name, c.status, m.role
       FROM circle_members m JOIN circles c ON c.id = m.circle_id
       WHERE m.user_id = $1 AND m.left_cycle IS NULL AND c.status <> 'completed'`,
      [userId],
    );
    // A running circle depends on every member paying until the last turn.
    const blocking = rows.filter(
      (r) => r.status === 'active' || r.role === 'organizer',
    );
    if (blocking.length > 0)
      throw new AppException(
        409,
        'ACCOUNT_HAS_CIRCLES',
        'Finish or leave your circles before deleting your account',
        { circles: blocking.map((r) => ({ id: r.circle_id, name: r.name })) },
      );
    for (const r of rows)
      await this.circles.leave({
        circleId: r.circle_id,
        userId,
        role: r.role,
      });

    await withTransaction(this.pool, async (tx) => {
      const run = (sql: string) => tx.query(sql, [userId]);
      await run(
        `DELETE FROM chat_attachments WHERE message_id IN (SELECT id FROM messages WHERE sender_id = $1)`,
      );
      await run(
        `UPDATE messages SET body = '', deleted_at = COALESCE(deleted_at, now()) WHERE sender_id = $1`,
      );
      await run('DELETE FROM message_reactions WHERE user_id = $1');
      await run('DELETE FROM message_stars WHERE user_id = $1');
      await run('DELETE FROM user_avatars WHERE user_id = $1');
      await run(
        'DELETE FROM user_follows WHERE follower_id = $1 OR followee_id = $1',
      );
      await run('DELETE FROM user_blocks WHERE blocker_id = $1');
      await run(
        'DELETE FROM pal_requests WHERE from_user = $1 OR to_user = $1',
      );
      await run('DELETE FROM pals WHERE user_low = $1 OR user_high = $1');
      await run(
        `DELETE FROM circle_invitations WHERE (invitee_id = $1 OR invited_by = $1) AND status = 'pending'`,
      );
      await run('DELETE FROM payout_methods WHERE user_id = $1');
      await run('DELETE FROM notifications WHERE user_id = $1');
      await run('DELETE FROM otp_challenges WHERE user_id = $1');
      await tx.query(
        `UPDATE users SET
           display_name = $2, full_name = $2, age = NULL, birth_date = NULL,
           phone_encrypted = $3, phone_hash = 'deleted:' || id::text,
           nic_encrypted = NULL, nic_hash = NULL, email = NULL, email_verified_at = NULL,
           password_hash = NULL, refresh_token_hash = NULL,
           username = NULL, bio = NULL, city = NULL, avatar_updated_at = NULL,
           deleted_at = now(), updated_at = now()
         WHERE id = $1`,
        [userId, DELETED_NAME, this.crypto.encryptPii('', 'phone')],
      );
    });
  }
}
