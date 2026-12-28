#!/usr/bin/env python3
"""Root-only staging restore verification. Never write to production databases.

Run with the VPS staging venv; pass the extracted candidate root as argument.
Only fixed, isolated namespaces on port 28795 can be changed. Reports contain
counts and checksums, never document values, database URLs or credentials.
"""
import asyncio
import argparse
import gzip
import hashlib
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import time

# Restoring against a sealed release must not alter its exact file inventory.
sys.dont_write_bytecode = True

from bson import BSON, decode_all
from dotenv import dotenv_values
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import MongoClient


def fingerprint(collection, ignore_new_wire_digest=False):
    value = hashlib.sha256()
    count = 0
    projection = {'wire_digest': 0} if ignore_new_wire_digest else None
    for row in collection.find({}, projection).sort('_id', 1):
        value.update(BSON.encode(row))
        count += 1
    return {'documents': count, 'sha256': value.hexdigest()}


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('candidate', type=Path)
    parser.add_argument('--backup', type=Path, default=Path('/var/backups/ghostel/20261227T021826.524660Z'))
    parser.add_argument('--namespace-prefix', default='ghostel_verify_20261227_')
    args = parser.parse_args()
    candidate = args.candidate.resolve()
    backend_source = candidate / ('backend' if (candidate / 'backend').is_dir() else 'api')
    tool_source = candidate / ('scripts' if (candidate / 'scripts').is_dir() else 'tools')
    source = Path('/var/backups/ghostel/security-dry-run-20261226T204849Z')
    backup = args.backup.resolve()
    assert backup.is_relative_to('/var/backups/ghostel')
    assert re.fullmatch(r'ghostel_verify_[a-z0-9_]{1,48}_', args.namespace_prefix)
    settings = dotenv_values(source / 'mongo.env')
    uri = ('mongodb://stage_operator:' + settings['MONGO_INITDB_ROOT_PASSWORD']
           + '@127.0.0.1:28795/?authSource=admin&replicaSet=ghostel_security_stage')
    client = MongoClient(uri, serverSelectionTimeoutMS=5000)
    assert client.admin.command('hello')['setName'] == 'ghostel_security_stage'
    report = {'production_database_modified': False, 'port': 28795,
              'old_restore': {}, 'latest_archive_restore': {}}
    # Independently recheck previous BSON restore, without altering that copy.
    for label, original in [('api', 'ghostel_prod'), ('website', 'ghostel_web_prod')]:
        restored = client['ghostel_restore_' + label]
        total = collections = 0
        for path in sorted((source / ('mongo-' + original)).glob('*.bson.gz')):
            name = path.name[:-8]
            with gzip.open(path, 'rb') as stream:
                rows = decode_all(stream.read())
            expected = {'documents': len(rows), 'sha256': hashlib.sha256(
                b''.join(BSON.encode(row) for row in rows)).hexdigest()}
            assert fingerprint(restored[name]) == expected, 'Original restore differs'
            total += len(rows)
            collections += 1
        assert collections > 0
        report['old_restore'][label] = {'collections': collections, 'documents': total,
                                        'bson_checksums_match': True}
    # Verify all bytes of the latest scheduled backup before restoring it.
    if (backup / 'SHA256SUMS').exists():
        hashes = dict((line.split('  ', 1)[1], line.split('  ', 1)[0])
                      for line in (backup / 'SHA256SUMS').read_text().splitlines())
    else:
        hashes = json.loads((backup / 'database-sha256.json').read_text())
    for filename, digest in hashes.items():
        assert '/' not in filename and filename not in ('.', '..')
        assert hashlib.sha256((backup / filename).read_bytes()).hexdigest() == digest
    report['latest_backup_sha256_verified'] = True
    container = 'ghostel-security-mongo-20261226t204849z'
    # Pause TTL only in the isolated container while validating historic bytes.
    ttl = client.admin.command({'getParameter': 1, 'ttlMonitorEnabled': 1})['ttlMonitorEnabled']
    client.admin.command({'setParameter': 1, 'ttlMonitorEnabled': False})
    try:
        for label, original in [('api', 'ghostel_prod'), ('website', 'ghostel_web_prod')]:
            name = args.namespace_prefix + label
            assert name not in client.list_database_names(), 'Verification namespace already exists'
            command = ('exec mongorestore --host=127.0.0.1 --port=28795 --username="$MONGO_INITDB_ROOT_USERNAME" '
                       '--password="$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase=admin '
                       '--archive --gzip --stopOnError --nsInclude="' + original + '.*" '
                       '--nsFrom="' + original + '.*" --nsTo="' + name + '.*"')
            started = time.monotonic()
            with (backup / (original + '.archive.gz')).open('rb') as stream:
                result = subprocess.run(['docker', 'exec', '-i', container, 'sh', '-c', command],
                                        stdin=stream, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            assert result.returncode == 0, 'Archive restore failed (details withheld)'
            database = client[name]
            before = {c: fingerprint(database[c], label == 'api' and c == 'mls_events')
                      for c in database.list_collection_names()}
            assert before, 'Archive produced no collections'
            for collection in before:
                assert database.command('validate', collection)['valid'] is True
            sys.path.insert(0, str(tool_source))
            import importlib.util
            spec = importlib.util.spec_from_file_location('readiness', tool_source / 'check-mls-cutover-readiness.py')
            readiness = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(readiness)
            sys.path.insert(0, str(backend_source))
            from mls_delivery import MLSDelivery, wire_digest
            if label == 'api':
                findings = readiness.inspect_copy(database, wire_digest)
                assert not any(status == 'BLOCK' for status, _ in findings)
                async def noop(*args, **kwargs):
                    pass
                async def migrate():
                    motor = AsyncIOMotorClient(uri)
                    try:
                        await MLSDelivery(motor[name], noop, noop, noop, noop,
                                          enabled=True, require_mls_for_messages=True).startup()
                    finally:
                        motor.close()
                asyncio.run(migrate())
                assert not any(status != 'PASS' for status, _ in readiness.inspect_copy(database, wire_digest))
            for collection, expected in before.items():
                assert fingerprint(database[collection], label == 'api' and collection == 'mls_events') == expected, 'Retained document fields changed'
            with client.start_session() as session:
                session.start_transaction()
                database.verification_transaction.insert_one({'synthetic': True}, session=session)
                session.abort_transaction()
            assert database.verification_transaction.count_documents({}) == 0
            database.drop_collection('verification_transaction')
            # Retain exact TTL metadata, but pause expiry in retained restore copies.
            ttl_indexes = 0
            for collection in database.list_collection_names():
                for index in list(database[collection].list_indexes()):
                    if 'expireAfterSeconds' in index:
                        options = {k: v for k, v in index.items() if k not in ('key', 'v', 'ns', 'background', 'expireAfterSeconds')}
                        database[collection].drop_index(index['name'])
                        database[collection].create_index(list(index['key'].items()), **options)
                        ttl_indexes += 1
            report['latest_archive_restore'][label] = {
                'collections': len(before), 'documents': sum(v['documents'] for v in before.values()),
                'all_collections_valid': True, 'retained_documents_unchanged': True,
                'transaction_abort_verified': True, 'ttl_indexes_paused': ttl_indexes,
                'elapsed_seconds': round(time.monotonic() - started, 3)}
    finally:
        client.admin.command({'setParameter': 1, 'ttlMonitorEnabled': ttl})
        client.close()
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
