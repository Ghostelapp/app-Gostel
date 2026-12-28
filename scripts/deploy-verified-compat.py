#!/usr/bin/env python3
"""Deploy reviewed proxy/website fixes without changing MongoDB or MLS policy.

Default: verify only. --apply is reserved for the owner's approved production
scope: PR #7, website #2 and descriptions. Strict MLS is a separate release.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import pwd
import shutil
import socket
import subprocess
import tarfile
import time
import urllib.request

LIVE_SITE = Path('/etc/nginx/sites-available/ghostel-public')
SERVICES = ['ghostel-api', 'ghostel-website']
DESTINATIONS = {'api': '/opt/ghostel/api', 'website': '/opt/ghostel/website',
                'app-web': '/var/www/ghostel-production-app', 'website-web': '/var/www/ghostel-production-website'}
BACKUP_ROOT = Path('/var/backups/ghostel')
CONFIG_PATHS = ['/etc/nginx', '/etc/ghostel', '/etc/systemd/system']
SNIPPETS = {'ghostel-hsts-map.conf': Path('/etc/nginx/conf.d/ghostel-hsts-map.conf'),
            'ghostel-security-headers.conf': Path('/etc/nginx/snippets/ghostel-security-headers.conf')}


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(args):
    result = subprocess.run(args, capture_output=True)
    if result.returncode:
        raise RuntimeError(f'{args[0]} failed; protected output withheld')
    return result.stdout.decode().strip()


def verify(bundle):
    manifest = json.loads((bundle / 'manifest.json').read_text())
    assert manifest['runtime_policy'] == 'compatibility' and manifest['mls_flags'] == {'MLS_ENABLED': False, 'MLS_REQUIRE_FOR_MESSAGES': False}
    assert manifest['core_revision'] == 'aa6861afc57a6d64ac1f915fa3a95139e3d0186d'
    assert manifest['website_revision'] == 'd41f66ec5ffb9dcac0f055b084ded2d7641819e0'
    required = {'api/server.py', 'website/server.py', 'website/safe_csv.py', 'app-web/index.html',
                'website-web/spa.html', 'website-web/.well-known/security.txt', 'nginx/ghostel-public.before',
                'nginx/ghostel-public.after', 'nginx/ghostel-hsts-map.conf', 'nginx/ghostel-security-headers.conf'}
    assert required <= manifest['files'].keys()
    assert {str(p.relative_to(bundle)) for p in bundle.rglob('*') if p.is_file()} == set(manifest['files']) | {'manifest.json'}
    for name, digest in manifest['files'].items():
        path = bundle / name
        assert not path.is_symlink() and path.resolve().is_relative_to(bundle.resolve()) and sha(path) == digest
    return manifest


def healthy(url):
    for _ in range(45):
        try:
            with urllib.request.urlopen(url, timeout=3) as response:
                if response.status == 200:
                    return
        except Exception:
            time.sleep(1)
    raise RuntimeError('Service health failed')


def require_protected_bundle(bundle):
    for path in [bundle, *bundle.rglob('*')]:
        assert not path.is_symlink() and path.stat().st_uid == 0 and path.stat().st_mode & 0o022 == 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bundle', required=True, type=Path)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    bundle = args.bundle.resolve()
    manifest = verify(bundle)
    if not args.apply:
        print('PASS: compatibility bundle verified; no deployment performed')
        return
    assert os.geteuid() == 0 and socket.gethostname() == 'vps16815'
    require_protected_bundle(bundle)
    baseline = json.loads((bundle / 'source-baseline.json').read_text())
    for label in ('api', 'website'):
        live = Path(DESTINATIONS[label])
        assert {p.name for p in live.glob('*.py')} == set(baseline['sources'][label])
        assert all(sha(live / name) == digest for name, digest in baseline['sources'][label].items())
    for filename, digest in baseline['configuration_hashes'].items():
        assert sha(Path(filename)) == digest, 'Live configuration drift'
    assert LIVE_SITE.read_bytes() == (bundle / 'nginx/ghostel-public.before').read_bytes()
    os.umask(0o077)
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    state = BACKUP_ROOT / ('compat-release-' + stamp)
    state.mkdir(mode=0o700)
    (state / 'approval.json').write_text(json.dumps({
        'owner_approved': True, 'reference': 'User: kontynuuj reszte prac i wrzucamy na produkcje',
        'scope': 'Validated PR7, website PR2 and factual descriptions; no strict MLS migration',
        'manifest_sha256': sha(bundle / 'manifest.json')}))
    with tarfile.open(state / 'filesystem-before.tar.gz', 'w:gz') as archive:
        for location in [*DESTINATIONS.values(), *CONFIG_PATHS]:
            archive.add(location, arcname=location.lstrip('/'))
    (state / 'filesystem-before.sha256').write_text(sha(state / 'filesystem-before.tar.gz') + '\n')
    # Current DB backup is retained separately; rollback never restores over data.
    backup_result = run(['/usr/bin/python3', '/usr/local/lib/ghostel/production-backup.py'])
    (state / 'database-backup-location.txt').write_text(backup_result + '\n')
    suffix = '.before-' + stamp
    prepared = {}
    moved = []
    snippets = SNIPPETS
    original_snippets = {name: path.read_bytes() if path.exists() else None for name, path in snippets.items()}
    for label, destination in DESTINATIONS.items():
        live = Path(destination)
        next_path = live.with_name(live.name + '.next-' + stamp)
        assert not next_path.exists()
        if label in ('api', 'website'):
            shutil.copytree(live, next_path, symlinks=True)
            for old in next_path.glob('*.py'):
                old.unlink()
            group = pwd.getpwnam('ghostel-api' if label == 'api' else 'ghostel-website').pw_gid
            for source in (bundle / label).glob('*.py'):
                target = next_path / source.name
                shutil.copyfile(source, target)
                target.chmod(0o640)
                os.chown(target, 0, group)
        else:
            shutil.copytree(bundle / label, next_path)
            for path in [next_path, *next_path.rglob('*')]:
                path.chmod(0o755 if path.is_dir() else 0o644)
        prepared[label] = next_path
    old_site = LIVE_SITE.read_bytes()
    try:
        maintenance = old_site.replace(b'    listen [::]:443 ssl;\n', b'    listen [::]:443 ssl;\n    return 503; # temporary verified deployment\n')
        assert maintenance.count(b'# temporary verified deployment') == 4
        LIVE_SITE.write_bytes(maintenance)
        run(['nginx', '-t'])
        run(['systemctl', 'reload', 'nginx'])
        run(['systemctl', 'stop', *SERVICES])
        for label, destination in DESTINATIONS.items():
            live = Path(destination)
            previous = live.with_name(live.name + suffix)
            assert not previous.exists()
            live.rename(previous)
            moved.append((live, previous))
            prepared[label].rename(live)
        for name, target in snippets.items():
            shutil.copyfile(bundle / 'nginx' / name, target)
            target.chmod(0o644)
        LIVE_SITE.write_bytes((bundle / 'nginx/ghostel-public.after').read_bytes())
        run(['nginx', '-t'])
        # The running Nginx workers still serve maintenance until local health passes.
        run(['systemctl', 'start', *SERVICES])
        healthy('http://127.0.0.1:8100/api/')
        healthy('http://127.0.0.1:8101/api/')
        run(['systemctl', 'reload', 'nginx'])
        for url in ['https://api.ghostel.app/api/', 'https://panel-api.ghostel.app/api/', 'https://ghostel.app/', 'https://app.ghostel.app/']:
            healthy(url)
    except Exception:
        run(['systemctl', 'stop', *SERVICES])
        for live, previous in reversed(moved):
            if live.exists():
                live.rename(live.with_name(live.name + '.failed-' + stamp))
            previous.rename(live)
        LIVE_SITE.write_bytes(old_site)
        for name, target in snippets.items():
            if original_snippets[name] is None:
                target.unlink(missing_ok=True)
            else:
                target.write_bytes(original_snippets[name])
        run(['nginx', '-t'])
        run(['systemctl', 'start', *SERVICES])
        run(['systemctl', 'reload', 'nginx'])
        (state / 'outcome').write_text('rolled-back; databases untouched\n')
        raise
    receipt = {'status': 'DEPLOYED', 'scope': 'security and descriptions, compatibility policy',
               'core_revision': manifest['core_revision'], 'website_revision': manifest['website_revision'],
               'manifest_sha256': sha(bundle / 'manifest.json'), 'backup': str(state),
               'previous_directories': {str(live): str(previous) for live, previous in moved},
               'mongodb_migrated': False, 'mls_flags_changed': False, 'mobile_binary_published': False}
    (state / 'receipt.json').write_text(json.dumps(receipt, indent=2))
    print(json.dumps(receipt, indent=2))


if __name__ == '__main__':
    if not __debug__:
        raise SystemExit('BLOCK: release guards require Python without optimization')
    main()
