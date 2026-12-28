/** Address of the PC in the lab that is connected to the robots. */
const ROBOTS = (import.meta.env.VITE_ROBOT_ADDRESS as string).replace(/\/$/, '');

/**
 * Opens the page of the robot PC and gives it this sign-in. Only a page with exactly this address,
 * in the tab that was opened here, gets it, and only once.
 */
export function openRobots(signIn: () => Promise<{ token: string; refresh: string }>, say: (text: string) => void): void {
  const tab = window.open(`${ROBOTS}/auth/`, '_blank');
  if (!tab) { say('The browser blocked the new tab. Allow pop-ups for this site, then try again.'); return; }
  const slow = setTimeout(() => say('The robot PC has not answered yet. It answers only inside the lab, while its program is running.'), 8000);
  const end = (): void => { clearTimeout(slow); clearTimeout(late); removeEventListener('message', listen); };
  const late = setTimeout(end, 5 * 60_000);
  const listen = (e: MessageEvent): void => {
    const m = e.data as { t?: string; key?: unknown } | null;
    if (e.origin !== ROBOTS || e.source !== tab || m?.t !== 'rv2fr-ready' || typeof m.key !== 'string') return;
    end();
    signIn().then((s) => tab.postMessage({ t: 'rv2fr-sign-in', key: m.key, ...s }, ROBOTS), () => say('Your sign-in could not be renewed. Check your internet connection and try again.'));
  };
  addEventListener('message', listen);
}
