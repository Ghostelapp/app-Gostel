# Ghostel — audyt połączeń (2026-12-17)

Przegląd statyczny gałęzi main (d38b326250711f00566acf6fffcee028927ab88c).
Zmiany przygotowano na osobnej gałęzi, bez wdrażania i bez scalania.

## Zakres

- Klient: ekran call/[id], globalny IncomingCallProvider, callManager, callState,
  incomingCallStore, ws, api, E2EE, WebRTC, ringback, CallKeep, PushKit,
  WebRTC audio session, FCM background, Android notification/service.
- Backend: start/ring/accept/status/end/decline/cancel/timeout, sygnały REST/WS,
  kontrolne powiadomienia, model stanu, ICE/TURN, autoryzacja sesji.
- Natywne ścieżki: plugin PushKit i poprawki CallKeep iOS, Android manifest i
  GhostelActiveCallService/GhostelCallNotificationModule.

## Najważniejsze ustalenia i zmiany

| Priorytet | Ustalenie | Zmiana |
|---|---|---|
| P0 | PeerConnection i mikrofon zależały od montowania ekranu Expo Router | Root CallEngineProvider utrzymuje odrębny host i sesję; UI jedynie zleca start i renderuje snapshot. Native RTCView także pozostaje w hoście. |
| P0 | Sygnały REST i WS mogły mutować SDP równolegle; ID było oznaczane przed sukcesem | Jedna kolejka na rozmowę; odłożone lub nieudane sygnały mogą być przetworzone ponownie; brak nakładania okresowych fetchy w danej instancji efektu. |
| P0 | Nieistniejący call_id mógł być autoryzowany przez conversation_id; klient mógł nadać fałszywą nazwę zdarzenia terminalnego | Wymagana rzeczywista rozmowa, odpowiednia rola, stan zaakceptowany dla mediów, zgodność sesji urządzenia; serwer buduje kopertę według allowlisty. REST i WS wywołują tę samą funkcję zapisującą sygnały. |
| P0 | Surowe call:reject/end/cancel mogły wyprzedzić lub ominąć właściwą zmianę stanu | Backend najpierw wykonuje autorytatywną, atomową zmianę stanu; spóźniona odmowa/anulowanie po akceptacji nie kończy rozmowy. |
| P0 | Timeout mógł przegrać wyścig z accept, a mimo to rozesłać koniec | Warunek aktualizacji zawiera answered_at=null; broadcast tylko po skutecznej zmianie. Status terminalny ma pierwszeństwo nad ostatnim stanem klienta. |
| P0 | Android FGS deklarował phoneCall, mimo usunięcia MANAGE_OWN_CALLS | Typ microphone, brak nieuprawnionego fallbacku do typów manifestu, START_NOT_STICKY. Stop jest powiązany z ID rozmowy również w headless FCM; stare zdarzenie nie powinno zatrzymać nowej rozmowy. |
| P1 | 45 s obejmowało dzwonienie i negocjację; ICE restart mógł ruszyć podczas początkowej negocjacji | Osobny deadline 35 s po accept; początkowa negocjacja nie uruchamia restartu po 3 s. Ponowne połączenie raportuje active. |
| P1 | Oznaczenie connected po samym ICE; ryzyko zdublowanego audio elementu przeglądarki | Wymagany transport i lokalna/zdalna ścieżka audio; ponowne użycie elementu audio. To nie jest pomiar rzeczywistej słyszalności. |
| P1 | Każdy SDP/ICE ponownie rejestrował tożsamość E2EE na backendzie | Używana jest istniejąca lokalna tożsamość; brak generowania nowej podczas rozmowy. Nowa koperta szyfruje identyfikator rozmowy, typ i kierunek. |
| P1 | Błąd w zapisie sygnału po ustawieniu lokalnego SDP; duplikaty z API/WS | Retry tego samego zaszyfrowanego payloadu i ID, ponowne użycie istniejącego lokalnego offer. Scoped unique index sygnałów (call/from/to/id), odczyt pierwszego zapisanego payloadu. Czas zapisu nadawany przez serwer. |
| P1 | Odpowiedź własnego CallKit mogła zostać uznana za odbiór na innym urządzeniu po utracie referencji React | Weryfikacja trwałego znacznika lokalnej akceptacji. Aktywne połączenie jest odczytywane również po zestawieniu mediów. |
| P1 | TURN relayAvailable zawsze true, nawet przy konfiguracji STUN-only | Wartość wyliczana na podstawie URL-i; nie jest testem łączności z relayem. |
| P2 | WebSocket: brak kolejnego podejścia przy pustym ticket, stary callback socketu mógł wyczyścić nową referencję | Retry braku ticketu, kontrola tożsamości socketu, obsługa wyjątków asynchronicznych callbacków. |

## Przepływ po zmianach

1. Backend tworzy rozmowę dla dwuosobowej konwersacji i generuje identyfikator UUID.
2. Push/WS informują urządzenie odbierające. PushKit raportuje CallKit natywnie,
   FCM na Androidzie dostarcza data-only; odtworzenie po odblokowaniu sprawdza backend.
3. Accept zostaje zatwierdzony przez backend z przypisaniem sesji urządzenia.
4. Root CallEngineProvider utrzymuje host mediów; ekran nie jest właścicielem WebRTC.
   Host sprawdza status, klucze rozmówcy i audio session, pobiera mikrofon oraz ICE.
