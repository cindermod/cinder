// Something that comes later in a moving example. Its room opens and closes with it, so there is never a hole before.
export default function Opens({ className = '', children }: { className?: string; children: React.ReactNode }) {
  return (
    <div className={'opens ' + className}>
      <div>{children}</div>
    </div>
  );
}
