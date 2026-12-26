type Milestone = { date: string; day: string; text: string };

/** How many are always on the page: the newest ones and the very first. The ones in between fold out. */
export const SHOWN = 8;

const entry = ({ date, day, text }: Milestone) => (
  <li key={date + text}>
    <time dateTime={date}>{day}</time>
    {text}
  </li>
);

/** all: the newest first. */
export default function Milestones({ all }: { all: Milestone[] }) {
  const newest = all.length > SHOWN ? all.slice(0, SHOWN - 1) : all;
  const between = all.slice(newest.length, -1);
  return (
    <ol className="milestones" aria-label="Project milestones">
      {newest.map(entry)}
      {between.length > 0 && (
        <li className="between">
          <details>
            <summary><span className="more">Show {between.length} more {between.length === 1 ? 'milestone' : 'milestones'}</span><span className="fewer">Show fewer milestones</span></summary>
            <ol>{between.map(entry)}</ol>
          </details>
        </li>
      )}
      {all.length > SHOWN && entry(all[all.length - 1])}
    </ol>
  );
}
