# DTC Scan Journal

Build a local history of fault-memory snapshots and see what changed between
visits. The plugin compares codes automatically and labels them **new**,
**persistent**, or **resolved**.

- Capture the VIN and the app's current fault-memory result in one action.
- Keep the five most recent snapshots in private plugin storage.
- Review code descriptions and status text, add a note to each visit, and
  select any retained snapshot.
- Export a snapshot as JSON or its comparison with the previous visit as CSV.
- Store at most 80 codes per snapshot and automatically retain fewer when
  needed to fit storage quotas. The panel and exports identify partial
  snapshots; their new/resolved comparisons may be incomplete.

BeeEmUu exposes the most recent fault-memory read to plugins. Run the app's
normal fault-memory scan first when you need a fresh vehicle read. This plugin
never clears fault memory or writes to an ECU.

Requires BeeEmUu 5.5.0 or newer. Capabilities: `ui`, `read-vin`, `read-dtc`,
`filesystem`. Exports are browser downloads; journal data remains in private
plugin storage until the plugin is removed or its data is cleared.
