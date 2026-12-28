> Aktualizacja: końcowe podpisane buildy to Android 67 i iOS 79.
> Zostały odebrane na telefonach, MLS uruchomiono w produkcji w trybie
> zgodności. Aktualny stan i dowody:
> [raport produkcji](PRODUCTION_MLS_2026-12-28_PL.md).
> Poniżej historyczny etap pierwszych buildów 66/78.

# Podpisane klienty MLS 1.4.58 — odbiór 28.12.2026

Android 66: APK i AAB z istniejącym kluczem wydania, cztery ABI, poprawne podpisy,
zasoby dźwiękowe i wyrównanie ZIP 16 KB. Wszystkie 54 biblioteki 64-bitowe mają
segmenty ELF zgodne z 16 KB. JS i biblioteki AAB są identyczne z odebranym APK.
AAB przyjęty przez Google z potwierdzeniem sumy; edycja pozostaje nieopublikowana.

Samsung otrzymał aktualizację identycznej zawartości z dotychczasowym podpisem
urządzenia testowego. UID, katalog danych i data pierwszej instalacji zachowane;
nie odinstalowano aplikacji. Brak fatalnych błędów startu. Po aktualizacji nowe
FCM zostało rzeczywiście wyświetlone na śpiącym, zablokowanym urządzeniu.
To odbiór ogólnego powiadomienia FCM, nie końcowy test powiadomień wiadomości MLS.

Podpisana IPA iOS 78 ma profil App Store, produkcyjne APNs, właściwe zasoby
oraz poprawny podpis. EAS potwierdził przyjęcie przez App Store Connect.
Do testu tej IPA wymagane jest udostępnienie i aktualizacja przez TestFlight.
Samo przesłanie nie oznacza pozytywnego przetworzenia ani przeglądu Apple.

Natywne biblioteki są identyczne z wcześniejszym fizycznym testem iPhone ↔ Android.
Porównanie `f93d380` z źródłami klientów tego wydania potwierdza brak zmian w
MLS client/runtime, API i e2ee; dodano jedynie nieużywany przez produkt harness.
Odrębnie należy odebrać rzeczywiste nowe aplikacje, powiadomienia i połączenia.

Pakiet z 120 przypiętymi plikami, webem, stroną, nowym APK i narzędziami
przygotowano na VPS w `/var/tmp/ghostel-mls-cutover-prepared-20261228/mls-cutover-20261228`.
Weryfikacja inventory/sum PASS. Lokalny Nginx oraz Chrome PASS, siedem testów
narzędzi wydania i osiem testów strony PASS. Nie uruchomiono przełączenia,
maintenance ani migracji MongoDB. Produkcyjne flagi MLS pozostają false.

Dowody cząstkowe są w [evidence-20261228](evidence-20261228).
Bramka nowy iOS + produkcyjne push/calls pozostaje NIEZALICZONA do odbioru.
Procedura pełnego przełączenia i rollback: [runbook](MLS_PRODUCTION_RUNBOOK_2026-12-28_PL.md).
