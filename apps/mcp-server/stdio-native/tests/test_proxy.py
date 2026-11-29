"""End-to-end tests for the built native stdio proxy (Python stdlib only).

Run from repository root after `bun run build:stdio`:
    python -m unittest discover -s apps/mcp-server/stdio-native/tests -v
Set ALEPH_STDIO_EXE to exercise a different executable.
"""
import json
import os
import queue
import shutil
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
import subprocess
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(__file__).resolve().parents[4]
EXE = Path(os.environ.get('ALEPH_STDIO_EXE', ROOT / 'windows/connector-app/src-tauri/binaries/aleph-mcp-stdio.exe'))


class ProxyTests(unittest.TestCase):
    def test_pretty_json_response_remains_single_stdio_message(self):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                body = b'{\n  "jsonrpc":"2.0",\n  "id":1,\n  "result":{}\n}'
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):
                pass

        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            env = dict(os.environ, AUTOCAD_MCP_URL=f'http://127.0.0.1:{server.server_port}/mcp')
            proc = subprocess.run([str(EXE)], input='{"jsonrpc":"2.0","id":1,"method":"ping"}\n',
                                  text=True, encoding='utf-8', capture_output=True, env=env, timeout=15)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            lines = proc.stdout.splitlines()
            self.assertEqual(len(lines), 1)
            self.assertEqual(json.loads(lines[0])['id'], 1)
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_http_error_json_and_empty_response(self):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                message = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                if message['id'] == 1:
                    body = b'{"jsonrpc":"2.0","id":1,"error":{"code":-32600,"message":"invalid"}}'
                    self.send_response(400)
                else:
                    body = b''
                    self.send_response(204)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):
                pass

        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            env = dict(os.environ, AUTOCAD_MCP_URL=f'http://127.0.0.1:{server.server_port}/mcp')
            messages = [{'jsonrpc': '2.0', 'id': i, 'method': 'ping'} for i in (1, 2)]
            proc = subprocess.run([str(EXE)], input=''.join(json.dumps(m) + '\n' for m in messages),
                                  text=True, encoding='utf-8', capture_output=True, env=env, timeout=15)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            replies = [json.loads(line) for line in proc.stdout.splitlines()]
            self.assertEqual(len(replies), 1)
            self.assertEqual(replies[0]['error']['code'], -32600)
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_no_dynamic_visual_cpp_runtime_dependency(self):
        contents = EXE.read_bytes().lower()
        self.assertFalse(any(name in contents for name in (b'vcruntime140', b'msvcp140')),
                         'exe references the Visual C++ redistributable')

    def test_crlf_sse_blocks_are_forwarded_separately(self):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                body = (b'data: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\n'
                        b'data: {"jsonrpc":"2.0","id":1,"result":2}\r\n\r\n')
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):
                pass

        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            env = dict(os.environ, AUTOCAD_MCP_URL=f'http://127.0.0.1:{server.server_port}/mcp')
            proc = subprocess.run([str(EXE)], input='{"jsonrpc":"2.0","id":1,"method":"ping"}\n',
                                  text=True, encoding='utf-8', capture_output=True, env=env, timeout=15)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            messages = [json.loads(line) for line in proc.stdout.splitlines()]
            self.assertEqual(messages[0]['method'], 'notifications/progress')
            self.assertEqual(messages[1]['id'], 1)
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_real_runtime_claude_handshake_and_tools(self):
        import socket
        bun = shutil.which('bun')
        if not bun:
            self.skipTest('Bun required to launch the real local runtime')
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        scratch = os.environ.get('TMPDIR')
        with tempfile.TemporaryDirectory(prefix='aleph-proxy-test-', dir=scratch) as state:
            env = dict(os.environ, MCP_AUTOCAD_PORT=str(port), ALEPH_LOCAL_STATE_DIR=state,
                       ALEPH_LOCAL_IDENTITY_PATH=str(Path(state) / 'identity.json'))
            runtime = subprocess.Popen([bun, 'run', 'apps/mcp-server/src/index.ts'], cwd=ROOT,
                                       env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            proxy = None
            try:
                for _ in range(100):
                    if runtime.poll() is not None:
                        self.fail(f'real runtime exited early: {runtime.returncode}')
                    try:
                        with urllib.request.urlopen(f'http://127.0.0.1:{port}/health', timeout=1) as res:
                            if res.status == 200:
                                break
                    except (OSError, urllib.error.URLError):
                        time.sleep(0.1)
                else:
                    self.fail('real runtime did not become healthy')
                env['AUTOCAD_MCP_URL'] = f'http://127.0.0.1:{port}/mcp'
                env.pop('AUTOCAD_MCP_TOKEN', None)
                proxy = subprocess.Popen([str(EXE)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                         stderr=subprocess.PIPE, env=env, text=True, encoding='utf-8', bufsize=1)
                lines = queue.Queue()
                def read_responses():
                    for line in proxy.stdout:
                        lines.put(line)
                threading.Thread(target=read_responses, daemon=True).start()
                def send(value):
                    proxy.stdin.write(json.dumps(value) + '\n')
                    proxy.stdin.flush()
                def receive():
                    try:
                        return json.loads(lines.get(timeout=15))
                    except queue.Empty:
                        self.fail('proxy did not produce an MCP response')
                send({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {
                    'protocolVersion': '2025-03-26', 'capabilities': {},
                    'clientInfo': {'name': 'claude-desktop-test', 'version': '1.0'}}})
                initialized = receive()
                self.assertEqual(initialized['id'], 1)
                self.assertIn('protocolVersion', initialized['result'])
                send({'jsonrpc': '2.0', 'method': 'notifications/initialized'})
                send({'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'})
                result = receive()
                self.assertEqual(result['id'], 2)
                self.assertTrue(result['result']['tools'])
                send({'jsonrpc': '2.0', 'id': 3, 'method': 'ping'})
                self.assertEqual(receive()['id'], 3)
                proxy.stdin.close()
                self.assertEqual(proxy.wait(timeout=10), 0)
                self.assertEqual(proxy.stderr.read(), '')
            finally:
                if proxy:
                    if proxy.poll() is None:
                        proxy.kill()
                    proxy.wait()
                    for stream in (proxy.stdin, proxy.stdout, proxy.stderr):
                        if stream and not stream.closed:
                            stream.close()
                runtime.terminate()
                try:
                    runtime.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    runtime.kill()
                    runtime.wait()

    def test_malformed_token_header_reports_error_without_crashing(self):
        env = dict(os.environ, AUTOCAD_MCP_URL='http://127.0.0.1:1/mcp', AUTOCAD_MCP_TOKEN='SECRETxyz\nheader')
        request = json.dumps({'jsonrpc': '2.0', 'id': 9, 'method': 'ping'}) + '\n'
        proc = subprocess.run([str(EXE)], input=request, text=True, encoding='utf-8', capture_output=True, env=env, timeout=15)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        reply = json.loads(proc.stdout)
        self.assertEqual(reply['id'], 9)
        self.assertEqual(reply['error']['code'], -32000)
        self.assertNotIn('SECRETxyz', reply['error']['message'])
        self.assertNotIn('SECRETxyz', proc.stderr)

    def test_connection_errors_preserve_id_and_ignore_bad_input(self):
        import socket
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        env = dict(os.environ, AUTOCAD_MCP_URL=f'http://127.0.0.1:{port}/mcp')
        env.pop('AUTOCAD_MCP_TOKEN', None)
        messages = ['not json', '  ', json.dumps({'jsonrpc': '2.0', 'method': 'notify'}),
                    json.dumps({'jsonrpc': '2.0', 'id': 'abc', 'method': 'ping'})]
        proc = subprocess.run([str(EXE)], input='\n'.join(messages) + '\n', text=True, encoding='utf-8',
                              capture_output=True, env=env, timeout=15)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        replies = [json.loads(line) for line in proc.stdout.splitlines()]
        self.assertEqual(len(replies), 1)
        self.assertEqual(replies[0]['id'], 'abc')
        self.assertEqual(replies[0]['error']['code'], -32000)
        self.assertTrue(replies[0]['error']['message'])
        self.assertEqual(proc.stderr, '')

    def test_initialized_notification_precedes_following_request(self):
        initialized = threading.Event()

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                message = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                method = message['method']
                if method == 'notifications/initialized':
                    import time
                    time.sleep(0.3)
                    initialized.set()
                result = initialized.is_set()
                body = json.dumps({'jsonrpc': '2.0', 'id': message.get('id'), 'result': result}).encode()
                self.send_response(200)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):
                pass

        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            env = dict(os.environ, AUTOCAD_MCP_URL=f'http://127.0.0.1:{server.server_port}/mcp')
            messages = [{'jsonrpc': '2.0', 'method': 'notifications/initialized'},
                        {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'}]
            proc = subprocess.run([str(EXE)], input=''.join(json.dumps(m) + '\n' for m in messages),
                                  text=True, encoding='utf-8', capture_output=True, env=env, timeout=15)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertTrue(json.loads(proc.stdout)['result'])
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_initialize_session_bearer_notifications_and_sse(self):
        received = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                message = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                received.append((message, self.headers))
                if message['method'] == 'initialize':
                    body = b'data: {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26"}}\n\n'
                    self.send_response(200)
                    self.send_header('Mcp-Session-Id', 'session-123')
                    self.send_header('Content-Type', 'text/event-stream')
                elif 'id' not in message:
                    body = b'{"should":"not be printed"}'
                    self.send_response(202)
                else:
                    body = json.dumps({'jsonrpc': '2.0', 'id': message['id'], 'result': {}}).encode()
                    self.send_response(200)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):
                pass

        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            env = dict(os.environ, AUTOCAD_MCP_URL=f'http://127.0.0.1:{server.server_port}/mcp',
                       AUTOCAD_MCP_TOKEN='  test-token  ')
            messages = [{'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
                        {'jsonrpc': '2.0', 'method': 'notifications/initialized'},
                        {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'}]
            proc = subprocess.run([str(EXE)], input=''.join(json.dumps(m) + '\n' for m in messages),
                                  text=True, encoding='utf-8', capture_output=True, env=env, timeout=15)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            replies = {v['id']: v for v in map(json.loads, proc.stdout.splitlines())}
            self.assertEqual(set(replies), {1, 2})
            self.assertEqual(replies[1]['result']['protocolVersion'], '2025-03-26')
            self.assertEqual(len(received), 3)
            for message, headers in received:
                self.assertEqual(headers['Authorization'], 'Bearer test-token')
                self.assertEqual(headers.get('Mcp-Session-Id'), None if message['method'] == 'initialize' else 'session-123')
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_concurrent_requests_do_not_block_each_other(self):
        fast_arrived = threading.Event()

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                request = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                if request['method'] == 'slow':
                    result = fast_arrived.wait(3)
                else:
                    fast_arrived.set()
                    result = True
                body = json.dumps({'jsonrpc': '2.0', 'id': request['id'], 'result': result}).encode()
                self.send_response(200)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):
                pass

        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            env = dict(os.environ, AUTOCAD_MCP_URL=f'http://127.0.0.1:{server.server_port}/mcp')
            messages = [{'jsonrpc': '2.0', 'id': 1, 'method': 'slow'},
                        {'jsonrpc': '2.0', 'id': 2, 'method': 'fast'}]
            proc = subprocess.run([str(EXE)], input=''.join(json.dumps(m) + '\n' for m in messages),
                                  text=True, encoding='utf-8', capture_output=True, env=env, timeout=15)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            replies = {v['id']: v['result'] for v in map(json.loads, proc.stdout.splitlines())}
            self.assertEqual(replies, {1: True, 2: True})
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_forwards_json_request_and_response(self):
        self.assertTrue(EXE.is_file(), f'native proxy executable not built: {EXE}')
        observed = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = self.rfile.read(int(self.headers['Content-Length']))
                observed.append((self.path, self.headers, json.loads(body)))
                response = json.dumps({'jsonrpc': '2.0', 'id': 1, 'result': {'ok': True}}).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(response)))
                self.end_headers()
                self.wfile.write(response)

            def log_message(self, format, *args):
                pass

        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            env = dict(os.environ, AUTOCAD_MCP_URL=f'http://127.0.0.1:{server.server_port}/mcp')
            env.pop('AUTOCAD_MCP_TOKEN', None)
            request = {'jsonrpc': '2.0', 'id': 1, 'method': 'ping'}
            proc = subprocess.run([str(EXE)], input=json.dumps(request) + '\n', text=True, encoding='utf-8',
                                  capture_output=True, env=env, timeout=15)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual(json.loads(proc.stdout), {'jsonrpc': '2.0', 'id': 1, 'result': {'ok': True}})
            self.assertEqual(observed[0][0], '/mcp')
            self.assertEqual(observed[0][2], request)
            self.assertEqual(observed[0][1]['Accept'], 'application/json, text/event-stream')
        finally:
            server.shutdown()
            server.server_close()
            thread.join()


if __name__ == '__main__':
    unittest.main()
