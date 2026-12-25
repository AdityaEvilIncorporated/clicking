// Keeps every answer Google gives to a made-up clip, so the same question is never asked twice.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
const DIR = process.env.CACHE, real = globalThis.fetch;
let last = 0;
globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.includes('generativelanguage')) return real(input, init);
  const body = init?.body ?? (await input.clone().text());
  const file = `${DIR}/${createHash('sha256').update(new URL(url).pathname).update(body).digest('hex')}.json`;
  if (existsSync(file)) return new Response(readFileSync(file), { headers: { 'content-type': 'application/json' } });
  const wait = last + 4500 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last = Date.now();
  const res = await real(input, init), text = await res.text();
  appendFileSync(`${DIR}/calls.log`, `${new Date().toISOString()} ${res.status} ${Date.now() - last}ms\n`);
  if (res.ok) writeFileSync(file, text); else if (process.env.SHOW) console.error(res.status, text.slice(0, 600));
  return new Response(text, { status: res.status, headers: { 'content-type': 'application/json', ...(res.headers.get('retry-after') ? { 'retry-after': res.headers.get('retry-after') } : {}) } });
};
