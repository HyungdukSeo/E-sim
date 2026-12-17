import net from 'net';
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { Client } from 'ssh2';

// ssh2 validates an exact `algorithms.*` array against what THIS Node's
// crypto bindings can actually do, and throws on the very first entry it
// doesn't recognize — aborting the whole connection before even trying the
// algorithms listed after it. Node 10 (nana's runtime) can't do
// curve25519 kex OR ed25519 host keys at all, so listing
// 'curve25519-sha256'/'ssh-ed25519' in the fixed algorithm arrays made
// every SSH connection from nana fail outright with "Unsupported
// algorithm: curve25519-sha256" (and, once that was fixed, "...
// ssh-ed25519" next) — never reaching the ECDH/RSA/DSA entries later in
// the same lists, which nana's Node 10 CAN do.
//
// Two earlier attempts at this fix broke nana outright before this one:
// createRequire(import.meta.url) doesn't exist until Node 12.2 (crashed
// the whole server on load), and dynamic import() of ssh2's own internal
// constants.js threw "Not supported" when actually run on nana's Node 10
// (confirmed live via SSH, not just assumed). ssh2 itself detects both of
// these the same way internally (see node_modules/ssh2/lib/protocol/
// constants.js's eddsaSupported/curve25519Supported) — using plain,
// long-stable crypto.* feature checks rather than reading a curve name
// list, so that logic is reproduced here directly instead of reaching
// into ssh2's internals at all.
const EDDSA_SUPPORTED = (() => {
  if (typeof crypto.sign !== 'function' || typeof crypto.verify !== 'function') return false;
  try {
    const key = '-----BEGIN PRIVATE KEY-----\r\nMC4CAQAwBQYDK2VwBCIEIHKj+sVa9WcD'
      + '/q2DJUJaf43Kptc8xYuUQA4bOFj9vC8T\r\n-----END PRIVATE KEY-----';
    const data = Buffer.from('a');
    const sig = crypto.sign(null, data, key);
    const verified = crypto.verify(null, data, key, sig);
    return Buffer.isBuffer(sig) && sig.length === 64 && verified === true;
  } catch (_) {
    return false;
  }
})();

const CURVE25519_SUPPORTED = typeof crypto.diffieHellman === 'function'
  && typeof crypto.generateKeyPairSync === 'function'
  && typeof crypto.createPublicKey === 'function';

function supportedKexOnly(preferred) {
  if (CURVE25519_SUPPORTED) return preferred;
  return preferred.filter((a) => !a.startsWith('curve25519-'));
}

function supportedServerHostKeyOnly(preferred) {
  if (EDDSA_SUPPORTED) return preferred;
  return preferred.filter((a) => a !== 'ssh-ed25519');
}

const MAX_CONNECTIONS_PER_HOST = 3; // Max parallel active SSH connections per remote host (safe for OpenSSH MaxStartups)
const IDLE_TIMEOUT_MS = 60 * 1000;  // 60s idle timeout before closing unused SSH sockets
const TCP_TIMEOUT = 5000;

function sanitizeHost(host) {
  if (!host) return '';
  return host.replace(/^(?:https?:\/\/)?(?:ssh:\/\/)?/, '').split('/')[0].split(':')[0].trim();
}

export function getHostKey(config) {
  const host = sanitizeHost(config.host);
  const port = parseInt(config.port, 10) || 22;
  const username = (config.username || 'dev').trim();
  return `${host}:${port}:${username}`;
}

/**
 * Low-level SSH client creation with robust algorithms compatible with OpenSSH 5.3 ~ 9.x
 */
