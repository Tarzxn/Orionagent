import os, json, re, ast, threading
import base64
import hashlib
import secrets
import sqlite3
import time
from urllib.parse import urlencode
from difflib import unified_diff
from html.parser import HTMLParser
from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile
from pathlib import Path, PurePosixPath
from flask import Flask, request, jsonify, redirect, send_file, send_from_directory, session
import requests

app=Flask(__name__, static_folder=None)
app.config['MAX_CONTENT_LENGTH']=1024*1024
app.secret_key = os.environ.get("ORION_SESSION_SECRET")
GITHUB_CLIENT_ID = os.environ.get("GITHUB_CLIENT_ID")
GITHUB_CLIENT_SECRET = os.environ.get("GITHUB_CLIENT_SECRET")
GITHUB_CALLBACK_URL = os.environ.get("GITHUB_CALLBACK_URL")
GITHUB_ENABLED = bool(app.secret_key and GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET and GITHUB_CALLBACK_URL)
app.config.update(
    SESSION_COOKIE_NAME="orion_session",
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=not (GITHUB_CALLBACK_URL or "").startswith(("http://localhost:", "http://127.0.0.1:")),
    PERMANENT_SESSION_LIFETIME=86400,
)

CODESPACE_TOKENS = {}
STATE_DB = os.environ.get("ORION_STATE_DB")
if not STATE_DB and os.environ.get("CODESPACES") == "true":
    STATE_DB = str(Path.home() / ".orion-codespace.sqlite3")
WORKSPACES={}
LOCK=threading.Lock()
MAX_FILES=80
MAX_FILE_SIZE=50000
SYSTEM='''You are Orion, a careful coding assistant. Quill is concise and fast; Cedar is methodical and thorough. For agent tasks, use available tools to inspect and modify the virtual project. Do not claim to have executed commands you did not execute. The environment is a restricted virtual workspace, not a full shell. Always explain limitations honestly. Do not write secrets into files. Keep changes small and correct.'''

def get_space(token):
    if not isinstance(token,str) or not re.fullmatch(r'[a-f0-9]{32}',token): raise ValueError('Invalid workspace token')
    token = (session["github_uid"], token)
    with LOCK:
        if token not in WORKSPACES:
            if len(WORKSPACES)>200: WORKSPACES.pop(next(iter(WORKSPACES)))
            WORKSPACES[token]={'files':{}}
        return WORKSPACES[token]

def path_ok(path):
    if not isinstance(path,str) or len(path)>160 or '\\' in path or path.startswith('/') or not path.strip():return False
    p=PurePosixPath(path)
    return (path == p.as_posix() and bool(p.parts) and len(p.parts) <= 8
            and not any(part.startswith('.') or ':' in part for part in p.parts)
            and all(ord(character) >= 32 for character in path))

def verify_file(path, content):
    suffix = PurePosixPath(path).suffix.lower()
    try:
        if suffix == ".py":
            compile(content, path, "exec")
            return {"check": "Python compilation", "passed": True}
        if suffix == ".json":
            json.loads(content)
            return {"check": "JSON parsing", "passed": True}
        if suffix in (".html", ".htm"):
            parser = HTMLParser()
            parser.feed(content)
            parser.close()
            return {"check": "HTML tokenization only; scripts were not run", "passed": True}
    except (ValueError, SyntaxError, RecursionError) as error:
        return {"check": "Static validation", "passed": False, "error": str(error)[:500]}
    return {"check": "No static verifier for this file type", "passed": None}


def patch_view(before, after):
    changes = []
    for path in sorted(before.keys() | after.keys()):
        if before.get(path) == after.get(path):
            continue
        status = "added" if path not in before else "deleted" if path not in after else "modified"
        diff = "".join(unified_diff(before.get(path, "").splitlines(keepends=True),
                                    after.get(path, "").splitlines(keepends=True),
                                    fromfile="before/" + path, tofile="after/" + path))
        changes.append({"path": path, "status": status, "diff": diff[:10000],
                        "truncated": len(diff) > 10000})
    return changes


