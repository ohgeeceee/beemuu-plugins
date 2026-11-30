const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
let importSequence = 0;

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.style = {};
    this.value = '';
    this.disabled = false;
    this._text = '';
    this._elements = new Map();
  }

  set innerHTML(value) {
    this._innerHTML = String(value);
    this._elements.clear();
    for (const match of this._innerHTML.matchAll(/id="([^"]+)"/g)) {
      this._elements.set(match[1], new FakeElement('div'));
    }
  }

  get innerHTML() { return this._innerHTML || ''; }

  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }

  get textContent() {
    return this._text + this.children.map(child => child.textContent).join('');
  }

  querySelector(selector) {
    return selector.startsWith('#') ? this._elements.get(selector.slice(1)) || null : null;
  }

  appendChild(child) {
    this.children.push(child);
    return child;
  }

  append(...children) { this.children.push(...children); }

  replaceChildren(...children) {
    this._text = '';
    this.children = [...children];
  }
}

function storageFrom(entries = {}) {
  const values = new Map(Object.entries(entries));
  return {
    values,
    async getItem(key) { return values.has(key) ? values.get(key) : null; },
    async setItem(key, value) { values.set(key, String(value)); },
    async removeItem(key) { values.delete(key); },
    async clear() { values.clear(); },
  };
}

async function setup(id, options = {}) {
  const container = new FakeElement('div');
  const storage = options.storage || storageFrom();
  const listeners = new Set();
  const writes = [];
  const notifications = [];
  const context = {
    app: { version: '5.5.0' },
    storage,
    vehicle: {
      async readVin() { return options.vin === undefined ? 'WBAXX00000TEST123' : options.vin; },
      async readDtc() { return options.dtcs || []; },
      subscribeLive(pids, callback) {
        listeners.add(callback);
        return () => listeners.delete(callback);
      },
    },
    fs: {
      async writeFile(name, data) { writes.push({ name, data: String(data) }); },
    },
    ui: {
      registerPanel(panel) { panel.render(container); },
      notify(message) { notifications.push(message); },
    },
  };
  global.document = { createElement: tag => new FakeElement(tag) };
  const url = pathToFileURL(path.join(ROOT, 'packages', id, 'main.js')).href + '?test=' + (++importSequence);
  const plugin = await import(url);
  await plugin.activate(context);
  return {
    container, storage, listeners, writes, notifications, context,
    id: name => container.querySelector('#' + name),
    emit(values) { for (const listener of [...listeners]) listener(values); },
    stop() { plugin.deactivate(); },
  };
}

test('DTC Scan Journal compares snapshots and exports new, persistent, and resolved rows', async t => {
  const dtcs = [
    { code: 'P0171', description: 'System too lean', status: 'active' },
    { code: '2A87', description: 'VANOS fault', status: 'stored' },
  ];
  const runtime = await setup('dtc-scan-journal', { dtcs });
  t.after(() => runtime.stop());
  await runtime.id('dj-capture').onclick();
  dtcs.splice(0, dtcs.length,
    { code: 'P0171', description: 'System too lean', status: 'active' },
    { code: 'P0301', description: 'Cylinder 1 misfire', status: 'pending' });
  await runtime.id('dj-capture').onclick();
  assert.match(runtime.id('dj-summary').textContent, /1 new, 1 persistent, 1 resolved/);
  assert.equal(runtime.id('dj-csv').disabled, false);
  await runtime.id('dj-csv').onclick();
  assert.equal(runtime.writes.length, 1);
  assert.match(runtime.writes[0].data, /"new","P0301"/);
  assert.match(runtime.writes[0].data, /"persistent","P0171"/);
  assert.match(runtime.writes[0].data, /"resolved","2A87"/);
  assert.equal(JSON.parse(runtime.storage.values.get('dtc-scan-journal.index.v1')).scans.length, 2);
});

test('DTC Scan Journal bounds large UTF-8 snapshots to private storage quotas', async t => {
  const dtcs = Array.from({ length: 80 }, (_, index) => ({
    code: 'P' + String(index).padStart(4, '0'),
    description: '故障 '.repeat(40),
    status: 'stored',
  }));
  const runtime = await setup('dtc-scan-journal', { dtcs });
  t.after(() => runtime.stop());
  await runtime.id('dj-capture').onclick();
  const index = JSON.parse(runtime.storage.values.get('dtc-scan-journal.index.v1'));
  const stored = runtime.storage.values.get('dtc-scan-journal.scan.' + index.scans[0].id);
  assert.equal(index.scans[0].codeCount, 80);
  assert.equal(index.scans[0].truncated, true);
  assert.ok(index.scans[0].storedCodeCount < 80);
  assert.ok(new TextEncoder().encode(stored).length <= 8000);
  assert.match(runtime.id('dj-status').textContent, /rest were omitted to fit storage/);
});

test('Battery & Charging Analyzer separates engine states and saves bounded statistics', async t => {
  const runtime = await setup('battery-charging-analyzer');
  t.after(() => runtime.stop());
  runtime.id('bc-start').onclick();
  for (let index = 0; index < 20; index += 1) runtime.emit({ batteryVoltage: 12.6, rpm: 0 });
  for (let index = 0; index < 20; index += 1) runtime.emit({ battery_voltage: 14.2, rpm: 850 });
  await runtime.id('bc-stop').onclick();
  const history = JSON.parse(runtime.storage.values.get('battery-charging-analyzer.history.v1'));
  assert.equal(history.length, 1);
  assert.ok(Math.abs(history[0].off.average - 12.6) < 1e-9);
  assert.ok(Math.abs(history[0].on.average - 14.2) < 1e-9);
  assert.equal(history[0].all.count, 40);
  await runtime.id('bc-export').onclick();
  assert.equal(runtime.writes[0].data.trim().split('\n').length, 41);
  assert.match(runtime.id('bc-assessment').textContent, /common charging reference band/);
  runtime.stop();
  assert.equal(runtime.listeners.size, 0);
});

