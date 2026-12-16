# DPS Studio

Webová aplikace, která ze **zapojení** a **tvých knihoven z Fusionu** vyrobí projekt pro
**Fusion Electronics** (`.f3z`, případně `.sch` + `.brd`) – se skutečnými součástkami z tvých knihoven
(stejná pouzdra, značky, URN odkazy i 3D modely): rozmístěná a propojená jednostranná deska podle
školních pravidel, kóty, podpis, rozpiska a **tři PDF k odevzdání** (Schéma, Plošný spoj, Osazovák).

Běží celá v prohlížeči: nic se nikam neposílá (kromě volitelného AI návrhu s vlastním API klíčem).

## Spuštění

* **Nejjednodušší:** otevři `dist/dps-studio.html` (jeden soubor, funguje i offline – stačí dvojklik).
* Vývoj: `npx serve .` (nebo `python -m http.server`) v této složce a otevři `index.html`.

## Jak to funguje

1. **Knihovny z Fusionu** – přetáhni do aplikace svůj projekt `.f3z` (Data Panel > Download > .f3z):
   načtou se knihovny, které v něm jsou, a projekt poslouží i jako šablona pro výstup `.f3z`. Nebo
   knihovnu: `File > Export`, formát EAGLE (`.lbr`); jde i `.sch`, nebo `.zip` s více knihovnami. Vše zůstává
   uložené jen v prohlížeči.
   * **library.io:** v Návodu je záložka (bookmarklet) *library.io → DPS Studio*. Na library.io (přihlášený,
     Dashboard) stáhne všechny knihovny složky jako `library_io_knihovny.zip` (`.lbr` tak, jak byly nahrané);
     ten se přetáhne do aplikace. Názvy knihoven z library.io (`#PaJa_10`, `! Rezistory`) jdou psát v `lib=`
     (`lib=#PaJa_10`, s mezerou v uvozovkách `lib="! Rezistory"`); `#` je komentář jen na začátku slova.
   * **Vestavěné školní knihovny:** `examples/library_io_knihovny.zip` (55 knihoven z library.io, přes 4 400 součástek)
     je přímo v `dist/dps-studio.html` – po otevření jsou hned k dispozici. Jiná sada: `node tools/build.mjs --libs jine.zip --out jine.html`,
     bez knihoven `--no-libs`.
2. **Zapojení** – napiš ho, poskládej z hledání součástek, nebo ho nech napsat Clauda ze zadání (PDF):
   * bez API klíče: tlačítko *Zkopírovat prompt* (obsahuje katalog tvých součástek) → vlož do Claude.ai s PDF,
   * s vlastním API klíčem: přímo z aplikace (model `claude-opus-5-5`).
3. **Vygenerovat** – rozmístění (několik variant; ta nejlepší se pak ladí tak, že se každá změna
   rovnou propojí a nechá se jen to, co propojení zlepší: nejdřív vše propojit, pak co nejméně a co
   nejkratších propojek), propojení ve vrstvě Bottom vodorovně/svisle jako ručně (drátové propojky
   rovně v Top, nejvýš ~20 mm, nikdy pod součástkou), kóty, podpis a popisky součástek rozmístěné tak,
   aby se v Osazováku nepřekrývaly; náhled desky, schématu a rozpisky.
4. **Stáhnout** – `Projekt .f3z`, `Schéma.pdf`, `Plošný spoj.pdf`, `Osazovák.pdf` nebo vše v `.zip`.
5. **Fusion** – `.f3z` otevři přes Data Panel > Upload. Záložně: `File > Upload`, vyber `.sch` i `.brd`
   najednou, nech zaškrtnuté *Create Electronics Design*. 3D desku obnov tlačítkem *Push to 3D PCB*.

### Formát zapojení

```text
title Tester NE555 a NE556
author Novak_ME3A                    # podpis na desku (vrstva 20, tiskne se na oba výkresy)
board 70x50                          # rozměr desky v mm
rules width=40mil clearance=40mil    # volitelné: gap=1.5mm (rozestup součástek), edge=2mm, sides=2
part X1  SVORKA-2      9V edge       # part <OZN> <součástka>[:<varianta|pouzdro>] [hodnota] [lib=…] [tech=…] [at=x,y,R90] [edge]
part R1  R-EU_:0207/10 1k
part IO1 NE555:DIL8   lib=linear
net VCC: R1.1 IO1.VCC IO1.4          # OZN.pin, OZN.hradlo.pin nebo OZN.<číslo plošky>
```

* `edge` = součástka na okraj desky (svorkovnice/konektory se tam dávají samy, pokud mají ≤ 6 vývodů).
* `at=x,y,R90` = pevná pozice na desce (mm, střed součástky); takové součástky dostanou kóty
  (řetězec vzdáleností v řadě + vzdálenost řady od okraje), deska vždy kóty rozměrů.
