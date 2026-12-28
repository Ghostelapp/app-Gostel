# Globalne wymuszenie MLS — produkcja, 28.12.2026

Wdrożenie zakończone. `MLS_ENABLED=true` i `MLS_REQUIRE_FOR_MESSAGES=true`.
Produkcyjny web zawiera kompilacyjną politykę MLS-only. Ruch publiczny otwarto
po kontroli usług, danych i działania polityki na syntetycznym koncie.

## Apple i kanały aplikacji

Odczyt App Store Connect z 28.12.2026 12:50:56 UTC potwierdził dla iOS
1.4.58 (79): processing `VALID`, review `APPROVED`, external
`IN_BETA_TESTING`. Build jest przypisany do istniejącej zewnętrznej grupy
z aktywnym publicznym linkiem. Android 1.4.58 (67) potwierdzony jako
`completed` w istniejącym Google Play internal; APK jest nadal dostępny na
produkcyjnym serwerze pobierania. Nie wysyłano nowych binarek w tym etapie.

## Odbiór po przełączeniu

- Oba backendy aktywne, konfiguracja Nginx poprawna. Publiczne API, panel API,
  strona i web zwracają 200. Główne assety webu i strony zgodne z manifestem.
- Authenticated API przez publiczny HTTPS potwierdza oba flagi MLS true.
  Legacy POST odrzucony 409 zarówno w istniejącej rozmowie MLS, jak i w pokoju
  jeszcze nieprzełączonym. Stara historia pozostaje archiwum tylko do odczytu.
- Wszystkie 11 zdarzeń wcześniej odebranej fizycznej rozmowy 67/79 zachowano
  bajtowo. Nie restartowano MongoDB, nie zmieniano jego klucza ani wolumenu.
- Indeksy MLS i replica-set primary poprawne. Istniejące testy 67/79
  obejmowały teksty i załączniki w obu kierunkach, porównanie odcisków,
  restart, rzeczywiste powiadomienia i połączenia przez TURN. Ten etap zmienia
  wymuszenie protokołu i web, zachowując odebrane natywne klienty i API.
- Publiczne nagłówki bezpieczeństwa, blokada internal, prywatne noindex,
  brakujące assety 404, sw.js no-cache i wskaźnik APK 67 sprawdzone.

Dowody: [strict](evidence-20261228/strict).

## Artefakty i backup

- Manifest SHA-256:
  `d5b2324f1ee92e741b07063db9a4fb31000cb756c417a4c6029f0fe288b3c256`.
- Pakiet na VPS:
  `/var/tmp/ghostel-mls-strict-prepared-20261228/mls-strict-after-compatible-20261228`.
- Backend/klienci przypięci do `e8249d9c755a0fd8b2dd37d2e1fccef67c971345`,
  strona do `b3e182fc58d7763e2785225b2c44becb2f3ae377`.
- Świeży backup: `/var/backups/ghostel/20261228T125154.455446Z`.
  Odtworzenie na 28795: 814 dokumentów API i 111 strony, wszystkie kolekcje
  valid, istniejące pola zachowane, sumy poprawne, abort transakcji PASS.
- Snapshot plików i końcowy spójny dump po zatrzymaniu writerów:
  `/var/backups/ghostel/cutover-20261228-strict`.
  Niezależne odtworzenie dokładnie tego dumpu: 814 dokumentów API i 121 strony,
  zachowanie danych oraz transakcje PASS. Sumę snapshotu ponownie sprawdzono
  po wdrożeniu. Różnica liczby dokumentów strony wynika z późniejszego dumpu;
  nie traktowano niespójnych czasowo kopii jako identycznych.

Pierwsza próba odtworzenia przed maintenance zatrzymała izolowany testowy
MongoDB z błędem `Too many open files`. Zachowano jego dane, image i klucz,
pozostawiono stary kontener zatrzymany jako `*-before-nofile-fix`, a nowy
kontener uruchomiono z `nofile=65536:65536` i tymi samymi mountami. Ponowna
próba w nowej testowej przestrzeni przeszła. Produkcja pozostawała bez zmian
przez całą diagnostykę. Po odbiorze przywrócono testowy monitor TTL.

## Rollback

Poprzednie drzewa zachowano:

- `/opt/ghostel/api.before-20261228-strict`
- `/opt/ghostel/website.before-20261228-strict`
- `/var/www/ghostel-production-app.before-20261228-strict`
- `/var/www/ghostel-production-website.before-20261228-strict`

W razie awarii operator na VPS jako root uruchamia narzędzie z dokładnie tego
pakietu, wskazując jego manifest i zapisany root-only plik zgody:

```sh
/opt/ghostel/api/.venv/bin/python -B \
  /var/tmp/ghostel-mls-strict-prepared-20261228/mls-strict-after-compatible-20261228/tools/vps-release.py \
  rollback \
  --bundle /var/tmp/ghostel-mls-strict-prepared-20261228/mls-strict-after-compatible-20261228 \
  --approval /var/tmp/ghostel-mls-strict-prepared-20261228/approval.json
```

Rollback włącza maintenance, zatrzymuje writerów i przywraca snapshot drzew,
proxy oraz wskaźnika APK. Zachowuje bieżący replica set i wszystkie nowe dane
MLS; pozostawia maintenance. Nie odtwarzać starego dumpu do produkcji, nie
kasować wolumenu ani nie włączać zapisów legacy. Odebrać zgodną naprawę przed
ponownym otwarciem ruchu. Starszy raport zgodności nie jest aktualną instrukcją
rollbacku tego wydania.
