# Orion

Mobile-first AI chat and coding workspace using Groq. On mobile, switch profiles in the header, open history or the workspace from either side of the header, and choose Agent from the composer’s plus menu. Desktop shows conversations, chat, and a collapsible workspace. Quill (fast conversational) and Cedar (methodical coding) are profiles backed by `GROQ_MODEL` (default `openai/gpt-oss-120b`).

## Project structure

Keep all files directly at the repository root. Flask serves `index.html` at `/` and explicitly exposes `orion.css`, `orion.js`, and `orion.svg`.

## Run locally

```bash
pip install -r requirements.txt
python app.py
```

Visit http://localhost:5000 and enter your Groq key under **Settings**. The key is saved only in your browser's localStorage, and sent directly to your Orion server for each request; it is never stored in the server's database or committed to Git. Use Orion only on a deployment you trust. A compromised browser or server could expose the key.

## Deploy on Render

1. Commit the files directly to the existing repository's `main` branch.
2. The existing `orionagent` Render service watches `main` and deploys after a push.
3. Check the deploy in Render, then open Orion and configure your Groq key in Settings.

No Groq key is needed in Render environment variables. To change the underlying model, set `GROQ_MODEL` in Render's environment. Model must support tool calling for Agent mode.

## Security and limitations

This is a personal-use MVP, **not** a production multi-tenant coding sandbox. Project files live in server RAM and disappear when Render restarts or sleeps. Export project ZIPs often; chat histories are stored in browser localStorage. Each browser generates a random workspace token, but there is no authentication, so treat this as a private prototype and do not store sensitive code. The API key is browser-local and transmitted to the server per request. The terminal supports only a strict allowlist (`ls`, `pwd`, `cat`, Python AST syntax check). It does **not** execute arbitrary commands or run user applications, because that would be unsafe on the public web server. Voice uses browser Web Speech APIs where available, not Groq realtime voice. A durable database, authentication, real isolated runner, and streaming responses are future upgrades.

## GitHub sign-in and Codespaces

Orion opens on a welcome screen. **Continue with GitHub** signs you in before chat opens. After sign-in, Orion opens the Codespaces panel and lists your VMs. You can close it to start chatting. If the welcome screen says sign-in needs configuration, check the four environment variables below and redeploy.

Browser history and Groq settings are scoped by GitHub account in this version. To bring history over from an earlier build, export an Orion backup from that build, then import it under Settings after signing in. Re-enter your Groq key separately.

Register a GitHub OAuth App for your Orion deployment. Set its authorization callback URL to your Orion URL plus `/auth/github/callback`. Add `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_CALLBACK_URL` (the exact callback URL), and `ORION_SESSION_SECRET` (a stable, randomly generated secret) in Render’s environment. Keep these values out of Git. Orion uses GitHub for account identity and keeps chats and credentials in the current browser.