def tool_execute(space,name,args):
    if not isinstance(args, dict):
        return {'error': 'Invalid tool arguments'}
    files=space['files']
    path=args.get('path','')
    if name=='list_files': return {'files':sorted(files)}
    if name in ('read_file','write_file','delete_file','verify_file','edit_file') and not path_ok(path):return {'error':'Invalid path'}
    if name=='read_file':return {'content':files.get(path),'error':None if path in files else 'File not found'}
    if name == 'verify_file':
        if path not in files:
            return {'error': 'File not found'}
        return verify_file(path, files[path])
    if name == "edit_file":
        if path not in files:
            return {"error": "File not found"}
        old, new = args.get("old_text"), args.get("new_text")
        if not isinstance(old, str) or not old or not isinstance(new, str):
            return {"error": "Provide a nonempty old_text and a string new_text"}
        if files[path].count(old) != 1:
            return {"error": "old_text must match exactly once. Read the file and use more context."}
        return tool_execute(space, "write_file", {"path": path, "content": files[path].replace(old, new, 1)})
    if name=='write_file':
        content=args.get('content','')
        if not isinstance(content,str) or len(content)>MAX_FILE_SIZE:return {'error':'File too large'}
        if path not in files and len(files)>=MAX_FILES:return {'error':'File limit reached'}
        files[path]=content;return {'saved':path,'bytes':len(content)}
    if name=='delete_file':
        if path not in files:return {'error':'File not found'}
        del files[path];return {'deleted':path}
    if name=='run_command':
        cmd=args.get('command','')
        if not isinstance(cmd, str): return {'error': 'Invalid command'}
        cmd=cmd.strip()
        if cmd in ('ls','dir','pwd'):
            return {'stdout':'/workspace' if cmd=='pwd' else '\n'.join(sorted(files)),'exit_code':0}
        if cmd.startswith('cat ') and path_ok(cmd[4:].strip()):
            p=cmd[4:].strip();return {'stdout':files.get(p,'File not found'),'exit_code':0 if p in files else 1}
        if cmd.startswith('python -m py_compile '):
            p=cmd[len('python -m py_compile '):].strip()
            if not path_ok(p) or p not in files:return {'stdout':'File not found','exit_code':1}
            try: ast.parse(files[p],filename=p);return {'stdout':'Syntax check passed (AST parse; not executed)','exit_code':0}
            except SyntaxError as e:return {'stdout':str(e),'exit_code':1}
        return {'error':'Command blocked. Supported: ls, dir, pwd, cat <file>, python -m py_compile <file>. No arbitrary shell execution on shared Render web service.'}
    return {'error':'Unknown tool'}

TOOLS=[{'type':'function','function':{'name':'list_files','description':'List virtual project files','parameters':{'type':'object','properties':{}}}}, {'type':'function','function':{'name':'read_file','description':'Read a project file','parameters':{'type':'object','properties':{'path':{'type':'string'}},'required':['path']}}}, {'type':'function','function':{'name':'write_file','description':'Create or overwrite a project file','parameters':{'type':'object','properties':{'path':{'type':'string'},'content':{'type':'string'}},'required':['path','content']}}}, {'type':'function','function':{'name':'delete_file','description':'Delete a virtual project file','parameters':{'type':'object','properties':{'path':{'type':'string'}},'required':['path']}}}, {'type':'function','function':{'name':'run_command','description':'Run restricted virtual workspace command (ls, pwd, cat, Python syntax check). No arbitrary shell execution.','parameters':{'type':'object','properties':{'command':{'type':'string'}},'required':['command']}}}]

TOOLS.append({"type": "function", "function": {
    "name": "verify_file", "description": "Statically check a Python, JSON, or HTML file. Does not run it.",
    "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]},
}})

TOOLS.append({"type": "function", "function": {
    "name": "edit_file", "description": "Replace one exact, unique text span in an existing file.",
    "parameters": {"type": "object", "properties": {
        "path": {"type": "string"}, "old_text": {"type": "string"}, "new_text": {"type": "string"}
    }, "required": ["path", "old_text", "new_text"]},
}})

