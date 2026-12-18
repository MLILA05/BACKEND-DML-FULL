import http from 'node:http';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { updateOwnProfile } from './session.mjs';

const PORT = Number(process.env.PORT || 8788);
const HOST = process.env.HOST || '0.0.0.0';
const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || 'https://dml-fullpp.vercel.app,http://localhost:3000,http://127.0.0.1:8788').split(',');

const jobs = new Map();
const rate = new Map();

function json(res, status, value, origin) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.writeHead(status);
  res.end(JSON.stringify(value));
}

function cors(req, res) {
  const origin = req.headers.origin;
  if (req.method === 'OPTIONS' && origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,X-Phone');
    res.setHeader('Access-Control-Max-Age', '86400');
    res.writeHead(204);
    res.end();
    return true;
  }
  return false;
}

function checkRate(ip) {
  const now = Date.now();
  const rec = rate.get(ip) || { count: 0, reset: now + 60000 };
  if (now > rec.reset) { rec.count = 0; rec.reset = now + 60000; }
  rec.count++;
  rate.set(ip, rec);
  return rec.count <= 5;
}

async function body(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BYTES) throw new Error('too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function preparePhoto(buffer, mime) {
  if (!['image/jpeg', 'image/png'].includes(mime)) throw new Error('type');
  const image = sharp(buffer, { limitInputPixels: 32000000, failOn: 'error' });
  const info = await image.metadata();
  if (!info.width || !info.height || (info.pages || 1) > 1) throw new Error('invalid');
  return await image.rotate().resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' }).jpeg({ quality: 95 }).toBuffer();
}

function publicJob(j) {
  return {
    id: j.id,
    phase: j.phase,
    code: j.code || null,
    expiresAt: j.expiresAt,
    updateCompleted: j.updateCompleted,
    unlinkRequested: j.unlinkRequested,
    verifyLinkedDevices: true
  };
}

const server = http.createServer(async (req, res) => {
  if (cors(req, res)) return;
  const origin = req.headers.origin || '';
  let url;
  try { url = new URL(req.url, `http://${req.headers.host}`); } catch { return json(res, 400, { error: 'bad request' }, origin); }

  if (req.method === 'GET' && url.pathname === '/api/health') {
    return json(res, 200, { mode: 'public-fullpp', version: 1 }, origin);
  }

  const ip = req.socket.remoteAddress || 'unknown';

  if (req.method === 'POST' && url.pathname === '/api/pair') {
    if (!checkRate(ip)) return json(res, 429, { error: 'Too many requests. Try again in a minute.' }, origin);
    const phone = (req.headers['x-phone'] || '').replace(/[^0-9]/g, '');
    if (!/^[1-9][0-9]{7,14}$/.test(phone)) return json(res, 400, { error: 'Invalid phone number' }, origin);

    let input, photo;
    try {
      input = await body(req);
      photo = await preparePhoto(input, req.headers['content-type'] || '');
      input.fill(0);
    } catch {
      input?.fill(0);
      return json(res, 400, { error: 'Invalid image. JPG or PNG up to 10 MB.' }, origin);
    }

    const id = randomUUID();
    const controller = new AbortController();
    const job = {
      id, phase: 'connecting', code: null, expiresAt: Date.now() + 300000,
      updateCompleted: false, unlinkRequested: false, controller, photo
    };
    job.timer = setTimeout(() => controller.abort(new Error('Expired')), 300000);
    jobs.set(id, job);

    (async () => {
      try {
        const { createOwnerDriver } = await import('./baileys-driver.mjs');
        const result = await updateOwnProfile({
          driver: createOwnerDriver(),
          phone,
          photo: job.photo,
          signal: controller.signal,
          pairTimeout: 270000,
          onPhase: p => { job.phase = p; },
          displayCode: code => { job.code = code; job.phase = 'waiting_for_phone'; }
        });
        Object.assign(job, result);
        if (job.phase === 'cancelled' && controller.signal.reason?.message === 'Expired') job.phase = 'expired';
      } catch {
        job.phase = controller.signal.aborted ? 'cancelled' : 'failed';
      } finally {
        clearTimeout(job.timer);
        job.photo?.fill(0);
        setTimeout(() => jobs.delete(id), 120000);
      }
    })();

    return json(res, 202, publicJob(job), origin);
  }

  const m = url.pathname.match(/^\/api\/job\/([0-9a-f-]{36})(\/cancel)?$/);
  if (m) {
    const job = jobs.get(m[1]);
    if (!job) return json(res, 404, { error: 'Job not found' }, origin);
    if (req.method === 'GET' && !m[2]) return json(res, 200, publicJob(job), origin);
    if (req.method === 'POST' && m[2]) {
      if (!['complete', 'failed', 'cancelled', 'expired', 'manual_unlink_required'].includes(job.phase)) {
        job.controller.abort(new Error('Cancelled'));
      }
      return json(res, 202, publicJob(job), origin);
    }
  }

  return json(res, 404, { error: 'Not found' }, origin);
});

server.listen(PORT, HOST, () => {
  console.log(`Dml FullPP public mode listening on http://${HOST}:${PORT}`);
  console.log('Pairing codes are returned to the client. No sessions are stored or exported.');
});

process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
