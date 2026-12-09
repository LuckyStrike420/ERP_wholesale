# Van ERP naar dagelijks werkinstrument: follow-ups, nieuw uiterlijk en opruimen

**Datum:** 9 december 2026 · **Status:** ontwerp, wacht op goedkeuring · **Schermtaal:** Engels · **Vervolg op:** stap 1–2 (beveiliging en snelheid, live sinds 9 dec)

## Waarom

Sander heeft het systeem gebouwd zodat het werk uit handen neemt. Nu voelt het rommelig en als een last:
veel losse functies, een indeling en kleuren die hij niet prettig vindt, en het gevoel van kleine stapjes
zonder het echt te kunnen gebruiken. Het grootste dagelijkse probleem: **door de drukte kan elke follow-up
vergeten worden** (proofs opvragen, akkoord doorsturen, ERD vragen, forwardergegevens doorzetten, saldo
najagen, doorbetalen aan de fabriek, telex release).

Het doel: een systeem waarin **niemand iets hoeft te onthouden**. Elke order loopt langs vaste stappen, elke
stap heeft iemand die aan zet is en een termijn, en elke ochtend is er één overzicht van wat moet. Het
systeem wordt gebruikt door **twee mensen**: Sander (eerste aanspreekpunt voor alles) en een collega die
een deel van de follow-ups overneemt, verdeeld **per soort werk**.

Het verkoopdeel vóór de order (leads, offertes, pijplijn, contactmomenten; het Salesforce/Pipedrive-deel)
komt **pas daarna**, op hetzelfde fundament. Dit ontwerp gaat alleen over het orderdeel.

## Doelen

1. Elke order heeft vaste stappen in drie sporen (Geld, Artwork, Logistiek; bij assemblage een spoor
   Assemblage), met wie aan zet is (wij, klant, fabriek), wie van ons hem doet, en een termijn.
2. Een startscherm **Vandaag** met alle open en te late stappen over alle orders, per persoon te filteren.
3. Een **orderpagina in drie kolommen** waar documenten bij de stap horen en een upload de stap op groen zet.
4. **Betalingen per order**: klant links, fabriek rechts, zodat zichtbaar is wat binnen is en wat door moet.
5. **Afwijkende klantprijzen in een tab op de klantpagina** in plaats van een los menu.
6. **Verpakkingseenheden per product** en daarmee automatisch ingevulde **CMR, paklijst en delivery note**.
7. Een **nieuw uiterlijk** (stijl B) en een menu van 9 onderdelen; ongebruikte modules verborgen.

## Niet in dit ontwerp

- Het verkoopdeel (leads, offertes, pijplijn, contactmomenten). Volgt hierna, apart ontwerp.
- Documenten via e-mail doorsturen naar de order. Later; nu slepen naar het juiste vak.
- Code of data van verborgen modules verwijderen. Verbergen is genoeg en terug te draaien.
- Feestdagen in termijnberekening, mobiele app, koppeling met boekhouding.

## Anti-doelen (dan is het mislukt, ook als het technisch werkt)

- Follow-ups die iemand alsnog met de hand moet aanmaken of bijhouden.
- Meer klikken voor het dagelijkse werk dan nu.
- Een lijst die volloopt met ruis, zodat je hem niet meer gelooft (zoals nu 17 open "Chase"-taken, 9 te laat).
- Een trager systeem: nieuwe schermen mogen niet de zware views tegelijk laden (zie stap 2).
- Verlies van bestaande gegevens (59 bestanden, 12 prijsafspraken, 10 vrijstellingen, recepten, betalingen).

## Randvoorwaarden

- Werkwijze uit `docs/MIGRATIONS.md`: een toegepaste migratie nooit wijzigen; eerst tests (PGlite,
  `npm test`); views alleen kolommen achteraan toevoegen; expliciete grants; views `security_invoker`;
  RLS-patroon `(select app_role()) is not null`; **eerst op Supabase toepassen, dan de website**.
- Live houdt migraties bij in `supabase_migrations.schema_migrations`; nooit `npm run supabase:setup` op live.
- De app laadt maximaal 2 verzoeken tegelijk (`MAX_PARALLEL = 2`); nieuwe schermen lezen uit
  `order_line_figures` (opgeslagen cijfers) of lichte views, niet uit `v_attention`-achtige stapels.
