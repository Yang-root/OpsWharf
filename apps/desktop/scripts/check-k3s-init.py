"""Isolated service creation, readiness and cleanup. No system commands."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

path = Path(__file__).resolve().parents[1] / 'src/main/connectors/k3s-init.py'
spec = importlib.util.spec_from_file_location('k3s_init', path)
init = importlib.util.module_from_spec(spec)
spec.loader.exec_module(init)


class Fixture(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        for name in ['SOURCE', 'UNIT', 'BINARY', 'CONFIG']:
            self.replace(init, name, root / name)
        init.SOURCE.write_bytes(b'fake')
        self.pin = init.digest(init.SOURCE)
        self.run = self.replace(init, 'run')
        self.replace(init.subprocess, 'run', side_effect=AssertionError('unexpected process'))
        self.replace(init.time, 'sleep')

    def replace(self, obj, name, *args, **kwargs):
        change = patch.object(obj, name, *args, **kwargs)
        result = change.start()
        self.addCleanup(change.stop)
        return result

    def test_ready(self):
        self.replace(init, 'ready', return_value=True)
        self.assertEqual(init.install(self.pin), 'ready')
        self.assertEqual(init.UNIT.read_bytes(), init.SERVICE)
        self.assertEqual(init.digest(init.BINARY), self.pin)

    def test_cleanup(self):
        self.replace(init, 'ready', return_value=False)
        self.run.return_value = b'inactive'
        self.assertEqual(init.install(self.pin), 'cleaned')
        self.assertFalse(init.UNIT.exists())
        self.assertFalse(init.BINARY.exists())
        self.assertTrue(init.SOURCE.exists())

    def test_preserve_foreign_service(self):
        init.UNIT.write_bytes(b'other')
        self.assertEqual(init.install(self.pin), 'manual')
        self.assertEqual(init.UNIT.read_bytes(), b'other')
        self.run.assert_not_called()

    def test_readiness(self):
        init.CONFIG.write_bytes(b'fake')
        with patch.object(Path, 'stat') as stat:
            stat.return_value.st_mode = 0o100600
            for status in ('False', 'True'):
                node = {'status': {'conditions': [{'type': 'Ready', 'status': status}]}}
                self.run.return_value = json.dumps({'items': [node]})
                self.assertEqual(init.ready(), status == 'True')
                self.run.return_value = json.dumps({'items': [node, node]})
                self.assertFalse(init.ready())


if __name__ == '__main__':
    unittest.main()
