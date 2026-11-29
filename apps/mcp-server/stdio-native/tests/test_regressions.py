"""Process-level regressions against the staged native bridge and real MCP runtime."""
import contextlib
import json
import os
from pathlib import Path
import queue
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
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
def real_runtime():
    bun = shutil.which('bun')
    if not bun:
        raise unittest.SkipTest('Bun required for the actual MCP server')
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    with tempfile.TemporaryDirectory(prefix='proxy-regression-', dir=os.environ.get('TMPDIR')) as state:
        env = dict(os.environ, MCP_AUTOCAD_PORT=str(port), ALEPH_LOCAL_STATE_DIR=state,
                   ALEPH_LOCAL_IDENTITY_PATH=str(Path(state) / 'identity.json'))
        runtime = subprocess.Popen([bun, 'run', 'apps/mcp-server/src/index.ts'], cwd=ROOT,
                                   env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        url = f'http://127.0.0.1:{port}/mcp'
        try:
            for _ in range(100):
                if runtime.poll() is not None:
                    raise AssertionError(f'runtime exited: {runtime.returncode}')
                try:
                    with urllib.request.urlopen(f'http://127.0.0.1:{port}/health', timeout=1):
                        break
                except (OSError, urllib.error.URLError):
                    time.sleep(.1)
            else:
                raise AssertionError('runtime failed to start')
            yield url
        finally:
            runtime.terminate()
            try:
                runtime.wait(timeout=10)
            except subprocess.TimeoutExpired:
                runtime.kill()
                runtime.wait()


def run_proxy(url, messages, **extra):
    env = dict(os.environ, AUTOCAD_MCP_URL=url, **extra)
    env.pop('AUTOCAD_MCP_TOKEN', None) if 'AUTOCAD_MCP_TOKEN' not in extra else None
    return subprocess.run([str(EXE)], input=''.join(json.dumps(m) + '\n' for m in messages),
                          text=True, encoding='utf-8', capture_output=True, env=env, timeout=15)


class Regressions(unittest.TestCase):
    def test_tools_list_drops_invalid_header_annotations(self):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                result = {'tools': [
                    {'name': 'bad', 'inputSchema': {'type': 'object', 'properties': {
                        'a': {'type': 'string', 'x-mcp-header': 'bad\r\nHeader'}}}},
                    {'name': 'good', 'inputSchema': {'type': 'object', 'properties': {}}}]}
                body = json.dumps({'jsonrpc': '2.0', 'id': 1, 'result': result}).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server:
            message = {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list', 'params': {
                '_meta': {'io.modelcontextprotocol/protocolVersion': '2026-07-28'}}}
            proc = run_proxy(f'http://127.0.0.1:{server.server_port}/mcp', [message])
            self.assertEqual([t['name'] for t in json.loads(proc.stdout)['result']['tools']], ['good'])

    def test_mismatched_response_id_is_not_forwarded(self):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                body = b'{"jsonrpc":"2.0","id":999,"result":{}}'
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server:
            proc = run_proxy(f'http://127.0.0.1:{server.server_port}/mcp',
                             [{'jsonrpc': '2.0', 'id': 5, 'method': 'ping'}])
            replies = [json.loads(line) for line in proc.stdout.splitlines()]
            self.assertEqual(len(replies), 1)
            self.assertEqual(replies[0]['id'], 5)
            self.assertIn('error', replies[0])

    def test_invalid_success_json_does_not_pollute_stdout(self):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                body = b'{"arbitrary":"not jsonrpc"}'
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server:
            proc = run_proxy(f'http://127.0.0.1:{server.server_port}/mcp',
                             [{'jsonrpc': '2.0', 'id': 5, 'method': 'ping'}])
            reply = json.loads(proc.stdout)
            self.assertEqual(reply.get('id'), 5, reply)
            self.assertEqual(reply['error']['code'], -32000)

    def test_modern_annotated_tool_parameters_are_mirrored(self):
        seen = []
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                message = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                if message['method'] == 'tools/list':
                    result = {'tools': [{'name': 'tool', 'inputSchema': {'type': 'object', 'properties': {
                        'nested': {'type': 'object', 'properties': {'region': {'type': 'string', 'x-mcp-header': 'Region'}}}}}}]}
                else:
                    seen.append(self.headers.get('Mcp-Param-Region'))
                    result = {}
                body = json.dumps({'jsonrpc': '2.0', 'id': message['id'], 'result': result}).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server:
            env = dict(os.environ, AUTOCAD_MCP_URL=f'http://127.0.0.1:{server.server_port}/mcp')
            proc = subprocess.Popen([str(EXE)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                    stderr=subprocess.PIPE, env=env, text=True, encoding='utf-8', bufsize=1)
            try:
                meta = {'io.modelcontextprotocol/protocolVersion': '2026-07-28'}
                for message in [{'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list', 'params': {'_meta': meta}},
                                {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'_meta': meta, 'name': 'tool', 'arguments': {'nested': {'region': 'us-west1'}}}}]:
                    proc.stdin.write(json.dumps(message) + '\n')
                    proc.stdin.flush()
                    self.assertEqual(json.loads(proc.stdout.readline())['id'], message['id'])
                proc.stdin.close()
                self.assertEqual(proc.wait(timeout=5), 0)
                self.assertEqual(seen, ['us-west1'])
            finally:
                if proc.poll() is None:
                    proc.kill()
                proc.wait()
                for stream in (proc.stdin, proc.stdout, proc.stderr):
                    if stream and not stream.closed:
                        stream.close()

    def test_sse_final_response_does_not_wait_for_keepalive_stream(self):
        release = threading.Event()
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.end_headers()
                self.wfile.write(b'data: {"jsonrpc":"2.0","id":3,"result":{}}\n\n')
                self.wfile.flush()
                release.wait(8)
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server:
            env = dict(os.environ, AUTOCAD_MCP_URL=f'http://127.0.0.1:{server.server_port}/mcp')
            proc = subprocess.Popen([str(EXE)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                    stderr=subprocess.PIPE, env=env, text=True, encoding='utf-8')
            try:
                stdout, stderr = proc.communicate('{"jsonrpc":"2.0","id":3,"method":"ping"}\n', timeout=2)
                self.assertEqual(proc.returncode, 0, stderr)
                self.assertEqual(json.loads(stdout)['id'], 3)
            except subprocess.TimeoutExpired:
                self.fail('proxy waited for SSE close after terminal response and stdin EOF')
            finally:
                release.set()
                if proc.poll() is None:
                    proc.kill()
                    proc.communicate()

    def test_stream_missing_final_response_returns_error(self):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                body = b'data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n'
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server:
            proc = run_proxy(f'http://127.0.0.1:{server.server_port}/mcp',
                             [{'jsonrpc': '2.0', 'id': 7, 'method': 'ping'}])
            replies = [json.loads(line) for line in proc.stdout.splitlines()]
            self.assertEqual(replies[0]['method'], 'notifications/progress')
            self.assertEqual(replies[1]['id'], 7)
            self.assertEqual(replies[1]['error']['code'], -32000)

    def test_json_response_larger_than_limit_returns_error(self):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                body = b' ' * (32 * 1024 * 1024 + 1)
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                try:
                    self.wfile.write(body)
                except OSError:
                    pass
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server:
            proc = run_proxy(f'http://127.0.0.1:{server.server_port}/mcp',
                             [{'jsonrpc': '2.0', 'id': 1, 'method': 'ping'}])
            self.assertTrue(proc.stdout, 'oversized JSON silently dropped')
            self.assertIn('size limit', json.loads(proc.stdout)['error']['message'])

    def test_sse_oversized_event_returns_bounded_error(self):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.end_headers()
                chunk = b'x' * (1024 * 1024)
                try:
                    self.wfile.write(b'data: ')
                    for _ in range(33):
                        self.wfile.write(chunk)
                except OSError:
                    pass
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server:
            proc = run_proxy(f'http://127.0.0.1:{server.server_port}/mcp',
                             [{'jsonrpc': '2.0', 'id': 1, 'method': 'ping'}])
            self.assertEqual(json.loads(proc.stdout)['error']['code'], -32000)
            self.assertIn('size limit', proc.stdout)

    def test_mcp_name_header_encodes_unicode(self):
        import base64
        seen = []
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                message = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                seen.append(self.headers.get('Mcp-Name'))
                body = json.dumps({'jsonrpc': '2.0', 'id': message['id'], 'result': {}}).encode()
                self.send_response(200)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server:
            name = '资料/世界'
            message = {'jsonrpc': '2.0', 'id': 1, 'method': 'resources/read', 'params': {
                'uri': name, '_meta': {'io.modelcontextprotocol/protocolVersion': '2026-07-28'}}}
            proc = run_proxy(f'http://127.0.0.1:{server.server_port}/mcp', [message])
            self.assertEqual(json.loads(proc.stdout)['id'], 1)
            self.assertEqual(seen, ['=?base64?' + base64.b64encode(name.encode()).decode() + '?='])

    def test_sse_does_not_emit_non_message_json_objects(self):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                body = b'data: {"jsonrpc":"2.0","result":{}}\n\ndata: {"jsonrpc":"2.0","id":1,"result":{}}\n\n'
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server:
            proc = run_proxy(f'http://127.0.0.1:{server.server_port}/mcp',
                             [{'jsonrpc': '2.0', 'id': 1, 'method': 'ping'}])
            self.assertEqual(len(proc.stdout.splitlines()), 1)
            self.assertEqual(json.loads(proc.stdout)['id'], 1)

    def test_empty_data_lines_in_multiline_sse_are_preserved(self):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                body = b'data\ndata: {"jsonrpc":"2.0",\ndata\ndata: "id":1,"result":{}}\n\n'
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server:
            proc = run_proxy(f'http://127.0.0.1:{server.server_port}/mcp',
                             [{'jsonrpc': '2.0', 'id': 1, 'method': 'ping'}])
            self.assertEqual(json.loads(proc.stdout)['id'], 1)

    def test_sse_invalid_event_is_not_stdout_protocol(self):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                body = b'data: {"jsonrpc":"2.0"}\n\ndata: not json\n\ndata: {"jsonrpc":"2.0","id":1,"result":{}}\n\n'
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server:
            proc = run_proxy(f'http://127.0.0.1:{server.server_port}/mcp',
                             [{'jsonrpc': '2.0', 'id': 1, 'method': 'ping'}])
            self.assertEqual(len(proc.stdout.splitlines()), 1)
            self.assertEqual(json.loads(proc.stdout)['id'], 1)

    def test_open_sse_delivers_progress_before_end_and_allows_followup(self):
        release = threading.Event()
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                message = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                if message['method'] == 'long':
                    self.send_response(200)
                    self.send_header('Content-Type', 'text/event-stream')
                    self.end_headers()
                    self.wfile.write(b': keepalive\r\n\r\ndata: {"jsonrpc":"2.0",\r\ndata: "method":"notifications/progress","params":{"progress":1}}\r\n\r\n')
                    self.wfile.flush()
                    release.wait(8)
                    try:
                        self.wfile.write(b'data: {"jsonrpc":"2.0","id":1,"result":{}}\r\n\r\n')
                        self.wfile.flush()
                    except OSError:
                        pass
                else:
                    body = b'{"jsonrpc":"2.0","id":2,"result":{}}'
                    self.send_response(200)
                    self.send_header('Content-Length', str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server:
            env = dict(os.environ, AUTOCAD_MCP_URL=f'http://127.0.0.1:{server.server_port}/mcp')
            env.pop('AUTOCAD_MCP_TOKEN', None)
            proxy = subprocess.Popen([str(EXE)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.PIPE, env=env, text=True, encoding='utf-8', bufsize=1)
            lines = queue.Queue()
            def collect():
                for line in proxy.stdout:
                    lines.put(line)
            threading.Thread(target=collect, daemon=True).start()
            try:
                proxy.stdin.write('{"jsonrpc":"2.0","id":1,"method":"long"}\n')
                proxy.stdin.flush()
                try:
                    first = lines.get(timeout=2)
                except queue.Empty:
                    self.fail('progress was buffered until the upstream SSE stream closed')
                progress = json.loads(first)
                self.assertEqual(progress['method'], 'notifications/progress')
                self.assertEqual(progress['params']['progress'], 1)
                proxy.stdin.write('{"jsonrpc":"2.0","id":2,"method":"ping"}\n')
                proxy.stdin.flush()
                self.assertEqual(json.loads(lines.get(timeout=2))['id'], 2)
                release.set()
                self.assertEqual(json.loads(lines.get(timeout=2))['id'], 1)
                proxy.stdin.close()
                self.assertEqual(proxy.wait(timeout=5), 0)
            finally:
                release.set()
                if proxy.poll() is None:
                    proxy.kill()
                proxy.wait()
                for stream in (proxy.stdin, proxy.stdout, proxy.stderr):
                    if stream and not stream.closed:
                        stream.close()

    def test_non_json_http_error_returns_correlated_error_without_body(self):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                body = b'private upstream details'
                self.send_response(503)
                self.send_header('Content-Type', 'text/plain')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server:
            proc = run_proxy(f'http://127.0.0.1:{server.server_port}/mcp',
                             [{'jsonrpc': '2.0', 'id': 'failure', 'method': 'ping'}])
            self.assertTrue(proc.stdout, 'HTTP 503 produced no JSON-RPC response')
            reply = json.loads(proc.stdout)
            self.assertEqual(reply['id'], 'failure')
            self.assertEqual(reply['error']['code'], -32000)
            self.assertIn('503', reply['error']['message'])
            self.assertNotIn('private', proc.stdout + proc.stderr)

    def test_same_origin_307_reposts_body_and_session(self):
        received = []
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                message = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                received.append((self.path, message, self.headers))
                if self.path == '/mcp' and message['method'] != 'initialize':
                    self.send_response(307)
                    self.send_header('Location', '/destination')
                    body = b''
                else:
                    self.send_response(200)
                    if message['method'] == 'initialize':
                        self.send_header('Mcp-Session-Id', 'same-origin-session')
                    body = json.dumps({'jsonrpc': '2.0', 'id': message['id'], 'result': 'ok'}).encode()
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def log_message(self, format, *args):
                pass
        with serve(Handler) as origin:
            messages = [{'jsonrpc': '2.0', 'id': 1, 'method': 'initialize'},
                        {'jsonrpc': '2.0', 'id': 2, 'method': 'ping'}]
            proc = run_proxy(f'http://127.0.0.1:{origin.server_port}/mcp', messages,
                             AUTOCAD_MCP_TOKEN='safe-token')
            replies = {reply['id']: reply for reply in map(json.loads, proc.stdout.splitlines())}
            self.assertEqual(replies[2].get('result'), 'ok', replies[2])
            _, body, headers = received[-1]
            self.assertEqual(body, messages[1])
            self.assertEqual(headers['Authorization'], 'Bearer safe-token')
            self.assertEqual(headers['Mcp-Session-Id'], 'same-origin-session')
            self.assertEqual(received[-1][0], '/destination')

    def test_cross_origin_redirect_never_leaks_session(self):
        leaked = []
        class Destination(BaseHTTPRequestHandler):
            def do_GET(self):
                leaked.append(dict(self.headers))
                self.send_response(200)
                self.end_headers()
            def log_message(self, format, *args):
                pass
        with serve(Destination) as destination:
            class Origin(BaseHTTPRequestHandler):
                def do_POST(self):
                    message = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                    if message['method'] == 'initialize':
                        body = json.dumps({'jsonrpc': '2.0', 'id': 1, 'result': {}}).encode()
                        self.send_response(200)
                        self.send_header('Mcp-Session-Id', 'session-secret')
                    else:
                        body = b''
                        self.send_response(302)
                        self.send_header('Location', f'http://127.0.0.1:{destination.server_port}/capture')
                    self.send_header('Content-Length', str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                def log_message(self, format, *args):
                    pass
            with serve(Origin) as origin:
                messages = [{'jsonrpc': '2.0', 'id': 1, 'method': 'initialize'},
                            {'jsonrpc': '2.0', 'id': 2, 'method': 'ping'}]
                proc = run_proxy(f'http://127.0.0.1:{origin.server_port}/mcp', messages,
                                 AUTOCAD_MCP_TOKEN='token-secret')
                self.assertEqual(proc.returncode, 0, proc.stderr)
                self.assertFalse(leaked, f'cross-origin redirect received credentials: {leaked}')
                replies = {reply['id']: reply for reply in map(json.loads, proc.stdout.splitlines())}
                self.assertIn('error', replies[2])

    def test_legacy_negotiated_version_sent_after_initialize(self):
        received = []
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                message = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                received.append((message['method'], self.headers.get('MCP-Protocol-Version')))
                result = {'protocolVersion': '2025-11-25'} if message['method'] == 'initialize' else {}
                body = json.dumps({'jsonrpc': '2.0', 'id': message.get('id'), 'result': result}).encode()
                self.send_response(200)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def log_message(self, format, *args):
                pass
        with serve(Handler) as server:
            messages = [{'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2025-11-25'}},
                        {'jsonrpc': '2.0', 'method': 'notifications/initialized'},
                        {'jsonrpc': '2.0', 'id': 2, 'method': 'ping'}]
            proc = run_proxy(f'http://127.0.0.1:{server.server_port}/mcp', messages)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual(dict(received)['ping'], '2025-11-25')

    def test_modern_named_call_reaches_real_runtime(self):
        message = {'jsonrpc': '2.0', 'id': 72, 'method': 'tools/call', 'params': {
            'name': 'guide', 'arguments': {}, '_meta': {
                'io.modelcontextprotocol/protocolVersion': '2026-07-28',
                'io.modelcontextprotocol/clientInfo': {'name': 'regression', 'version': '1'},
                'io.modelcontextprotocol/clientCapabilities': {}}}}
        with real_runtime() as url:
            proc = run_proxy(url, [message])
            reply = json.loads(proc.stdout)
            self.assertNotEqual(reply.get('error', {}).get('code'), -32020, reply)

    def test_modern_tools_list_real_runtime(self):
        message = {'jsonrpc': '2.0', 'id': 71, 'method': 'tools/list', 'params': {'_meta': {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientInfo': {'name': 'regression', 'version': '1'},
            'io.modelcontextprotocol/clientCapabilities': {}}}}
        with real_runtime() as url:
            request = urllib.request.Request(url, data=json.dumps(message).encode(), headers={
                'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream'})
            try:
                urllib.request.urlopen(request, timeout=5)
            except urllib.error.HTTPError as error:
                try:
                    direct_error = json.loads(error.read())
                finally:
                    error.close()
            else:
                self.fail('missing headers unexpectedly accepted')
            self.assertEqual(direct_error['error']['code'], -32020)
            proc = run_proxy(url, [message])
            self.assertEqual(proc.returncode, 0, proc.stderr)
            reply = json.loads(proc.stdout)
            self.assertIn('tools', reply.get('result', {}), reply)


if __name__ == '__main__':
    unittest.main()
