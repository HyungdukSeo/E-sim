import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './paths.js';

// Shared by diff-cache.js (CR/VOB history rendering) and ssh.js (live SSH
// file fetches) — extracted into its own module so ssh.js can check "is this
// binary" before fetching content without creating a circular import
// (diff-cache.js already imports from ssh.js).

let forcedTextFilesSet = new Set();
const FORCED_TEXT_PATH = path.join(DATA_DIR, 'forced_text_files.json');

export function loadForcedTextFiles() {
  try {
    if (fs.existsSync(FORCED_TEXT_PATH)) {
      const raw = JSON.parse(fs.readFileSync(FORCED_TEXT_PATH, 'utf8'));
      if (Array.isArray(raw)) {
        forcedTextFilesSet = new Set(raw.map(s => String(s).trim().toLowerCase()).filter(Boolean));
      }
    }
  } catch (e) {
    console.warn('[BinaryUtils] Error loading forced_text_files.json:', e.message);
  }
  return Array.from(forcedTextFilesSet);
}

export function saveForcedTextFiles(files) {
  try {
    const list = Array.from(new Set((files || []).map(s => String(s).trim().toLowerCase()).filter(Boolean)));
    fs.writeFileSync(FORCED_TEXT_PATH, JSON.stringify(list, null, 2), 'utf8');
    forcedTextFilesSet = new Set(list);
    return list;
  } catch (e) {
    console.error('[BinaryUtils] Error saving forced_text_files.json:', e.message);
    throw e;
  }
}

export function isForcedTextFile(fileName, filePath = '') {
  if (forcedTextFilesSet.size === 0) {
    loadForcedTextFiles();
  }
  const fn = (fileName || '').toLowerCase().trim();
  const fp = (filePath || '').toLowerCase().trim();
  const base = (fp.split('/').pop() || fn).toLowerCase();
  return forcedTextFilesSet.has(fn) || forcedTextFilesSet.has(fp) || forcedTextFilesSet.has(base);
}

export const BINARY_FILE_RE = /\.(so|a|o|exe|dll|dylib|bin|class|jar|war|ear|tar|gz|tgz|zip|7z|rar|iso|img|rpm|deb|png|jpg|jpeg|gif|bmp|ico|pdf)(\.\d+)*$/i;

// Extension/filename-only check — no file content is read, so this is safe to
// call before deciding whether to fetch a file's bytes over SSH at all.
export function isBinaryFile(fileName, filePath = '') {
  if (isForcedTextFile(fileName, filePath)) {
    return false;
  }
  const target = (fileName || filePath || '').toLowerCase().trim();
  if (!target) return false;
  const base = target.split('/').pop() || target;
  if (base === 'xxxx' || target === 'xxxx') return true;
  return BINARY_FILE_RE.test(base);
}
