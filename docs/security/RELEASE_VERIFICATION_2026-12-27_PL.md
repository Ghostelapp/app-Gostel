# Ghostel — weryfikacja wydania, 27.12.2026

**Decyzja: NO-GO dla produkcyjnego MLS.**

Aktualizacja: zgodnie z późniejszą zgodą właściciela wdrożono zakres zgodny
z istniejącymi klientami (PR #7, website #2 i opisy). Nie wykonano migracji
produkcyjnego MongoDB ani przełączenia na MLS-only. Pełny raport i rollback:
`/Users/patrykslonecki/ghostel-production-compat-20261227/docs/releases/PRODUCTION_2026-12-27_PL.md`.
Poniższy raport dokumentuje wcześniejszą weryfikację kandydata strict MLS.

Aktualizacja 28.12: natywna wymiana iPhone ↔ Android (tekst, zaszyfrowany plik,
niezależnie przypięte tożsamości, odrzucenie legacy) i ponowny start obu
procesów zakończyły się PASS. Pozostałe warunki wydania MLS nadal obowiązują;
szczegóły i dowody są w aktualnym raporcie powyżej.
Lokalne testy automatyczne oraz próby odtworzenia potwierdziły opisane niżej
właściwości. Do zamknięcia pozostają produkcyjne push/calls, dystrybucja strict klientów,
decyzje produktowe oraz odbiór kompletnego wydania MLS.
Instrukcja wykonania oraz rollbacku: [runbook](RELEASE_RUNBOOK_2026-12-27_PL.md).

## Zweryfikowany zakres PR

| PR | HEAD | Stan |
| --- | --- | --- |
| [app-Gostel #7](https://github.com/Ghostelapp/app-Gostel/pull/7) | `358c25ce35a298bb23d68fcf28c23273f8cefab3` | draft, otwarty |
| [app-Gostel #8](https://github.com/Ghostelapp/app-Gostel/pull/8) | `80320aead2fa6e240062f398bac1b02e79c75770` | draft, otwarty; zawiera #7 |
| [GhostelAPPweb #2](https://github.com/Ghostelapp/GhostelAPPweb/pull/2) | `6e7c6739034cb25630cc7023581914127118151b` | draft, otwarty |

Pobrano bieżące źródła i przygotowano osobne worktree na Macu:
`/Users/patrykslonecki/ghostel-release-20261227` oraz
`/Users/patrykslonecki/ghostel-website-release-20261227`.
Zachowano wcześniejsze niezacommitowane notatki w `ghostel-security-rollout`.
Nie scalano ani nie publikowano PR-ów. Kod produktu w nowym worktree odpowiada
wskazanym rewizjom; dodano narzędzia operacyjne, ich testy oraz dokumentację.

W adnotacjach trzech PR-ów potwierdzono dokładny powód czerwonego CI:
`The job was not started because your account is locked due to a billing issue.`
Wyniki lokalne zastępują wykonanie zadań w tej sesji, nie oznaczają zielonego
GitHub Actions. Nie próbowano obchodzić rozliczeń ani ponawiać zadań na koncie.

## Produkcja i staging

Read-only preflight produkcji: **15 PASS**. Wszystkie 8 modułów API odpowiada
`a2e372f5d5a6dbc9680408451cc35c4af3d9cdd0`, a 5 modułów strony odpowiada
`4373710bcd79a88d0e603273fbf46b1a0095bb51`. Manifesty ustalono przez porównanie
z tymi źródłami, nie przez samo zaakceptowanie zastanych sum.

Produkcja: MongoDB **7.0.50 standalone**, loopback 27017; obie flagi MLS false.
Usługi `ghostel-api` / `ghostel-website` pozostają na 8100/8101.
Stan i konfigurację kontrolowano bez restartów i reloadu produkcji.

Staging: MongoDB na **127.0.0.1:28795**, uwierzytelniony replica set
`ghostel_security_stage`, API `ghostel-security-staging` na 18796 i osobny
publiczny TLS `https://staging.ghostel.app`. Wszystkie moduły API stagingowego
mają sumy zgodne z aktualnym #8. Połączenie TLS zweryfikowane; health 200,
niezalogowane me 401, publiczna rejestracja i internal 404. Na syntetycznym
koncie capabilities potwierdziło `enabled=true`, `require_mls_for_messages=true`,
`protocol=mls-v1`; sesję testową wylogowano. Tożsamość bazy API stagingowego
otrzymuje odmowę dostępu do produkcji oraz obu kopii odtworzeniowych.

## Backup, migracja i rollback

Niezależnie ponownie porównano wcześniejsze kopie BSON z 26.12 z istniejącym
odtworzeniem: 16 kolekcji / 388 dokumentów API i 12 / 68 strony; wszystkie
sumy dokumentów zgodne.

Najnowszy harmonogramowy backup
`/var/backups/ghostel/20261227T021826.524660Z` przeszedł SHA-256 wszystkich
plików. Standardowe archiwa MongoDB odtworzono przez `mongorestore`, do nowych
izolowanych baz na 28795:

| Baza | Kolekcje | Dokumenty | Wynik |
| --- | ---: | ---: | --- |
| API | 16 | 390 | validate kolekcji, startup/indeksy MLS, niezmienione dokumenty, abort transakcji PASS |
| Website | 12 | 69 | validate kolekcji, niezmienione dokumenty, abort transakcji PASS |

Odtworzenie wraz ze sprawdzeniami trwało ok. 1,86 s dla API i 1,11 s dla strony
przy tej niewielkiej kopii. Nie jest to prognoza okna produkcyjnego.
TTL wyłączono tylko na czas porównania w kontenerze stagingowym; następnie
przywrócono jego ustawienie. W utrzymanych kopiach odtworzeniowych TTL-y
pozostawiono bez expiry (8 API, 5 website), aby nie zniszczyć porównywanych
danych. Oryginalne archiwa i ich metadane pozostały nienaruszone.

Kopie harmonogramowe i wcześniejszy dry-run powstały bez globalnego zatrzymania
zapisów. Są sprawdzonymi odtworzeniami, ale **nie spójnym snapshotem całego
systemu do finalnego cutover**. Procedura wdrożenia zatrzymuje wszystkie cztery
workery, zamraża także TTL przez fsyncLock na czas dumpów, tworzy nową spójną
kopię i blokuje dalsze działania do jej odtworzenia.

Lokalnie przeprowadzono dodatkowo rzeczywistą próbę MongoDB 7.0.28:
uwierzytelniony standalone → replica set na tym samym katalogu danych,
zachowane dokumenty, indeks unikalny i hasło, poprawny abort transakcji oraz
ponowny start replica setu. To próba topologii i danych; nie wykonanie zmian
produkcyjnego Docker Compose.

Pełna kopia plikowa rollbacku na VPS:
`/var/backups/ghostel/release-preparation-20261227/filesystem-before.tar.gz`,
SHA-256 `8ea5beab0342cab8b2ec558e418e0513e603a9c2f4f23e4f97e8f6bc528344d8`.
Odtworzenie do osobnego katalogu: **23 285 identycznych plików, 128 dowiązań**,
zachowane tryby. Obejmuje oba backendy i ich `.venv`, frontendy, Nginx, systemd,
Compose, konfigurację i poświadczenia. Sekrety i kopia pozostają na VPS,
w chronionych ścieżkach. Nie zastępowano plików produkcyjnych.

## Testy wykonane lokalnie

| Zestaw | Wynik |
| --- | --- |
| Backend core offline unit | 54 PASS |
| Bramka MLS-only | 4 PASS |
| Hasła, sesje, APNs/FCM, anulowanie połączenia i metadane push | 41 PASS |
| Website security + browser sessions | 4 + 11 PASS |
| Node lifecycle i outgoing call | 41 PASS |
| Node security/vault/staging/calls | 44 PASS |
| Native MLS transport/vault/interop C ABI ↔ WASM | 13 PASS |
| Rust core / natywny wrapper, locked offline | 9 + 4 PASS |
| Readiness, w tym rzeczywisty standalone i replica set | 7 PASS |
| Konwersja topologii z auth na tych samych danych | 1 PASS |
| Read-only preflight guards | 6 PASS |
| Ochrona pakietu, zgody, maintenance, Compose i zwalniania blokady backupu po błędzie | 7 PASS |
| Rzeczywiste WASM + TypeScript + FastAPI + replica set | 14 PASS |
| Pełny backend staging | PASS: auth/sesje/kontakty/MLS/restart/zaszyfrowany plik/historia/odrzucenie legacy |
| Kotlin lifecycle lease | PASS |
| TypeScript, checksum runtime WASM, zgodność locków natywnych, składnia | PASS |
| Nginx statyczne + realne HTTP/HTTPS, lokalnie 1.28 i zgodne z VPS 1.24 | 3 PASS na każdej wersji |
| Website Node, w tym realny TLS/routing i wspólne nagłówki | 8 PASS |
| CRA build strony z jawnym produkcyjnym API | PASS |
| Pełny eksport Expo staging: iOS/Android Hermes + web | PASS |
| Osobny strict web z produkcyjnym API i izolowanym cache Metro | PASS |
| Finalny pakiet na lokalnym Nginx 1.24: publiczne/prywatne trasy, nagłówki, proxy, internal, APK | PASS |
| Chrome: 5 tras strony i formularz logowania strict app, zbudowane artefakty | PASS, brak nieobsłużonych błędów JS |

Zestawy częściowo współdzielą przypadki vaultów; nie sumować ich jako liczby
unikalnych scenariuszy. Testy jednostkowe transportów push nie potwierdzają
dostarczenia powiadomień na fizycznych urządzeniach.

Końcowy smoke w Chrome 159 uruchamiał rzeczywiste pliki pakietu na loopback,
w osobnym profilu. Zablokowano wszystkie żądania zewnętrzne, również API
produkcyjne; nie wykonywano logowania do produkcji. Potwierdza montowanie UI,
nie pełną rozmowę ani zachowanie CSP w aktualnej sesji użytkownika. Zapisano
zrzuty strony i logowania oraz wynik w `.cache/verification/browser/`.

## Gotowy pakiet

`/Users/patrykslonecki/ghostel-release-20261227/.cache/release-20261227.tar.gz`
zawiera 119 plików przypiętych manifestem. SHA-256 archiwum:
`ea93c1e97aa90ce322b0c82b0fdcb5d54633de1886fb9380881a25038ee61d21`.
SHA-256 `manifest.json`:
`b84bb5bd09ca7737e851c5f64f46ce4bc68925666151178de0b4610565e3f3a2`.

Identyczny pakiet przygotowano do przeglądu, bez aktywacji, na VPS:
`/var/tmp/ghostel-prepared-20261227/release-20261227`. `verify` na Linux PASS.
Z jego faktycznego katalogu `api/` i narzędzi `tools/` wykonano ponowne
odtworzenie i migrację najnowszego backupu do nowych kopii na 28795:
wszystkie kontrole zachowania danych i transakcji PASS. Nie uruchomiono
`apply`, `continue` ani `rollback`; nie utworzono pliku zgody.

Pakiet zawiera wersję runbooka używaną podczas jego budowania. Ten raport
przechowuje końcowe wyniki i sumy; zmiana dowolnego pliku pakietu wymaga
ponownego manifestu, archiwum i odbioru.

Read-only kontrola uprawnień wykazała, że zwykła tożsamość API nie ma praw
`fsync`. Narzędzie finalnego backupu i konfiguracji replica setu korzysta
z chronionej tożsamości operatora MongoDB z istniejącego `mongo.env`.
Potwierdzono jej prawa fsync i replSetConfigure oraz wspólny filesystem
katalogów rollbacku, `/opt/ghostel` i `/var/www`; rollback może przenieść
odtworzone drzewa, zachowując UID/GID i tryby. Nie poszerzano praw API.

## Urządzenia

Fizyczny Samsung: ponowny test istniejącego, oddzielnego APK diagnostycznego
`app.ghostel.mls.check` dał **PASS**, native JNI, 56 000 bajtów, trwały stan
po restarcie procesu (`persistedRuns=4`), urządzenie potwierdzone jako
zablokowane. Nie instalowano ani nie czyszczono produkcyjnej aplikacji.

iOS Simulator: ponowny test istniejącej aplikacji `app.ghostel.staging` dał
**PASS**, engine native, 56 000 bajtów, SQLite/SecureStore i restart,
`persistedRuns=6`. Źródła runtime'u i mostów natywnych tych diagnostyk nie
różnią się od aktualnego #8; nie przedstawiamy ich jako nowych podpisanych
klientów produkcyjnych całego cutover.

Poprzedni build iOS staging na urządzenie zakończył się `BUILD SUCCEEDED`
26.12 o 23:19 (lokalny log); wcześniejsza notatka „w trakcie” jest nieaktualna.
Fizyczny iPhone w aktualnej sesji ma stan **unavailable**. Nie wykonano nowej
rozmowy iOS ↔ Android ani pełnej macierzy push/calls na nowych strict klientach.

## Pozostałe warunki produkcji

1. Dostępny fizyczny iPhone oraz pełna macierz interoperacyjności i restartów.
2. Podpisane, przetestowane i gotowe do dystrybucji strict klienty wszystkich
   obsługiwanych platform; zachowane tożsamości i vaulty.
3. Rzeczywiste produkcyjne push/calls, tło, lockscreen i TURN. Diagnostyki
   stagingowe bez push oraz stare sukcesy wcześniejszych buildów nie wystarczą.
4. Akceptacja zachowania archiwum, stałego rosteru, pokoi bez MLS i ograniczeń
   wiadomości jednorazowych/znikających.
5. Okno maintenance, finalny spójny dump i niezależne odtworzenie, migracja
   produkcyjnego standalone na replica set dopiero po zgodzie.
6. Jawna zgoda właściciela na konkretne SHA i pakiet. Obecnie jej nie ma.

Narzędzie wdrożenia domyślnie wypisuje tylko plan. Mutacje wymagają pliku zgody
root-only powiązanego z manifestem i wszystkimi bramkami; nie otwiera ruchu
automatycznie. Rollback nie odtwarza starego dumpu do produkcji i nie wyłącza
MLS w działającym systemie; zachowuje bazę i pozostawia maintenance.
