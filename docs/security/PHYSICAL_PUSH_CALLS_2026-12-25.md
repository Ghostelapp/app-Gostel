# Fizyczne urządzenia: push i połączenia, 25.12.2026

## Potwierdzone wyniki

- API: `https://api.ghostel.app/api`, VPS `31.3.218.251`.
- iPhone 16 Pro: zwykła aplikacja `app.ghostel`, development signing,
  APNs Sandbox, konto `test_ios_f595`; istniejąca sesja zachowana przy aktualizacji.
- O 16:24:42 UTC serwer przyjął token `voip`, źródło `pushkit`, platforma `ios`.
  Rejestracja zakończyła się `success`, bez `register_error`.
  FCM i Expo również zostały ponownie zarejestrowane. Wartości tokenów pominięto.
- Poprawka `patch-voip-push-ios.js` zachowuje silną referencję do `PKPushRegistry`
  przez czas działania aplikacji. Wcześniejsza lokalna zmienna biblioteki
  nie zapewniała takiego czasu życia przy ARC. Poprawkę uruchamia `postinstall`.
- Pełny lokalny build iOS Release, instalacja oraz uruchomienie na telefonie: PASS.
- Testy `npm run test:calls`: 21/21.
- Samsung SM-G985F, Android 13: dostęp ADB potwierdzony.
- Osobny test `app.ghostel.mls.check`: PASS, `native-jni`, 56 000 bajtów,
  dwa osobne procesy, licznik trwałego stanu 1 → 2. Test używa syntetycznych
  danych we własnym sandboxie. Nie jest testem rozmowy ani magazynu użytkownika.

## Android: wykryta awaria przy starcie

Pierwszy standalone APK `ad8a915f1a927c4786a42104565d86196c76eeda57fe71604a267548fb73a8ad`
zainstalował się, lecz zakończył proces przez SIGSEGV w Fabric:
`HostPlatformViewProps` → `RNSVGTSpanProps` → `libappmodules.so`.
Zapis diagnostyczny lokalnie: `.cache/android-startup-crash.log`.

Wariant `internal` miał `debuggable false`, CMake `RelWithDebInfo`,
lecz `matchingFallbacks = ['debug']`. Zmieniono fallback na `release`,
aby kod aplikacji i natywne zależności korzystały ze zgodnego wariantu C++.
Poprawiony APK uruchamia się na Samsungu, wyświetla ekrany logowania,
czatów, kontaktu i uprawnień. Logowanie `test_android_a0a2` oraz rejestracja
FCM zakończyły się sukcesem. Mikrofon i powiadomienia mają zgodę.
Podpis APK v2 i ZIP alignment 16 KiB sprawdzone.

APK użyty w pierwszej udanej próbie (przed poprawką profilu):
`artifacts/native-mls-2026-12-25/Ghostel-native-MLS-before-profile-fix-arm64.apk`,
SHA-256 `63ae023e59bb6160db78a3bf2813ea51d32920e1af712bbb48cb73f899551f48`.

Użytkownik potwierdził zgodność pełnych odcisków kluczy na obu telefonach.
Na Androidzie potwierdzono klucz kontaktu; ekran pokazuje `Trusted`.

## Próba rozmowy

Android → iPhone: PASS. Użytkownik potwierdził odebranie próby i dźwięk
w obie strony. Przed próbą użytkownik zablokował iPhone; CoreDevice zapisał
`passcodeRequired: true` o 17:39:54 czasu lokalnego (UTC+1).

Połączenie `34a4d1d6-4692-4c75-9e79-afb11edada02`:

| Zdarzenie | UTC |
| --- | --- |
| Start z fizycznego Androida | 16:41:52.308 |
| APNs VoIP: 1 sukces / 0 błędów | 16:41:52.733 |
| Odebranie przez konto iOS | 16:41:59.649 |
| WebRTC connected na obu urządzeniach | około 16:42:01 |
| Zakończenie po stronie Androida | 16:42:09.425 |

Obie strony zgłosiły `local_audio_enabled: true`,
`remote_audio_connected: true`, `peer_connection_state: connected`.
Końcowe statystyki diagnostyczne:

