#!/usr/bin/env python3
"""Package pinned, locally built artifacts. Does not connect to a server."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tarfile

CORE = '80320aead2fa6e240062f398bac1b02e79c75770'
WEBSITE = '6e7c6739034cb25630cc7023581914127118151b'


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
    shutil.copyfile(root / 'docs/security/RELEASE_RUNBOOK_2026-12-27_PL.md', args.output / 'README.md')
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
    assert sha(args.nginx_baseline) == '8af94cff3caeaa4088bf92ba716a999992ce8b5572fdfd186800c3bb30500d56'
    shutil.copyfile(args.nginx_baseline, nginx / 'ghostel-public.before')
    include = 'include /etc/nginx/snippets/ghostel-security-headers.conf;'
    routes = (args.website / 'deploy/ghostel-static-routes.nginx').read_text()
    old_site = '''    location = /index.html { add_header Cache-Control no-cache always; }
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy strict-origin-when-cross-origin always;
    location / { try_files $uri $uri/ /index.html; }'''
    assert baseline.count(old_site) == 1
    candidate = baseline.replace(old_site, '    add_header Cache-Control no-cache always;\n' + routes)
    old_app = '''    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy strict-origin-when-cross-origin always;
    location = /sw.js { add_header Cache-Control no-cache; try_files $uri =404; }'''
    assert candidate.count(old_app) == 1
    candidate = candidate.replace(old_app, '    server_tokens off;\n    ' + include + '\n'
        + '    location = /sw.js { add_header Cache-Control no-cache; ' + include + ' try_files $uri =404; }\n'
        + '    location /_expo/ { add_header Cache-Control "public, max-age=31536000, immutable"; '
        + include + ' try_files $uri =404; }')
    # Existing TLS, API, WS, TURN and APK/download blocks remain byte-for-byte.
    assert baseline.split('    server_name api.ghostel.app;', 1)[1] == candidate.split('    server_name api.ghostel.app;', 1)[1]
    (nginx / 'ghostel-public.after').write_text(candidate)
    for path in ('ghostel-hsts-map.conf', 'snippets/ghostel-security-headers.conf'):
        shutil.copyfile(root / 'frontend/deploy' / path, nginx / Path(path).name)
    files = {str(p.relative_to(args.output)): sha(p) for p in sorted(args.output.rglob('*')) if p.is_file()}
    manifest = {'core_revision': CORE, 'website_revision': WEBSITE,
                'policy': 'MLS-only', 'api_url': 'https://api.ghostel.app',
                'production_deployment_approved': False, 'files': files}
    (args.output / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    archive_path = args.output.with_suffix('.tar.gz')
    with tarfile.open(archive_path, 'w:gz') as archive:
        archive.add(args.output, arcname=args.output.name)
    archive_path.with_suffix(archive_path.suffix + '.sha256').write_text(sha(archive_path) + '  ' + archive_path.name + '\n')
    print(f'Prepared {len(files)} pinned files: {archive_path}')


if __name__ == '__main__':
    main()
