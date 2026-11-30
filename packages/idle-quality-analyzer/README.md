# Idle Quality Analyzer

Measure idle RPM stability instead of relying on a momentary glance at the
tachometer. The plugin accepts samples only when the car is stationary, RPM is
in a plausible idle range, and coolant is at least 70 °C.

- Configure the expected warm idle RPM for the vehicle.
- See live qualification status, accepted/excluded sample counts, mean RPM,
  standard deviation, and observed range.
- Get a cautious stability assessment after 60 accepted samples.
- Retain eight session summaries and export accepted samples as CSV.

Standard deviation describes RPM variation in the captured samples; it does
not identify the cause. Loads such as air conditioning, steering input, gear
selection, and electrical consumers can legitimately change idle speed. Keep
those conditions consistent when comparing sessions. Rough running with
little RPM variation may not be detected.

Requires BeeEmUu 5.5.0 or newer. Capabilities: `ui`, `live-data`, `filesystem`.
Read-only on the vehicle; CSV files are browser downloads.