- Nieuwe functies zijn standaard dicht voor PUBLIC (0042); grant expliciet aan `authenticated`.
- Twee gebruikers, allebei `admin`. Rechten per rol blijven in de database bestaan maar zonder scherm.

## Aanpakken die zijn overwogen

| | Aanpak | Afweging | Besluit |
|---|---|---|---|
| A | **Vaste stappenlijsten per ordersoort**, als gegevens in de database; stappen gaan vanzelf op groen door betaling, document of datum, anders afvinken | Meeste bouwwerk, maar flexibel en volledig: ook stappen zonder spoor (proofs doorgestuurd, akkoord doorgezet) worden bewaakt | **Gekozen** door Sander |
| B | Stappen alleen afleiden uit bestaande gegevens | Sneller, maar mist precies de follow-ups die nu vergeten worden | Afgewezen |
| C | Huidige taken en automatische regels uitbreiden | Minste werk, maar herhaalt het huidige probleem (losse taken die zich opstapelen) | Afgewezen |

Bouwvolgorde, door Sander bevestigd; elk blok is los bruikbaar en gaat apart live:
**1** uiterlijk en opruimen → **2** stappen, Vandaag en orderpagina → **3** betalingen per order →
**4** prijzen bij de klant → **5** verpakkingseenheden en CMR/paklijst/delivery note.

## Wat Sander heeft besloten

- **Stijl B**: donkerblauwe navigatie links, lichtgrijs-blauwe achtergrond, inhoud op witte kaarten,
  kerncijfers bovenaan, orders als kaarten met voortgang per spoor. (Mockups in
  `.superpowers/brainstorm/…/content/richting.html` en `orderpagina.html`.)
- **Orderpagina variant A**: drie kolommen naast elkaar (Geld · Artwork · Logistiek), elke kolom de stappen
  van boven naar beneden met hun documenten; bovenaan een kop met de volgende stap en wie aan zet is.
- **Modules die blijven**: Orders, Klanten, Inkooporders, Leveranciers, Verzending, Voorraad NL, Producten,
  Betalingen (verbeteren), Taken (wordt Vandaag). **Assemblage blijft** (nodig voor o.a. Saniskin).
- **Prijzen**: standaardprijs op het product, afwijkingen per klant in een tab op de klant.
- **Taakverdeling per soort werk**: standaard staat alles op Sander; per soort stap één keer instellen wie
  hem doet; per order een losse stap kunnen omzetten.
- **Documenten**: zelf slepen naar het juiste vak op de order (geen e-mailkoppeling nu).
- **Betalingenoverzicht**: één regel per order, klant links en fabriek rechts (schets in het gesprek akkoord).
- **Saldo FOB**: verwacht ± 7 dagen vóór ETA, zodat doorbetaald en telex release gevraagd kan worden.

## Het ontwerp

### Blok 1: nieuw uiterlijk en opruimen

**Schil.** De `NAV` in `web/src/App.tsx` wordt de nieuwe zijbalk in stijl B:
Vandaag · Orders · Betalingen · Klanten · Inkooporders · Leveranciers · Verzending · Voorraad NL · Producten,
met Admin als kleine link onderaan. Vaste kleuren (Tailwind-tokens op één plek):

| Rol | Kleur |
|---|---|
| Navigatie | `#0f2742` (actief item `#1e3a5f`) |
| Achtergrond | `#f1f4f8`, inhoud op witte kaarten met zachte schaduw |
| Te laat | rood `#dc2626` |
| Vandaag / let op | oranje `#f59e0b` |
| Loopt / info | blauw `#2563eb` |
| Klaar | groen `#16a34a` |

Indigo verdwijnt als accentkleur. Bestaande schermen krijgen de nieuwe schil, kleuren en kaarten; hun
inhoud wordt pas in latere blokken herzien.

**Verbergen** (uit menu en routes, laadt niets meer; data blijft; terugzetten = één lijst in de code):
Approvals (en de ene actieve goedkeuringsregel uitzetten), Reports/eigen rapporten/forecast/targets,
Insights/klantgezondheid, Commissions (de afspraak blijft meetellen in de marge), Price agreements als menu
(komt in blok 4 bij de klant), [Landed costs blijft bereikbaar: daarmee voer je kosten per order in], pagina-indeling aanpassen
(`user_layouts`: iedereen één vaste indeling), Permissions-scherm, Favorieten.
Validatieregels blijven werken, maar hun meldingen komen in blok 2 in de kop van de order ("wat ontbreekt").

