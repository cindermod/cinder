'use client';
import { useSite } from './Site';

// The owner can hide plugins on the admin page. These leave them out of the examples, the links and the number.
export function useShown() {
  const hidden = new Set<string>(useSite().hiddenPlugins);
  return (name: string) => !hidden.has(name);
}

// Shows the children while at least one of the plugins is shown.
export function Shown({ plugins, children }: { plugins: string[]; children: React.ReactNode }) {
  return plugins.some(useShown()) ? children : null;
}

// The same for a page that the owner paused or took out of the navigation: nothing leads to it then.
export function ShownPage({ page, children }: { page: string; children: React.ReactNode }) {
  const { hiddenPages, hiddenNav } = useSite();
  return new Set<string>([...hiddenPages, ...hiddenNav]).has(page) ? null : children;
}

export function PluginLink({ name }: { name: string }) {
  return (
    <Shown plugins={[name]}>
      <a className="textlink" href={'/library#' + name}>
        {name}
      </a>
    </Shown>
  );
}

export function PluginCount({ names }: { names: string[] }) {
  return names.filter(useShown()).length;
}
