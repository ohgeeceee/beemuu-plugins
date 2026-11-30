const INDEX_KEY = 'dtc-scan-journal.index.v1';
const SCAN_PREFIX = 'dtc-scan-journal.scan.';
const HISTORY_LIMIT = 5;
const MAX_STORED_CODES = 80;
const MAX_SNAPSHOT_BYTES = 8000;
const MAX_NOTE_LENGTH = 500;

let active = false;
let captureSequence = 0;

function cleanText(value, maximum) {
  return typeof value === 'string' ? value.trim().slice(0, maximum) : '';
}

function normalizeCodes(rows) {
  if (!Array.isArray(rows)) return [];
  const seen = new Set();
  const codes = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const code = cleanText(row.code, 24).toUpperCase();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    codes.push({
      code,
      description: cleanText(row.description || row.text, 160),
      status: cleanText(row.status || row.status_text, 60),
    });
    if (codes.length >= 200) break;
  }
  return codes.sort((a, b) => a.code.localeCompare(b.code));
}

function validMetadata(row) {
  return row && typeof row === 'object' && /^[a-z0-9-]+$/.test(String(row.id || '')) &&
    typeof row.date === 'string' && Number.isInteger(row.codeCount) && row.codeCount >= 0;
}

function fitSnapshotToStorage(scan) {
  const encoder = new TextEncoder();
  while (scan.codes.length && encoder.encode(JSON.stringify(scan)).length > MAX_SNAPSHOT_BYTES) {
    scan.codes.pop();
    scan.truncated = true;
  }
  scan.storedCodeCount = scan.codes.length;
  if (encoder.encode(JSON.stringify(scan)).length > MAX_SNAPSHOT_BYTES) {
    throw new Error('Fault metadata is too large for private plugin storage.');
  }
}

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function comparisonRows(current, previous) {
  const before = new Map((previous ? previous.codes : []).map(code => [code.code, code]));
  const now = new Map(current.codes.map(code => [code.code, code]));
  const rows = [];
  for (const [code, detail] of now) {
    rows.push({ state: before.has(code) ? 'persistent' : 'new', code, current: detail, previous: before.get(code) });
  }
  if (previous) {
    for (const [code, detail] of before) {
      if (!now.has(code)) rows.push({ state: 'resolved', code, current: null, previous: detail });
    }
  }
  const order = { new: 0, persistent: 1, resolved: 2 };
  return rows.sort((a, b) => order[a.state] - order[b.state] || a.code.localeCompare(b.code));
}