export function createRawSSHClient(config) {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    let isSettled = false;

    const host = sanitizeHost(config.host);
    const port = parseInt(config.port, 10) || 22;
    const username = (config.username || 'dev').trim();

    let handshakeTimer = setTimeout(() => {
      try { socket.destroy(); } catch (e) {}
      try { conn.destroy(); } catch (e) {}
      settle(() => reject(new Error(`SSH 연결/핸드셰이크 시간 초과 (16초) - [${host}:${port}]`)));
    }, 16000);

    function settle(fn) {
      if (!isSettled) {
        isSettled = true;
        if (tcpTimer) clearTimeout(tcpTimer);
        if (handshakeTimer) clearTimeout(handshakeTimer);
        fn();
      }
    }

    let privateKey = config.privateKey;
    if (!privateKey && !config.password) {
      try {
        const defaultKeyPath = path.join(os.homedir(), '.ssh', 'id_rsa');
        if (fs.existsSync(defaultKeyPath)) {
          privateKey = fs.readFileSync(defaultKeyPath, 'utf8');
        }
      } catch (e) {}
    }

    const socket = new net.Socket();
    let tcpTimer = setTimeout(() => {
      socket.destroy();
      settle(() => reject(new Error(
        `SSH TCP 연결 시간 초과 (${TCP_TIMEOUT / 1000}초) - [${host}:${port}] 서버 IP 및 사내망/VPN 연결을 확인해주세요.`
      )));
    }, TCP_TIMEOUT);

    socket.once('error', (err) => {
      clearTimeout(tcpTimer);
      socket.destroy();
      let friendly = err.message;
      if (err.code === 'ECONNREFUSED') {
        friendly = `접속 거부 (ECONNREFUSED) - ${host}:${port}에 SSH 데몬이 구동 중이지 않거나 방화벽으로 차단되었습니다.`;
      } else if (['ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(err.code)) {
        friendly = `접속 불가 (${err.code}) - ${host} 서버로 패킷이 도달할 수 없습니다. 사내 VPN 또는 서버 IP를 확인해주세요.`;
      }
      settle(() => reject(new Error(friendly)));
    });

    socket.connect(port, host, () => {
      clearTimeout(tcpTimer);
      tcpTimer = null;
    });

    conn
      .on('ready', () => settle(() => resolve(conn)))
      .on('error', (err) => {
        try { conn.destroy(); } catch (e) {}
        let friendly = err.message;
        if (err.level === 'client-authentication' || err.message.includes('All configured authentication methods failed')) {
          friendly = `인증 실패 - 계정(${username}) 또는 비밀번호가 올바르지 않습니다.`;
        } else if (err.message.includes('Handshake failed')) {
          friendly = `SSH 암호화 핸드셰이크 실패 - 서버의 키 교환/암호 알고리즘 불일치: ${err.message}`;
        }
        settle(() => reject(new Error(friendly)));
      })
      .on('keyboard-interactive', (name, instructions, instructionsLang, prompts, finish) => {
        const answers = prompts.map(() => config.password || '');
        finish(answers);
      })
      .connect({
        sock: socket,
        username: username,
        password: config.password,
        privateKey: privateKey,
        tryKeyboard: true,
        readyTimeout: 15000,
        keepaliveInterval: 10000,
        keepaliveCountMax: 3,
        algorithms: {
          kex: supportedKexOnly([
            'curve25519-sha256',
            'curve25519-sha256@libssh.org',
            'ecdh-sha2-nistp256',
            'ecdh-sha2-nistp384',
            'ecdh-sha2-nistp521',
            'diffie-hellman-group14-sha256',
            'diffie-hellman-group14-sha1',
            'diffie-hellman-group1-sha1',
            'diffie-hellman-group-exchange-sha256',
            'diffie-hellman-group-exchange-sha1'
          ]),
          cipher: [
            'aes128-ctr',
            'aes192-ctr',
            'aes256-ctr',
            'aes128-gcm',
            'aes256-gcm',
            'aes256-cbc',
            'aes192-cbc',
            'aes128-cbc',
            '3des-cbc'
          ],
          serverHostKey: supportedServerHostKeyOnly([
            'ssh-ed25519',
            'ecdsa-sha2-nistp256',
            'ecdsa-sha2-nistp384',
            'ecdsa-sha2-nistp521',
            'rsa-sha2-512',
            'rsa-sha2-256',
            'ssh-rsa',
            'ssh-dss'
          ]),
          hmac: [
            'hmac-sha2-256',
            'hmac-sha2-512',
            'hmac-sha1',
            'hmac-md5',
            'hmac-sha1-96'
          ]
        }
      });
  });
}

