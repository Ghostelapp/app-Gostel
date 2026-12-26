# Ghostel — etap 3B: przekazanie akcji natywnych i odłączenie UI

Zmiany są kontynuacją PR #6 (etap 3A), niezależną od eksperymentalnej natywnej integracji MLS w PR #5.

## Przepływ
- Ekran rozmowy wyświetla sesję i wywołuje jej kontrolki. Sam adres URL ani otwarcie powiadomienia nie inicjuje połączenia.
- Połączenia wychodzące z kontaktów, czatu i historii przechodzą przez `CallEngineProvider.dial`. Rezerwacja w procesie ogranicza równoległe żądania, a backend pozostaje autorytetem.
- Odebranie z CallKit, Androida lub przycisku w aplikacji trafia do wspólnego handoffu. Uwierzytelniony `GET /calls/{id}/status` sprawdza właściciela urządzenia, uczestników, kierunek, stan i metadane. Silnik startuje niezależnie od nawigacji. Tylko silnik wykonuje `POST /accept`; dopiero `accepted: true` zapisuje CONNECTING. Dalsza weryfikacja E2EE i audio pozostają w istniejącym silniku.
- Android: akcje jawne trafiają do prywatnego dziennika SharedPreferences (maks. 16, 90 sekund, tylko ID i akcja, bez nazw/treści). Peek nie usuwa zdarzenia. ACK usuwa wyłącznie konkretny event ID po przekazaniu do silnika albo rozstrzygnięciu, że zdarzenie nie jest aktualne. Błąd sieci przed handoffem pozostawia akcję do ponowienia. ACK nie oznacza jeszcze połączonego audio. Odrzucenie nie może zakończyć już odebranego połączenia.
- iOS: istniejący RNCallKeep przekazuje akcje początkowe i live; JS zapisuje intencję w AsyncStorage przed odpytywaniem backendu. Zdarzenie zakończenia czyści oczekujące odebranie; przetwarzanie batcha początkowego następuje przed handoffem. Brak uwierzytelnionego bindingu powoduje odroczenie. To nie jest natywny dziennik przed uruchomieniem JS; w tym oknie nadal polegamy na RNCallKeep.
- Android: jeśli foreground service mikrofonu nie zostanie potwierdzony, silnik zamyka rozmowę zamiast kontynuować bez gwarancji pracy w tle.

## Testy
```bash
node --experimental-strip-types --test frontend/tests/native-call-stage3*.test.mjs
```
18 testów Node, w tym mocki CallKit i handoffu, kontrole strukturalne natywnego dziennika. Kotlin/Swift, podpisany build, testy na fizycznych urządzeniach oraz pełny typecheck nie zostały wykonane w środowisku roboczym.

## Testy akceptacyjne na urządzeniach (przed scaleniem)
- iPhone ↔ Android w obie strony: aplikacja otwarta, w tle, ekran zablokowany, cold start; odbierz, mów, zablokuj, odblokuj, zakończ.
- Odbierz i natychmiast zakończ; duplikat VoIP/FCM, opóźniona kontrolka terminalna, dwa urządzenia tego samego konta, zmiana konta w czasie requestu.
- Brak sieci przy odbieraniu, wznowienie przed upływem TTL, wygaśnięcie zaproszenia, odrzucenie po zaakceptowaniu na innym urządzeniu.
- Bluetooth/słuchawki, mute, audio route i uprawnienia mikrofonu; Android 14+ — potwierdzenie FGS, iOS — faktyczna aktywacja CallKit audio.
- Android: restart procesu zanim JS potwierdzi zdarzenie, duplikaty oraz ACK starego zdarzenia po nowszym.
- Nie wykonywać czystego Expo prebuild Androida nad śledzonym projektem natywnym.

## Granice tego etapu
WebRTC nadal używa natywnego modułu react-native-webrtc sterowanego przez TypeScript, nie nowej implementacji silnika SDP/ICE w Swift/Kotlin. Nie zmieniano formatu szyfrowania ani serwera/TURN, nie potwierdzono połączeń na telefonach. Dalsza migracja sygnalizacji i peer connection do natywnego kontrolera, trwały dziennik iOS przed JS, pełne testy kompilacji i urządzeń pozostają osobnym zadaniem.
