# Orion

Responsive, Claude-inspired AI chat and coding workspace using Groq. Quill (fast conversational) and Cedar (methodical coding) are profiles backed by `GROQ_MODEL` (default `openai/gpt-oss-120b`).

## Project structure

All application files live at the repository root: `index.html`, `app.py`, `requirements.txt`, `render.yaml`, `README.md`. Flask serves the root `index.html` on `/`. There is no `static` folder or extra enclosing directory in the ZIP.

## Run locally

```bash
pip install -r requirements.txt
python app.py
```

Visit http://localhost:5000 and enter your Groq key under **Settings**. The key is saved only in your browser's localStorage, and sent directly to your Orion server for each request; it is never stored in the server's database or committed to Git. Use Orion only on a deployment you trust. A compromised browser or server could expose the key.

## Deploy on Render

1. Upload the **files at the top level of this project** to the root of your **private** GitHub repository (not inside an extra `orion/` folder).
2. On Render choose **New > Blueprint**, connect the repository and apply `render.yaml`. This defines a free web service named `orionagent` (subject to hostname availability).
3. Visit the deployed URL, open Settings and paste your Groq API key.

No Groq key is needed in Render environment variables. To change the underlying model, set `GROQ_MODEL` in Render's environment. Model must support tool calling for Agent mode.

## Security and limitations

This is a personal-use MVP, **not** a production multi-tenant coding sandbox. Project files live in server RAM and disappear when Render restarts or sleeps. Export project ZIPs often; chat histories are stored in browser localStorage. Each browser generates a random workspace token, but there is no authentication, so treat this as a private prototype and do not store sensitive code. The API key is browser-local and transmitted to the server per request. The terminal supports only a strict allowlist (`ls`, `pwd`, `cat`, Python AST syntax check). It does **not** execute arbitrary commands or run user applications, because that would be unsafe on the public web server. Voice uses browser Web Speech APIs where available, not Groq realtime voice. A durable database, authentication, real isolated runner, and streaming responses are future upgrades.
