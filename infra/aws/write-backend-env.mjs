// Usage: node write-backend-env.mjs <path/to/Backend/.env> <bucket> <region> [access-key.json]
// Sets the Backend's S3 settings in place, keeping every other line. The
// secret is read from the key file and written to .env only; nothing is printed.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const [envPath, bucket, region, keyFile] = process.argv.slice(2);
if (!envPath || !bucket || !region) {
  console.error('usage: write-backend-env.mjs <env> <bucket> <region> [key.json]');
  process.exit(1);
}

const values = {
  STORAGE_PROVIDER: 's3',
  AWS_REGION: region,
  AWS_S3_BUCKET_DOCUMENTS: bucket,
  S3_ENDPOINT: '',
};

if (keyFile) {
  const key = JSON.parse(readFileSync(keyFile, 'utf8')).AccessKey;
  values.AWS_ACCESS_KEY_ID = key.AccessKeyId;
  values.AWS_SECRET_ACCESS_KEY = key.SecretAccessKey;
}

const text = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
const eol = text.includes('\r\n') ? '\r\n' : '\n';
const lines = text.length > 0 ? text.split(/\r?\n/) : [];
const seen = new Set();

const updated = lines.map((line) => {
  const match = /^([A-Z0-9_]+)=/.exec(line);
  if (match && match[1] in values) {
    seen.add(match[1]);
    return `${match[1]}=${values[match[1]]}`;
  }
  return line;
});

while (updated.length > 0 && updated[updated.length - 1] === '') updated.pop();

for (const [name, value] of Object.entries(values)) {
  if (!seen.has(name)) updated.push(`${name}=${value}`);
}

writeFileSync(envPath, updated.join(eol) + eol);
console.log(
  `Backend/.env updated: ${Object.keys(values).join(', ')}${keyFile ? '' : ' (existing access key kept)'}`,
);
