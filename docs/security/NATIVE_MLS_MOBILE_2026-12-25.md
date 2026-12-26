# Natywny runtime mobilny MLS — 25.12.2026

Gałąź `native/mls-mobile-runtime`, oparta na etapie 3 (`250495a`).
Mobilny `RuntimeHost` wywołuje `GhostelMLS`: Swift → C ABI → Rust na iOS,
Kotlin → JNI → C ABI → Rust na Androidzie. Usunięto zależność
`react-native-webview`. Web/desktop zachowuje WASM w WebWorkerze.

Rdzeń OpenMLS, format zapieczętowanego stanu, tożsamość urządzenia,
SQLite/SecureStore i transakcyjny outbox zachowują dotychczasowe kontrakty.
Nie dodano fallbacku po błędzie natywnym. Transport sprawdza ABI, szereguje
żądania, ogranicza kolejkę i odrzuca spóźnione wyniki po timeout/close.

## Zweryfikowane

| Sprawdzenie | Wynik |
| --- | --- |
| Regresja połączeń etapów 3/4 i klienta | 57/57 |
| Transport natywny i odpowiedzi runtime | 7/7 |
| Magazyn mobilny: prawdziwy SQLite, atrapa SecureStore | 5/5 |
| Rust/C ABI: bufor, błędy, zgodność snapshotu | 4/4 |
| Rzeczywisty WASM ↔ natywny C ABI na hoście | 1/1 |
| TypeScript, checksumy WASM, zgodność obu lockfile | PASS |
| Eksport web | PASS |
| Android: standalone `internal` ARM64, podpis v2, ZIP 16 KiB | PASS |
| Biblioteki JNI: ARM64, ARMv7, x86, x86_64; ELF 16 KiB | PASS |
| iOS: XCFramework device ARM64 + simulator ARM64/x86_64 | PASS |
| Pełny build iOS Release: symulator i telefon | PASS |
| Symulator iOS: Swift/Rust, 56 KB Unicode, SQLite/SecureStore, restart | PASS; licznik 3 → 4 |
| Fizyczny iPhone: Swift/Rust, 56 KB Unicode, SQLite/SecureStore, restart | PASS; licznik 1 → 2 |

Łącznie 74 testy automatyczne oraz osobny test integracyjny symulatora.
Interop hosta sprawdza zachowanie tożsamości i snapshotów w obu kierunkach,
KeyPackage/Welcome, wiadomości, commit/zmianę epoki i nowy proces natywny.
Mobilny pakiet Android nie zawiera źródła WASM MLS; zawiera moduł Expo i JNI.
Oddzielny test APK `app.ghostel.mls.check` ograniczono do żądanych ABI.

## Artefakty i urządzenia

Lokalny APK testowy: `artifacts/native-mls-2026-12-25/Ghostel-native-MLS-test-arm64.apk`.
Jest podpisany lokalnym kluczem debug, zawiera JS i nie wymaga Metro.
Nie jest wydaniem sklepowym. SHA-256:

`325192d0f27cec23bd60a0483c6df82cf552037a6d6e9076cc992a074adfbb0f`

Podpisany build iPhone'a: `.cache/mls-staging-ios-device/Build/Products/Release-iphoneos/GhostelStaging.app`.
Zainstalowano `app.ghostel.staging` na iPhonie. Po odblokowaniu telefonu
uruchomiono natywny test dwa razy w nowych procesach. Oba wyniki to `PASS`,
`engine: native`, 56 000 bajtów Unicode, z licznikiem trwałego stanu 1 → 2.
Odczytano wyłącznie osobną bazę diagnostyczną, bez kluczy i danych użytkowników.
Później tego dnia Samsung SM-G985F (Android 13) został udostępniony przez ADB.
Osobny fizyczny test JNI przeszedł: 56 000 bajtów, dwa procesy, licznik 1 → 2.
Poprawiono też zgodność debug/release w standalone APK i potwierdzono jego
uruchomienie na telefonie, logowanie i rejestrację FCM.
Aktualny stan push i rozmów opisuje
[raport urządzeń fizycznych](PHYSICAL_PUSH_CALLS_2026-12-25.md).

Instrukcje buildów i niezależnego testu JNI:
[runtime natywny](../../crypto/ghostel-mls-native/README.md).
Test JNI używa tylko syntetycznych kluczy we własnej aplikacji testowej;
nie potwierdza działania produkcyjnego Keystore, warstwy Expo/JS ani połączeń.

Nie zmieniono produkcyjnych flag MLS, serwera ani publicznego linku APK.
Nie scalono PR ani nie opublikowano wydania. Przed wydaniem pozostają
testy fizyczne, testy push/połączeń i niezależny przegląd bezpieczeństwa.
