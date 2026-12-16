import { useEffect, useState } from 'react';
import { sendPresenceHeartbeat, fetchPresenceCount } from '../services/api';

const HEARTBEAT_INTERVAL_MS = 15000; // must stay well under server's PRESENCE_STALE_MS (30s)
const COUNT_POLL_INTERVAL_MS = 10000;

// sessionStorage (not localStorage): per the user's own call, "접속자 수"
// counts open tabs/windows, not distinct people — sessionStorage is already
// scoped per-tab (a new tab, even to the same URL, gets its own sessionStorage),
// so reusing it as the identity source means no extra bookkeeping to tell
// tabs apart.
function getOrCreateSessionId(): string {
  const key = 'mantis_presence_session_id';
  let id = sessionStorage.getItem(key);
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}_${Math.random().toString(36).slice(2)}`);
    sessionStorage.setItem(key, id);
  }
  return id;
}

// Sends this tab's own heartbeat on an interval (so the server keeps
// counting it as "open") and polls back the server's current count of all
// such still-fresh sessions — this server is shared over the LAN by
// multiple people pointing their browser/app at the same host:port (see
// server/index.js's presence routes), so this count reflects everyone, not
// just this machine.
export function usePresence(): number | null {
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    const sessionId = getOrCreateSessionId();
    let cancelled = false;

    const heartbeat = () => {
      sendPresenceHeartbeat(sessionId).catch(() => {});
    };
    const pollCount = () => {
      fetchPresenceCount()
        .then(res => { if (!cancelled && res.ok) setCount(res.count); })
        .catch(() => {});
    };

    heartbeat();
    pollCount();
    const heartbeatTimer = setInterval(heartbeat, HEARTBEAT_INTERVAL_MS);
    const pollTimer = setInterval(pollCount, COUNT_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(heartbeatTimer);
      clearInterval(pollTimer);
    };
  }, []);

  return count;
}
