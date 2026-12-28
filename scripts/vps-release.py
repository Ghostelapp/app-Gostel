#!/usr/bin/env python3
"""Prepared VPS release/rollback. Default is a read-only plan, never deployment.

Run with /opt/ghostel/api/.venv/bin/python on vps16815. Mutations require an
operator-owned approval/evidence JSON bound to the exact bundle manifest.
Rollback preserves the current database and leaves public maintenance enabled.
"""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import pwd
import shutil
import socket
import subprocess
import sys
import tarfile
import time

CORE = 'e8249d9c755a0fd8b2dd37d2e1fccef67c971345'
WEBSITE = 'b3e182fc58d7763e2785225b2c44becb2f3ae377'
LIVE_SITE = Path('/etc/nginx/sites-available/ghostel-public')
STATE = Path('/var/backups/ghostel/cutover-20261228')
RELEASE_TAG = '20261228'
SERVICES = ['ghostel-api', 'ghostel-website', 'ghostel-candidate', 'ghostel-web-candidate']
REQUIRED = ['local_tests_passed', 'restored_backup_passed', 'physical_interop_passed',
            'production_push_calls_passed', 'signed_strict_clients_ready',
            'public_strict_clients_available',
            'product_cutover_policy_accepted', 'maintenance_window_accepted']


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(args):
    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if result.returncode:
        raise RuntimeError(f'{args[0]} failed; output withheld to protect credentials')
    return result.stdout.decode().strip()


def verify_bundle(bundle):
    manifest = json.loads((bundle / 'manifest.json').read_text())
    assert manifest['core_revision'] == CORE and manifest['website_revision'] == WEBSITE
    assert manifest['policy'] in {'MLS-only', 'MLS-compatible'} and manifest['api_url'] == 'https://api.ghostel.app'
    required = {'api/server.py', 'api/mls_delivery.py', 'website/server.py', 'website/safe_csv.py',
                'app-web/index.html', 'website-web/index.html', 'website-web/spa.html',
                'website-web/.well-known/security.txt', 'source-baseline.json',
                'nginx/ghostel-public.before', 'nginx/ghostel-public.after',
                'nginx/ghostel-security-headers.conf', 'nginx/ghostel-hsts-map.conf',
                'downloads/Ghostel-Android-1.4.58-beta.67.apk',
                'downloads/Ghostel-Android-1.4.58-beta.67.apk.sha256', 'downloads/android-beta.json'}
    assert required <= manifest['files'].keys()
    for name, digest in manifest['files'].items():
        path = bundle / name
        assert not Path(name).is_absolute() and '..' not in Path(name).parts
        assert path.is_file() and not path.is_symlink() and sha(path) == digest
    assert {str(p.relative_to(bundle)) for p in bundle.rglob('*') if p.is_file()} == set(manifest['files']) | {'manifest.json'}
    return manifest


def authorize(args):
    assert os.geteuid() == 0 and socket.gethostname() == 'vps16815', 'Wrong host or privileges'
    assert args.approval and args.approval.is_file(), 'Owner approval/evidence file required'
    stat = args.approval.stat()
    assert stat.st_uid == 0 and stat.st_mode & 0o077 == 0, 'Approval file must be root-only'
    approval = json.loads(args.approval.read_text())
    assert approval['owner_approved'] is True
    assert approval['manifest_sha256'] == sha(args.bundle / 'manifest.json')
    assert approval['core_revision'] == CORE and approval['website_revision'] == WEBSITE
    policy = json.loads((args.bundle / 'manifest.json').read_text())['policy']
    required = [key for key in REQUIRED if policy == 'MLS-only' or key != 'public_strict_clients_available']
    assert all(approval.get(key) is True for key in required), 'Unresolved release gates'
    assert approval.get('approval_reference') and approval.get('evidence_reference')
    for path in [args.bundle, *args.bundle.rglob('*')]:
        assert not path.is_symlink()
        mode = path.stat()
        assert mode.st_uid == 0 and mode.st_mode & 0o022 == 0, 'Bundle must be root-owned and protected against modification'
    return approval


