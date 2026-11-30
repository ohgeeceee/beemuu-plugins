const HISTORY_KEY = 'battery-charging-analyzer.history.v1';
const HISTORY_LIMIT = 8;
const MAX_EXPORT_SAMPLES = 5000;
const MIN_GROUP_SAMPLES = 20;

let unsubscribe = null;
let active = false;

function firstNumber(values, keys, minimum, maximum) {
  for (const key of keys) {
    const value = Number(values[key]);
    if (values[key] !== null && values[key] !== '' && Number.isFinite(value) && value >= minimum && value <= maximum) return value;
  }
  return null;
}

function emptyStatistics() {
  return { count: 0, min: null, average: null, max: null, total: 0 };
}

function addStatistic(group, value) {
  group.count += 1;
  group.total += value;
  group.min = group.min === null ? value : Math.min(group.min, value);
  group.max = group.max === null ? value : Math.max(group.max, value);
  group.average = group.total / group.count;
}

function copyStatistics(group) {
  return { count: group.count, min: group.min, average: group.average, max: group.max };
}

function assessment(group, engineRunning) {
  if (group.count < MIN_GROUP_SAMPLES) {
    return `Need ${MIN_GROUP_SAMPLES - group.count} more ${engineRunning ? 'engine-running' : 'engine-off'} samples for an assessment.`;
  }
  const average = group.average;
  if (!engineRunning) {
    if (average < 12.2) return 'Engine-off average is low for a rested 12 V battery. Charge and retest after a rest; persistent low voltage warrants battery testing.';
    if (average < 12.45) return 'Engine-off average suggests a partial charge. Recent driving or electrical loads may also explain it.';
    if (average <= 12.8) return 'Engine-off average is within a typical charged 12 V reference band. Voltage alone does not establish battery capacity.';
    return 'Engine-off average is above the usual rested band, often from recent charging or surface charge.';
  }
  if (average < 13.2) return 'Engine-running average is below a typical charging band. Check belt, connections, loads, and alternator control before replacing parts.';
  if (average <= 14.8) return 'Engine-running average is within a common charging reference band. Check wiring voltage drop if symptoms remain.';
  if (average <= 15) return 'Engine-running average is elevated. Temperature and battery type can affect the target; verify the intended charging strategy.';
  return 'Engine-running average is unusually high. Investigate overcharging and voltage sensing promptly.';
}

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function formatVoltage(value) {
  return value === null || value === undefined ? '—' : value.toFixed(2) + ' V';
}

function validStatistics(group) {
  return group && Number.isInteger(group.count) && group.count >= 0 &&
    (group.count === 0 || (Number.isFinite(group.average) && Number.isFinite(group.min) && Number.isFinite(group.max)));
}

function validSummary(row) {
  return row && typeof row === 'object' && typeof row.started === 'string' &&
    row.all && Number.isInteger(row.all.count) && row.all.count >= 0 &&
    validStatistics(row.off) && validStatistics(row.on);
}

