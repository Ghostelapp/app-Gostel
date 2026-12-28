> Aktualizacja: Apple zatwierdziło iOS 79, a globalne wymuszenie MLS zostało
> wdrożone 28.12.2026 po 12:50 UTC. Aktualny stan, odbiór i rollback:
> [raport strict](PRODUCTION_MLS_STRICT_2026-12-28_PL.md).
> Poniżej historyczny raport etapu zgodności.

# MLS na produkcji — 28.12.2026

Uruchomiono obsługę MLS w produkcyjnym API. MongoDB przekonwertowano na replica
set `ghostel_prod_rs` na tym samym wolumenie, bez odtwarzania danych do produkcji.
Ruch został otwarty po kontroli health, sum modułów, indeksów i zalogowanego
odczytu na syntetycznym koncie. `MLS_ENABLED=true`,
`MLS_REQUIRE_FOR_MESSAGES=false`: zachowano zgodność ze starszymi klientami.
Pełne wymuszenie czeka na dostępność iOS 79 w zewnętrznym kanale TestFlight.

## Aplikacje i dystrybucja

- Android 1.4.58 (67): APK podpisany istniejącym kluczem wydania, cztery ABI,
  pozytywna kontrola podpisu, ZIP 16 KB i 54 bibliotek ELF 64-bit 16 KB.
  APK jest dostępny na produkcyjnym serwerze pobierania. Pełne pobranie HTTPS
  potwierdziło sumę. AAB przyjęty na istniejący kanał Google Play `internal`,
  wydanie `completed`; inne kanały i przeglądy zachowane.
- iOS 1.4.58 (79): podpis App Store, produkcyjne APNs, stan `VALID`,
  dostępny wewnętrznie. Na fizycznym iPhonie potwierdzono build 79.
  Wysłano do zewnętrznego Beta App Review z opisami w pięciu językach;
  ostatni odczyt: `WAITING_FOR_BETA_REVIEW`. Nie opublikowano App Store release.
- Nie usuwano aplikacji, kont, lokalnej historii ani kluczy. Samsung otrzymał
  identyczną zawartość aplikacji z dotychczasowym podpisem testowym; UID,
  data pierwszej instalacji i katalog danych zachowane.

## Odbiór

- 73 testy klienta, w tym 4 testy rejestracji PushKit, PASS; TypeScript PASS.
- 14 testów narzędzi wydania, w tym rozdzielenie zgodnego/strict etapu,
  zachowanie replica set i blokady niepełnej dystrybucji, PASS.
- 8 testów strony, lokalny rzeczywisty Nginx i izolowany Chrome PASS.
- iPhone 78 / Android 66: połączenia i słyszalny głos w obie strony,
  potwierdzone przez właściciela oraz liczniki audio/TURN. Rzeczywiste APNs
  PushKit na zablokowanym iPhonie. Powiadomienie wiadomości widoczne na lockscreen.
- Po pierwszym logowaniu ujawniono opóźnioną rejestrację PushKit. Buildy 67/79
  zawierają kolejkę powtórzenia rejestracji i zachowują token instalacji przy
  wylogowaniu; token nie jest sekretem użytkownika i konto odpinane jest na serwerze.
- Końcowe 67/79: nowe połączenia w obie strony i słyszalny głos potwierdzony
  przez właściciela. Pierwsze trwało 25 sekund, drugie 15 sekund; obie strony
  mają dodatnie inbound/outbound bytes i połączenie przez TURN.
- Android 67: rzeczywisty FCM potwierdzony w systemie na zablokowanym ekranie.
  iOS 79: świeża rejestracja produkcyjnego PushKit/FCM, rzeczywiste połączenia,
  test wysyłki wiadomości przyjęty przez FCM/Expo. Nie utożsamiać przyjęcia
  wysyłki z potwierdzeniem wyświetlenia każdego powiadomienia.
- Publiczne cztery health 200, zgodność głównych web assetów i pełnego APK PASS.

## Produkcyjna rozmowa MLS

Na zwykłych aplikacjach 67/79 porównano odciski urządzeń w obu kierunkach.
Właściciel potwierdził zgodność i aktywację MLS. Teksty i załączniki odebrano
w obu kierunkach; właściciel potwierdził również otwieranie po ponownym
uruchomieniu aplikacji. Serwer potwierdza pięć application events od obu
nadawców, 11 zdarzeń łącznie i ciągłą sekwencję 1–11. Nie odczytywano treści
zaszyfrowanych wiadomości z serwera. Kontrolowany zapis przez legacy endpoint
w tej rozmowie został odrzucony 409. Dowód:
[odbiór fizyczny](evidence-20261228/production-physical-mls-acceptance.json).

