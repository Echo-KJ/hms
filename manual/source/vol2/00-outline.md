# Volume 2 — Training Workbook: Outline

Target reader: 21-year-old B.Com student developer, studying on A4 paper.
Verification rule: Every claim cites a file path or test name and carries `[VERIFIED]`, `[REPORTED]`, or `[NOT VERIFIED]`. Every browser UI walkthrough step carries `[NOT VERIFIED IN BROWSER]` unless covered by an automated browser test (none exist yet). Zero real hotel/guest/phone/ID data.

## Frontmatter (`00-frontmatter.html`)
- Cover page (title, Volume 2, "Sample project: Hotel Management System", generation date `2026-12-17`)
- How to use this workbook and print it
- Table of Contents (5 chapters + sections)

## Chapters
1. `01-hotel-operations.html` — Hotel Operations Through Our Software
   - Universal hotel operations first, then configurable per-property policies
   - All 18 operational concepts (room inventory, room types, availability, reservations, walk-ins, guest registration, check-in, room change at check-in, early check-in, check-out, overstay, no-show, cancellation, cleaning cycle, out-of-order blocks, staff permissions, audit log, daily routine): meaning, hotel need, how our software handles it, support status, missing (`NOT IMPLEMENTED YET`)
2. `02-hands-on-tests.html` — Hands-On Browser Tests (Sample Data Only)
   - All 16 manual browser tests (`owner` login through daily register print)
   - Each with objective, role, starting conditions, exact page, step-by-step clicks (`[NOT VERIFIED IN BROWSER]`), sample test data, expected result, where to verify, failure signs, troubleshooting
3. `03-demo-scripts.html` — Demo Scripts & Conversations
   - Plain-words product summary
   - 5-min Owner demo, 15-min Receptionist demo, 5-min Housekeeping demo, full daily walkthrough
   - Explaining security/permissions & what is NOT supported yet
   - Sample conversations with Owner, Receptionist, Housekeeping staff
4. `04-faq-and-troubleshooting.html` — FAQ, Common Staff Mistakes & Troubleshooting Table
   - Common mistakes by Receptionist, Housekeeping, and Managers
   - Troubleshooting matrix (`Symptom | Likely Cause | What to Check | Who Fixes It`)
5. `05-study-plan.html` — 12-Session Study Plan (30 Minutes Each)
   - Each session: 20m learn, 5m break, 5m recall; objective, files/pages, exercise, 5 recall questions, what to explain afterwards
   - Sessions 1–11 + Session 12 Final Practical Exam with complete Answer Key
