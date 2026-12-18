import { timingSafeEqual } from 'node:crypto';
export const HOST = '127.0.0.1';
export const PORT = 8787;
export const ORIGIN = 'http://127.0.0.1:8787';
export const MAX_BYTES = 10 * 1024 * 1024;
export function ownerNumber(value) {
  if (typeof value !== 'string') return '';
  const number = value.replace(/[\s+()-]/g, '');
  return /^[1-9][0-9]{7,14}$/.test(number) ? number : '';
}
export function keyMatches(candidate, key) {
  if (typeof candidate !== 'string' || !/^[a-f0-9]{64}$/i.test(candidate)) return false;
  const a = Buffer.from(candidate, 'hex'), b = Buffer.from(key, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
export function localRequest(req) {
  const h = req.headers;
  // Only direct loopback access; no reverse proxy headers or alternate hosts.
  if (req.socket.remoteAddress !== HOST || h.host !== HOST + ':' + PORT) return false;
  if (Object.keys(h).some(k => k === 'forwarded' || k.startsWith('x-forwarded-') || k.startsWith('cf-') || k === 'via' || k === 'x-real-ip')) return false;
  if (h.origin && h.origin !== ORIGIN) return false;
  if (h['sec-fetch-site'] && !['same-origin', 'none'].includes(h['sec-fetch-site'])) return false;
  if (req.method === 'POST' && h.origin !== ORIGIN) return false;
  return true;
}
