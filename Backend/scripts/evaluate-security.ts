import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { validateEnv } from '../src/config/env';
import { SecurityMonitor } from '../src/security/security-monitor.service';

/**
 * Checks the recent security signals against the alert rules and raises alerts (log line plus, when
 * SECURITY_ALERT_EMAIL is set, an email). Run it from a scheduler every minute: `npm run security:evaluate`.
 */
async function main() {
  validateEnv();

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });

  try {
    const raised = await app.get(SecurityMonitor, { strict: false }).evaluate();

    console.log(`Security evaluation finished: ${raised.length} new alert(s).`);
    for (const alert of raised) console.log(`  ${alert.rule.type}: ${alert.count} in ${alert.rule.windowMinutes} min`);
  } finally {
    await app.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
