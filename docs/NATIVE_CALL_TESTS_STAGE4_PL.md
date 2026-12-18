# Ghostel — etap 4: regresja i testy na urządzeniach

## Wyniki automatyczne
Punkt wyjścia PR #6: 22d4b87eb077a63eca3eae44f70bfcb061b15861.
- 30/30 dotychczasowych testów przeszło (Node 24, mocki granic natywnych i testy strukturalne).
- Nowe testy odtwarzają wyścigi AsyncStorage: cleanup starej rozmowy kasuje nową, odczyt przeterminowanej rozmowy kasuje nową, równoległe zakończenia tracą jeden identyfikator, opóźniony zapis przywraca rozmowę zakończoną. Dodatkowy test chroni ważny cache przy błędzie zapisu podczas przycinania TTL.
- Po poprawce: 36/36. Operacje na obu kluczach są kolejkowane w jednym kontekście JS, odczyt i zapis respektują cache zakończonych rozmów. Nie jest to blokada między niezależnymi procesami JS ani transakcja z serwerem.
- Nie wykonano legacy npm run test:calls: w środowisku testowym nie ma TypeScript/node_modules. Nie wykonano kompilacji iOS/Android ani rzeczywistej próby TURN/E2EE.
- GitHub Actions run 50173858477: trzy joby zakończyły się przed uruchomieniem kroków (runner_id=0). To nie jest wynik testów kodu; sprawdzić konfigurację Actions/limity na GitHub.


## Podsumowanie końcowe testów offline (18.12.2026)
Zweryfikowany kod aplikacji: `acd97cd0064e3352cf19749a82e88951db0c2273`.
- Frontend: 36/36, ponowne uruchomienie całej serii. 6 nowych testów, 5 z nich odtwarzało błędy przed poprawką.
- Backend: 51/51 testów offline z rzeczywistych modułów i wybranych funkcji API (mocki bazy, autoryzacji i transportu; bez startu MongoDB i bez połączenia z produkcją). 23 stany i sygnalizacja rozmów, 4 prywatność push, 12 WebSocket, 6 limity HTTP, 6 MFA.
- Razem: **87/87 wykonanych testów**, nie jest to liczba zaliczonych testów end-to-end.
- Ponowny Actions run 50185665426: 3 joby z wynikiem failure, runner_id=0, 0 wykonanych kroków. Przyczyna niedostępności runnera nie została potwierdzona. Do workflow dodano osobny backend-offline i możliwość ręcznego uruchomienia.
- Nie wykonano testów legacy klienta (brak TypeScript), testu Kotlin (brak kompilatora), kompilacji binariów, prób na urządzeniach, rzeczywistego TURN, weryfikacji E2EE mediów, integracji z MongoDB i dostawą push.
- Decyzja: zakończono dostępny zakres offline. **NO-GO do wydania** do momentu zaliczenia pozostałych krytycznych prób; PR pozostaje otwarty w trybie draft. Nie scalono i nie wdrożono.

Powtórzenie testów offline z katalogu głównego repozytorium (Node 24, Python 3.12):
```bash
node --experimental-strip-types --test frontend/tests/native-call-stage*.test.mjs
python -m unittest discover -s backend/tests -p 'test_*_unit.py' -v
```

## Przygotowanie
Oddzielny worktree z gałęzi native/call-lifecycle-stage3, Node 24 dla testów:
```bash
git fetch origin native/call-lifecycle-stage3
git worktree add --detach ~/ghostel-stage4 origin/native/call-lifecycle-stage3
cd ~/ghostel-stage4/frontend
npm ci --legacy-peer-deps
node --experimental-strip-types --test tests/native-call-stage*.test.mjs
npm run test:calls
```
Zachować istniejące pliki konfiguracji Firebase/podpisywania poza Gitem, jeśli wymagane. Nie kopiować sekretów do raportów. Profil staging w bieżącym eas.json wyłącza push; nie jest odpowiedni do pełnego testu PushKit/FCM bez osobnej konfiguracji. Preferować izolowany backend i testowe konta z działającymi prawidłowymi push. Domyślne API jest produkcyjne — jeśli świadomie testujemy na nim, wyłącznie dedykowane konta. Nie wdrażać zmian serwera na potrzeby prób bez zgody.

