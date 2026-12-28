# Wdrożenie Ghostel — 27.12.2026

Właściciel zatwierdził kontynuację i wdrożenie w rozmowie. Wdrożono pozytywnie
zweryfikowane utwardzenie proxy/statycznych vhostów, poprawki website API i
rzeczowe opisy aplikacji. Nie przełączano produkcji na MLS-only.

## Wdrożone źródła

- app-Gostel: `aa6861afc57a6d64ac1f915fa3a95139e3d0186d`, oparty na PR #7
  `358c25ce35a298bb23d68fcf28c23273f8cefab3` i istniejącym produkcyjnym API.
- GhostelAPPweb: `d41f66ec5ffb9dcac0f055b084ded2d7641819e0`, PR #2 oraz
  ujednolicone opisy w PL/EN/DE/ES/FR.
- Pakiet: `.cache/compat-release-20261227.tar.gz`, SHA-256
  `02106c82d9f46677b810b1677e8b7ab497742b1cdd37d21e891c66e6c8b26b00`.
- Manifest: `4d629a76eccd0f0a88485e64d03eafc23a44097a14cf69211e6c0b9d511fe21a`.
- Pakiet na VPS:
  `/var/tmp/ghostel-compat-prepared-20261227/compat-release-20261227`.

Oba backendy i oba frontendy przełączono po świeżym backupie, z krótkim
maintenance podczas zamiany katalogów. Po health loopback otwarto ruch publiczny.
Nginx zachował certyfikaty, trasy APK, upstreamy, WS i blokadę internal.
Nie zmieniano DNS, poczty, APNs/FCM, tożsamości klientów ani danych rozmów.

MongoDB pozostaje standalone. `MLS_ENABLED=false` i
`MLS_REQUIRE_FOR_MESSAGES=false`. PR #8 nie został włączony globalnie.
Testy stagingu nie zostały użyte jako zgoda na pominięcie testów fizycznych.

## Walidacja

- 54 offline testy backendu, 43 testy Node klienta/vault/calls i TypeScript PASS.
- Website: 4 testy offline backendu oraz 8 Node (w tym rzeczywisty Nginx) PASS.
- Pełny Expo web compatibility i produkcyjny CRA build PASS.
- Rzeczywisty finalny pakiet na lokalnym Nginx 1.24 PASS: routing, nagłówki,
  strony publiczne/prywatne, internal 404, X-Forwarded-For i ścieżki APK.
- Chrome z izolowanym profilem i zablokowaną siecią zewnętrzną: 5 tras strony
  i formularz logowania nowego webu, bez nieobsłużonych błędów JS.
- Symulacja udanego deploy i awarii health: dwa testy rzeczywistych zamian
  katalogów w katalogu tymczasowym PASS. Awaria przywraca wszystkie cztery
  drzewa i konfigurację, bez odtwarzania bazy.
- Publiczny odbiór po wdrożeniu: cztery health 200, wymagane nagłówki, internal
  404, niezalogowane me 401, noindex prywatnych tras, security.txt, brakujące
  assety 404, sw.js no-cache, sumy faktycznie pobranych głównych JS/CSS zgodne
  z manifestem, oryginalne APK HEAD/typ/checksum zachowane.
- Wszystkie źródła produkcyjnych backendów odpowiadają pakietowi, usługi są
  aktywne, `nginx -t` PASS; potwierdzono niezmienioną politykę MongoDB/MLS.

## Backup i rollback

Świeży snapshot i receipt:
`/var/backups/ghostel/compat-release-20261227T185032Z/`.
Zawiera `filesystem-before.tar.gz`, SHA-256, referencję nowego backupu baz,
zgodę ze wskazaniem zakresu i `receipt.json`.

Poprzednie katalogi zachowano:

| Aktualny | Poprzedni |
| --- | --- |
| `/opt/ghostel/api` | `/opt/ghostel/api.before-20261227T185032Z` |
| `/opt/ghostel/website` | `/opt/ghostel/website.before-20261227T185032Z` |
| `/var/www/ghostel-production-app` | `/var/www/ghostel-production-app.before-20261227T185032Z` |
| `/var/www/ghostel-production-website` | `/var/www/ghostel-production-website.before-20261227T185032Z` |

Rollback tego wydania zachowuje bazę. Jeśli później zmieniono politykę MLS lub
wydano kolejne wersje, nie wykonywać poniższej procedury bez nowego odbioru.
Najpierw potwierdzić, że wszystkie aktualne moduły nadal odpowiadają manifestowi,
flagi MLS są false i katalogi `.before-20261227T185032Z` są kompletne.

Procedura operatora na VPS jako root, po decyzji o rollbacku:

1. Włączyć krótkie maintenance na czterech produkcyjnych vhostach TLS
   (jak w `scripts/deploy-verified-compat.py`), wykonać `nginx -t` i reload.
2. Zatrzymać `ghostel-api` i `ghostel-website`.
3. Przenieść aktualne cztery drzewa pod nowe, wolne nazwy `.failed-<UTC>`;
   poprzednie cztery katalogi z tabeli przenieść pod ich pierwotne nazwy.
   Nie kopiować plików przez `cp` bez zachowania UID/GID/trybów.
4. Przywrócić plik vhosta z
   `/var/tmp/ghostel-compat-prepared-20261227/compat-release-20261227/nginx/ghostel-public.before`.
   Przywrócić pierwotne map/snippets z `filesystem-before.tar.gz`; jeśli nie
   istniały w snapshotie, usunąć tylko dodane przez to wdrożenie pliki
   `/etc/nginx/conf.d/ghostel-hsts-map.conf` i
   `/etc/nginx/snippets/ghostel-security-headers.conf`.
5. Wykonać `nginx -t`, uruchomić oba backendy, potwierdzić loopback health
   na 8100/8101. Dopiero wtedy reload Nginx i ponownie publiczny smoke.
6. Nie odtwarzać starego dumpu do produkcji, nie kasować wolumenu MongoDB,
   historii, danych klienta ani kluczy. Zachować nowe i stare artefakty do analizy.

Automatyczny rollback tej samej zamiany jest częścią narzędzia deploy i został
przećwiczony lokalnie. Powyższy opis dotyczy ręcznego rollbacku po odbiorze.

## Opisy i sklepy

Strona: wspólny katalog funkcji w pięciu językach, poprawione karty, zakres
bezpieczeństwa, dostępność platform, SEO/OpenGraph/JSON-LD i manifest.
Usunięto niepotwierdzone oceny konkurentów i fikcyjne opinie klientów.
Źródła loginów aplikacji nie reklamują już niepotwierdzonego zastosowania
korporacyjnego; nowe hasła są w obecnym webie i źródłach przyszłych buildów.
Nie twierdzimy, że zmieniły się podpisane aplikacje już zainstalowane na telefonach.

Apple: 15 zmian z readback (app info, wersja sklepu i TestFlight, po pięć języków).
Szkic sklepu nadal ma wersję 1.4.16 w stanie `PREPARE_FOR_SUBMISSION`.
Nie wysłano nowej binarki ani wydania do App Review.

Google Play: opisy i krótkie opisy w pięciu językach zapisano oraz odczytano
ponownie po commit. Google wymaga automatycznego przeglądu zmian opisów;
wysłano je do takiego przeglądu. Ustawiono `ERROR_IF_IN_REVIEW`, aby nie
anulować innego przeglądu. Porównanie tracks przed/po potwierdziło brak zmian
ścieżek wydań; nie wysłano APK/AAB. Publiczna widoczność zależy od Google.

Użyto istniejących poświadczeń powiązanych z Ghostel w Expo. Nie tworzono
nowych kluczy, kont ani uprawnień. Sekrety i tokeny pozostają poza Git.

## Etap MLS nadal otwarty

Aktualizacja odbioru 28.12.2026: dedykowany test na fizycznych iPhone 16 Pro
oraz Samsung SM-G985F przeszedł na obu urządzeniach, z natywnym runtime Rust,
przez staging HTTPS. Niezależnie zebrano i przypięto tożsamości obu urządzeń.
W obu kierunkach odebrano tekst i poprawnie odszyfrowano plik; stary endpoint
wiadomości zwrócił wymagane 409. Po zakończeniu obu procesów i ich ponownym
uruchomieniu wynik ponownie PASS na obu urządzeniach: ta sama tożsamość,
cztery wiadomości, bez duplikatów i utraty lokalnego stanu.

Dowody: [wymiana](evidence/physical-exchange-verified.json) i
[restart](evidence/physical-restart-verified.json). Test używa wyłącznie
syntetycznych kont i oddzielnego pakietu `app.ghostel.staging`.
Nie kasowano danych ani tożsamości aplikacji produkcyjnej. Próba wymagała
odblokowania telefonów i otwarcia aplikacji; nie jest testem tła/push/calls.
Publiczny odbiór produkcji oraz stan usług/Nginx ponownie PASS 28.12.2026.

Globalny MLS wymaga również nowych podpisanych klientów, pełnego odbioru
produkcyjnych push/calls i decyzji dotyczących rosteru, archiwum oraz trybów
jednorazowych/znikających. Wdrożenie opisane tutaj nie zamyka tych warunków.