### Blok 2: stappen, Vandaag en de orderpagina

**Soorten verloop (flow).** Elke order krijgt een verloop, automatisch gekozen en op de order te wijzigen:

| Verloop | Wanneer (automatisch) | Sporen |
|---|---|---|
| `fob` | incoterm FOB | Geld, Artwork, Logistiek |
| `exw_factory` | geen FOB, minstens één regel op een PO bij de fabriek | Geld, Artwork, Logistiek (+ levering naar NL) |
| `exw_stock` | geen FOB, alle regels uit eigen voorraad | Geld, Logistiek |
| `exw_assembly` | geen FOB, een product op de order heeft een recept | Geld, Assemblage, Logistiek |

**Stappen per verloop** (eerste versie; teksten en termijnen zijn instelbaar in Admin → Stappen):

*FOB*
- Geld: PI naar klant (1 werkdag na klant-PO) · aanbetaling klant (volgens betaaltermijn) · aanbetaling naar
  fabriek (2 werkdagen na ontvangst) · saldo klant (7 dagen vóór ETA) · saldo naar fabriek (2 werkdagen na
  ontvangst saldo).
- Artwork: PO naar fabriek (2 werkdagen na klant-PO) · printing proofs binnen (7 dagen na PO) · proofs naar
  klant (1 werkdag na binnenkomst) · akkoord klant (3 werkdagen na versturen; "revisie nodig" zet proofs
  weer open en noteert de ronde) · akkoord naar fabriek (1 werkdag na akkoord).
- Logistiek: ERD opgevraagd en doorgegeven aan klant · forwardergegevens van klant · forwardergegevens naar
  fabriek · paklijst + CI naar klant · draft B/L gecontroleerd tegen paklijst (vóór ETD) · ETD/ETA bekend ·
  telex release (na saldo aan fabriek, vóór ETA).

*EXW uit voorraad*: klant-PO · PI · betaling volgens termijn · pallets klaarzetten · paklijst + CI ·
ophalen gepland met forwarder klant · getekende CMR · afleverbewijs.

*EXW met PO bij de fabriek*: Geld en Artwork zoals FOB (zonder B/L), dan levering naar NL, dan de
uitleverstappen van EXW uit voorraad vanaf "pallets klaarzetten".

