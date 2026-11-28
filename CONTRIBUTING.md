# Contributing to the Beemuu Plugin Marketplace

## Submitting a plugin

1. **Fork** this repository and follow [AUTHORING.md](AUTHORING.md). Copy the
   working package in `packages/template/` into your own source repository,
   rename it, and implement your plugin.
2. Build a deterministic release archive and record its size and SHA-256:
   ```bash
   python3 tools/package_plugin.py /path/to/your/plugin --out my-plugin-0.1.0.zip
   ```
   Test the zip through **Plugins → Marketplace → Install from .zip** before
   submitting it.
3. Copy `plugins/_template.json` → `plugins/<your-plugin-id>.json`.
   - The id must be lowercase kebab-case and match the filename and package.
   - Pick the closest category: `diagnostics`, `coding`, `reporting`, `data`, `ui`, `tools`.
   - If the plugin uses `context.storage`, require app version `5.5.0` or newer.
4. **Host your package.** Recommended: create a GitHub Release in your own
   plugin repo and attach the zip. Use that permanent asset URL in
   `download.url`, together with the packager's SHA-256 and byte size.
5. Validate and regenerate the registry:
   ```bash
   python3 tools/validate.py
   python3 tools/build_registry.py
   ```
6. Commit both your manifest and the regenerated `registry.json`, then open a
   PR using the plugin submission template.

## Rules

- One plugin per PR.
- HTTPS download URLs only, pointing at a permanent release asset.
- Declare all `capabilities` honestly. Anything with `coding-write` or
  `ecu-flash` gets a manual safety review before merge — this code can touch
  real vehicle hardware.
- No malware, no telemetry beacons, no phone-home without disclosure.
- Malicious or unsafe plugins can be removed at maintainer discretion.

## Updating your plugin

Open a PR editing your existing manifest: bump `version`, update
`download.url`/`sha256`, regenerate `registry.json`. Same review flow.

## Removing your plugin

Open a PR deleting your manifest and regenerating the registry, or file an
issue asking a maintainer to do it.
