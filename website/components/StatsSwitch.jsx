'use client';
import { useEffect, useState } from 'react';

// The server reads this cookie and leaves the browser out of its counters. It is only set for that wish.
const off = 'cinder_stats=off';

export default function StatsSwitch() {
  const [state, set] = useState(null);
  useEffect(() => {
    const asked = navigator.doNotTrack === '1' || navigator.globalPrivacyControl === true;
    set(asked ? 'browser' : document.cookie.split(/;\s*/).includes(off) ? 'off' : 'on');
  }, []);
  function change(counted) {
    document.cookie = counted
      ? 'cinder_stats=; Path=/; Max-Age=0; Secure; SameSite=Lax'
      : off + '; Path=/; Max-Age=34560000; Secure; SameSite=Lax';
    set(document.cookie.split(/;\s*/).includes(off) ? 'off' : 'on');
  }
  if (state === 'browser')
    return (
      <p>
        <strong>You aren’t counted.</strong> Your browser asks sites not to track you, and we respect that.
      </p>
    );
  return (
    <label className="stats-switch">
      <input
        type="checkbox"
        role="switch"
        disabled={!state}
        checked={state === 'on'}
        onChange={(e) => change(e.target.checked)}
      />
      Count my visits and downloads in this browser
    </label>
  );
}