export async function activate(context) {
  active = true;
  let scans = [];
  let selected = null;
  let previous = null;
  let loadError = '';
  const cache = new Map();

  try {
    const raw = await context.storage.getItem(INDEX_KEY);
    const parsed = raw ? JSON.parse(raw) : { scans: [] };
    if (!parsed || !Array.isArray(parsed.scans)) throw new Error('Saved journal index has an invalid shape.');
    scans = parsed.scans.filter(validMetadata).slice(0, HISTORY_LIMIT);
  } catch (error) {
    loadError = 'Saved journal could not be loaded: ' + (error.message || error);
  }

  context.ui.registerPanel({
    title: 'DTC Scan Journal',
    render(container) {
      container.innerHTML = `
        <div style="font-family:sans-serif;max-width:860px;">
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <button id="dj-capture" type="button">Capture snapshot</button>
            <button id="dj-json" type="button" disabled>Export JSON</button>
            <button id="dj-csv" type="button" disabled>Export comparison CSV</button>
          </div>
          <p id="dj-status" role="status" style="min-height:20px;color:#52606d;"></p>
          <section aria-label="Snapshot history" style="margin:10px 0;padding:10px;border:1px solid #d7dde3;border-radius:6px;">
            <label for="dj-history">Saved snapshot</label>
            <select id="dj-history" style="margin-left:6px;max-width:100%;"></select>
            <div id="dj-meta" style="margin:7px 0;color:#52606d;font-size:13px;"></div>
            <label for="dj-note" style="display:block;margin-top:6px;">Visit note</label>
            <textarea id="dj-note" rows="2" maxlength="500" style="width:100%;margin-top:4px;" placeholder="Repair, symptoms, or work performed"></textarea>
            <button id="dj-save-note" type="button" style="margin-top:5px;" disabled>Save note</button>
          </section>
          <div id="dj-summary" role="status" style="padding:10px;border-radius:6px;background:#eef2f5;"></div>
          <div style="overflow-x:auto;">
            <table style="width:100%;border-collapse:collapse;margin-top:8px;">
              <thead><tr>
                <th style="text-align:left;padding:6px;border-bottom:1px solid #bcc5cd;">Change</th>
                <th style="text-align:left;padding:6px;border-bottom:1px solid #bcc5cd;">Code</th>
                <th style="text-align:left;padding:6px;border-bottom:1px solid #bcc5cd;">Description</th>
                <th style="text-align:left;padding:6px;border-bottom:1px solid #bcc5cd;">Status</th>
              </tr></thead>
              <tbody id="dj-body"></tbody>
            </table>
          </div>
          <p style="font-size:12px;color:#62717e;">Captures use the app's current fault-memory result. Run a normal fault-memory read first for fresh data. Five snapshots and up to 80 unique codes per snapshot are retained.</p>
        </div>`;

      const captureButton = container.querySelector('#dj-capture');
      const jsonButton = container.querySelector('#dj-json');
      const csvButton = container.querySelector('#dj-csv');
      const history = container.querySelector('#dj-history');
      const note = container.querySelector('#dj-note');
      const saveNoteButton = container.querySelector('#dj-save-note');
      const status = container.querySelector('#dj-status');
      const metadata = container.querySelector('#dj-meta');
      const summary = container.querySelector('#dj-summary');
      const body = container.querySelector('#dj-body');

      function setStatus(message, isError = false) {
        status.textContent = message;
        status.style.color = isError ? '#a31515' : '#52606d';
      }

      function paintHistory() {
        history.replaceChildren();
        for (const scan of scans) {
          const option = document.createElement('option');
          option.value = scan.id;
          option.textContent = new Date(scan.date).toLocaleString() + ' · ' + scan.codeCount + ' code(s)';
          history.appendChild(option);
        }
        history.disabled = !scans.length;
        if (selected) history.value = selected.id;
        note.disabled = !selected;
        saveNoteButton.disabled = !selected;
        note.value = selected ? selected.note || '' : '';
        jsonButton.disabled = !selected;
        csvButton.disabled = !selected || !previous;
        if (!selected) {
          metadata.textContent = 'No saved snapshots.';
          return;
        }
        metadata.textContent = (selected.vin || 'VIN unavailable') + ' · ' +
          selected.codeCount + ' code(s)' + (selected.truncated ? ' · partial snapshot: some codes omitted for storage' : '');
      }

      function paintComparison() {
        body.replaceChildren();
        if (!selected) {
          summary.textContent = 'Capture a snapshot to create a baseline.';
          return;
        }
        const rows = comparisonRows(selected, previous);
        const counts = { new: 0, persistent: 0, resolved: 0 };
        for (const row of rows) counts[row.state] += 1;
        summary.textContent = previous
          ? `Compared with ${new Date(previous.date).toLocaleString()}: ${counts.new} new, ${counts.persistent} persistent, ${counts.resolved} resolved.` +
            ((selected.truncated || previous.truncated) ? ' Partial snapshot: new/resolved results may be incomplete.' : '')
          : 'Baseline snapshot. Capture another snapshot to see new and resolved codes.';
        summary.style.background = counts.new ? '#fff3e0' : counts.resolved ? '#e8f5e9' : '#eef2f5';
        if (!rows.length) {
          const row = document.createElement('tr');
          const cell = document.createElement('td');
          cell.colSpan = 4;
          cell.textContent = previous ? 'No codes in either snapshot.' : 'No fault codes in this snapshot.';
          cell.style.padding = '10px';
          row.appendChild(cell);
          body.appendChild(row);
          return;
        }
        for (const item of rows) {
          const detail = item.current || item.previous;
          const row = document.createElement('tr');
          const values = [item.state, item.code, detail.description || 'No description', detail.status || '—'];
          values.forEach((value, index) => {
            const cell = document.createElement('td');
            cell.textContent = value;
            cell.style.cssText = 'padding:6px;border-bottom:1px solid #e3e8ec;vertical-align:top;';
            if (index === 0) cell.style.color = item.state === 'new' ? '#a34500' : item.state === 'resolved' ? '#1b6e32' : '#52606d';
            row.appendChild(cell);
          });
          body.appendChild(row);
        }
      }

      async function loadSnapshot(meta) {
        if (cache.has(meta.id)) return cache.get(meta.id);
        const raw = await context.storage.getItem(SCAN_PREFIX + meta.id);
        const scan = raw ? JSON.parse(raw) : null;
        if (!scan || !Array.isArray(scan.codes)) throw new Error('Snapshot data is missing or invalid.');
        cache.set(meta.id, scan);
        return scan;
      }

      async function selectSnapshot(id) {
        const index = scans.findIndex(scan => scan.id === id);
        if (index < 0 || !active) return;
        setStatus('Loading snapshot…');
        try {
          const next = await loadSnapshot(scans[index]);
          const older = scans[index + 1];
          const prior = older ? await loadSnapshot(older) : null;
          if (!active) return;
          selected = next;
          previous = prior;
          paintHistory();
          paintComparison();
          setStatus('');
        } catch (error) {
          setStatus('Could not open snapshot: ' + (error.message || error), true);
        }
      }

      captureButton.onclick = async () => {
        captureButton.disabled = true;
        setStatus('Reading the current VIN and fault-memory result…');
        try {
          const dtcPromise = context.vehicle.readDtc();
          let vin = null;
          try { vin = await context.vehicle.readVin(); } catch { vin = null; }
          const allCodes = normalizeCodes(await dtcPromise);
          const date = new Date().toISOString();
          const id = Date.now().toString(36) + '-' + (++captureSequence).toString(36);
          const scan = {
            version: 1,
            id,
            date,
            vin: cleanText(vin, 17).toUpperCase() || null,
            note: '',
            codeCount: allCodes.length,
            truncated: allCodes.length > MAX_STORED_CODES,
            codes: allCodes.slice(0, MAX_STORED_CODES),
          };
          fitSnapshotToStorage(scan);
          const meta = { ...scan, codes: undefined };
          const evicted = scans.slice(HISTORY_LIMIT - 1);
          scans = [meta, ...scans].slice(0, HISTORY_LIMIT);
          cache.set(id, scan);
          let saved = false;
          try {
            await context.storage.setItem(SCAN_PREFIX + id, JSON.stringify(scan));
            await context.storage.setItem(INDEX_KEY, JSON.stringify({ version: 1, scans }));
            saved = true;
          } catch (error) {
            setStatus('Snapshot is available in this panel but could not be saved: ' + (error.message || error), true);
          }
          for (const old of evicted) {
            cache.delete(old.id);
            if (saved) {
              try { await context.storage.removeItem(SCAN_PREFIX + old.id); } catch { /* old data remains private and bounded by the app quota */ }
            }
          }
          if (!active) return;
          selected = scan;
          previous = scans[1] ? await loadSnapshot(scans[1]) : null;
          paintHistory();
          paintComparison();
          if (saved) {
            setStatus(scan.truncated ? `Snapshot saved with ${scan.storedCodeCount} of ${scan.codeCount} sorted unique codes; the rest were omitted to fit storage.` : 'Snapshot saved.');
            context.ui.notify('DTC snapshot saved with ' + scan.codeCount + ' code(s).');
          }
        } catch (error) {
          setStatus('Capture failed: ' + (error.message || error), true);
        } finally {
          if (active) captureButton.disabled = false;
        }
      };

      history.onchange = () => { void selectSnapshot(history.value); };

      saveNoteButton.onclick = async () => {
        if (!selected) return;
        saveNoteButton.disabled = true;
        selected.note = note.value.trim().slice(0, MAX_NOTE_LENGTH);
        const meta = scans.find(scan => scan.id === selected.id);
        if (meta) meta.note = selected.note;
        try {
          await context.storage.setItem(SCAN_PREFIX + selected.id, JSON.stringify(selected));
          await context.storage.setItem(INDEX_KEY, JSON.stringify({ version: 1, scans }));
          setStatus('Note saved.');
        } catch (error) {
          setStatus('Note could not be saved: ' + (error.message || error), true);
        } finally {
          if (active) saveNoteButton.disabled = false;
        }
      };

      jsonButton.onclick = async () => {
        if (!selected) return;
        try {
          const name = 'beemuu-dtc-journal-' + selected.date.replace(/[:.]/g, '-') + '.json';
          await context.fs.writeFile(name, JSON.stringify(selected, null, 2));
          setStatus('Exported ' + name + '.');
        } catch (error) {
          setStatus('JSON export failed: ' + (error.message || error), true);
        }
      };

      csvButton.onclick = async () => {
        if (!selected || !previous) return;
        const lines = ['change,code,current_description,current_status,previous_description,previous_status'];
        for (const row of comparisonRows(selected, previous)) {
          lines.push([
            row.state, row.code, row.current && row.current.description, row.current && row.current.status,
            row.previous && row.previous.description, row.previous && row.previous.status,
          ].map(csvCell).join(','));
        }
        try {
          const name = 'beemuu-dtc-comparison-' + selected.date.replace(/[:.]/g, '-') + '.csv';
          await context.fs.writeFile(name, lines.join('\n') + '\n');
          setStatus('Exported ' + name + '.');
        } catch (error) {
          setStatus('CSV export failed: ' + (error.message || error), true);
        }
      };

      paintHistory();
      paintComparison();
      if (loadError) setStatus(loadError, true);
      else if (scans.length) void selectSnapshot(scans[0].id);
      else setStatus('No snapshots yet. Capture one to create a baseline.');
    },
  });
}

export function deactivate() {
  active = false;
}
