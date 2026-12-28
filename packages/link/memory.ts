import type { Commands } from '../controller/commands.ts';
import type { Dial } from './client.ts';

/** Connects to a virtual controller in the same program, without a network. */
export const memory = (c: Commands): Dial => async () => (data) => {
  const s = c.open();
  let on = true;
  return {
    // The reply comes later, as it does over a network.
    write: (x) => { queueMicrotask(() => { if (on) data(c.answer(s, x.replace(/\r$/, '')) + '\r'); }); },
    close: () => { on = false; c.end(s); },
  };
};
