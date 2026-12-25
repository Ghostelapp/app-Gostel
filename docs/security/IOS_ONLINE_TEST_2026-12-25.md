# iOS — klient do fizycznych testów z publicznym API

Zbudowano lokalnie konfigurację Release/development aplikacji `app.ghostel`,
wersja 1.4.56 (75), i zainstalowano na iPhonie. Publiczny adres API jest jawnie
ustawiony na `https://api.ghostel.app`. Build zawiera natywny `GhostelMLS`,
konfigurację klienta Firebase projektu `ghostel-2d728` i wbudowany JavaScript.
Nie wymaga Metro. Nie zawiera mobilnego runtime'u WASM MLS.

Weryfikacja: `BUILD SUCCEEDED`, poprawny podpis `codesign --verify --deep
--strict`, zgodny identyfikator Firebase/bundle, adres API w pakiecie oraz brak
metadanych wariantu stagingowego. Zainstalowano `app.ghostel`; diagnostyczna
aplikacja `app.ghostel.staging` nadal ma własny kontener i lokalny backend.

Artefakt tej sesji:
`.cache/mls-staging-ios-device/Build/Products/Release-iphoneos/ghostelapp.app`.
Projekt diagnostycznego wariantu zachowano w `.cache/ios-staging-native`.

Powtórzenie buildu (Xcode, Rust/native XCFramework, CocoaPods, prawidłowy
`frontend/GoogleService-Info.plist` oraz konto deweloperskie):

```sh
GHOSTEL_IOS_TEAM=<team> bash scripts/build-ios-online-test.sh
```

Skrypt zachowuje blokadę nadpisania innego wariantu i nie publikuje aplikacji.
Docelowy katalog kolejnych buildów skryptu to `.cache/ios-online-device`.

Dwa konta testowe utworzono przez publiczne API i zweryfikowano ich logowania.
Dodano je wzajemnie do kontaktów. Dane logowania pozostają w prywatnym,
ignorowanym pliku lokalnym, nie w repozytorium ani aplikacji.

Stan weryfikacji urządzeń: instalacja iPhone zakończona; automatyczny start
został odrzucony przez iOS (`Locked`), potrzebne odblokowanie telefonu.
Nie potwierdzono jeszcze logowania przez interfejs telefonu ani rozmowy.
Android nie jest widoczny w ADB.

Na VPS nie skonfigurowano kluczy serwerowych FCM i APNs VoIP. Kliencki plik
Firebase w aplikacji nie zastępuje tych kluczy. Do ich przygotowania potrzebne
jest zalogowanie właściciela projektu do Firebase i Apple Developer; oba panele
są obecnie na ekranach logowania. Nie potwierdzono dostarczania połączeń
przychodzących przy zablokowanym ekranie. Nie zmieniano konfiguracji push
serwera, nie publikowano wydania w sklepach ani nie scalano PR.
