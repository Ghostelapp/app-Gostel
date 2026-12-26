# FlawPilot — bramka wydania (2026-12-26)

Powiązane PR: app-Gostel #7 oraz GhostelAPPweb #2. Nie scalono ani nie wdrożono.

## Weryfikacja lokalna

- 95 testów pytest core (offline unit, odzyskiwanie hasła, sesje, anulowanie
  połączenia, APNs/FCM), 4 subtesty; 15 testów panelu (sesje, offline security),
  9 subtestów. Bazy i transporty w tych testach są lokalne/mockowane.
- 48 testów Node lifecycle, outgoing call i native MLS; 43 dodatkowe testy
  security/MLS vault/staging/legacy calls. Jeden test w tym drugim zbiorze
  celowo potwierdza istniejący problem legacy replay, a droga macOS Keychain
  jest pomijana przez sam test na Linux. Nie jest to dowód naprawy replay.
- 2 statyczne sprawdzenia Nginx oraz 4 testy read-only preflight; właściwy
  test HTTP/HTTPS Nginx pominięty z powodu braku binarki.
- 7 testów Node statycznych stron panelu, checksum źródła i WASM MLS zgodne.
- GitHub Actions: zadanie offline GhostelAPPweb #2 nie zostało uruchomione;
  adnotacja GitHub: konto zablokowane z powodu rozliczeń. Brak zielonego CI
  nie jest równoznaczny z błędem implementacji ani z zaliczonym testem.

## Właściwy preflight (na hostingu, przed zmianami)

Uruchomić `bash scripts/preflight-vps-security.sh` na VPS, jako uprawniony
operator, z właściwymi `APP_ROOT`, `WEBSITE_ROOT`, `WEB_APP_ROOT`,
`WEBSITE_STATIC_ROOT`, `BACKUP_ROOT` ustawionymi w razie innych ścieżek.
Skrypt nie zmienia repo, usług, Nginx, DNS, danych ani certyfikatów; nie
wyświetla środowiska, plików konfiguracyjnych ani odpowiedzi API. Status
`BLOCK` wymaga wyjaśnienia. Nazwy usług pochodzą z istniejącego skryptu
release, nie są potwierdzeniem faktycznej konfiguracji hosta. PASS nie
potwierdza skuteczności kopii ani możliwości rollbacku.

### Instalacja z artefaktów na obecnym VPS

Inspekcja 26.12 potwierdziła usługi `ghostel-api` i `ghostel-website`, kod
w `/opt/ghostel/api` i `/opt/ghostel/website`, bez checkoutów Git w tych
katalogach. Dla tej instalacji użyć `DEPLOYMENT_LAYOUT=artifacts`, jawnych
`CORE_SERVICE=ghostel-api`, `WEBSITE_SERVICE=ghostel-website`,
`CORE_PYTHON=/opt/ghostel/api/.venv/bin/python`,
`WEBSITE_PYTHON=/opt/ghostel/website/.venv/bin/python`,
`APP_ROOT=/opt/ghostel/api`, `WEBSITE_ROOT=/opt/ghostel/website`,
`WEB_APP_ROOT=/var/www/ghostel-production-app` oraz
`WEBSITE_STATIC_ROOT=/var/www/ghostel-production-website`.

`CORE_MANIFEST` i `WEBSITE_MANIFEST` wskazują chronione manifesty JSON:
`{"revision":"<pełny SHA commitu>","files":{"server.py":"<SHA-256 pliku>"}}`.
Operator musi najpierw porównać wszystkie źródła z konkretnym, sprawdzonym
wydaniem i dopiero zapisać jego manifest; nie zatwierdzać samych aktualnych
hashy bez ustalenia pochodzenia. Manifest ma obejmować wszystkie wdrożone
moduły. Skrypt odrzuca brak manifestu, pustą listę, rozbieżne sumy oraz ścieżki
poza katalogiem wydania. Nie wyłącza kontroli źródeł dla instalacji bez Git.
Domyślny tryb `checkout` zachowuje dotychczasowe kontrole czystości repo.