def maintenance():
    text = LIVE_SITE.read_text()
    marker = '    # GHOSTEL CUTOVER MAINTENANCE\n    return 503;\n'
    if marker not in text:
        # Only production TLS vhosts; preserve ACME HTTP and separate staging.
        text = text.replace('    listen [::]:443 ssl;\n', '    listen [::]:443 ssl;\n' + marker)
        assert text.count(marker) == 4
        LIVE_SITE.write_text(text)
    run(['nginx', '-t'])
    run(['systemctl', 'reload', 'nginx'])


def save_state():
    STATE.mkdir(mode=0o700)
    paths = ['/opt/ghostel/api', '/opt/ghostel/website', '/var/www/ghostel-production-app',
             '/var/www/ghostel-production-website', '/etc/ghostel', '/etc/nginx',
             '/etc/systemd/system', '/home/ubuntu/.ghostel-preflight/compose.yaml',
             '/home/ubuntu/.ghostel-preflight/mongo.env', '/var/www/ghostel-downloads/android-beta.json']
    with tarfile.open(STATE / 'filesystem.tar.gz', 'w:gz') as archive:
        for path in paths:
            archive.add(path, arcname=path.lstrip('/'))
    (STATE / 'filesystem.sha256').write_text(sha(STATE / 'filesystem.tar.gz') + '\n')
    active = [service for service in SERVICES if subprocess.run(
        ['systemctl', 'is-active', '--quiet', service]).returncode == 0]
    (STATE / 'services.json').write_text(json.dumps(active))


def final_database_backup():
    # Called after public traffic is gated and all API writers are stopped.
    from dotenv import dotenv_values
    from pymongo import MongoClient
    for service in SERVICES:
        assert subprocess.run(['systemctl', 'is-active', '--quiet', service]).returncode != 0
    operator = dotenv_values('/home/ubuntu/.ghostel-preflight/mongo.env')
    with MongoClient('127.0.0.1', 27017, username=operator['MONGO_INITDB_ROOT_USERNAME'],
                     password=operator['MONGO_INITDB_ROOT_PASSWORD'], authSource='admin',
                     directConnection=True, serverSelectionTimeoutMS=5000) as client:
        # Freeze TTL and any overlooked writer across ALL dumps, not just HTTP
        # application writes. fsyncUnlock is guaranteed on a dump failure.
        client.admin.command({'fsync': 1, 'lock': True})
        try:
            for database in ['ghostel_prod', 'ghostel_web_prod', None]:
                command = ('exec mongodump --username="$MONGO_INITDB_ROOT_USERNAME" '
                           '--password="$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase=admin '
                           + (f'--db={database} ' if database else '') + '--archive --gzip')
                with (STATE / ((database or 'all-databases') + '.archive.gz')).open('wb') as stream:
                    result = subprocess.run(['docker', 'exec', 'ghostel-mongo-preflight', 'sh', '-c', command],
                                            stdout=stream, stderr=subprocess.PIPE)
                assert result.returncode == 0, 'Final database dump failed'
        finally:
            client.admin.command({'fsyncUnlock': 1})
    (STATE / 'database-sha256.json').write_text(json.dumps({p.name: sha(p) for p in STATE.glob('*.archive.gz')}))
    # Require an independent restoration of THIS quiesced backup before topology
    # or source changes. The first apply intentionally stops here.
    (STATE / 'phase').write_text('awaiting-final-backup-restore')


def replica_compose(original):
    assert 'command:' not in original and 'ghostel_preflight_mongo_data:/data/db' in original
    assert original.count('image: mongo:7') == 1
    assert original.count('    restart: unless-stopped') == 1
    assert original.count('      - ghostel_preflight_mongo_data:/data/db') == 1
    image = 'mongo@sha256:2e7d41a1f44c2298ee549ab9be485f1e09fc80864b39d55b2a738d7bd8651208'
    changed = original.replace('image: mongo:7', 'image: ' + image)
    changed = changed.replace('    restart: unless-stopped',
        '    restart: unless-stopped\n    command: ["mongod", "--replSet", "ghostel_prod_rs", "--keyFile", "/run/ghostel-replica.key", "--bind_ip_all"]')
    return changed.replace('      - ghostel_preflight_mongo_data:/data/db',
        '      - ghostel_preflight_mongo_data:/data/db\n      - /etc/ghostel/mongo-replica.key:/run/ghostel-replica.key:ro')


