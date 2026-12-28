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

## Weryfikacja podpisanego pakietu

Archiwum i eksport iOS 80 zakończyły się powodzeniem. Podpis dystrybucyjny,
profil App Store, produkcyjne powiadomienia i wyłączone debugowanie są poprawne.
Pakiet zawiera zoptymalizowany dekoder; ponowna kompilacja zweryfikowanego
bundla do Hermes daje bajtowo identyczny kod jak w IPA. Pomiar JavaScriptCore
powyżej jest pomocniczym testem lokalnym, nie pomiarem silnika Hermes na telefonie.

Dowody: [podpis](evidence-20261228/ios80-signature-verification.json),
[zgodność kodu](evidence-20261228/ios80-source-verification.json).

Przy odbiorze na iPhonie: zaktualizować do 80 bez usuwania aplikacji; w tej
samej rozmowie wysłać kilka krótkich tekstów i ten sam plik 1–5 MB. Sprawdzić
czas od naciśnięcia przycisku do potwierdzenia, odbiór po drugiej stronie
oraz ponowne otwarcie załącznika po restarcie. Rzeczywisty czas całej wysyłki
zależy też od wielkości pliku i połączenia sieciowego.

## Dystrybucja i wycofanie

Apple przyjęło podpisany pakiet 80. Identyfikator przesłania EAS:
`bb4343cd-35d4-4544-bcf9-6d445b1e6083`; identyfikator przetwarzania Apple:
`4a077a88-96b1-4543-8f4a-a755378428c8`. Zewnętrzna beta 79 pozostaje
bez zmian do odbioru poprawki wydajności na fizycznym telefonie.

Poprawka nie wymaga wdrożenia serwera ani migracji danych. Przy regresji
wstrzymać dystrybucję 80 i przygotować kolejny numer kompilacji ze źródeł
79. Zachować aplikację, konta i lokalny magazyn MLS; nie usuwać danych,
nie cofać epok MLS ani globalnej polityki serwera. Format wiadomości i plików
pozostaje zgodny z 79 oraz Androidem 67.

Apple zakończyło przetwarzanie: `VALID`, testerzy wewnętrzni:
`IN_BETA_TESTING`. Wersja 80 jest dostępna do aktualizacji w TestFlight.
Nie została przekazana do zewnętrznej recenzji bety. Apple podało wyłącznie
ostrzeżenie o wymaganiu nowszego SDK od kwietnia 2027; aktualne przesłanie
zostało przyjęte. [Potwierdzenie Apple](evidence-20261228/ios80-testflight.json).
Odbiór rzeczywistej szybkości na iPhonie pozostaje otwarty.
