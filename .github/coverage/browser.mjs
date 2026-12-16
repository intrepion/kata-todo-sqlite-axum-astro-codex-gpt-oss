import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import coverageLibrary from 'istanbul-lib-coverage';
const { createCoverageMap } = coverageLibrary;
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

async function until(predicate, label) {
  const deadline = Date.now() + 15000;
  let lastError;
  while (Date.now() < deadline) {
    try { if (await predicate()) return; } catch (error) { lastError = error; }
    await delay(100);
  }
  throw new Error('Timed out: ' + label, { cause: lastError });
}

const portOverride = process.env.COVERAGE_WEB_PORT ?? '4321';
assert.match(portOverride, /^[0-9]{1,5}$/);
assert.ok(Number(portOverride) > 0 && Number(portOverride) <= 65535);
const origin = 'http://127.0.0.1:' + portOverride;
const profile = await mkdtemp(join(tmpdir(), 'gpt-oss-browser-'));
const chrome = spawn(process.env.CHROME, [
  '--headless=new', ...(process.env.GITHUB_ACTIONS === 'true' ? ['--no-sandbox'] : []),
  '--disable-background-networking',
  '--disable-component-update', '--disable-sync', '--no-first-run',
  '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
  '--user-data-dir=' + profile, 'about:blank',
], { stdio: 'ignore' });
let socket;
try {
  let port;
  await until(async () => {
    port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0];
    return !!port;
  }, 'Chrome debugging port');
  const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const page = targets.find(target => target.type === 'page');
  assert.ok(page, 'Chrome page');
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebSocket timeout')), 5000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let nextId = 0;
  async function send(method, params = {}) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      function onMessage(event) {
        const value = JSON.parse(event.data);
        if (value.id !== id) return;
        clearTimeout(timer);
        socket.removeEventListener('message', onMessage);
        if (value.error) { reject(new Error(JSON.stringify(value.error))); return; }
        resolve(value.result);
      }
      const timer = setTimeout(() => {
        socket.removeEventListener('message', onMessage);
        reject(new Error('CDP command timed out: ' + method));
      }, 5000);
      socket.addEventListener('message', onMessage);
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const response = await send('Runtime.evaluate', { expression, returnByValue: true });
    if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails));
    return response.result.value;
  }
  async function tasks() {
    const response = await fetch(origin + '/api/tasks');
    assert.ok(response.ok);
    return response.json();
  }

  await send('Page.navigate', { url: origin + '/' });
  const ready = () => evaluate("document.querySelector('.task-form button')?.disabled === false");
  await until(ready, 'hydrated To Do form');
  assert.match(await evaluate("document.querySelector('h1').textContent"), /To.*Do List/);
  assert.deepEqual(await tasks(), []);
  async function fill(title, description) {
    await evaluate(`(() => {
      const title = document.querySelector('input[placeholder="New task"]');
      title.value = ${JSON.stringify(title)}; title.dispatchEvent(new Event('input', {bubbles:true}));
      const description = document.querySelector('textarea');
      description.value = ${JSON.stringify(description)}; description.dispatchEvent(new Event('input', {bubbles:true}));
      document.querySelector('form').requestSubmit();
    })()`);
  }
  const items = () => evaluate("document.querySelectorAll('.task-item').length");
  await fill('   ', '');
  assert.deepEqual(await tasks(), []);
  await fill('Browser verification task', 'Exact draft browser check');
  await until(async () => (await items()) === 1 && await ready(), 'create through page');
  await fill('Second browser task', '');
  await until(async () => (await items()) === 2 && await ready(), 'create without optional description');
  let saved = await tasks();
  assert.equal(saved.length, 2);
  assert.equal(saved[0].description, 'Exact draft browser check');
  assert.equal(saved[0].completed, false);
  assert.equal(saved[1].description, null);
  // Hold the first network send so a queued submit/change/click is processed
  // while the UI is disabled. Only the original update may reach the API.
  await evaluate(`(() => {
    const original = XMLHttpRequest.prototype.send;
    const held = [];
    XMLHttpRequest.prototype.send = function (...args) {
      held.push(() => original.apply(this, args));
    };
    window.heldTaskRequests = held;
    window.releaseTaskRequest = () => {
      XMLHttpRequest.prototype.send = original;
      for (const send of held) send();
    };
    const [first, second] = document.querySelectorAll('.task-item');
    first.querySelector('input').click();
    second.querySelector('input').checked = true;
    second.querySelector('input').dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('form').dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
  })()`);
  assert.equal(await evaluate("window.heldTaskRequests.length"), 1);
  assert.equal(await ready(), false);
  assert.equal(await evaluate("document.querySelectorAll('.task-item button')[1].disabled"), true);
  assert.equal(await evaluate("document.querySelectorAll('.task-item input')[1].checked"), false);
  assert.deepEqual(await tasks(), saved);
  await evaluate("window.releaseTaskRequest()");
  await until(async () => await ready() && await evaluate("document.querySelector('.task-item input')?.checked === true"), 'mark task complete via page');
  saved = await tasks();
  assert.equal(saved[0].completed, true);
  assert.equal(saved.length, 2);
  assert.equal(saved[1].completed, false);

  // Leave the persisted record alone, but simulate one browser transport failure.
  await evaluate("window.previousXHR = XMLHttpRequest.prototype.send; XMLHttpRequest.prototype.send = function() { queueMicrotask(() => this.dispatchEvent(new ProgressEvent('error'))); };");
  await evaluate("document.querySelector('.task-item input').click()");
  await until(() => evaluate("document.querySelector('[role=alert]')?.textContent === 'Could not update the task.'"), 'render network error and keep checkbox state');
  assert.equal(await evaluate("document.querySelector('.task-item input').checked"), true);
  await evaluate("XMLHttpRequest.prototype.send = window.previousXHR;");

  const coverage = createCoverageMap({});
  async function collect() {
    const data = await evaluate("globalThis.__coverage__");
    assert.ok(data, 'authored Istanbul counters');
    coverage.merge(data);
  }
  await collect();
  const initialDocument = await evaluate('performance.timeOrigin');
  await send('Page.reload');
  await until(async () => (await evaluate('performance.timeOrigin')) !== initialDocument
    && (await evaluate("document.querySelector('.task-item input')?.checked === true")), 'completed task persisted after reload');
  await evaluate("document.querySelector('.task-item button').click()");
  await until(async () => (await items()) === 1 && await ready(), 'delete first task');
  await evaluate("document.querySelector('.task-item button').click()");
  await until(async () => (await items()) === 0 && await ready(), 'delete second task');
  assert.deepEqual(await tasks(), []);
  await collect();
  const audited = ['web/web/src/components/TaskList.tsx', 'web/web/src/lib/api.ts'];
  assert.deepEqual(coverage.files().sort(), audited, 'all and only executable browser modules');
  const counts = { lines: [0, 0], branches: [0, 0] };
  for (const path of audited) {
    const summary = coverage.fileCoverageFor(path).toSummary();
    console.log(path, summary);
    const { b: hits, branchMap } = coverage.fileCoverageFor(path).data;
    for (const [id, outcomes] of Object.entries(hits)) {
      for (const [index, count] of outcomes.entries()) {
        if (!count) {
          const { line, column } = branchMap[id].locations[index].start;
          console.log(`Uncovered branch ${path}:${line}:${column + 1}`);
        }
      }
    }
    for (const name of Object.keys(counts)) {
      counts[name][0] += summary[name].covered;
      counts[name][1] += summary[name].total;
    }
  }
  assert.ok(counts.branches[1] > 0, 'authored branch counters are present');
  await writeFile(process.argv[2], JSON.stringify(counts));
  console.log('Passed: hydrated browser task flows and error recovery against Axum/SQLite.');
} finally {
  socket?.close();
  if (chrome.exitCode === null) {
    chrome.kill();
    await Promise.race([new Promise(resolve => chrome.once('exit', resolve)), delay(2000)]);
  }
  await rm(profile, { recursive: true, force: true });
}