* Pin `GND` najde i `GND@1`, `GND@2` …; napájecí piny (`pwr`) a napájecí značky (`sup`) se připojí
  k síti svého jména samy (stejně jako ve Fusionu).

### Co je v souborech

* `.sch` – jeden list; každý pin má krátký vodič a návěští sítě (propojení jsou přesná, schéma lze
  ve Fusionu ručně učesat).
* `.brd` – obrys desky, rozmístěné součástky (konektory na okraji, ostatní podle propojení, SMD na
  jednostranné desce zrcadlené na Bottom), spoje 40 mil ve vrstvě Bottom, drátové propojky (rovné
  spoje v Top + průchody), co se nepropojilo zůstane vzdušně; kóty a podpis ve vrstvě 20; pravidla
  DRC (`skola-1vrstva`: spoje a izolace 40 mil) a nastavení autorouteru (Top = N/A, Bottom = `*`).
* `.f3z` – tvůj projekt z Fusionu jako šablona, v něm schéma a deska vyměněné za nové (vše ostatní
  beze změny). Šablona zůstává jen v prohlížeči.
* `Schéma.pdf` (A4 na šířku, přes celou stránku), `Plošný spoj.pdf` (A4, 1:1, zrcadlově, černě,
  plné plošky s bílými dírami, kóty, podpis), `Osazovák.pdf` (A4, strana součástek, názvy a hodnoty,
  propojky) – podle tisků z Fusionu/EAGLE, s popiskem (datum, měřítko).
* `_rozpiska.csv` – rozpiska pro Excel (oddělovač `;`).
* Aplikace po vygenerování sama kontroluje, že deska odpovídá schématu (stejné součástky a plošky v sítích).

## Školní pravidla (výchozí)

Spoje i izolační mezera ≥ 40 mil · rezistory 0207/10 · jednostranná deska (Bottom), propojky rovně v Top ·
napájení a vstupy/výstupy svorkovnicí na okraji · rozpiska · tisk: Mirror, Black, Solid, bez Caption,
Portrait (podle [rozvrh.dilny.eu](https://rozvrh.dilny.eu/)). Popisek a umístění na stránce jdou v aplikaci přepnout.

## Vývoj

```sh
node --test test/*.test.mjs   # testy (bez závislostí)
node tools/build.mjs          # dist/dps-studio.html (+ src/examples.js z examples/)
node tools/extract-lbr.mjs návrh.sch výstup/   # knihovny ze schématu do .lbr
```

Struktura: `src/xml.js` (parser), `library.js` (knihovny), `design.js` (zapojení), `placer.js`
(rozmístění + žíhání), `router.js` (mřížkový router s vyjednáváním o místo a propojkami),
`boardextras.js` (kóty, podpis), `schematic.js` / `board.js` / `embed.js` (zápis EAGLE XML),
`verify.js` (kontrola schéma ↔ deska), `render.js` + `pdf.js` (výkresy a PDF), `unzip.js` + `f3z.js`
(projekty Fusionu), `bom.js`, `ai.js`, `preview.js`, `app.js` (UI). Žádné npm závislosti.

Omezení: automatické rozmístění + propojení nemusí propojit všechno (zbytek zůstane vzdušně a dotáhne
se ve Fusionu); popisky součástek jsou na výchozích místech z knihovny; `.f3z` výstup zatím nebyl
ověřený v reálném Fusionu (záložně `.sch` + `.brd`).

## 3D modely součástek (Blender)

Modely se generují **při buildu** parametrickým skriptem (`tools/blender/gen_models.py`, headless Blender):
`node tools/gen-models.mjs --blender /cesta/k/blender` projde knihovny (`examples/library_io_knihovny.zip`),
pro každé unikátní pouzdro (pozice a velikosti padů + obrys ze silkscreenu + prefix součástky) vytvoří model
(TO-92, TO-220/126/…, plechovky TO-3/39/18, DIL/SIL, SO/SOT/DPAK, SMD R/C/MELF/diody, axiální R a diody,
elektrolyty, LED, svorky, lišty, obecný kvádr) a uloží je do `models/pack.glb` (běžný GLB, osa Y nahoru).
Vývody modelu končí přesně v padech z knihovny; `node tools/verify-models.mjs` to kontroluje pro všechny pady.
`tools/build.mjs` pack vloží do `dist/dps-studio.html` (deflate+base64), takže aplikace běží offline a bez Blenderu.
Součástky z cizích knihoven, které v packu nejsou, dostanou původní jednoduchý model (fallback v `src/board3d.js`).
Srovnání s původním 3D: `docs/3d-srovnani.png`, katalog: `docs/3d-katalog.png`.
