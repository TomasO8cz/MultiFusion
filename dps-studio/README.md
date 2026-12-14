# DPS Studio

Webová aplikace, která ze **zapojení** a **tvých knihoven z Fusionu** vyrobí schéma (`.sch`) a desku
(`.brd`) pro **Fusion Electronics** – se skutečnými součástkami z tvých knihoven (stejná pouzdra,
značky, URN odkazy i 3D modely), s rozmístěnými součástkami, školními pravidly a rozpiskou.

Běží celá v prohlížeči: nic se nikam neposílá (kromě volitelného AI návrhu s vlastním API klíčem).

## Spuštění

* **Nejjednodušší:** otevři `dist/dps-studio.html` (jeden soubor, funguje i offline – stačí dvojklik).
* Vývoj: `npx serve .` (nebo `python -m http.server`) v této složce a otevři `index.html`.

## Jak to funguje

1. **Knihovny z Fusionu** – ve Fusionu otevři knihovnu z Data Panelu, `File > Export`, formát EAGLE
   (`.lbr`). Soubor přetáhni do aplikace. Jde i `.sch` (použijí se součástky, které v něm jsou).
   Knihovny zůstávají uložené v prohlížeči.
2. **Zapojení** – napiš ho, poskládej z hledání součástek, nebo ho nech napsat Clauda ze zadání (PDF):
   * bez API klíče: tlačítko *Zkopírovat prompt* (obsahuje katalog tvých součástek) → vlož do Claude.ai s PDF,
   * s vlastním API klíčem: přímo z aplikace (model `claude-opus-5-5`).
3. **Vygenerovat** – náhled desky (rozmístění + vzdušné spoje), schématu a rozpisky; stáhni `.zip`.
4. **Fusion** – `File > Upload`, vyber `.sch` i `.brd` najednou, nech zaškrtnuté *Create Electronics Design*.

### Formát zapojení

```text
title Tester NE555 a NE556
board 70x50                          # rozměr desky v mm
rules width=40mil clearance=40mil    # volitelné: gap=1.5mm (rozestup součástek), edge=2mm, sides=2
part X1  SVORKA-2      9V edge       # part <OZN> <součástka>[:<varianta|pouzdro>] [hodnota] [lib=…] [tech=…] [at=x,y,R90] [edge]
part R1  R-EU_:0207/10 1k
part IO1 NE555:DIL8   lib=linear
net VCC: R1.1 IO1.VCC IO1.4          # OZN.pin, OZN.hradlo.pin nebo OZN.<číslo plošky>
```

* `edge` = součástka na okraj desky (svorkovnice/konektory se tam dávají samy, pokud mají ≤ 6 vývodů).
* `at=x,y,R90` = pevná pozice na desce (mm, střed součástky).
* Pin `GND` najde i `GND@1`, `GND@2` …; napájecí piny (`pwr`) a napájecí značky (`sup`) se připojí
  k síti svého jména samy (stejně jako ve Fusionu).

### Co je v souborech

* `.sch` – jeden list; každý pin má krátký vodič a návěští sítě (propojení jsou přesná, schéma lze
  ve Fusionu ručně učesat).
* `.brd` – obrys desky, rozmístěné součástky (konektory na okraji, ostatní podle propojení, SMD na
  jednostranné desce zrcadlené na Bottom), vzdušné spoje, pravidla DRC (`skola-1vrstva`: spoje a
  izolace 40 mil) a nastavení autorouteru (Top = N/A, Bottom = `*`).
* `_rozpiska.csv` – rozpiska pro Excel (oddělovač `;`).
* Aplikace po vygenerování sama kontroluje, že deska odpovídá schématu (stejné součástky a plošky v sítích).

## Školní pravidla (výchozí)

Spoje i izolační mezera ≥ 40 mil · rezistory 0207/10 · jednostranná deska (Bottom), propojky rovně v Top ·
napájení a vstupy/výstupy svorkovnicí na okraji · rozpiska · tisk: Mirror, Black, Solid, bez Caption,
Portrait, Top-left, okraj 10 mm.

## Vývoj

```sh
node --test test/*.test.mjs   # testy (bez závislostí)
node tools/build.mjs          # dist/dps-studio.html (+ src/examples.js z examples/)
node tools/extract-lbr.mjs návrh.sch výstup/   # knihovny ze schématu do .lbr
```

Struktura: `src/xml.js` (parser), `library.js` (knihovny), `design.js` (zapojení), `placer.js`
(rozmístění), `schematic.js` / `board.js` / `embed.js` (zápis EAGLE XML), `verify.js` (kontrola
schéma ↔ deska), `bom.js`, `ai.js`, `preview.js`, `app.js` (UI). Žádné npm závislosti.

Zatím neumí: natáhnout spoje (deska je rozmístěná, spoje se dělají ve Fusionu ručně nebo autorouterem).
