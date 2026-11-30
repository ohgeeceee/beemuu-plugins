# Boost Health

Compare measured boost with a target you configure, broken down by RPM band.
The plugin records boost, RPM, and load, filters out low-load cruising, and
shows sample count, average, and peak for each band.

- Use a direct `boost` channel in bar when the vehicle provides one.
- Otherwise derive gauge boost from `map_kPa` using the configured atmospheric
  pressure (default 101.3 kPa).
- Configure target boost, minimum engine load, and atmospheric pressure;
  settings persist across restarts.
- Review recent session summaries and export timestamped samples as CSV.

The target is a comparison reference, not a factory specification. Set it from
the correct stock or tuned map for your engine. Boost alone cannot distinguish
a leak, control fault, sensor error, or intentional tuner behavior. Negative
gauge pressure is normal off boost. At least 20 qualifying samples in a band
are required before a comparison is shown. Samples above 3,500 RPM are also
summarized as a high-RPM group.

Requires BeeEmUu 5.5.0 or newer. Capabilities: `ui`, `live-data`, `filesystem`.
Read-only on the vehicle; CSV files are browser downloads.
