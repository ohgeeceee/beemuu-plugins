# Battery & Charging Analyzer

Record battery voltage with engine RPM and separate the samples into
engine-off and engine-running groups. The panel reports sample counts,
minimum/average/maximum voltage, and a cautious assessment of resting voltage
and alternator charging behavior.

- Start a recording while the engine is off, then start the engine to capture
  both states in one session.
- Review live state and voltage, session statistics, and recent summaries.
- Export timestamped voltage/RPM samples as CSV.
- Keep the eight most recent session summaries in private plugin storage.

At least 20 samples in a group are required before that group is assessed.
Typical 12 V reference bands are guidance, not a battery or alternator
diagnosis. Temperature, battery chemistry, electrical loads, sampling rate,
and energy-management strategy all affect voltage. This plugin cannot measure
cranking voltage reliably unless the host samples during cranking.

Requires BeeEmUu 5.5.0 or newer. Capabilities: `ui`, `live-data`, `filesystem`.
Read-only on the vehicle; CSV files are browser downloads.
