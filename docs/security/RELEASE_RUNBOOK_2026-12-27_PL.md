# Ghostel — pakiet wdrożenia i rollbacku, 27.12.2026

Status: **przygotowanie, bez zgody na produkcję**. Ten dokument nie upoważnia do
wykonania poleceń zmieniających produkcję. Wyniki i blokady są w raporcie
`RELEASE_VERIFICATION_2026-12-27_PL.md`. GitHub Actions pozostaje zablokowany
rozliczeniowo; lokalne wyniki należy zatwierdzić jako zastępczy proces odbioru.

## Konkretne rewizje i instalacja

| Składnik | Rewizja / miejsce |
| --- | --- |
| app-Gostel PR #7 | `358c25ce35a298bb23d68fcf28c23273f8cefab3` |
| app-Gostel PR #8, zawiera #7 | `80320aead2fa6e240062f398bac1b02e79c75770` |
| GhostelAPPweb PR #2 | `6e7c6739034cb25630cc7023581914127118151b` |
| Obecny core | `a2e372f5d5a6dbc9680408451cc35c4af3d9cdd0`, `/opt/ghostel/api` |
| Obecna strona | `4373710bcd79a88d0e603273fbf46b1a0095bb51`, `/opt/ghostel/website` |
| Usługi | `ghostel-api:8100`, `ghostel-website:8101` |
| Frontendy | `/var/www/ghostel-production-app`, `/var/www/ghostel-production-website` |
| Prywatne stare workery | `ghostel-candidate:8000`, `ghostel-web-candidate:8001` |
| Produkcyjny MongoDB | `ghostel-mongo-preflight`, loopback 27017, MongoDB 7.0.50 standalone |
| Wolumen produkcyjny | `ghostel_preflight_mongo_data`; nie kasować ani zastępować |
| Staging | `ghostel-security-staging:18796`, `https://staging.ghostel.app` |
| Mongo staging | loopback 28795, `ghostel_security_stage`, osobne dane i tożsamości |

Nie uruchamiać starych `deploy-vps-release.sh` / `deploy-vps-website.sh`:
nie odpowiadają układowi artefaktowemu VPS i restartują usługi przed buildami.
Nie wykonywać `git pull` w katalogach produkcji. PR-y pozostają draftami;
scalenie nie jest elementem przygotowania. Po zgodzie kolejność merge: #7,
następnie #8 z kontrolą retargetowania; website #2 niezależnie. Każda zmiana
źródeł względem wskazanych SHA wymaga ponownego zbudowania i odbioru pakietu.

## Warunki GO

Poza testami lokalnymi wymagane są podpisane strict klienty wszystkich platform,
fizyczne iOS ↔ Android oraz mobile ↔ web/desktop (tekst, plik, głos, reconnect,
restart i historia), zweryfikowane urządzenia/roster, realne FCM/APNs/PushKit/
CallKit i WebRTC/TURN w produkcyjnych wariantach, także na zablokowanym ekranie.
Diagnostyka JNI/Swift i eksport Hermes nie zastępują tej macierzy. Stagingowe
buildy bez push nie są gotowymi wydaniami produkcyjnymi.

Właściciel musi zaakceptować obsługę stałego rosteru, pokoi bez gotowego MLS,
archiwum legacy i braku obsługi jednorazowych/znikających wiadomości. Nie
przenosić automatycznie zaufania urządzeń. Jednowęzłowy replica set zapewnia
transakcje, ale nie wysoką dostępność. Nie aktualizować przy okazji wersji MongoDB.

## Materiały i bezpieczna weryfikacja

Na Macu, w worktree `ghostel-release-20261227`:

```sh
.cache/venv/bin/python scripts/vps-release.py plan
.cache/venv/bin/python scripts/vps-release.py verify --bundle .cache/release-20261227
```

Pakiet `.cache/release-20261227.tar.gz` zawiera komplet obu backendów,
strict web z `https://api.ghostel.app`, zbudowaną stronę, minimalną zmianę
istniejącego vhosta, narzędzia i manifest SHA-256 każdego pliku. Zależności
backendów nie zmieniły się w PR-ach; zachowujemy istniejące środowiska `.venv`
razem z ich kopiami. Macowe narzędzia testowe nie są wdrażane na Linux.

