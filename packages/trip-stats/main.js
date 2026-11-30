const HISTORY_KEY = 'trip-stats.history.v1';
const HISTORY_LIMIT = 10;
const MAX_EXPORT_SAMPLES = 5000;
const MAX_SAMPLE_GAP_SECONDS = 2;

let unsubscribe = null;
let active = false;

function firstNumber(values, keys, minimum, maximum) {
  for (const key of keys) {
    const value = Number(values[key]);
    if (values[key] !== null && values[key] !== '' && Number.isFinite(value) && value >= minimum && value <= maximum) return value;
  }
  return null;
}

function duration(seconds) {
  const rounded = Math.max(0, Math.round(seconds || 0));
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const remainder = rounded % 60;
  return (hours ? hours + ':' : '') + String(minutes).padStart(hours ? 2 : 1, '0') + ':' + String(remainder).padStart(2, '0');
}

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function validSummary(row) {
  return row && typeof row === 'object' && typeof row.started === 'string' &&
    Number.isFinite(row.distanceKm) && Number.isFinite(row.elapsedSeconds) &&
    Number.isFinite(row.movingAverageKmh);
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
    title: 'Trip Stats',
    render(container) {
      container.innerHTML = `
        <div style="font-family:sans-serif;max-width:780px;">
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <button id="ts-start" type="button">Start trip</button>
            <button id="ts-stop" type="button" disabled>Stop &amp; save trip</button>
            <button id="ts-export" type="button" disabled>Export samples CSV</button>
          </div>
          <p id="ts-status" role="status" style="min-height:20px;color:#52606d;"></p>
          <div id="ts-live" aria-live="polite" style="padding:12px;border-radius:6px;background:#eef2f5;font-size:18px;">Trip recorder stopped.</div>
          <div id="ts-metrics" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:8px;margin-top:10px;"></div>
          <h3 style="margin:14px 0 6px;font-size:14px;">Recent trips</h3>
          <div id="ts-history" style="font-size:13px;"></div>
          <p style="font-size:12px;color:#62717e;">Distance is estimated from km/h speed samples. Gaps over two seconds are excluded and counted. Idle means speed below 3 km/h. Export keeps up to 5,000 samples while aggregate totals continue.</p>
        </div>`;

      const startButton = container.querySelector('#ts-start');
      const stopButton = container.querySelector('#ts-stop');
      const exportButton = container.querySelector('#ts-export');
      const status = container.querySelector('#ts-status');
      const live = container.querySelector('#ts-live');
      const metrics = container.querySelector('#ts-metrics');
      const historyBox = container.querySelector('#ts-history');
      let recording = false;
      let session = null;

      function setStatus(message, isError = false) {
        status.textContent = message;
        status.style.color = isError ? '#a31515' : '#52606d';
      }

      function paintHistory() {
        historyBox.replaceChildren();
        if (!history.length) {
          historyBox.textContent = 'No saved trips.';
          return;
        }
        for (const trip of history) {
          const row = document.createElement('div');
          row.style.cssText = 'padding:6px 0;border-bottom:1px solid #e3e8ec;';
          row.textContent = `${new Date(trip.started).toLocaleString()} · ${trip.distanceKm.toFixed(2)} km · ${duration(trip.elapsedSeconds)} · moving avg ${trip.movingAverageKmh.toFixed(1)} km/h`;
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
        if (!session) {
          metrics.appendChild(metric('Distance', '0.00 km'));
          metrics.appendChild(metric('Elapsed', '0:00'));
          return;
        }
        const elapsed = recording ? (Date.now() - session.startedMs) / 1000 : session.elapsedSeconds;
        const movingAverage = session.movingSeconds > 0 ? session.distanceKm / (session.movingSeconds / 3600) : 0;
        const idleShare = session.sampleSeconds > 0 ? session.idleSeconds / session.sampleSeconds * 100 : 0;
        const cards = [
          ['Distance', session.distanceKm.toFixed(2) + ' km'],
          ['Elapsed', duration(elapsed)],
          ['Moving / idle', duration(session.movingSeconds) + ' / ' + duration(session.idleSeconds)],
          ['Moving average', movingAverage.toFixed(1) + ' km/h'],
          ['Maximum speed', session.maxSpeed.toFixed(0) + ' km/h'],
          ['Maximum RPM', session.maxRpm === null ? '—' : Math.round(session.maxRpm)],
          ['Idle share', idleShare.toFixed(0) + '%'],
          ['Sample gaps', String(session.gaps)],
        ];
        for (const [label, value] of cards) metrics.appendChild(metric(label, value));
      }

      function onSample(values) {
        if (!active || !recording || !session) return;
        const speed = firstNumber(values, ['speed', 'vehicleSpeed', 'vehicle_speed'], 0, 400);
        const rpm = firstNumber(values, ['rpm', 'engine_speed'], 0, 12000);
        if (speed === null) {
          live.textContent = 'Waiting for a plausible speed channel in km/h…';
          return;
        }
        const now = Date.now();
        let intervalSeconds = 0;
        let distanceDeltaKm = 0;
        if (session.lastMs !== null) {
          intervalSeconds = (now - session.lastMs) / 1000;
          if (intervalSeconds > 0 && intervalSeconds <= MAX_SAMPLE_GAP_SECONDS) {
            distanceDeltaKm = ((session.lastSpeed + speed) / 2) * intervalSeconds / 3600;
            session.distanceKm += distanceDeltaKm;
            session.sampleSeconds += intervalSeconds;
            if (speed < 3) session.idleSeconds += intervalSeconds;
            else session.movingSeconds += intervalSeconds;
          } else if (intervalSeconds > MAX_SAMPLE_GAP_SECONDS) {
            session.gaps += 1;
            distanceDeltaKm = 0;
          }
        }
        session.lastMs = now;
        session.lastSpeed = speed;
        session.maxSpeed = Math.max(session.maxSpeed, speed);
        if (rpm !== null) session.maxRpm = session.maxRpm === null ? rpm : Math.max(session.maxRpm, rpm);
        session.totalSamples += 1;
        if (session.samples.length < MAX_EXPORT_SAMPLES) {
          session.samples.push({ time: new Date(now).toISOString(), speed, rpm, intervalSeconds, distanceDeltaKm });
        } else {
          session.exportTruncated = true;
        }
        live.textContent = `${speed.toFixed(0)} km/h · ${rpm === null ? 'RPM unavailable' : Math.round(rpm) + ' RPM'} · ${session.distanceKm.toFixed(2)} km`;
        setStatus(`${session.totalSamples} speed sample(s)` + (session.exportTruncated ? ' · CSV sample cap reached' : ''));
        paintMetrics();
      }

      startButton.onclick = () => {
        if (unsubscribe) { unsubscribe(); unsubscribe = null; }
        const now = Date.now();
        session = {
          started: new Date(now).toISOString(), startedMs: now, elapsedSeconds: 0,
          lastMs: null, lastSpeed: null, distanceKm: 0, movingSeconds: 0, idleSeconds: 0,
          sampleSeconds: 0, gaps: 0, maxSpeed: 0, maxRpm: null, samples: [],
          totalSamples: 0, exportTruncated: false,
        };
        recording = true;
        startButton.disabled = true;
        stopButton.disabled = false;
        exportButton.disabled = true;
        live.textContent = 'Trip recording. Waiting for speed…';
        setStatus('Trip started.');
        try {
          unsubscribe = context.vehicle.subscribeLive(['speed', 'rpm'], onSample);
        } catch (error) {
          recording = false;
          startButton.disabled = false;
          stopButton.disabled = true;
          setStatus('Could not start live data: ' + (error.message || error), true);
        }
        paintMetrics();
      };

      stopButton.onclick = async () => {
        if (!session) return;
        recording = false;
        if (unsubscribe) { unsubscribe(); unsubscribe = null; }
        const endedMs = Date.now();
        session.elapsedSeconds = Math.max(0, (endedMs - session.startedMs) / 1000);
        stopButton.disabled = true;
        startButton.disabled = false;
        exportButton.disabled = !session.samples.length;
        live.textContent = 'Trip recorder stopped.';
        paintMetrics();
        if (!session.totalSamples) {
          setStatus('No usable speed samples were recorded; no trip was saved.', true);
          return;
        }
        const summary = {
          started: session.started,
          ended: new Date(endedMs).toISOString(),
          elapsedSeconds: session.elapsedSeconds,
          distanceKm: session.distanceKm,
          movingSeconds: session.movingSeconds,
          idleSeconds: session.idleSeconds,
          sampleSeconds: session.sampleSeconds,
          movingAverageKmh: session.movingSeconds > 0 ? session.distanceKm / (session.movingSeconds / 3600) : 0,
          maxSpeedKmh: session.maxSpeed,
          maxRpm: session.maxRpm,
          gaps: session.gaps,
          sampleCount: session.totalSamples,
        };
        history = [summary, ...history].slice(0, HISTORY_LIMIT);
        paintHistory();
        try {
          await context.storage.setItem(HISTORY_KEY, JSON.stringify(history));
          setStatus('Trip summary saved.');
          context.ui.notify('Trip summary saved: ' + summary.distanceKm.toFixed(2) + ' km.');
        } catch (error) {
          setStatus('Trip finished, but its summary could not be saved: ' + (error.message || error), true);
        }
      };

      exportButton.onclick = async () => {
        if (!session || !session.samples.length) return;
        exportButton.disabled = true;
        const lines = ['timestamp_iso,speed_kmh,rpm,interval_s,distance_delta_km'];
        for (const sample of session.samples) {
          lines.push([sample.time, sample.speed, sample.rpm, sample.intervalSeconds, sample.distanceDeltaKm].map(csvCell).join(','));
        }
        try {
          const name = 'beemuu-trip-' + session.started.replace(/[:.]/g, '-') + '.csv';
          await context.fs.writeFile(name, lines.join('\n') + '\n');
          setStatus('Exported ' + session.samples.length + ' sample(s) to ' + name + '.');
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
