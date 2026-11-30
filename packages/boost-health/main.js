const SETTINGS_KEY = 'boost-health.settings.v1';
const HISTORY_KEY = 'boost-health.history.v1';
const HISTORY_LIMIT = 8;
const MAX_EXPORT_SAMPLES = 5000;
const MIN_BAND_SAMPLES = 20;
const BAND_DEFINITIONS = [
  { id: '1500-2499', label: '1,500–2,499 RPM', min: 1500, max: 2499 },
  { id: '2500-3499', label: '2,500–3,499 RPM', min: 2500, max: 3499 },
  { id: '3500-4499', label: '3,500–4,499 RPM', min: 3500, max: 4499 },
  { id: '4500-plus', label: '4,500+ RPM', min: 4500, max: 12000 },
];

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
  return { count: 0, total: 0, average: null, min: null, max: null };
}

function addStatistic(group, value) {
  group.count += 1;
  group.total += value;
  group.average = group.total / group.count;
  group.min = group.min === null ? value : Math.min(group.min, value);
  group.max = group.max === null ? value : Math.max(group.max, value);
}

function copyStatistics(group) {
  return { count: group.count, average: group.average, min: group.min, max: group.max };
}

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function formatBoost(value) {
  return value === null || value === undefined ? '—' : value.toFixed(2) + ' bar';
}

function validStatistics(group) {
  return group && Number.isInteger(group.count) && group.count >= 0 &&
    (group.count === 0 || (Number.isFinite(group.average) && Number.isFinite(group.min) && Number.isFinite(group.max)));
}

function validSummary(row) {
  return row && typeof row === 'object' && typeof row.started === 'string' &&
    Number.isFinite(row.targetBar) && validStatistics(row.all);
}