Nginx zachowuje TLS/ACME, blokadę internal, adresy upstream, WS i opublikowane
pliki APK wraz z ich sumami. Zmienia tylko statyczne vhosty: wspólne nagłówki,
dziedziczenie cache, statyczne strony/SEO i CSP Report-Only strony. Nie włączać
pełnego CSP enforcement bez testów przeglądarkowych.

Kopia plikowa przygotowana na VPS:
`/var/backups/ghostel/release-preparation-20261227/filesystem-before.tar.gz`.
SHA-256: `8ea5beab0342cab8b2ec558e418e0513e603a9c2f4f23e4f97e8f6bc528344d8`.
Próba odtworzenia do osobnego katalogu: 23 285 identycznych plików, 128 dowiązań,
zachowane tryby. Zawiera środowiska backendów, oba frontendy, Nginx, systemd,
konfigurację i poświadczenia. Sekrety pozostają na VPS w katalogach root-only.
Ta kopia nie zastępuje nowej kopii wykonanej w oknie wdrożenia.

## Zatwierdzenie i przygotowanie okna

Dopiero po zamknięciu bramek i jawnej zgodzie właściciela przygotować na VPS
root-only plik `/root/ghostel-release-approval.json` (0600), z:

```json
{
  "owner_approved": false,
  "approval_reference": "uzupełnić po rzeczywistej zgodzie właściciela",
  "evidence_reference": "raport odbioru i manifesty podpisanych klientów",
  "manifest_sha256": "SHA-256 manifest.json konkretnego pakietu",
  "core_revision": "80320aead2fa6e240062f398bac1b02e79c75770",
  "website_revision": "6e7c6739034cb25630cc7023581914127118151b",
  "local_tests_passed": false,
  "restored_backup_passed": false,
  "physical_interop_passed": false,
  "production_push_calls_passed": false,
  "signed_strict_clients_ready": false,
  "product_cutover_policy_accepted": false,
  "maintenance_window_accepted": false
}
```

Nie zaznaczać brakujących testów jako zaliczonych. Operator potwierdza SHA
archiwum na VPS względem lokalnego pliku `.sha256`, rozpakowuje do chronionego
katalogu `/var/tmp/ghostel-release-20261227` i wykonuje `verify`. Pakiet i plik
zgody powinny być własnością root i niedostępne do zapisu dla usług.

## Okno wdrożenia — po zgodzie, nie wykonano

Wszystkie poniższe polecenia wykonuje root na `vps16815`, używając interpretera
`/opt/ghostel/api/.venv/bin/python`. Przed oknem sprawdzić wolne miejsce na
pełną kolejną kopię środowisk i danych, dostęp SSH oraz konsolę dostawcy.

```sh
release_bundle=/var/tmp/ghostel-release-20261227
approval_file=/root/ghostel-release-approval.json
/opt/ghostel/api/.venv/bin/python "$release_bundle/tools/vps-release.py" verify --bundle "$release_bundle"
/opt/ghostel/api/.venv/bin/python "$release_bundle/tools/vps-release.py" apply --bundle "$release_bundle" --approval "$approval_file"
```

`apply` sprawdza dryf źródeł/konfiguracji, robi świeży pełny snapshot,
włącza HTTP 503 na czterech produkcyjnych vhostach TLS (ACME i staging pozostają),
zatrzymuje wszystkie cztery workery i obejmuje wszystkie dumpy blokadą
`fsyncLock`, zatrzymując również zapisy TTL i ewentualnych innych klientów.
Zapisuje oba osobne archiwa aplikacji oraz pełne archiwum serwera (także
poświadczenia/role MongoDB). `fsyncUnlock` jest wykonywane również przy błędzie.
Celowo kończy pracę **przed migracją**, w fazie
`awaiting-final-backup-restore`. Nie uruchamiać starych workerów ponownie.

Obowiązkowo odtworzyć właśnie tę spójną kopię do nowych, izolowanych nazw na
28795, sprawdzić sumy, dane, indeksy, startup MLS i abort transakcji:

```sh
/opt/ghostel-security-staging/.venv/bin/python "$release_bundle/tools/verify-vps-restore.py" \
  "$release_bundle" --backup /var/backups/ghostel/cutover-20261227 \
  --namespace-prefix ghostel_verify_final_20261227_
```