Opisy App Store (szkic), TestFlight i Google Play ponownie dostosowano do
uruchomionej obsługi MLS w pięciu językach. Readback PASS; Google zachował
ukończone wydanie 67 w internal. Wysyłka tekstów podlega przeglądowi Google.

## Ostatni krok globalnego wymuszenia

Stan Apple: `WAITING_FOR_BETA_REVIEW`. Wewnętrzni testerzy mają iOS 79,
ale istniejąca zewnętrzna grupa ma trzech testerów. Nie wolno oznaczać ich
aktualizacji jako dostępnej przed zakończeniem przeglądu. Globalna flaga
`MLS_REQUIRE_FOR_MESSAGES` celowo pozostaje false. To nie jest pełne
wymuszenie MLS we wszystkich rozmowach; obsługa i rzeczywiste rozmowy MLS
już działają na produkcji.

Końcowy pakiet strict przygotowano ponownie z baseline obecnej, zmigrowanej
produkcji. Po zatwierdzeniu Apple: potwierdzić dostępność 79 dla zewnętrznej
grupy oraz bieżący stan kanału Android 67, odebrać aktualny baseline, wykonać
nowy spójny dump i niezależne odtworzenie, uruchomić strict etap zgodnie z
runbookiem. Nie używać starych pakietów sprzed migracji. Zgoda właściciela na
pełne wdrożenie jest zapisana; nie jest potrzebna ponowna ogólna zgoda.
Nie pomijać pozostałych kontroli ani nie nazywać `WAITING_FOR_BETA_REVIEW`
zatwierdzoną dystrybucją. Przejście strict zachowuje obecny replica set,
jego klucz i już zapisane zdarzenia MLS.

## Backup i przełączenie

Pakiet: `/var/tmp/ghostel-mls-compatible-prepared-20261228/mls-compatible-final-20261228`.
Manifest SHA-256: `8463293d3a8a377815bb32beba588e2c9a8345adf7f4e1d750c207757e667f93`.
Źródła aplikacji: `e8249d9`; backend jest identyczny z PR #8, zbudowano nowe
wersje aplikacji i poprawkę rejestracji push. Strona: `b3e182f`.

Przed maintenance wykonano backup `20261228T013820.912076Z` i niezależnie go
odtworzono: 680 dokumentów API i 105 strony, poprawne dane/indeksy i transakcje.
Następnie pełny snapshot i spójny dump po zatrzymaniu wszystkich writerów:
`/var/backups/ghostel/cutover-20261228-compatible`.
Dokładnie ten dump niezależnie odtworzono na 28795 do osobnych baz:
733 dokumenty API i 105 strony, wszystkie kolekcje valid, istniejące pola
niezmienione, sumy poprawne, abort transakcji PASS. Dopiero wtedy wykonano migrację.

Kontrola inventory zatrzymała pierwszą próbę przed snapshotem, ponieważ test
odtworzenia zostawił cache `.pyc` w pakiecie. Usunięto tylko cache, ponownie
zweryfikowano cały manifest i dalsze kroki uruchamiano z `-B`. Źródłowe narzędzie
restore dostało trwałe wyłączenie tworzenia cache. Nie pomijano kontroli sum.

## Rollback

Snapshot plików i jego SHA sprawdzono ponownie po otwarciu ruchu.
Poprzednie katalogi zachowano pod nazwami:

- `/opt/ghostel/api.before-20261228-compatible`
- `/opt/ghostel/website.before-20261228-compatible`
- `/var/www/ghostel-production-app.before-20261228-compatible`
- `/var/www/ghostel-production-website.before-20261228-compatible`

Operator uruchamia `tools/vps-release.py rollback` z dokładnie tego pakietu,
root-only plikiem `approval.json` z katalogu nadrzędnego i `--bundle` wskazującym
pakiet. Rollback włącza maintenance, zatrzymuje writerów, przywraca snapshot
plików i poprzedni wskaźnik Androida. Zachowuje bieżący replica set i nowe dane
MLS; pozostawia maintenance. Po zapisaniu MLS nie wolno po prostu wznowić
zapisów legacy starym serwerem ani odtwarzać starego dumpu do produkcji.
Naprawę lub zgodny rollback trzeba odebrać przed ponownym otwarciem ruchu.

Pełna procedura obu etapów: [runbook](MLS_PRODUCTION_RUNBOOK_2026-12-28_PL.md).
Dowody: [evidence-20261228](evidence-20261228).