/**
 * Intelligent SSH Connection Pool
 * - Caps simultaneous connections per remote host (max 3)
 * - Reuses existing warm sessions across file diffs (0ms handshake)
 * - VIP Priority queue: User UI diffs & connection tests jump to front
 * - Graceful idle reaper & auto-reconnection on socket errors
 */
class SSHConnectionPool {
  constructor() {
    this.pools = new Map(); // hostKey -> Array of { id, conn, inUse, lastUsed, config }
    this.queues = new Map(); // hostKey -> Array of { resolve, reject, priority, timer, config }
    this.connectingCounts = new Map(); // hostKey -> number of in-flight connection handshakes
    this.maxPerHost = MAX_CONNECTIONS_PER_HOST;
    this.vipActiveUntil = 0; // Timestamp when VIP priority burst is active
    this.lastUserActivity = 0; // Timestamp when user last interacted with UI
    // Recent request timestamps (last ~2s), used to tell "one person just
    // clicked something" apart from "several people are using this shared
    // server right now" — see indexerConcurrencyBudget() below. A single
    // user's clicks land a few hundred ms apart at most; several people
    // browsing concurrently keep this well above that even when no one
    // individual is doing anything unusual.
    this.recentRequestTimestamps = [];

    // Periodic idle reaper (closes connections unused for > 60s)
    this.reaperInterval = setInterval(() => this._reapIdle(), 15000);
    if (this.reaperInterval.unref) this.reaperInterval.unref();
  }

  setMaxPerHost(val) {
    const parsed = parseInt(val, 10);
    if (!isNaN(parsed) && parsed >= 1) {
      this.maxPerHost = Math.min(16, Math.max(1, parsed));
      console.log(`[SSH Pool] Max connections per host set to ${this.maxPerHost}`);
    }
  }

  notifyUserActive() {
    const now = Date.now();
    this.lastUserActivity = now;
    this.recentRequestTimestamps.push(now);
    // Trim occasionally rather than on every call — this list is read far
    // more often (every indexer tick) than it needs exact trimming.
    if (this.recentRequestTimestamps.length > 200) {
      const cutoff = now - 2000;
      this.recentRequestTimestamps = this.recentRequestTimestamps.filter(t => t > cutoff);
    }
  }

  isUserActive() {
    return (Date.now() - this.lastUserActivity < 1500) || (Date.now() < this.vipActiveUntil);
  }

  // How many concurrent indexer workers are allowed right now, given recent
  // request traffic. On a single-user desktop install, any request at all
  // used to pause the background indexer entirely (isUserActive() being
  // true blocked it outright) — fine when "someone's using it" and "no one
  // is" are the only two states. On a shared server with several people
  // browsing at once, requests arrive back-to-back essentially always, so
  // that same rule would starve the indexer permanently rather than just
  // politely stepping aside for a moment. Scaling the allowed concurrency
  // down (never to zero) by how many distinct recent requests there were,
  // instead of cutting it to zero the instant ANY request lands, keeps
  // indexing progressing under real concurrent load while still yielding
  // most of the pool to active UI requests.
  indexerConcurrencyBudget(maxConcurrency) {
    const now = Date.now();
    const recentCount = this.recentRequestTimestamps.filter(t => now - t < 1500).length;
    if (recentCount === 0) return maxConcurrency; // no one around — full speed
    if (now < this.vipActiveUntil) return 1; // an explicit VIP burst (e.g. connection test) still gets priority
    // 1 request in the window reads as "one person just clicked something"
    // (the old all-or-nothing behavior) — a handful more reads as multiple
    // concurrent users, where indexing should keep making some progress
    // rather than stall until the server goes quiet, which on a shared
    // instance may never happen.
    if (recentCount <= 1) return 0;
    if (recentCount <= 4) return Math.max(1, Math.floor(maxConcurrency / 2));
    return Math.max(1, Math.floor(maxConcurrency / 4));
  }

