# Shifts – Planregeln mit Prüfwerten

Diese Datei legt fest, wie der Server den Plan berechnet (siehe [Konzept, „Wie der Plan entsteht“](konzept.md#wie-der-plan-entsteht)). Jede Regel hat Prüfwerte. Die Server-Tests prüfen genau diese Werte; ändert sich eine Regel, ändern sich zuerst die Prüfwerte hier.

Alle Beispiele nutzen ein Team in Nordrhein-Westfalen (Feiertagsregion `DE-NW`), Zeitzone Europe/Berlin, und die Personen Anna (A), Ben (B) und Clara (C).

## 1. Grundsätze

1. **Ein Einsatz gehört zum Starttag.** Eine Schicht von 22:00 bis 06:00 am Freitag ist ein Einsatz am Freitag, auch wenn sie am Samstag endet.
2. **Uhrzeiten sind Ortszeit** der Firma bzw. des Teams. Die Dauer wird über die echte Zeit gerechnet, also auch über die Zeitumstellung hinweg.
3. **Regeln wirken nur innerhalb von „gültig von / bis“.** Vor dem Startdatum einer Schicht oder Rotation gibt es keinen Einsatz.
4. **Arbeitszeiten können je Wochentag abweichen.** Hat eine Schicht für einen Wochentag eigene Zeiten, gelten an diesem Tag diese; sonst die Start- und Endzeit der Schicht.
5. **Der Plan kennt keine Zukunft, die noch niemand eingetragen hat.** Jede Abfrage liefert den Stand nach heutigem Wissen.

| Fall | Erwartung |
| --- | --- |
| Nachtdienst 22:00–06:00, Fr 8.1.2027 | Einsatz am 8.1., Dauer 8:00 h |
| Nachtdienst 22:00–06:00, Sa 27.3.2027 (Umstellung auf Sommerzeit in der Nacht) | Einsatz am 27.3., Dauer 7:00 h |
| Nachtdienst 22:00–06:00, Sa 30.10.2027 (Umstellung auf Winterzeit) | Einsatz am 30.10., Dauer 9:00 h |
| Schicht gültig ab 4.1.2027, Abfrage 3.1.2027 | kein Einsatz |
| Frühdienst 06:00–14:00, freitags 06:00–12:00; Mo 4.1. und Fr 8.1.2027 | Mo endet 14:00, Fr endet 12:00 (6:00 h) |

## 2. Rotation

**Tägliche Rotation** zählt **Einsatztage**: Tage, an denen die Schicht laut ihren Wochentagen stattfinden würde. Eine Schicht kann an jedem Wochentag stattfinden, auch am Wochenende. Nur bei einer Schicht, die z. B. nur Mo–Fr stattfindet, zählen Samstag und Sonntag nicht mit.

**Wöchentliche Rotation** zählt **Wochen** ab der Woche des Startdatums. Wann gewechselt wird, legt der **Wechseltag** der Rotation fest (Standard Montag, dann läuft eine Woche von Montag bis Sonntag). Bei Wechseltag Mittwoch läuft eine Woche von Mittwoch bis Dienstag. Beginnt die Rotation nicht am Wechseltag, ist die erste Woche kürzer. Der Wechseltag wird beim Anlegen festgelegt und lässt sich danach nicht ändern, damit sich der bisherige Plan nicht verschiebt; für einen anderen Wechseltag legt man eine neue Rotation an.

Bei *n* Tagen bzw. Wochen pro Person wechselt die Person nach *n* Einsatztagen bzw. Wochen.

**Feiertage, Urlaub und Krankheit halten die Rotation nicht an.** Die Zählung läuft weiter, als gäbe es sie nicht. So bleibt der Plan vorhersehbar, und für Feiertagsschichten mit „andere Schicht“ lässt sich bestimmen, wer an einem Feiertag regulär dran gewesen wäre.

**Versatz:** Nutzen mehrere Schichten dieselbe Rotation, ergibt sich der Versatz jeder Schicht aus der Reihenfolge der Schichten, die der Team-Admin per Drag & Drop festlegt: die oberste Schicht der Rotation hat Versatz 0, die nächste 1 und so weiter. Gezählt werden nur normale Schichten derselben Rotation, die an dem Tag gelten. Ohne festgelegte Reihenfolge gilt die Anfangszeit. Die Reihenfolge gilt auch für die Anzeige im Plan.

**Start:** Am Startdatum bekommt die erste Schicht der Rotation die erste Person der Reihenfolge, die zweite Schicht die zweite Person und so weiter.

**Richtung:** Nutzen mehrere Schichten die Rotation, wechselt **vorwärts** (Standard) jede Person nach jeder Periode in die nächste Schicht: von Versatz 0 zu 1 zu 2 (z. B. Früh → Spät → Nacht), nach der letzten Schicht und gegebenenfalls freien Perioden wieder zur ersten. Die erste Schicht bekommt dabei die letzte Person der Reihenfolge, dann die vorletzte usw. **Rückwärts** geht es von Versatz 2 zu 1 zu 0. Nutzt nur eine Schicht die Rotation, ist die Reihenfolge einfach die Reihenfolge des Dienstes: vorwärts A, B, C, A …, rückwärts A, C, B, A … Die Richtung lässt sich später ändern und gilt dann für den ganzen Plan der Rotation.

Position = (Startposition + *s* · gezählte Einsatztage bzw. Wochen seit Start ÷ *n*, abgerundet, + Versatz der Schicht) mod Anzahl Personen. Bei mehreren Schichten ist *s* = −1 vorwärts und +1 rückwärts, bei einer Schicht umgekehrt.

### Prüfwerte

Frühdienst Mo–Fr, Rotation A, B, C, täglich, Start Mo 4.1.2027:

| Tag | Person |
| --- | --- |
| Mo 4.1. | A |
| Di 5.1. | B |
| Mi 6.1. | C |
| Do 7.1. | A |
| Fr 8.1. | B |
| Sa 9.1., So 10.1. | kein Einsatz |
| Mo 11.1. | C |
| Di 12.1. | A |

Pforte **Mo–So** (auch am Wochenende), Rotation A, B, C, täglich, Start Mo 4.1.2027:

| Tag | Person |
| --- | --- |
| Fr 8.1. | B |
| Sa 9.1. | C |
| So 10.1. | A |
| Mo 11.1. | B |

Frühdienst (Versatz 0) und Spätdienst (Versatz 1) Mo–Fr **mit derselben Rotation**, vorwärts:

| Tag | Frühdienst | Spätdienst |
| --- | --- | --- |
| Mo 4.1. | A | B |
| Di 5.1. | C | A |
| Mi 6.1. | B | C |

Wer Frühdienst hatte, hat also am nächsten Einsatztag Spätdienst (A: Mo früh, Di spät).

Fünf Schichten F, 7, 8, S, B (in dieser Reihenfolge), Rotation SO, SB, DR, DS, JO, **wöchentlich**, vorwärts:

| Woche | F | 7 | 8 | S | B |
| --- | --- | --- | --- | --- | --- |
| 4.1. | SO | SB | DR | DS | JO |
| 11.1. | JO | SO | SB | DR | DS |
| 18.1. | DS | JO | SO | SB | DR |

Bereitschaft, Rotation A, B, **wöchentlich**, Start Mi 6.1.2027 (die Woche beginnt am Montag 4.1.):

| Zeitraum | Person |
| --- | --- |
| 6.1.–10.1. | A |
| 11.1.–17.1. | B |
| 18.1.–24.1. | A |

Dieselbe Bereitschaft mit **Wechseltag Mittwoch**, Start Mi 6.1.2027:

| Zeitraum | Person |
| --- | --- |
| 6.1.–12.1. | A |
| 13.1.–19.1. | B |
| 20.1.–26.1. | A |

Wechseltag Mittwoch, aber Start schon am Mo 4.1.2027 (kurze erste Woche):

| Zeitraum | Person |
| --- | --- |
| 4.1.–5.1. | A |
| 6.1.–12.1. | B |
| 13.1.–19.1. | A |

Dieselbe Bereitschaft **alle 2 Wochen**, Start Mo 4.1.2027:

| Zeitraum | Person |
| --- | --- |
| 4.1.–17.1. | A |
| 18.1.–31.1. | B |
| 1.2.–14.2. | A |

Frühdienst und Spätdienst (Versatz 1) Mo–Fr, Rotation A, B, C, täglich, **rückwärts**, Start Mo 4.1.2027:

| Tag | Frühdienst | Spätdienst |
| --- | --- | --- |
| Mo 4.1. | A | B |
| Di 5.1. | B | C |
| Mi 6.1. | C | A |
| Mo 11.1. | C | A |

Wer Spätdienst hatte, hat am nächsten Einsatztag Frühdienst (B: Mo spät, Di früh).

**Änderung der Gruppe:** Ab Mo 11.1.2027 kommt Dirk (D) als vierte Person dazu, Reihenfolge A, B, C, D. Bis 10.1. bleibt alles wie oben. Ab dem Stichtag beginnt ein neuer Abschnitt: Die Zählung startet am Stichtag neu, und zwar mit der Person, die nach der zuletzt eingeteilten Person kommt (bei rückwärts: die vor ihr). So kommt niemand zweimal hintereinander oder gar nicht dran.

| Tag | Person |
| --- | --- |
| Fr 8.1. (letzter Tag vorher) | B |
| Mo 11.1. | C |
| Di 12.1. | D |
| Mi 13.1. | A |
| Do 14.1. | B |

Fällt die zuletzt eingeteilte Person weg, beginnt der neue Abschnitt mit der Person, die in der alten Reihenfolge als nächste dran gewesen wäre.

### Schicht teilen

Eine normale Schicht kann statt einer eigenen Besetzung „dieselbe Person wie Schicht X“ haben. Sie macht dann, wer X an dem Tag **tatsächlich** hat, also auch nach Tausch, Vertretung oder manueller Änderung. Ist diese Person abwesend und X ohne Vertretung, fällt die geteilte Schicht ebenso aus. Findet X an dem Tag nicht statt (anderer Wochentag oder Feiertag), die geteilte Schicht aber schon, macht sie die Person, die X nach den Regeln theoretisch gehabt hätte, z. B. wer in der Rotation an der Reihe wäre. Eine geteilte Schicht zählt nicht zur Reihenfolge der Rotation, Früh/Spät/… verschieben sich durch sie also nicht.

## 3. Feiertage

Gesetzliche Feiertage NRW 2027 (alle berechnet, Ostersonntag 28.3.2027):

| Datum | Feiertag |
| --- | --- |
| Fr 1.1. | Neujahr |
| Fr 26.3. | Karfreitag |
| Mo 29.3. | Ostermontag |
| Sa 1.5. | Tag der Arbeit |
| Do 6.5. | Christi Himmelfahrt |
| Mo 17.5. | Pfingstmontag |
| Do 27.5. | Fronleichnam |
| So 3.10. | Tag der Deutschen Einheit |
| Mo 1.11. | Allerheiligen |
| Sa 25.12. | 1. Weihnachtstag |
| So 26.12. | 2. Weihnachtstag |

Prüfwerte für andere Regionen kommen mit der Umsetzung dazu (z. B. Fronleichnam nicht in Berlin, Reformationstag 31.10. in Niedersachsen, Buß- und Bettag in Sachsen).

### Feiertagsmodus des Teams

Frühdienst Mo–Fr wie in Abschnitt 2 (A, B, C ab 4.1.2027), Ostermontag 29.3.2027:

| Modus | Ergebnis am 29.3. |
| --- | --- |
| Feiertagsschichten, keine Feiertagsschicht angelegt | frei, kein Einsatz |
| Frei | frei, kein Einsatz |
| Normale Schichten | Frühdienst A (wie an jedem Montag gerechnet) |
| Pro Schicht, Frühdienst „findet statt“ | Frühdienst A |
| Pro Schicht, Frühdienst „entfällt“ | kein Frühdienst |

### Feiertagsschichten

**„Andere Schicht“:** Feiertagsbereitschaft 9:00–13:00, gilt für alle Feiertage, wird übernommen von „wer Frühdienst gehabt hätte“:

| Feiertag | Frühdienst hätte | Feiertagsbereitschaft |
| --- | --- | --- |
| Mo 29.3. (60 Einsatztage seit 4.1., 60 mod 3 = 0) | A | A |
| Sa 1.5. (Frühdienst nur Mo–Fr) | B, fände er am Samstag statt (85 Einsatztage vor dem 1.5., 85 mod 3 = 1) | B |

Findet die angegebene Schicht am Wochentag des Feiertags gar nicht statt (z. B. Feiertag am Samstag, Schicht nur Mo–Fr), übernimmt, wer sie nach den Regeln hätte, **fände sie an diesem Tag statt**: bei täglicher Rotation die Person, die nach dem letzten Einsatztag an der Reihe wäre, bei wöchentlicher Rotation die Person der laufenden Woche, bei fester Besetzung die feste Person. Gilt die Schicht an dem Tag noch nicht (beginnt erst später), bleibt die Feiertagsschicht offen bzw. ist als „wichtig“ unbesetzt.

**Feiertagsrotation:** Feiertagsbereitschaft, Rotation A, B, gezählt in Feiertagen, Start 1.1.2027, gilt für alle Feiertage (auch am Wochenende):

| Feiertag | Person |
| --- | --- |
| 1.1. | A |
| 26.3. | B |
| 29.3. | A |
| 1.5. | B |
| 6.5. | A |
| 17.5. | B |
| 27.5. | A |

**Ausgewählte Feiertage:** Gilt dieselbe Rotation nur für 25.12. und 26.12., ist am 25.12. A und am 26.12. B dran.

**Eigene freie Tage:** Legt die Firma Heiligabend (24.12.) als freien Tag an, zählt er wie ein gesetzlicher Feiertag. Blendet ein Team Fronleichnam aus, ist der 27.5. für dieses Team ein normaler Tag.

## 4. Ausnahmen

Reihenfolge, in der Ausnahmen angewendet werden: **manuelle Änderung → Tausch → Vertretung → Abwesenheit**. Eine Abwesenheit gilt immer für die Person, die nach den vorherigen Schritten eingeteilt ist.

| Fall | Erwartung |
| --- | --- |
| A tauscht Mo 4.1. mit B gegen Di 5.1. | 4.1. B, 5.1. A |
| B übernimmt den Frühdienst von A am 4.1. (Übernahme ohne Gegenleistung) | 4.1. B, 5.1. B (regulär) |
| A tauscht den 4.1. mit B, B ist am 4.1. im Urlaub | Tausch wird gar nicht angeboten: B ist an dem Tag abwesend |
| B ist nach einem angenommenen Tausch am 4.1. eingeteilt und meldet sich am 4.1. krank | 4.1. fällt aus (normale Schicht) |

## 5. Abwesenheit und Vertretung

| Fall | Erwartung |
| --- | --- |
| A hat am Mo 4.1. Urlaub, Frühdienst ist eine normale Schicht | Einsatz „fällt aus“, keine Vertretung, die Rotation läuft weiter: Di 5.1. B |
| A hat am Mo 4.1. Urlaub, Frühdienst ist **wichtig** | Einsatz „unbesetzt“, hervorgehoben; Hinweis schon beim Urlaubsantrag |
| Team-Admin trägt C als Vertretung für den 4.1. ein | 4.1. C mit Vermerk „Vertretung“ |
| Vertretungsvorschlag für den 4.1. | alle anwesenden Mitglieder ohne anderen Einsatz an dem Tag, hier C (B hat Spätdienst) |

**Urlaubstage:** gezählt werden die Arbeitstage des Teams ohne Feiertage der Team-Region. Die Arbeitstage sind eine Team-Einstellung (Standard Mo–Fr); ein Team, das auch am Wochenende arbeitet, kann z. B. Mo–Sa oder Mo–So einstellen. In den Beispielen gilt der Standard Mo–Fr.

| Urlaub | Urlaubstage |
| --- | --- |
| Mo 29.3.–Fr 2.4.2027 | 4 (Ostermontag zählt nicht) |
| Mo 3.5.–So 9.5.2027 | 4 (Christi Himmelfahrt zählt nicht, Wochenende auch nicht) |

## 6. Aufgaben

**An eine Schicht gebunden:** Wer den Einsatz hat (nach allen Ausnahmen), hat die Aufgabe. Ist die Schicht an dem Tag unbesetzt (abwesend ohne Vertretung, entfallen oder offen) oder findet sie an dem Wochentag gar nicht statt, geht die Aufgabe an die **nächste besetzte Schicht** desselben Tages, nach der letzten wieder von vorn. „Nächste“ heißt bei „Schichten im Wechsel“ in der Reihenfolge der Aufgabe, sonst in der Reihenfolge der Schichtliste. Ist keine Schicht besetzt, bleibt sie offen.

**Rotation über Personen oder Schichten:** wie Abschnitt 2, gezählt in den Tagen, an denen die Aufgabe fällig ist.

**Krankheit:** An jedem Tag einer Krankmeldung geht jede Aufgabe der kranken Person an die **nächste anwesende Person** in der Reihenfolge der Rotation. Bei einer an eine Schicht gebundenen Aufgabe geht sie an die Vertretung, gibt es keine, an die nächste besetzte Schicht (siehe oben).

Aufgabe „Post holen“, Mo–Fr, Rotation A, B, C, täglich, Start Mo 4.1.2027. B ist krank von Di 5.1. bis Do 7.1.:

| Tag | regulär | mit Krankmeldung |
| --- | --- | --- |
| Mo 4.1. | A | A |
| Di 5.1. | B | C (nächste anwesende Person nach B) |
| Mi 6.1. | C | C |
| Do 7.1. | A | A |
| Fr 8.1. | B | B (wieder gesund) |

Wird die Krankmeldung auf Fr 8.1. verlängert, geht die Aufgabe am 8.1. an C. Wird sie auf Di 5.1. verkürzt, bleibt nur der 5.1. bei C.

**Bestätigung:** Ist „muss bestätigt werden“ eingeschaltet und die Aufgabe am Ende des Tages (23:59 Ortszeit) nicht abgehakt, erscheint sie in der Admin-Übersicht als „nicht bestätigt“.
