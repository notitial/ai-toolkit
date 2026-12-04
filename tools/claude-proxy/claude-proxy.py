#!/usr/bin/env python3
"""Local forwarding proxy for the Anthropic API, with its start and stop commands (stdlib only, Python 3.9+).

Claude Code sends to ANTHROPIC_BASE_URL; point it at this proxy and every POST /v1/messages (and
/v1/messages/count_tokens) is forwarded to the upstream, and the answer is streamed back, with the headers and
body as they are (only hop-by-hop headers and Host are replaced).
HEAD /api/hello, the reachability check Claude Code makes at startup, is forwarded too; any other method or
path gets a 404. The proxy binds 127.0.0.1 only and adds no credentials: the Authorization or x-api-key header
Claude Code sends passes through. It logs a start line, a stop line and one line per problem (a reply with
status 400 or higher with its upstream request-id, a 502 when the upstream is unreachable, a hang-up
mid-stream), never a header or a body.

    python3 -I claude-proxy.py start [--port 4010] [--if-needed]    run serve detached; state is in ~/.claude/proxy/
                                                                    (a running proxy keeps its port: stop it first to change it)
    python3 -I claude-proxy.py stop | status | logs | undo
    python3 -I claude-proxy.py serve [--port 4010] [--upstream https://api.anthropic.com]

A port held by another process is never touched. undo stops the proxy and deletes ~/.claude/proxy and
~/.vscode-proxy (the code-proxy VS Code data dir), refusing while a VS Code app runs on it or when either path
is a symlink.
"""

import argparse
import http.client
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace

ROUTES = {("POST", "/v1/messages"), ("POST", "/v1/messages/count_tokens"), ("HEAD", "/api/hello")}
NOT_FOUND = "only POST /v1/messages, POST /v1/messages/count_tokens and HEAD /api/hello are forwarded"
HOP_BY_HOP = {"connection", "keep-alive", "transfer-encoding", "host", "proxy-connection", "te", "trailer", "upgrade"}
READ_CHUNK = 64 * 1024
UPSTREAM_TIMEOUT = 600  # seconds, for connect and for each read (streams can pause)

_log_lock = threading.Lock()


def log(msg):
    with _log_lock:
        try:
            print(time.strftime("%H:%M:%S"), msg, flush=True)
        except OSError:
            pass  # stdout closed: logging must never take the proxy down


def hop_names(headers):
    """Hop-by-hop names, plus any header named in a Connection header."""
    named = set(HOP_BY_HOP)
    for k, v in headers:
        if k.lower() == "connection":
            named.update(t.strip().lower() for t in v.split(",") if t.strip())
    return named


