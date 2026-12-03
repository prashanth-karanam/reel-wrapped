# Reel Wrapped

A local-first analytics dashboard for Instagram direct message Reel shares. It parses multi-file and ZIP export archives on-device, calculates send ratios, streaks, and response times, offers AI-powered friendship diagnoses, and exports 1080x1920 story summary cards.

## Features

- **Official Instagram Browser Sign-In**: Opens `instagram.com/accounts/login/` directly in a local Chrome, Edge, or Brave window, automatically captures your session once signed in, and closes cleanly.
- **ZIP and Multi-file JSON Parser**: Extracts and merges conversation threads from Meta data downloads directly in the browser.
- **On-Device Telemetry**: Calculates honest send/receive ratios, active and peak streaks, late-night transmission indexes, and response reflex times.
- **AI Brainrot Diagnosis**: Powered by Google Gemini 2.5 Flash with an on-device heuristic fallback when offline or when no API key is set.
- **Ghost Radar & 9:16 Spectator**: Inspect individual shared reels, search captions, and open original Instagram links.
- **1080x1920 Canvas Exporter**: Generates story cards across 6 visual themes with instant PNG download or clipboard copy.
- **IndexedDB Vault**: Stores all parsed data locally on your device with multi-account switching.

## Getting Started

### Prerequisites

Node.js v22 or higher is required (plus Chrome, Edge, or Brave for direct browser login).

### Installation

```bash
npm install
```

### Running the App

Start the development server:

```bash
npm run dev
```

Open `http://localhost:3000` in your web browser.

### Building for Production

Compile the client and server bundle:

```bash
npm run build
```

Run the production server:

```bash
npm start
```

### Testing and Linting

Run automated unit tests:

```bash
npm test
```

Run TypeScript verification:

```bash
npm run lint
```
