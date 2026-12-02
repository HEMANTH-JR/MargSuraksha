# MargSuraksha — Road Accident Prediction & Navigation Safety System

A full-stack, web-based Road Accident Prediction and Navigation Safety System built with React, TypeScript, Express, SQLite, Leaflet/OpenStreetMap, OSRM/Nominatim routing, Web Speech API (English `en-IN` and Kannada `kn-IN`), and an integrated Machine Learning accident risk classifier.

> **Safety Notice:** MargSuraksha is an academic and decision-support navigation prototype. It is **not** a certified safety system. Route risk scores and ML predictions are statistical estimates dependent on the completeness and freshness of available hazard records and synthetic training data.

---

## Core Features

1. **Interactive OpenStreetMap & 15 Hazard Categories (`src/components/HazardMap.tsx`)**
   - Distinct markers for Accident Blackspots, Sharp Curves, Hairpin Bends, Steep Hills/Ghats, Dangerous Intersections, Blind Crossings, Road Construction, Landslide-Prone Areas, Fog-Prone Zones, Potholes, Narrow Bridges, Railway Crossings, Waterlogging, Animal Crossings, and School Zones.
   - Toggleable map layers (Blackspots, Road Hazards, Construction, Hill & Ghat Roads, Candidate Unverified Reports, Route Polylines).
   - Detailed popups showing hazard category, risk level, warning distance, verification status, last-updated date, and English/Kannada safety instructions.

2. **Smart Trip Planning & Route Risk Engine (`src/server/routing.ts`, `src/services/riskEngine.ts`)**
   - Geocoding via Nominatim (with built-in Indian highway/ghat gazetteer) and routing via OSRM (with regional corridor fallback).
   - Evaluates up to 3 route alternatives: **Fastest Route**, **Lower Estimated Risk Route**, and **Balanced Route**.
   - Multi-factor 0–100 Route Score combining Accident Risk, Hazard Density, Road Geometry, Weather Risk, and Construction Risk weights, alongside data confidence and disclaimer.

3. **Live GPS Tracking & Route-Ahead Alert Engine (`src/services/geo.ts`, `server.ts`)**
   - Continuous browser `navigator.geolocation.watchPosition()` integration and interactive route drive simulation.
   - Projects vehicle position onto the selected route polyline so warnings trigger **only** for verified, non-expired hazards strictly ahead of the vehicle—never behind or off-route—with speed/visibility-adjusted stopping distance thresholds and alert deduplication.
   - Location privacy controls allowing drivers to toggle GPS ping persistence or delete stored GPS history.

4. **Bilingual Voice Assistant (English `en-IN` & Kannada `kn-IN`) (`src/services/voiceCommands.ts`)**
   - Uses browser `SpeechRecognition` and `SpeechSynthesis` plus clickable command triggers for deterministic voice commands (`Start navigation`, `Stop navigation`, `Find another route`, `What hazards are ahead?`, `Show nearby petrol pumps`, `Change language to Kannada/English`, and Kannada equivalents).

5. **Machine Learning Accident Risk & Severity Prediction (`src/ml/trainer.ts`, `src/ml/predictor.ts`)**
   - Trains and compares **Random Forest Classifier**, **Decision Tree Classifier**, and **Logistic Regression (OvR)** on an 80/20 holdout split of `data/accident_data.csv` (labelled synthetic academic dataset).
   - Persists the trained model and real evaluation metrics (Accuracy, Macro Precision, Macro Recall, Macro F1, Confusion Matrix) to `ml/saved_model/trained_model.json`.

6. **User Hazard Reporting & Admin Verification Portal (`src/components/ReportHazardView.tsx`, `src/components/AdminDashboard.tsx`)**
   - Drivers can submit hazard reports with category, GPS/map-pinned coordinates, description, and optional validated photo (`PNG`/`JPEG`/`WEBP` under 2 MB).
   - Reports enter a `pending` queue; only Admin-verified, non-expired hazards trigger critical automatic alerts.
   - Admin Dashboard provides KPI analytics, category distribution chart, report moderation with optional expiry dates, hazard CRUD management, user list, and notification delivery logs.

---

## Local Setup & Execution (VS Code / Terminal)

1. **Install dependencies:**
   ```bash
   npm install
   ```
2. **Configure environment variables (optional):**
   Copy `.env.example` to `.env` if setting server secrets:
   - `ADMIN_PASSCODE`: Optional server-side admin passcode. If unset, the Admin Portal displays a one-time **First-Run Admin Setup** form to claim the initial administrator account securely.
   - `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`: Optional SMS delivery credentials.
   - `EMAIL_WEBHOOK_URL`, `SMTP_FROM`: Optional email relay endpoint.
   - `GEMINI_API_KEY`: Optional Gemini API key (all core navigation, safety alerts, and bilingual voice commands operate deterministically without it).

3. **Run unit tests:**
   ```bash
   npm test
   ```

4. **Start development server (Port 3000):**
   ```bash
   npm run dev
   ```
   SQLite (`data/margsuraksha.db`) and the trained ML model (`ml/saved_model/trained_model.json`) initialize automatically on server startup.

5. **Production build & start:**
   ```bash
   npm run build
   npm start
   ```

---

## Demo & Security Notes

- **Demo Driver Account:** `driver@margsuraksha.in` / `Driver@123` (available via the "Use Demo Driver" helper on the Sign In modal).
- **Admin Account:** Claimed securely via the First-Run Admin Setup form in the Admin Portal (or configured via `ADMIN_PASSCODE` in server environment variables).
- **Passwords & Sessions:** Passwords are salted and hashed with `scrypt`; sessions use `HttpOnly` cookies / in-memory `Bearer` tokens and CSRF origin verification.
