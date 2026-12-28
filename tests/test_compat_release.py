"""Exercise real directory swaps and rollback entirely in a temporary sandbox."""
import importlib.util
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('compat_release', ROOT / 'scripts/deploy-verified-compat.py')
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class CompatibilityReleaseTests(unittest.TestCase):
    def exercise(self, fail_health=False):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            bundle = root / 'bundle'
            bundle.mkdir()
            nginx = root / 'nginx'
            nginx.mkdir()
            site = nginx / 'site'
            old_site = b'server {\n    listen [::]:443 ssl;\n}\n' * 4
            site.write_bytes(old_site)
            (bundle / 'nginx').mkdir()
            (bundle / 'nginx/ghostel-public.before').write_bytes(old_site)
            (bundle / 'nginx/ghostel-public.after').write_bytes(old_site + b'# verified candidate\n')
            snippets = {n: nginx / n for n in ('ghostel-hsts-map.conf', 'ghostel-security-headers.conf')}
            for n in snippets:
                (bundle / 'nginx' / n).write_text('candidate snippet')
            destinations = {}
            baseline = {'sources': {}, 'configuration_hashes': {str(site): release.sha(site)}}
            for label in ('api', 'website', 'app-web', 'website-web'):
                live = root / 'live' / label
                live.mkdir(parents=True)
                destinations[label] = str(live)
                (bundle / label).mkdir()
                filename = 'server.py' if label in ('api', 'website') else 'index.html'
                (live / filename).write_text('old synthetic ' + label)
                (bundle / label / filename).write_text('new synthetic ' + label)
                if label in ('api', 'website'):
                    baseline['sources'][label] = {filename: release.sha(live / filename)}
                    (live / '.venv').mkdir()
                    (live / '.venv/retained').write_text('existing dependency environment')
            (bundle / 'source-baseline.json').write_text(json.dumps(baseline))
            (bundle / 'manifest.json').write_text('{}')
            backups = root / 'backups'
            backups.mkdir()
            manifest = {'core_revision': 'synthetic-core', 'website_revision': 'synthetic-site'}
            calls = []
            def command(args):
                calls.append(args)
                return 'synthetic backup path'
            args = ['deploy', '--bundle', str(bundle), '--apply']
            with patch.object(release, 'LIVE_SITE', site), patch.object(release, 'DESTINATIONS', destinations), patch.object(release, 'BACKUP_ROOT', backups), patch.object(release, 'CONFIG_PATHS', [str(nginx)]), patch.object(release, 'SNIPPETS', snippets), patch.object(release, 'verify', return_value=manifest), patch.object(release, 'require_protected_bundle'), patch.object(release.os, 'geteuid', return_value=0), patch.object(release.os, 'chown'), patch.object(release.pwd, 'getpwnam', return_value=SimpleNamespace(pw_gid=0)), patch.object(release.socket, 'gethostname', return_value='vps16815'), patch.object(release, 'run', side_effect=command), patch.object(release, 'healthy', side_effect=RuntimeError('synthetic health failure') if fail_health else None), patch('sys.argv', args):
                if fail_health:
                    with self.assertRaisesRegex(RuntimeError, 'synthetic health failure'):
                        release.main()
                else:
                    release.main()
            state = next(backups.iterdir())
            self.assertTrue((state / 'filesystem-before.tar.gz').is_file())
            for label, destination in destinations.items():
                filename = 'server.py' if label in ('api', 'website') else 'index.html'
                expected = ('old' if fail_health else 'new') + ' synthetic ' + label
                self.assertEqual((Path(destination) / filename).read_text(), expected)
                if label in ('api', 'website'):
                    self.assertEqual((Path(destination) / '.venv/retained').read_text(), 'existing dependency environment')
            self.assertFalse(any('mongo' in str(call) for call in calls))
            self.assertTrue(any(call[:2] == ['nginx', '-t'] for call in calls))
            if fail_health:
                self.assertEqual(site.read_bytes(), old_site)
                self.assertFalse(any(p.exists() for p in snippets.values()))
                self.assertIn('rolled-back', (state / 'outcome').read_text())
            else:
                receipt = json.loads((state / 'receipt.json').read_text())
                self.assertFalse(receipt['mongodb_migrated'])
                self.assertFalse(receipt['mls_flags_changed'])
                self.assertIn(b'verified candidate', site.read_bytes())

    def test_failed_health_restores_all_directories_and_nginx(self):
        self.exercise(fail_health=True)

    def test_success_preserves_dependency_environments_and_database_policy(self):
        self.exercise()


if __name__ == '__main__':
    unittest.main()
