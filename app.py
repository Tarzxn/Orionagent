import os, json, re, ast, threading
from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile
from pathlib import PurePosixPath
from flask import Flask, request, jsonify, send_file, send_from_directory
import requests

app=Flask(__name__, static_folder=None)
app.config['MAX_CONTENT_LENGTH']=1024*1024
WORKSPACES={}
LOCK=threading.Lock()
MAX_FILES=80
MAX_FILE_SIZE=50000
SYSTEM='''You are Orion, a careful coding assistant. Quill is concise and fast; Cedar is methodical and thorough. For agent tasks, use available tools to inspect and modify the virtual project. Do not claim to have executed commands you did not execute. The environment is a restricted virtual workspace, not a full shell. Always explain limitations honestly. Do not write secrets into files. Keep changes small and correct.'''

def get_space(token):
    if not isinstance(token,str) or not re.fullmatch(r'[a-f0-9]{32}',token): raise ValueError('Invalid workspace token')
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

def tool_execute(space,name,args):
    if not isinstance(args, dict):
        return {'error': 'Invalid tool arguments'}
    files=space['files']
    path=args.get('path','')
    if name=='list_files': return {'files':sorted(files)}
    if name in ('read_file','write_file','delete_file') and not path_ok(path):return {'error':'Invalid path'}
    if name=='read_file':return {'content':files.get(path),'error':None if path in files else 'File not found'}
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

@app.get('/')
def index():return send_from_directory(app.root_path,'index.html')
@app.get('/<any(orion.css,orion.js,orion.svg):asset>')
def client_asset(asset):
    return send_from_directory(app.root_path, asset)

@app.get('/health')
def health():return jsonify(status='ok')
@app.post('/api/workspace')
def workspace():
    data=json_body()
    try:space=get_space(data.get('workspace'))
    except ValueError as e:return jsonify(error=str(e)),400
    action=data.get('action','list_files'); args=data.get('args') or {}
    if action not in ('list_files','read_file','write_file','delete_file','run_command'):return jsonify(error='Unknown action'),400
    with LOCK:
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
    data=json_body()
    key=data.get('api_key')
    key=key.strip() if isinstance(key,str) else ''
    if not re.fullmatch(r'gsk_[A-Za-z0-9_-]{15,}',key):return jsonify(error='Add your Groq API key in Settings.'),400
    try:space=get_space(data.get('workspace'))
    except ValueError as e:return jsonify(error=str(e)),400
    mode=data.get('mode','chat');profile=data.get('profile','quill')
    if profile not in ('quill','cedar') or mode not in ('chat','agent'):return jsonify(error='Invalid mode'),400
    history=data.get('messages',[])
    if not isinstance(history,list):return jsonify(error='Invalid messages'),400
    messages=[{'role':'system','content':SYSTEM+'\nCurrent profile: '+profile+'. '+('Use tools when needed to complete the coding task.' if mode=='agent' else 'Respond conversationally; do not modify files.')}]
    for m in history[-18:]:
        if isinstance(m,dict) and m.get('role') in ('user','assistant') and isinstance(m.get('content'),str):messages.append({'role':m['role'],'content':m['content'][:12000]})
    if len(messages)==1:return jsonify(error='Message required'),400
    model=os.environ.get('GROQ_MODEL','openai/gpt-oss-120b')
    events=[]; answer=''
    try:
        for i in range(7 if mode=='agent' else 1):
            payload={'model':model,'messages':messages,'temperature':0.2 if profile=='cedar' else 0.5,'max_tokens':3500}
            if mode=='agent':payload.update(tools=TOOLS,tool_choice='auto')
            r=requests.post('https://api.groq.com/openai/v1/chat/completions',headers={'Authorization':'Bearer '+key,'Content-Type':'application/json'},json=payload,timeout=75)
            if not r.ok:
                try:detail=r.json().get('error',{}).get('message','Provider error')
                except ValueError:detail='Provider error'
                return jsonify(error='Groq: '+str(detail)[:400]),502
            msg=r.json()['choices'][0]['message']
            calls=msg.get('tool_calls') or []
            if not calls:answer=msg.get('content') or '';break
            messages.append({'role':'assistant','content':msg.get('content'),'tool_calls':calls})
            for call in calls:
                name=call['function']['name']
                try:args=json.loads(call['function'].get('arguments','{}'))
                except ValueError:args={}
                if not isinstance(args,dict): args={}
                with LOCK:
                    result=tool_execute(space,name,args)
                events.append({'tool':name,'args':{k:(v[:100] if isinstance(v,str) else v) for k,v in args.items() if k!='content'},'result':result if name!='read_file' else {'read':args.get('path')}})
                messages.append({'role':'tool','tool_call_id':call['id'],'content':json.dumps(result)[:60000]})
        else:answer='I reached the tool-step limit. Review the changes and ask me to continue.'
    except requests.RequestException:return jsonify(error='Unable to reach Groq. Try again.'),502
    except (KeyError,TypeError,ValueError):return jsonify(error='Unexpected provider response.'),502
    with LOCK:
        files = space['files'].copy()
    return jsonify(answer=answer,events=events,files=files)

if __name__=='__main__':app.run(port=int(os.environ.get('PORT','5000')))
