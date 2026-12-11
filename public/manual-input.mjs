const deltas = { up:[0,-1], right:[1,0], down:[0,1], left:[-1,0] };
const keys = { ArrowUp:'up', KeyW:'up', ArrowRight:'right', KeyD:'right', ArrowDown:'down', KeyS:'down', ArrowLeft:'left', KeyA:'left' };
const editable = 'textarea, select, input:not([type=checkbox]), [contenteditable=true], dialog';

function pageId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-');
}

function sameMouse(a, b) {
  return b && a.mouseId === b.mouseId && a.roundId === b.roundId && a.environment === b.environment &&
    a.session === b.session && b.turnNo >= a.turnNo;
}

export function createManualInput({ context, post, changed, accepted, failed, clientId = pageId(),
  setTimer = setTimeout, clearTimer = clearTimeout }) {
  let active = null, seq = 0, latestStep = 0;
  function payload(at, delta) {
    return { mouseId: at.mouseId, roundId: at.roundId, turnNo: at.turnNo, clientId, seq: ++seq, delta };
  }
  function cancel(source) {
    if (!active || (source !== undefined && source !== active.source)) return;
    const ended = active;
    active = null;
    clearTimer(ended.timer);
    if (ended.opened) {
      // A release can overtake an in-flight renewal. Its higher sequence
      // number also closes the lease on the server in that case.
      void post('manual-hold', payload(ended.context, null), true).catch(() => {});
    }
    changed();
  }
  function check() {
    if (active && !sameMouse(active.context, context())) cancel();
  }
  async function hold(gesture) {
    if (active !== gesture) return;
    const now = context();
    if (!sameMouse(gesture.context, now)) { cancel(); return; }
    gesture.context = now;
    const body = payload(now, deltas[gesture.direction]);
    if (gesture.opened) body.renew = true;
    gesture.opened = true;
    try {
      await post('manual-hold', body);
      if (active !== gesture) return;
      if (!gesture.holding) { gesture.holding = true; changed(); }
      // Only one heartbeat in flight. Lost connectivity lets the server lease expire.
      gesture.timer = setTimer(() => void hold(gesture), 500);
    } catch (error) {
      if (active !== gesture) return;
      cancel();
      failed(error);
    }
  }
  function press(source, direction) {
    if (!Object.hasOwn(deltas, direction)) return false;
    const now = context();
    if (!now) return false;
    if (active?.source === source) return true;
    cancel();
    const gesture = { source, direction, context: now, ready: false, acknowledged: false, opened: false, holding: false };
    active = gesture;
    changed();
    const step = payload(now, deltas[direction]);
    latestStep = step.seq;
    gesture.timer = setTimer(() => {
      gesture.ready = true;
      if (gesture.acknowledged) void hold(gesture);
    }, 320);
    void post('manual', step).then(state => {
      if (step.seq === latestStep && sameMouse(now, context())) accepted(state, step);
      if (active !== gesture) return;
      gesture.acknowledged = true;
      if (gesture.ready) void hold(gesture);
    }).catch(error => {
      if (active === gesture) cancel();
      if (step.seq === latestStep && sameMouse(now, context())) failed(error);
    });
    return true;
  }
  return { press, cancel, check, get direction() { return active?.direction; }, get holding() { return !!active?.holding; } };
}

export function bindManualInput(input, pad, doc = document, view = window) {
  const buttonAt = target => target?.closest?.('[data-direction]');
  const blockedKeys = e => doc.hidden || e.altKey || e.ctrlKey || e.metaKey ||
    !!e.target?.closest?.(editable) || !!doc.querySelector('dialog[open]');
  doc.addEventListener('keydown', e => {
    if (blockedKeys(e)) return;
    const button = buttonAt(e.target);
    const direction = keys[e.code] || (button && ['Enter', 'Space'].includes(e.code) ? button.dataset.direction : null);
    if (!direction) return;
    if (e.repeat) {
      if (input.direction) e.preventDefault();
      return;
    }
    if (input.press(e.code, direction)) e.preventDefault();
  });
  view.addEventListener('keyup', e => input.cancel(e.code), true);
  pad.addEventListener('pointerdown', e => {
    const button = buttonAt(e.target);
    if (!button || button.disabled || doc.hidden || e.button !== 0 || e.isPrimary === false) return;
    if (!input.press(e.pointerId, button.dataset.direction)) return;
    e.preventDefault();
    button.focus({preventScroll: true});
    button.setPointerCapture(e.pointerId);
  });
  view.addEventListener('pointerup', e => input.cancel(e.pointerId), true);
  view.addEventListener('pointercancel', e => input.cancel(e.pointerId), true);
  pad.addEventListener('lostpointercapture', e => input.cancel(e.pointerId));
  pad.addEventListener('click', e => {
    // Keyboard shortcuts and pointers already emitted a step on press. Keep
    // programmatic/assistive activation working even without pointer events.
    const button = buttonAt(e.target);
    if (e.detail === 0 && button && !button.disabled && !doc.hidden && input.press('activate', button.dataset.direction))
      input.cancel('activate');
  });
  view.addEventListener('blur', () => input.cancel());
  view.addEventListener('pagehide', () => input.cancel());
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) input.cancel(); });
  doc.addEventListener('focusin', e => { if (e.target?.closest?.(editable)) input.cancel(); });
}