def migrate_mongo():
    from dotenv import dotenv_values, set_key
    from pymongo import MongoClient
    # The strict phase reuses the already migrated volume. Never rotate its
    # key, re-initiate the replica set or reset its data.
    from urllib.parse import urlsplit, parse_qsl
    operator = dotenv_values('/home/ubuntu/.ghostel-preflight/mongo.env')
    api_settings = dotenv_values('/etc/ghostel/api.env')
    with MongoClient('127.0.0.1', 27017, username=operator['MONGO_INITDB_ROOT_USERNAME'],
                     password=operator['MONGO_INITDB_ROOT_PASSWORD'], authSource='admin',
                     directConnection=True, serverSelectionTimeoutMS=5000) as current:
        hello = current.admin.command('hello')
        if hello.get('setName'):
            assert hello['setName'] == 'ghostel_prod_rs' and hello.get('isWritablePrimary')
            for service in ('api', 'website'):
                settings = dotenv_values('/etc/ghostel/' + service + '.env')
                assert dict(parse_qsl(urlsplit(settings['MONGO_URL']).query)).get('replicaSet') == 'ghostel_prod_rs'
            with current.start_session() as session:
                session.start_transaction()
                current[api_settings['DB_NAME']].release_probe.insert_one({'synthetic': True}, session=session)
                session.abort_transaction()
            assert current[api_settings['DB_NAME']].release_probe.count_documents({}) == 0
            current[api_settings['DB_NAME']].drop_collection('release_probe')
            return
    compose = Path('/home/ubuntu/.ghostel-preflight/compose.yaml')
    changed = replica_compose(compose.read_text())
    key = Path('/etc/ghostel/mongo-replica.key')
    assert not key.exists()
    key.write_text(base64.b64encode(os.urandom(756)).decode())
    os.chmod(key, 0o400)
    os.chown(key, 999, 999)
    image = 'mongo@sha256:2e7d41a1f44c2298ee549ab9be485f1e09fc80864b39d55b2a738d7bd8651208'
    assert run(['docker', 'image', 'inspect', 'mongo:7', '--format', '{{index .RepoDigests 0}}']) == image
    compose.write_text(changed)
    run(['docker', 'compose', '-f', str(compose), 'config', '--quiet'])
    run(['docker', 'compose', '-f', str(compose), 'up', '-d', '--no-deps', 'mongo'])
    env = dotenv_values('/etc/ghostel/api.env')
    operator = dotenv_values('/home/ubuntu/.ghostel-preflight/mongo.env')
    with MongoClient('127.0.0.1', 27017, username=operator['MONGO_INITDB_ROOT_USERNAME'],
                     password=operator['MONGO_INITDB_ROOT_PASSWORD'], authSource='admin',
                     directConnection=True, serverSelectionTimeoutMS=1000) as client:
        for _ in range(90):
            try:
                client.admin.command('ping')
                break
            except Exception:
                time.sleep(1)
        else:
            raise RuntimeError('Replica-set process did not become ready')
        client.admin.command('replSetInitiate', {'_id': 'ghostel_prod_rs',
            'members': [{'_id': 0, 'host': '127.0.0.1:27017'}]})
        for _ in range(90):
            if client.admin.command('hello').get('isWritablePrimary'):
                break
            time.sleep(1)
        else:
            raise RuntimeError('Replica set did not elect a primary')
        with client.start_session() as session:
            session.start_transaction()
            client[env['DB_NAME']].release_probe.insert_one({'synthetic': True}, session=session)
            session.abort_transaction()
        assert client[env['DB_NAME']].release_probe.count_documents({}) == 0
        client[env['DB_NAME']].drop_collection('release_probe')
    from urllib.parse import urlsplit, urlunsplit, parse_qsl, urlencode
    for service in ('api', 'website'):
        path = '/etc/ghostel/' + service + '.env'
        settings = dotenv_values(path)
        url = urlsplit(settings['MONGO_URL'])
        query = dict(parse_qsl(url.query))
        assert query.get('directConnection', 'false').lower() != 'true'
        query['replicaSet'] = 'ghostel_prod_rs'
        set_key(path, 'MONGO_URL', urlunsplit(url._replace(query=urlencode(query))))



