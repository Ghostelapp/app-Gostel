"""Exercise the complete prepared production vhost on local synthetic upstreams."""
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import socket
import ssl
import subprocess
import tempfile
import threading
import time
import unittest


def port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


class ReleaseNginxTests(unittest.TestCase):
    def test_real_bundle_routes_headers_downloads_and_proxy(self):
        bundle = Path(os.environ['GHOSTEL_RELEASE_BUNDLE']).resolve()
        class Upstream(BaseHTTPRequestHandler):
            def do_GET(self):
                body = json.dumps({'forwarded_for': self.headers.get('X-Forwarded-For'),
                                   'upgrade': self.headers.get('Upgrade')}).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def log_message(self, *args):
                pass
        upstream = ThreadingHTTPServer(('127.0.0.1', 0), Upstream)
        threading.Thread(target=upstream.serve_forever, daemon=True).start()
        process = None
        try:
            with tempfile.TemporaryDirectory(prefix='ghostel-release-nginx-') as name:
                root = Path(name)
                cert, key = root / 'cert.pem', root / 'key.pem'
                subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                                '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
                                '-keyout', str(key), '-out', str(cert)], check=True, capture_output=True)
                site = (bundle / 'nginx/ghostel-public.after').read_text()
                original_api = (bundle / 'nginx/ghostel-public.before').read_text().split('    server_name api.ghostel.app;', 1)[1]
                actual_api = site.split('    server_name api.ghostel.app;', 1)[1]
                # Only the reviewed new immutable APK routes and download pointer
                # may differ; TLS, proxy/WS routing and existing downloads stay exact.
                actual_api = re.sub(r'\n    # GHOSTEL SIGNED ANDROID 67 BEGIN.*?    # GHOSTEL SIGNED ANDROID 67 END\n', '', actual_api, flags=re.S)
                actual_api = actual_api.replace('location = /app-release.apk { return 302 https://api.ghostel.app/downloads/Ghostel-Android-1.4.58-beta.67.apk; }', 'location = /app-release.apk { return 302 https://api.ghostel.app/downloads/Ghostel-Android-1.4.57-beta.65.apk; }')
                original_api = re.sub(r'\n    # GHOSTEL SIGNED ANDROID 67 BEGIN.*?    # GHOSTEL SIGNED ANDROID 67 END\n', '', original_api, flags=re.S)
                original_api = original_api.replace('location = /app-release.apk { return 302 https://api.ghostel.app/downloads/Ghostel-Android-1.4.58-beta.67.apk; }', 'location = /app-release.apk { return 302 https://api.ghostel.app/downloads/Ghostel-Android-1.4.57-beta.65.apk; }')
                self.assertEqual(actual_api, original_api)
                http_port, https = port(), port()
                while https == http_port:
                    https = port()
                site = re.sub(r'^    listen \[::\]:(80|443)( ssl)?;\n', '', site, flags=re.M)
                site = site.replace('listen 80;', f'listen 127.0.0.1:{http_port};').replace('listen 443 ssl;', f'listen 127.0.0.1:{https} ssl;')
                site = site.replace('/etc/letsencrypt/live/ghostel.app/fullchain.pem', str(cert)).replace('/etc/letsencrypt/live/ghostel.app/privkey.pem', str(key))
                site = site.replace('/var/www/ghostel-production-app', str(bundle / 'app-web')).replace('/var/www/ghostel-production-website', str(bundle / 'website-web'))
                site = site.replace('/etc/nginx/snippets/ghostel-security-headers.conf', str(bundle / 'nginx/ghostel-security-headers.conf'))
                site = site.replace('127.0.0.1:8100', f'127.0.0.1:{upstream.server_port}').replace('127.0.0.1:8101', f'127.0.0.1:{upstream.server_port}')
                site = re.sub(r'access_log /var/log/nginx/ghostel-public.access.log ghostel_safe;', 'access_log off;', site)
                downloads = root / 'downloads'
                downloads.mkdir()
                for filename in re.findall(r'alias /var/www/ghostel-downloads/([^;]+);', site):
                    (downloads / filename).write_bytes(b'synthetic-download')
                site = site.replace('/var/www/ghostel-downloads', str(downloads))
                config = root / 'nginx.conf'
                config.write_text(f'pid {root}/nginx.pid;\nerror_log stderr;\nevents {{}}\nhttp {{\naccess_log off;\n'
                    + f'client_body_temp_path {root}/body;\nproxy_temp_path {root}/proxy;\nfastcgi_temp_path {root}/fastcgi;\nuwsgi_temp_path {root}/uwsgi;\nscgi_temp_path {root}/scgi;\n'
                    + "map $http_upgrade $ghostel_connection_upgrade { default upgrade; '' close; }\n"
                    + 'types { text/html html; text/plain txt; application/javascript js; }\n'
                    + (bundle / 'nginx/ghostel-hsts-map.conf').read_text() + '\n' + site + '\n}\n')
                cmd = ['nginx', '-p', str(root), '-c', str(config)]
                subprocess.run(cmd + ['-t'], check=True, capture_output=True)
                process = subprocess.Popen(cmd + ['-g', 'daemon off;'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                for _ in range(50):
                    try:
                        with socket.create_connection(('127.0.0.1', https), timeout=.2):
                            break
                    except OSError:
                        self.assertIsNone(process.poll())
                        time.sleep(.1)
                context = ssl.create_default_context(cafile=str(cert))
                def get(host, path, headers=None, method='GET'):
                    conn = http.client.HTTPSConnection('localhost', https, context=context, timeout=5)
                    try:
                        conn.request(method, path, headers={'Host': host, **(headers or {})})
                        response = conn.getresponse()
                        return response.status, dict((k.lower(), v) for k, v in response.getheaders()), response.read()
                    finally:
                        conn.close()
                for route in ['/', '/contact', '/status', '/updates', '/privacy', '/terms', '/delete-account', '/testers']:
                    status, headers, body = get('ghostel.app', route)
                    self.assertEqual(status, 200, route)
                    self.assertIn(b'data-static-page', body)
                    self.assertEqual(headers['x-frame-options'], 'DENY')
                    self.assertIn('content-security-policy-report-only', headers)
                    self.assertEqual(headers['server'], 'nginx')
                    self.assertEqual(headers['strict-transport-security'], 'max-age=31536000')
                for route in ['/admin/users', '/account', '/reset-password?token=synthetic', '/unknown']:
                    status, _, body = get('ghostel.app', route)
                    self.assertEqual(status, 200)
                    self.assertIn(b'noindex, nofollow', body)
                self.assertEqual(get('ghostel.app', '/.well-known/security.txt')[0], 200)
                self.assertEqual(get('ghostel.app', '/static/js/missing.js')[0], 404)
                self.assertEqual(get('app.ghostel.app', '/_expo/missing.js')[0], 404)
                status, headers, _ = get('app.ghostel.app', '/sw.js')
                self.assertEqual(status, 200)
                self.assertEqual(headers['cache-control'], 'no-cache')
                self.assertIn('content-security-policy', headers)
                for host in ['api.ghostel.app', 'panel-api.ghostel.app']:
                    self.assertEqual(get(host, '/api/internal/auth-version/synthetic')[0], 404)
                    status, _, body = get(host, '/api/', {'X-Forwarded-For': '198.51.100.55'})
                    self.assertEqual(status, 200)
                    self.assertEqual(json.loads(body)['forwarded_for'], '127.0.0.1')
                for filename in re.findall(r'alias /var/www/ghostel-downloads/([^;]+);', original_api):
                    status, _, _ = get('api.ghostel.app', '/downloads/' + filename, method='HEAD')
                    self.assertEqual(status, 200, filename)
                conn = http.client.HTTPConnection('127.0.0.1', http_port, timeout=5)
                try:
                    conn.request('GET', '/', headers={'Host': 'ghostel.app'})
                    response = conn.getresponse()
                    self.assertEqual(response.status, 301)
                    self.assertIsNone(response.getheader('Strict-Transport-Security'))
                    response.read()
                finally:
                    conn.close()
        finally:
            if process:
                process.terminate()
                process.wait(timeout=10)
            upstream.shutdown()
            upstream.server_close()


if __name__ == '__main__':
    unittest.main()
