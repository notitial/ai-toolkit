"""Tests for claude-proxy.py. No real API: a fake upstream on loopback, and a scratch HOME for the lifecycle commands.

    python3 -I tools/claude-proxy/test-claude-proxy.py            # tests the sibling proxy file
    python3 -I tools/claude-proxy/test-claude-proxy.py PATH.py    # tests a copy (to see a test fail on a broken proxy)
"""

import gzip
import http.client
import os
import re
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
PROXY = os.path.abspath(sys.argv.pop(1)) if len(sys.argv) > 1 and sys.argv[1].endswith(".py") else os.path.join(HERE, "claude-proxy.py")

SLEEPER = [sys.executable, "-c", "import time; time.sleep(120)"]  # a fake VS Code: the flag shows in ps, and no child holds our pipes
GZ_BODY = gzip.compress(b'{"type":"message","ok":true}')
FAKE_KEY = "sk-ant-FAKEKEY123"
FAKE_BEARER = "FAKEBEARER456"
FAKE_SETCOOKIE = "FAKESETCOOKIE111"
BODY_MARKER = "BODYMARKER222"


# --- Fake upstream -----------------------------------------------------------

class FakeHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(n)
        self.server.seen.append({"method": "POST", "path": self.path, "headers": self.headers.items(), "body": body})
        mode = self.headers.get("x-mode", "plain")
        try:
            getattr(self, "mode_" + mode)()
        except OSError:
            pass  # the proxy hung up on us (client-disconnect test)

    def do_HEAD(self):
        self.server.seen.append({"method": "HEAD", "path": self.path, "headers": self.headers.items(), "body": b""})
        self.send_response(200)
        if self.headers.get("x-mode") == "chunked":
            self.send_header("Transfer-Encoding", "chunked")  # no body follows, not even the end marker
        else:
            self.send_header("Content-Length", "5")  # a HEAD reply names the length of a body it does not send
        self.send_header("request-id", "req_fakehello")
        self.end_headers()

    def _chunk(self, data):
        self.wfile.write(b"%x\r\n%s\r\n" % (len(data), data))
        self.wfile.flush()

    def mode_plain(self):
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Length", str(len(GZ_BODY)))
        self.send_header("X-Dup", "one")
        self.send_header("X-Dup", "two")
        self.send_header("request-id", "req_fake")
        self.send_header("Set-Cookie", "sess=" + FAKE_SETCOOKIE)
        self.end_headers()
        self.wfile.write(GZ_BODY)

    def mode_err429(self):
        body = b'{"type":"error","error":{"type":"rate_limit_error","message":"slow down ' + BODY_MARKER.encode() + b'"}}'
        self.send_response(429, "Too Many Requests")
        self.send_header("Content-Type", "application/json")
        self.send_header("Retry-After", "7")
        self.send_header("anthropic-ratelimit-tokens-remaining", "4321")
        self.send_header("request-id", "req_fake429")
        self.send_header("Set-Cookie", "sess=" + FAKE_SETCOOKIE)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def mode_err500(self):
        self.send_response(500)
        self.send_header("Content-Length", "4")
        self.end_headers()
        self.wfile.write(b"boom")

    def mode_short(self):
        self.send_response(200)
        self.send_header("Content-Length", "10")
        self.end_headers()
        self.wfile.write(b"1234")
        self.close_connection = True  # 4 of the 10 promised bytes

    def mode_sse(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        self._chunk(b"data: one\n\n")
        self.server.gate.wait(10)  # the test opens the gate only after it has seen piece one
        for i in range(8):
            self._chunk(b"data: more %d\n\n" % i)
            time.sleep(0.05)
        self.wfile.write(b"0\r\n\r\n")


class FakeUpstream(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self):
        super().__init__(("127.0.0.1", 0), FakeHandler)
        self.seen = []
        self.gate = threading.Event()
        threading.Thread(target=self.serve_forever, daemon=True).start()

    def handle_error(self, *a):
        pass


# --- Proxy under test --------------------------------------------------------

class Proxy:
    """`serve` in the foreground, its output collected."""

    def __init__(self, upstream):
        self.lines = []
        self.p = subprocess.Popen(
            [sys.executable, "-I", PROXY, "serve", "--port", "0", "--upstream", upstream],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1,
        )
        threading.Thread(target=self._read, daemon=True).start()
        self.port = int(re.search(r"127\.0\.0\.1:(\d+)", self.wait_log("listening on")).group(1))

    def _read(self):
        for line in self.p.stdout:
            self.lines.append(line)

    @property
    def log(self):
        return "".join(self.lines)

    def wait_log(self, needle, timeout=10):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            if needle in self.log:
                return self.log[self.log.index(needle):]
            time.sleep(0.02)
        raise AssertionError(f"{needle!r} not in proxy log:\n{self.log}")

    def conn(self, timeout=5):
        return http.client.HTTPConnection("127.0.0.1", self.port, timeout=timeout)

    def stop(self, sig=signal.SIGTERM):
        self.p.send_signal(sig)
        return self.p.wait(timeout=10)

    def kill(self):
        if self.p.poll() is None:
            self.p.kill()
            self.p.wait()


def closed_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def hdr(headers, name):
    return [v for k, v in headers if k.lower() == name]


# --- The forwarding server ---------------------------------------------------

class ProxyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fake = FakeUpstream()
        cls.fake_port = cls.fake.server_address[1]
        cls.up = f"http://127.0.0.1:{cls.fake_port}"
        cls.procs = []

    @classmethod
    def tearDownClass(cls):
        for p in cls.procs:
            p.kill()
        cls.fake.shutdown()

    def setUp(self):
        self.fake.gate.clear()
        self.fake.seen.clear()

    def proxy(self, upstream=None):
        p = Proxy(upstream or self.up)
        self.procs.append(p)
        return p

    # plain round trip, headers, host, query, keep-alive
    def test_plain_round_trip(self):
        proxy = self.proxy()
        c = proxy.conn()
        req_body = b'{"model":"x","messages":[]}'
        c.request("POST", "/v1/messages", body=req_body, headers={
            "x-api-key": FAKE_KEY, "Authorization": "Bearer " + FAKE_BEARER,
            "anthropic-version": "2023-06-01", "Content-Type": "application/json",
            "Connection": "keep-alive, X-Hop", "X-Hop": "1", "Keep-Alive": "timeout=5", "Proxy-Connection": "keep-alive",
        })
        r = c.getresponse()
        data = r.read()
        self.assertEqual((r.status, r.reason), (200, "OK"))
        self.assertEqual(data, GZ_BODY)  # same bytes, still gzip
        self.assertEqual(r.getheader("Content-Encoding"), "gzip")
        self.assertEqual(r.getheader("Content-Length"), str(len(GZ_BODY)))
        self.assertEqual(hdr(r.getheaders(), "x-dup"), ["one", "two"])
        self.assertEqual(r.getheader("request-id"), "req_fake")
        seen = self.fake.seen[-1]
        self.assertEqual(seen["body"], req_body)
        self.assertEqual(seen["path"], "/v1/messages")
        self.assertEqual(hdr(seen["headers"], "x-api-key"), [FAKE_KEY])
        self.assertEqual(hdr(seen["headers"], "authorization"), ["Bearer " + FAKE_BEARER])
        self.assertEqual(hdr(seen["headers"], "anthropic-version"), ["2023-06-01"])
        self.assertEqual(hdr(seen["headers"], "host"), [f"127.0.0.1:{self.fake_port}"])
        for gone in ("x-hop", "keep-alive", "proxy-connection"):
            self.assertEqual(hdr(seen["headers"], gone), [], gone)
        self.assertEqual(hdr(seen["headers"], "accept-encoding"), ["identity"])  # the test client's own, passed on
        # same client connection again: persistent connection works
        c.request("POST", "/v1/messages/count_tokens?beta=true", body=b"{}", headers={"Accept-Encoding": "gzip, br"})
        r2 = c.getresponse()
        r2.read()
        self.assertEqual(r2.status, 200)
        seen = self.fake.seen[-1]
        self.assertEqual(seen["path"], "/v1/messages/count_tokens?beta=true")
        self.assertEqual(hdr(seen["headers"], "accept-encoding"), ["gzip, br"])

    def test_no_accept_encoding_added(self):
        proxy = self.proxy()
        raw = socket.create_connection(("127.0.0.1", proxy.port), timeout=5)
        raw.sendall(b"POST /v1/messages HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}")
        while raw.recv(65536):
            pass
        raw.close()
        self.assertEqual(hdr(self.fake.seen[-1]["headers"], "accept-encoding"), [])

    def test_chunked_request_body(self):
        proxy = self.proxy()
        c = proxy.conn()
        c.request("POST", "/v1/messages", body=iter([b"ab", b"cdef", b"g"]), encode_chunked=True,
                  headers={"Transfer-Encoding": "chunked"})
        r = c.getresponse()
        r.read()
        self.assertEqual(r.status, 200)
        seen = self.fake.seen[-1]
        self.assertEqual(seen["body"], b"abcdefg")
        self.assertEqual(hdr(seen["headers"], "content-length"), ["7"])
        self.assertEqual(hdr(seen["headers"], "transfer-encoding"), [])

    def test_chunked_body_cut_short_is_not_forwarded(self):
        proxy = self.proxy()
        s = socket.create_connection(("127.0.0.1", proxy.port))
        s.sendall(b"POST /v1/messages HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n")
        s.close()  # the client leaves between chunks
        proxy.wait_log("POST /v1/messages -> 400")
        self.assertEqual(self.fake.seen, [])

    # streaming: the client has piece one while the fake still holds back piece two
    def test_streaming_not_buffered(self):
        proxy = self.proxy()
        c = proxy.conn(timeout=5)
        c.request("POST", "/v1/messages", body=b"{}", headers={"x-mode": "sse"})
        r = c.getresponse()
        self.assertEqual(r.status, 200)
        self.assertEqual(r.getheader("Transfer-Encoding"), "chunked")
        first = r.read1(65536)  # blocks (then times out) if the proxy buffers
        self.assertEqual(first, b"data: one\n\n")
        self.assertFalse(self.fake.gate.is_set())
        self.fake.gate.set()
        rest = b""
        while True:
            piece = r.read1(65536)
            if not piece:
                break
            rest += piece
        self.assertEqual(rest, b"".join(b"data: more %d\n\n" % i for i in range(8)))

    # upstream 4xx/5xx come back unchanged, and the default log has one line each, never a header dump or a body
    def test_upstream_errors_pass_through_with_one_log_line(self):
        proxy = self.proxy()
        c = proxy.conn()
        c.request("POST", "/v1/messages", body=b"{}", headers={"x-mode": "err429", "x-api-key": FAKE_KEY, "Authorization": "Bearer " + FAKE_BEARER})
        r = c.getresponse()
        self.assertEqual((r.status, r.reason, r.getheader("Retry-After")), (429, "Too Many Requests", "7"))
        self.assertIn(b"rate_limit_error", r.read())
        c.request("POST", "/v1/messages", body=b"{}", headers={"x-mode": "err500"})
        r = c.getresponse()
        self.assertEqual((r.status, r.read()), (500, b"boom"))
        proxy.wait_log("POST /v1/messages -> 500")
        log = proxy.log
        self.assertIn("POST /v1/messages -> 429 request-id=req_fake429", log)
        self.assertEqual(len([ln for ln in log.splitlines() if "POST /v1/messages ->" in ln]), 2)
        for secret in (FAKE_KEY, FAKE_BEARER, FAKE_SETCOOKIE, BODY_MARKER):
            self.assertNotIn(secret, log)

    def test_upstream_unreachable_gives_502(self):
        proxy = self.proxy(f"http://127.0.0.1:{closed_port()}")
        for _ in range(2):  # and the proxy survives it
            c = proxy.conn()
            c.request("POST", "/v1/messages", body=b"{}")
            r = c.getresponse()
            body = r.read()
            self.assertEqual(r.status, 502)
            self.assertIn(b"upstream unreachable", body)
            c.close()
        proxy.wait_log("POST /v1/messages -> 502")

    # unknown routes: a 404 each, nothing forwarded, one log line (not two)
    def test_unknown_routes_give_404(self):
        proxy = self.proxy()
        for method, path in (("GET", "/v1/messages"), ("POST", "/v1/other"), ("GET", "/v1/models"),
                             ("DELETE", "/"), ("HEAD", "/v1/messages"), ("POST", "http://evil.test/v1/messages"),
                             ("GET", "/api/hello"), ("POST", "/api/hello"), ("HEAD", "/api/hello/x"), ("TRACE", "/")):
            c = proxy.conn()
            c.request(method, path, body=b"{}" if method == "POST" else None)
            r = c.getresponse()
            body = r.read()
            self.assertEqual(r.status, 404, (method, path))
            if method != "HEAD":
                self.assertIn(b"not_found_error", body)
            c.close()
        self.assertEqual(self.fake.seen, [])
        proxy.wait_log("GET /v1/models -> 404")
        self.assertNotIn('http: "', proxy.log)

    # Claude Code's startup reachability check goes upstream instead of getting a proxy 404
    def test_head_api_hello_forwarded(self):
        proxy = self.proxy()
        c = proxy.conn()
        c.request("HEAD", "/api/hello?x=1", headers={"x-api-key": FAKE_KEY})
        r = c.getresponse()
        self.assertEqual(r.read(), b"")
        self.assertEqual(r.status, 200)
        self.assertEqual(r.getheader("Content-Length"), "5")
        self.assertEqual(r.getheader("request-id"), "req_fakehello")
        seen = self.fake.seen[-1]
        self.assertEqual((seen["method"], seen["path"]), ("HEAD", "/api/hello?x=1"))
        self.assertEqual(hdr(seen["headers"], "host"), [f"127.0.0.1:{self.fake_port}"])
        self.assertEqual(hdr(seen["headers"], "x-api-key"), [FAKE_KEY])
        self.assertEqual(hdr(seen["headers"], "content-length"), [])
        c.request("HEAD", "/api/hello", headers={"x-mode": "chunked"})
        c.getresponse().read()
        c.request("POST", "/v1/messages", body=b"{}")  # the same connection still works, with no stray bytes
        r2 = c.getresponse()
        r2.read()
        self.assertEqual(r2.status, 200)

    # the log: the start line, a line per problem, the stop line; nothing for a good request
    def test_quiet_by_default(self):
        proxy = self.proxy()
        c = proxy.conn()
        for _ in range(2):
            c.request("POST", "/v1/messages", body=b"{}", headers={"x-api-key": FAKE_KEY})
            c.getresponse().read()
        c.request("HEAD", "/api/hello")
        c.getresponse().read()
        c.close()
        proxy.stop()
        proxy.wait_log("stopped")  # the last line: everything before it is read
        lines = proxy.log.splitlines()
        self.assertEqual(len(lines), 2, proxy.log)
        self.assertIn("listening on 127.0.0.1:", lines[0])
        self.assertTrue(lines[1].endswith("stopped"), lines[1])

    def test_client_disconnect_mid_stream(self):
        proxy = self.proxy()
        c = proxy.conn()
        c.request("POST", "/v1/messages", body=b"{}", headers={"x-mode": "sse"})
        r = c.getresponse()
        self.assertEqual(r.read1(65536), b"data: one\n\n")
        c.close()
        self.fake.gate.set()
        proxy.wait_log("client disconnected")
        self.assertNotIn("Traceback", proxy.log)
        c2 = proxy.conn()  # still serving
        c2.request("POST", "/v1/messages", body=b"{}")
        r2 = c2.getresponse()
        r2.read()
        self.assertEqual(r2.status, 200)

    def test_sigterm_and_sigint_exit_zero(self):
        for sig in (signal.SIGTERM, signal.SIGINT):
            proxy = self.proxy()
            self.assertEqual(proxy.stop(sig), 0)
            proxy.wait_log("stopped")
            self.assertNotIn("Traceback", proxy.log)

    def test_upstream_body_cut_short_drops_the_client(self):
        proxy = self.proxy()
        c = proxy.conn()
        c.request("POST", "/v1/messages", body=b"{}", headers={"x-mode": "short"})
        r = c.getresponse()
        with self.assertRaises(http.client.IncompleteRead):
            r.read()
        proxy.wait_log("upstream closed after 4 of 10 bytes")
        self.assertIn("POST /v1/messages -> 200 (upstream closed", proxy.log)

    def test_upstream_must_be_an_http_url(self):
        r = subprocess.run([sys.executable, "-I", PROXY, "serve", "--upstream", "ftp://example.test"],
                           capture_output=True, text=True, timeout=10)
        self.assertEqual(r.returncode, 2)
        self.assertIn("--upstream must be an http(s) URL", r.stderr)

    def test_serve_port_in_use_exits_one(self):
        s = socket.socket()
        s.bind(("127.0.0.1", 0))
        s.listen(1)
        try:
            r = subprocess.run([sys.executable, "-I", PROXY, "serve", "--port", str(s.getsockname()[1])],
                               capture_output=True, text=True, timeout=10)
        finally:
            s.close()
        self.assertEqual(r.returncode, 1)
        self.assertIn("cannot listen on 127.0.0.1:", r.stdout)
        self.assertNotIn("Traceback", r.stdout + r.stderr)


# --- start, stop, status, logs, undo, in a scratch HOME ----------------------

class LifecycleTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = os.path.realpath(tmp.name)
        self.port = closed_port()
        self.state = os.path.join(self.home, ".claude", "proxy")
        self.vs = os.path.join(self.home, ".vscode-proxy")
        self.extra = []
        self.addCleanup(self.cleanup)

    def cleanup(self):
        self.run_cmd("stop")
        for p in self.extra:
            p.kill()
            p.wait()

    def run_cmd(self, *args, env=None):
        e = dict(os.environ, HOME=self.home)
        e.update(env or {})
        r = subprocess.run([sys.executable, "-I", PROXY, *args], capture_output=True, text=True, env=e, timeout=30)
        return r.returncode, r.stdout, r.stderr

    def start(self, *extra):
        return self.run_cmd("start", "--port", str(self.port), *extra)

    def status(self):
        return self.run_cmd("status", "--port", str(self.port))

    def pid(self):
        with open(os.path.join(self.state, "proxy.pid")) as f:
            return int(f.read().split()[0])

    def alive(self, pid):
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        return True

    def gone(self, pid):
        end = time.monotonic() + 5
        while self.alive(pid) and time.monotonic() < end:
            time.sleep(0.05)
        return not self.alive(pid)

    def port_open(self):
        with socket.socket() as s:
            s.settimeout(2)
            return s.connect_ex(("127.0.0.1", self.port)) == 0

    def test_start_twice_status_stop(self):
        rc, out, _ = self.start()
        self.assertEqual(rc, 0, out)
        self.assertIn("started (pid ", out)
        pid = self.pid()
        self.assertTrue(self.alive(pid) and self.port_open())
        log = os.path.join(self.state, "proxy.log")
        with open(log) as f:
            self.assertEqual(len(f.read().splitlines()), 1)  # quiet: the start line only
        self.assertEqual(oct(os.stat(self.state).st_mode & 0o777), "0o700")
        rc, out, _ = self.status()
        self.assertEqual(rc, 0)
        self.assertIn(f"running (pid {pid}, port {self.port})", out)
        rc, out, _ = self.start()
        self.assertEqual((rc, self.pid()), (0, pid))
        self.assertIn("already running", out)
        rc, out, err = self.run_cmd("start", "--if-needed", "--port", str(self.port + 1))  # not the port it runs on
        self.assertEqual(rc, 1)
        self.assertIn(f"the proxy runs on port {self.port}, not {self.port + 1}", err)
        self.assertIn(f"port {self.port})", self.run_cmd("status", "--port", str(self.port + 1))[1])
        rc, out, _ = self.start("--if-needed")  # nothing on stdout, and no second proxy
        self.assertEqual((rc, out, self.pid()), (0, "", pid))
        rc, out, _ = self.run_cmd("stop")
        self.assertEqual(rc, 0)
        self.assertIn("stopped", out)
        self.assertTrue(self.gone(pid))
        self.assertFalse(self.port_open())
        self.assertFalse(os.path.exists(os.path.join(self.state, "proxy.pid")))
        with open(log) as f:
            self.assertTrue(f.read().rstrip().endswith("stopped"))
        rc, out, _ = self.run_cmd("stop")
        self.assertEqual(rc, 0)
        self.assertIn("not running", out)
        self.assertEqual(self.status()[0], 1)

    def test_if_needed_starts_a_stopped_proxy_on_stderr_only(self):
        rc, out, err = self.start("--if-needed")
        self.assertEqual((rc, out), (0, ""))
        self.assertIn("started", err)  # a command that follows keeps its own stdout
        self.assertTrue(self.alive(self.pid()) and self.port_open())

    def test_port_held_by_another_process_is_never_touched(self):
        s = socket.socket()
        s.bind(("127.0.0.1", self.port))
        s.listen(5)
        self.addCleanup(s.close)
        rc, out, err = self.start()
        self.assertEqual(rc, 1)
        self.assertIn("is in use by something that is not this proxy", err)
        self.assertFalse(os.path.exists(os.path.join(self.state, "proxy.pid")))
        rc, out, err = self.status()
        self.assertEqual(rc, 1)
        self.assertIn("not this proxy", err)
        self.assertEqual(self.run_cmd("stop")[0], 0)
        self.assertTrue(self.port_open())  # the stranger still listens

    def test_stale_pid_file_never_kills_another_process(self):
        other = subprocess.Popen(SLEEPER + [os.path.join(HERE, "test-claude-proxy.py")])  # a name that holds ours
        self.extra.append(other)
        os.makedirs(self.state)
        pid_file = os.path.join(self.state, "proxy.pid")
        with open(pid_file, "w") as f:
            f.write(f"{other.pid} {self.port}\n")
        rc, out, _ = self.status()
        self.assertEqual(rc, 1)
        self.assertIn("not running", out)
        self.assertIn("not running", self.run_cmd("stop")[1])
        self.assertIsNone(other.poll())  # still alive
        self.assertFalse(os.path.exists(pid_file))
        with open(pid_file, "w") as f:
            f.write(f"{other.pid} {self.port}\n")
        self.assertEqual(self.start()[0], 0)  # replaces the stale file
        self.assertNotEqual(self.pid(), other.pid)
        self.assertIsNone(other.poll())

    def test_logs_follows_the_log_and_says_when_there_is_none(self):
        rc, out, err = self.run_cmd("logs")
        self.assertEqual(rc, 1)
        self.assertIn("no log yet", err)
        os.makedirs(self.state)
        with open(os.path.join(self.state, "proxy.log"), "w") as f:
            f.write("x\n")
        fake = os.path.join(self.home, "bin")
        os.makedirs(fake)
        with open(os.path.join(fake, "tail"), "w") as f:
            f.write('#!/bin/sh\necho "tail $*"\n')
        os.chmod(os.path.join(fake, "tail"), 0o755)
        rc, out, _ = self.run_cmd("logs", env={"PATH": fake + ":" + os.environ["PATH"]})
        self.assertEqual(out.strip(), f"tail -n 20 -f -- {self.state}/proxy.log")

    # --- undo: the two folders go, nothing else, and a link in them never leads to a delete ---

    def make_main_user_folder(self):
        """A fake main VS Code User folder, and ~/.vscode-proxy/User linked into it the way code-proxy does."""
        main = os.path.join(self.home, "Library", "Application Support", "Code", "User")
        os.makedirs(os.path.join(main, "workspaceStorage", "abc"))
        os.makedirs(os.path.join(main, "History", "h1"))
        files = {"settings.json": '{"main":true}', "keybindings.json": "[]",
                 "workspaceStorage/abc/state.vscdb": "ws", "History/h1/entries.json": "hist"}
        for name, content in files.items():
            with open(os.path.join(main, name), "w") as f:
                f.write(content)
        os.makedirs(os.path.join(self.vs, "User", "globalStorage"))
        for name in ("settings.json", "keybindings.json", "workspaceStorage", "History"):
            os.symlink(os.path.join(main, name), os.path.join(self.vs, "User", name))
        with open(os.path.join(self.vs, "User", "globalStorage", "own"), "w") as f:
            f.write("own")
        return main, files

    def test_undo_deletes_the_two_folders_and_leaves_the_link_targets(self):
        main, files = self.make_main_user_folder()
        bystanders = {os.path.join(self.home, ".vscode-proxy-other", "f"): "o",
                      os.path.join(self.home, ".claude", "proxy-x", "f"): "o",
                      os.path.join(self.home, ".claude", "settings.json"): "{}"}
        for path, content in bystanders.items():
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w") as f:
                f.write(content)
        self.assertEqual(self.start()[0], 0)
        pid = self.pid()
        rc, out, _ = self.run_cmd("undo")
        self.assertEqual(rc, 0, out)
        self.assertIn(f"removed {self.state}", out)
        self.assertIn(f"removed {self.vs}", out)
        self.assertIn("exec zsh", out)
        self.assertTrue(self.gone(pid))
        self.assertFalse(self.port_open())
        self.assertFalse(os.path.lexists(self.state) or os.path.lexists(self.vs))
        for name, content in files.items():  # the targets of the links, untouched
            with open(os.path.join(main, name)) as f:
                self.assertEqual(f.read(), content, name)
        for path, content in bystanders.items():
            with open(path) as f:
                self.assertEqual(f.read(), content, path)
        rc, out, _ = self.run_cmd("undo")  # again: nothing to do
        self.assertEqual(rc, 0)
        self.assertIn(f"{self.state}: not there", out)

    def test_undo_refuses_a_symlinked_root_and_changes_nothing(self):
        elsewhere = os.path.join(self.home, "elsewhere")
        os.makedirs(elsewhere)
        with open(os.path.join(elsewhere, "f"), "w") as f:
            f.write("keep")
        self.assertEqual(self.start()[0], 0)
        pid = self.pid()

        def refused(link):
            rc, out, err = self.run_cmd("undo")
            self.assertEqual(rc, 1, (link, out, err))
            self.assertIn("is a symlink; refusing", err)
            with open(os.path.join(elsewhere, "f")) as f:
                self.assertEqual(f.read(), "keep")
            self.assertTrue(os.path.islink(link) and self.alive(pid))

        os.symlink(elsewhere, self.vs)  # a linked ~/.vscode-proxy
        refused(self.vs)
        os.unlink(self.vs)
        moved = self.state + "-moved"  # a linked ~/.claude/proxy: the real folder steps aside
        os.rename(self.state, moved)
        os.symlink(elsewhere, self.state)
        refused(self.state)
        os.unlink(self.state)
        os.rename(moved, self.state)

    def test_undo_deletes_nothing_when_the_proxy_will_not_stop(self):
        self.make_main_user_folder()
        os.makedirs(self.state)
        code = "import signal, time; signal.signal(15, signal.SIG_IGN); print('ready', flush=True); time.sleep(120)"
        stubborn = subprocess.Popen([sys.executable, "-c", code, os.path.realpath(PROXY), "serve"], stdout=subprocess.PIPE, text=True)
        self.extra.append(stubborn)  # the pid file names a process that looks like our proxy and ignores SIGTERM
        stubborn.stdout.readline()
        with open(os.path.join(self.state, "proxy.pid"), "w") as f:
            f.write(f"{stubborn.pid} {self.port}\n")
        rc, out, err = self.run_cmd("undo")
        self.assertEqual(rc, 1)
        self.assertIn("did not stop; nothing was deleted", err)
        self.assertTrue(os.path.isdir(self.vs) and os.path.isdir(self.state))

    def test_undo_refuses_while_vscode_runs_on_the_data_dir(self):
        self.make_main_user_folder()
        self.assertEqual(self.start()[0], 0)
        pid = self.pid()
        for flag in (["--user-data-dir", self.vs], [f"--user-data-dir={self.vs}"]):
            app = subprocess.Popen(SLEEPER + flag)  # a command line with the flag
            self.extra.append(app)
            rc, out, err = self.run_cmd("undo")
            self.assertEqual(rc, 1, err)
            self.assertIn("a VS Code app is running", err)
            self.assertTrue(os.path.isdir(self.vs) and os.path.isdir(self.state) and self.alive(pid))
            app.kill()
            app.wait()
        other = subprocess.Popen(SLEEPER + ["--user-data-dir", self.vs + "-other"])
        self.extra.append(other)  # an app on another data dir does not stop an undo
        rc, out, err = self.run_cmd("undo")
        self.assertEqual(rc, 0, err)
        self.assertFalse(os.path.lexists(self.vs))


if __name__ == "__main__":
    unittest.main(verbosity=2, warnings="ignore")