def install_downloads(source_dir, downloads):
    expected = {'Ghostel-Android-1.4.58-beta.67.apk',
                'Ghostel-Android-1.4.58-beta.67.apk.sha256', 'android-beta.json'}
    sources = {p.name: p for p in source_dir.iterdir()}
    assert set(sources) == expected, 'Unexpected Android download inventory'
    # Validate all immutable collisions before writing even the mutable pointer.
    for name, source in sources.items():
        target = downloads / name
        assert source.is_file() and not source.is_symlink() and not target.is_symlink()
        assert not target.with_name(name + '.mls-next-20261228').exists()
        if target.exists() and name != 'android-beta.json':
            assert sha(target) == sha(source), 'Immutable Android artifact collision'
    for name in sorted(sources, key=lambda n: (n == 'android-beta.json', n)):
        source, target = sources[name], downloads / name
        if target.exists() and name != 'android-beta.json':
            continue
        temporary = target.with_name(name + '.mls-next-20261228')
        shutil.copyfile(source, temporary)
        os.chmod(temporary, 0o644)
        os.replace(temporary, target)


def install_artifacts(bundle):
    from dotenv import set_key
    for label, destination, identity in [('api', '/opt/ghostel/api', 'ghostel-api'),
                                         ('website', '/opt/ghostel/website', 'ghostel-website')]:
        live = Path(destination)
        next_path = live.with_name(live.name + '.next-' + RELEASE_TAG)
        assert not next_path.exists()
        shutil.copytree(live, next_path, symlinks=True)
        for old in next_path.glob('*.py'):
            old.unlink()
        gid = pwd.getpwnam(identity).pw_gid
        for source in (bundle / label).iterdir():
            target = next_path / source.name
            shutil.copyfile(source, target)
            os.chmod(target, 0o640)
            os.chown(target, 0, gid)
        live.rename(live.with_name(live.name + '.before-' + RELEASE_TAG))
        next_path.rename(live)
    for label, destination in [('app-web', '/var/www/ghostel-production-app'),
                               ('website-web', '/var/www/ghostel-production-website')]:
        live = Path(destination)
        next_path = live.with_name(live.name + '.next-' + RELEASE_TAG)
        shutil.copytree(bundle / label, next_path)
        for path in next_path.rglob('*'):
            path.chmod(0o755 if path.is_dir() else 0o644)
        next_path.chmod(0o755)
        live.rename(live.with_name(live.name + '.before-' + RELEASE_TAG))
        next_path.rename(live)
    install_downloads(bundle / 'downloads', Path('/var/www/ghostel-downloads'))
    set_key('/etc/ghostel/api.env', 'MLS_ENABLED', 'true')
    policy = json.loads((bundle / 'manifest.json').read_text())['policy']
    set_key('/etc/ghostel/api.env', 'MLS_REQUIRE_FOR_MESSAGES', 'true' if policy == 'MLS-only' else 'false')
    shutil.copyfile(bundle / 'nginx/ghostel-hsts-map.conf', '/etc/nginx/conf.d/ghostel-hsts-map.conf')
    shutil.copyfile(bundle / 'nginx/ghostel-security-headers.conf', '/etc/nginx/snippets/ghostel-security-headers.conf')
    shutil.copyfile(bundle / 'nginx/ghostel-public.after', LIVE_SITE)
    maintenance()
    run(['systemctl', 'start', 'ghostel-api', 'ghostel-website'])
    (STATE / 'phase').write_text('deployed-in-maintenance')


