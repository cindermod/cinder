'use client';
import { useEffect } from 'react';

export default function Moved({ to }: { to: string }) {
  useEffect(() => location.replace(location.hash === '#themes' ? '/install#themes' : to), [to]);
  return null;
}
