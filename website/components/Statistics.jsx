'use client';
import { useEffect, useState } from 'react';
import { summary } from './stats.mjs';

const spans = { 7: 'Last 7 days', 30: 'Last 30 days', all: 'All' };

function Table({ title, rows }) {
  return (
    <>
      <h3>{title}</h3>
      {!rows.length && <p>Nothing counted yet.</p>}
      <dl>
        {rows.map(([label, n]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{n.toLocaleString('en')}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

export default function Statistics() {
  const [totals, set] = useState(null),
    [failed, fail] = useState(false),
    [span, choose] = useState('30');
  useEffect(() => {
    fetch('/api/admin/stats', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(set)
      .catch(() => fail(true));
  }, []);
  if (failed) return <p>The numbers aren’t available right now.</p>;
  if (!totals) return <p>Loading</p>;
  const { counts, visits, first } = summary(totals, span === 'all' ? undefined : Number(span));
  return (
    <>
      <p>
        Counted without IP addresses, so these are visits and downloads, not people. Bots and everyone who opted
        out are left out.
      </p>
      <div className="notice-types" role="group" aria-label="Time span">
        {Object.entries(spans).map(([id, label]) => (
          <button key={id} aria-pressed={span === id} onClick={() => choose(id)}>
            {label}
          </button>
        ))}
      </div>
      <Table title="Visits and downloads" rows={counts} />
      <Table title="Systems of the visitors" rows={visits} />
      {first && <small>Since {first}. Renewed every hour.</small>}
    </>
  );
}
