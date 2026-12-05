---
version: 1
slug: "src-chain-of-command-observatory-static-index-html"
primary_target: "src/chain_of_command/observatory/static/index.html"
related_targets: ["src/chain_of_command/observatory/static/styles.css","src/chain_of_command/observatory/static/app.js"]
---

# Surface Brief — Chain of Command Observatory

- **Scope:** Whole-surface ground-up replacement (`src/chain_of_command/observatory/static/index.html`, `styles.css`, `app.js`) + supporting Observatory API hooks (`app.py`, `_shared.py`, `cli.py`).
- **Mode:** `operate` (live verification workbench & hackathon judging console).
- **Audience & Jobs:** SEED Hackathon 2026 Brief 02 judges verifying multi-agent claims across 5 sealed domains (including blind A/B grading vs. single-agent baseline) and engineers launching, cancelling, and debugging live/failed runs.
- **Constraints:** Zero-build vanilla HTML/CSS/ESM served offline by Starlette; self-hosted local `.woff2` fonts (Barlow + JetBrains Mono, zero runtime CDN calls); WCAG AA `>= 4.5:1` across Daylight and Night Split-Flap themes; full-width responsive (`390px` / `820px` / `1440px`); preserve `import-linter` Contract #3 via dependency-injected launch/cancel hooks.

## Direction contract

**THESIS:** An airport-concourse verification console where saturated Schiphol-yellow overhead wayfinding bands, stark black inset pictograms, and monumental gate codes route judges straight from any synthesized verdict claim to its verbatim sandbox proof—refusing generic slate SaaS dashboards, KPI stat-card stacks, and unverified raw JSON walls.

**OWN-WORLD:** Committed Schiphol yellow (`#FFCC00`) strictly confined to the sticky overhead wayfinding band, active route markers, and Night Split-Flap (`#0B0B0B`) board telemetry; sign black (`#0B0B0B`) inset square pictograms with unified 2px geometric SVG arrows; crisp architectural `1px`/`2px` black rules and subtle `4px–6px` corners (zero drop shadows, zero thick colored side-bars); warm concourse alabaster (`#F4F4F1`) lifting pure white (`#FFFFFF`) 68ch reading sheets; self-hosted Barlow (400–800) + JetBrains Mono (400–600) with tabular numerals; restrained semantic transit ink (`#0F766E` verified, `#B91C1C` blocked, `#1D4ED8` live).

**STORY:** Within five seconds a judge reads the run's prompt and Markdown verdict, confirms zero unbacked claims on the overhead stage strip, clicks any inline `@F#`/`@E_sbx` citation to inspect verbatim sandbox stdout or unified patch diffs in the sticky Proof Plate rail, launches or cancels live runs directly from the header, and casts an uncontaminated blind A/B vote before revealing Team vs. Baseline identities.

**FIRST VIEWPORT:** Sticky `#FFCC00` overhead wayfinding header (`76px`) carrying a black inset arrow pictogram, monumental tabular gate code (`W3`), run prompt title, metadata line, verified status badge, Launch Run action, Cancel action (when running), and Daylight/Night Board toggle; directly below sits a `#0B0B0B` sub-navigation bar (`Verdict Bay`, `DAG Corridors`, `SCADG Proofs`, `Rework & Diffs`, `Blind A/B Gate`) with live SSE/rollback status; underneath, a 3-column workbench (`280px` searchable Run Concourse rail, fluid central Verdict Bay with 4-step route strip + expandable prompt + 68ch Markdown synthesis, and `360px` sticky Proof Plate & Patch Diff inspector).

**FORM:** `wayfinding-cartography-signage-terminal-yellow-wayfinding` (challenger card `r1-schiphol`, verdict `competitive`, chosen by user on Round 2 `bolder` roll; code-led build; `seed:153912e77cf1492d`). Signature interaction: clicking any inline citation, DAG task, SCADG node, or rejection target locks its Proof Plate into the right bay and traces its upstream/downstream dependency course in Schiphol yellow over a dimmed base graph, paired with split-flap stage telemetry transitions.

**FINISH:** unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