test('Trip Stats integrates speed and ignores idle-to-moving sample gaps', async t => {
  const originalNow = Date.now;
  let now = 0;
  Date.now = () => now;
  t.after(() => { Date.now = originalNow; });
  const runtime = await setup('trip-stats');
  t.after(() => runtime.stop());
  runtime.id('ts-start').onclick();
  now = 1000;
  runtime.emit({ vehicleSpeed: 0, rpm: 0 });
  now = 2000;
  runtime.emit({ vehicle_speed: 36, rpm: 1200 });
  now = 3000;
  runtime.emit({ speed: 36, rpm: 1300 });
  now = 4000;
  await runtime.id('ts-stop').onclick();
  const history = JSON.parse(runtime.storage.values.get('trip-stats.history.v1'));
  assert.ok(Math.abs(history[0].distanceKm - 0.015) < 1e-9);
  assert.equal(history[0].movingSeconds, 2);
  assert.equal(history[0].idleSeconds, 0);
  assert.equal(history[0].gaps, 0);
  await runtime.id('ts-export').onclick();
  assert.equal(runtime.writes[0].data.trim().split('\n').length, 4);
  now = 10000;
  runtime.id('ts-start').onclick();
  runtime.emit({ speed: 0, rpm: 800 });
  now = 11000;
  runtime.emit({ speed: 36, rpm: 1200 });
  now = 14000;
  runtime.emit({ speed: 36, rpm: 1200 });
  now = 14500;
  await runtime.id('ts-stop').onclick();
  const updated = JSON.parse(runtime.storage.values.get('trip-stats.history.v1'));
  assert.equal(updated[0].gaps, 1);
  assert.ok(Math.abs(updated[0].distanceKm - 0.005) < 1e-9);
});

test('Boost Health derives MAP boost and filters samples by load and RPM band', async t => {
  const runtime = await setup('boost-health');
  t.after(() => runtime.stop());
  await runtime.id('bh-start').onclick();
  for (let index = 0; index < 20; index += 1) runtime.emit({ map_kPa: 201.3, rpm: 3000, load: 80 });
  for (let index = 0; index < 5; index += 1) runtime.emit({ map_kPa: 301.3, rpm: 3000, load: 20 });
  await runtime.id('bh-stop').onclick();
  const history = JSON.parse(runtime.storage.values.get('boost-health.history.v1'));
  assert.equal(history[0].all.count, 20);
  assert.ok(Math.abs(history[0].all.average - 1) < 1e-9);
  assert.equal(history[0].bands['2500-3499'].count, 20);
  await runtime.id('bh-export').onclick();
  assert.equal(runtime.writes[0].data.trim().split('\n').length, 26);
  assert.match(runtime.id('bh-bands').textContent, /Within ±0.15 bar of target/);
});

test('Idle Quality Analyzer filters cold samples and computes RPM variation', async t => {
  const runtime = await setup('idle-quality-analyzer');
  t.after(() => runtime.stop());
  await runtime.id('iq-start').onclick();
  for (let index = 0; index < 60; index += 1) {
    runtime.emit({ rpm: index % 2 ? 760 : 740, vehicleSpeed: 0, coolant_temp: 90 });
  }
  for (let index = 0; index < 5; index += 1) runtime.emit({ rpm: 900, speed: 0, coolant: 40 });
  await runtime.id('iq-stop').onclick();
  const history = JSON.parse(runtime.storage.values.get('idle-quality-analyzer.history.v1'));
  assert.equal(history[0].rpm.count, 60);
  assert.equal(history[0].rpm.mean, 750);
  assert.ok(Math.abs(history[0].rpm.standardDeviation - Math.sqrt(6000 / 59)) < 1e-9);
  assert.equal(history[0].excludedSamples, 5);
  await runtime.id('iq-export').onclick();
  assert.equal(runtime.writes[0].data.trim().split('\n').length, 61);
  assert.match(runtime.id('iq-assessment').textContent, /RPM variation is low/);
});

test('Malformed persisted summaries are ignored instead of breaking panel activation', async t => {
  const cases = [
    ['trip-stats', 'trip-stats.history.v1', [{ started: 'bad', distanceKm: 1, elapsedSeconds: 1 }]],
    ['boost-health', 'boost-health.history.v1', [{ started: 'bad', targetBar: 1, all: { count: 1, average: 'bad' } }]],
    ['idle-quality-analyzer', 'idle-quality-analyzer.history.v1', [{ started: 'bad', targetRpm: 750, rpm: { count: 1 } }]],
    ['battery-charging-analyzer', 'battery-charging-analyzer.history.v1', [{ started: 'bad', all: { count: 1 }, off: { count: 1, average: 'bad' }, on: { count: 0 } }]],
  ];
  for (const [id, key, value] of cases) {
    const storage = storageFrom({ [key]: JSON.stringify(value) });
    const runtime = await setup(id, { storage });
    assert.equal(runtime.storage.values.get(key), JSON.stringify(value));
    runtime.stop();
  }
});