Po pozytywnym wyniku dopisać do pliku zgody
`"final_quiesced_backup_restored": true` i `final_database_sha256` równy
mapie z `/var/backups/ghostel/cutover-20261227/database-sha256.json`. Zachować
prywatny wynik odtworzenia jako dowód. Dopiero wtedy:

```sh
/opt/ghostel/api/.venv/bin/python "$release_bundle/tools/vps-release.py" continue --bundle "$release_bundle" --approval "$approval_file"
```

`continue` przypina ten sam obraz MongoDB po digest, zachowuje wolumen i hasła,
dodaje keyFile i replica set `ghostel_prod_rs`, czeka na PRIMARY, sprawdza abort
transakcji i dodaje `replicaSet` do obu URI bez wypisywania ich. Następnie
przełącza przygotowane backendy/frontendy, włącza obie flagi MLS i instaluje
sprawdzony minimalny diff Nginx. API startują w maintenance; stare prywatne
workery pozostają zatrzymane. Etap oznaczony `deployed-in-maintenance`.

Nie wykonywać przy tym `docker compose down -v`, `rs.reconfig(force)`,
kasowania historii, vaultów, tożsamości ani produkcyjnych kolekcji.

## Odbiór i otwarcie ruchu

Przed usunięciem maintenance: health bezpośrednio na 8100/8101, kontrola
PRIMARY i sesji logicznych, komplet wymaganych indeksów i digestów, brak
błędów startupu. Na syntetycznych kontach sprawdzić realne capabilities
`enabled=true` / `require_mls_for_messages=true`, odrzucenie legacy, nową
wiadomość MLS, plik, reconnect i restart klienta. Potwierdzić pasujące buildy
web/mobile/desktop oraz poprawne URL bez stagingu. Nie logować tokenów/treści.

Po osobnym potwierdzeniu odbioru usunąć dokładnie cztery wstawione pary:
`# GHOSTEL CUTOVER MAINTENANCE` + `return 503;` z pliku
`/etc/nginx/sites-available/ghostel-public`, wykonać `nginx -t`, dopiero potem
`systemctl reload nginx`. Skrypt nigdy nie otwiera ruchu automatycznie.
Publiczny odbiór: cztery health HTTP 2xx, me 401, internal 404, security.txt,
noindex prywatnych tras, statyczne strony, brak HTML zamiast brakujących JS,
nagłówki HTTP/HTTPS, APK HEAD/range i checksum; następnie rzeczywisty WS,
wiadomość/załącznik i macierz push/calls. Monitorować błędy/logi i opóźnienia.
Po odbiorze ponowić zewnętrzny skan; nie wysyłać go przed wdrożeniem jako
dowodu naprawy produkcji.

## Rollback

W razie błędu zatrzymać procedurę i pozostawić maintenance. Polecenie:

```sh
/opt/ghostel/api/.venv/bin/python "$release_bundle/tools/vps-release.py" rollback --bundle "$release_bundle" --approval "$approval_file"
```

Przywraca wcześniejsze backendy z ich środowiskami i frontendy z nowego
snapshotu okna, przywraca poprzedni vhost, utrzymuje 503 i zatrzymane workery.
**Nie cofa bazy, replica setu, URI, tożsamości ani zapisanych po cutover danych.**
Po przyjęciu choć jednej nowej wiadomości MLS nie otwierać starej ścieżki
legacy: poprzedni backend nie egzekwuje tej samej polityki. Bezpieczna reakcja
to maintenance i naprawa do przodu albo zatwierdzony odbiór kompatybilnego
strict backendu. Zwykłe wyłączenie flag nie jest bezpiecznym rollbackiem.

Jeżeli migracja MongoDB nie wystartowała, do powrotu do stanu sprzed okna
potrzebny jest osobny odbiór: przywrócić Compose/konfigurację wyłącznie z
snapshotu okna, potwierdzić brak nowych zapisów i dopiero podjąć decyzję o
otwarciu ruchu. Przy awarii po przejściu na replica set naprawiać go na tym
samym wolumenie. Odtworzenie dumpu do produkcji jest procedurą disaster
recovery z osobną zgodą i decyzją o utracie danych — nie rutynowym rollbackiem.

Zachować wszystkie snapshoty, nie usuwać katalogów `.before-20261227` ani
`.failed-20261227`, dopóki właściciel nie zaakceptuje stabilnego wydania i retencji.
