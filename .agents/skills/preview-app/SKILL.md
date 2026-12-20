---
name: preview-app
description: >-
  Starts a local static preview server for the EPStudy web app and verifies runtime behavior,
  localStorage state preservation, and deployment configuration. Use when the user asks to
  preview, run locally, test in the browser, or verify deployment readiness for EPStudy.
---

# Preview App Skill

Use this skill to serve EPStudy locally and verify runtime behavior without introducing build tooling.

## Reference

See [docs/operations.md](../../../docs/operations.md) for hosting details, GitHub Pages domains, and the full deployment checklist.

## Procedures

### 1. Start the Local Static Server

Serve the repository root over HTTP to avoid `file://` origin restrictions:

```powershell
python -m http.server 8000
```

Alternatively, use Node:

```powershell
npx serve -p 8000 .
```

Open `http://localhost:8000/` to inspect the app.

### 2. Verify Core App Behavior

- Confirm no uncaught console errors occur during bootstrap (`app-shell.js` and `app-*.js` modules).
- Confirm `localStorage` continues using key `epstudy_secure_pro_v6` and the restore shields in `app-state.js` / `app-shell.js` remain intact.
- Confirm key views (Dashboard, Calendar, Focus Timer, Settings) render and respond properly.

### 3. Run Automated Codebase Audit

Before concluding, run the workspace audit to verify JS syntax, single-source-of-truth module boundaries, and markdown links:

```powershell
node .agents/skills/audit-codebase/scripts/audit.js
```