# Review criteria adapted from Ray (MIT), see LICENSE-Ray.txt.
REVIEW_CRITERIA = (
    "Judge only against the user's request, the tool results and the draft answer. "
    "Flag requirements not met, claims the tool results do not support, "
    "failed or skipped checks reported as success, missing files, wrong numbers, and unanswered questions."
)

@app.get('/')
def index():return send_from_directory(app.root_path,'index.html')
@app.get('/<any(orion.css,orion.js,orion.svg,ray.css):asset>')
def client_asset(asset):
    return send_from_directory(app.root_path, asset)

# FaceMesh Live: standalone camera face-mesh page (all processing in the browser).
import mimetypes
for _ext, _type in ((".wasm", "application/wasm"), (".mjs", "text/javascript"), (".js", "text/javascript")):
    mimetypes.add_type(_type, _ext)
FACEMESH_DIR = os.path.join(app.root_path, 'facemesh')
@app.get('/facemesh')
def facemesh_root():
    return redirect('/facemesh/')
@app.get('/facemesh/', defaults={'path': 'index.html'})
@app.get('/facemesh/<path:path>')
def facemesh(path):
    return send_from_directory(FACEMESH_DIR, path)

# Air Desk: hand-controlled 3D models and documents (all processing in the browser).
AIRDESK_DIR = os.path.join(app.root_path, 'airdesk')
@app.get('/airdesk')
def airdesk_root():
    return redirect('/airdesk/')
@app.get('/airdesk/', defaults={'path': 'index.html'})
@app.get('/airdesk/<path:path>')
def airdesk(path):
    return send_from_directory(AIRDESK_DIR, path)

# Telltale: webcam and pulse-sensor lie detector game (all processing in the browser).
TELLTALE_DIR = os.path.join(app.root_path, 'telltale')
@app.get('/telltale')
def telltale_root():
    return redirect('/telltale/')
@app.get('/telltale/', defaults={'path': 'index.html'})
@app.get('/telltale/<path:path>')
def telltale(path):
    return send_from_directory(TELLTALE_DIR, path)

def signed_in():
    if not GITHUB_ENABLED or not session.get("github_uid"):
        return False
    with LOCK:
        entry = CODESPACE_TOKENS.get(session.get("github_sid"))
    return bool(entry and entry[1] > time.time())


@app.before_request
def require_account():
    if request.path.startswith("/api/") and request.path != "/api/account" and not signed_in():
        return jsonify(error="Sign in with GitHub to continue."), 401


@app.get("/api/account")
def account():
    authenticated = signed_in()
    response = jsonify(enabled=GITHUB_ENABLED, login=session.get("github_login") if authenticated else None,
                       user_id=session.get("github_uid") if authenticated else None, storage=bool(STATE_DB))
    response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/auth/github")
def github_login():
    if not GITHUB_ENABLED:
        return redirect("/?github=unavailable")
    state = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    session["github_flow"] = {"state": state, "verifier": verifier, "issued": time.time()}
    query = urlencode({
        "client_id": GITHUB_CLIENT_ID,
        "redirect_uri": GITHUB_CALLBACK_URL,
        "state": state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "scope": "codespace",
    })
    return redirect("https://github.com/login/oauth/authorize?" + query)