  // Summarizes current load across every host this pool talks to — backs
  // the "서버 상태" indicator in the UI header so users on a shared server
  // can see for themselves whether it's busy (connections maxed out,
  // requests queued) or has headroom, instead of just noticing things feel
  // slow with no way to tell why.
  getPoolStatus() {
    let totalInUse = 0;
    let totalCapacity = 0;
    let totalQueued = 0;
    const perHost = [];
    for (const [hostKey, hostPool] of this.pools.entries()) {
      const inUse = hostPool.filter(h => h.inUse).length;
      const queued = (this.queues.get(hostKey) || []).length;
      totalInUse += inUse;
      totalCapacity += this.maxPerHost;
      totalQueued += queued;
      perHost.push({ host: hostKey, inUse, capacity: this.maxPerHost, queued });
    }
    return {
      maxPerHost: this.maxPerHost,
      totalInUse,
      totalCapacity,
      totalQueued,
      perHost,
      recentRequestCount: this.recentRequestTimestamps.filter(t => Date.now() - t < 1500).length
    };
  }

  isVIPActive() {
    return Date.now() < this.vipActiveUntil;
  }

  /**
   * Acquire a connection from the pool.
   * @param {Object} config - Server config
   * @param {Object} [options]
   * @param {'vip'|'normal'|'background'} [options.priority='normal']
   * @param {number} [options.timeout=18000]
   * @returns {Promise<{ conn: Client, release: Function, destroy: Function }>}
   */
  async acquire(config, options = {}) {
    const hostKey = getHostKey(config);
    const priority = options.priority || 'normal';
    const timeout = options.timeout || 18000;

    if (priority === 'vip') {
      this.vipActiveUntil = Date.now() + 3500;
      this.notifyUserActive();
    }

    if (!this.pools.has(hostKey)) {
      this.pools.set(hostKey, []);
    }
    if (!this.queues.has(hostKey)) {
      this.queues.set(hostKey, []);
    }
    if (!this.connectingCounts.has(hostKey)) {
      this.connectingCounts.set(hostKey, 0);
    }

    const hostPool = this.pools.get(hostKey);

    // 1. Try finding an idle, healthy connection
    const idleHandle = hostPool.find(h => !h.inUse && h.conn && !h.conn._sock?.destroyed);
    if (idleHandle) {
      idleHandle.inUse = true;
      idleHandle.lastUsed = Date.now();
      return this._makeHandle(idleHandle, hostKey);
    }

    // 2. Check if (connected + in-flight connecting) < maxPerHost
    const inFlight = this.connectingCounts.get(hostKey) || 0;
    if (hostPool.length + inFlight < this.maxPerHost) {
      this.connectingCounts.set(hostKey, inFlight + 1);
      try {
        const conn = await createRawSSHClient(config);
        const handleObj = {
          id: `${hostKey}-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          conn,
          inUse: true,
          lastUsed: Date.now(),
          config
        };

        // Clean removal if connection closes or errors
        conn.once('close', () => this._removeHandle(hostKey, handleObj));
        conn.once('error', () => this._removeHandle(hostKey, handleObj));

        hostPool.push(handleObj);
        return this._makeHandle(handleObj, hostKey);
      } finally {
        const cur = this.connectingCounts.get(hostKey) || 1;
        this.connectingCounts.set(hostKey, Math.max(0, cur - 1));
        this._drainQueue(hostKey, config);
      }
    }

    // 3. Queue request if capacity reached
    return new Promise((resolve, reject) => {
      const queue = this.queues.get(hostKey);
      const timer = setTimeout(() => {
        // Remove from queue on timeout
        const idx = queue.findIndex(q => q.timer === timer);
        if (idx !== -1) queue.splice(idx, 1);
        reject(new Error(`SSH 풀 세션 대기 시간 초과 (${timeout / 1000}초) - 서버(${config.host}) 동시 작업 포화`));
      }, timeout);

      const waiter = {
        resolve: (handleObj) => {
          clearTimeout(timer);
          resolve(this._makeHandle(handleObj, hostKey));
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
        priority,
        timer,
        config
      };

      if (priority === 'vip') {
        // VIP users jump ahead of background workers
        queue.unshift(waiter);
      } else {
        queue.push(waiter);
      }
    });
  }

  _makeHandle(handleObj, hostKey) {
    let released = false;
    return {
      conn: handleObj.conn,
      release: () => {
        if (released) return;
        released = true;
        this._release(hostKey, handleObj);
      },
      destroy: () => {
        if (released) return;
        released = true;
        this._destroyHandle(hostKey, handleObj);
      }
    };
  }

  _release(hostKey, handleObj) {
    handleObj.inUse = false;
    handleObj.lastUsed = Date.now();
    this._drainQueue(hostKey, handleObj.config);
  }

  _drainQueue(hostKey, fallbackConfig) {
    const queue = this.queues.get(hostKey);
    if (!queue || queue.length === 0) return;

    const hostPool = this.pools.get(hostKey) || [];

    // 1. Check if there's an idle connection ready
    const idleHandle = hostPool.find(h => !h.inUse && h.conn && !h.conn._sock?.destroyed);
    if (idleHandle) {
      const vipIdx = queue.findIndex(q => q.priority === 'vip');
      const next = vipIdx !== -1 ? queue.splice(vipIdx, 1)[0] : queue.shift();
      if (next) {
        idleHandle.inUse = true;
        idleHandle.lastUsed = Date.now();
        next.resolve(idleHandle);
        return;
      }
    }

    // 2. If under limit and queue has waiters, spawn a new connection for the next waiter
    const inFlight = this.connectingCounts.get(hostKey) || 0;
    if (hostPool.length + inFlight < this.maxPerHost && queue.length > 0) {
      const vipIdx = queue.findIndex(q => q.priority === 'vip');
      const next = vipIdx !== -1 ? queue.splice(vipIdx, 1)[0] : queue.shift();
      if (!next) return;

      const targetConfig = next.config || fallbackConfig;
      if (!targetConfig) return;

      this.connectingCounts.set(hostKey, inFlight + 1);
      createRawSSHClient(targetConfig)
        .then(conn => {
          const handleObj = {
            id: `${hostKey}-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            conn,
            inUse: true,
            lastUsed: Date.now(),
            config: targetConfig
          };
          conn.once('close', () => this._removeHandle(hostKey, handleObj));
          conn.once('error', () => this._removeHandle(hostKey, handleObj));
          hostPool.push(handleObj);
          next.resolve(handleObj);
        })
        .catch(err => {
          next.reject(err);
        })
        .finally(() => {
          const cur = this.connectingCounts.get(hostKey) || 1;
          this.connectingCounts.set(hostKey, Math.max(0, cur - 1));
          this._drainQueue(hostKey, targetConfig);
        });
    }
  }

  _destroyHandle(hostKey, handleObj) {
    try { handleObj.conn?.end(); } catch (e) {}
    try { handleObj.conn?.destroy(); } catch (e) {}
    this._removeHandle(hostKey, handleObj);
  }

  _removeHandle(hostKey, handleObj) {
    const hostPool = this.pools.get(hostKey);
    if (hostPool) {
      const idx = hostPool.indexOf(handleObj);
      if (idx !== -1) {
        hostPool.splice(idx, 1);
      }
    }
    this._drainQueue(hostKey, handleObj.config);
  }

  _reapIdle() {
    const now = Date.now();
    for (const [hostKey, hostPool] of this.pools.entries()) {
      for (let i = hostPool.length - 1; i >= 0; i--) {
        const h = hostPool[i];
        const isDead = !h.conn || h.conn._sock?.destroyed || !h.conn._sock?.writable;
        if (isDead || (!h.inUse && (now - h.lastUsed > IDLE_TIMEOUT_MS))) {
          // Gracefully close and destroy idle or dead socket
          try { h.conn.end(); } catch (e) {}
          try { h.conn.destroy(); } catch (e) {}
          hostPool.splice(i, 1);
        }
      }
      if (hostPool.length === 0 && (!this.queues.get(hostKey) || this.queues.get(hostKey).length === 0)) {
        this.pools.delete(hostKey);
        this.queues.delete(hostKey);
        this.connectingCounts.delete(hostKey);
      }
    }
  }

  destroyAll() {
    if (this.reaperInterval) clearInterval(this.reaperInterval);
    for (const [_, hostPool] of this.pools.entries()) {
      for (const h of hostPool) {
        try { h.conn.end(); } catch (e) {}
        try { h.conn.destroy(); } catch (e) {}
      }
    }
    this.pools.clear();
    this.queues.clear();
    this.connectingCounts.clear();
  }
}

