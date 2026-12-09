# Ordermap-agent

Houdt het systeem gelijk met de lopende ordermappen in SharePoint (`YP <jaar>/Openstaande orders`). Het ontwerp staat in `docs/superpowers/specs/2026-12-09-ordermap-agent-design.md`.

**Wat de agent doet**
- Concept-orders aanmaken.
- Documenten in het juiste vak zetten.
- Per map één taak aanmaken met de vragen die hij niet zelf kan beantwoorden.

**Wat de agent nooit doet:** iets versturen, verwijderen, of een order verder zetten dan "concept".

## Instellingen (alleen op de Mac, niet in git)

- `~/.ordermap-agent/agent.env` (buiten de repo, alleen leesbaar voor jou): `AGENT_EMAIL`, `AGENT_PASSWORD`. Dit is de eigen gebruiker van de agent, met rol operations.
- `~/.ordermap-agent/config.json`:

  ```json
  { "assignee": "<user-id van Sander>", "trialUntil": "2026-12-23", "customers": { "Acme - OLM": "<klant-id>" } }
  ```

  - `customers` is alleen nodig voor klantmappen waarvan de naam niet op de klant in het systeem lijkt.
  - Tot en met `trialUntil` zet de agent alleen zekere documenten zelf in een vak. Waarschijnlijke documenten legt hij voor.
- `~/.ordermap-agent/state.json`: welke bestanden al verwerkt of gevraagd zijn. Een bestand dat wordt gewijzigd, hernoemd of verplaatst, wordt opnieuw bekeken.

## Dagelijkse run (geplande Claude-taak, werkdagen 10:00)

1. `npx tsx agent/ordermap/cli.ts scan`. Dit schrijft een plan naar `~/.ordermap-agent/plans/` en toont de nieuwe orders en de bestanden die gelezen moeten worden.
2. **Voor elke `create_order` in het plan:**
   - Open de bestanden onder `read_files` en zoek de PO van de klant.
   - Haal klant, producten en prijzen op met `npx tsx agent/ordermap/cli.ts context <klant-id>`.
   - Vul in het plan in: `customer_id`, `po_date` (JJJJ-MM-DD), `term` (EXW of FOB; "ab Werk" is EXW) en `lines` (`product_id`, `quantity`, `unit_price` zoals op de PO).
   - Zet daarna `decision: "create"`.
   - Zet in plaats daarvan `decision: "ask"` met een `reason` als:
     - klant of product niet eenduidig is;
     - de PO-prijs afwijkt van de klantprijs of standaardprijs;
     - de PO onleesbaar is;
     - er geen PO is.

     Royalty-regels (zoals bij Kappa en Brightline) tel je per stuk op bij de prijs van het product waar ze bij horen, zoals de bestaande orders dat doen. Vermeld de opbouw in de `note` van de regel.
3. **Voor elk `read`-item:** open het bestand. Zet `slot` (een vak uit `rules.ts`) en `why` alleen als duidelijk is wat het is. Anders laat je `slot` leeg; dan wordt het een vraag.
4. `npx tsx agent/ordermap/cli.ts apply <plan> --dry-run`, en controleer de uitkomst.
5. `npx tsx agent/ordermap/cli.ts apply <plan>`.
6. Geef een korte samenvatting met:
   - nieuwe klanten;
   - aangemaakte concept-orders;
   - geüploade documenten;
   - gestelde vragen;
   - taken met "(klant niet in het systeem)" en de taak "Agent: … fouten in de run van …": die hangen aan geen order of klant;
   - alles onder **NIET GEKOPPELD**: die vragen staan nergens anders (dan is migratie 0046 nog niet toegepast);
   - orders die nog niet in het systeem staan;
   - problemen.
