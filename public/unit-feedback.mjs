const stops = {
  spawn: 'вход в спавн закрыт', wall: 'стена', border: 'граница карты',
  collision: 'клетку заняла другая мышь', trap: 'ловушка', teleport: 'телепорт',
  dead: 'гибель', invalid: 'команда отклонена', recalled: 'отзыв',
};
const actions = { turn:'Разворот', rotate:'Разворот', heal:'Лечение', wait:'Ожидание', recall:'Отзыв' };

export function unitOutcome(mouse, previous, move) {
  const parts = [];
  if ((move?.action === 'move' || move?.action === 'dash') && Number.isInteger(move.steps)) {
    const steps = Number.isInteger(move.requested) ? move.steps + '/' + move.requested : String(move.steps);
    parts.push((move.action === 'dash' ? 'Рывок' : 'Шаги') + ' ' + steps);
  } else if (move && actions[move.action]) parts.push(actions[move.action]);
  else if (mouse?.position && previous?.position) {
    const same = mouse.position[0] === previous.position[0] && mouse.position[1] === previous.position[1];
    parts.push(same ? 'Осталась на месте' : 'Сменила клетку');
  }
  if (move?.reason) parts.push(stops[move.reason] || move.reason);
  if (Number.isFinite(mouse?.hp) && Number.isFinite(previous?.hp)) {
    const hp = mouse.hp - previous.hp;
    if (hp) parts.push((hp > 0 ? '+' + hp : '−' + Math.abs(hp)) + ' HP');
  }
  return parts.join(' · ');
}
