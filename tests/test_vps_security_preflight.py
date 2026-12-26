"""Exercise read-only release gate with synthetic commands; no network or systemd."""
import os
import pathlib
import subprocess
import tempfile
import unittest

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / 'scripts/preflight-vps-security.sh'


class PreflightTests(unittest.TestCase):
    def run_preflight(self, failure=''):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            bin_dir = root / 'bin'
            bin_dir.mkdir()
            for name, body in {
                'git': 'case "$*" in *status*) [[ "$FAIL" != dirty ]] || echo changed;; *rev-parse*) echo abc123;; *) exit 99;; esac',
                'systemctl': '[[ "$*" == "is-active --quiet "* ]] && [[ "$FAIL" != service ]]',
                'nginx': '[[ "$*" == -t ]] && [[ "$FAIL" != nginx ]]',
                'curl': 'if [[ "$FAIL" == http ]]; then echo 302; else echo 200; fi',
            }.items():
                file = bin_dir / name
                file.write_text('#!/bin/bash\n' + body + '\n')
                file.chmod(0o755)
            env = dict(os.environ, PATH=f'{bin_dir}:{os.environ["PATH"]}', FAIL=failure)
            for name in ('APP_ROOT', 'WEBSITE_ROOT'):
                path = root / name
                python = path / 'backend/.venv/bin/python'
                python.parent.mkdir(parents=True)
                python.touch()
                python.chmod(0o755)
                env[name] = str(path)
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


if __name__ == '__main__':
    unittest.main()
