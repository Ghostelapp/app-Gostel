# Natywny MLS — etap 2, wyłącznie izolowany staging

W PR #5 dodano opcjonalny lokalny moduł Expo SDK 54 (Swift/Kotlin).
Domyślnie działa dotychczasowy WebView/WASM; produkcyjny backend i format danych
nie są zmieniane. Web/desktop zachowują WebWorker. Gdy wybrany natywny
moduł nie jest dostępny lub zgłasza błąd, nie wolno ponawiać operacji przez WASM.
JS serializuje żądania, sprawdza ABI, blokuje kolejkę po timeout i odrzuca
spóźnione odpowiedzi. Stan nadal zapisuje istniejący SQLite/SecureStore vault.

## Próba lokalna

Wymaga świeżego checkoutu gałęzi PR #5, osobnego backendu staging
i kont wyłącznie syntetycznych. Nie instalować na produkcyjnym identyfikatorze.
Najpierw zbudować i sprawdzić artefakty według
[README](../../crypto/ghostel-mls-native/README.md).
Testy Rust/Swift/Kotlin, autolinking i podpisane aplikacje nadal wymagają
toolchainów oraz fizycznych urządzeń. Nie używać niezweryfikowanych binariów.

Z katalogu repozytorium (wybrać jeden system w osobnym checkout):

    node scripts/stage-native-mls-module.cjs ios crypto/ghostel-mls-native/GhostelMLSNative.xcframework

Lub dla Androida podać katalog z libghostel_mls_jni.so w podkatalogach
architektur, np. arm64-v8a (tylko architektury zbudowane i zweryfikowane).
CMake z etapu 1 tworzy plik .so; skopiować go do lokalnego jniLibs/arm64-v8a/.
Budować wyłącznie odpowiednią architekturę (np. -PreactNativeArchitectures=arm64-v8a)
albo przygotować artefakty dla wszystkich platform docelowych.

    node scripts/stage-native-mls-module.cjs android /ścieżka/do/jniLibs

Następnie w Terminalu ustawić:

    export APP_VARIANT=staging EXPO_PUBLIC_APP_VARIANT=staging
    export EXPO_PUBLIC_GHOSTEL_NATIVE_MLS=1 EXPO_PUBLIC_MLS_SELF_TEST=1
    export EXPO_STAGING_NO_PUSH=1 EXPO_SKIP_FIREBASE_IOS=1
    export EXPO_PUBLIC_BACKEND_URL=https://TWOJ-IZOLOWANY-BACKEND-STAGING
    cd frontend
    npm ci --legacy-peer-deps

Sprawdzić wynik config i autolinking. W świeżym checkout wygenerować natywny
projekt odpowiedniej platformy (nie uruchamiać ios:prebuild wymagającego
produkcyjnego Firebase):

    npx expo config --type public
    npx expo prebuild --clean --platform ios

Analogicznie dla Androida użyć --platform android. Następnie lokalny build
Xcode / Android Studio dla staging, nie TestFlight/Play produkcyjnych.
Wersja bez push służy wyłącznie testom MLS, nie testom połączeń.
W logu GHOSTEL_MLS_NATIVE_CHECK oczekiwany jest wynik PASS opisujący także
typ silnika (native, wasm albo blocked). Ponowić po restarcie i potwierdzić
tożsamość/persistedRuns.

Konfiguracja odrzuca próbę buildu zwykłego z obecnym wygenerowanym modułem.
Artefakty są ignorowane przez git; nie uruchamiać zdalnego buildu EAS z tym
modulem bez świadomego przygotowania procesu pakowania i weryfikacji SHA.
Usunąć wygenerowane pliki tylko we własnym checkout testowym lub użyć świeżego
checkoutu do zwykłych buildów.

## Testy niezależne od narzędzi mobilnych

    node --experimental-strip-types --test frontend/tests/native-mls.test.mjs

Testy wykorzystują atrapy modułu i sztuczne pliki artefaktów; nie zastępują
kompilacji Rust, autolinkingu, testów podpisania, realnego natywnego MLS,
testów zgodności WASM/native ani niezależnego audytu kryptograficznego.
