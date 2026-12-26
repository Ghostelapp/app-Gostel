# ghostel.app Web App

The Expo frontend can also run as an installable browser application at
`https://app.ghostel.app`.

## Build

```bash
cd ~/apps/app-Gostel/frontend
export EXPO_PUBLIC_BACKEND_URL=https://api.ghostel.app
yarn install
yarn web:build
```

The production files are generated in `frontend/dist-web`.

## Deploy

```bash
sudo mkdir -p /var/www/ghostel-web-app
sudo cp -r dist-web/* /var/www/ghostel-web-app/
sudo chown -R www-data:www-data /var/www/ghostel-web-app
sudo nginx -t
sudo systemctl reload nginx
```

Use the example Nginx configuration from `frontend/deploy/app.ghostel.app.nginx`.
Install the shared configuration before enabling the vhost (from `frontend/`):

```bash
sudo install -m 0644 deploy/ghostel-hsts-map.conf /etc/nginx/conf.d/ghostel-hsts-map.conf
sudo install -m 0644 deploy/snippets/ghostel-security-headers.conf /etc/nginx/snippets/ghostel-security-headers.conf
sudo nginx -t
```

The header snippet must also be included in any location with its own
`add_header`. HSTS is sent only over HTTPS, and deliberately does not cover
all subdomains. The CSP baseline prevents framing and object embedding without
restricting scripts, media, WASM, workers or WebSocket. Test actual assets before
adopting an enforced script/connect policy or COEP. Do not apply a global
microphone/camera denial to the messenger.

After DNS starts resolving, enable HTTPS:

```bash
sudo certbot --nginx -d app.ghostel.app
```

## Verify

```bash
curl -I https://app.ghostel.app
curl https://app.ghostel.app/manifest.webmanifest
curl https://api.ghostel.app/api/
```