5. Caller wysyła ofertę po akceptacji i bootstrapie; zaszyfrowane offer/answer/ICE
   są trwale zapisywane, przekazywane WS i odczytywane awaryjnie przez REST.
   Kolejka szereguje mutacje i deduplikuje udane przetworzenie.
6. Connected wymaga transportu i lokalnej/zdalnej ścieżki audio. Stan terminalny
   albo ręczne zakończenie zatrzymuje media i odpowiedni native call ID.
7. Utrata połączenia po zestawieniu uruchamia ograniczoną próbę ICE restart.

## Weryfikacja w tym środowisku

- `npm ci --ignore-scripts --legacy-peer-deps`, `npm run postinstall`.
- `npm run test:calls`: 21 testów Node, 0 błędów (test migracji SecureStore
  zawiera warunek darwin i na Linuxie nie wykonuje testu Swift).
- `npx tsc --noEmit`: bez błędów.
- `python -m unittest discover -s backend/tests -p 'test_*_unit.py'`: 51 testów, 0 błędów.
- Bezpośrednie wykonanie 2 testów payload APNs i 3 testów payload FCM: zaliczone.
  Pytest nie był zainstalowany; uruchomiono same funkcje testowe bez fixture'ów.
- Zaktualizowana testowa ścieżka WS integracji wymaga teraz faktycznego start/accept,
  zamiast fikcyjnego TEST_CALL_ID. Testy integracyjne z MongoDB/serwerem nie były uruchomione.
- Nie wykonano kompilacji Android/iOS ani testów na fizycznych urządzeniach.

## Pozostałe ryzyka / warunki dopuszczenia

- Root host zabezpiecza przed odmontowaniem UI, nie zapewnia wykonywania JS po
  zabiciu procesu przez OS. PushKit/CallKit oraz Android FGS muszą zostać sprawdzone
  na urządzeniach. Nie ma gwarancji odebrania po force-stop (Android) lub w każdej
  sytuacji po force-quit (iOS).
- Dwustronne audio, Bluetooth, przerwanie przez zwykły telefon, faktyczna aktywacja
  sesji AVAudioSession i rzeczywisty mikrofon FGS wymagają testów natywnych.
  JS może potwierdzić żądanie uruchomienia FGS, ale nie jest to dowód, że system
  uruchomił usługę pomimo ograniczeń uprawnień while-in-use.
- Publiczny TURN jest best-effort; na stagingu i produkcji należy zweryfikować
  prywatną konfigurację TURN, UDP oraz TCP/TLS 443, rotację poświadczeń i transfer audio.
  Obecny klient zachowuje dotychczasową politykę preferowania relay na mobile i
  fallback STUN bez relay. Bez relay rozmówcy mogą widzieć adresy IP.
- Nowe szyfrowane powiązanie sygnału z rozmową/typem/kierunkiem nadal dopuszcza
  legacy ciphertext bez call_context w celu zgodności ze starszymi klientami.
  Po aktualizacji obu sklepów zablokować legacy format; pełny audyt kryptografii
  WebRTC/DTLS-SRTP i zarządzania tożsamościami pozostaje osobnym zadaniem.
- ICE restart korzysta z istniejącego modelu offer/answer; brak jawnego identyfikatora
  generacji ICE i potwierdzania/stronicowania sygnałów. Długotrwałe reconnecty,
  utrata WS między workerami, replay i kolejność ICE wymagają testów obciążeniowych.
- Przechowywanie sygnałów jest czyszczone przy kolejnych zapisach; wskazana
  migracja do TTL MongoDB i weryfikacja indeksów, szczególnie istniejących duplikatów.
- Globalny host odrzuca drugi start lokalnie. Backend nadal blokuje konkurencję
  w ramach konwersacji, ale nie stosuje globalnej atomowej blokady na uczestnika
  przez różne konwersacje. Wskazane osobne rozwiązanie heartbeat/lease i busy,
  żeby nie blokować użytkowników po awarii procesu.
- Zmiana Android native module (stop z callId) wymaga nowej kompilacji aplikacji,
  nie samego OTA JS. Backend i nowe buildy trzeba przetestować razem; nie wdrażać
  wprost na produkcję bez sprawdzenia starszych klientów.

## Macierz testów ręcznych przed wdrożeniem

Dla iOS→iOS, Android→Android, iOS→Android i Android→iOS:
- otwarta aplikacja, tło, zablokowany ekran, cold start; odebranie bez odblokowania
  i odblokowanie w trakcie rozmowy; odrzucenie i anulowanie przed odebraniem;
- dwustronny dźwięk, mute i głośnik z UI i CallKit, Bluetooth;
- Wi-Fi/Wi-Fi, LTE/LTE, Wi-Fi/LTE, przejście Wi-Fi→LTE i powrót, TURN-only;
- odbiór na dwóch urządzeniach jednego konta, jednoczesny accept/decline/timeout;
- nieaktywny WS, wolny REST, duplikacja sygnałów, rozłączenie i następna rozmowa;
- 30-minutowa rozmowa w tle, brak pozostawionego mikrofonu i usługi po zakończeniu.

Wersja wymaga review, testów staging i urządzeń przed scaleniem/produkcją.
