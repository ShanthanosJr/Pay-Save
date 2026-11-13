// Creates or disables a back-office account. Runs inside the API image:
//   node dist/admin/create-staff.js <email> "<name>" <support|reviewer|admin>
//     (asks for the password on stdin; prints the authenticator QR link once)
//   node dist/admin/create-staff.js --disable <email>
// In development: npx ts-node src/admin/create-staff.ts ...
import { createInterface } from 'node:readline';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CommonModule } from '../common/common.module';
import { AppConfigModule } from '../config/app-config.module';
import { DatabaseModule } from '../database/database.module';
import { StaffAccountsService } from './staff-accounts.service';
import { STAFF_ROLES, type StaffRole } from './staff-auth';

@Module({
  imports: [AppConfigModule, CommonModule, DatabaseModule],
  providers: [StaffAccountsService],
})
class CreateStaffModule {}

async function readPassword(): Promise<string> {
  if (process.env.STAFF_PASSWORD) return process.env.STAFF_PASSWORD;
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const answer = await new Promise<string>((r) =>
    rl.question('Password (12+ characters): ', r),
  );
  rl.close();
  return answer;
}

async function main(): Promise<void> {
  const [a, b, c] = process.argv.slice(2);
  const usage =
    'usage: create-staff <email> "<name>" <support|reviewer|admin> | --disable <email>';
  const app = await NestFactory.createApplicationContext(CreateStaffModule, {
    logger: ['error'],
  });
  try {
    const staff = app.get(StaffAccountsService);
    if (a === '--disable' && b) {
      console.log(
        (await staff.disable(b)) ? 'disabled' : 'no such active account',
      );
      return;
    }
    if (!a || !b || !STAFF_ROLES.includes(c as StaffRole))
      throw new Error(usage);
    const created = await staff.create({
      email: a,
      name: b,
      role: c as StaffRole,
      password: await readPassword(),
    });
    console.log(`created ${created.id}`);
    console.log(
      'Add this to the person’s authenticator app (shown once, do not store it):',
    );
    console.log(created.otpauthUri);
  } finally {
    await app.close();
  }
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exit(1);
});
