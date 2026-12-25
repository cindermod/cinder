export default function Message({
  who,
  time,
  className = '',
  children,
}: {
  who: 'Ada' | 'Sam';
  time: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={'message ' + className}>
      <i data-who={who}>{who[0]}</i>
      <p>
        <b>{who}</b>
        <time>{time}</time>
      </p>
      <div>{children}</div>
    </div>
  );
}