# --- Request handler ---------------------------------------------------------

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # protocol errors go through our logger
        log("http: " + fmt % args)

    def log_request(self, *args):  # a problem gets its own line, in _handle
        pass

    def _handle(self):
        self._status, self._note, self._request_id = 0, "", ""
        self._aborted = self._headers_sent = False
        try:
            if (self.command, self.path.split("?", 1)[0]) in ROUTES:
                self._forward()
            else:
                self._reject(404, "not_found_error", NOT_FOUND)
        except Exception as e:  # never crash the server on one request
            if self._headers_sent:
                self._abort(f"internal error: {e!r}")
            else:
                self._reject(500, "proxy_error", f"internal error: {e!r}")
        finally:
            if self._status >= 400 or self._aborted:
                rid = f" request-id={self._request_id}" if self._request_id else ""
                log(f"{self.command} {self.path} -> {self._status}{rid}" + (f" ({self._note})" if self._note else ""))

    do_GET = do_HEAD = do_POST = do_PUT = do_DELETE = do_PATCH = do_OPTIONS = do_TRACE = do_CONNECT = _handle

    def _reject(self, status, kind, message):
        body = json.dumps({"type": "error", "error": {"type": kind, "message": message}}, separators=(",", ":")).encode()
        self.close_connection = True  # an unread request body may still be on the wire
        self._status, self._note = status, message
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self._headers_sent = True
        if self.command != "HEAD":
            self.wfile.write(body)

    def _abort(self, note):
        """Headers are out already: drop the client connection without a clean end."""
        self.close_connection = self._aborted = True
        self._note = note

    def _read_body(self):
        if "chunked" in self.headers.get("Transfer-Encoding", "").lower():
            parts = []
            while True:
                size = int(self.rfile.readline(1024).split(b";")[0].strip(), 16)  # b"" (the client left) is a ValueError
                if size == 0:
                    break
                part = self.rfile.read(size)
                if len(part) != size:
                    raise ConnectionError("client closed mid-body")
                parts.append(part)
                self.rfile.readline(1024)  # CRLF after each chunk
            while self.rfile.readline(65537) not in (b"\r\n", b"\n", b""):
                pass  # trailers
            return b"".join(parts)
        length = self.headers.get("Content-Length")
        if length is None:
            return b""
        n = int(length)
        if n < 0:
            raise ValueError("negative Content-Length")
        body = self.rfile.read(n)
        if len(body) != n:
            raise ConnectionError("client closed mid-body")
        return body

    def _forward(self):
        cfg = self.server.cfg
        try:
            body = self._read_body()
        except (ValueError, OSError) as e:
            self._reject(400, "invalid_request_error", f"cannot read request body: {e}")
            return
        req_headers = self.headers.items()
        drop = hop_names(req_headers) | {"content-length", "expect"}
        out = [("Host", cfg.host_header)] + [(k, v) for k, v in req_headers if k.lower() not in drop]
        if self.command == "POST":
            out.append(("Content-Length", str(len(body))))
        conn = cfg.conn_class(cfg.host, cfg.port, timeout=UPSTREAM_TIMEOUT)
        try:
            try:
                # putrequest/putheader (not request()) so http.client adds no Accept-Encoding of its own.
                conn.putrequest(self.command, cfg.prefix + self.path, skip_host=True, skip_accept_encoding=True)
                for k, v in out:
                    conn.putheader(k, v)
                conn.endheaders(body)
                resp = conn.getresponse()
            except Exception as e:  # DNS, refused, TLS, timeout before headers
                self._reject(502, "proxy_error", f"upstream unreachable: {e}")
                return
            self._relay(resp)
        finally:
            conn.close()

    def _relay(self, resp):
        status = resp.status
        up_headers = resp.getheaders()
        drop = hop_names(up_headers)
        # http.client ignores Content-Length on a chunked body, so do the same: only a real length is sent on.
        declared = None if resp.chunked else resp.length
        if declared is None:
            drop.add("content-length")
        out = [(k, v) for k, v in up_headers if k.lower() not in drop]
        no_body = status in (204, 304) or 100 <= status < 200 or self.command == "HEAD"
        chunked = False
        if not no_body and declared is None:
            if self.request_version == "HTTP/1.0":
                self.close_connection = True  # no chunking for 1.0: the body ends when the connection closes
            else:
                chunked = True
                out.append(("Transfer-Encoding", "chunked"))
        self._status = status
        self._request_id = resp.getheader("request-id") or ""
        self.send_response_only(status, resp.reason)
        for k, v in out:
            self.send_header(k, v)
        self.end_headers()
        self._headers_sent = True
        if no_body:
            return
        sent = 0
        while True:
            try:
                piece = resp.read1(READ_CHUNK)
            except Exception as e:  # timeout, reset, truncated chunked body
                self._abort(f"upstream error mid-stream: {e!r}")
                return
            if not piece:
                break
            try:
                self.wfile.write(b"%x\r\n%s\r\n" % (len(piece), piece) if chunked else piece)
                self.wfile.flush()
            except OSError:
                self._abort("client disconnected mid-stream")
                return
            sent += len(piece)
        if declared is not None and sent != declared:
            self._abort(f"upstream closed after {sent} of {declared} bytes")
        elif chunked:
            try:
                self.wfile.write(b"0\r\n\r\n")
                self.wfile.flush()
            except OSError:
                self._abort("client disconnected at end of stream")


class Server(ThreadingHTTPServer):
    def __init__(self, addr, cfg):
        super().__init__(addr, Handler)
        self.cfg = cfg

    def handle_error(self, request, client_address):  # one line instead of a traceback
        log(f"connection error from {client_address[0]}: {sys.exc_info()[1]!r}")


def serve(args):
    """run the server in the foreground (what start runs)"""
    up = urllib.parse.urlsplit(args.upstream)
    if up.scheme not in ("http", "https") or not up.hostname:
        return err(f"--upstream must be an http(s) URL, got {args.upstream!r}", 2)
    https = up.scheme == "https"
    cfg = SimpleNamespace(
        conn_class=http.client.HTTPSConnection if https else http.client.HTTPConnection,
        host=up.hostname, port=up.port or (443 if https else 80),
        host_header=up.netloc.rpartition("@")[2], prefix=up.path.rstrip("/"),
    )
    try:
        server = Server(("127.0.0.1", args.port), cfg)
    except OSError as e:
        log(f"cannot listen on 127.0.0.1:{args.port}: {e}")
        return 1
    # shutdown() waits for serve_forever(), which runs on this thread: call it from another one.
    stop = lambda *_: threading.Thread(target=server.shutdown, daemon=True).start()
    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    log(f"listening on 127.0.0.1:{server.server_address[1]} -> {args.upstream}")
    server.serve_forever()
    server.server_close()
    log("stopped")
    return 0


# --- start, stop, status, logs, undo -----------------------------------------
# A pid file proves nothing alone (pids are reused): the process must also run this script's `serve`.

def err(msg, code=1):
    print(f"claude-proxy: {msg}", file=sys.stderr)
    return code


def state_dir():
    return Path.home() / ".claude" / "proxy"