def rollback():
    # No mongorestore, no volume replacement and no vault/client reset.
    maintenance()
    run(['systemctl', 'stop', *SERVICES])
    archive_path = STATE / 'filesystem.tar.gz'
    assert sha(archive_path) == (STATE / 'filesystem.sha256').read_text().strip()
    restore = STATE / 'rollback-extracted'
    assert not restore.exists()
    restore.mkdir(mode=0o700)
    with tarfile.open(archive_path) as archive:
        archive.extractall(restore, filter='fully_trusted')
    for destination in ('/opt/ghostel/api', '/opt/ghostel/website', '/var/www/ghostel-production-app', '/var/www/ghostel-production-website'):
        live = Path(destination)
        failed = live.with_name(live.name + '.failed-' + RELEASE_TAG)
        assert not failed.exists()
        live.rename(failed)
        # Rename the extracted tree on the same filesystem to retain restored
        # UID/GID, file modes, symlinks and venv contents exactly.
        (restore / destination.lstrip('/')).rename(live)
    shutil.copy2(restore / 'var/www/ghostel-downloads/android-beta.json', '/var/www/ghostel-downloads/android-beta.json')
    # Preserve the new MongoDB replica set, current URLs and data. Reverting code
    # cannot safely reopen legacy writes after accepting new MLS events.
    shutil.copyfile(restore / 'etc/nginx/sites-available/ghostel-public', LIVE_SITE)
    maintenance()
    (STATE / 'phase').write_text('rolled-back-in-maintenance')
    print('Artifacts restored; database preserved; all API writers remain stopped; maintenance stays enabled.')


def main():
    global STATE, RELEASE_TAG
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', nargs='?', default='plan', choices=['plan', 'verify', 'apply', 'continue', 'rollback'])
    parser.add_argument('--bundle', type=Path)
    parser.add_argument('--approval', type=Path)
    args = parser.parse_args()
    if args.action == 'plan':
        print('Verify gates and owner approval -> snapshot -> maintenance -> stop ALL writers -> final DB dumps -> STOP for restore verification -> continue -> replica set -> strict artifacts -> staged smoke -> separate approved reopen. Rollback preserves DB and maintenance.')
        return
    assert args.bundle
    manifest = verify_bundle(args.bundle)
    RELEASE_TAG = '20261228-' + ('compatible' if manifest['policy'] == 'MLS-compatible' else 'strict')
    STATE = Path('/var/backups/ghostel') / ('cutover-' + RELEASE_TAG)
    if args.action == 'verify':
        print('PASS: bundle identity and complete file inventory verified; deployment not authorized.')
        return
    os.umask(0o077)
    approval = authorize(args)
    if args.action == 'apply':
        assert not STATE.exists(), 'A cutover is already in progress'
        assert sha(LIVE_SITE) == sha(args.bundle / 'nginx/ghostel-public.before'), 'Live Nginx drift'
        baseline = json.loads((args.bundle / 'source-baseline.json').read_text())
        for label in ('api', 'website'):
            live = Path('/opt/ghostel') / label
            assert {p.name for p in live.glob('*.py')} == set(baseline['sources'][label])
            assert all(sha(live / name) == digest for name, digest in baseline['sources'][label].items())
        for name, digest in baseline['configuration_hashes'].items():
            assert sha(Path(name)) == digest, 'Production configuration drift'
        save_state()
        maintenance()
        run(['systemctl', 'stop', *SERVICES])
        final_database_backup()
        print('STOP: final quiesced backup created. Independently restore it and bind its digests in approval before continue.')
    elif args.action == 'continue':
        assert (STATE / 'phase').read_text() == 'awaiting-final-backup-restore'
        assert approval.get('final_quiesced_backup_restored') is True
        assert approval.get('final_database_sha256') == json.loads((STATE / 'database-sha256.json').read_text())
        for service in SERVICES:
            assert subprocess.run(['systemctl', 'is-active', '--quiet', service]).returncode != 0
        migrate_mongo()
        install_artifacts(args.bundle)
        print('STOP: deployed in maintenance. Validate loopback services and synthetic clients before a separate approved reopen.')
    else:
        rollback()


if __name__ == '__main__':
    if not __debug__:
        raise SystemExit('BLOCK: Python optimization disables release guards; run without -O/PYTHONOPTIMIZE.')
    try:
        main()
    except Exception as error:
        # Avoid tracebacks containing environment values. Operator investigates
        # private logs; never auto-resume writes following a partial failure.
        print('BLOCK: ' + type(error).__name__ + '; leave maintenance enabled and inspect the protected release state.', file=sys.stderr)
        raise SystemExit(1)
