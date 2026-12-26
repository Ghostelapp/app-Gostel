"""Exercise read-only release gate with synthetic commands; no network or systemd."""
import os
import hashlib
import json
import pathlib
import subprocess
import tempfile
import unittest

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / 'scripts/preflight-vps-security.sh'


class PreflightTests(unittest.TestCase):
    def run_preflight(self, failure='', artifacts=False):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            bin_dir = root / 'bin'
            bin_dir.mkdir()
            for name, body in {
                'git': 'case "$*" in *status*) [[ "$FAIL" != dirty ]] || echo changed;; *rev-parse*) echo abc123;; *) exit 99;; esac',
                'systemctl': '[[ "$*" == "is-active --quiet nginx" || "$*" == "is-active --quiet $EXPECTED_CORE_SERVICE" || "$*" == "is-active --quiet $EXPECTED_WEBSITE_SERVICE" ]] && [[ "$FAIL" != service ]]',
                'nginx': '[[ "$*" == -t ]] && [[ "$FAIL" != nginx ]]',
                'curl': 'if [[ "$FAIL" == http ]]; then echo 302; else echo 200; fi',
            }.items():
                file = bin_dir / name
                file.write_text('#!/bin/bash\n' + body + '\n')
                file.chmod(0o755)
            env = dict(os.environ, PATH=f'{bin_dir}:{os.environ["PATH"]}', FAIL=failure)
            env.update(EXPECTED_CORE_SERVICE='ghostel-app', EXPECTED_WEBSITE_SERVICE='ghostel-web-api')
            for name in ('APP_ROOT', 'WEBSITE_ROOT'):
                path = root / name
                python = path / ('.venv/bin/python' if artifacts else 'backend/.venv/bin/python')
                python.parent.mkdir(parents=True)
                python.touch()
                python.chmod(0o755)
                env[name] = str(path)
                if artifacts:
                    env['CORE_PYTHON' if name == 'APP_ROOT' else 'WEBSITE_PYTHON'] = str(python)
                    source = path / 'server.py'
                    source.write_text('operator-verified source')
                    manifest = root / (name + '.json')
                    manifest.write_text(json.dumps({'revision': 'a' * 40, 'files': {
                        'server.py': hashlib.sha256(source.read_bytes()).hexdigest()}}))
                    env['CORE_MANIFEST' if name == 'APP_ROOT' else 'WEBSITE_MANIFEST'] = str(manifest)
                    if failure == 'artifact_drift' and name == 'APP_ROOT':
                        source.write_text('unexpected change')
                    if failure == 'artifact_missing' and name == 'APP_ROOT':
                        manifest.unlink()
                    if failure == 'artifact_extra_module' and name == 'APP_ROOT':
                        (path / 'unexpected.py').write_text('unlisted source')
            if artifacts:
                env.update(DEPLOYMENT_LAYOUT='artifacts', CORE_SERVICE='ghostel-api',
                           WEBSITE_SERVICE='ghostel-website', EXPECTED_CORE_SERVICE='ghostel-api',
                           EXPECTED_WEBSITE_SERVICE='ghostel-website')
            for name in ('WEB_APP_ROOT', 'WEBSITE_STATIC_ROOT', 'BACKUP_ROOT'):
                path = root / name
                path.mkdir()
                (path / 'index.html').write_text('test')
                env[name] = str(path)
            return subprocess.run(['bash', str(SCRIPT)], env=env, text=True, capture_output=True)

    def test_passes_healthy_host(self):
        result = self.run_preflight()
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn('read-only checks passed', result.stdout)

    def test_blocks_on_dirty_checkout(self):
        result = self.run_preflight('dirty')
        self.assertEqual(result.returncode, 1)
        self.assertIn('BLOCK core checkout clean', result.stdout)

    def test_blocks_on_invalid_nginx_or_inactive_services(self):
        for failure in ('nginx', 'service'):
            with self.subTest(failure=failure):
                self.assertEqual(self.run_preflight(failure).returncode, 1)

    def test_http_redirect_not_health(self):
        result = self.run_preflight('http')
        self.assertEqual(result.returncode, 1)
        self.assertIn('BLOCK https://api.ghostel.app/api/', result.stdout)

    def test_artifact_layout_checks_pinned_sources_without_git(self):
        result = self.run_preflight('dirty', artifacts=True)
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn('PASS core release artifact hashes', result.stdout)
        self.assertNotIn('checkout clean', result.stdout)

    def test_artifact_layout_blocks_drift_or_missing_manifest(self):
        for failure in ('artifact_drift', 'artifact_missing', 'artifact_extra_module'):
            with self.subTest(failure=failure):
                result = self.run_preflight(failure, artifacts=True)
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn('BLOCK core release artifact hashes', result.stdout)


if __name__ == '__main__':
    unittest.main()
