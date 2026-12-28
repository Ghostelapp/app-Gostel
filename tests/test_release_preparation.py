"""Verify release guards and maintenance routing without production access."""
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('release', ROOT / 'scripts/vps-release.py')
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class ReleasePreparationTests(unittest.TestCase):
    def fixture(self, path):
        names = ['api/server.py', 'api/mls_delivery.py', 'website/server.py', 'website/safe_csv.py',
                 'app-web/index.html', 'website-web/index.html', 'website-web/spa.html',
                 'website-web/.well-known/security.txt', 'source-baseline.json',
                 'nginx/ghostel-public.before', 'nginx/ghostel-public.after',
                 'nginx/ghostel-security-headers.conf', 'nginx/ghostel-hsts-map.conf',
                 'downloads/Ghostel-Android-1.4.58-beta.67.apk',
                 'downloads/Ghostel-Android-1.4.58-beta.67.apk.sha256', 'downloads/android-beta.json']
        files = {}
        for name in names:
            target = path / name
            target.parent.mkdir(exist_ok=True, parents=True)
            target.write_text('synthetic')
            files[name] = release.sha(target)
        manifest = dict(core_revision=release.CORE, website_revision=release.WEBSITE,
                        policy='MLS-only', api_url='https://api.ghostel.app', files=files)
        (path / 'manifest.json').write_text(json.dumps(manifest))
        return manifest

    def test_exact_inventory_passes_but_changed_missing_and_extra_files_block(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            self.fixture(root)
            release.verify_bundle(root)
            (root / 'extra.py').write_text('unexpected')
            with self.assertRaises(AssertionError):
                release.verify_bundle(root)
            (root / 'extra.py').unlink()
            (root / 'api/server.py').write_text('modified')
            with self.assertRaises(AssertionError):
                release.verify_bundle(root)
            (root / 'api/server.py').unlink()
            with self.assertRaises(AssertionError):
                release.verify_bundle(root)

    def test_symlinks_and_manifest_traversal_block(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            manifest = self.fixture(root)
            (root / 'api/server.py').unlink()
            (root / 'api/server.py').symlink_to(root / 'website/server.py')
            with self.assertRaises(AssertionError):
                release.verify_bundle(root)
            (root / 'api/server.py').unlink()
            (root / 'api/server.py').write_text('synthetic')
            manifest['files']['../outside'] = hashlib.sha256(b'synthetic').hexdigest()
            (root / 'manifest.json').write_text(json.dumps(manifest))
            with self.assertRaises(AssertionError):
                release.verify_bundle(root)

    def test_unapproved_or_incomplete_evidence_blocks_before_mutation(self):
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            self.fixture(root)
            approval = root / 'approval.json'
            approval.write_text(json.dumps(dict(owner_approved=True, manifest_sha256=release.sha(root / 'manifest.json'),
                                                core_revision=release.CORE, website_revision=release.WEBSITE)))
            args = SimpleNamespace(approval=approval, bundle=root)
            with patch.object(release.os, 'geteuid', return_value=0), patch.object(release.socket, 'gethostname', return_value='vps16815'), patch.object(Path, 'stat', return_value=SimpleNamespace(st_uid=0, st_mode=0o100600)):
                with self.assertRaisesRegex(AssertionError, 'Unresolved release gates'):
                    release.authorize(args)

    def test_default_command_only_prints_plan(self):
        result = subprocess.run([sys.executable, str(ROOT / 'scripts/vps-release.py')], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0)
        self.assertIn('STOP for restore verification', result.stdout)

    def test_replica_compose_preserves_volume_port_and_credentials_file(self):
        original = '''services:
  mongo:
    image: mongo:7
    container_name: ghostel-mongo-preflight
    restart: unless-stopped
    env_file: mongo.env
    ports:
      - "127.0.0.1:27017:27017"
    volumes:
      - ghostel_preflight_mongo_data:/data/db
volumes:
  ghostel_preflight_mongo_data:
    name: ghostel_preflight_mongo_data
'''
        result = release.replica_compose(original)
        self.assertIn('"127.0.0.1:27017:27017"', result)
        self.assertIn('env_file: mongo.env', result)
        self.assertIn('      - ghostel_preflight_mongo_data:/data/db', result)
        self.assertIn('    name: ghostel_preflight_mongo_data', result)
        self.assertIn('mongo@sha256:', result)
        self.assertIn('"ghostel_prod_rs"', result)
        with self.assertRaises(AssertionError):
            release.replica_compose(result)

    def test_maintenance_gates_all_production_tls_vhosts_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as name:
            site = Path(name) / 'site'
            original = 'server {\n    listen [::]:443 ssl;\n    location /downloads/ { }\n}\n' * 4
            site.write_text(original)
            with patch.object(release, 'LIVE_SITE', site), patch.object(release, 'run'):
                release.maintenance()
                once = site.read_text()
                release.maintenance()
            self.assertEqual(site.read_text(), once)
            self.assertEqual(once.count('return 503;'), 4)
            self.assertEqual(once.count('location /downloads/ { }'), 4)

    def download_fixture(self, root):
        source, target = root / 'source', root / 'downloads'
        source.mkdir(); target.mkdir()
        for name in ['Ghostel-Android-1.4.58-beta.67.apk', 'Ghostel-Android-1.4.58-beta.67.apk.sha256', 'android-beta.json']:
            (source / name).write_text('new synthetic ' + name)
        (target / 'android-beta.json').write_text('previous pointer')
        (target / 'Ghostel-Android-1.4.57-beta.65.apk').write_text('previous immutable APK')
        return source, target

    def test_download_publication_preserves_previous_apk_and_commits_new_pointer(self):
        with tempfile.TemporaryDirectory() as name:
            source, target = self.download_fixture(Path(name))
            release.install_downloads(source, target)
            self.assertEqual((target / 'Ghostel-Android-1.4.57-beta.65.apk').read_text(), 'previous immutable APK')
            self.assertEqual((target / 'android-beta.json').read_bytes(), (source / 'android-beta.json').read_bytes())
            self.assertFalse(list(target.glob('*.mls-next-*')))
            # Repeated artifact publication is idempotent and keeps immutable bytes.
            release.install_downloads(source, target)

    def test_immutable_collision_blocks_all_download_changes(self):
        with tempfile.TemporaryDirectory() as name:
            source, target = self.download_fixture(Path(name))
            (target / 'Ghostel-Android-1.4.58-beta.67.apk').write_text('different immutable contents')
            with self.assertRaisesRegex(AssertionError, 'Immutable Android artifact collision'):
                release.install_downloads(source, target)
            self.assertEqual((target / 'android-beta.json').read_text(), 'previous pointer')
            self.assertFalse((target / 'Ghostel-Android-1.4.58-beta.67.apk.sha256').exists())

    def test_unexpected_download_inventory_blocks_before_pointer_changes(self):
        with tempfile.TemporaryDirectory() as name:
            source, target = self.download_fixture(Path(name))
            (source / 'unexpected').write_text('synthetic')
            with self.assertRaisesRegex(AssertionError, 'Unexpected Android download inventory'):
                release.install_downloads(source, target)
            self.assertEqual((target / 'android-beta.json').read_text(), 'previous pointer')

    def test_only_compatible_phase_can_precede_public_distribution(self):
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as name:
            root = Path(name); manifest = self.fixture(root); approval_path = root / 'approval.json'
            def invoke(policy, calls=True):
                manifest['policy'] = policy
                (root / 'manifest.json').write_text(json.dumps(manifest))
                approval = dict(owner_approved=True, manifest_sha256=release.sha(root / 'manifest.json'),
                                core_revision=release.CORE, website_revision=release.WEBSITE,
                                approval_reference='synthetic owner request', evidence_reference='synthetic evidence',
                                **{key: True for key in release.REQUIRED})
                approval['public_strict_clients_available'] = False
                approval['production_push_calls_passed'] = calls
                approval_path.write_text(json.dumps(approval))
                return release.authorize(SimpleNamespace(approval=approval_path, bundle=root))
            with patch.object(release.os, 'geteuid', return_value=0), patch.object(release.socket, 'gethostname', return_value='vps16815'), patch.object(Path, 'stat', return_value=SimpleNamespace(st_uid=0, st_mode=0o100600)):
                self.assertTrue(invoke('MLS-compatible')['owner_approved'])
                with self.assertRaisesRegex(AssertionError, 'Unresolved release gates'):
                    invoke('MLS-only')
                with self.assertRaisesRegex(AssertionError, 'Unresolved release gates'):
                    invoke('MLS-compatible', calls=False)

    def test_existing_replica_is_probed_without_key_rotation_or_restart(self):
        from unittest.mock import MagicMock
        current = MagicMock(); manager = MagicMock(); manager.__enter__.return_value = current
        current.admin.command.return_value = {'setName': 'ghostel_prod_rs', 'isWritablePrimary': True}
        current.__getitem__.return_value.release_probe.count_documents.return_value = 0
        settings = {'MONGO_INITDB_ROOT_USERNAME': 'synthetic', 'MONGO_INITDB_ROOT_PASSWORD': 'synthetic-only',
                    'DB_NAME': 'synthetic', 'MONGO_URL': 'mongodb://127.0.0.1:27017/?replicaSet=ghostel_prod_rs'}
        with patch('pymongo.MongoClient', return_value=manager), patch('dotenv.dotenv_values', return_value=settings), patch.object(release, 'run') as command:
            release.migrate_mongo()
        command.assert_not_called()
        current.__getitem__.return_value.release_probe.insert_one.assert_called_once()
        current.__getitem__.return_value.drop_collection.assert_called_once_with('release_probe')

    def test_unexpected_replica_blocks_without_mutation(self):
        from unittest.mock import MagicMock
        current = MagicMock(); manager = MagicMock(); manager.__enter__.return_value = current
        current.admin.command.return_value = {'setName': 'unexpected', 'isWritablePrimary': True}
        settings = {'MONGO_INITDB_ROOT_USERNAME': 'synthetic', 'MONGO_INITDB_ROOT_PASSWORD': 'synthetic-only'}
        with patch('pymongo.MongoClient', return_value=manager), patch('dotenv.dotenv_values', return_value=settings), patch.object(release, 'run') as command:
            with self.assertRaises(AssertionError):
                release.migrate_mongo()
        command.assert_not_called()
        current.__getitem__.assert_not_called()

    def test_strict_phase_reuses_exact_compatible_android_routes(self):
        spec = importlib.util.spec_from_file_location('packager', ROOT / 'scripts/prepare-release-bundle.py')
        packager = importlib.util.module_from_spec(spec); spec.loader.exec_module(packager)
        baseline = 'server {\n    server_name api.ghostel.app;\n    # unchanged TLS and WS fixture\n    location = /app-release.apk { return 302 https://api.ghostel.app/downloads/Ghostel-Android-1.4.57-beta.65.apk; }\n}\n'
        once = packager.add_android_download_locations(baseline, 'Ghostel-Android-1.4.58-beta.67.apk', 'a' * 64)
        self.assertIn('# unchanged TLS and WS fixture', once)
        self.assertEqual(packager.add_android_download_locations(once, 'Ghostel-Android-1.4.58-beta.67.apk', 'a' * 64), once)
        with self.assertRaisesRegex(AssertionError, 'Existing Android location'):
            packager.add_android_download_locations(once, 'Ghostel-Android-1.4.58-beta.67.apk', 'b' * 64)

    def test_backup_failure_always_unlocks_database_and_does_not_advance(self):
        from types import SimpleNamespace
        from unittest.mock import MagicMock
        with tempfile.TemporaryDirectory() as name:
            state = Path(name)
            client = MagicMock()
            manager = MagicMock()
            manager.__enter__.return_value = client
            def execute(args, **kwargs):
                return SimpleNamespace(returncode=3 if args[0] == 'systemctl' else 1)
            with patch.object(release, 'STATE', state), patch('pymongo.MongoClient', return_value=manager), patch('dotenv.dotenv_values', return_value={'MONGO_INITDB_ROOT_USERNAME':'synthetic', 'MONGO_INITDB_ROOT_PASSWORD':'synthetic-only'}), patch.object(release.subprocess, 'run', side_effect=execute):
                with self.assertRaisesRegex(AssertionError, 'Final database dump failed'):
                    release.final_database_backup()
            self.assertEqual(client.admin.command.call_args_list[0].args[0], {'fsync': 1, 'lock': True})
            self.assertEqual(client.admin.command.call_args_list[-1].args[0], {'fsyncUnlock': 1})
            self.assertFalse((state / 'phase').exists())


if __name__ == '__main__':
    unittest.main()