| Urządzenie | Odebrane bajty audio | Wysłane bajty audio | Utracone pakiety |
| --- | ---: | ---: | ---: |
| iPhone | 20 461 | 35 975 | 0 |
| Android | 20 297 | 23 977 | 0 |

Android zgłosił `end_call`, iPhone `peer_end`; rekord serwera ma stan `ended`,
a Android wrócił do czatu. Pomiar CoreDevice po zakończeniu wskazywał
odblokowany iPhone; nie jest to dowód utrzymania blokady przez całą rozmowę.

## Dodatkowy błąd wejścia do połączenia

Przycisk `Voice call` w profilu kontaktu prowadził do starego `/call/new`.
Nowy ekran połączenia wymaga sesji utworzonej przez `CallEngineProvider`,
więc ten przycisk kończył się komunikatem `Call unavailable or another call is active`,
bez utworzenia rekordu połączenia. Powyższą udaną próbę wywołano
z prawidłowego przycisku w nagłówku czatu.

Profil kontaktu zmieniono na `await dial(...)`, a następnie nawigację
do identyfikatora zwróconej sesji, zgodnie z czatem i historią połączeń.
TypeScript, build Androida i build iOS: PASS. Oba telefony otrzymały aktualizację,
z zachowaniem zalogowanych kont i zgód. iPhone ponownie zarejestrował PushKit,
FCM i Expo; Android ponownie zarejestrował FCM.

APK z poprawką profilu, przed poprawką okna blokady:
`artifacts/native-mls-2026-12-25/Ghostel-native-MLS-before-lock-window-fix-arm64.apk`,
SHA-256 `d9acd25115795161b3d0a3c85348acb9e4f15b2c0b3ebb3c5180a3bb6dc412d3`.
Podpis v2 i ZIP alignment 16 KiB sprawdzone ponownie po zmianie.

Do próby iOS → zablokowany Android przygotowano profil kontaktu na iPhonie.
Samsung po wygaszeniu ekranu potwierdził `deviceLocked=1` oraz keyguard `showing=true`.
Test wymaga naciśnięcia `Voice call` przez użytkownika na iPhonie;
na ostatnim odczycie serwer nie zarejestrował jeszcze takiego wywołania.
Przycisk profilu na Androidzie zweryfikowano w powtórzonej próbie poniżej.
Późniejsze wyniki kierunku iOS → Android znajdują się w kolejnej sekcji.

## Powtórzenie Android → zablokowany iPhone, 18:33 czasu lokalnego

Wynik: PASS. Próba wykonana z poprawionego przycisku `Voice call`
w profilu `Ghostel Test iOS` na fizycznym Samsungu, z aktualnym APK
`d9acd25115795161b3d0a3c85348acb9e4f15b2c0b3ebb3c5180a3bb6dc412d3`.

CoreDevice potwierdził `passcodeRequired: true` o 18:33:46 (UTC+1),
sześć sekund przed wywołaniem. Zapis:
`.cache/ios-repeat-profile-call-lock-before.json`.

Połączenie `39b30d75-7fa3-4fa8-ad15-509fff500369`:

| Zdarzenie | UTC |
| --- | --- |
| Start z profilu kontaktu na Androidzie | 17:33:52.127 |
| APNs VoIP: 1 sukces / 0 błędów | 17:33:52.556 |
| Odebranie na iPhonie | 17:34:01.930 |
| Oba klienty zgłaszają aktywne audio i WebRTC connected | około 17:34:03 |
| Ręczne rozłączenie na iPhonie | 17:34:11.841 |

Użytkownik potwierdził: „Dźwięk w obie strony, rozłączyłem ręcznie”.
Około 10 sekund rozmowy; serwer zapisuje `duration_sec: 9` oraz `status: ended`.

| Urządzenie | Odebrane bajty audio | Wysłane bajty audio | Utracone pakiety |
| --- | ---: | ---: | ---: |
| iPhone | 17 621 | 20 854 | 0 |
| Android | 18 583 | 29 887 | 0 |

Po zakończeniu Android wrócił do czatu. `dumpsys activity services app.ghostel`
zwrócił `(nothing)`: usługa aktywnej rozmowy została zwolniona.

