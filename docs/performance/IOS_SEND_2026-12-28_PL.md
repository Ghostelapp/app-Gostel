# Wysyłanie na iPhonie — poprawka wydajności 28.12.2026

Zakres: zgłoszone opóźnienie wysyłania wiadomości i plików na iPhonie.
Produkcja nie wykazuje przeciążenia CPU/RAM. Trzy odczyty API w pomiarach
HTTPS z Maca trwały około 140–175 ms. Nie jest to pomiar sieci telefonu ani
pomiar całej operacji wysyłania.

## Zmiany

1. Dekoder Base64 używa bezpośrednio tablicy bajtów o znanej długości.
   Usunięto powiększanie zwykłej tablicy, wielokrotne wyszukiwanie alfabetu
   oraz ponowne kodowanie całego wejścia. Ścisła walidacja alfabetu,
   paddingu i zerowych bitów paddingu pozostaje. Format danych nie zmienia się.
2. Wysłanie MLS przechodzi od razu do istniejącego chronionego klienta MLS,
   który sprawdza zatwierdzenie pokoju wewnątrz kolejki stanu. Usunięto dwa
   nadmiarowe pełne odczyty/dekryptowania vaultu poprzedzające tę samą kontrolę.
   Szyfrowanie załącznika nadal samodzielnie sprawdza zatwierdzenie;
   usunięto jego powtórzenie w UI dla MLS.

3. Załączniki MLS korzystają z tego samego szybszego dekodera przy szyfrowaniu
   i otwieraniu. Starszy format załączników ma zachowaną obsługę. Test 1 MB
   potwierdza odtworzenie identycznych bajtów i odrzucenie uszkodzonego pliku,
   niepoprawnego nonce oraz braku zatwierdzenia urządzeń.

Nie zmieniono protokołu, algorytmów szyfrowania, generowania kluczy, trwałości
outboxu, potwierdzania serwera ani zapisu SecureStore/SQLite. Nie dodano
niepotwierdzonych wiadomości do historii i nie przywrócono legacy fallback.

## Pomiary i odbiór

Dane były syntetyczne. JavaScriptCore na Macu, 1 MB: przed zmianą odczyty
177/164/136/134/139 ms, po zmianie 29/3/5/3/4 ms. To około 4 ms zamiast
139 ms dla mediany tego fragmentu pracy. Nie jest to obietnica identycznego
przyspieszenia całej wysyłki na iPhonie. Node również potwierdził znaczący
spadek kosztu dekodowania. Koder Base64 pozostawiono bez zmian.

Testy: wszystkie jedno- i dwubajtowe wartości, niekanoniczny padding, błędny
alfabet i duże dane do 10 MB; regresje UI wysyłania; native vault z awariami
przed/po zapisie anchoru; restart, zgubione ACK i ponowne wysyłanie; pełna
wymiana WASM/TypeScript/FastAPI/MongoDB na świeżej lokalnej bazie.
Szczegóły: [tests.json](evidence-20261228/tests.json). TypeScript PASS.

Poprawkę przygotowano jako iOS 1.4.58 (80), wymagający instalacji aktualizacji
przez TestFlight. Android pozostaje na 67, serwer na globalnej polityce MLS.
Końcowy pomiar czasu całej wysyłki na fizycznym iPhonie pozostaje do wykonania
po instalacji builda 80. Nie usuwaj aplikacji ani jej danych przy aktualizacji.
