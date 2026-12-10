import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';
import { env, validateEnv } from './config/env';

async function bootstrap() {
  validateEnv();

  console.time('[PERF] NestFactory.create');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true }); // rawBody: payment webhooks are signed over the exact bytes
  console.timeEnd('[PERF] NestFactory.create');
  
  // How many proxies to believe when working out the client address (admin IP allowlist, audit trail).
  if (env.security.trustProxyHops > 0) app.set('trust proxy', env.security.trustProxyHops);
  else if (env.isProduction) {
    // Behind a load balancer this makes every member share the proxy's address (per-IP limits, audit IPs).
    console.warn('[SECURITY] TRUST_PROXY_HOPS is 0: client addresses are the socket address. Set it to the number of proxies in front of the API.');
  }

  // Global validation pipe — validates all DTOs with class-validator
  console.time('[PERF] Global validation pipeline');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,       // Strip unknown properties
      forbidNonWhitelisted: true, // Throw error on unknown properties
      transform: true,       // Auto-transform payloads to DTO instances
    }),
  );
  console.timeEnd('[PERF] Global validation pipeline');


   console.time('[PERF] CORS setup');
   // CORS — restrict in production
   app.enableCors({
     origin: env.isDeployed ? env.security.corsAllowedOrigins : '*',
    credentials: true,
    // Lets the apps read how long to wait after a 429 or 503 instead of guessing.
    exposedHeaders: ['Retry-After'],
  });
  console.timeEnd('[PERF] CORS setup');
 
  console.time('[PERF] API module setup');
  // Global API prefix
  app.setGlobalPrefix('api/v1');
  console.timeEnd('[PERF] API module setup');

  console.time('[PERF] app.listen');
  const port = env.port;
  await app.listen(port);
  console.timeEnd('[PERF] app.listen');
  console.log(
    `Dhobi Matrimony API running on: http://localhost:${port}/api/v1 ` +
      `(NODE_ENV=${env.nodeEnv}, env file=${env.envFile})`,
  );
}

bootstrap();
