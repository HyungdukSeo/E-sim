export function base64ToBytes(base64Str: string): Uint8Array {
  const binary = atob(base64Str);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function decodeBase64WithEncoding(base64Str?: string, fallbackStr?: string, encoding: string = 'euc-kr'): string {
  if (!base64Str) return fallbackStr || '';
  try {
    const decoder = new TextDecoder(encoding);
    return decoder.decode(base64ToBytes(base64Str));
  } catch (err) {
    return fallbackStr || '';
  }
}

// Auto-pick the encoding that actually decodes this content cleanly, rather
// than always assuming EUC-KR (this org's ClearCase files are a mix of
// EUC-KR-era Korean telecom/Linux C sources and newer UTF-8 files — hardcoding
// one garbles whichever flavor isn't the default). `fatal: true` makes
// TextDecoder throw on any byte sequence that isn't valid in the given
// encoding instead of silently substituting U+FFFD, so "decode succeeded"
// here actually means "these bytes are valid EUC-KR/UTF-8", not just "didn't
// visibly show a box". EUC-KR is tried first since pure-ASCII content (valid
// under both encodings) is at least as common here as UTF-8 Korean, and
// defaulting to EUC-KR matches what the SSH layer (server/ssh.js's
// smartDecode) already assumes for file content in general.
export function detectEncoding(base64Str?: string): 'euc-kr' | 'utf-8' {
  if (!base64Str) return 'euc-kr';
  try {
    new TextDecoder('euc-kr', { fatal: true }).decode(base64ToBytes(base64Str));
    return 'euc-kr';
  } catch (err) {
    return 'utf-8';
  }
}
