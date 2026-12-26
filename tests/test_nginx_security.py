"""Check real Nginx response headers on synthetic local files; no production traffic."""
import http.client
import os
from pathlib import Path
import shutil
import socket
import ssl
import subprocess
import tempfile
import time
import unittest

DEPLOY = Path(__file__).resolve().parents[1] / 'frontend' / 'deploy'
NGINX = shutil.which('nginx')


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


class ConfigTests(unittest.TestCase):
    def test_header_inheritance_and_no_media_or_transport_restrictions(self):
        config = (DEPLOY / 'app.ghostel.app.nginx').read_text()
        include = 'include /etc/nginx/snippets/ghostel-security-headers.conf;'
        self.assertIn(include, config.split('location', 1)[0])
        for name in ('location = /sw.js', 'location /_expo/'):
            block = config.split(name, 1)[1].split('}', 1)[0]
            self.assertIn(include, block)
            self.assertIn('add_header Cache-Control', block)
        headers = (DEPLOY / 'snippets/ghostel-security-headers.conf').read_text()
        policy = next(line for line in headers.splitlines() if line.startswith('add_header Content-Security-Policy '))
        self.assertIn("frame-ancestors 'none'", policy)
        for directive in ('default-src', 'script-src', 'connect-src', 'worker-src', 'media-src'):
            self.assertNotIn(directive, policy)
        self.assertIn('camera=(self), microphone=(self)', headers)
        self.assertNotIn('Cross-Origin-Embedder-Policy', headers)

    def test_hsts_is_conditional_on_https(self):
        config = (DEPLOY / 'ghostel-hsts-map.conf').read_text()
        self.assertIn('map $scheme $ghostel_hsts', config)
        self.assertIn('default "";', config)
        self.assertIn('https "max-age=31536000";', config)
        self.assertIn('Strict-Transport-Security $ghostel_hsts always;',
                      (DEPLOY / 'snippets/ghostel-security-headers.conf').read_text())


class NginxIntegrationTests(unittest.TestCase):
    def test_headers_on_success_error_and_cached_assets(self):
        if not NGINX:
            if os.environ.get('REQUIRE_NGINX') == '1':
                self.fail('Nginx is required for this CI job')
            self.skipTest('nginx not installed')
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            www = root / 'www'
            (www / '_expo').mkdir(parents=True)
            (www / 'index.html').write_text('index')
            (www / 'sw.js').write_text('service worker')
            (www / '_expo' / 'bundle.js').write_text('bundle')
            cert, key = root / 'cert.pem', root / 'key.pem'
            subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                            '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
                            '-keyout', str(key), '-out', str(cert)], check=True, capture_output=True)
            http_port, https_port = free_port(), free_port()
            while https_port == http_port:
                https_port = free_port()
            site = (DEPLOY / 'app.ghostel.app.nginx').read_text().replace('listen 80;',
                f'listen 127.0.0.1:{http_port};\n    listen 127.0.0.1:{https_port} ssl;\n'
                f'    ssl_certificate {cert};\n    ssl_certificate_key {key};')
            site = site.replace('/var/www/ghostel-web-app', str(www)).replace(
                '/etc/nginx/snippets/ghostel-security-headers.conf', str(DEPLOY / 'snippets/ghostel-security-headers.conf'))
            conf = root / 'nginx.conf'
            conf.write_text(f'pid {root}/nginx.pid;\nerror_log stderr;\nevents {{}}\nhttp {{\n'
                            f'access_log off;\nclient_body_temp_path {root}/body;\nproxy_temp_path {root}/proxy;\n'
                            f'fastcgi_temp_path {root}/fastcgi;\nuwsgi_temp_path {root}/uwsgi;\nscgi_temp_path {root}/scgi;\n'
                            + (DEPLOY / 'ghostel-hsts-map.conf').read_text() + '\n' + site + '\n}\n')
            cmd = [NGINX, '-p', name, '-c', str(conf)]
            subprocess.run(cmd + ['-t'], check=True, capture_output=True)
            with (root / 'process.log').open('w+') as log:
                process = subprocess.Popen(cmd + ['-g', 'daemon off;'], stdout=log, stderr=log)
                try:
                    for _ in range(50):
                        try:
                            with socket.create_connection(('127.0.0.1', http_port), timeout=0.1):
                                break
                        except OSError:
                            if process.poll() is not None:
                                self.fail('nginx failed to start')
                            time.sleep(0.1)
                    else:
                        self.fail('nginx did not start')
                    for path, status, cache in [('/', 200, None), ('/sw.js', 200, 'no-cache'),
                                                ('/_expo/bundle.js', 200, 'immutable'), ('/_expo/missing.js', 404, None)]:
                        with self.subTest(path=path):
                            conn = http.client.HTTPSConnection('localhost', https_port, timeout=3,
                                    context=ssl.create_default_context(cafile=str(cert)))
                            try:
                                conn.request('GET', path, headers={'Host': 'app.ghostel.app'})
                                response = conn.getresponse()
                                self.assertEqual(response.status, status)
                                for header in ('Content-Security-Policy', 'X-Frame-Options', 'X-Content-Type-Options',
                                               'Referrer-Policy', 'Permissions-Policy', 'Strict-Transport-Security'):
                                    self.assertIsNotNone(response.getheader(header), header)
                                self.assertEqual(response.getheader('X-Frame-Options'), 'DENY')
                                self.assertEqual(response.getheader('Strict-Transport-Security'), 'max-age=31536000')
                                self.assertEqual(response.getheader('Server'), 'nginx')
                                if cache:
                                    self.assertIn(cache, response.getheader('Cache-Control'))
                                response.read()
                            finally:
                                conn.close()
                    conn = http.client.HTTPConnection('127.0.0.1', http_port, timeout=3)
                    try:
                        conn.request('GET', '/', headers={'Host': 'app.ghostel.app'})
                        response = conn.getresponse()
                        self.assertIsNone(response.getheader('Strict-Transport-Security'))
                        response.read()
                    finally:
                        conn.close()
                finally:
                    process.terminate()
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait()


if __name__ == '__main__':
    unittest.main()
