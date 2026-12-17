import React, { useEffect, useState } from 'react';
import { WifiOff } from 'lucide-react';
import { fetchVobServerStatus } from '../services/api';

interface VobServerStatusWarningProps {
  vob: string | null | undefined;
}

// Shown when a selected VOB's last-known ClearCase server has lost
// connectivity — tells the user the data they're looking at may not reflect
// recent check-ins, instead of silently showing (possibly stale) cached
// results with no indication anything is wrong. Looks up affinity + health
// fresh per VOB rather than relying on the header's periodic poll alone,
// since that poll only covers currently-configured servers in aggregate —
// this ties the warning to the SPECIFIC server this VOB actually resolves to.
export const VobServerStatusWarning: React.FC<VobServerStatusWarningProps> = ({ vob }) => {
  const [downServers, setDownServers] = useState<string[]>([]);

  useEffect(() => {
    if (!vob) {
      setDownServers([]);
      return;
    }
    let cancelled = false;
    fetchVobServerStatus(vob)
      .then(res => {
        if (cancelled || !res.ok) return;
        setDownServers(res.servers.filter(s => s.status === 'down').map(s => s.name));
      })
      .catch(() => {
        if (!cancelled) setDownServers([]);
      });
    return () => { cancelled = true; };
  }, [vob]);

  if (downServers.length === 0) return null;

  return (
    <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
      <WifiOff className="w-4 h-4 shrink-0 mt-0.5" />
      <span>
        <span className="font-bold">{downServers.join(', ')}</span> 서버의 연결이 끊어져 있습니다.
        이 VOB의 데이터가 최신 상태가 아닐 수 있으니 유의하세요.
      </span>
    </div>
  );
};
