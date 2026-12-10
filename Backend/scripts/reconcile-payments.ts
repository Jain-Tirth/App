import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { validateEnv } from '../src/config/env';
import { PaymentsService } from '../src/payments/payments.service';

/**
 * Asks the payment provider about unpaid orders and settles the ones that were
 * paid (a lost checkout callback or webhook), then closes stale ones.
 * Run it from a scheduler every 5 to 10 minutes: `npm run payments:reconcile`.
 */
async function main() {
  validateEnv();

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });

  try {
    const result = await app.get(PaymentsService, { strict: false }).reconcile();

    console.log(
      `Payment reconciliation finished: ${result.checked} checked, ${result.settled} settled, ${result.expired} orders expired, ${result.membershipsExpired} memberships expired, ${result.remindersSent} reminders sent, ${result.errors} errors.`,
    );
    if (result.errors > 0) process.exitCode = 1;
  } finally {
    await app.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