@app.get("/auth/github/callback")
def github_callback():
    if not GITHUB_ENABLED:
        return redirect("/?github=unavailable")
    flow = session.pop("github_flow", None)
    code = request.args.get("code")
    state = request.args.get("state", "")
    if not flow or not code or time.time() - flow["issued"] > 600:
        return redirect("/?github=failed")
    if not state.isascii() or not secrets.compare_digest(state, flow["state"]):
        return redirect("/?github=failed")
    try:
        response = requests.post(
            "https://github.com/login/oauth/access_token",
            headers={"Accept": "application/json"},
            data={"client_id": GITHUB_CLIENT_ID, "client_secret": GITHUB_CLIENT_SECRET,
                  "code": code, "redirect_uri": GITHUB_CALLBACK_URL, "code_verifier": flow["verifier"]},
            timeout=12,
            allow_redirects=False,
        )
        response.raise_for_status()
        access_token = response.json()["access_token"]
        profile = requests.get(
            "https://api.github.com/user",
            headers={"Authorization": "Bearer " + access_token, "Accept": "application/vnd.github+json"},
            timeout=12,
            allow_redirects=False,
        )
        profile.raise_for_status()
        identity = profile.json()
        login, user_id = identity["login"], identity["id"]
        if type(user_id) is not int or user_id < 1:
            return redirect("/?github=failed")
        if not isinstance(login, str) or not re.fullmatch(r"[A-Za-z0-9-]{1,39}", login):
            return redirect("/?github=failed")
    except (requests.RequestException, ValueError, KeyError, TypeError):
        return redirect("/?github=failed")
    with LOCK:
        CODESPACE_TOKENS.pop(session.get("github_sid"), None)
        now = time.time()
        for sid, (_, expiry) in list(CODESPACE_TOKENS.items()):
            if expiry <= now:
                del CODESPACE_TOKENS[sid]
        if len(CODESPACE_TOKENS) >= 500:
            CODESPACE_TOKENS.pop(next(iter(CODESPACE_TOKENS)))
        sid = secrets.token_urlsafe(32)
        CODESPACE_TOKENS[sid] = (access_token, now + 86400)
    session.clear()
    session["github_sid"] = sid
    session["github_uid"] = user_id
    session.permanent = True
    session["github_login"] = login
    return redirect("/?github=connected")


@app.post("/auth/logout")
def github_logout():
    if request.headers.get("X-Orion-Action") != "logout":
        return jsonify(error="Invalid logout request"), 400
    if GITHUB_ENABLED:
        with LOCK:
            CODESPACE_TOKENS.pop(session.get("github_sid"), None)
        session.clear()
    return jsonify(ok=True)


@app.get("/api/codespaces")
def codespaces():
    with LOCK:
        entry = CODESPACE_TOKENS.get(session.get("github_sid"))
    if not entry or entry[1] <= time.time():
        return jsonify(error="Sign in with GitHub to load your Codespaces."), 401
    try:
        page = max(1, min(1000, request.args.get("page", 1, type=int)))
        response = requests.get(
            "https://api.github.com/user/codespaces",
            headers={"Authorization": "Bearer " + entry[0], "Accept": "application/vnd.github+json"},
            params={"per_page": 50, "page": page},
            timeout=12,
            allow_redirects=False,
        )
        if response.status_code in (401, 403):
            return jsonify(error="GitHub denied Codespaces access. Sign in again and grant Codespaces access."), 403
        response.raise_for_status()
        result = response.json()
        items = [
            {"name": item["name"], "label": item.get("display_name") or item["name"]}
            for item in result["codespaces"]
            if re.fullmatch(r"[a-z0-9][a-z0-9-]{0,99}", item.get("name", ""))
        ]
        return jsonify(codespaces=items, more=result.get("total_count", 0) > page * 50)
    except (requests.RequestException, ValueError, KeyError, TypeError):
        return jsonify(error="Could not load Codespaces from GitHub."), 502


