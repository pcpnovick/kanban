const encoder = new TextEncoder();
export const maxPdfBytes = 25 * 1024 * 1024;
export const maxManifestBytes = 2 * 1024 * 1024;
export const sourceProject = 'dbtoakjitjbddfjyknaj';
export const targetProject = 'ivvtqqdkybuvwqkmmyyp';
export const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const hashPattern = /^[0-9a-f]{64}$/;
const keyPattern = /^[a-zA-Z0-9_-]{1,40}$/;

export function hex(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('');
}

export function digest(bytes: BufferSource) {
  return crypto.subtle.digest('SHA-256', bytes).then(hex);
}

export function bytes(value: string) { return encoder.encode(value); }

export interface Signature {
  keyId: string;
  eventId: string;
  timestamp: string;
  nonce: string;
  manifestHash: string;
  pdfHash: string;
}

function signedBytes(value: Signature) {
  return bytes(JSON.stringify([1, sourceProject, targetProject, value.keyId, value.eventId,
    value.timestamp, value.nonce, value.manifestHash, value.pdfHash]));
}

export async function key(secret: string, usage: KeyUsage) {
  if (!hashPattern.test(secret)) throw new Error('INVALID_SECRET');
  const material = Uint8Array.from(secret.match(/../g)!, value => parseInt(value, 16));
  return crypto.subtle.importKey('raw', material, { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

export async function sign(value: Signature, secret: string) {
  return hex(await crypto.subtle.sign('HMAC', await key(secret, 'sign'), signedBytes(value)));
}

export async function verify(value: Signature, secret: string, signature: string, now = Date.now()) {
  if (!keyPattern.test(value.keyId) || !uuidPattern.test(value.eventId) || !uuidPattern.test(value.nonce) ||
      !hashPattern.test(value.manifestHash) || !hashPattern.test(value.pdfHash) || !hashPattern.test(signature) ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.timestamp) ||
      !Number.isFinite(Date.parse(value.timestamp)) || Math.abs(Date.parse(value.timestamp) - now) > 300_000) return false;
  return crypto.subtle.verify('HMAC', await key(secret, 'verify'),
    Uint8Array.from(signature.match(/../g)!, part => parseInt(part, 16)), signedBytes(value));
}

export async function validPdf(buffer: ArrayBuffer, expectedHash: string) {
  return buffer.byteLength >= 8 && buffer.byteLength <= maxPdfBytes &&
    new TextDecoder().decode(buffer.slice(0, 5)) === '%PDF-' && await digest(buffer) === expectedHash;
}