export const sshPool = new SSHConnectionPool();

// Per-server UP/DOWN health tracking, backing the "서버별 접속 상태" indicator
// in the header and the "이 VOB 서버는 지금 연결이 끊어져 있습니다" staleness
// warning in the VOB-centric views. Deliberately separate from both
// getPoolStatus() (connection-pool LOAD, not reachability) and ssh.js's
// vobServerAffinity/serverMissingVobCache (VOB-locality caches whose
// "missing" state conflates "VOB isn't mounted here" with "host is
// unreachable" — see fetchFileDiffSSH's catch-all, which marks a VOB
// missing on ANY error including connection failures. That ambiguity is
// fine for its own purpose (search-order optimization) but wrong for a
// literal is-this-server-up signal, so this tracks connectivity directly
// instead of trying to repurpose that cache).
class SSHServerHealthMonitor {
  constructor() {
    this.health = new Map(); // hostKey -> { name, host, port, status: 'up'|'down'|'unknown', lastCheckedAt, lastSuccessAt, lastFailureAt, lastError }
    this.timer = null;
  }

  _hostKeyFor(config) {
    return getHostKey(config);
  }

  getStatus(config) {
    return this.health.get(this._hostKeyFor(config)) || null;
  }

  getAllStatuses() {
    return Array.from(this.health.values());
  }