def snapshot_project(data):
    chats = data.get("chats")
    settings = data.get("settings")
    if not isinstance(chats, list) or not isinstance(settings, dict):
        raise ValueError("Invalid backup data.")
    clean = []
    ids = set()
    for chat in chats:
        if not isinstance(chat, dict):
            raise ValueError("Invalid conversation.")
        chat_id, title, messages = (chat.get(field) for field in ("id", "title", "messages"))
        if (not isinstance(chat_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", chat_id)
                or chat_id in ids or not isinstance(title, str) or not isinstance(messages, list)):
            raise ValueError("Invalid conversation.")
        ids.add(chat_id)
        if any(not isinstance(message, dict) or message.get("role") not in ("assistant", "user")
               or not isinstance(message.get("content"), str) for message in messages):
            raise ValueError("Invalid conversation message.")
        clean.append({"id": chat_id, "title": title[:100],
                      "messages": [{"role": message["role"], "content": message["content"]} for message in messages]})
    files = data.get("files", {})
    if (not isinstance(files, dict) or len(files) > MAX_FILES or
            any(not path_ok(path) or not isinstance(content, str) or len(content) > MAX_FILE_SIZE
                for path, content in files.items())):
        raise ValueError("Invalid project files.")
    current = data.get("current")
    return {"version": 1, "chats": clean, "files": files,
            "current": current if isinstance(current, str) and current in ids else None,
            "settings": {
                "name": str(settings.get("name", "My workspace"))[:80],
                "profile": "cedar" if settings.get("profile") == "cedar" else "quill",
                "mode": settings["mode"] if settings.get("mode") in ("agent", "plan") else "chat",
            }}


@app.post("/api/backup/<any(export,import,save,load):action>")
def backup(action):
    request.max_content_length = 24 * 1024 * 1024
    data = json_body()
    try:
        space = get_space(data.get("workspace"))
        if action == "export":
            with LOCK:
                data["files"] = space["files"].copy()
            return jsonify(snapshot_project(data))
        if action == "import":
            snapshot = snapshot_project(data.get("snapshot") if isinstance(data.get("snapshot"), dict) else {})
            with LOCK:
                space["files"] = snapshot["files"].copy()
                space.pop("agent_undo", None)
            return jsonify(snapshot)
        if not STATE_DB or not session.get("github_uid"):
            return jsonify(error="Open Orion inside your Codespace and sign in with GitHub."), 403
        if action == "save":
            with LOCK:
                data["files"] = space["files"].copy()
            snapshot = snapshot_project(data)
        with sqlite3.connect(STATE_DB) as db:
            db.execute("CREATE TABLE IF NOT EXISTS snapshots (owner INTEGER PRIMARY KEY, payload TEXT NOT NULL)")
            if action == "save":
                db.execute("INSERT INTO snapshots VALUES (?, ?) ON CONFLICT(owner) DO UPDATE SET payload=excluded.payload",
                           (session["github_uid"], json.dumps(snapshot)))
                return jsonify(ok=True)
            row = db.execute("SELECT payload FROM snapshots WHERE owner=?", (session["github_uid"],)).fetchone()
        if not row:
            return jsonify(error="No backup saved in this Codespace yet."), 404
        snapshot = snapshot_project(json.loads(row[0]))
        with LOCK:
            space["files"] = snapshot["files"].copy()
            space.pop("agent_undo", None)
        return jsonify(snapshot)
    except ValueError as error:
        return jsonify(error=str(error)), 400
    except sqlite3.Error:
        return jsonify(error="Could not access the Codespace backup database."), 503


@app.get('/health')
def health():return jsonify(status='ok')
@app.post('/api/workspace')
def workspace():
    data=json_body()
    try:space=get_space(data.get('workspace'))
    except ValueError as e:return jsonify(error=str(e)),400
    action=data.get('action','list_files'); args=data.get('args') or {}
    if action not in ('list_files','read_file','write_file','delete_file','run_command','import_files','undo_agent'):return jsonify(error='Unknown action'),400
    with LOCK:
        if action == "list_files":
            return jsonify(files=sorted(space["files"]), can_undo=bool(space.get("agent_undo")))
        if action == "import_files":
            incoming = args.get("files") if isinstance(args, dict) else None
            if not isinstance(incoming, dict) or not incoming:
                return jsonify(error="Choose at least one text file."), 400
            files = space["files"]
            duplicate = next((path for path in incoming if path in files), None)
            if duplicate is not None:
                return jsonify(error="A file already exists: " + duplicate), 409
            staged = {"files": files.copy()}
            for path, content in incoming.items():
                result = tool_execute(staged, "write_file", {"path": path, "content": content})
                if result.get("error"):
                    return jsonify(error=result["error"] + ": " + path), 400
            space["files"] = staged["files"]
            return jsonify(imported=sorted(incoming))
        if action == "undo_agent":
            checkpoint = space.get("agent_undo")
            if not checkpoint:
                return jsonify(error="There are no agent changes to undo."), 404
            files = space["files"]
            if any(files.get(path) != after for path, (_, after) in checkpoint.items()):
                return jsonify(error="A changed file was edited after the agent run. Undo would overwrite that edit."), 409
            if len(files) + sum((before is not None) - (after is not None)
                                for before, after in checkpoint.values()) > MAX_FILES:
                return jsonify(error="Undo would exceed the workspace file limit."), 409
            for path, (before, _) in checkpoint.items():
                if before is None:
                    del files[path]
                else:
                    files[path] = before
            del space["agent_undo"]
            return jsonify(restored=sorted(checkpoint))
        if action == "write_file" and isinstance(args, dict) and "expected_content" in args:
            path = args.get("path")
            if path_ok(path) and space["files"].get(path) != args["expected_content"]:
                return jsonify(error="This file changed since you opened it. Copy your draft and reopen the file before saving."), 409
        if action == 'write_file' and isinstance(args, dict) and args.get('create_only') is True:
            path = args.get('path')
            if path_ok(path) and path in space['files']:
                return jsonify(error='That file already exists.'), 409
        return jsonify(tool_execute(space,action,args))

@app.post('/api/export')
def export_project():
    data = json_body()
    try:
        space = get_space(data.get('workspace'))
    except ValueError as error:
        return jsonify(error=str(error)), 400
    with LOCK:
        files = list(space['files'].items())
    archive = BytesIO()
    with ZipFile(archive, 'w', ZIP_DEFLATED) as zipped:
        for path, content in files:
            zipped.writestr(path, content)
    archive.seek(0)
    return send_file(archive, mimetype='application/zip', as_attachment=True,
                     download_name='orion-project.zip')

def json_body():
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else {}

@app.post('/api/chat')
def chat():
    data = json_body()
    key = data.get("api_key")
    if not isinstance(key, str) or not re.fullmatch(r"gsk_[A-Za-z0-9_-]{15,}", key.strip()):
        return jsonify(error="Add your Groq API key in Settings."), 400
    try:
        space = get_space(data.get("workspace"))
    except ValueError as error:
        return jsonify(error=str(error)), 400

    mode = data.get("mode", "chat")
    profile = data.get("profile", "quill")
    history = data.get("messages")
    if mode not in ("chat", "plan", "agent") or profile not in ("quill", "cedar"):
        return jsonify(error="Invalid mode or profile."), 400
    if not isinstance(history, list):
        return jsonify(error="Invalid messages."), 400
    instructions = {
        "chat": "Respond conversationally.",
        "plan": "Inspect the project using read-only tools where useful. Give a concrete implementation and verification plan. Do not claim edits.",
        "agent": "Inspect relevant files first. Build or edit the actual project files when asked. Use edit_file for focused changes to existing files. Verify changed files, fix discovered issues, and report checks honestly. For benign HTML demos, prefer a complete runnable artifact and check external in-browser dependencies.",
    }
    messages = [{"role": "system", "content": SYSTEM + "\nProfile: " + profile + ". " + instructions[mode]}]
    for message in history[-20:]:
        if (isinstance(message, dict) and message.get("role") in ("user", "assistant")
                and isinstance(message.get("content"), str)):
            messages.append({"role": message["role"], "content": message["content"][-24000:]})
    if len(messages) == 1 or messages[-1]["role"] != "user":
        return jsonify(error="Send a user message to continue."), 400

    with LOCK:
        original = space["files"].copy()
    staged = {"files": original.copy()}
    model = os.environ.get("GROQ_MODEL", "openai/gpt-oss-120b")
    tools = TOOLS if mode == "agent" else [
        tool for tool in TOOLS if tool["function"]["name"] in ("list_files", "read_file", "verify_file")
    ] if mode == "plan" else []
    names = {tool["function"]["name"] for tool in tools}
    deadline = time.monotonic() + 103
    events, checks = [], []
    reviewed = False
    answer = ""
    rounds = 1 if mode == "chat" else (10 if profile == "cedar" else 7)

    try:
        for round_index in range(rounds):
            remaining = deadline - time.monotonic()
            if remaining <= 1:
                return jsonify(error="Groq ran out of time. Try a smaller task."), 504
            final_round = round_index == rounds - 1
            payload = {"model": model, "messages": messages, "temperature": 0.2 if profile == "cedar" else 0.5,
                       "max_completion_tokens": 8192 if mode == "agent" else 4096}
            if model in ("openai/gpt-oss-120b", "openai/gpt-oss-20b"):
                payload["reasoning_effort"] = "high" if profile == "cedar" else "low"
            if tools and not final_round:
                payload.update(tools=tools, tool_choice="auto")
            if final_round and tools:
                payload["messages"] = [*messages, {"role": "user", "content":
                    "Summarize the completed work and unverified items. Do not call additional tools."}]
            response = requests.post("https://api.groq.com/openai/v1/chat/completions",
                                     headers={"Authorization": "Bearer " + key.strip()},
                                     json=payload, timeout=min(48, remaining))
            if not response.ok:
                return jsonify(error="Groq request failed (" + str(response.status_code) + "). Check your key, model, and quota."), 502
            choice = response.json()["choices"][0]
            message = choice["message"]
            calls = message.get("tool_calls") or []
            if choice.get("finish_reason") == "length":
                return jsonify(error="Groq hit its output limit. Split the task into smaller changes."), 502
            if calls:
                if not tools or final_round:
                    return jsonify(error="Groq returned unexpected tool calls."), 502
                messages.append({"role": "assistant", "content": message.get("content"), "tool_calls": calls})
                for call in calls:
                    name = call["function"]["name"]
                    try:
                        args = json.loads(call["function"].get("arguments", "{}"))
                    except (ValueError, TypeError):
                        args = {}
                    if not isinstance(args, dict):
                        args = {}
                    if name not in names:
                        result = {"error": "Tool unavailable in this mode"}
                    else:
                        result = tool_execute(staged, name, args)
                    path = args.get("path")
                    events.append({"tool": name, "args": {"path": path[:160]} if isinstance(path, str) else {},
                                   "result": {"error": result["error"]} if result.get("error") else {}})
                    messages.append({"role": "tool", "tool_call_id": call["id"],
                                     "content": json.dumps(result, ensure_ascii=False)})
                continue

            answer = (message.get("content") or "").strip()
            if not answer:
                return jsonify(error="Groq returned an empty answer."), 502
            if mode == "agent" and profile == "cedar" and not reviewed and not final_round and original != staged["files"]:
                reviewed = True
                messages.extend([{"role": "assistant", "content": answer}, {"role": "user", "content":
                    "Review the staged changes. " + REVIEW_CRITERIA + " Inspect files, run applicable checks, fix concrete problems, and report what you verified."}])
                continue
            break
    except requests.RequestException:
        return jsonify(error="Unable to reach Groq. Try again."), 502
    except (KeyError, IndexError, TypeError, ValueError):
        return jsonify(error="Unexpected Groq response."), 502

    changes = patch_view(original, staged["files"])
    for change in changes:
        path = change["path"]
        if path in staged["files"]:
            checks.append({"path": path, **verify_file(path, staged["files"][path])})
    if any(check["passed"] is False for check in checks):
        return jsonify(answer=answer, events=events, changes=changes, checks=checks, applied=False)
    if changes:
        with LOCK:
            if space["files"] != original:
                return jsonify(error="The workspace changed while Orion was working. Retry against the latest files."), 409
            space["agent_undo"] = {
                change["path"]: (original.get(change["path"]), staged["files"].get(change["path"]))
                for change in changes
            }
            space["files"] = staged["files"]
    return jsonify(answer=answer, events=events, changes=changes, checks=checks, applied=True)

if __name__=='__main__':app.run(port=int(os.environ.get('PORT','5000')))
