# Ordermap-agent: ontwerp

Datum: 9 december 2026. Status: voorstel, wacht op akkoord.

## Waarom

Door de drukte worden orders en documenten niet bijgehouden in het systeem. Van de 73 lopende ordermappen in SharePoint stonden er op 9 december maar 13 in het systeem. De agent moet het overtypen en uploaden overnemen, zodat het systeem klopt met de map zonder dat iemand eraan hoeft te denken.

## Doelen

- Nieuwe ordermappen worden **concept-orders** in het systeem: klant, PO-nummer, PI-nummer, EXW/FOB, regels met product, aantal en prijs uit de PO van de klant.
- Documenten uit de ordermap komen in het **juiste vak** op de order (of op de inkooporder of zending waar het vak hoort).
- Wat de agent niet zeker weet, legt hij **voor als taak** in het systeem, in plaats van te gokken.

## Niet-doelen

- Niets versturen naar klanten of fabrieken.
- Geen orders definitief maken, statussen verder zetten of iets verwijderen.
- Niets wijzigen in SharePoint: de map blijft de bron, het systeem krijgt een kopie.
- Geen inkooporders aanmaken (komt later, als de concept-orders goed blijken).

## Hoe het werkt

Twee delen:

1. **`agent/ordermap` (Node-script, vaste regels).**
   - Zoekt de nieuwste `YP <jaar>/Openstaande orders` in de gesynchroniseerde SharePoint-bibliotheek. Komt `YP 2027` erbij, dan gaat hij daar vanzelf heen.
   - Leest mapnamen (`PO … - PI … - product EXW/FOB`) en bestandsnamen, en deelt documenten in volgens de regels uit het proefrapport.
   - Schrijft een **plan**: per bestand "uploaden naar vak X van order Y", "nieuwe order", of "vraag".
   - Houdt bij welke bestanden al verwerkt zijn (pad + grootte + wijzigingsdatum), en slaat ook bestanden over die al in het systeem staan.
2. **Een geplande Claude-taak op deze Mac (elke werkdag 10:00, en op verzoek).**
   - Draait het script.
   - Opent zelf de PO-pdf's van nieuwe orders en de bestanden met een nietszeggende naam.
   - Vult het plan aan: klant en producten gekoppeld aan wat in het systeem staat, prijzen en aantallen, en de bijbehorende klantprijs ter vergelijking.
   - Laat het script het plan uitvoeren.

Het script voert alleen deze schrijfacties uit, via de gewone database-toegang met een **eigen gebruiker "Agent"** (rol operations). Alles valt daardoor onder de normale beveiliging en komt in het logboek als "Agent":

- bestand uploaden naar de documentenopslag en koppelen aan het juiste vak;
- concept-order met regels aanmaken (status `draft`, notitie "Aangemaakt door agent uit map …");
- taak aanmaken voor een vraag, op naam van Sander, met de map en het bestand erin.

## Wanneer de agent vraagt in plaats van doet

- Map zonder PI-nummer, of een PI-nummer dat in het systeem bij een andere klant hoort.
- PO wijkt af van de order in het systeem (aantallen of bedrag).
- Klant of product niet eenduidig te koppelen.
- Prijs op de PO wijkt af van de klantprijs in het systeem.
- Document waarvan het vak niet zeker is, of dat bij een inkooporder hoort die nog niet in het systeem staat.
- Losse bestanden op klantniveau.

Eén vraag wordt één taak. Is de taak afgehandeld en het bestand in de map hernoemd of verplaatst, dan pakt de agent het de volgende keer opnieuw op.

## Aanpakken die overwogen zijn

- **Script + geplande Claude-taak op de Mac (gekozen).** De map staat al gesynchroniseerd op de Mac, en Claude kan scans en PO's lezen. Nadeel: werkt alleen als de Mac aan staat. Dat is acceptabel, want hij draait 's ochtends en anders bij de eerstvolgende keer.
- **Alleen een script zonder Claude.** Werkt voor documenten met een goede naam (ongeveer 80%), maar kan geen PO's lezen. Daardoor kan hij geen orders aanmaken, en dat is de helft van het doel.
- **In de cloud via Microsoft 365-koppeling.** Werkt ook als de Mac uit staat, maar vraagt een app-registratie bij Microsoft en extra beheer. Bewaren voor later.

## Proefperiode

- De eerste twee weken zet de agent alleen de **zekere** documenten zelf in een vak. Alles wat "waarschijnlijk" is, legt hij voor.
- Na de proefperiode beslist Sander of "waarschijnlijk" ook zelf mag.

## Aan de bouwer

- Code in `agent/` in deze repo, met tests op PGlite zoals de rest. Er komen geen klantgegevens in de repo.
- De inlog van de agent staat in `~/.ordermap-agent/agent.env`, buiten de repo: `AGENT_EMAIL`, `AGENT_PASSWORD`.
- Verwerkte bestanden en logs staan in `~/.ordermap-agent/` op de Mac.
