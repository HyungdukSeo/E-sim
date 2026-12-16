import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';

// Named differently from the conventional __filename/__dirname: those are
// also what CommonJS provides as module-scoped globals, and the dev/web
// build (babel.server.config.cjs, targeting Node 10 for an old-glibc host)
// transpiles this ESM import.meta.url expression down to a CommonJS
// equivalent — naming the result identically to the native CommonJS
// global it lives alongside caused the transpiled output to reference
// itself before its own declaration ran.
const _moduleFilename = fileURLToPath(import.meta.url);
const _moduleDirname = path.dirname(_moduleFilename);
export const ROOT_DIR = path.resolve(_moduleDirname, '..');

export function getBundledDataDirectory() {
  const localData = path.join(ROOT_DIR, 'data');
  if (fs.existsSync(path.join(localData, 'cr_database.json'))) {
    return localData;
  }
  if (process.resourcesPath) {
    const unpackedData = path.join(process.resourcesPath, 'app.asar.unpacked', 'data');
    if (fs.existsSync(path.join(unpackedData, 'cr_database.json'))) {
      return unpackedData;
    }
    const asarData = path.join(process.resourcesPath, 'app.asar', 'data');
    if (fs.existsSync(path.join(asarData, 'cr_database.json'))) {
      return asarData;
    }
  }
  return localData;
}
export const BUNDLED_DATA_DIR = getBundledDataDirectory();

export function getWritableDataDirectory() {
  if (process.env.USER_DATA_DIR) {
    const dir = path.join(process.env.USER_DATA_DIR, 'data');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  
  if (process.resourcesPath) {
    const appData = process.env.APPDATA || (process.platform === 'darwin' 
      ? path.join(os.homedir(), 'Library', 'Application Support') 
      : path.join(os.homedir(), '.config'));
    const dir = path.join(appData, 'Mantis CR Ultra Hub', 'data');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  const localDataDir = path.join(ROOT_DIR, 'data');
  if (!fs.existsSync(localDataDir)) fs.mkdirSync(localDataDir, { recursive: true });
  return localDataDir;
}

export const DATA_DIR = getWritableDataDirectory();
export const DB_FILE = path.join(DATA_DIR, 'cr_database.json');
export const META_FILE = path.join(DATA_DIR, 'cr_meta.json');
