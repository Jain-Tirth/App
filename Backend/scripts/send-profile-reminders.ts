import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { validateEnv } from '../src/config/env';
import { ProfileReminderService } from '../src/profiles/profile-reminder.service';

/**
 * Emails members whose profile is still incomplete. Run it from a scheduler
 * (for example daily at 10:00 IST): `npm run profile:remind`.
 */
async function main() {
  validateEnv();

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });

  try {
    const result = await app.get(ProfileReminderService, { strict: false }).run();

    console.log(`Profile reminders finished: ${result.sent} sent, ${result.failed} failed.`);
    process.exitCode = result.failed > 0 ? 1 : 0;
  } finally {
    await app.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
