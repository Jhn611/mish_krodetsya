const profiles = new Set(['balanced', 'cautious', 'evacuate']);
const commands = new Set(['auto', 'coins', 'escape', 'split', 'fight', 'explore', 'gather']);
function checkCommand(value) {
  if (!commands.has(value)) throw new Error('Неизвестный приказ.');
}

function checkMode(mode) {
  if (!profiles.has(mode)) throw new Error('Неизвестный профиль.');
}
function checkPoint(point) {
  if (point !== null && !(Array.isArray(point) && point.length === 2 && point.every(Number.isSafeInteger)))
    throw new Error('Проверьте координаты.');
}
function checkFlag(value) {
  if (typeof value !== 'boolean') throw new Error('Требуется включить или выключить инструкцию.');
}
function fields(body, validators) {
  const result = {};
  for (const [name, check] of Object.entries(validators)) {
    if (!Object.hasOwn(body, name)) continue;
    check(body[name]);
    result[name] = body[name];
  }
  return result;
}
export function teamOptions(body = {}, starting = false) {
  const options = fields(body, {
    mode: checkMode, command: checkCommand, waypoint: checkPoint, exit: checkPoint, escort: checkFlag, formation: checkFlag,
    turnLimit(value) {
      if (!Number.isSafeInteger(value) || value < 1) throw new Error('Проверьте длительность раунда.');
    },
  });
  return starting ? { mode: 'balanced', waypoint: null, exit: null, turnLimit: 900, ...options } : options;
}
export function personalOptions(body) {
  return fields(body, {
    mode: value => { if (value !== null) checkMode(value); },
    command: value => { if (value !== null) checkCommand(value); },
    waypoint: checkPoint, manual: checkFlag,
  });
}
export function checkStep(delta) {
  if (!Array.isArray(delta) || delta.length !== 2 || !delta.every(Number.isInteger) ||
      Math.abs(delta[0]) + Math.abs(delta[1]) !== 1) throw new Error('Выберите один шаг по горизонтали или вертикали.');
}