export async function activate(context) {
  active = true;
  let history = [];
  let loadError = '';
  try {
    const raw = await context.storage.getItem(HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) throw new Error('Saved history has an invalid shape.');
    history = parsed.filter(validSummary).slice(0, HISTORY_LIMIT);
  } catch (error) {
    loadError = 'Saved history could not be loaded: ' + (error.message || error);
  }

  context.ui.registerPanel({
    title: 'Battery & Charging Analyzer',
    render(container) {
      container.innerHTML = `
        <div style="font-family:sans-serif;max-width:760px;">
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <button id="bc-start" type="button">Start recording</button>
            <button id="bc-stop" type="button" disabled>Stop &amp; save summary</button>
            <button id="bc-export" type="button" disabled>Export samples CSV</button>
          </div>
          <p id="bc-status" role="status" style="min-height:20px;color:#52606d;"></p>
          <div id="bc-live" aria-live="polite" style="padding:12px;border-radius:6px;background:#eef2f5;font-size:18px;">Recorder stopped.</div>
          <table style="width:100%;border-collapse:collapse;margin-top:10px;">
            <thead><tr><th style="text-align:left;padding:6px;border-bottom:1px solid #bcc5cd;">State</th><th style="text-align:right;padding:6px;border-bottom:1px solid #bcc5cd;">Samples</th><th style="text-align:right;padding:6px;border-bottom:1px solid #bcc5cd;">Minimum</th><th style="text-align:right;padding:6px;border-bottom:1px solid #bcc5cd;">Average</th><th style="text-align:right;padding:6px;border-bottom:1px solid #bcc5cd;">Maximum</th></tr></thead>
            <tbody id="bc-stats"></tbody>
          </table>
          <div id="bc-assessment" style="margin-top:10px;padding:10px;border-left:4px solid #78909c;background:#eef2f5;">Start with the engine off, then run the engine during the same recording to compare both states.</div>
          <h3 style="margin:14px 0 6px;font-size:14px;">Recent sessions</h3>
          <div id="bc-history" style="font-size:13px;"></div>
          <p style="font-size:12px;color:#62717e;">Reference bands are for typical 12 V systems and are not a diagnosis. At least 20 samples per state are required. CSV export retains up to 5,000 samples.</p>
        </div>`;

      const startButton = container.querySelector('#bc-start');
      const stopButton = container.querySelector('#bc-stop');
      const exportButton = container.querySelector('#bc-export');
      const status = container.querySelector('#bc-status');
      const live = container.querySelector('#bc-live');
      const statsBody = container.querySelector('#bc-stats');
      const assessmentBox = container.querySelector('#bc-assessment');
      const historyBox = container.querySelector('#bc-history');
      let recording = false;
      let session = null;

      function setStatus(message, isError = false) {
        status.textContent = message;
        status.style.color = isError ? '#a31515' : '#52606d';
      }

      function paintHistory() {
        historyBox.replaceChildren();
        if (!history.length) {
          historyBox.textContent = 'No saved sessions.';
          return;
        }
        for (const item of history) {
          const row = document.createElement('div');
          row.style.cssText = 'padding:6px 0;border-bottom:1px solid #e3e8ec;';
          row.textContent = `${new Date(item.started).toLocaleString()} · ${item.all.count} samples · off ${formatVoltage(item.off.average)} · running ${formatVoltage(item.on.average)}`;
          historyBox.appendChild(row);
        }
      }

      function paintStats() {
        statsBody.replaceChildren();
        const groups = session ? [
          ['Engine off', session.off],
          ['Engine running', session.on],
          ['All usable', session.all],
        ] : [];
        if (!groups.length) {
          const row = document.createElement('tr');
          const cell = document.createElement('td');
          cell.colSpan = 5;
          cell.style.padding = '8px';
          cell.textContent = 'No samples recorded.';
          row.appendChild(cell);
          statsBody.appendChild(row);
          assessmentBox.textContent = 'Start with the engine off, then run the engine during the same recording to compare both states.';
          return;
        }
        for (const [label, group] of groups) {
          const row = document.createElement('tr');
          const values = [label, group.count, formatVoltage(group.min), formatVoltage(group.average), formatVoltage(group.max)];
          values.forEach((value, index) => {
            const cell = document.createElement('td');
            cell.textContent = value;
            cell.style.cssText = 'padding:6px;border-bottom:1px solid #e3e8ec;' + (index ? 'text-align:right;' : '');
            row.appendChild(cell);
          });
          statsBody.appendChild(row);
        }
        assessmentBox.textContent = 'Engine off: ' + assessment(session.off, false) + ' Engine running: ' + assessment(session.on, true);
      }

      function onSample(values) {
        if (!active || !recording || !session) return;
        const voltage = firstNumber(values, ['battery_voltage', 'batteryVoltage', 'volt', 'voltage'], 5, 20);
        const rpm = firstNumber(values, ['rpm', 'engine_speed'], 0, 12000);
        if (voltage === null) {
          live.textContent = 'Waiting for a plausible battery-voltage channel…';
          return;
        }
        let state = 'unknown';
        if (rpm !== null) {
          if (rpm < 300) state = 'off';
          else if (rpm >= 500) state = 'running';
          else state = session.lastState;
        }
        session.lastState = state;
        if (state === 'off') addStatistic(session.off, voltage);
        if (state === 'running') addStatistic(session.on, voltage);
        addStatistic(session.all, voltage);
        if (session.samples.length < MAX_EXPORT_SAMPLES) {
          session.samples.push({ time: new Date().toISOString(), voltage, rpm, state });
        } else {
          session.exportTruncated = true;
        }
        session.totalSamples += 1;
        live.textContent = `${voltage.toFixed(2)} V · ${rpm === null ? 'RPM unavailable' : Math.round(rpm) + ' RPM'} · ${state}`;
        setStatus(`${session.totalSamples} usable sample(s)` + (session.exportTruncated ? ' · CSV sample cap reached' : ''));
        paintStats();
      }

      startButton.onclick = () => {
        if (unsubscribe) { unsubscribe(); unsubscribe = null; }
        session = { started: new Date().toISOString(), samples: [], all: emptyStatistics(), off: emptyStatistics(), on: emptyStatistics(), totalSamples: 0, lastState: 'unknown', exportTruncated: false };
        recording = true;
        startButton.disabled = true;
        stopButton.disabled = false;
        exportButton.disabled = true;
        live.textContent = 'Recording. Waiting for voltage…';
        setStatus('Record engine-off voltage first, then start the engine for charging data.');
        try {
          unsubscribe = context.vehicle.subscribeLive(['battery_voltage', 'rpm'], onSample);
        } catch (error) {
          recording = false;
          startButton.disabled = false;
          stopButton.disabled = true;
          setStatus('Could not start live data: ' + (error.message || error), true);
        }
        paintStats();
      };

      stopButton.onclick = async () => {
        if (!session) return;
        recording = false;
        if (unsubscribe) { unsubscribe(); unsubscribe = null; }
        stopButton.disabled = true;
        startButton.disabled = false;
        exportButton.disabled = !session.samples.length;
        live.textContent = 'Recorder stopped.';
        if (!session.totalSamples) {
          setStatus('No usable voltage samples were recorded; no summary was saved.', true);
          paintStats();
          return;
        }
        const summary = {
          started: session.started,
          ended: new Date().toISOString(),
          all: { count: session.totalSamples },
          off: copyStatistics(session.off),
          on: copyStatistics(session.on),
        };
        history = [summary, ...history].slice(0, HISTORY_LIMIT);
        paintHistory();
        try {
          await context.storage.setItem(HISTORY_KEY, JSON.stringify(history));
          setStatus('Session summary saved.');
          context.ui.notify('Battery and charging session summary saved.');
        } catch (error) {
          setStatus('Session finished, but its summary could not be saved: ' + (error.message || error), true);
        }
      };

      exportButton.onclick = async () => {
        if (!session || !session.samples.length) return;
        exportButton.disabled = true;
        const lines = ['timestamp_iso,battery_voltage_v,rpm,engine_state'];
        for (const sample of session.samples) {
          lines.push([sample.time, sample.voltage, sample.rpm, sample.state].map(csvCell).join(','));
        }
        try {
          const name = 'beemuu-battery-' + session.started.replace(/[:.]/g, '-') + '.csv';
          await context.fs.writeFile(name, lines.join('\n') + '\n');
          setStatus('Exported ' + session.samples.length + ' sample(s) to ' + name + '.');
        } catch (error) {
          setStatus('CSV export failed: ' + (error.message || error), true);
        } finally {
          if (active) exportButton.disabled = recording || !session.samples.length;
        }
      };

      paintHistory();
      paintStats();
      if (loadError) setStatus(loadError, true);
    },
  });
}

export function deactivate() {
  active = false;
  if (unsubscribe) { unsubscribe(); unsubscribe = null; }
}
