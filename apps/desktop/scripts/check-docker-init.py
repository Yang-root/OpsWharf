"""Isolated transaction tests. No system commands, real config or network."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

path = Path(__file__).resolve().parents[1] / 'src/main/connectors/docker-init.py'
spec = importlib.util.spec_from_file_location('docker_init', path)
init = importlib.util.module_from_spec(spec)
spec.loader.exec_module(init)


class Fixture(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.config = Path(temp.name) / 'daemon.json'
        self.config.write_bytes(b'{"debug":false}')
        self.options = dict(manager='apt-get', logMaxSizeMB=20, logMaxFiles=3)
        self.before = self.config.read_bytes()
        self.after = json.dumps({'debug': False, 'log-driver': 'json-file',
                                 'log-opts': {'max-size': '20m', 'max-file': '3'}},
                                indent=2, sort_keys=True).encode()
        self.state = dict(active=True, enabled=True, packages=[],
                          before=init.digest(self.before), after=init.digest(self.after))
        self.replace('CONFIG', self.config)
        self.snapshot = init.snapshot
        self.replace('snapshot', lambda opts: (dict(self.state), self.before, self.after))
        self.run_command = self.replace('run')
        self.verify = self.replace('verify')
        self.verify.return_value = dict(engineVersion='27.4.0', composeVersion='2.31.0')
        safety = patch.object(init.subprocess, 'run', side_effect=AssertionError('unexpected process'))
        safety.start()
        self.addCleanup(safety.stop)

    def replace(self, name, *args):
        change = patch.object(init, name, *args)
        result = change.start()
        self.addCleanup(change.stop)
        return result

    def test_snapshot_merge_and_repeat(self):
        self.config.write_text('{"debug":false,"registry-mirrors":["https://existing.test"]}')
        options = dict(self.options, registryMirror='https://mirror.test')
        with patch.object(init, 'Path') as host, patch.object(init.shutil, 'which', return_value='/bin/mock'):
            host.return_value.is_dir.return_value = True
            state, _, after = self.snapshot(options)
            self.assertEqual(state['packages'], [])
            result = json.loads(after)
            self.assertEqual(result['registry-mirrors'], ['https://existing.test', 'https://mirror.test'])
            self.assertEqual(result['log-opts'], {'max-size': '20m', 'max-file': '3'})
            self.assertIs(result['debug'], False)
            self.config.write_bytes(after)
            self.assertEqual(self.snapshot(options)[1:], (after, after))

    def test_apply_and_repeat(self):
        result = init.apply(self.options, self.state)
        self.assertEqual(result['status'], 'succeeded')
        self.assertEqual(self.config.read_bytes(), self.after)
        self.assertEqual((self.config.parent / result['backup']).read_bytes(), self.before)
        self.run_command.assert_any_call('systemctl', 'restart', 'docker', timeout=60)
        self.before = self.after
        self.state['before'] = self.state['after']
        self.run_command.reset_mock()
        self.assertEqual(init.apply(self.options, self.state)['status'], 'succeeded')
        self.run_command.assert_not_called()

    def test_drift(self):
        self.assertEqual(init.apply(self.options, dict(self.state, enabled=False))['status'], 'invalidated')
        self.run_command.assert_not_called()

    def test_rollback_verified(self):
        self.verify.side_effect = [RuntimeError(), None]
        self.assertEqual(init.apply(self.options, self.state)['status'], 'rolled_back')
        self.assertEqual(self.config.read_bytes(), self.before)
        self.assertEqual(self.verify.call_count, 2)

    def test_no_overwrite_external_change(self):
        def changed():
            self.config.write_bytes(b'{}')
            raise RuntimeError()
        self.verify.side_effect = changed
        self.assertEqual(init.apply(self.options, self.state)['status'], 'manual_takeover')
        self.assertEqual(self.config.read_bytes(), b'{}')

    def test_package_changes_need_review(self):
        self.state['packages'] = ['docker-ce']
        for manager in ('apt-get', 'dnf'):
            self.options['manager'] = manager
            self.verify.side_effect = [RuntimeError(), None]
            self.assertEqual(init.apply(self.options, self.state)['status'], 'manual_takeover')
            self.assertEqual(self.config.read_bytes(), self.before)
            self.assertEqual(self.run_command.call_args_list[0].args[0], manager)
            self.run_command.reset_mock()


if __name__ == '__main__':
    unittest.main()