*EXW met assemblage*: onderdelen besteld (PO's voor potjes, deksels, labels, dozen) · onderdelen binnen ·
assemblage gedaan (bestaande `assemble()`) · dan de uitleverstappen.

**Hoe een stap op groen gaat.** Elke stap heeft één manier:
- `document`: er hangt een bestand in het genoemde documentvak (bestaande `doc_slots`/`attachments`; voor
  "proofs binnen" telt elk vak in categorie artwork op een PO van de order).
- `betaling`: aanbetaling/saldo van de klant gedekt, of van de PO betaald (bestaande betalingen).
- `datum`: een veld is ingevuld (ERD = `shipments.ready_date`, ETD, ETA, forwarder).
- `gemaakt in de app`: PI, PO, paklijst, CMR is aangemaakt.
- `afvinken`: met de hand, voor stappen zonder spoor (proofs naar klant, akkoord naar fabriek, ERD doorgegeven).
Elke stap kan ook **overgeslagen** worden met een reden (zoals nu bij documentvrijstellingen).

**Termijnen.** Elke stap rekent zijn deadline vanaf een ankerpunt (klant-PO-datum, afronding van een
eerdere stap, betaling, ETD, ETA) plus of min een aantal dagen; werkdagen = maandag–vrijdag.
Per order kan een deadline met de hand verschoven worden.

**Wie aan zet is.** Per stap: wij / klant / fabriek. "Klant" en "fabriek" verschijnen in Vandaag onder
"wacht op anderen" met hun termijn; te laat betekent: najagen. Van "wij"-stappen staat per soort stap
vast wie het doet (standaard Sander), per order om te zetten.

**Gegevensmodel (richting; details aan de bouwer).**
- `step_templates`: code, label, verloop, spoor, volgorde, partij (wij/klant/fabriek), manier van afronden +
  parameter (vak-code, betaaldeel, datumveld), anker + dagen, standaard uitvoerder (`profiles.user_id`), actief.
- `order_steps`: per order alleen wat met de hand is vastgelegd: afgevinkt/overgeslagen (wie, wanneer,
  reden), andere uitvoerder, verschoven deadline, revisierondes.
- `sales_orders.flow`: het verloop (automatisch gezet, te wijzigen).
- `v_order_steps`: per order per stap de toestand (klaar / open / te laat / wacht / overgeslagen),
  afrondingsdatum, deadline, uitvoerder. Live berekend uit templates + `order_steps` + bewijs; mag niet
  leunen op zware views (gebruik `order_line_figures` en de basistabellen).

**Vandaag** (nieuw startscherm, vervangt Overview en Taken):
- Bovenaan vier kaarten: te laat · vandaag · te ontvangen · door te betalen aan fabriek.
- Daaronder orderkaarten: per order met een open stap die te laat is, vandaag moet, of binnen 3 dagen;
  met drie voortgangsbalkjes en de eerstvolgende stap + uitvoerder. Te laat bovenaan.
- Een blok "Wacht op anderen" en een blok "Losse taken" (de bestaande takentabel blijft voor eigen to-do's).
- Filter: Mijn lijst · Collega · Alles. Een stap afvinken kan direct vanaf de kaart.

**De orderpagina** (variant A):
- Kop: PI, klant, verloop, bedragen, PO-nummers, en rechts de volgende stap met termijn en uitvoerder.
  Hieronder ook "wat ontbreekt" (validatieregels, ontbrekende inkoopprijs, marge-signaal) in één regel.
- Drie (of twee) kolommen met de stappen; per stap status, datum, uitvoerder, documenten als chips, en een
  sleepvak dat direct in het juiste documentvak uploadt.
- Daaronder: productregels; tabs voor Verzending (bestaand), Notities en Geschiedenis.
- Verdwijnt van de orderpagina: de statusbalk (`OrderPath`), het goedkeuringsblok, losse flags en
  "Next actions" (opgenomen in de kop en de stappen). De orderstatus blijft bestaan en werkt zoals nu.

**Automatische taken.** De regels "Chase deposit" en "Chase balance" worden uitgezet; hun werk zit nu in de
stappen. De open taken die door die regels zijn gemaakt worden afgesloten met een notitie (terug te openen).
De marge-signalering blijft, maar als melding in de orderkop.

### Blok 3: betalingen per order

De pagina Betalingen wordt één lijst met een regel per open order:
klant links (aanbetaling, saldo: ontvangen / open / te laat) en fabriek rechts (PO('s) van die order:
aanbetaling en saldo doorbetaald / open / "na ontvangst klant"), onderaan per regel de volgende geldstap.
Bovenaan: te ontvangen · te betalen · **door te betalen** (al binnen van de klant, nog niet aan de fabriek).
Een PO die meerdere orders bedient staat bij elke order met "gedeeld met PI …". Inkoop zonder klantorder
(voorraad, onderdelen) staat in een apart blok. Het grootboek (alle betalingen, tegoed) blijft als tweede tab.
Betaling boeken en verdelen blijft zoals nu (`register_customer_payment`, `register_supplier_payment`).

### Blok 4: prijzen bij de klant

Klantpagina krijgt tab **Prijzen**: per product standaardprijs, klantprijs, de inkoopprijs die daaruit volgt
(via margedeling of landed cost, bestaande `calc_unit_cost`-logica), en marge in % en bedrag; toevoegen en
wijzigen in de tabel zelf. Productpagina toont welke klanten een afwijkende prijs hebben.
Een nieuwe orderregel kiest de prijs zoals nu (`suggest_sale_price`). De bestaande 12 afspraken blijven.

### Blok 5: verpakkingseenheden en documenten

Per product verpakkingseenheden, bijvoorbeeld: retaildoos 1 st · omdoos 6 retaildozen (maten, gewicht) ·
lage pallet 144 st · 115 kg · hoge pallet 180 st. Nieuwe tabel met per eenheid: naam, aantal stuks,
bruto/netto kg, L×B×H. De bestaande doosvelden op `products` blijven en vullen de omdoos.
Op de uitlevering kies je per regel "2 × lage pallet"; stuks, dozen, gewicht en CBM worden berekend.
Ontbrekende gegevens vul je aan op het document zelf, met een knop "bewaar als standaard voor dit product".
De bestaande paklijst en delivery note (`ShippingDocument.tsx`, `draft_document`) gebruiken dit; er komt een
**CMR** bij als nieuw document in de app (standaard CMR-velden, afdrukbaar op blanco papier), dat het vak
`cmr` vult.

## Keuzes na de bouwerscheck (mijn beslissingen, door Sander na te lezen)

Gecontroleerd op live (9 dec): geen enkele PO bedient meerdere orders en geen order heeft meerdere PO's;
2 orders zijn DDP; 19 oudere orders hebben geen incoterm (alleen `order_type`); 4 automatische regels actief.

1. **Wij regelen transport (DAP/DDP).** Bij `we_arrange_transport` vervangen de stappen "forwardergegevens
   van klant" en "ophalen gepland met forwarder klant" door: transport geboekt (wij) · afgeleverd ·
   afleverbewijs (vak `pol`) · transportfactuur binnen (vak `transport_invoice`). FCA volgt EXW.
   Orders zonder incoterm volgen hun `order_type`.
2. **Welk verloop wint** bij een gemengde order: FOB, dan assemblage, dan fabriek, dan voorraad. Altijd
   met de hand te wijzigen op de order.
3. **De orderstatus volgt de stappen.** Elke status hoort bij een stap (bijv. "aanbetaling klant" →
   deposit_received, "ETD/ETA bekend" → shipped); zodra die stap klaar is schuift de status automatisch door
   (nooit terug). In de orderkop blijft een kleine statuskeuze voor correcties. Zo blijven documentvakken,
   validatieregels en de afgesloten-vergrendeling werken zoals nu.
4. **PO gedeeld door meerdere orders** (komt nu niet voor): de fabrieksbetaling telt als klaar wanneer dat
   deel van de hele PO betaald is; "door te betalen" wordt per PO berekend.
5. **Lopende orders bij livegang.** Stappen die horen bij een status die de order al voorbij is, gelden als
   klaar ("aangenomen bij invoering"). Voor open stappen waarvan het anker vóór de invoering ligt, telt de
   termijn vanaf de invoerdatum. Zo begint Vandaag niet met een berg nep-achterstanden.
6. **Automatische regels.** "Chase deposit" en "Chase balance" gaan uit (de stappen nemen het over).
   "Margin below 10%" wordt een melding in de orderkop. "Reorder overdue" blijft taken maken; die staan in
   Vandaag onder losse taken (hoort straks bij het verkoopdeel).

## Antwoorden van Sander op de bouwerscheck (9 dec)

7. **Taal: de app blijft Engels.** Alle schermteksten, stapnamen en meldingen in het Engels (de Nederlandse
   namen in dit document zijn werktitels; bijv. "Chase balance", "Proofs to customer", "Telex release").
8. **Assemblage: onderdelen meestal per order besteld, maar het kan verschillen.**
   - Een PO-regel voor onderdelen (`purchase_order_lines`) kan optioneel aan een klantorder gekoppeld worden.
     Gekoppeld: "onderdelen besteld" en "onderdelen binnen" gaan vanzelf op groen (PO verstuurd; batch ontvangen).
   - Niet gekoppeld (voor voorraad besteld): de stap kijkt of er genoeg onderdelen op voorraad zijn volgens het
     recept; zo ja, dan is "onderdelen besteld/binnen" klaar met de notitie "uit voorraad".
9. **Werken met batches blijft, en een batchnummer mag terugkomen bij een ander product.**
   Mijn lezing (door Sander te bevestigen): de onderdelen en het geassembleerde eindproduct, of producten die
   apart binnenkomen, moeten hetzelfde batch-/lotnummer kunnen dragen. Nu is `batches.batch_number` uniek over
   alles. Wordt: uniek per combinatie van batchnummer en product. `assemble()` laat het nummer van de nieuwe
   batch kiezen, standaard gelijk aan dat van de onderdelenbatch. Bestaande batches veranderen niet.

## Aan de bouwer

- Precieze tabel- en kolomnamen, hoe `v_order_steps` berekend wordt (zolang het licht blijft), de
  Tailwind-opzet van de kleuren, componentindeling, en de opbouw van Admin → Stappen.
- Hoe bestaande orders hun stappen krijgen: afgeleid uit wat er al is; afgesloten orders tonen alles groen.
- De exacte CMR-indeling.
- Volgorde binnen een blok en hoe tests worden opgedeeld; elk blok krijgt tests en gaat apart live.
