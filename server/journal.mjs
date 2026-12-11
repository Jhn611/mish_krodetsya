import { randomUUID } from 'node:crypto';
import { mkdir, open } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const sensitiveKey = /^(authorization|proxyauthorization|.*token|.*password|.*secret|.*apikey|cookie|setcookie|credentials|headers)$/i;

/** A session owns one append-only JSONL file. The promises resolve to false on
 * failure so that the live controller can log without awaiting disk I/O. */
export function createJournal({ source, environment, secret, directory = join(projectRoot, 'logs'), onError }) {
  const safeSource = typeof source === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(source) && !(secret && source.includes(secret))
    ? source : 'game';
  const utc = new Date().toISOString().replace(/:/g, '-');
  const path = join(resolve(directory), safeSource + '-' + utc + '-' + randomUUID() + '.jsonl');
  const file = relative(projectRoot, path).split(sep).join('/');
  const hide = (text) => secret ? text.replaceAll(secret, '[REDACTED]') : text;
  let handle;
  let failed = false;
  let closing;
  let seq = 0;

  function report(error) {
    if (!failed) {
      failed = true;
      const message = hide('Ошибка записи игрового журнала ' + file + ': ' + String(error?.message || error));
      try {
        if (onError) onError(new Error(message));
        else console.error(message);
      } catch {
        console.error(message);
      }
    }
    return false;
  }

  function redact(key, value) {
    if ((secret && key.includes(secret)) || sensitiveKey.test(key.replace(/[-_\s]/g, ''))) return undefined;
    return typeof value === 'string' ? hide(value) : value;
  }

  let pending = mkdir(directory, { recursive: true, mode: 0o700 })
    .then(() => open(path, 'wx', 0o600))
    .then((opened) => { handle = opened; })
    .catch(report);

  function write(type, fields = {}) {
    if (closing || failed) return Promise.resolve(false);
    let line;
    try {
      // Snapshot nested observations now. The planner may reuse them before the disk is ready.
      line = JSON.stringify({
        ...fields, time: new Date().toISOString(), seq: ++seq, source: safeSource, environment, type,
      }, redact) + '\n';
    } catch (error) {
      return Promise.resolve(report(error));
    }
    pending = pending.then(async () => {
      if (failed) return false;
      await handle.writeFile(line, 'utf8');
      return true;
    }).catch(report);
    return pending;
  }

  function close() {
    closing ??= pending.then(async () => {
      if (handle) await handle.close();
      return !failed;
    }).catch(report);
    return closing;
  }
  return { file, write, close };
}
