import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));

test('a deployment starts idle, and jury requests use the configured token or an operator override', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'datsescape-deploy-'));
  const cleanups = [() => rm(directory, { recursive: true, force: true })];
  t.after(async () => { for (const cleanup of cleanups.reverse()) await cleanup(); });
  for (const name of ['server.mjs', 'server', 'game', 'public']) {
    await cp(join(project, name), join(directory, name), { recursive: true });
  }

  const serverToken = 'test-deployment-token';
  const operatorToken = 'test-operator-token';
  const calls = [];
  const jury = http.createServer((req, res) => {
    const key = req.headers['x-auth-token'];
    const who = key === serverToken ? 'deployment' : key === operatorToken ? 'operator' : 'unknown';
    calls.push([req.url, who]);
    req.resume();
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/rounds') res.end(JSON.stringify({ rounds: [] }));
    else if (req.url === '/api/arena') res.end(JSON.stringify({ roundId: 'fixture-' + who, turnNo: 1, nextTurnIn: 10,
      mice:[{id:'m',position:[0,0],hp:100,facing:'right'}], cells:[[0,0],[1,0]], coins:[[1,0,1]] }));
    else if (req.url === '/api/move') res.end('{}');
    else { res.statusCode = 404; res.end('{}'); }
  });
  jury.listen(0, '127.0.0.1');
  await once(jury, 'listening');
  cleanups.push(() => { jury.closeAllConnections(); jury.close(); });

  // Redirect every outgoing jury request before LiveSession imports the built-in request function.
  const preload = `
    import https from 'node:https';
    import http from 'node:http';
    import { syncBuiltinESMExports } from 'node:module';
    https.request = (url, options, callback) =>
      http.request('http://127.0.0.1:${jury.address().port}' + new URL(url).pathname, options, callback);
    syncBuiltinESMExports();
  `;
  const portProbe = http.createServer();
  portProbe.listen(0, '127.0.0.1');
  await once(portProbe, 'listening');
  const port = portProbe.address().port;
  await new Promise(resolve => portProbe.close(resolve));
  const processHandle = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload), 'server.mjs'], {
    cwd: directory,
    env: { ...process.env, PORT: String(port), DATS_TEAM_TOKEN: serverToken },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = once(processHandle, 'exit');
  cleanups.push(async () => { processHandle.kill(); await exited; });
  await Promise.race([once(processHandle.stdout, 'data'), exited.then(() => { throw new Error('Console exited before startup'); })]);

  async function control(action, payload) {
    const init = payload && {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    };
    const response = await fetch(`http://127.0.0.1:${port}/control/${action}`, init);
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.ok(!text.includes(serverToken) && !text.includes(operatorToken), 'the HTTP response must not contain credentials');
    return JSON.parse(text);
  }

  const idle = await control('state');
  assert.equal(idle.running, false);
  assert.equal(idle.requests, 0);
  assert.equal(idle.hasDefaultToken, true);
  assert.deepEqual(calls, []);

  await control('info', { resource: 'rounds', environment: 'test' });
  await control('info', { resource: 'rounds', environment: 'test', token: operatorToken });
  assert.deepEqual(calls, [['/api/rounds', 'deployment'], ['/api/rounds', 'operator']]);

  for (const [token, who] of [['', 'deployment'], [operatorToken, 'operator']]) {
    calls.length = 0;
    assert.equal((await control('start', { environment: 'test', token })).running, true);
    const deadline = Date.now() + 3000;
    while (!(await control('state')).movesSent) {
      assert.ok(Date.now() < deadline, 'the mock jury should receive a move');
      await delay(30);
    }
    await control('stop', {});
    assert.deepEqual(calls, [['/api/arena', who], ['/api/move', who]]);
  }
});
