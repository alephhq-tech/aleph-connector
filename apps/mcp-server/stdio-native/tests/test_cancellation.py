"""Real process cancellation and shutdown regressions."""
import json
import queue
import select
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler

from test_bidirectional import proxy, reply, serve


def request(ident, method='long'):
    return {'jsonrpc': '2.0', 'id': ident, 'method': method, 'params': {
        '_meta': {'io.modelcontextprotocol/protocolVersion': '2026-07-28'}}}


def cancel(ident):
    return {'jsonrpc': '2.0', 'method': 'notifications/cancelled',
            'params': {'requestId': ident}}


class CancellationTests(unittest.TestCase):
    def test_legacy_cancel_while_handshake_gate_is_closed_prevents_dispatch(self):
        initialized_started, release = threading.Event(), threading.Event()
        seen = queue.Queue()
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                msg = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                seen.put(msg['method'])
                if msg['method'] == 'notifications/initialized':
                    initialized_started.set()
                    release.wait(5)
                    reply(self, 202)
                elif msg['method'] == 'initialize':
                    reply(self, 200, json.dumps({'jsonrpc': '2.0', 'id': msg['id'],
                        'result': {'protocolVersion': '2025-11-25'}}).encode(),
                        {'Mcp-Session-Id': 'legacy'})
                elif 'id' in msg:
                    reply(self, 200, json.dumps({'jsonrpc': '2.0', 'id': msg['id'], 'result': {}}).encode())
                else:
                    reply(self, 202)
            def log_message(self, format, *args): pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            try:
                send({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize'})
                self.assertEqual(lines.get(timeout=3)['id'], 1)
                send({'jsonrpc': '2.0', 'method': 'notifications/initialized'})
                self.assertTrue(initialized_started.wait(3))
                send({'jsonrpc': '2.0', 'id': 2, 'method': 'mutation'})
                send(cancel(2))
                # The cancellation is handled while the initialization gate is still closed.
                time.sleep(.2)
                release.set()
                send({'jsonrpc': '2.0', 'id': 3, 'method': 'ping'})
                self.assertEqual(lines.get(timeout=3)['id'], 3)
                assert proc.stdin is not None
                proc.stdin.close()
                self.assertEqual(proc.wait(timeout=3), 0)
                self.assertEqual([seen.get(timeout=1) for _ in range(3)],
                                 ['initialize', 'notifications/initialized', 'ping'])
                self.assertTrue(seen.empty(), 'cancelled mutation was dispatched')
            finally:
                release.set()

    def test_modern_cancel_closes_stream_without_forwarding(self):
        started, closed = threading.Event(), threading.Event()
        seen = queue.Queue()
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                msg = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                seen.put(msg)
                if msg['method'] == 'long':
                    self.send_response(200)
                    self.send_header('Content-Type', 'text/event-stream')
                    self.end_headers()
                    self.wfile.write(b': ready\n\n')
                    self.wfile.flush()
                    started.set()
                    readable, _, _ = select.select([self.connection], [], [], 4)
                    if readable:
                        try:
                            if self.connection.recv(1) == b'':
                                closed.set()
                        except ConnectionResetError:
                            closed.set()
                elif 'id' in msg:
                    reply(self, 200, json.dumps({'jsonrpc': '2.0', 'id': msg['id'], 'result': {}}).encode())
                else:
                    reply(self, 202)
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            send(request(1))
            self.assertTrue(started.wait(2))
            send(cancel(1))
            self.assertTrue(closed.wait(2), 'upstream did not observe stream closure')
            send(request(2, 'ping'))
            self.assertEqual(lines.get(timeout=2)['id'], 2)
            assert proc.stdin is not None
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=3), 0)
            self.assertIsNone(lines.get(timeout=2))
            self.assertCountEqual([seen.get(timeout=1)['method'] for _ in range(2)], ['long', 'ping'])
            self.assertTrue(seen.empty(), 'modern cancellation was forwarded')

    def test_cancel_suppresses_response_sent_after_socket_closes(self):
        started, closed, attempted = threading.Event(), threading.Event(), threading.Event()
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                msg = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                if msg['method'] == 'long':
                    self.send_response(200)
                    self.send_header('Content-Type', 'text/event-stream')
                    self.end_headers()
                    self.wfile.write(b': ready\n\n')
                    self.wfile.flush()
                    started.set()
                    readable, _, _ = select.select([self.connection], [], [], 4)
                    if readable:
                        try:
                            if self.connection.recv(1) == b'': closed.set()
                        except ConnectionResetError: closed.set()
                    try:
                        self.wfile.write(b'data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n')
                        self.wfile.flush()
                    except OSError: pass
                    attempted.set()
                else:
                    reply(self, 200, json.dumps({'jsonrpc': '2.0', 'id': msg['id'], 'result': {}}).encode())
            def log_message(self, format, *args): pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            send(request(1))
            self.assertTrue(started.wait(2))
            send(cancel(1))
            self.assertTrue(closed.wait(2))
            self.assertTrue(attempted.wait(2))
            send(request(2, 'ping'))
            self.assertEqual(lines.get(timeout=2)['id'], 2)
            assert proc.stdin is not None
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=3), 0)
            self.assertIsNone(lines.get(timeout=2))

    def test_cancel_modern_initialize_before_response(self):
        started, closed = threading.Event(), threading.Event()
        seen = queue.Queue()
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                msg = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                seen.put(msg['method'])
                started.set()
                readable, _, _ = select.select([self.connection], [], [], 4)
                if readable:
                    try:
                        if self.connection.recv(1) == b'': closed.set()
                    except ConnectionResetError: closed.set()
            def log_message(self, format, *args): pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            send({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize',
                  'params': {'protocolVersion': '2026-07-28'}})
            self.assertTrue(started.wait(2))
            send(cancel(1))
            self.assertTrue(closed.wait(2))
            assert proc.stdin is not None
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=3), 0)
            self.assertIsNone(lines.get(timeout=2))
            self.assertEqual(seen.get(timeout=1), 'initialize')
            self.assertTrue(seen.empty())

    def test_cancel_before_headers_closes_connection(self):
        started, closed = threading.Event(), threading.Event()
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                started.set()
                readable, _, _ = select.select([self.connection], [], [], 4)
                if readable:
                    try:
                        if self.connection.recv(1) == b'': closed.set()
                    except ConnectionResetError:
                        closed.set()
            def log_message(self, format, *args): pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            send(request(10))
            self.assertTrue(started.wait(2))
            send(cancel(10))
            self.assertTrue(closed.wait(2))
            assert proc.stdin is not None
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=3), 0)
            self.assertIsNone(lines.get(timeout=2))

    def test_cancel_before_gate_prevents_post_and_allows_reuse(self):
        started, release = threading.Event(), threading.Event()
        seen = queue.Queue()
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                msg = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                seen.put(msg['method'])
                if msg['method'] == 'initialize':
                    started.set()
                    release.wait(4)
                    result = {'protocolVersion': '2026-07-28'}
                else:
                    result = {}
                try:
                    reply(self, 200, json.dumps({'jsonrpc': '2.0', 'id': msg['id'], 'result': result}).encode())
                except OSError: pass
            def log_message(self, format, *args): pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            try:
                send(request(1, 'initialize'))
                self.assertTrue(started.wait(2))
                send(request(2, 'must-not-post'))
                send(cancel(2))
                send(request(2, 'reused'))
                release.set()
                self.assertEqual({lines.get(timeout=3)['id'], lines.get(timeout=3)['id']}, {1, 2})
                assert proc.stdin is not None
                proc.stdin.close()
                self.assertEqual(proc.wait(timeout=3), 0)
                self.assertEqual([seen.get(timeout=1), seen.get(timeout=1)], ['initialize', 'reused'])
                self.assertTrue(seen.empty())
            finally:
                release.set()

    def test_unknown_and_completed_modern_cancellation_are_not_forwarded(self):
        seen = queue.Queue()
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                msg = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                seen.put(msg['method'])
                result = {'protocolVersion': '2026-07-28'} if msg['method'] == 'initialize' else {}
                reply(self, 200, json.dumps({'jsonrpc': '2.0', 'id': msg.get('id'), 'result': result}).encode())
            def log_message(self, format, *args): pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            send(request(1, 'initialize'))
            self.assertEqual(lines.get(timeout=2)['id'], 1)
            send(request(2, 'ping'))
            self.assertEqual(lines.get(timeout=2)['id'], 2)
            send(cancel(2))
            send(cancel(999))
            send(request(2, 'reused'))
            self.assertEqual(lines.get(timeout=2)['id'], 2)
            assert proc.stdin is not None
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=3), 0)
            self.assertEqual([seen.get(timeout=1) for _ in range(3)], ['initialize', 'ping', 'reused'])
            self.assertTrue(seen.empty())

    def test_reused_id_cancel_targets_new_request_not_old_cleanup(self):
        started = queue.Queue()
        closed = queue.Queue()
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                msg = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                started.put(msg['method'])
                readable, _, _ = select.select([self.connection], [], [], 4)
                if readable:
                    try:
                        if self.connection.recv(1) == b'': closed.put(msg['method'])
                    except ConnectionResetError:
                        closed.put(msg['method'])
            def log_message(self, format, *args): pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            send(request(17, 'first'))
            self.assertEqual(started.get(timeout=2), 'first')
            send(cancel(17))
            send(request(17, 'second'))
            self.assertEqual(started.get(timeout=2), 'second')
            send(cancel(17))
            self.assertEqual({closed.get(timeout=2), closed.get(timeout=2)}, {'first', 'second'})
            assert proc.stdin is not None
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=3), 0)
            self.assertIsNone(lines.get(timeout=2))

    def test_completed_modern_stateless_request_cancel_is_not_posted(self):
        seen = queue.Queue()
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                msg = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                seen.put(msg['method'])
                reply(self, 200, json.dumps({'jsonrpc': '2.0', 'id': msg.get('id'), 'result': {}}).encode())
            def log_message(self, format, *args): pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            send(request(42, 'ping'))
            self.assertEqual(lines.get(timeout=2)['id'], 42)
            send(cancel(42))
            send(cancel(999))
            send(request(43, 'ping'))
            self.assertEqual(lines.get(timeout=2)['id'], 43)
            assert proc.stdin is not None
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=3), 0)
            self.assertEqual([seen.get(timeout=1) for _ in range(2)], ['ping', 'ping'])
            self.assertTrue(seen.empty())

    def test_duplicate_active_id_is_rejected_without_cancelling_original(self):
        started, release = threading.Event(), threading.Event()
        seen = queue.Queue()
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                msg = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                seen.put(msg['method'])
                started.set()
                release.wait(3)
                reply(self, 200, json.dumps({'jsonrpc': '2.0', 'id': msg['id'], 'result': {}}).encode())
            def log_message(self, format, *args): pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            try:
                send(request(1, 'first'))
                self.assertTrue(started.wait(2))
                send(request(1, 'duplicate'))
                self.assertIn('error', lines.get(timeout=2))
                release.set()
                self.assertIn('result', lines.get(timeout=2))
                assert proc.stdin is not None
                proc.stdin.close()
                self.assertEqual(proc.wait(timeout=3), 0)
                self.assertEqual(seen.get(timeout=1), 'first')
                self.assertTrue(seen.empty())
            finally:
                release.set()

    def test_legacy_cancel_is_posted(self):
        started, cancelled = threading.Event(), threading.Event()
        seen = queue.Queue()
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                msg = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                seen.put(msg['method'])
                if msg['method'] == 'initialize':
                    result = {'protocolVersion': '2025-11-25'}
                elif msg['method'] == 'long':
                    started.set()
                    cancelled.wait(3)
                    result = {}
                else:
                    cancelled.set()
                    reply(self, 202)
                    return
                reply(self, 200, json.dumps({'jsonrpc': '2.0', 'id': msg['id'], 'result': result}).encode())
            def log_message(self, format, *args): pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            send({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize'})
            self.assertEqual(lines.get(timeout=2)['id'], 1)
            send({'jsonrpc': '2.0', 'id': 2, 'method': 'long'})
            self.assertTrue(started.wait(2))
            send(cancel(2))
            self.assertTrue(cancelled.wait(2))
            self.assertEqual(lines.get(timeout=2)['id'], 2)
            assert proc.stdin is not None
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=3), 0)
            self.assertEqual([seen.get(timeout=1) for _ in range(3)], ['initialize', 'long', 'notifications/cancelled'])

    def test_eof_drains_short_request(self):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                time.sleep(.2)
                reply(self, 200, b'{"jsonrpc":"2.0","id":1,"result":{}}')
            def log_message(self, format, *args): pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            send(request(1))
            assert proc.stdin is not None
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=3), 0)
            self.assertEqual(lines.get(timeout=2)['id'], 1)

    def test_eof_aborts_idle_request_and_closes_socket(self):
        started, closed = threading.Event(), threading.Event()
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.end_headers()
                self.wfile.write(b': ready\n\n')
                self.wfile.flush()
                started.set()
                readable, _, _ = select.select([self.connection], [], [], 5)
                if readable:
                    try:
                        if self.connection.recv(1) == b'': closed.set()
                    except ConnectionResetError: closed.set()
            def log_message(self, format, *args): pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            send(request(1))
            self.assertTrue(started.wait(2))
            before = time.monotonic()
            assert proc.stdin is not None
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=4), 0)
            self.assertLess(time.monotonic() - before, 3.5)
            self.assertTrue(closed.wait(2))
            self.assertIsNone(lines.get(timeout=2))


if __name__ == '__main__':
    unittest.main()
