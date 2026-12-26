# MLS — walidacja migracji i ochrona kolejki (26.12.2026)

Kontynuacja PR #8, bez wdrożenia. Wszystkie wykonane testy sieciowe korzystały
z syntetycznych kont i lokalnego MongoDB na 127.0.0.1. MongoDB 8 nie startuje
w środowisku testowym bez sysfs CPU; użyto MongoDB 7.0.28 ze sprawdzonym
SHA-256 oficjalnego archiwum. To nie jest zalecenie aktualizacji/downgrade VPS.

## Potwierdzony dodatkowy błąd

Przed poprawką już przyjęty szyfrogram MLS można było ponownie przesłać
z nowym identyfikatorem i bieżącą sekwencją; serwer akceptował go jako nowy
event (test regresji odtworzył błąd). OpenMLS i klient nadal weryfikują kontekst
kryptograficzny; ryzyko obejmowało zanieczyszczenie kolejki dostarczania i
potencjalną odmowę usługi, nie wykazano ujawnienia treści wiadomości.

Poprawka: SHA-256 kanonicznych bajtów szyfrogramu i unikalny indeks globalny
`wire_digest` w kolekcji zdarzeń. Transakcyjna kontrola blokuje ponowne
zapisanie przyjętych bajtów, także w innym pokoju; ponowienie identycznego
żądania ten sam request_id pozostaje idempotentne. Ponowienie nie powoduje
nowego push. Klient sprawdza dodatkowo rozmowę i użytkownika w potwierdzeniu;
nie usuwa outbox przy niewiarygodnym ACK. Nie są zmieniane prymitywy OpenMLS.
Ta kontrola nie waliduje dowolnych nowych nieprawidłowych bajtów MLS na
serwerze, nie chroni też przed celowym złośliwym serwerem modyfikującym bazę;
klient musi nadal weryfikować MLS. Chroni przed powtórną akceptacją wcześniej
zapisanej postaci przez API.

## Migracja danych i wdrożenie

Startup MLS tworzy wymagany indeks i uzupełnia digest istniejących zdarzeń
bez zmiany szyfrogramu, identyfikatora, kolejności lub usuwania historii.
Jeżeli dane zawierają wcześniej przyjęte duplikaty, start zatrzymuje się;
zdarzeń nie kasować automatycznie. Przed produkcją obowiązkowo kopia i test
migracji na odtworzonej kopii oraz czas migracji; opróżnić wszystkie stare
workery przed włączeniem MLS, aby nie mogły zapisywać zdarzeń bez digestu.
Unikalny indeks globalny musi być możliwy na rzeczywistej topologii MongoDB
(w szczególności sprawdzić klucz shardingu, jeżeli kolekcja jest shardowana).
Brak dostępu do VPS nie pozwala potwierdzić tej topologii. Nie zmieniono
ustawień produkcyjnych `MLS_ENABLED` ani `MLS_REQUIRE_FOR_MESSAGES`.

Buildy staging i profil EAS staging wymuszają politykę MLS-only, nadal bez
produkcyjnych powiadomień. Przed aktywacją produkcji należy zweryfikować
urządzenia i rozwiązać ograniczenia jednorazowych/znikających wiadomości,
stałego rosteru i lokalnej historii (patrz instrukcja cutover PR #8).

## Wyniki lokalne

- 14 testów rzeczywistych WASM + TypeScript + FastAPI + MongoDB replica set,
  m.in. replay w tym samym i innym pokoju, ponowienie ACK, brak dodatkowego
  push, migracja starych zdarzeń, wznowienie po błędzie, grupy, reakcje,
  odwołane urządzenia/sesje oraz nieuprawnione usunięcie.
- Pełny backend staging: logowanie, sesje, kontakty, aktywacja MLS, wymiana,
  restart, zaszyfrowany załącznik i odrzucenie legacy przed/po aktywacji.
  Zweryfikowano również 14 istniejących syntetycznych zdarzeń na dysku.
- 99 testów backendu, 44 Node security/MLS/calls, 48 lifecycle/native transport.
- `npm ci` z lockfile, pełny TypeScript `--noEmit` i checksum runtime WASM OK.
- Eksport Expo `--platform all` z `APP_VARIANT=staging`, osobnym loopback API,
  `EXPO_STAGING_NO_PUSH=1` oraz `EXPO_PUBLIC_MLS_REQUIRE_FOR_MESSAGES=1`
  zakończony pomyślnie (iOS/Android Hermes + web statyczny). Nie są to
  podpisane binarne APK/IPA ani test urządzeń.
- CI rozszerzono o prawdziwy MongoDB i pełny staging smoke. CI na GitHub
  pozostaje do sprawdzenia (wcześniej blokada rozliczeniowa).
- Testy fizyczne iOS/Android, realny push, CallKit, PushKit, WebRTC/TURN,
  binarne podpisane buildy i niezależny audyt pozostają bramkami produkcji.
