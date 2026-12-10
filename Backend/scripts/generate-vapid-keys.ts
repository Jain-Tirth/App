/* Prints a fresh VAPID key pair for PUSH_PROVIDER=webpush. Store the private key in the secret manager. */
import { generateVapidKeys } from '../src/push/web-push.crypto';

const keys = generateVapidKeys();
process.stdout.write(`VAPID_PUBLIC_KEY=${keys.publicKey}\nVAPID_PRIVATE_KEY=${keys.privateKey}\n`);