def running():
    """(pid, port) of the proxy the pid file names, or None when that process is not this script's serve"""
    try:
        pid, port = map(int, (state_dir() / "proxy.pid").read_text().split())
    except (OSError, ValueError):
        return None
    r = subprocess.run(["ps", "-p", str(pid), "-o", "command="], capture_output=True, text=True)
    return (pid, port) if f"{Path(__file__).resolve()} serve" in r.stdout else None


def port_answers(port):
    with socket.socket() as s:
        s.settimeout(2)
        return s.connect_ex(("127.0.0.1", port)) == 0


def wait(cond, seconds=5):
    end = time.monotonic() + seconds
    while not cond() and time.monotonic() < end:
        time.sleep(0.1)
    return cond()


def cmd_start(args):
    """start the proxy in the background (--if-needed: quiet on stdout, and when it already runs)"""
    run = running()
    if run:
        if run[1] != args.port:
            return err(f"the proxy runs on port {run[1]}, not {args.port}: stop it first")
        if not args.if_needed:
            print(f"already running (pid {run[0]})")
        return 0
    if port_answers(args.port):
        return err(f"port {args.port} is in use by something that is not this proxy. Not touching it: stop whatever uses it and try again.")
    d = state_dir()
    if d.is_symlink():
        return err(f"{d} is a symlink; refusing")
    d.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(d / "proxy.log", os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    try:
        p = subprocess.Popen([sys.executable, "-I", str(Path(__file__).resolve()), "serve", "--port", str(args.port)],
                             stdin=subprocess.DEVNULL, stdout=fd, stderr=subprocess.STDOUT, start_new_session=True)
    finally:
        os.close(fd)
    (d / "proxy.pid").write_text(f"{p.pid} {args.port}\n")
    if wait(lambda: p.poll() is not None or port_answers(args.port)) and p.poll() is None:
        print(f"started (pid {p.pid}, port {args.port}, log {d / 'proxy.log'})", file=sys.stderr if args.if_needed else sys.stdout)
        return 0
    return err(f"the proxy did not come up on port {args.port}; see {d / 'proxy.log'}")


def cmd_stop(_args):
    """stop the running proxy"""
    run = running()
    pid = run and run[0]
    if pid:
        os.kill(pid, signal.SIGTERM)
        if not wait(lambda: running() is None):
            return err(f"pid {pid} is still running")
    (state_dir() / "proxy.pid").unlink(missing_ok=True)  # a stale file too: the process it names is never signalled
    print("stopped" if pid else "not running")
    return 0


def cmd_status(args):
    """running or not, its pid and port"""
    run = running()
    print(f"running (pid {run[0]}, port {run[1]})" if run else "not running")
    if not run and port_answers(args.port):
        err(f"port {args.port} is in use by something that is not this proxy")
    return 0 if run else 1


def cmd_logs(_args):
    """follow the log (tail -n 20 -f)"""
    log_file = state_dir() / "proxy.log"
    if not log_file.is_file():
        return err(f"no log yet ({log_file})")
    os.execvp("tail", ["tail", "-n", "20", "-f", "--", str(log_file)])


def cmd_undo(_args):
    """stop the proxy, then delete ~/.claude/proxy and ~/.vscode-proxy: those two paths, by name, nothing else"""
    d, vs = state_dir(), Path.home() / ".vscode-proxy"
    for p in (d, vs):
        if p.is_symlink():
            return err(f"{p} is a symlink; refusing (nothing was changed)")
    procs = subprocess.run(["ps", "-axo", "command="], capture_output=True, text=True).stdout
    if re.search(r"--user-data-dir[= ]" + re.escape(str(vs)) + r"(?=\s|$)", procs, re.M):
        return err(f"a VS Code app is running on {vs}: quit it (Cmd+Q), then run undo again (nothing was changed)")
    if cmd_stop(None):
        return err("the proxy did not stop; nothing was deleted")
    for p in (d, vs):
        if p.is_dir():
            try:
                shutil.rmtree(p)  # removes a link inside, never what it points to, and refuses a link as the root
            except OSError as e:
                return err(f"could not remove {p}: {e}")
            print(f"removed {p}")
        else:
            print(f"{p} is not a folder; left alone" if p.exists() else f"{p}: not there")
    print("Shells that are already open keep the commands until they are restarted (a new tab, or: exec zsh).")
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description="Local forwarder for the Anthropic API, and its start/stop commands.")
    sub = ap.add_subparsers(dest="command", required=True)
    for name, fn in (("start", cmd_start), ("stop", cmd_stop), ("status", cmd_status), ("logs", cmd_logs), ("undo", cmd_undo), ("serve", serve)):
        p = sub.add_parser(name, help=fn.__doc__)
        p.set_defaults(fn=fn)
        if name in ("start", "status", "serve"):
            p.add_argument("--port", type=int, default=4010, help="loopback port (default 4010; serve: 0 picks a free one)")
    sub.choices["start"].add_argument("--if-needed", action="store_true")
    sub.choices["serve"].add_argument("--upstream", default="https://api.anthropic.com", help="upstream base URL (http or https)")
    args = ap.parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
