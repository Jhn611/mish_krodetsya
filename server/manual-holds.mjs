import { checkStep } from './orders.mjs';

const leaseMs = 1500;
const clientFormat = /^[a-z0-9-]{16,64}$/i;

// Sequence numbers also cover releases arriving before a delayed press.
// Tap and hold have independent sequences so releasing a quick tap keeps its first step.
function acceptSequence(sequences, { clientId, seq }) {
  if (typeof clientId !== 'string' || !clientFormat.test(clientId) || !Number.isSafeInteger(seq) || seq < 1)
    throw new Error('Некорректный идентификатор ручного ввода.');
  if (seq <= (sequences.get(clientId) ?? 0)) return false;
  sequences.set(clientId, seq);
  return true;
}

export class ManualHolds {
  #leases = new Map();
  #sequences = new Map();
  #tapSequences = new Map();

  acceptTap(input) {
    return input.clientId === undefined && input.seq === undefined || acceptSequence(this.#tapSequences, input);
  }

  update(input, arenaTurn, now) {
    const { clientId, mouseId, delta, renew, roundId } = input;
    if (delta !== null) checkStep(delta);
    if (!acceptSequence(this.#sequences, input)) return false;
    const lease = this.#leases.get(mouseId);
    if (delta === null) {
      return lease?.clientId === clientId && this.#leases.delete(mouseId);
    }
    if (renew) {
      if (lease?.clientId !== clientId || lease.roundId !== roundId || lease.until <= now ||
          lease.delta[0] !== delta[0] || lease.delta[1] !== delta[1])
        throw new Error('Удержание завершено. Отпустите кнопку и нажмите снова.');
      lease.until = now + leaseMs;
      return true;
    }
    for (const [id, prior] of this.#leases) if (prior.clientId === clientId) this.#leases.delete(id);
    this.#leases.set(mouseId, { clientId, delta, roundId, fromTurn: arenaTurn + 1, until: now + leaseMs });
    return true;
  }

  forget(id) { this.#leases.delete(id); }
  clear() { this.#leases.clear(); }

  steps(arena, now) {
    const result = Object.create(null);
    for (const [id, lease] of this.#leases) {
      if (lease.until <= now || lease.roundId !== arena.roundId || !arena.mice.some(m => m.id === id && m.hp !== 0))
        this.#leases.delete(id);
      else if (arena.turnNo >= lease.fromTurn) result[id] = lease.delta;
    }
    return result;
  }
}
