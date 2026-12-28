# Wydanie MLS 1.4.58 — procedura 28.12.2026

Zakres zatwierdzony przez właściciela w rozmowie: przygotować podpisane aplikacje,
sprawdzić powiadomienia i połączenia, następnie dokończyć pełne wdrożenie MLS.
Zgoda nie zastępuje pozytywnych wyników testów i dostępności aktualnych aplikacji.
Bramka `public_strict_clients_available` blokuje pełne przełączenie do czasu
potwierdzenia aktualizacji w dotychczasowych kanałach dystrybucji.

## Zasady wydania

- Android: `app.ghostel`, wersja 1.4.58, kod 66, istniejący klucz wydania.
- iOS: `app.ghostel`, wersja 1.4.58, build 78, istniejący profil App Store,
  produkcyjne APNs i Firebase. Odbiór tego wariantu przez TestFlight.
- Wymuszenie MLS w klientach jest ustawieniem kompilacji, niezależnym od serwera.
- Starsze wiadomości pozostają archiwum tylko do odczytu. Nie kasować historii,
  vaultów, tożsamości ani produkcyjnych danych aplikacji na telefonach.
- Użytkownicy porównują odciski kluczy urządzeń. Roster rozmowy MLS pozostaje
  stały; zmiana urządzeń/składu wymaga nowej rozmowy. Tryby jednorazowe i
  znikające nie są obsługiwane w MLS. Nie przedstawiać ich jako działających.
- Przed publicznym przełączeniem aktualne aplikacje muszą być dostępne dla
  użytkowników obecnych kanałów beta. Zgłoszenie do przeglądu nie oznacza
  zatwierdzenia przez Apple lub Google.

## Odbiór przed oknem maintenance

1. Zweryfikować podpisy, pakiety, wersje, ABI, zasoby i sumy aplikacji. Android
   na telefonie z dotychczasowym podpisem testowym może otrzymać wyłącznie
   równoważną kopię z tym samym podpisem; porównać zawartość obu APK.
2. Aktualizować istniejące aplikacje bez odinstalowania. Zweryfikować zachowanie
   konta i kluczy. iPhone musi używać rzeczywistego wariantu TestFlight.
3. Wykonać rzeczywiste powiadomienia, połączenia w obie strony, odbiór w tle
   i na zablokowanym ekranie, zakończenie/anulowanie i ponowne połączenie.
   Sprawdzić świeże dostarczenie FCM/APNs, stan ICE/DTLS i dodatnie liczniki
   audio po obu stronach. Zachować rozróżnienie między testem a starymi logami.
4. Związać pozytywne dowody i zgodę z dokładnym manifestem. Żadna bramka nie
   może zostać oznaczona PASS wyłącznie na podstawie samego builda lub API 200.

## Przełączenie

Użyć `scripts/vps-release.py` oraz `scripts/verify-vps-restore.py` z końcowego,
root-owned pakietu. Narzędzie domyślnie tylko opisuje plan.

1. Odbiór kompletnego pakietu, aktualnego baseline i zgodności wszystkich plików.
2. Świeży snapshot plików, maintenance czterech vhostów, zatrzymanie wszystkich
   writerów. Spójny dump obu baz i całości z gwarantowanym `fsyncUnlock`.
3. Osobno odtworzyć dokładnie ten dump na 28795 do nowych izolowanych baz.
   Sprawdzić sumy, dane, indeksy, migrację i abort transakcji; zapisać ich dowody.
4. Dopiero wtedy kontynuować migrację istniejącego wolumenu MongoDB do replica
   set, bez zmiany danych ani hasła. Potwierdzić primary i rzeczywistą transakcję.
5. Zainstalować API i web, zachować istniejące środowiska zależności, ustawić oba
   flagi MLS na true, uruchomić usługi w maintenance.
6. Odbiór loopback, syntetyczny test nowej polityki i kontrolowane otwarcie.
   Następnie publiczne health/nagłówki/pliki, nowa rozmowa MLS na telefonach,
   wiadomości/pliki, restart, rzeczywiste powiadomienia i odrzucenie legacy.

## Rollback

Rollback zachowuje aktualny replica set i wszystkie nowe zdarzenia MLS.
Przy awarii włączyć maintenance, zatrzymać writerów i użyć `rollback` z tego
samego zweryfikowanego pakietu. Narzędzie przywraca snapshot drzew aplikacji
oraz konfigurację proxy, pozostawia bazę i maintenance. Nie włączać starych
zapisów legacy po przyjęciu zdarzeń MLS. Nie odtwarzać starego dumpu do
produkcji ani nie kasować wolumenu. Wznowienie ruchu wymaga odbioru naprawy
zgodnej z już przyjętymi danymi. Zachować oba zestawy plików i dowody.
