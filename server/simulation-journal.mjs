const sessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const modes = new Set(['balanced', 'cautious', 'evacuate']);

function validTurn(body) {
  const { seed, maxTurns, turnNo, roundId, command, mode } = body;
  return Number.isInteger(seed) && seed >= 0 && seed <= 2147483647 &&
    Number.isInteger(maxTurns) && maxTurns >= 1 && maxTurns <= 2000 &&
    Number.isInteger(turnNo) && turnNo >= 1 && turnNo <= maxTurns &&
    roundId === 'training-' + seed && command?.roundId === roundId && command.turnNo === turnNo &&
    Array.isArray(command.mice) && modes.has(mode) && typeof body.centerKnown === 'boolean' &&
    typeof body.done === 'boolean' && body.stats && typeof body.stats === 'object' &&
    ['moves', 'trapEvents', 'events', 'decisions', 'mice'].every(name => Array.isArray(body[name]));
}

export function createSimulationJournalReceiver(createJournal) {
  const sessions = new Map();

  async function append(session, type, fields) {
    if (!await session.journal.write(type, fields)) {
      throw new Error('Не удалось записать журнал симуляции на диск.');
    }
  }

  async function receive(session, body) {
    const { journal } = session;
    const { roundId, turnNo, seed, maxTurns, centerKnown, mode, done } = body;
    if (body.kind === 'end') {
      if (!session.closed) {
        await append(session, 'session.end', { roundId: session.roundId, turnNo: session.lastTurn, reason: 'reset' });
        await journal.close();
        session.closed = true;
      }
      return { file: journal.file };
    }
    if (roundId !== session.roundId || maxTurns !== session.maxTurns) throw new Error('Сценарий журнала изменился.');
    if (turnNo <= session.lastTurn) return { file: journal.file }; // Acknowledgement lost on the way back.
    if (session.closed || (session.lastTurn && turnNo !== session.lastTurn + 1)) {
      throw new Error('Нарушен порядок записи ходов симуляции.');
    }
    if (!session.lastTurn) await append(session, 'session.start', { roundId, turnNo, seed, maxTurns, mode, centerKnown });
    const { command, decisions, moves, trapEvents, events, mice, stats, waypoint, playedAt, actor } = body;
    await append(session, 'turn', {
      roundId, turnNo, playedAt, seed, mode, waypoint, centerKnown, actor,
      command, decisions, moves, trapEvents, events, mice, stats, done,
    });
    if (done) {
      await append(session, 'session.end', { roundId, turnNo, reason: 'finished', stats });
      await journal.close();
      session.closed = true;
    }
    session.lastTurn = turnNo;
    return { file: journal.file };
  }

  return {
    async accept(body) {
      if (!body || typeof body.sessionId !== 'string' || !sessionIdPattern.test(body.sessionId) ||
        (body.kind !== 'end' && (body.kind !== 'turn' || !validTurn(body)))) {
        throw new Error('Некорректная запись журнала симуляции.');
      }
      const { sessionId } = body;
      let session = sessions.get(sessionId);
      if (!session) {
        if (body.kind === 'end') return { file: null };
        session = { journal: createJournal({ source: 'simulation' }), roundId: body.roundId,
          maxTurns: body.maxTurns, lastTurn: 0, closed: false, pending: Promise.resolve(), timeout: null };
        sessions.set(sessionId, session);
      }
      clearTimeout(session.timeout);
      // A browser may disappear without sending an end event. Release its journal after inactivity.
      session.timeout = setTimeout(() => {
        sessions.delete(sessionId);
        void session.pending.then(() => session.journal.close());
      }, 6 * 60 * 60 * 1000).unref();
      const written = session.pending.then(() => receive(session, body));
      session.pending = written.catch(() => {});
      return written;
    },
  };
}
