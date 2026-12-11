// Jury IDs identify mice for one expedition. Display numbers follow their first observation.
export function updateRoster(roster, arena) {
  const mice = arena.mice || [];
  const present = new Set(mice.map(m => m.id));
  if (mice.length && !roster.some(entry => entry.status === 'active' && present.has(entry.id))) roster = [];
  const moves = new Map((arena.moves || []).map(move => [move.mouseId, move]));
  const next = roster.map(entry => {
    if (present.has(entry.id)) return { id: entry.id, status: 'active' };
    if (entry.status !== 'active') return entry;
    const move = moves.get(entry.id);
    const status = move?.action === 'recall' || move?.reason === 'recalled' ? 'recalled'
      : move?.alive === false ? 'dead' : move?.alive === true ? 'evacuated' : 'absent';
    return { id: entry.id, status };
  });
  const seen = new Set(next.map(entry => entry.id));
  for (const { id } of mice) if (!seen.has(id)) next.push({ id, status: 'active' });
  return next;
}
