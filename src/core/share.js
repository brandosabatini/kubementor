// Encodes manifests into the URL *fragment* (#...). Browsers never send the
// fragment to a server, so sharing a link does not upload the YAML anywhere.

function toBase64Url(bytes) {
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function encodeShare(text) {
  return `m=${toBase64Url(new TextEncoder().encode(text))}`;
}

export function decodeShare(hash) {
  const raw = String(hash || '').replace(/^#/, '');
  const match = /(?:^|&)m=([A-Za-z0-9_-]+)/.exec(raw);
  if (!match) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(fromBase64Url(match[1]));
  } catch {
    return null;
  }
}
