"""Telltale launcher. Double-click to run. Standard library only.

Serves the app folder to this computer only (127.0.0.1) and opens it in the
browser. Browsers block webcam tracking files on a plain double-clicked page,
which is why the small server is needed.
"""
import functools
import os
import sys
import threading
import urllib.request
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

APP = os.path.join(os.path.dirname(os.path.abspath(__file__)), "app")
PORTS = range(8765, 8775)


class Handler(SimpleHTTPRequestHandler):
    # Set explicitly: Windows can map .js to text/plain in the registry.
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".css": "text/css",
        ".html": "text/html; charset=utf-8",
        ".wasm": "application/wasm",
    }

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *args):
        pass  # .pyw has no console to write to


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = os.name != "nt"  # on Windows this would allow two copies


def already_running(port):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=1) as r:
            return b"<title>Telltale" in r.read(2000)
    except OSError:
        return False


def start():
    """Return (server or None, url). None means a copy is already running."""
    handler = functools.partial(Handler, directory=APP)
    for port in PORTS:
        url = f"http://localhost:{port}/"
        try:
            return Server(("127.0.0.1", port), handler), url
        except OSError:
            if already_running(port):
                return None, url
    raise SystemExit("No free port between 8765 and 8774.")


def main():
    server, url = start()
    if "--no-window" in sys.argv:
        if server:
            server.serve_forever()
        return
    webbrowser.open(url)
    if server is None:
        return
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        import tkinter as tk
    except ImportError:
        threading.Event().wait()
    root = tk.Tk()
    root.title("Telltale")
    root.resizable(False, False)
    tk.Label(root, text=f"Telltale is running at {url}\nUse Chrome or Edge. "
             "Close this window to stop it.", padx=24, pady=16).pack()
    tk.Button(root, text="Open in browser", padx=12, pady=4,
              command=lambda: webbrowser.open(url)).pack(pady=(0, 18))
    root.mainloop()
    server.shutdown()


if __name__ == "__main__":
    main()