Produkcyjny MongoDB 7.0.50 jest standalone, a `MLS_ENABLED` i
`MLS_REQUIRE_FOR_MESSAGES` są wyłączone. Przejście na MLS wymaga osobnego
testu odtworzenia bazy, przygotowania replica setu, nowych klientów i testów
urządzeń. Pozytywny preflight plików/usług nie zastępuje tej bramki.

## Obowiązkowa kolejność wdrożenia

1. Odblokować CI GitHub; ponowić workflow w obu PR. Potwierdzić aktualną bazę
   i zbadać diff względem faktycznie wdrożonych rewizji, w tym lokalne zmiany
   na VPS. Nie zastępować roboczej konfiguracji przykładem z repo.
2. Zbudować obie aplikacje web z lockfile i backendy w izolowanym stagingu;
   zweryfikować kod statyczny, Nginx -t i odpowiedzi 2xx/4xx, nagłówki,
   prywatne trasy i pobieranie plików. Utrzymać dotychczasowe adresy API,
   transport WS, konfigurację TURN, ścieżki MLS i ustawienia push.
3. Na testowych kontach wykonać iOS ↔ Android, iOS ↔ iOS, Android ↔ Android
   oraz web ↔ mobile: odbiór i odrzucenie na zablokowanym ekranie, tło,
   zakończenie, audio dwukierunkowe, reconnect, TURN, tekst i załącznik E2EE,
   odzyskiwanie hasła i unieważnienie sesji. Sprawdzić również warianty APNs
   sandbox/production. Nie traktować push HTTP 200 jako dostarczenia.
4. Zapisane, zweryfikowane kopie obu backendów (wraz z zależnościami),
   statycznych artefaktów, Nginx i konfiguracji systemd oraz aktualnych SHA.
   Kopie z sekretami tylko na VPS w chronionych ścieżkach. Przygotować
   przywrócenie poprzednich artefaktów i usług; nie robić resetu bazy.
5. Dopiero po pozytywnych bramkach i review scalić PR. Publikować przygotowane
   artefakty (nie uruchamiać istniejącego `deploy-vps-release.sh` w ciemno:
   restartuje backend przed ukończeniem obu buildów). Wdrożyć zmiany
   Nginx jako minimalny diff istniejących TLS vhostów, test konfiguracji
   przed reload. Sprawdzić health, smoke, logi błędów; w razie regresji
   przywrócić poprzednie wersje i zweryfikować ponownie.
6. Uruchomić ponowny publiczny skan FlawPilot po wdrożeniu i porównać wyniki.

## Poczta i DNS — nie automatyzować zmian bez weryfikacji

Publiczny DNS: MX OVH, SPF z `include:mx.ovh.com ~all`, DMARC `p=none`;
nie odnaleziono AAAA, CAA, rekordów MTA-STS/TLS-RPT ani hosta mta-sts.
Wszystkie cztery domeny aplikacji wskazują na jeden adres IPv4 VPS.

Potwierdzić rzeczywiste domeny wysyłkowe i DKIM (także Resend używany przez
odzyskiwanie hasła), alignment i certyfikaty MX, CA używane przez wszystkie
subdomeny; dopiero wówczas MTA-STS `testing`, TLS-RPT, CAA i ewentualnie
zaostrzenie DMARC stopniowo. Nie nadpisywać MX lub SPF na podstawie skanu.
Open relay OVH pozostaje niepotwierdzonym zgłoszeniem do dostawcy. WAF/CDN,
HTTP/2 i IPv6 wymagają inspekcji rzeczywistej infrastruktury, a nie zmian
w ciemno. Nie cache'ować API ani WebSocket w CDN.

## Otwarte ryzyko poza skanem landing page

Legacy nacl-box-v1 nie zapewnia pełnej ochrony przed replay po zmianie
metadanych ani forward secrecy. Wymaga odrębnego planu kompatybilnej migracji
MLS, wersjonowania protokołu, testów wielourządzeniowych i polityki obsługi
starych wiadomości. Wymuszenie nowego formatu bez aktualizacji wszystkich
klientów mogłoby pozbawić użytkowników dostępu do danych. Nie deklarować
pełnego E2EE bezpieczeństwa ani gotowości produkcyjnej na podstawie tego PR.
