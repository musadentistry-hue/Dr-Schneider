# TreatIQ

AI-assisted **dental treatment planning support** for clinicians.

TreatIQ helps structure case information into a phased treatment plan document that can be reviewed, refined, and presented by a licensed dental professional.

## Important Clinical Notice

TreatIQ is a **decision-support and educational tool only**.

- It does **not** diagnose, prescribe, or replace professional clinical judgment.
- All generated outputs must be independently reviewed, verified, and approved by a qualified dentist.
- Any AI-generated radiographic observations are preliminary and must be confirmed against original images.
- Literature references are informational only; applicability to an individual patient remains the clinician’s responsibility.
- No guarantee is made regarding accuracy, completeness, or clinical outcomes.

## Features

- Structured phased treatment plan generation:
  - Immediate Priority
  - Stabilisation
  - Rehabilitation
  - Aesthetics & Optimisation
- Radiographic analysis, tooth by tooth (for clinician review):
  - Universal numbering #1–#32, with mount orientation, film type and region per film
  - A separate radiolucency pass on the original, a contrast-enhanced copy and zoomed tiles
  - Tooth chart review: confirm or reject each AI finding, change a tooth's status, add your own findings and notes
  - Radiology report: study details, technique notes, findings by region, tooth chart with provisional prognosis, impression, recommendations, limitations
  - The reviewed chart and the report feed the treatment plan, and the report can be attached to the printed document
- Supporting literature lookup from indexed sources (PubMed)
- Print / Save as PDF output for case discussion

## Tech Stack

- HTML
- CSS
- JavaScript
- Deployed on Vercel

## Project Structure

- `index.html` — landing page; `app.html` — the TreatIQ application
- `api/claude.js` — proxy to the Anthropic API (`/api/generate`, `/api/analyze-xray`)
- `api/xray/` — X-ray endpoints: `inventory` (tooth charting), `radiolucency`, `report`
- `api/_xray/` — shared prompts, schemas and helpers for the X-ray endpoints (not routes)
- `xray/` — X-ray review interface (`xray-ui.js`, `xray.css`) and shared logic (`lib.js`)
- `tests/` — `xray-lib.test.js` unit tests and `dev-server.mjs` local server
- `vercel.json` — Vercel deployment configuration

## Local Development

Because this is a static web app, you can run it with any local static server.

Example using Python:

```bash
python -m http.server 8080
```

Then open:

```text
http://localhost:8080
```

To run the API functions locally as well (needs Node 22+):

```bash
ANTHROPIC_API_KEY=sk-ant-... node tests/dev-server.mjs 8080
node tests/xray-lib.test.js
```

## Deployment (Vercel)

This repository is intended for Git-connected Vercel deployment:

1. Push changes to the production branch (e.g. `main`)
2. Vercel auto-deploys the latest commit
3. If needed, redeploy from Vercel Deployments with cache disabled

The X-ray functions are allowed up to 300 seconds (`vercel.json`); a full analysis of a large film can take more than a minute.

## Branding Notes

This repository is branded as **TreatIQ**.  
Legacy DentaFlow references should be removed from active UI and documentation.

## License

Proprietary / internal use unless otherwise specified by the repository owner.
