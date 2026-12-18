# Dml FullPP — Personal Local Companion

**Private, owner-only, interactive mode.** This is not a web service for linking visitors' WhatsApp accounts. It is designed to run on your computer, or on your own secured VPS accessed via an SSH tunnel, for one configured account that you own. It is not intended for Vercel, Render, public proxying, or unattended hosting.

The local browser handles photo selection and job status. The private terminal operator must explicitly approve every operation and receives the actual WhatsApp-generated pairing code in the terminal. The HTTP API never returns a pairing code, account credentials, or session data. There is no chat-reading or message-sending application feature.

## Prerequisites

- Node.js 22 or later, npm and Git.
- The frontend and backend repositories cloned side by side.
- An interactive terminal under your control and an official WhatsApp app on your own phone.

The package is pinned to the requested [Dml-Baileys1](https://github.com/DAUDY17/Dml-Baileys1) Git revision `d7a4daa6e64fa4621982019759bb1b649ca4d8e1`. The package name is `toxic-baileys`. Its protocol is unofficial, grants broader linked-device access than a photo-only permission, and may change or stop working. The fork's relevant APIs were reviewed, but this is not a comprehensive security audit. Please review dependencies before installing.

## Setup

Clone the two private repositories, authenticating using your regular GitHub credential manager or an SSH key:
```sh
git clone https://github.com/MLILA05/DML-FULPP-WEBSITE.git
git clone https://github.com/MLILA05/BACKEND-DML-FULL.git
cd BACKEND-DML-FULL
npm install
```

Copy `.env.example` to `.env`. On Windows PowerShell, use `Copy-Item .env.example .env`; on Linux use `cp .env.example .env`.

Generate a random local owner key in your private terminal:
```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Edit `.env` and set:
- `OWNER_PHONE`: your own normal WhatsApp number, including country code, digits only.
- `OWNER_KEY`: the 64 hexadecimal characters generated above. Never share or commit it.
- `FRONTEND_DIR`: can be omitted if the frontend is at `../DML-FULPP-WEBSITE`.

Start the backend from an interactive terminal:
```sh
npm start
```

Open **http://127.0.0.1:8787** in the same computer's browser. The backend is deliberately hard-bound to loopback and rejects nonlocal, cross-origin, or proxy-style requests. If running on a private VPS, use an authorized SSH session and local port forwarding on the same port; do not expose it publicly or add a reverse proxy.

## Personal flow

1. Choose your JPG or PNG in the editor.
2. In Personal Local Mode, enter your configured owner number and local owner key; acknowledge the linked-device risk.
3. Request a pairing code. In the private backend terminal, type `UPDATE` to approve that one operation.
4. The server requests a real code using Dml-Baileys1. Read it in your private terminal and use the official Linked devices screen on your own phone. Never share this code with another person.
5. The backend verifies the linked account's phone identity and calls the fork's `updateProfilePicture` with its full-frame option. The image is re-encoded as an aspect-ratio-preserving JPEG up to 640 pixels on its longest edge, without center cropping. WhatsApp can resize or crop the displayed circle.
6. The backend attempts a companion logout, closes the connection, clears its in-memory store and photo buffer, and reports the result. **Verify both the picture and the removal of the temporary device on your phone.** Do not assume that a returned library call confirms delivery or a server-acknowledged unlink.

The whole pairing window is limited to five minutes, with bounded cleanup. If a connection is interrupted, the phone may still list a companion even if the local session was discarded. Remove it manually under Linked devices before starting another attempt. Do not send the terminal code, owner key, or logs to anyone.

## Tests

```sh
npm test
```

Tests exercise the workflow with a **mock** driver and the loopback/key request guard; they do not generate real codes or contact WhatsApp. A live test with your own account is still required.


## Unlink verification

The UI separates "logout requested" from "owner verified." The library's logout call is not an independent confirmation from the WhatsApp server. After cleanup, the operator must inspect Linked devices and explicitly confirm the temporary device is absent. If the device remains, remove it manually. The confirmation is local browser state only and the backend does not retain it.
