## Plugin submission

- Plugin id: ``
- Plugin name:
- Download URL (must be https, durable — e.g. a GitHub Release asset):
- SHA-256 of the package:

### Checklist

- [ ] I followed `AUTHORING.md` and started from `packages/template/` (or document why an equivalent package layout was used)
- [ ] I built the zip with `python3 tools/package_plugin.py ...` and used its exact SHA-256 and byte size
- [ ] I tested the zip through the app's **Install from .zip** flow, including enable/open and restart persistence
- [ ] I copied `plugins/_template.json` to `plugins/<my-plugin-id>.json` and filled in every required field
- [ ] `python3 tools/validate.py` passes locally
- [ ] I ran `python3 tools/build_registry.py` and committed the updated `registry.json`
- [ ] My download URL is a permanent release asset (not a branch/latest link)
- [ ] I declared every capability my plugin uses honestly
- [ ] If I use `context.storage`, `minAppVersion` is `5.5.0` or newer

### Safety

- [ ] My plugin does NOT write to an ECU (no coding-write / ecu-flash)

If your plugin writes to an ECU, explain exactly what it writes and what
safeguards exist. These submissions require manual maintainer review.
