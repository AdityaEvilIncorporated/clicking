import { Hono } from 'hono';

export const app = new Hono();

app.get('/', (c) => c.json({ ok: true, service: 'api', message: 'Hello from api' }));
app.get('/health', (c) => c.json({ ok: true }));

export default app;
