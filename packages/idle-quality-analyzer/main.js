const SETTINGS_KEY = 'idle-quality-analyzer.settings.v1';
const HISTORY_KEY = 'idle-quality-analyzer.history.v1';
const HISTORY_LIMIT = 8;
const MAX_EXPORT_SAMPLES = 5000;
const MIN_ASSESSMENT_SAMPLES = 60;
const MIN_COOLANT_C = 70;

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
  return { count: 0, mean: null, m2: 0, min: null, max: null };
}

function addStatistic(group, value) {
  group.count += 1;
  const delta = value - (group.mean === null ? 0 : group.mean);
  group.mean = (group.mean === null ? 0 : group.mean) + delta / group.count;
  group.m2 += delta * (value - group.mean);
  group.min = group.min === null ? value : Math.min(group.min, value);
  group.max = group.max === null ? value : Math.max(group.max, value);
}

function standardDeviation(group) {
  return group.count > 1 ? Math.sqrt(group.m2 / (group.count - 1)) : null;
}

function copyStatistics(group) {
  return { count: group.count, mean: group.mean, standardDeviation: standardDeviation(group), min: group.min, max: group.max };
}

function stabilityAssessment(group, targetRpm) {
  if (group.count < MIN_ASSESSMENT_SAMPLES) {
    return `Need ${MIN_ASSESSMENT_SAMPLES - group.count} more accepted samples for a stability assessment.`;
  }
  const deviation = standardDeviation(group);
  const difference = group.mean - targetRpm;
  const meanText = Math.abs(difference) > 100
    ? `Mean idle is ${Math.abs(difference).toFixed(0)} RPM ${difference < 0 ? 'below' : 'above'} the configured target. `
    : 'Mean idle is within 100 RPM of the configured target. ';
  if (deviation <= 25) return meanText + 'RPM variation is low in this sample set. Compare similar accessory-load conditions.';
  if (deviation <= 50) return meanText + 'RPM variation is moderate. Check whether loads or gear changes coincided with the variation.';
  return meanText + 'RPM variation is high. Review the trace alongside fuel trims, misfire data, and operating conditions before diagnosing a cause.';
}

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function validSummary(row) {
  return row && typeof row === 'object' && typeof row.started === 'string' &&
    Number.isFinite(row.targetRpm) && row.rpm && Number.isInteger(row.rpm.count) &&
    row.rpm.count > 0 && Number.isFinite(row.rpm.mean) &&
    (row.rpm.standardDeviation === null || Number.isFinite(row.rpm.standardDeviation));
}

