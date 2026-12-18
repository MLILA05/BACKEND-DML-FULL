import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import sharp from 'sharp';
import { updateOwnProfile } from './session.mjs';
import { HOST, PORT, ORIGIN, MAX_BYTES, ownerNumber, keyMatches, localRequest } from './guard.mjs';

const OWNER = ownerNumber(process.env.OWNER_PHONE);
const KEY = process.env.OWNER_KEY || '';
if (!OWNER || !/^[a-f0-9]{64}$/.test(KEY) || !process.stdin.isTTY || !process.stdout.isTTY) {
  console.error('Set OWNER_PHONE and a 64-hex-character OWNER_KEY in .env, then start this application from an interactive terminal.');
  process.exit(1);
}
const root = dirname(fileURLToPath(import.meta.url));
const frontend = resolve(root, process.env.FRONTEND_DIR || '../DML-FULPP-WEBSITE');
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/local-pair.js', ['local-pair.js', 'text/javascript; charset=utf-8']]
]);
const terminal = createInterface({ input: process.stdin, output: process.stdout });
const terminalPhases = new Set(['complete','manual_unlink_required','failed','cancelled','declined','expired']);
let job = null;
let accepting = false;
let shuttingDown = false;
let runningJob = null;
function headers(res, type) {
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'");
}
function json(res, status, value) {
  headers(res, 'application/json; charset=utf-8');
  res.writeHead(status); res.end(JSON.stringify(value));
}
function publicState(j) {
  return { id: j.id, phase: j.phase, expiresAt: j.expiresAt, updateCompleted: j.updateCompleted, unlinkRequested: j.unlinkRequested, verifyLinkedDevices: j.verifyLinkedDevices };
}
async function body(req) {
  const length = Number(req.headers['content-length'] || 0);
  if (length > MAX_BYTES) throw new Error('Image is too large');
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BYTES) throw new Error('Image is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function preparePhoto(buffer, mime) {
  if (!['image/jpeg','image/png'].includes(mime)) throw new Error('Only JPG and PNG files are accepted');
  const image = sharp(buffer, { limitInputPixels: 32000000, failOn: 'error' });
  const info = await image.metadata();
  if (info.format !== (mime === 'image/png' ? 'png' : 'jpeg') || !info.width || !info.height || (info.pages || 1) > 1) throw new Error('Invalid photo');
  return await image.rotate().resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 95 }).toBuffer();
}
async function runJob(j, photo) {
  let phase = 'cancelled';
  try {
    const suffix = OWNER.slice(-4);
    console.log('\nPersonal profile update requested for your configured number ending in ' + suffix + '.');
    console.log('A WhatsApp companion session has broad account access. Only proceed for your own number.');
    const answer = await terminal.question('Type UPDATE to approve this one photo update: ', { signal: j.controller.signal });
    if (answer.trim() !== 'UPDATE' || j.controller.signal.aborted) {
      j.phase = 'declined';
      return;
    }
    const { createOwnerDriver } = await import('./baileys-driver.mjs');
    if (j.controller.signal.aborted) throw new Error('Cancelled');
    const result = await updateOwnProfile({
      driver: createOwnerDriver(), phone: OWNER, photo,
      signal: j.controller.signal,
      pairTimeout: Math.max(1, j.expiresAt - Date.now()),
      onPhase: value => { j.phase = value; },
      displayCode: code => {
        const readable = code.slice(0, 4) + '-' + code.slice(4);
        console.log('\nYour personal pairing code: ' + readable);
        console.log('On your OWN phone, use WhatsApp > Linked devices > Link a device > Link with phone number instead.');
      }
    });
    Object.assign(j, result);
    if (j.phase === 'cancelled' && j.controller.signal.reason?.message === 'Expired') j.phase = 'expired';
    phase = j.phase;
    console.log(result.updateCompleted ? 'The profile update call completed. Verify your photo on your phone.' : 'The profile-photo update did not complete.');
    if (result.unlinkRequested) console.log('Automatic companion removal requested.');
    console.log('Verify Linked devices on your phone; remove the temporary device manually if it is still listed.');
  } catch {
    j.phase = j.controller.signal.reason?.message === 'Expired' ? 'expired' : (j.controller.signal.aborted ? 'cancelled' : 'failed');
    j.verifyLinkedDevices = true;
    console.log('The request stopped. Check WhatsApp Linked devices before starting again.');
  } finally {
    if (!terminalPhases.has(j.phase)) j.phase = phase;
    clearTimeout(j.timer);
    photo.fill(0);
    accepting = false;
  }
}
const server = http.createServer(async (req, res) => {
  if (!localRequest(req)) return json(res, 403, { error: 'Direct local access only' });
  let url;
  try { url = new URL(req.url, ORIGIN); } catch { return json(res, 400, { error: 'Invalid request' }); }
  if (req.method === 'GET' && staticFiles.has(url.pathname)) {
    try {
      const [file, type] = staticFiles.get(url.pathname);
      const content = await readFile(resolve(frontend, file));
      headers(res, type); res.writeHead(200); res.end(content);
    } catch { json(res, 404, { error: 'Frontend checkout not found. See README.' }); }
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/local-health') return json(res, 200, { mode: 'owner-local-terminal', version: 1 });
  if (!url.pathname.startsWith('/api/')) return json(res, 404, { error: 'Not found' });
  if (!keyMatches(req.headers['x-dml-owner-key'], KEY)) return json(res, 401, { error: 'Invalid local owner key' });
  if (req.method === 'POST' && url.pathname === '/api/job') {
    if (ownerNumber(req.headers['x-dml-owner-phone']) !== OWNER || req.headers['x-dml-intent'] !== 'update-own-profile') return json(res, 403, { error: 'Number must match the configured owner and consent is required' });
    if (accepting || (job && !terminalPhases.has(job.phase))) return json(res, 409, { error: 'A personal job is already active' });
    if (shuttingDown) return json(res, 503, { error: 'Server is stopping' });
    accepting = true;
    let input, photo;
    try {
      input = await body(req);
      photo = await preparePhoto(input, req.headers['content-type']);
      input.fill(0);
    } catch {
      input?.fill(0);
      accepting = false;
      return json(res, 400, { error: 'Invalid image. Choose a JPG or PNG up to 10 MB and 32 megapixels.' });
    }
    const j = {
      id: randomUUID(), phase: 'approval', expiresAt: Date.now() + 300000,
      updateCompleted: false, unlinkRequested: false, verifyLinkedDevices: false,
      controller: new AbortController()
    };
    j.timer = setTimeout(() => j.controller.abort(new Error('Expired')), 300000);
    job = j;
    json(res, 202, publicState(j));
    runningJob = runJob(j, photo);
    return;
  }
  const m = url.pathname.match(/^\/api\/job\/([0-9a-f-]{36})(\/cancel)?$/);
  if (m && job && m[1] === job.id) {
    if (req.method === 'GET' && !m[2]) return json(res, 200, publicState(job));
    if (req.method === 'POST' && m[2]) {
      if (!terminalPhases.has(job.phase)) job.controller.abort(new Error('Cancelled'));
      return json(res, 202, publicState(job));
    }
  }
  return json(res, 404, { error: 'Not found' });
});
server.requestTimeout = 20000;
server.headersTimeout = 10000;
server.listen(PORT, HOST, () => {
  console.log('Dml FullPP personal mode: ' + ORIGIN);
  console.log('Only your configured account is allowed. Pairing codes are displayed in THIS terminal.');
});
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
  job?.controller.abort(new Error('Stopping'));
  try { await runningJob; } catch {}
  terminal.close();
  console.log('Stopped. Verify your WhatsApp Linked devices.');
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
