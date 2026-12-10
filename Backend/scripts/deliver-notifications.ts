import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { validateEnv } from '../src/config/env';
import { NotificationDeliveryWorker } from '../src/notifications/notification-delivery.worker';

/**
 * Sends due notification deliveries from the outbox, batch after batch, until
 * none is due. Run it from a scheduler every minute: `npm run notifications:deliver`.
 * Several copies may run at once; SKIP LOCKED keeps them from sending a row twice.
 */
async function main() {
  validateEnv();

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  const total = { sent: 0, failed: 0, dead: 0 };

  try {
    const worker = app.get(NotificationDeliveryWorker, { strict: false });

    for (;;) {
      const batch = await worker.runOnce();

      total.sent += batch.sent;
      total.failed += batch.failed;
      total.dead += batch.dead;

      if (batch.sent + batch.failed + batch.dead === 0) {
        break;
      }
    }

    console.log(
      `Notification delivery finished: ${total.sent} sent, ${total.failed} to retry, ${total.dead} dead.`,
    );
  } finally {
    await app.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