## iPhone → zablokowany Android, 18:36–18:43 czasu lokalnego

### Pierwsza próba: FCM i audio działają, wykryty problem po zakończeniu

Przed wywołaniem Android miał `deviceLocked=1`, keyguard `showing=true`,
aplikacja `stopped=false`, a proces `app.ghostel` nie działał.
Stan zapisano w `.cache/android-reverse-call-lock-before.json`.
FCM wybudził aplikację (nowy PID 3861). Użytkownik potwierdził dzwonienie
oraz dźwięk w obie strony.

Połączenie `a6bff1de-c592-450d-a861-8a72f2e61d51`:

- Start: 17:36:59.771 UTC; FCM: 1 sukces / 0 błędów o 17:36:59.979.
- Odebranie: 17:37:06.962 UTC; oba klienty zgłosiły `connected`.
- Koniec na Androidzie: 17:37:14.937 UTC; `duration_sec: 7`.
- Android: 19 883 bajty odebrane, 28 016 wysłane, 0 utraconych pakietów.
- iPhone: 13 691 bajtów odebranych, 23 206 wysłanych, 0 utraconych pakietów.

Po rozmowie `deviceLocked=1`, lecz `mKeyguardOccluded=true` i UI czatu nadal
było widoczne. Przywilej okna przychodzącej rozmowy wygasał dopiero po
dotychczasowym limicie dwóch minut, zamiast przy zakończeniu połączenia.

### Poprawka powrotu do blokady

`MainActivity` przechowuje identyfikator rozmowy należącej do okna blokady.
Terminalne `stopForCall` zamyka tylko odpowiadające mu okno, także gdy
nie utworzono jeszcze usługi aktywnej rozmowy. Opóźniony koniec starszego
połączenia nie zamyka okna nowszej rozmowy. Przed cofnięciem flag okna
treść React jest zasłaniana istniejącą nakładką prywatności, jeśli keyguard
nadal jest zablokowany. Referencja do aktywności jest słaba.

Build Androida, instalacja, podpis APK i ZIP alignment 16 KiB: PASS.
Aktualny APK: `artifacts/native-mls-2026-12-25/Ghostel-native-MLS-test-arm64.apk`,
SHA-256 `325192d0f27cec23bd60a0483c6df82cf552037a6d6e9076cc992a074adfbb0f`.

### Retesty i ograniczenie wyniku

Próba `3224b209-802a-4d27-bfb4-98465dd37f42` o 17:41:23 UTC została odebrana,
ale nie dokończyła negocjacji mediów: zapisano ofertę i ICE, bez odpowiedzi SDP
i bez potwierdzonych bajtów RTP. Nie zaliczono jej jako udanej rozmowy.
Przyczyna tej nieudanej negocjacji pozostaje nieustalona.
Powrót do blokady zadziałał: przy końcu 17:41:56.734 UTC pierwszy odczyt
o 17:41:57.578 miał `deviceLocked=true`, `keyguardOccluded=false`.
Zapis: `.cache/android-lock-window-retest.json`.

Kolejna próba `10a411f4-3333-4d48-8ba3-2bc2f0428819`: PASS dla audio
i powrotu do blokady. Użytkownik potwierdził: „Audio działa, po rozłączeniu
wróciła blokada”.

| Zdarzenie | UTC |
| --- | --- |
| Start z iPhone'a | 17:42:46.059 |
| Odebranie na Androidzie | 17:42:49.741 |
| Oba klienty active / WebRTC connected | około 17:42:51 |
| Koniec na Androidzie | 17:42:56.343 |

Android: 9 697 bajtów odebranych i 17 702 wysłane; iPhone: 8 235 odebranych
i 13 219 wysłanych. Obie strony: 0 utraconych pakietów.
Po zakończeniu: `deviceLocked=1`, `mKeyguardOccluded=false`, keyguard
`showing=true`, fokus `NotificationShade`; brak `GhostelActiveCallService`.

Oba kierunki mają udane krótkie próby fizyczne. Nie oznacza to pełnej
stabilności: jedną próbę negocjacji mediów należy jeszcze wyjaśnić.
