# Etap 3 — natywny cykl życia połączeń (PR eksperymentalny)

Gałąź niezależna od PR #5: WebRTC, szyfrowanie rozmów, backend i format sygnalizacji pozostają bez zmian. Istniejący silnik React Native nadal negocjuje WebRTC. To etap przenoszenia odpowiedzialności za cykl życia usługi i akcje systemowe; nie pełny natywny silnik mediów.

## Potwierdzone w źródłach
- FCM zatrzymywał wspólny mikrofonowy Foreground Service na każde sterowanie inne niż accepted z polem locally_accepted=true, również dla innego call_id. Pole nie jest częścią bieżącego prywatnego push. Native lease ma jednego właściciela, generację i potwierdzenie po startForeground; accepted tylko ucisza alert, a terminal zatrzymuje jedynie swoją usługę.
- Start z mostu zwracał true po zleceniu usługi, zanim Android zatwierdził jej typ. Teraz pending promise rozwiązuje się po promocji; odmowa i timeout są jawnie sygnalizowane. JS nadal może utrzymać rozmowę foreground i spróbować uruchomienia usługi po wznowieniu; nie gwarantuje mikrofonu w tle po odmowie systemu.
- Przeterminowane flagi showWhenLocked / turnScreenOn / KEEP_SCREEN_ON nie były jawnie czyszczone. Zegar monotoniczny, timeout i zwykły intent przywracają flagi. Usunięto przestarzałe automatyczne dismiss keyguard; nie przełamujemy blokady systemowej. Akcja answer/decline nie jest zastępowana zwykłym powtórnym invite; pending ma limit wieku. Token intencji inicjalizowany synchronicznie.
- Nieznana akcja call_control nie kończy połączenia. Headless FCM accepted nie zapisuje fikcyjnego ENDED; zalogowany provider rozstrzyga accepted-by-other-device. Ringtone zatrzymywany tylko dla zgodnego incoming call. PushKit nadal raportuje poprawne VoIP invite natychmiast do CallKit zgodnie z wymaganiami Apple; nie zmieniono własności sesji audio iOS.

Rejestr accepted/terminal w procesie Androida jest ograniczony do 256 wpisów na mapę i 10 min. Nie jest trwałym dziennikiem; po śmierci procesu decyduje istniejąca weryfikacja backendu. Nie gwarantuje restartu WebRTC z samego systemowego serwisu.

## Testy
Z katalogu repozytorium:
    node --experimental-strip-types --test frontend/tests/native-call-stage3.test.mjs
    kotlinc frontend/android/app/src/main/java/app/ghostel/GhostelCallLifecycle.kt frontend/tests/native-call-lifecycle.kt -include-runtime -d /tmp/ghostel-call-lifecycle.jar
    java -jar /tmp/ghostel-call-lifecycle.jar

Wymagany rzeczywisty build Android z katalogu frontend/android (nie używać clean prebuild, który może nadpisać śledzony projekt). iOS potrzebuje nowego buildu z poprawionym JS. Testy na fizycznych urządzeniach: opóźnione FCM dla A podczas rozmowy B; accepted w trakcie negocjacji; duplikat answer; foreground start odmówiony przez system; blokada/odblokowanie; restart procesu; iOS CallKit answer/end/audio activation; Wi-Fi/LTE i ICE restart; sprawdzenie braku mikrofonu po zakończeniu. Weryfikuj log android_active_call_service_confirmed dopiero po promocji; nie traktuj testów Node/Kotlin jako testu systemu Android lub iOS.

Dalszy krok: pomiary na urządzeniach, native event journal z trwałym potwierdzaniem działań i właściwym powiązaniem konta, a dopiero później migracja negocjacji mediów do Swift/Kotlin. Nie dublować PeerConnection, nie zmieniać sposobu uwierzytelnienia SDP ani E2EE.
