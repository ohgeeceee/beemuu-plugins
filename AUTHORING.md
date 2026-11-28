# Author a BeeEmUu marketplace plugin

The starter in `packages/template/` is a working, offline-safe plugin. The
marketplace package is a zip containing exactly these three files at its root:

```
plugin.json
main.js
README.md
```

## 1. Copy and rename the starter

Copy `packages/template/` into your own source repository. Edit `plugin.json`:

```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "0.1.0",
  "entry": "main.js",
  "capabilities": ["ui"]
}
```

The id is lowercase kebab-case, `entry` must be `main.js`, and version is
`X.Y.Z`. Declare only capabilities you use:

- `ui`: register panels and send notifications.
- `read-vin`, `read-dtc`, `live-data`: request the corresponding vehicle reads.
- `filesystem`: browser downloads only; no direct disk access.
- `network`, `clear-dtc`, `coding-write`, `ecu-flash`: reserved and refused by
  the current app. Do not submit a plugin that depends on them.

## 2. Use the runtime API

`main.js` exports `activate(context)` and may export `deactivate()`. The plugin
runs in a sandboxed iframe with an opaque origin and no network access.

- `context.app.version`: current app version.
- `context.ui.registerPanel({title, render})`: render with normal DOM methods.
- `context.ui.notify(message)`: show a short app notification.
- `context.vehicle.readVin()` / `readDtc()`: promise-based reads when declared.
- `context.vehicle.subscribeLive(pids, callback)`: subscribe when declared;
  call the returned function to unsubscribe.
- `context.fs.writeFile(name, data)`: save a browser download when declared.

BeeEmUu v5.5.0 adds private per-plugin storage to every marketplace package:

```js
await context.storage.setItem("my-plugin.setting", "value");
const value = await context.storage.getItem("my-plugin.setting"); // string|null
await context.storage.removeItem("my-plugin.setting");
await context.storage.clear();
```

Keys and values are converted to strings by the API. Limits are 100 keys,
80 UTF-8 bytes per key, 16 KiB per value, and 64 KiB total per plugin. Quota and
validation errors reject the promise; handle them visibly. Users can inspect
package/data sizes and clear saved data from the plugin card. Updates preserve
data; removing the plugin deletes it. If you use `context.storage`, set the
marketplace manifest's `minAppVersion` to `5.5.0` or newer.

## 3. Package and test locally

From the repository root, run the stdlib-only packager:

```bash
python3 tools/package_plugin.py /path/to/your/plugin --out my-plugin-0.1.0.zip
```

It validates the descriptor, creates a reproducible zip, and prints its exact
size and lowercase SHA-256. In BeeEmUu, open **Plugins → Marketplace → Install
from .zip**, select the archive, inspect the source and full local digest, then
confirm. Sideloads start disabled and are explicitly marked unverified because
no registry digest exists yet. Enable and exercise the plugin, including
restart persistence and storage-full/error behavior where relevant.

## 4. Publish a release asset

Create a GitHub Release in your own repository and attach the zip as a permanent
versioned asset. Use its HTTPS URL, the packager's SHA-256, and byte size in the
marketplace manifest. Do not use a branch, `latest`, or mutable download link.

## 5. Submit the marketplace manifest

Copy `plugins/_template.json` to `plugins/<your-plugin-id>.json` and fill every
field. The manifest id and filename must match the package descriptor. Add an
optional `changelog` string (up to 4,000 characters) describing this version;
BeeEmUu shows it before install/update consent.

Then regenerate and validate the registry:

```bash
python3 tools/validate.py
python3 tools/build_registry.py
```

Commit the manifest and regenerated `registry.json`, then open one plugin per
pull request using the submission template. CI revalidates the manifest and
checks that the registry is current. See `CONTRIBUTING.md` for review and
safety rules. Registry listings are signed at deployment, and every download
is SHA-256 verified before extraction.
