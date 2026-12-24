/*
 * Refuses a deploy when the files bucket would keep deleted files, or is outside Mumbai (T-063).
 *
 *   GCS_BUCKET=... GCP_SA_KEY_JSON=... node infra/deploy/check-files-bucket.mjs
 *
 * Consultation audio must be gone within five minutes (AGENTS A1.3). Soft delete, versioning and
 * holds keep a copy after a delete, so each of them breaks that promise without any error.
 */
import { createSign } from 'node:crypto';
import { pathToFileURL } from 'node:url';

/** Every reason to refuse this bucket, from its settings as Google returns them. */
export function bucketProblems(bucket) {
  const problems = [];
  if (bucket.location !== 'ASIA-SOUTH1')
    problems.push(`it is in ${bucket.location ?? 'an unknown place'}, not ASIA-SOUTH1`);
  // Google reports "0" when soft delete is off. No answer counts as on: Google's default is 7 days.
  if (String(bucket.softDeletePolicy?.retentionDurationSeconds) !== '0')
    problems.push('soft delete is on');
  if (bucket.versioning?.enabled) problems.push('versioning is on');
  if (bucket.retentionPolicy) problems.push('a retention policy blocks deletes');
  if (bucket.defaultEventBasedHold) problems.push('new files are put on hold');
  return problems;
}

async function accessToken(key, fetchFn) {
  const now = Math.floor(Date.now() / 1000);
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({
    iss: key.client_email,
    scope: 'https://www.googleapis.com/auth/devstorage.read_only',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 300,
  })}`;
  const assertion = `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(key.private_key, 'base64url')}`;
  const res = await fetchFn('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  if (!res.ok) throw new Error(`Google refused the files key (${res.status})`);
  return (await res.json()).access_token;
}

export async function checkFilesBucket(name, keyJson, fetchFn = fetch) {
  let key;
  try {
    key = JSON.parse(keyJson);
  } catch {
    throw new Error('the files key is not valid JSON'); // never quote it (L-039)
  }
  const token = await accessToken(key, fetchFn);
  const res = await fetchFn(
    `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(name)}?projection=noAcl`,
    {
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  if (!res.ok) throw new Error(`cannot read the bucket's settings (${res.status})`);
  return bucketProblems(await res.json());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { GCS_BUCKET, GCP_SA_KEY_JSON } = process.env;
    if (!GCS_BUCKET || !GCP_SA_KEY_JSON)
      throw new Error('GCS_BUCKET and GCP_SA_KEY_JSON are required');
    const problems = await checkFilesBucket(GCS_BUCKET, GCP_SA_KEY_JSON);
    if (problems.length > 0) throw new Error(problems.join('; '));
    process.stdout.write('files bucket ok: Mumbai, and deleted files are really gone\n');
  } catch (err) {
    process.stderr.write(`files bucket refused: ${err.message}\n`);
    process.exit(1);
  }
}
