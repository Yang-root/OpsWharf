"""Isolated 138 probe checks. No SSH, Docker daemon, system journal or business logs."""
import os
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

probe = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'src/main/connectors/log-diagnostics.py'))
env = probe['probe'].__globals__


class ProbeTests(unittest.TestCase):
    def test_real_tail(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / 'synthetic.log'
            path.write_bytes(b'head' + b'x' * 1500000 + b'\nline1\nline2\nline3\n')
            with path.open('rb') as f:
                data, truncated = probe['read_tail'](f.fileno())
                self.assertEqual(data, b'line1\nline2\nline3\n')
                self.assertTrue(truncated)
            with patch.dict(env, file_tail=lambda _: (data, truncated)):
                result = probe['probe'](dict(source='file', name='/var/log/fake.log', tail=2))
                self.assertEqual(result['lines'], ['line2', 'line3'])
                self.assertTrue(result['truncated'])
            path.write_bytes(b'\0binary\n')
            with path.open('rb') as f, self.assertRaises(ValueError):
                probe['read_tail'](f.fileno())
            path.write_bytes(b'private\n')
            os.link(path, Path(tmp) / 'duplicate.log')
            with path.open('rb') as f, self.assertRaises(ValueError):
                probe['read_tail'](f.fileno())

    def test_reject_unsafe(self):
        for source, name in [('file', '/var/log/../secret.log'), ('file', '/etc/passwd'),
                             ('docker', '--help'), ('unit', 'nginx;id'), ('unit', '-u'), ('ssh', 'a')]:
            with self.assertRaises(ValueError):
                probe['probe'](dict(source=source, name=name, tail=10))

    def test_commands(self):
        calls = []

        def command(args):
            calls.append(args)
            if args[0] == '/usr/bin/systemctl':
                return b'ActiveState=failed\nRestart=always\n', False
            return b'line1\nline2\n', False
        with patch.dict(env, command_tail=command):
            q = dict(source='unit', name='nginx', tail=1, since=1700000000500, until=1700000001000)
            output = probe['probe'](q)
            self.assertEqual(output['config']['ActiveState'], 'failed')
            self.assertEqual(output['lines'], ['line2'])
            self.assertTrue(output['truncated'])
            self.assertEqual(calls[0][-6:], ['-u', 'nginx', '--since', '@1700000000', '--until', '@1700000002'])
            probe['probe'](dict(q, source='docker', name='abc123123123'))
            self.assertEqual(calls[-1][-5:], ['--since', '1700000000', '--until', '1700000002', 'abc123123123'])
            probe['probe'](dict(q, source='kernel', name=''))
            self.assertIn('-k', calls[-1])


if __name__ == '__main__':
    unittest.main()
