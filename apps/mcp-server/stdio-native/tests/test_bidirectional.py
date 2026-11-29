"""Real-process tests of bidirectional MCP and session lifetime."""
import contextlib
import json
import os
from pathlib import Path
import queue
import subprocess
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(__file__).resolve().parents[4]
EXE = Path(os.environ.get('ALEPH_STDIO_EXE', ROOT / 'windows/connector-app/src-tauri/binaries/aleph-mcp-stdio.exe'))


@contextlib.contextmanager
def serve(handler):
    server = ThreadingHTTPServer(('127.0.0.1', 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


@contextlib.contextmanager
def proxy(server):
    env = dict(os.environ, AUTOCAD_MCP_URL=f'http://127.0.0.1:{server.server_port}/mcp')
    env.pop('AUTOCAD_MCP_TOKEN', None)
    proc = subprocess.Popen([str(EXE)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, env=env, text=True, encoding='utf-8', bufsize=1)
    assert proc.stdout is not None and proc.stdin is not None and proc.stderr is not None
    lines = queue.Queue()
    def collect():
        assert proc.stdout is not None
        for line in proc.stdout:
            lines.put(json.loads(line))
        lines.put(None)
    reader = threading.Thread(target=collect, daemon=True)
    reader.start()
    def send(message):
        assert proc.stdin is not None
        proc.stdin.write(json.dumps(message) + '\n')
        proc.stdin.flush()
    try:
        yield proc, send, lines
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.wait(timeout=5)
        reader.join(timeout=5)
        for stream in (proc.stdin, proc.stdout, proc.stderr):
            if stream and not stream.closed:
                stream.close()


def reply(handler, status, body=b'', headers=None):
    handler.send_response(status)
    for name, value in (headers or {}).items():
        handler.send_header(name, value)
    handler.send_header('Content-Length', str(len(body)))
    handler.end_headers()
    if body:
        handler.wfile.write(body)


class BidirectionalTests(unittest.TestCase):
    def test_client_responses_are_forwarded_without_fabricating_replies(self):
        seen = queue.Queue()
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                msg = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                seen.put(msg)
                reply(self, 202 if msg['id'] == 'ok' else 500, b'accepted')
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            messages = [{'jsonrpc': '2.0', 'id': 'ok', 'result': {}},
                        {'jsonrpc': '2.0', 'id': 'err', 'error': {'code': -1, 'message': 'no'}}]
            for message in messages:
                send(message)
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=3), 0)
            self.assertCountEqual([seen.get(timeout=2), seen.get(timeout=2)], messages)
            self.assertIsNone(lines.get(timeout=3), 'responses must never generate a JSON-RPC reply')

    def test_expired_session_clears_headers_and_does_not_replay_mutation(self):
        seen = []
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                msg = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                method = msg['method']
                seen.append((method, self.headers.get('Mcp-Session-Id'),
                             self.headers.get('MCP-Protocol-Version'), self.headers.get('Mcp-Param-Region')))
                if method == 'initialize':
                    body = json.dumps({'jsonrpc': '2.0', 'id': msg['id'], 'result': {'protocolVersion': '2025-11-25'}}).encode()
                    reply(self, 200, body, {'Mcp-Session-Id': 'expired'})
                elif method == 'tools/list':
                    result = {'tools': [{'name': 'tool', 'inputSchema': {'type': 'object', 'properties': {
                        'region': {'type': 'string', 'x-mcp-header': 'Region'}}}}]}
                    reply(self, 200, json.dumps({'jsonrpc': '2.0', 'id': msg['id'], 'result': result}).encode())
                elif method == 'mutate':
                    reply(self, 404, b'expired', {'Mcp-Session-Id': 'bogus'})
                else:
                    reply(self, 200, json.dumps({'jsonrpc': '2.0', 'id': msg['id'], 'result': {}}).encode())
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            messages = [
                {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize'},
                {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'},
                {'jsonrpc': '2.0', 'id': 3, 'method': 'mutate'},
                {'jsonrpc': '2.0', 'id': 4, 'method': 'ping'},
                {'jsonrpc': '2.0', 'id': 5, 'method': 'tools/call', 'params': {
                    'name': 'tool', 'arguments': {'region': 'secret'},
                    '_meta': {'io.modelcontextprotocol/protocolVersion': '2026-07-28'}}},
            ]
            for message in messages:
                send(message)
                response = lines.get(timeout=3)
                self.assertEqual(response['id'], message['id'])
                if message['id'] == 3:
                    self.assertIn('error', response)
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=3), 0)
            self.assertEqual([x[0] for x in seen], ['initialize', 'tools/list', 'mutate', 'ping', 'tools/call'])
            self.assertEqual(seen[2][1:3], ('expired', '2025-11-25'))
            self.assertEqual(seen[3][1:], (None, None, None))
            self.assertEqual(seen[4][1:], (None, '2026-07-28', None))

    def test_reinitialize_does_not_send_old_session_or_version(self):
        seen = []
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                msg = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                seen.append((self.headers.get('Mcp-Session-Id'), self.headers.get('MCP-Protocol-Version')))
                body = json.dumps({'jsonrpc': '2.0', 'id': msg['id'], 'result': {'protocolVersion': '2025-11-25'}}).encode()
                reply(self, 200, body, {'Mcp-Session-Id': 'session-' + str(msg['id'])})
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            for ident in (1, 2):
                send({'jsonrpc': '2.0', 'id': ident, 'method': 'initialize'})
                self.assertEqual(lines.get(timeout=3)['id'], ident)
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=3), 0)
            self.assertEqual(seen, [(None, None), (None, None)])

    def test_late_old_session_404_does_not_clear_reinitialized_state(self):
        started = threading.Event()
        release = threading.Event()
        seen = queue.Queue()
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                msg = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                method = msg['method']
                seen.put((method, self.headers.get('Mcp-Session-Id'), self.headers.get('MCP-Protocol-Version')))
                if method == 'slow':
                    started.set()
                    release.wait(5)
                    reply(self, 404, b'expired')
                elif method == 'initialize':
                    # Reuse the ID deliberately: generation, not string equality, protects ABA.
                    version = 'v' + str(msg['id'])
                    body = json.dumps({'jsonrpc': '2.0', 'id': msg['id'], 'result': {'protocolVersion': version}}).encode()
                    reply(self, 200, body, {'Mcp-Session-Id': 'same-id'})
                else:
                    reply(self, 200, json.dumps({'jsonrpc': '2.0', 'id': msg['id'], 'result': {}}).encode())
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            try:
                send({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize'})
                self.assertEqual(lines.get(timeout=3)['id'], 1)
                send({'jsonrpc': '2.0', 'id': 2, 'method': 'slow'})
                self.assertTrue(started.wait(3))
                send({'jsonrpc': '2.0', 'id': 3, 'method': 'initialize'})
                self.assertEqual(lines.get(timeout=3)['id'], 3)
                release.set()
                self.assertEqual(lines.get(timeout=3)['id'], 2)
                send({'jsonrpc': '2.0', 'id': 4, 'method': 'ping'})
                self.assertEqual(lines.get(timeout=3)['id'], 4)
                proc.stdin.close()
                self.assertEqual(proc.wait(timeout=3), 0)
                entries = [seen.get(timeout=2) for _ in range(4)]
                self.assertEqual(entries[-1], ('ping', 'same-id', 'v3'))
            finally:
                release.set()

    def test_late_tools_list_cannot_restore_expired_session_or_schema(self):
        started = threading.Event()
        release = threading.Event()
        seen = queue.Queue()
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                msg = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                method = msg['method']
                seen.put((method, self.headers.get('Mcp-Session-Id'), self.headers.get('Mcp-Param-Region')))
                if method == 'initialize':
                    body = json.dumps({'jsonrpc': '2.0', 'id': msg['id'], 'result': {'protocolVersion': 'old'}}).encode()
                    reply(self, 200, body, {'Mcp-Session-Id': 'expired'})
                elif method == 'tools/list':
                    started.set()
                    release.wait(5)
                    result = {'tools': [{'name': 'tool', 'inputSchema': {'type': 'object', 'properties': {
                        'region': {'type': 'string', 'x-mcp-header': 'Region'}}}}]}
                    body = json.dumps({'jsonrpc': '2.0', 'id': msg['id'], 'result': result}).encode()
                    reply(self, 200, body, {'Mcp-Session-Id': 'expired'})
                elif method == 'expire':
                    reply(self, 404)
                else:
                    reply(self, 200, json.dumps({'jsonrpc': '2.0', 'id': msg['id'], 'result': {}}).encode())
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            try:
                send({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize'})
                self.assertEqual(lines.get(timeout=3)['id'], 1)
                send({'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'})
                self.assertTrue(started.wait(3))
                send({'jsonrpc': '2.0', 'id': 3, 'method': 'expire'})
                self.assertEqual(lines.get(timeout=3)['id'], 3)
                release.set()
                self.assertEqual(lines.get(timeout=3)['id'], 2)
                send({'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call', 'params': {
                    'name': 'tool', 'arguments': {'region': 'secret'},
                    '_meta': {'io.modelcontextprotocol/protocolVersion': '2026-07-28'}}})
                self.assertEqual(lines.get(timeout=3)['id'], 4)
                proc.stdin.close()
                self.assertEqual(proc.wait(timeout=3), 0)
                entries = [seen.get(timeout=2) for _ in range(4)]
                self.assertEqual(entries[-1], ('tools/call', None, None))
            finally:
                release.set()

    def test_accepted_server_request_response_does_not_report_error_during_initialize(self):
        answered = threading.Event()
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                msg = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                if msg.get('method') == 'initialize':
                    self.send_response(200)
                    self.send_header('Content-Type', 'text/event-stream')
                    self.send_header('Mcp-Session-Id', 'init')
                    self.end_headers()
                    self.wfile.write(b'data: {"jsonrpc":"2.0","id":99,"method":"sampling/createMessage"}\n\n')
                    self.wfile.flush()
                    if answered.wait(5):
                        self.wfile.write(b'data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n')
                        self.wfile.flush()
                else:
                    reply(self, 202, b'accepted')
                    answered.set()
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            send({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize'})
            self.assertEqual(lines.get(timeout=3)['id'], 99)
            send({'jsonrpc': '2.0', 'id': 99, 'result': {}})
            response = lines.get(timeout=3)
            self.assertEqual(response.get('id'), 1, response)
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=3), 0)
            self.assertIsNone(lines.get(timeout=3))

    def test_initialize_server_request_allows_response_and_orders_later_traffic(self):
        response_arrived = threading.Event()
        initialized_done = threading.Event()
        seen = queue.Queue()
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                msg = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                seen.put((msg, self.headers.get('Mcp-Session-Id')))
                if msg.get('method') == 'initialize':
                    self.send_response(200)
                    self.send_header('Content-Type', 'text/event-stream')
                    self.send_header('Mcp-Session-Id', 'init-session')
                    self.end_headers()
                    self.wfile.write(b'data: {"jsonrpc":"2.0","id":"server-ping","method":"ping"}\n\n')
                    self.wfile.flush()
                    if response_arrived.wait(5):
                        self.wfile.write(b'data: {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-11-25"}}\n\n')
                        self.wfile.flush()
                elif 'method' not in msg:
                    response_arrived.set()
                    reply(self, 204)
                elif msg['method'] == 'notifications/initialized':
                    initialized_done.set()
                    reply(self, 202)
                else:
                    body = json.dumps({'jsonrpc': '2.0', 'id': msg['id'], 'result': initialized_done.is_set()}).encode()
                    reply(self, 200, body)
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server, proxy(server) as (proc, send, lines):
            send({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize'})
            self.assertEqual(lines.get(timeout=3)['id'], 'server-ping')
            send({'jsonrpc': '2.0', 'method': 'notifications/initialized'})
            send({'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'})
            send({'jsonrpc': '2.0', 'id': 'server-ping', 'result': {}})
            self.assertTrue(response_arrived.wait(2), 'stdin blocked while initialize SSE waits for client response')
            self.assertEqual(lines.get(timeout=3)['id'], 1)
            tool_reply = lines.get(timeout=3)
            self.assertEqual(tool_reply['id'], 2)
            self.assertTrue(tool_reply['result'])
            entries = [seen.get(timeout=2) for _ in range(4)]
            self.assertEqual([entry[0].get('method') for entry in entries],
                             ['initialize', None, 'notifications/initialized', 'tools/list'])
            self.assertEqual([entry[1] for entry in entries], [None, 'init-session', 'init-session', 'init-session'])
            proc.stdin.close()
            self.assertEqual(proc.wait(timeout=3), 0)


if __name__ == '__main__':
    unittest.main()
