'use client';
import { useState } from 'react';
export default function Wave() {
  const [draft, setDraft] = useState('Morning everyone o/');
  const [wave, setWave] = useState('👋');
  return (
    <div className="wave-demo">
      <label>
        Draft
        <input
          id="wave-draft"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={120}
        />
      </label>
      <label>
        Replace <code>o/</code> with
        <input id="wave-text" value={wave} onChange={(e) => setWave(e.target.value)} maxLength={24} />
      </label>
      <div>
        Message preview<output htmlFor="wave-draft wave-text">{draft.replaceAll('o/', wave)}</output>
      </div>
    </div>
  );
}
