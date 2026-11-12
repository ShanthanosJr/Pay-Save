// Suspends an account and bans its NIC so the person cannot sign up again.
// Stop-gap until the back-office console (C3); every use must be recorded
// in the safety log with the reason given here.
//   DATABASE_URL=... node scripts/suspend-user.mjs <user-id> "<reason>"
//   DATABASE_URL=... node scripts/suspend-user.mjs --lift <user-id>
import pg from 'pg';

const [, , a, b, c] = process.argv;
const lift = a === '--lift';
const userId = lift ? b : a;
const reason = lift ? null : b;
if (
  !process.env.DATABASE_URL ||
  !/^[0-9a-f-]{36}$/i.test(userId ?? '') ||
  (!lift && !reason) ||
  c
) {
  console.error(
    'usage: node scripts/suspend-user.mjs <user-id> "<reason>" | --lift <user-id>',
  );
  process.exit(1);
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query('BEGIN');
  const { rows } = await client.query(
    'SELECT nic_hash FROM users WHERE id = $1 FOR UPDATE',
    [userId],
  );
  if (!rows[0]) throw new Error('user not found');
  if (lift) {
    await client.query(
      'UPDATE users SET suspended_at = NULL, updated_at = now() WHERE id = $1',
      [userId],
    );
    if (rows[0].nic_hash)
      await client.query('DELETE FROM banned_identities WHERE nic_hash = $1', [
        rows[0].nic_hash,
      ]);
  } else {
    // ends every session: the refresh token stops working at once
    await client.query(
      'UPDATE users SET suspended_at = now(), refresh_token_hash = NULL, updated_at = now() WHERE id = $1',
      [userId],
    );
    if (rows[0].nic_hash)
      await client.query(
        `INSERT INTO banned_identities (nic_hash, user_id, reason) VALUES ($1, $2, $3)
         ON CONFLICT (nic_hash) DO UPDATE SET reason = EXCLUDED.reason, banned_at = now()`,
        [rows[0].nic_hash, userId, reason],
      );
  }
  await client.query('COMMIT');
  console.log(lift ? 'suspension lifted' : 'suspended and NIC banned');
} catch (err) {
  await client.query('ROLLBACK');
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