Under Workspace → Terminal, open an existing Codespace using its permanent name from [GitHub Codespaces](https://github.com/codespaces). The VM shell runs in GitHub’s browser editor. Orion’s terminal works with Orion’s virtual project files. Export the project ZIP to move files between environments.

### Save inside a Codespace

1. On your hosted Orion, open **Settings → Export backup** to bring along existing chats, files and preferences.
2. In your Codespace, install the root requirements and start Orion with `gunicorn app:app --bind 0.0.0.0:8000 --workers 1 --timeout 120`.
3. Keep port 8000 private in **Ports**, and open its forwarded URL. Register a GitHub OAuth app using that URL plus `/auth/github/callback`. Set the four OAuth variables above as Codespaces secrets and restart Orion after those variables are available. Set `ORION_STATE_DB` to a writable path under `/workspaces` outside your repository, for example `/workspaces/.orion.sqlite3`, to retain the backup across container rebuilds. Without this override the database lives in your Codespace home.
4. Sign in, import your backup if needed, then choose **Save to Codespace**. Choose **Restore from Codespace** after reopening Orion or moving to a new browser. This is a manual snapshot. A save replaces the previous snapshot for your GitHub account on that Codespace.
5. **Workspace → Terminal → List my Codespaces** uses your GitHub session to list and open VMs. Sign in again if the server restarts or your session expires.

Backups contain conversations, project files and preferences. Groq keys and GitHub tokens are excluded. The Render instance and the Codespace instance exchange data through backup export and import. Deleting a Codespace also removes its local backup.

## Plan, build and review

Use **Workspace → Files → Import file** to bring in a local text file. Choose **Plan** to inspect files without editing. Choose **Agent** to make changes. **Cedar** uses higher reasoning effort on Groq GPT‑OSS and reviews staged edits against the original request. The **Agent** workspace tab shows what changed and the static checks. Failed static checks discard the staged changes, as do provider errors. Concurrent edits are detected before applying a patch. HTML tokenization does not verify browser behavior. Download the resulting file or export the project ZIP.

## Ray theme and workspace controls

Orion loads Ray's original stylesheet with a compatibility layer for Orion's markup. The theme switch is available on the welcome screen and in the conversation sidebar. Use **Files → Import files** to add a batch of text files, then filter the file list by path. A duplicate or invalid file cancels the whole import.

**Workspace → Agent → Undo last agent edit** restores the files touched in the last applied agent run. It refuses to overwrite subsequent changes to those files. Undo is session workspace state and is cleared when a backup is restored or the workspace is lost.

## FaceMesh Live (`/facemesh/`)

Real-time 478-point face mesh from the device camera, using MediaPipe Face Landmarker v1.5.0 (vendored in `facemesh/vendor`).
Open `https://orionagent-7yl5.onrender.com/facemesh/` in Safari or Chrome, tap **Start camera** and allow access.
Works on iPad and iPhone (HTTPS is required for the camera). On phones the camera fills the screen, with a quick bar (Start, Flip, Recognise, Snap, Settings) and a pull-up settings sheet. Snapshots open the share sheet, where Save Image puts them in Photos. In Safari, Share > Add to Home Screen runs it full-screen like an app. All processing happens in the browser, and no video is sent to the server.
The face model (~3.6 MB) is fetched from Google's MediaPipe model storage on first load.

**Recognition (optional):** face-api.js v1.7.15 (MIT, vendored in `facemesh/vendor/face-api`) runs in a Web Worker
(`facemesh/recog-worker.js`), so the camera and mesh never freeze while it works. It gives each face a 128-number descriptor,
and it's compared against people enrolled on that device. MediaPipe adds a blink check before enrolling or naming anyone,
and only frontal samples are captured. People can only be enrolled live on camera, with a consent tick. Data is saved in
the browser's localStorage only and can be deleted from the panel. A match is shown as "Likely: Name" with its distance,
never as certain. If two enrolled people are within 0.05 of each other, it shows "Unsure". The default threshold is 0.40.
In a self-test on the library's demo photos through the worker, using 640 px frames, the same face after flip, darken,
rotate or shrink scored at most 0.41, and different people scored at least 0.42.

## Air Desk (`/airdesk/`)

A desk of windows controlled by hand gestures through the camera, or by mouse and touch.
Open `https://orionagent-7yl5.onrender.com/airdesk/`, press **Start camera** and allow access (HTTPS is required).

- **Pinch:** scroll documents (flick to glide), press buttons, turn 3D models, draw, move windows by the title bar, resize from the corner.
- **Fist:** carry a model, or a whole document or sketch window.
- **Two pinches on a model:** scale, tilt and move it.
- **Full screen:** the corners icon on any window. Escape exits.
- **Calibration:** runs on first use, and from Settings after that. It measures your open hand, pinch, fist and comfortable reach.
  Settings also has scroll speed, accident guard, pinch sensitivity, steadiness and camera picture. All of it is kept in the browser's localStorage.
- **Accident guard:** a hand takes control only after being seen open, upright, close and clear. Fast-moving, distant, pointing-down
  or low-confidence hands cannot start a grab, and buttons need a short pause on them first. Limits are in `guardLevel` and `problem` in `gestures.js`.
- **Files:** GLB, STL, OBJ and self-contained GLTF models; PDF, Markdown, text and images. Files and video stay in the browser.

| File | Role |
| --- | --- |
| `app.js` | Windows, input layer, documents, settings, render loop |
| `gestures.js` | Hand maths, scrolling physics and calibration logic, with no DOM access |
| `calibrate.js` | Guided calibration screen |
| `tracker.js`, `tracker-worker.js` | Hand tracking in a Web Worker, falling back to the main thread |
| `model.js`, `draw.js` | 3D model view, and the on-screen hand |

Everything is self-hosted. Hand tracking uses MediaPipe from `facemesh/vendor`, so keep that folder.
`airdesk/models/hand_landmarker.task` packs the full palm-detection and hand-landmark models from Google's `mediapipe` 0.10.21
package (Apache 2.0). `airdesk/vendor/three.bundle.js` is three.js 0.188.0 with its GLTF, OBJ and STL loaders (MIT), and
`airdesk/vendor/pdf` is PDF.js 6.5.438 (Apache 2.0).

## Telltale (`/telltale/`)

A lie detector game. It reads pulse and facial movement from the camera, or pulse from an ESP32 or Uno with a MAX30102.
Open `https://orionagent-7yl5.onrender.com/telltale/`, press **Turn on camera** and allow access (HTTPS is required).

- **Guided:** a calm reading, practice truths and lies, then your questions. It compares answers with that person's own practice.
- **Manual graph:** plots each movement against the person's normal range for you to read, with question marks and export.

It shows reactions, not proof of lying. Everything is self-hosted in `telltale/`, and video stays in the browser.
Wiring, the board sketch and running it offline are covered in `telltale/README.md`.
