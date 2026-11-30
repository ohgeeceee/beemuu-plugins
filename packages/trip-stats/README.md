# Trip Stats

A manual trip recorder driven by vehicle speed and engine RPM. It integrates
speed over time to estimate distance and reports elapsed time, moving and idle
time, average and maximum speed, maximum RPM, and idle share.

- Start and stop a trip from the panel; live totals update as samples arrive.
- Save a compact summary automatically when the trip stops.
- Review the ten most recent trip summaries after restarting BeeEmUu.
- Export timestamped speed/RPM samples and per-second distance deltas as CSV.

Speed must use km/h, as in BeeEmUu's standard `vehicleSpeed` channel. Sample
gaps over two seconds are excluded from distance and moving/idle totals and
are counted in the panel. The CSV retains at most 5,000 samples; aggregate
statistics continue if that export cap is reached. Distance is an estimate,
not an odometer replacement. No fuel-economy claim is made because no fuel
flow channel is required.

Requires BeeEmUu 5.5.0 or newer. Capabilities: `ui`, `live-data`, `filesystem`.
Read-only on the vehicle; CSV files are browser downloads.
