export const systemNames: Record<string, string> = { windows: 'Windows', mac: 'macOS', linux: 'Linux' };

// The visitor's desktop system, or nothing on a phone, a tablet and anything unknown.
export function detectSystem() {
  const { userAgentData: ua } = navigator as Navigator & {
    userAgentData?: { platform: string; mobile: boolean };
  };
  const platform = ua?.platform || navigator.platform;
  const mobile =
    ua?.mobile ||
    /Android|iPhone|iPad|iPod|CrOS/i.test(navigator.userAgent) ||
    (/Mac/i.test(platform) && navigator.maxTouchPoints > 1);
  if (mobile) return '';
  if (/^Win/i.test(platform)) return 'windows';
  if (/^Mac/i.test(platform)) return 'mac';
  return /^Linux/i.test(platform) && !/arm|aarch/i.test(platform) ? 'linux' : '';
}
