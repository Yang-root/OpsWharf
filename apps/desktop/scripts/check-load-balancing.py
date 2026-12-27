"""No systemd, native proxies, SSH or external network. Exercise the actual fixed helper."""
import hashlib
import importlib.util
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest.mock import Mock, patch
import sys
import unittest

if sys.platform == 'win32':
    sys.modules['fcntl'] = Mock()

module = importlib.util.spec_from_file_location('lb', Path(__file__).resolve().parents[1] / 'src/main/connectors/lb-proxy.py')
lb = importlib.util.module_from_spec(module)
module.loader.exec_module(lb)


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200 if self.path == '/ok' else 503)
        self.end_headers()

    def log_message(self, *args):
        pass


class ProxyTest(unittest.TestCase):
    def test_real_health(self):
        with HTTPServer(('127.0.0.1', 0), Handler) as server:
            port = server.server_port
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                h = dict(intervalSec=0, type='http', path='/ok', timeoutMs=1000)
                spec = dict(healthCheck=h, upstreams=[dict(id='a', address='127.0.0.1', port=port,
                            disabled=False, backup=False)], target=dict(listeners=[dict(port=port, protocol='http')]))
                self.assertTrue(lb.sample(spec, True)['ok'])
                h['path'] = '/fail'
                result = lb.sample(spec, True)
                self.assertFalse(result['ok'])
                self.assertEqual(result['observation']['samples'][0]['errors5xx'], 3)
                h['type'] = 'tcp'
                self.assertTrue(lb.sample(spec, True)['ok'])
            finally:
                server.shutdown()
                thread.join()
        self.assertFalse(lb.sample(spec)['ok'])

    def setUp(self):
        if self._testMethodName == 'test_real_health':
            return
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.base = Path(folder.name)
        self.path = self.base / 'haproxy.cfg'
        self.old = b'global\n    maxconn 1000\n'
        self.path.write_bytes(self.old)
        self.block = '# BEGIN opslb-web\nfrontend demo\n# END opslb-web\n'
        self.req = dict(runId='a'*36, block=self.block, before=hashlib.sha256(self.old).hexdigest(),
                        after=lb.checksum(self.old + b'\n' + self.block.encode()))
        self.entry = dict(port=8000)
        self.sample = Mock(return_value=dict(ok=True))
        self.reload = Mock()
        redirection = lambda p: self.base / 'backups' if p == '/var/lib/opswharf-lb' else Path(p)
        for obj, key, val in [(lb, 'Path', redirection), (lb, 'check_path', Mock()), (lb, 'sample', self.sample),
                              (lb, 'execute', Mock(return_value=True)), (lb, 'free', Mock(return_value=True)),
                              (lb, 'reload_service', self.reload), (lb.time, 'sleep', Mock())]:
            p = patch.object(obj, key, val)
            p.start()
            self.addCleanup(p.stop)

    def run_action(self, action):
        return lb.locked(self.req, {}, action, 'haproxy', 'opslb-web', self.entry, self.path)

    def test_nginx_shadow_include(self):
        config = self.base / 'main'
        path = self.base / 'opslb-web.conf'
        config.write_text('http {\n  include ' + str(self.base) + '/*.conf;\n}\n')
        path.write_text('previous')
        (self.base / 'other.conf').write_text('other')
        def validate(*args):
            candidate = Path(args[-1]).read_text()
            self.assertIn('other.conf', candidate)
            self.assertIn('replacement', candidate)
            self.assertNotIn('opslb-web.conf', candidate)
            return True
        lb.execute.side_effect = validate
        with patch.object(lb, 'Path', lambda path: config if path == '/etc/nginx/nginx.conf' else Path(path)):
            lb.syntax('nginx', path, b'replacement')
        self.assertEqual(path.read_text(), 'previous')

    def test_reload_continuity(self):
        spec = dict(healthCheck={}, target=dict(listeners=[dict(self.entry, protocol='http')]))
        with patch.object(lb, 'probe', side_effect=[(200, 1), (503, 1)]):
            with self.assertRaisesRegex(ValueError, 'health'):
                lb.reload_observed('haproxy', spec, True)

    def test_backup_and_revert(self):
        self.assertEqual(self.run_action('inspect')['after'], self.req['after'])
        self.assertEqual(self.path.read_bytes(), self.old)
        self.assertEqual(self.run_action('apply')['status'], 'succeeded')
        self.assertEqual(self.path.read_bytes(), self.old + b'\n' + self.block.encode())
        self.assertEqual(self.run_action('restoreCheck')['status'], 'ready')
        self.assertEqual(self.run_action('rollback')['status'], 'succeeded')
        self.assertEqual(self.path.read_bytes(), self.old)
        self.assertEqual(self.reload.call_count, 2)

    def test_syntax_and_health_stop_before_write(self):
        lb.execute.side_effect = lambda *args: '-c' not in args
        with self.assertRaisesRegex(ValueError, 'syntax'):
            self.run_action('inspect')
        lb.execute.side_effect = None
        self.sample.return_value = dict(ok=False)
        with self.assertRaisesRegex(ValueError, 'health'):
            self.run_action('apply')
        self.assertEqual(self.path.read_bytes(), self.old)
        self.reload.assert_not_called()

    def test_automatic_recovery(self):
        self.sample.side_effect = [dict(ok=True), dict(ok=False)]
        self.assertEqual(self.run_action('apply')['status'], 'rolled_back')
        self.assertEqual(self.path.read_bytes(), self.old)
        self.assertEqual(self.reload.call_count, 2)

    def test_recovery_failure(self):
        self.reload.side_effect = OSError()
        self.assertEqual(self.run_action('apply')['status'], 'manual_takeover')

    def test_external_edit(self):
        self.run_action('apply')
        self.path.write_bytes(b'external edit')
        with self.assertRaisesRegex(ValueError, 'conflict'):
            self.run_action('rollback')
        self.assertEqual(self.path.read_bytes(), b'external edit')


if __name__ == '__main__':
    unittest.main()
