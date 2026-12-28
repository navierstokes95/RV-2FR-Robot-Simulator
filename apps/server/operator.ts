/** A turn at a robot lasts this long at most. */
export const TURN_MS = 12 * 3600_000;

/** One open window of a person. */
export interface Person { id: number; email: string }
export interface Operator extends Person { until: number }
interface Turn { operator: Operator | null; waiting: Person[] }

/**
 * Decides who may move which robot: one person per robot, and one robot per person.
 * Nobody operates before somebody at the station has unlocked the robot for them.
 */
export class Desk {
  private readonly turns = new Map<number, Turn>();
  private readonly ended: (robot: number, who: Operator, reason: string) => void;
  private readonly clock: () => number;

  /** `ended` must stop the robot. It is called for every end of a turn, whatever the reason. */
  constructor(robots: number[], ended: (robot: number, who: Operator, reason: string) => void, clock: () => number = Date.now) {
    for (const r of robots) this.turns.set(r, { operator: null, waiting: [] });
    this.ended = ended; this.clock = clock;
  }
  private turn(robot: number): Turn { const t = this.turns.get(robot); if (!t) throw new Error('Unknown robot'); return t; }
  operator(robot: number): Operator | null { return this.turn(robot).operator; }
  waiting(robot: number): readonly Person[] { return this.turn(robot).waiting; }
  /** The robot that this window operates. */
  operates(id: number): number | null { for (const [r, t] of this.turns) if (t.operator?.id === id) return r; return null; }

  ask(robot: number, p: Person): void {
    const mine = this.turn(robot);
    for (const [r, t] of this.turns) {
      if (t.operator?.email === p.email) throw new Error(`You already operate Robot ${r}. Finish there first.`);
      if (t.waiting.some((x) => x.email === p.email)) throw new Error(`You are already waiting for Robot ${r}.`);
    }
    mine.waiting.push({ id: p.id, email: p.email });
  }
  /** Somebody at the station gives the robot to a waiting person for some time [ms], at most until `last`. */
  unlock(robot: number, id: number, time = TURN_MS, last = Infinity): void {
    const t = this.turn(robot), p = t.waiting.find((x) => x.id === id);
    if (t.operator) throw new Error(`${t.operator.email} still operates this robot. Lock it first.`);
    if (!p) throw new Error('This person is no longer waiting');
    t.waiting = t.waiting.filter((x) => x !== p);
    t.operator = { ...p, until: Math.min(this.clock() + Math.min(time, TURN_MS), last) };
  }
  /** Ends the turn at one robot. */
  end(robot: number, reason: string): void {
    const t = this.turn(robot), o = t.operator;
    if (!o) return;
    t.operator = null;
    this.ended(robot, o, reason);
  }
  /** The window is closed or may not operate any more: ends its turn and leaves every waiting list. */
  leave(id: number, reason: string): void {
    for (const [r, t] of this.turns) { t.waiting = t.waiting.filter((x) => x.id !== id); if (t.operator?.id === id) this.end(r, reason); }
  }
  /** Ends turns that lasted too long. */
  tick(): void { for (const [r, t] of this.turns) if (t.operator && t.operator.until <= this.clock()) this.end(r, 'The time is over'); }
}