iOS na Macu: npm run ios:prebuild, następnie w ios pod install, otworzyć xcworkspace, wybrać istniejący Team, fizyczny iPhone i Release dla samodzielnego buildu (bez Metro). Android: w android ./gradlew :app:assembleRelease wymaga własnego skonfigurowanego podpisu release. Alternatywnie :app:assembleDebug i Metro dla testów wstępnych; testy zamkniętego procesu wykonywać na samodzielnym APK. Nie wykonywać clean prebuild Androida (śledzony kod natywny). Nie usuwać istniejącej instalacji, jeżeli podpis APK się różni — może to usunąć klucze i dane.

## Macierz odbioru — wszystkie przypadki pozostają NIEZWERYFIKOWANE
Wykonać w obu kierunkach iOS↔Android, a następnie iOS↔iOS i Android↔Android, jeżeli dostępne.
| ID | Próba | Warunek zaliczenia |
|---|---|---|
| D01 | Obie aplikacje otwarte | Jeden ekran rozmowy, dwukierunkowe audio |
| D02 | Odbiorca w tle | Jedno powiadomienie, odbiór i rozmowa |
| D03 | Odbiorca zablokowany | Odbierz z systemowego ekranu, audio w obie strony 60 s |
| D04 | Odrzuć na blokadzie | Dzwoniący przestaje dzwonić, brak mikrofonu |
| D05 | Odblokuj podczas dzwonienia | Brak zniknięcia lub powtórnego dzwonienia |
| D06 | Proces nieaktywny, system może go wznowić | Natywny push i handoff bez podwójnego peer; odrębnie notować wymuszone zatrzymanie przez użytkownika |
| D07 | Odbierz i natychmiast zakończ | Brak wznowienia starego połączenia, mikrofon zwolniony |
| D08 | Anuluj u dzwoniącego przed odbiorem | Odbiorca bez fantomowego połączenia |
| D09 | Zmiana Wi-Fi na LTE, potem odwrotnie | Kontrolowany reconnect, audio wraca lub jawny timeout |
| D10 | Połączenie na różnych sieciach i wymuszone relay w kontrolowanej konfiguracji | Wybrany kandydat relay w stats, działające audio |
| D11 | Dwa urządzenia jednego konta odbierają jednocześnie | Jedna zaakceptowana sesja, reszta sprzątnięta |
| D12 | Kolejne połączenie natychmiast po zakończeniu | Stary cleanup nie wpływa na nowy call ID |
| D13 | Brak uprawnień mikrofonu / powiadomień | Czytelny błąd, bez fałszywego ACTIVE |
| D14 | Mute, głośnik, słuchawki/Bluetooth | Poprawny routing, po end audio oddane systemowi |
| D15 | Weryfikacja E2EE i autoryzacji na środowisku testowym | Poufna sygnalizacja, odrzucenie obcych/starych/zmodyfikowanych wiadomości; osobna weryfikacja mechanizmu szyfrowania mediów, bez wnioskowania z samego TURN/DTLS |
| D16 | Web↔telefon | Brak regresji po zmianach SDP |
| D17 | 10 powtórzeń D03 i D07 na każdej platformie | Żadnego zniknięcia, duplikacji ani osieroconego mikrofonu/FGS |
| D18 | Logout lub zmiana konta w trakcie handoffu | Brak startu mediów dla starej tożsamości |

Raport: ID testu, kierunek, modele i wersje OS, commit, build, sieć, status PASS/FAIL, czas, zanonimizowane logi. Nie zapisywać tokenów, pełnego SDP, kandydatów ICE, kluczy, audio ani danych kontaktów. Nie scalać ani publikować przed zaliczeniem przypadków krytycznych i rozstrzygnięciem pozostałych.