export async function activate(context) {
  active = true;
  let settings = { targetBar: 1, minimumLoad: 60, atmosphereKpa: 101.3 };
  let history = [];
  let loadError = '';
  try {
    const rawSettings = await context.storage.getItem(SETTINGS_KEY);
    const saved = rawSettings ? JSON.parse(rawSettings) : null;
    if (saved && Number.isFinite(saved.targetBar) && saved.targetBar >= 0 && saved.targetBar <= 3 &&
        Number.isFinite(saved.minimumLoad) && saved.minimumLoad >= 0 && saved.minimumLoad <= 100 &&
        Number.isFinite(saved.atmosphereKpa) && saved.atmosphereKpa >= 70 && saved.atmosphereKpa <= 105) {
      settings = saved;
    }
    const rawHistory = await context.storage.getItem(HISTORY_KEY);
    const parsed = rawHistory ? JSON.parse(rawHistory) : [];
    if (!Array.isArray(parsed)) throw new Error('Saved history has an invalid shape.');
    history = parsed.filter(validSummary).slice(0, HISTORY_LIMIT);
  } catch (error) {
    loadError = 'Saved settings or history could not be loaded: ' + (error.message || error);
  }

  context.ui.registerPanel({
    title: 'Boost Health',
    render(container) {
      container.innerHTML = `
        <div style="font-family:sans-serif;max-width:820px;">
          <fieldset style="border:1px solid #d7dde3;border-radius:6px;display:flex;gap:10px;flex-wrap:wrap;margin:0 0 10px;">
            <legend>Comparison settings</legend>
            <label>Target boost (bar)<br><input id="bh-target" type="number" min="0" max="3" step="0.05" required style="width:100px;"></label>
            <label>Minimum load (%)<br><input id="bh-load" type="number" min="0" max="100" step="5" required style="width:100px;"></label>
            <label>Atmosphere (kPa)<br><input id="bh-atmosphere" type="number" min="70" max="105" step="0.1" required style="width:100px;"></label>
          </fieldset>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <button id="bh-start" type="button">Start analysis</button>
            <button id="bh-stop" type="button" disabled>Stop &amp; save summary</button>
            <button id="bh-export" type="button" disabled>Export samples CSV</button>
          </div>
          <p id="bh-status" role="status" style="min-height:20px;color:#52606d;"></p>
          <div id="bh-live" aria-live="polite" style="padding:12px;border-radius:6px;background:#eef2f5;font-size:17px;">Analyzer stopped.</div>
          <table style="width:100%;border-collapse:collapse;margin-top:10px;">
            <thead><tr><th style="text-align:left;padding:6px;border-bottom:1px solid #bcc5cd;">RPM band</th><th style="text-align:right;padding:6px;border-bottom:1px solid #bcc5cd;">Samples</th><th style="text-align:right;padding:6px;border-bottom:1px solid #bcc5cd;">Average</th><th style="text-align:right;padding:6px;border-bottom:1px solid #bcc5cd;">Peak</th><th style="text-align:left;padding:6px;border-bottom:1px solid #bcc5cd;">Target comparison</th></tr></thead>
            <tbody id="bh-bands"></tbody>
          </table>
          <h3 style="margin:14px 0 6px;font-size:14px;">Recent sessions</h3>
          <div id="bh-history" style="font-size:13px;"></div>
          <p style="font-size:12px;color:#62717e;">Direct boost is expected in bar. Otherwise MAP in kPa minus atmospheric pressure is used. The configured target is not a factory specification; verify it for your engine and tune. If load is unavailable, only the RPM filter applies.</p>
        </div>`;

      const targetInput = container.querySelector('#bh-target');
      const loadInput = container.querySelector('#bh-load');
      const atmosphereInput = container.querySelector('#bh-atmosphere');
      const startButton = container.querySelector('#bh-start');
      const stopButton = container.querySelector('#bh-stop');
      const exportButton = container.querySelector('#bh-export');
      const status = container.querySelector('#bh-status');
      const live = container.querySelector('#bh-live');
      const bandsBody = container.querySelector('#bh-bands');
      const historyBox = container.querySelector('#bh-history');
      targetInput.value = settings.targetBar;
      loadInput.value = settings.minimumLoad;
      atmosphereInput.value = settings.atmosphereKpa;
      let recording = false;
      let session = null;

      function setStatus(message, isError = false) {
        status.textContent = message;
        status.style.color = isError ? '#a31515' : '#52606d';
      }

      function readSettings() {
        const next = { targetBar: Number(targetInput.value), minimumLoad: Number(loadInput.value), atmosphereKpa: Number(atmosphereInput.value) };
        if (!Number.isFinite(next.targetBar) || next.targetBar < 0 || next.targetBar > 3 ||
            !Number.isFinite(next.minimumLoad) || next.minimumLoad < 0 || next.minimumLoad > 100 ||
            !Number.isFinite(next.atmosphereKpa) || next.atmosphereKpa < 70 || next.atmosphereKpa > 105) {
          throw new Error('Enter target 0–3 bar, load 0–100%, and atmosphere 70–105 kPa.');
        }
        return next;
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
          row.textContent = `${new Date(item.started).toLocaleString()} · target ${item.targetBar.toFixed(2)} bar · ${item.all.count} qualifying samples · avg ${formatBoost(item.all.average)} · peak ${formatBoost(item.all.max)}`;
          historyBox.appendChild(row);
        }
      }

      function paintBands() {
        bandsBody.replaceChildren();
        if (!session) {
          const row = document.createElement('tr');
          const cell = document.createElement('td');
          cell.colSpan = 5;
          cell.style.padding = '8px';
          cell.textContent = 'No samples recorded.';
          row.appendChild(cell);
          bandsBody.appendChild(row);
          return;
        }
        for (const definition of BAND_DEFINITIONS) {
          const group = session.bands[definition.id];
          let comparison = `Need ${Math.max(0, MIN_BAND_SAMPLES - group.count)} more samples`;
          if (group.count >= MIN_BAND_SAMPLES) {
            const difference = group.average - session.settings.targetBar;
            comparison = Math.abs(difference) <= 0.15
              ? 'Within ±0.15 bar of target'
              : `${Math.abs(difference).toFixed(2)} bar ${difference < 0 ? 'below' : 'above'} target on average`;
          }
          const row = document.createElement('tr');
          const values = [definition.label, group.count, formatBoost(group.average), formatBoost(group.max), comparison];
          values.forEach((value, index) => {
            const cell = document.createElement('td');
            cell.textContent = value;
            cell.style.cssText = 'padding:6px;border-bottom:1px solid #e3e8ec;' + (index > 0 && index < 4 ? 'text-align:right;' : '');
            row.appendChild(cell);
          });
          bandsBody.appendChild(row);
        }
      }

      function onSample(values) {
        if (!active || !recording || !session) return;
        const rpm = firstNumber(values, ['rpm', 'engine_speed'], 0, 12000);
        const load = firstNumber(values, ['load', 'engine_load'], 0, 100);
        const directBoost = firstNumber(values, ['boost', 'boost_bar'], -1.5, 3.5);
        const mapKpa = firstNumber(values, ['map_kPa'], 10, 400);
        let boost = directBoost;
        let source = 'direct boost';
        if (boost === null && mapKpa !== null) {
          boost = (mapKpa - session.settings.atmosphereKpa) / 100;
          source = 'MAP − atmosphere';
        }
        if (rpm === null || boost === null) {
          live.textContent = 'Waiting for RPM and boost (or map_kPa)…';
          return;
        }
        const qualified = rpm >= 1500 && (load === null || load >= session.settings.minimumLoad);
        session.totalSamples += 1;
        if (qualified) {
          session.qualifiedSamples += 1;
          addStatistic(session.all, boost);
          const band = BAND_DEFINITIONS.find(item => rpm >= item.min && rpm <= item.max);
          if (band) addStatistic(session.bands[band.id], boost);
        } else {
          session.excludedSamples += 1;
        }
        if (session.samples.length < MAX_EXPORT_SAMPLES) {
          session.samples.push({ time: new Date().toISOString(), boost, rpm, load, source, qualified });
        } else {
          session.exportTruncated = true;
        }
        live.textContent = `${boost.toFixed(2)} bar · ${Math.round(rpm)} RPM · ${load === null ? 'load unavailable' : load.toFixed(0) + '% load'} · ${source} · ${qualified ? 'included' : 'excluded'}`;
        setStatus(`${session.qualifiedSamples} qualifying / ${session.totalSamples} usable sample(s)` + (session.exportTruncated ? ' · CSV sample cap reached' : ''));
        paintBands();
      }

      startButton.onclick = async () => {
        try {
          settings = readSettings();
          await context.storage.setItem(SETTINGS_KEY, JSON.stringify(settings));
        } catch (error) {
          setStatus('Settings could not be saved: ' + (error.message || error), true);
          return;
        }
        if (unsubscribe) { unsubscribe(); unsubscribe = null; }
        const bands = {};
        for (const definition of BAND_DEFINITIONS) bands[definition.id] = emptyStatistics();
        session = {
          started: new Date().toISOString(), settings: { ...settings }, bands, all: emptyStatistics(),
          samples: [], totalSamples: 0, qualifiedSamples: 0, excludedSamples: 0, exportTruncated: false,
        };
        recording = true;
        startButton.disabled = true;
        stopButton.disabled = false;
        exportButton.disabled = true;
        targetInput.disabled = loadInput.disabled = atmosphereInput.disabled = true;
        live.textContent = 'Analysis started. Waiting for boost and RPM…';
        setStatus('Settings saved. Use safe, legal road-test conditions and avoid distracting interaction while driving.');
        try {
          unsubscribe = context.vehicle.subscribeLive(['boost', 'map_kPa', 'rpm', 'load'], onSample);
        } catch (error) {
          recording = false;
          startButton.disabled = false;
          stopButton.disabled = true;
          targetInput.disabled = loadInput.disabled = atmosphereInput.disabled = false;
          setStatus('Could not start live data: ' + (error.message || error), true);
        }
        paintBands();
      };

      stopButton.onclick = async () => {
        if (!session) return;
        recording = false;
        if (unsubscribe) { unsubscribe(); unsubscribe = null; }
        stopButton.disabled = true;
        startButton.disabled = false;
        exportButton.disabled = !session.samples.length;
        targetInput.disabled = loadInput.disabled = atmosphereInput.disabled = false;
        live.textContent = 'Analyzer stopped.';
        if (!session.qualifiedSamples) {
          setStatus('No qualifying high-load samples were recorded; no summary was saved.', true);
          return;
        }
        const summary = {
          started: session.started,
          ended: new Date().toISOString(),
          targetBar: session.settings.targetBar,
          minimumLoad: session.settings.minimumLoad,
          atmosphereKpa: session.settings.atmosphereKpa,
          all: copyStatistics(session.all),
          bands: Object.fromEntries(BAND_DEFINITIONS.map(definition => [definition.id, copyStatistics(session.bands[definition.id])])),
        };
        history = [summary, ...history].slice(0, HISTORY_LIMIT);
        paintHistory();
        try {
          await context.storage.setItem(HISTORY_KEY, JSON.stringify(history));
          setStatus('Boost session summary saved.');
          context.ui.notify('Boost session summary saved.');
        } catch (error) {
          setStatus('Session finished, but its summary could not be saved: ' + (error.message || error), true);
        }
      };

      exportButton.onclick = async () => {
        if (!session || !session.samples.length) return;
        exportButton.disabled = true;
        const lines = ['timestamp_iso,boost_bar,rpm,load_percent,source,qualified'];
        for (const sample of session.samples) {
          lines.push([sample.time, sample.boost, sample.rpm, sample.load, sample.source, sample.qualified].map(csvCell).join(','));
        }
        try {
          const name = 'beemuu-boost-' + session.started.replace(/[:.]/g, '-') + '.csv';
          await context.fs.writeFile(name, lines.join('\n') + '\n');
          setStatus('Exported ' + session.samples.length + ' sample(s) to ' + name + '.');
        } catch (error) {
          setStatus('CSV export failed: ' + (error.message || error), true);
        } finally {
          if (active) exportButton.disabled = recording || !session.samples.length;
        }
      };

      paintHistory();
      paintBands();
      if (loadError) setStatus(loadError, true);
    },
  });
}

export function deactivate() {
  active = false;
  if (unsubscribe) { unsubscribe(); unsubscribe = null; }
}
