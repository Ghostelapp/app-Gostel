# Ghostel — etap 3C: natywna operacja SDP, cykl negocjacji i trwały CallKit

Kontynuacja draft PR #6 (3A/3B). Brak migracji serwera, wdrożenia i zmiany formatu szyfrowania.

## Negocjacja WebRTC
- `CallPeerNegotiator` jest jedynym punktem mutacji SDP i ICE dla istniejącego PeerConnection. Nie tworzy drugiego połączenia. Na iOS i Androidzie używa bezargumentowego `setLocalDescription()`, który w zablokowanym npm pakiecie react-native-webrtc 124.0.8 tworzy i ustawia właściwy opis w natywnym libwebrtc (Objective-C/Java). Wyjściem jest faktycznie zatwierdzone lokalne SDP, nie opis sprzed zatwierdzenia. Przeglądarka zachowuje explicit createOffer/createAnswer.
- Restart ICE na telefonie wywołuje natywne restartIce, a potem natywne setLocalDescription. Ponowienie wysyłki oferty używa zatwierdzonego SDP zamiast tworzyć następną ofertę.
- Kolejka operacji jest ograniczona, pilnuje faz lokalnego/zdalnego opisu niezależnie od opóźnionych eventów signalingState i nie pozwala dokończyć operacji po zamknięciu peer. Błąd mutacji SDP zamyka peer zamiast kontynuować w nieznanej fazie. Wymagany jest aktywny track mikrofonu; nie ma cichego fallbacku do receive-only.
- Kolejka sygnałów deduplikuje wiadomości w trakcie przetwarzania, ogranicza pamięć i ignoruje stare callbacki. Zdarzenie terminalne przechodzi istniejącą walidację call ID/uczestnika, ale nie czeka za zaległą negocjacją. Sygnały przez backend pozostają szyfrowane istniejącą warstwą E2EE.

## Natywne akcje
- iOS: istniejący patch postinstall RNCallKeep 4.3.16 ma nowy dziennik bezpośrednio w CXProviderDelegate (przed wysłaniem eventu do RN); zapis atomowy w prywatnym Application Support, ochrona pliku po pierwszym odblokowaniu, katalog wyłączony z backupu. Maksymalnie 16 zdarzeń, 90 sekund ważności, tylko UUID rozmowy, UUID akcji, typ i czas. Przeterminowane wpisy nie są odtwarzane; plik jest przepisywany przy następnej operacji zapisu. Nie jest to sejf na klucze.
- Peek nie usuwa akcji. Natywne odebranie pozostaje w pliku do autoryzowanego handoffu. Terminalne zdarzenie jest przekazywane do trwałego JS outboxa kończenia, przed ACK natywnego wpisu. Zakończenie zastępuje wcześniejszą intencję odebrania tej samej rozmowy; ACK starego UUID nie kasuje nowego zdarzenia. Programowe reportEnd usuwa tylko oczekujące odebranie.
- Jeśli zapis intencji odebrania się nie powiedzie, delegat CallKit zgłasza niepowodzenie akcji, bez uruchamiania mediów. Przy nieudanym zapisie kończenia zachowany jest live event jako awaryjna ścieżka; systemowe zakończenie pozostaje możliwe.
- Android/Kotlin: dokładny event ID sprawdzany powtórnie po uwierzytelnionym zapytaniu statusu i przed handoffem/odrzuceniem. Zastąpiona akcja nie może rozpocząć starej sesji. Sprawdzenie nie jest atomową transakcją z serwerem; zdarzenie przychodzące już po handoffie przechodzi normalne zakończenie.
- iOS in-app Answer czeka na faktyczny event CallKit, zamiast równolegle wywoływać handoff. Poprzednie wersje binarne bez nowych metod nadal używają dotychczasowej ścieżki JS, dlatego do testów należy przebudować aplikacje.

## Walidacja
```bash
node --experimental-strip-types --test frontend/tests/native-call-stage3*.test.mjs
```
30 testów Node (18 z poprzednich etapów, 12 nowych). Testy obejmują mocki operacji peer, restartu, zamknięcia w trakcie opóźnionego callbacku, duplikacji, overload, replay natywnego dziennika, zastąpienia akcji i testy strukturalne. Patch sprawdzono również na dokładnym upstream commicie RNCallKeep 4.3.16 `db693d5b6a0a3c38b5d645fd53fc37801d016742` — dwukrotna aplikacja daje identyczny wynik. Stare testy `npm run test:calls` zaktualizowano do API handoffu zamiast nawigacji; nie uruchomiono ich lokalnie (brak zainstalowanego TypeScript i node_modules). Bez kompilacji Xcode/Gradle i pełnego typecheck RN.

## Weryfikacja przed wydaniem
1. W oddzielnym worktree pobrać PR #6, zainstalować lockfile (`npm ci --legacy-peer-deps` w frontend). Postinstall musi przejść bez błędu patchowania CallKeep. Wykonać także `npm run test:calls`. W Androidzie nie kasować śledzonego natywnego projektu przez clean prebuild.
2. Mac: wykonać dotychczasowe iOS prebuild/pod install, otworzyć xcworkspace, uruchomić build fizycznego iPhone'a. Android: zbudować debug/preview APK. Oba nowe binaria są konieczne.
3. Dwa urządzenia: iOS↔Android / iOS↔iOS / Android↔Android, odbieranie i odrzucanie na ekranie blokady, cold start przed JS, kill procesu, szybkie odebranie+end, retry przy utracie sieci, wygaśnięcie 90 s, konkurencja dwóch urządzeń tego samego konta.
4. Sprawdzić rzeczywiste SDP (bez ujawniania treści w logach), wybór relay TURN, obie ścieżki audio, Bluetooth, mute, swap Wi-Fi/LTE i ICE restart; brak dublowania peer i mikrofonu po zakończeniu.
5. Zweryfikować brak regresji web. Nie scalać ani publikować przed wynikami testów urządzeń.

## Zakres i ograniczenia
Natywne tworzenie/ustawianie lokalnego SDP oraz natywny dziennik iOS zostały wprowadzone; kontroler kolejki/faz, REST/WebSocket, autoryzacja, E2EE i polityka sygnalizacji nadal działają w TypeScript. To świadome wykorzystanie istniejącego, pojedynczego natywnego PeerConnection, nie pełne przepisanie protokołu do Swift/Kotlin. Pełny natywny klient sieciowy wymaga przeniesienia autoryzacji, bezpiecznego przechowywania kluczy i protokołu sygnalizacji oraz osobnej walidacji kryptograficznej. Nie potwierdzono poprawnego połączenia na rzeczywistych telefonach.
