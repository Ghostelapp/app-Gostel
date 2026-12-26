# FlawPilot — weryfikacja app-Gostel (2026-12-26)

Zakres: `Ghostelapp/app-Gostel`, baza `a2e372f5d5a6dbc9680408451cc35c4af3d9cdd0`,
raport [ZZD2FQ](https://flawpilot.com/report/ZZD2FQ), URL `https://ghostel.app/#download`.
36 kontroli, 25 wpisów (1 critical, 5 high, 11 medium, 8 low), trzy powtórzenia
(Referrer-Policy, CAA, HTTP/2). Wyniki: security 77.07, performance 89.33,
infrastructure 86.83, SEO 83.50. To zewnętrzny szybki skan, nie pentest aplikacji.

## Porównanie wyników z kodem i konfiguracją

| Ustalenie | Weryfikacja | Decyzja |
|---|---|---|
| Open relay OVH | Tylko obserwacja skanera; serwer zewnętrznego dostawcy. Akceptacja SMTP nie potwierdza dostarczenia. | Eskalacja do OVH; bez aktywnego testu przekazywania poczty i bez zmian MX. |
| X-Frame-Options, HSTS, Referrer-Policy, nosniff | API już dodaje je w `backend/server.py`; konfiguracja statyczna `frontend/deploy/app.ghostel.app.nginx` i przykład landing page nie dodawały ich. | Wspólny snippet dla serwerów statycznych z `always`, także w lokalizacjach z własnym Cache-Control. HSTS wyłącznie HTTPS, bez includeSubDomains dla nowych statycznych vhostów. |
| CSP | Brak w statycznym przykładzie. Aplikacja web używa generowanego JS, workera blob i WASM MLS (`RuntimeHost.web.tsx`). | Minimalna egzekwowana polityka frame-ancestors/base-uri/object-src; pełna ochrona skryptów wymaga osobnego testu i fazy Report-Only. |
| Permissions-Policy | Brak w konfiguracji statycznej. | Kamera i mikrofon dostępne dla własnego origin, nie dla obcych ramek; geolokalizacja i płatności wyłączone. |
| COEP | Brak nie dowodzi podatności; może zaburzyć zasoby zewnętrzne. | Nie włączać globalnie bez konkretnego wymagania i testów izolacji. |
| Rate limiting | `enforce_rate_limit` stosuje atomowe liczniki Mongo, zwraca 429 i Retry-After; obejmuje logowanie, rejestrację, reset hasła, sygnalizację i inne operacje. Poprzedni `client_ip` odczytywał surowy XFF, gdy ASGI zgłaszało loopback, co mogło rozdzielać limity w takiej konfiguracji. | Usunięto drugie rozpoznawanie nagłówka; Uvicorn ufa tylko wskazanemu proxy. Przykład bezpośredniego Nginx nadpisuje XFF. Nie zmieniono limitów i kwot połączeń. |
| WAF i CDN | Brak wykrycia nie stanowi dowodu braku usługi. | Zweryfikować konfigurację hostingu; nie przełączać DNS ani cache API/WS bez osobnego planu. |
| MTA-STS | Brak w skanie DNS, dostawca poczty poza repo. | Uzyskać listę MX i potwierdzić TLS, najpierw `mode: testing`, potem `enforce`; publikacja TXT i HTTPS policy. |
| DKIM | Typowe selektory nie znalezione; nie dowodzi braku podpisu. | Sprawdzić podpisy wiadomości i rzeczywisty selektor dostawcy. |
| DMARC p=none | Ustalenie skanera, poza repo. | Zweryfikować SPF/DKIM alignment wszystkich nadawców, raporty DMARC; etapowo quarantine/reject. |
| CAA (x2) | Ustalenie skanera, poza repo. | Sprawdzić CA faktycznie wystawiające certyfikaty dla domeny i subdomen; wtedy dodać odpowiednie CAA. |
| HTTP/2 (x2) | Przykład znany w repo jest bootstrapem HTTP; wynik live dotyczy TLS na VPS. | Na Nginx 1.24 po inspekcji vhostów TLS rozważyć `listen 443 ssl http2;`. Zachować `proxy_http_version 1.1` oraz Upgrade/Connection na upstream WS. |
| Ujawnienie wersji Nginx | Potwierdzony wynik skanera; brak `server_tokens off` w przykładzie. | Wyłączono wersję w przykładach vhostów. Nadal wymagane aktualizacje systemu. |
| IPv6 | Ustalenie DNS; brak nie stanowi luki. | AAAA dopiero po konfiguracji routingu, firewall i nasłuchu IPv6. |
| SSR, wymiary obrazów, JSON-LD | Główna strona jest budowana w osobnym repo `GhostelAPPweb` (zob. `scripts/deploy-vps-release.sh`). | Prerendering/SSR, wymiary i SoftwareApplication JSON-LD w osobnym PR tamtego repo. |
| security.txt | Brak pliku w repo; kanoniczny adres dotyczy osobnej strony. | Właściciel potwierdza monitorowany adres kontaktowy; opublikować `/.well-known/security.txt` z Contact, Expires (do roku), Canonical i `text/plain` z dokładnej lokalizacji, nie SPA fallback. |

## Wdrożenie dopiero po akceptacji

PR nie uruchamia skryptu deployment ani nie instaluje plików na VPS. Przed
zmianą: zarchiwizować aktualne `nginx -T` i konfigurację systemd (bez publikacji
sekretów). Porównać realne vhosty z instrukcją, zainstalować mapę i snippet raz,
sprawdzić, czy lokalne `add_header` nie usuwają dziedziczenia. Nie zastępować całego
vhosta z certyfikatem przykładem HTTP. Zweryfikować realny proxy chain; jeśli
używany CDN, zaufać tylko jego oficjalnym zakresom IP i ograniczyć dostęp do origin.
Sprawdzić, czy Uvicorn widzi różne adresy klientów, zanim zmieni się produkcyjne
limity. Nie przekazywać surowego XFF do backendu. Unikać podwójnych sprzecznych
nagłówków CSP/HSTS na API. Zastosować `nginx -t`, następnie reload po akceptacji.

Przed pełnym CSP sprawdzić w izolowanym stagingu ładowanie zasobów wszystkich
tras, WebSocket, połączenie z API, worker blob, WASM MLS, service worker, media,
logowanie i pobieranie plików. Politykę script/connect najpierw wprowadzić w
Report-Only bez wysyłania prywatnych URL lub treści do zewnętrznego kolektora.
Przy problemach wycofać zmiany z kopii vhostów i przywrócić poprzedni release;
HSTS zapamiętany przez przeglądarkę nie znika natychmiast.

## Testy i granice pokrycia

- 54 offline Python unit (w tym 3 nowe: proxy IP, wspólny limit, odrębne IP).
- 41 testów Node transport/call lifecycle/start, 7 testów transportu native MLS.
- Zgodność checksum źródła i WASM MLS, 2 statyczne testy konfiguracji Nginx.
- Test rzeczywistej odpowiedzi HTTP/HTTPS Nginx dodany do CI; lokalnie pominięty,
  bo wykonawca nie posiada binarki Nginx. CI nie wdraża na serwer.
- Nie zmieniono implementacji WebRTC, E2EE, WS, PushKit, CallKit ani ich natywnych
  uprawnień. Testy jednostkowe nie zastępują fizycznych urządzeń, połączeń przy
  zablokowanym ekranie, TURN, pełnego przeglądarkowego E2EE i realnej poczty.
- Poprzedni audyt i `tests/security-audit.cjs` jawnie opisują ryzyko legacy E2EE
  (statyczne klucze i replay); nie zmieniamy formatu protokołu w tym PR. Wymaga
  osobnej migracji i weryfikacji interoperacyjności MLS, a nie deklarowania
  pełnego bezpieczeństwa na podstawie skanu landing page.
- Brak dostępu do rzeczywistej konfiguracji VPS, DNS/OVH i fizycznych urządzeń.
  Weryfikacja dotyczy wskazanego raportu i repo, nie całego systemu w produkcji.
