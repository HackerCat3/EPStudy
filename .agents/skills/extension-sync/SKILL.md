---
name: extension-sync
description: >-
  Guides modifying, validating, and verifying the optional EPStudy companion Chrome/Edge
  extension (Manifest V3 service worker, Canvas/TeamSnap/Membean scrapers, and website bridge).
  Use when working on files under extension/ or debugging web-app-to-extension sync messages.
---

# Extension Sync Skill

Use this skill whenever editing or troubleshooting the optional EPStudy companion browser extension (`extension/`).

## References

- [docs/extension.md](../../../docs/extension.md): Architecture, supported school domains, message contracts (`EPSTUDY_PING`, `EPSTUDY_PONG`, `EPSTUDY_REQUEST_SYNC`, `EPSTUDY_PAYLOAD`, `EPSTUDY_FETCH_TEXT`, `EPSTUDY_SAVE_EXPORTED_TASKS`), and sync lifecycle.
- [extension/README.md](../../../extension/README.md): Unpacked Chrome/Edge installation steps and permissions justification.

## Guardrails

- Keep permissions minimal in [extension/manifest.json](../../../extension/manifest.json); do not add broad host patterns such as `<all_urls>`.
- Preserve the `window.postMessage` / CustomEvent contract between [extension/website-bridge.js](../../../extension/website-bridge.js) and `app-shell.js`.
- Keep the EPStudy web app fully functional without the extension installed.

## Verification Steps

1. **Validate extension JavaScript syntax**:
   ```powershell
   Get-ChildItem -Path extension -Filter *.js | ForEach-Object { node -c $_.FullName }
   ```
2. **Validate `extension/manifest.json` JSON syntax**:
   ```powershell
   node -e "JSON.parse(require('fs').readFileSync('extension/manifest.json', 'utf8')); console.log('manifest.json OK');"
   ```
3. **Run the workspace audit**:
   ```powershell
   node .agents/skills/audit-codebase/scripts/audit.js
   ```
4. **Manual browser check (when needed)**: Reload the unpacked extension at `chrome://extensions` and confirm sync messages against an open EPStudy tab.
