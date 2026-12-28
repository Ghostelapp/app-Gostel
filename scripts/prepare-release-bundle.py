#!/usr/bin/env python3
"""Package pinned, locally built artifacts. Does not connect to a server."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tarfile

CORE = '431f9a0c5d3e53c9ce77e14d4d0bb84e00e2faee'
WEBSITE = '5c6292bb856b07f58974694a6ab97c28a0c35a73'


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--website', required=True, type=Path)
    parser.add_argument('--web-build', required=True, type=Path)
    parser.add_argument('--nginx-baseline', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    subprocess.run(['git', 'merge-base', '--is-ancestor', CORE, 'HEAD'], cwd=root, check=True)
    subprocess.run(['git', 'diff', '--quiet', CORE, '--', 'frontend', 'backend', 'crypto'], cwd=root, check=True)
    assert subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=args.website, text=True).strip() == WEBSITE
    assert (args.web_build / 'index.html').is_file()
    assert (args.website / 'frontend/build/spa.html').is_file()
    compiled = b''.join(p.read_bytes() for p in args.web_build.rglob('*.js'))
    assert b'https://api.ghostel.app' in compiled, 'Production API is missing from compiled output'
    assert b'https://staging.ghostel.app' not in compiled, 'Staging API leaked into production output'
    assert not args.output.exists(), 'Refusing to overwrite an existing bundle'
    args.output.mkdir(parents=True)
    shutil.copyfile(root / 'docs/releases/MLS_PRODUCTION_RUNBOOK_2026-12-28_PL.md', args.output / 'README.md')
    shutil.copyfile(root / '.cache/verification/vps-baseline.json', args.output / 'source-baseline.json')
    tools = args.output / 'tools'
    tools.mkdir()
    for name in ('vps-release.py', 'verify-vps-restore.py', 'check-mls-cutover-readiness.py'):
        shutil.copyfile(root / 'scripts' / name, tools / name)
    for label, source, revision in [('api', root, CORE), ('website', args.website, WEBSITE)]:
        target = args.output / label
        target.mkdir()
        # All runtime Python modules, with no dotenv, keys, data or uploads.
        for path in (source / 'backend').glob('*.py'):
            expected = subprocess.check_output(['git', 'show', revision + ':backend/' + path.name], cwd=source)
            assert path.read_bytes() == expected, 'Runtime source differs from pinned commit'
            shutil.copyfile(path, target / path.name)
        shutil.copyfile(source / 'backend/requirements.txt', target / 'requirements.txt')
    shutil.copytree(args.web_build, args.output / 'app-web')
    shutil.copytree(args.website / 'frontend/build', args.output / 'website-web')
    nginx = args.output / 'nginx'
    nginx.mkdir()
    baseline = args.nginx_baseline.read_text()
    production = json.loads((root / '.cache/verification/vps-baseline.json').read_text())
    assert sha(args.nginx_baseline) == production['configuration_hashes']['/etc/nginx/sites-available/ghostel-public']
    # The compatibility deployment already installed and verified these routes.
    # MLS changes the API/client protocol, not the public proxy configuration.
    assert baseline.count('    listen [::]:443 ssl;') == 4
    assert 'GHOSTEL CUTOVER MAINTENANCE' not in baseline
    assert 'include /etc/nginx/snippets/ghostel-security-headers.conf;' in baseline
    assert 'location = /sw.js' in baseline and 'server_name api.ghostel.app;' in baseline
    shutil.copyfile(args.nginx_baseline, nginx / 'ghostel-public.before')
    candidate = baseline
    (nginx / 'ghostel-public.after').write_text(candidate)
    for path in ('ghostel-hsts-map.conf', 'snippets/ghostel-security-headers.conf'):
        shutil.copyfile(root / 'frontend/deploy' / path, nginx / Path(path).name)
    files = {str(p.relative_to(args.output)): sha(p) for p in sorted(args.output.rglob('*')) if p.is_file()}
    manifest = {'core_revision': CORE, 'website_revision': WEBSITE,
                'policy': 'MLS-only', 'api_url': 'https://api.ghostel.app',
                'production_deployment_approved': False, 'tool_revision': subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=root, text=True).strip(), 'files': files}
    (args.output / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    archive_path = args.output.with_suffix('.tar.gz')
    with tarfile.open(archive_path, 'w:gz') as archive:
        archive.add(args.output, arcname=args.output.name)
    archive_path.with_suffix(archive_path.suffix + '.sha256').write_text(sha(archive_path) + '  ' + archive_path.name + '\n')
    print(f'Prepared {len(files)} pinned files: {archive_path}')


if __name__ == '__main__':
    main()
