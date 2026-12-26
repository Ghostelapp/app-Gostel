# Wygaszenie legacy E2EE — replay (26.12.2026)

Starszy `nacl-box-v1` uwierzytelnia szyfrogram wobec określonej pary kluczy,
nie wiąże go kryptograficznie z identyfikatorem wiadomości, rozmową ani czasem.
Nie można naprawić już wysłanych szyfrogramów przez edycję bazy. Nie dodajemy
własnego protokołu; korzystamy z istniejącej integracji OpenMLS.

## Bramka przełączenia

- Backend: `MLS_ENABLED=true` i `MLS_REQUIRE_FOR_MESSAGES=true` we wszystkich
  procesach; błędna kombinacja zatrzymuje start. POST `/messages` oraz wspólny
  zapis legacy odrzucają nowe szyfrogramy niezależnie od rozmowy. Endpoint
  historii pozostaje dostępny; nie zmieniamy ani nie usuwamy danych; zdarzenia
  systemowe nadal mogą być zapisywane, ale nie są uwierzytelnioną wiadomością.
- Klient: zbudować web/desktop/iOS/Android z
  `EXPO_PUBLIC_MLS_REQUIRE_FOR_MESSAGES=1` (Expo inlining). Wtedy nawet
  odpowiedź serwera próbująca wyłączyć wymaganie MLS nie umożliwi wysyłania
  legacy ani automatycznego wyświetlania jego historii. Nie używać starych
  buildów po przełączeniu. MLS doweryfikowuje urządzenia i kontekst zdarzenia.
- W trybie strict lub w pokoju MLS archiwum jest ukryte domyślnie. Użytkownik
  może je wyświetlić na żądanie z ostrzeżeniem, że kontekst nie jest
  uwierzytelniony. Nie przedstawiamy go jako bezpiecznych nowych wiadomości.
  Nie gwarantujemy autentyczności archiwum, nawet jeśli szyfrogram się otwiera.
  Podgląd listy czatów i WebSocket nie odszyfrowują go automatycznie w trybie
  strict. Poza strict starsze klienty nadal mają ryzyko replay.
- Staging uruchamia oba backendowe przełączniki. Domyślna konfiguracja wydania
  pozostaje w trybie kompatybilności, aby nie zatrzymać całej komunikacji
  przed przygotowaniem MLS. To **nie jest jeszcze pełna naprawa produkcji**.

## Przed przełączeniem produkcji (obowiązkowe)

1. Potwierdzić MongoDB replica set/sharded cluster, poprawność indeksów,
   kopie i przywracanie danych, natywne runtime MLS, zweryfikowane urządzenia
   i właściwe klucze (nie migrować automatycznie zaufania).
2. Testy integracyjne na stagingu (w tym replay, downgrade, reconnect,
   tekst, załącznik, głos, wielu odbiorców, rotacja epoki); testy na fizycznych
   iOS/Android i web/desktop. Sprawdzić WebRTC, PushKit, CallKit, WS i TURN.
   Kod sygnalizacji rozmów i klucze rozmów telefonicznych nie są zmieniane.
3. MLS dziś wymaga weryfikacji rosteru urządzeń, aktywacji przez twórcę
   pokoju i nie obsługuje jednorazowego wyświetlania ani legacy znikających
   wiadomości. Wymaga to decyzji produktowej przed wyłączeniem legacy.
   Nie przymuszać użytkowników do kasowania historii ani kluczy. Zapewnić
   aktualizacje wszystkim klientom i jawny plan dla pokoi bez gotowego MLS.
4. Zbudować i sprawdzić strict klienty, opróżnić stare procesy i włączyć
   bramkę backendu globalnie dopiero po migracji. Wyłączenie bramki przywraca
   podatną ścieżkę i nie jest bezpiecznym długotrwałym rollbackiem.
5. Testy fizyczne oraz potwierdzenie odrzucenia legacy przez faktyczny backend.

Walidacja lokalna: test bazowy odtworzył replay. 58 backendowych testów
(4 nowe) oraz 44 Node, 48 transport/native MLS; checksum WASM zgodny.
Pełny typecheck/build mobilny, rzeczywiste MongoDB, Rust/OpenMLS i fizyczne
urządzenia nie zostały potwierdzone w tym środowisku. Nie wdrożono zmian.