  async _checkOne(config) {
    const hostKey = this._hostKeyFor(config);
    const prev = this.health.get(hostKey);
    const base = {
      name: config.name || config.host,
      host: config.host,
      port: parseInt(config.port, 10) || 22
    };

    // A plain TCP+SSH-handshake connect is enough to prove the server is
    // reachable and speaking SSH — no command execution needed (that would
    // also require valid credentials, which is a separate concern from
    // "is the box up"), and it bypasses sshPool entirely so a health check
    // never consumes one of the limited pooled connection slots real user
    // requests are queuing for.
    try {
      const conn = await createRawSSHClient(config);
      try { conn.end(); } catch (_) {}
      try { conn.destroy(); } catch (_) {}
      this.health.set(hostKey, {
        ...base,
        status: 'up',
        lastCheckedAt: Date.now(),
        lastSuccessAt: Date.now(),
        lastFailureAt: prev?.lastFailureAt ?? null,
        lastError: null
      });
    } catch (err) {
      this.health.set(hostKey, {
        ...base,
        status: 'down',
        lastCheckedAt: Date.now(),
        lastSuccessAt: prev?.lastSuccessAt ?? null,
        lastFailureAt: Date.now(),
        lastError: err.message
      });
    }
  }

  async checkAll(configs) {
    const enabled = (configs || []).filter(c => c && c.host && c.enabled !== false);
    // Drop entries for servers no longer configured so a removed/renamed
    // server doesn't linger forever as a stale "down" badge.
    const liveKeys = new Set(enabled.map(c => this._hostKeyFor(c)));
    for (const key of this.health.keys()) {
      if (!liveKeys.has(key)) this.health.delete(key);
    }
    await Promise.all(enabled.map(c => this._checkOne(c)));
  }

  start(getConfigs, intervalMs = 30000) {
    if (this.timer) return;
    const tick = () => {
      try {
        const configs = getConfigs();
        this.checkAll(configs).catch(() => {});
      } catch (_) {}
    };
    tick(); // first check immediately rather than waiting a full interval
    this.timer = setInterval(tick, intervalMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

export const sshServerHealth = new SSHServerHealthMonitor();