export async function activate(context) {
  active = true;
  let targetRpm = 750;
  let history = [];
  let loadError = '';
  try {
    const rawTarget = await context.storage.getItem(SETTINGS_KEY);
    const savedTarget = Number(rawTarget);
    if (rawTarget !== null && Number.isFinite(savedTarget) && savedTarget >= 400 && savedTarget <= 1500) targetRpm = savedTarget;
    const rawHistory = await context.storage.getItem(HISTORY_KEY);
    const parsed = rawHistory ? JSON.parse(rawHistory) : [];
    if (!Array.isArray(parsed)) throw new Error('Saved history has an invalid shape.');
    history = parsed.filter(validSummary).slice(0, HISTORY_LIMIT);
  } catch (error) {
    loadError = 'Saved settings or history could not be loaded: ' + (error.message || error);
  }

  context.ui.registerPanel({
    title: 'Idle Quality Analyzer',
    render(container) {
      container.innerHTML = `
        <div style="font-family:sans-serif;max-width:760px;">
          <div style="display:flex;gap:10px;align-items:end;flex-wrap:wrap;">
            <label for="iq-target">Expected warm idle RPM<br><input id="iq-target" type="number" min="400" max="1500" step="10" style="width:110px;margin-top:4px;"></label>
            <button id="iq-start" type="button">Start measurement</button>
            <button id="iq-stop" type="button" disabled>Stop &amp; save summary</button>
            <button id="iq-export" type="button" disabled>Export accepted CSV</button>
          </div>
          <p id="iq-status" role="status" style="min-height:20px;color:#52606d;"></p>
          <div id="iq-live" aria-live="polite" style="padding:12px;border-radius:6px;background:#eef2f5;font-size:17px;">Measurement stopped.</div>
          <div id="iq-metrics" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px;margin-top:10px;"></div>
          <div id="iq-assessment" style="margin-top:10px;padding:10px;border-left:4px solid #78909c;background:#eef2f5;">Accepted samples require speed below 3 km/h, RPM from 400–1,500, and coolant at 70 °C or warmer.</div>
          <h3 style="margin:14px 0 6px;font-size:14px;">Recent sessions</h3>
          <div id="iq-history" style="font-size:13px;"></div>
          <p style="font-size:12px;color:#62717e;">Standard deviation measures RPM variation, not mechanical roughness or its cause. Keep air conditioning, steering, gear selection, and electrical loads consistent when comparing sessions.</p>
        </div>`;

      const targetInput = container.querySelector('#iq-target');
      const startButton = container.querySelector('#iq-start');
      const stopButton = container.querySelector('#iq-stop');
      const exportButton = container.querySelector('#iq-export');
      const status = container.querySelector('#iq-status');
      const live = container.querySelector('#iq-live');
      const metrics = container.querySelector('#iq-metrics');
      const assessmentBox = container.querySelector('#iq-assessment');
      const historyBox = container.querySelector('#iq-history');
      targetInput.value = targetRpm;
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
          const deviation = item.rpm.standardDeviation;
          row.textContent = `${new Date(item.started).toLocaleString()} · ${item.rpm.count} samples · mean ${item.rpm.mean.toFixed(0)} RPM · SD ${deviation === null ? '—' : deviation.toFixed(1)} RPM`;
          historyBox.appendChild(row);
        }
      }

      function metric(label, value) {
        const card = document.createElement('div');
        card.style.cssText = 'padding:9px;border:1px solid #d7dde3;border-radius:6px;';
        const heading = document.createElement('div');
        heading.style.cssText = 'font-size:11px;color:#62717e;';
        heading.textContent = label;
        const content = document.createElement('div');
        content.style.cssText = 'font-size:18px;font-weight:600;margin-top:2px;';
        content.textContent = value;
        card.append(heading, content);
        return card;
      }

      function paintMetrics() {
        metrics.replaceChildren();
        const rpm = session ? session.rpm : emptyStatistics();
        const deviation = standardDeviation(rpm);
        const cards = [
          ['Accepted', rpm.count],
          ['Excluded', session ? session.excludedSamples : 0],
          ['Mean RPM', rpm.mean === null ? '—' : rpm.mean.toFixed(1)],
          ['Standard deviation', deviation === null ? '—' : deviation.toFixed(1) + ' RPM'],
          ['Observed range', rpm.min === null ? '—' : rpm.min.toFixed(0) + '–' + rpm.max.toFixed(0) + ' RPM'],
        ];
        for (const [label, value] of cards) metrics.appendChild(metric(label, value));
        assessmentBox.textContent = session
          ? stabilityAssessment(rpm, session.targetRpm)
          : 'Accepted samples require speed below 3 km/h, RPM from 400–1,500, and coolant at 70 °C or warmer.';
      }

      function onSample(values) {
        if (!active || !recording || !session) return;
        const rpm = firstNumber(values, ['rpm', 'engine_speed'], 0, 12000);
        const speed = firstNumber(values, ['speed', 'vehicleSpeed', 'vehicle_speed'], 0, 400);
        const coolant = firstNumber(values, ['coolant', 'coolant_temp'], -40, 150);
        if (rpm === null || speed === null || coolant === null) {
          live.textContent = 'Waiting for RPM, speed, and coolant temperature…';
          return;
        }
        let reason = '';
        if (speed >= 3) reason = 'vehicle moving';
        else if (coolant < MIN_COOLANT_C) reason = 'coolant below 70 °C';
        else if (rpm < 400 || rpm > 1500) reason = 'RPM outside idle range';
        const accepted = !reason;
        session.totalSamples += 1;
        if (accepted) {
          addStatistic(session.rpm, rpm);
          addStatistic(session.coolant, coolant);
          if (session.samples.length < MAX_EXPORT_SAMPLES) {
            session.samples.push({ time: new Date().toISOString(), rpm, speed, coolant });
          } else {
            session.exportTruncated = true;
          }
        } else {
          session.excludedSamples += 1;
        }
        live.textContent = `${rpm.toFixed(0)} RPM · ${coolant.toFixed(0)} °C coolant · ${speed.toFixed(0)} km/h · ${accepted ? 'accepted' : 'excluded: ' + reason}`;
        setStatus(`${session.rpm.count} accepted / ${session.totalSamples} sample(s)` + (session.exportTruncated ? ' · CSV sample cap reached' : ''));
        paintMetrics();
      }

      startButton.onclick = async () => {
        const nextTarget = Number(targetInput.value);
        if (!Number.isFinite(nextTarget) || nextTarget < 400 || nextTarget > 1500) {
          setStatus('Enter an expected idle from 400 to 1,500 RPM.', true);
          return;
        }
        targetRpm = nextTarget;
        try {
          await context.storage.setItem(SETTINGS_KEY, String(targetRpm));
        } catch (error) {
          setStatus('Target could not be saved: ' + (error.message || error), true);
          return;
        }
        if (unsubscribe) { unsubscribe(); unsubscribe = null; }
        session = {
          started: new Date().toISOString(), targetRpm, rpm: emptyStatistics(), coolant: emptyStatistics(),
          samples: [], totalSamples: 0, excludedSamples: 0, exportTruncated: false,
        };
        recording = true;
        startButton.disabled = true;
        stopButton.disabled = false;
        exportButton.disabled = true;
        targetInput.disabled = true;
        live.textContent = 'Measurement started. Waiting for warm, stationary idle…';
        setStatus('Target saved. Keep accessory loads consistent during the measurement.');
        try {
          unsubscribe = context.vehicle.subscribeLive(['rpm', 'speed', 'coolant_temp'], onSample);
        } catch (error) {
          recording = false;
          startButton.disabled = false;
          stopButton.disabled = true;
          targetInput.disabled = false;
          setStatus('Could not start live data: ' + (error.message || error), true);
        }
        paintMetrics();
      };

      stopButton.onclick = async () => {
        if (!session) return;
        recording = false;
        if (unsubscribe) { unsubscribe(); unsubscribe = null; }
        stopButton.disabled = true;
        startButton.disabled = false;
        exportButton.disabled = !session.samples.length;
        targetInput.disabled = false;
        live.textContent = 'Measurement stopped.';
        if (!session.rpm.count) {
          setStatus('No accepted idle samples were recorded; no summary was saved.', true);
          return;
        }
        const summary = {
          started: session.started,
          ended: new Date().toISOString(),
          targetRpm: session.targetRpm,
          rpm: copyStatistics(session.rpm),
          coolant: copyStatistics(session.coolant),
          excludedSamples: session.excludedSamples,
        };
        history = [summary, ...history].slice(0, HISTORY_LIMIT);
        paintHistory();
        try {
          await context.storage.setItem(HISTORY_KEY, JSON.stringify(history));
          setStatus('Idle-quality summary saved.');
          context.ui.notify('Idle-quality summary saved.');
        } catch (error) {
          setStatus('Session finished, but its summary could not be saved: ' + (error.message || error), true);
        }
      };

      exportButton.onclick = async () => {
        if (!session || !session.samples.length) return;
        exportButton.disabled = true;
        const lines = ['timestamp_iso,rpm,speed_kmh,coolant_temp_c'];
        for (const sample of session.samples) {
          lines.push([sample.time, sample.rpm, sample.speed, sample.coolant].map(csvCell).join(','));
        }
        try {
          const name = 'beemuu-idle-' + session.started.replace(/[:.]/g, '-') + '.csv';
          await context.fs.writeFile(name, lines.join('\n') + '\n');
          setStatus('Exported ' + session.samples.length + ' accepted sample(s) to ' + name + '.');
        } catch (error) {
          setStatus('CSV export failed: ' + (error.message || error), true);
        } finally {
          if (active) exportButton.disabled = recording || !session.samples.length;
        }
      };

      paintHistory();
      paintMetrics();
      if (loadError) setStatus(loadError, true);
    },
  });
}

export function deactivate() {
  active = false;
  if (unsubscribe) { unsubscribe(); unsubscribe = null; }
}
