# Shifts – Konzept

Stand: 12.12.2026. Grundlage sind die Anforderungen aus Issue #1 und die Abstimmung im Projekt-Thread. „Shifts“ ist ein Arbeitstitel.

## Inhalt

1. [Ziel](#ziel)
2. [Begriffe](#begriffe)
3. [Rollen und Rechte](#rollen-und-rechte)
4. [Funktionen](#funktionen)
5. [Wie der Plan entsteht](#wie-der-plan-entsteht)
6. [Datenmodell](#datenmodell)
7. [Architektur und Technik](#architektur-und-technik)
8. [Betrieb ohne Docker](#betrieb-ohne-docker)
9. [Datenschutz](#datenschutz)
10. [Umsetzung in Etappen](#umsetzung-in-etappen)
11. [Offene Fragen](#offene-fragen)

---

## Ziel

Eine Schichtplanung für Teams, die mehrere Firmen nutzen können. Es gibt eine Webseite und Apps für iOS und Android mit demselben Funktionsumfang und demselben Backend. Jede Firma bekommt ihr eigenes Logo und ihre eigenen Farben. Der Betrieb läuft ohne Docker auf einem oder mehreren Servern; welcher Teil wo läuft, steht in einer Konfigurationsdatei.

## Begriffe

| Begriff | Bedeutung |
| --- | --- |
| **Firma** | Mandant. Hat Teams, Benutzer, Logo und Farben. Daten verschiedener Firmen sind streng getrennt. |
| **Team** | Gruppe von Personen einer Firma mit eigenem Schichtplan. Teams sind voneinander unabhängig. |
| **Schicht** | Regel für wiederkehrende Arbeitszeiten, z. B. „Frühdienst, Mo–Fr, 6:00–14:00, 30 min Pause“. |
| **Schichteinsatz** | Eine Schicht an einem bestimmten Tag mit der eingeteilten Person, z. B. „Frühdienst am 14.12., Anna“. |
| **Rotationsgruppe** | Reihenfolge von Personen (oder bei Aufgaben auch Schichten), die sich in einem festen Rhythmus abwechseln. |
| **Aufgabe** | Etwas, das an bestimmten Tagen zu erledigen ist, z. B. „Kaffeemaschine entkalken“. Hängt an einer Schicht oder an einer Rotation. |
| **Abwesenheit** | Urlaub (mit Freigabe) oder Krankheit. |
| **Ausnahme** | Abweichung vom regulären Plan: Tausch, Vertretung, Abwesenheit, manuelle Änderung. |

## Rollen und Rechte

Eine Person gehört zu genau **einer Firma**, kann dort aber in **mehreren Teams** sein. Die Admin-Rolle und die Mitgliedschaft im Team sind getrennt: Ein Team-Admin kann selbst Schichten haben, muss aber nicht.

| Rolle | Wer vergibt sie | Darf |
| --- | --- | --- |
| **System-Admin** | Installation (Kommandozeile) | Firmen anlegen, sperren, löschen; ersten Firmen-Admin einladen; Updates der Installation ansehen und starten; Systemeinstellungen |
| **Firmen-Admin** (mehrere möglich) | System-Admin oder anderer Firmen-Admin | Logo, Farben und Einstellungen der Firma; Teams anlegen und löschen; Team-Admins bestimmen; Benutzer der Firma verwalten |
| **Team-Admin** (mehrere möglich) | Firmen-Admin oder anderer Team-Admin | Mitglieder einladen und entfernen; Platzhalter anlegen und ersetzen; Schichten, Rotationen und Aufgaben pflegen; Urlaub freigeben; Plan manuell ändern; Team-Einstellungen |
| **Mitglied** | Team-Admin (Einladung) | Eigene Schichten und Team-Übersicht sehen; Tausch anfragen und beantworten; Urlaub beantragen; Krankmeldung (je nach Team-Einstellung); Benachrichtigungen einstellen |

**Wer darf krankmelden?** Einstellung pro Team, eine von:

1. nur die Person selbst und Team-Admins
2. jedes Mitglied des Teams (für sich und andere)
3. nur Team-Admins

**Standard ist Stufe 2:** Jedes Mitglied kann krankmelden. Team-Admins können das pro Team einschränken.

## Funktionen

### Sprachen

- Deutsch und Englisch von Anfang an, auf Webseite, Apps, E-Mails und Push-Nachrichten.
- Die Firma legt eine Standardsprache fest, jede Person kann ihre eigene wählen. Ohne Wahl gilt die Sprache des Geräts bzw. Browsers.
- Alle Texte liegen gemeinsam in `shared/localization/` (wie bei Pfadra), damit sie auf allen Plattformen gleich sind.
- Feiertagsnamen, Datums- und Zeitformate folgen der gewählten Sprache.

### Anmeldung und Einladung

- Anmeldung mit **E-Mail und Passwort** oder mit einem **Microsoft-Konto** (Entra ID, Arbeits- und private Konten). Ein Konto kann beide Wege verknüpfen.
- Neue Personen kommen **nur über eine Einladung** in eine Firma: Ein Admin gibt die E-Mail-Adresse ein, die Person bekommt einen Link und registriert sich darüber (oder meldet sich mit Microsoft an). So ist jede Person sofort der richtigen Firma zugeordnet.
- Offene Einladungen zeigen den Link aus der E-Mail mit „Link kopieren“, damit ein Admin ihn auch ohne Mailserver weitergeben kann. Der Link gilt nur einmal und nur, bis die Einladung abläuft. Für Einladungen von vor dieser Funktion lässt sich ein neuer Link erzeugen, der den aus der E-Mail ersetzt.
- Ist die Adresse schon ein Konto derselben Firma, wird die Person direkt ins Team eingetragen und bekommt nur einen Hinweis.
- Wie bei Pfadra: kurzlebiges Zugangstoken (JWT) plus Refresh-Token, Passwörter als scrypt-Hash, E-Mail-Bestätigung, „Passwort vergessen“.

### Platzhalter (fiktive Mitglieder)

- Team-Admins können **Platzhalter** anlegen: fiktive Mitglieder ohne E-Mail und ohne Anmeldung, z. B. „Neue Stelle“ für eine noch offene Stelle oder um den Plan vorab durchzuspielen.
- Platzhalter lassen sich wie echte Personen fest einer Schicht zuweisen, in Rotationen einreihen und im Plan einsetzen. Sie gehören zu genau einem Team und können weder Admin sein noch Benachrichtigungen bekommen.
- **Ersetzen:** Ein Platzhalter lässt sich durch ein vorhandenes Mitglied ersetzen, oder man lädt eine neue Person „anstelle des Platzhalters“ ein. Die echte Person übernimmt dann feste Schichten, Plätze in Rotationen und Änderungen im Plan; der Platzhalter wird gelöscht.
- Ein Platzhalter, der noch eingeplant ist, lässt sich nicht einfach löschen, damit keine Lücken im Plan entstehen.

**Farben:** Jedes Teammitglied hat eine Farbe, mit der seine Schichten im Plan eingefärbt werden. Ohne eigene Wahl vergibt das System automatisch eine Farbe aus einer Palette; Team-Admins können sie unter Mitglieder ändern. Die Farbe gilt pro Team, beim Ersetzen eines Platzhalters übernimmt die echte Person dessen Farbe.

### Firmen und Branding

- Pro Firma: Name, Logo (hell und dunkel), Primär- und Akzentfarbe, Zeitzone, Sprache.
- Die Farben werden beim Speichern auf ausreichenden Kontrast (WCAG AA) geprüft. Ist der Kontrast zu schwach, schlägt die Seite eine angepasste Variante vor.
- Web und Apps laden das Branding nach der Anmeldung über die API. Vor der Anmeldung erscheint das neutrale Shifts-Design.

### Schichten

Eine Schicht hat:

- Name, Farbe, Start- und Endzeit (darf über Mitternacht gehen), Wochentage (beliebig, auch Samstag und Sonntag)
- Arbeitszeiten wahlweise pro Wochentag, z. B. Mo–Do 06:00–14:00 und Fr 06:00–12:00
- optional Pausen (Dauer oder feste Uhrzeit)
- Gültig ab und **Ablaufdatum** (optional, im Dialog einstellbar; ab dem Folgetag entfällt die Schicht)
- Besetzung: **fest zugewiesen** (eine Person), **Rotation** (eine Rotationsgruppe) oder **dieselbe Person wie eine andere Schicht** (geteilte Schicht: wer an dem Tag die andere Schicht tatsächlich hat, auch nach Tausch oder Vertretung, hat auch diese; sie zählt nicht in der Rotation mit; findet die andere Schicht an dem Tag nicht statt, macht sie, wer die andere Schicht theoretisch gehabt hätte)
- Position in der Schichtliste (Drag & Drop): bestimmt die Reihenfolge im Plan und den Versatz in Rotationen
- Markierung **„wichtig“**: Diese Schicht darf nicht unbesetzt bleiben
- Verhalten an Feiertagen (nur im Team-Modus „pro Schicht“): entfällt oder findet statt

### Feiertage

- Gesetzliche Feiertage werden im Server berechnet (fest und ostergebunden), ohne externen Dienst. Zum Start: Deutschland mit allen Bundesländern; Österreich und Schweiz lassen sich später ergänzen.
- Die Firma legt eine Standard-Region fest (Land und Bundesland); ein Team kann eine eigene Region haben, falls es an einem anderen Standort arbeitet.
- Admins können **eigene freie Tage** ergänzen (z. B. Betriebsruhe, Heiligabend, Rosenmontag) und einzelne gesetzliche Feiertage für ihr Team ausblenden.
- Feiertage erscheinen in allen Kalenderansichten. Urlaubsanträge zählen Feiertage nicht als Urlaubstage.

**Umgang mit Feiertagen pro Team** (Team-Einstellung, eine von):

| Modus | Bedeutung |
| --- | --- |
| **Feiertagsschichten** (Standard) | Normale Schichten entfallen; es gelten die Feiertagsschichten des Teams. Gibt es keine passende, ist der Tag frei. |
| **Frei** | Normale Schichten entfallen, es wird nicht gearbeitet. |
| **Normale Schichten** | Feiertage werden nur angezeigt, der Plan läuft wie an jedem anderen Tag. |
| **Pro Schicht** | Jede normale Schicht hat ihre eigene Einstellung „entfällt“ oder „findet statt“; zusätzlich können Feiertagsschichten gelten. |

### Feiertagsschichten

Eine Feiertagsschicht ist eine besondere Schicht, die nur an Feiertagen gilt. Ein Team kann mehrere haben, z. B. „Feiertagsbereitschaft“ und „Feiertags-Frühdienst“.

- **Gilt für:** alle Feiertage oder nur ausgewählte (z. B. nur Weihnachten und Ostern, eigene freie Tage eingeschlossen).
- **Wird gearbeitet?** Nein: Der Tag ist frei, es entsteht kein Einsatz. Ja: Die Feiertagsschicht hat eigene Zeiten und Pausen und kann als „wichtig“ markiert werden.
- **Wer übernimmt sie**, eine von drei Möglichkeiten:
  - eine **feste Person**,
  - eine **Rotationsgruppe** (eigene Reihenfolge nur für Feiertage, gezählt in Feiertagen statt in Tagen oder Wochen),
  - eine **andere Schicht:** wer an diesem Tag regulär diese Schicht gehabt hätte, übernimmt die Feiertagsschicht. Beispiel: Wer laut Rotation am Ostermontag Frühdienst hätte, macht die Feiertagsbereitschaft. Fällt der Feiertag auf einen Tag, an dem die Schicht nie stattfindet (z. B. Samstag bei Mo–Fr), übernimmt, wer sie hätte, fände sie an diesem Tag statt.
- Ohne passende Feiertagsschicht ist ein Feiertag für das Team frei.
- Tausch, Urlaub und Krankheit wirken auf Feiertagseinsätze genauso wie auf normale Einsätze.

### Rotationsgruppen

- Geordnete Liste von Personen und ein Rhythmus: täglich, wöchentlich, alle *n* Tage oder Wochen.
- Startdatum, ab dem die Reihenfolge gilt.
- Eine Rotationsgruppe kann mehrere Schichten bedienen. Beispiel: Früh- und Spätdienst nutzen dieselbe Gruppe mit Versatz, damit dieselbe Person nicht beide hat. Der Versatz ergibt sich aus der Reihenfolge der Schichten (Drag & Drop in der Schichtliste).
- Tägliche Rotation zählt nur Tage, an denen die Schicht stattfindet (bei einer Mo–So-Schicht jeden Tag, bei einer Mo–Fr-Schicht keine Wochenenden); wöchentliche Rotation zählt Wochen und wechselt an einem frei wählbaren Wechseltag (Standard Montag). Feiertage, Urlaub und Krankheit halten die Rotation nicht an.
- Änderungen an der Gruppe (Person kommt hinzu oder geht) gelten ab einem Stichtag; die Vergangenheit bleibt unverändert. Ab dem Stichtag geht es mit der Person weiter, die nach der zuletzt eingeteilten kommt.

### Tausch

- Ein Mitglied wählt einen oder mehrere eigene Schichteinsätze (einzelner Tag oder ganzer Block, z. B. eine Woche) und fragt ein anderes Mitglied an.
- Optional bietet es dafür Einsätze der anderen Person an (echter Tausch) oder gibt nur ab (Übernahme).
- Die andere Person nimmt an oder lehnt ab. Bei Annahme wird der Plan sofort angepasst, beide und die Team-Admins sehen es im Verlauf.
- Eine offene Anfrage verfällt, wenn der betroffene Tag vorbei ist.
- Angefragt wird aus „Mein Plan“ heraus. Zur Auswahl stehen nur Mitglieder, die am Tag anwesend sind; eigene Einsätze bis 14 Tage danach lassen sich als Block dazunehmen. Ein Einsatz steckt höchstens in einer offenen Anfrage. Bei der Annahme prüft der Server erneut, ob die Einsätze noch den Personen gehören.
- Den Verlauf sehen beide Personen und die Team-Admins (Team-Verwaltung → „Tausch“).

### Aufgaben

- Name, Beschreibung, Wochentage bzw. Rhythmus, gültig ab und optional ein **Ablaufdatum**.
- Optional **Anfangs- und Endzeit**; die Tagesansicht zeigt die Aufgabe dann als Balken bei der zuständigen Person.
- Reihenfolge per Drag & Drop, so erscheinen die Aufgaben auch im Plan.
- Zuordnung:
  - an **eine Schicht**: wer die Schicht hat, hat die Aufgabe, oder
  - an **eine Rotation**: Die Rotation kann Personen oder Schichten enthalten. Beispiel: „Montag Frühdienst, Dienstag Spätdienst, …“ oder „Anna, Ben, Clara, …“.
- Wer zuständig ist, berechnet die API wie den Plan, gespeichert werden nur die Regeln und die Haken:
  - **Rotation von Personen:** wechselt an jedem Tag, an dem die Aufgabe fällig ist. Ist die Person abwesend, übernimmt die nächste anwesende Person der Gruppe (als „Vertretung“ markiert).
  - **Schicht:** Hat die Schicht eine Vertretung, hat diese die Aufgabe. Ist die Schicht an dem Tag unbesetzt oder findet nicht statt, geht die Aufgabe an die nächste besetzte Schicht in der Schichtliste des Teams.
  - **Rotation von Schichten:** an jedem fälligen Tag die nächste Schicht der Reihenfolge; wer diese Schicht hat, hat die Aufgabe. Ist diese Schicht unbesetzt oder findet an dem Tag nicht statt, geht die Aufgabe an die nächste besetzte Schicht in der Reihenfolge der Aufgabe.
- **Von Hand umverteilen:** Ein Team-Admin kann eine Aufgabe an einem einzelnen Tag im Plan einer anderen Person geben oder die Zuweisung zurücksetzen. Das gilt nur für diesen Tag, die Regel bleibt.
  - An Feiertagen entfällt eine Aufgabe, außer „auch an Feiertagen“ ist eingeschaltet.
- Wird eine Schicht ab einem Stichtag geändert, hängen ihre Aufgaben an der neuen Fassung.
- **Bestätigung pro Aufgabe einstellbar:** Ist sie eingeschaltet, muss die zuständige Person die Aufgabe als erledigt abhaken. Abhaken kann die zuständige Person oder ein Team-Admin, frühestens am Tag selbst. Nicht bestätigte Aufgaben der letzten 14 Tage erscheinen im Reiter „Aufgaben“ der Team-Verwaltung. Ist sie aus, wird die Aufgabe nur angezeigt.

### Urlaub

- Jedes Mitglied trägt Urlaub im Kalender ein. Ein Team-Admin gibt ihn frei oder lehnt ihn ab.
- Ist die Person in mehreren Teams, braucht der Antrag die Freigabe in jedem betroffenen Team. Lehnt ein Team ab, ist der Antrag abgelehnt; wirksam wird er erst, wenn alle Teams freigegeben haben.
- Eigener Urlaub lässt sich zurückziehen, solange er nicht vorbei ist. Zwei Abwesenheiten im selben Zeitraum gibt es nicht.
- **Hinweis beim Antrag:** Würde eine wichtige Schicht durch den Urlaub unbesetzt, zeigt der Antrag das dem Admin an. Es gibt keine automatische Sperre, der Admin entscheidet.
- Urlaubstage zählen nach den Arbeitstagen des Teams (Team-Einstellung, Standard Mo–Fr), ohne Feiertage.
- Freigegebener Urlaub wird im Plan berücksichtigt (siehe [Wie der Plan entsteht](#wie-der-plan-entsteht)).

### Krankheit

- Eine Person wird für einen oder mehrere Tage als krank markiert (wer das darf, siehe Rollen).
- Die betroffenen Einsätze erscheinen als „fällt aus“, die **Aufgaben aller Tage der Krankmeldung** werden auf die anwesenden Personen der Rotation bzw. Schicht neu verteilt. Wird die Krankmeldung verlängert oder verkürzt, passt sich die Verteilung an.
- Alle Team-Admins bekommen sofort eine **Nachricht, dass die Planung geprüft werden muss**, besonders bei wichtigen Schichten Das gilt auch für Admins, die die Krankmeldung selbst eintragen, ebenso bei Urlaubsanträgen.
- Die Person kann sich gesund melden; ein Admin kann eine Krankmeldung zurücknehmen.
- Gesund melden beendet die Krankmeldung gestern; beginnt sie erst heute oder später, entfällt sie. Verlängern oder verkürzen darf, wer auch krankmelden darf; bei einer Verlängerung bekommen die Admins erneut eine Nachricht.

### Vertretungen

- Vertretungen gibt es **nur für wichtige Schichten**, und nur ein Team-Admin trägt sie ein.
- Fällt eine wichtige Schicht durch Urlaub oder Krankheit aus, sehen die Admins sie als unbesetzt (Admin-Übersicht und Nachricht) und wählen eine Vertretung aus den vorgeschlagenen Personen.
- Die Vertretung bekommt eine Benachrichtigung; der Einsatz erscheint in ihren Schichten mit dem Vermerk „Vertretung“.
- Wichtige Schichten der nächsten 7 Tage, die niemand hat, melden sich bei den Team-Admins (pro Einsatz einmal).

### Ansichten

- **Meine Schichten:** Liste und Kalender der eigenen Einsätze über alle Teams, mit Aufgaben.
- **Team-Übersicht:** Tages-, Wochen- und Monatsansicht aller Einsätze, Abwesenheiten und unbesetzten Schichten. Unter den Schichten stehen unter „Abwesend“ die eingeplanten Personen, die Urlaub haben oder krank sind. Ob Urlaub oder krank, sehen nur Team-Admins und die Person selbst, alle anderen sehen „abwesend“. Die Tagesansicht zeigt die Schichten als Balken auf einem Zeitstrahl von 0 bis 24 Uhr, mit einer Linie für die aktuelle Uhrzeit (Zeitzone der Firma); Nachtdienste vom Vortag erscheinen mit ihrem Rest. Die Zeiten stehen links unter dem Schichtnamen. Zeiten außerhalb der **Bürozeiten** des Teams sind schattiert.
- **Team-Einstellungen:** Arbeitstage für die Urlaubszählung, Feiertagsmodus und Region, wer krankmelden darf, **Wochenbeginn** der Wochenansicht (Standard Montag) und **Bürozeiten** (optional pro Wochentag).
- **Blick in die Zukunft:** In jeder Ansicht lässt sich ein beliebiges Datum wählen, auch Monate oder Jahre voraus. Gezeigt wird der Stand nach heutigem Wissen (Regeln, Feiertage, bekannte Tausche und Abwesenheiten); spätere Änderungen sind darin natürlich nicht enthalten.
- **Admin-Übersicht:** offene Urlaubsanträge, Krankmeldungen, unbesetzte wichtige Schichten.

### Kalender

- Pro Firma und pro Team gibt es einen Kalender für Informationen an einzelnen Tagen oder Zeiträumen, z. B. Betriebsversammlung, Inventur oder Schulung. Ein Eintrag hat Datum (optional bis), ist ganztägig oder hat eine Anfangszeit (Endzeit optional), dazu Titel und eine Notiz.
- Firmeneinträge legen Firmen-Admins an (Firma → Kalender), Teameinträge die Team-Admins (Team-Verwaltung → Kalender).
- Die Einträge erscheinen im Team-Plan: in der Tagesansicht unter dem Datum, in Woche und Monat als eigene Zeile „Kalender“ (Klick zeigt die Notiz). Unter „Mein Plan“ erscheinen die Einträge der Firma und aller eigenen Teams.

### Kalender-Abo (iCal)

- Jede Person kann unter „Konto“ einen privaten iCal-Link erstellen. Outlook, Google, Apple und andere Kalender abonnieren ihn und zeigen die eigenen Schichten der letzten 30 und nächsten 365 Tage, mit Team, Vermerk (Vertretung, Tausch, geändert) und Link zum Plan.
- Der Link enthält einen zufälligen Schlüssel, eine Anmeldung ist nicht nötig. „Neuer Link“ macht den bisherigen ungültig, „Ausschalten“ beendet das Abo.
- Kalender-Programme holen Änderungen selbst ab, je nach Programm im Abstand von Minuten bis Stunden.

### Auswertung und Export

- Team-Admins (und Firmen-Admins) finden in der Team-Verwaltung den Reiter „Auswertung“. Zeitraum: Woche (nach Wochenbeginn des Teams), Monat, Quartal, Jahr mit Vor/Zurück, oder frei gewählt (höchstens 400 Tage). Optional eingeschränkt auf eine Schicht oder eine Person.
- **Nach Schichten:** Tage, besetzt, offen, ausgefallen (Person abwesend), unbesetzt (wichtig), Stunden, Änderungen (Vertretung, Tausch, manuell) und wer die Schicht wie oft hatte.
- **Nach Personen:** Einsätze, Stunden, Wochenend- und Feiertagseinsätze, Vertretungen, Tausch, ausgefallene Einsätze, Urlaubs- und Krankheitstage, erledigte Aufgaben und Einsätze je Schicht.
- **Einsätze:** jeder Einsatz mit Datum, Zeit, Stunden, Person, eingeteilter Person, Status, Änderung und Abwesenheit.
- Grundlage ist der berechnete Plan mit allen Ausnahmen. Stunden ohne Pausen, nur besetzte Einsätze. Urlaubs- und Krankheitstage zählen wie beim Urlaubsantrag nach den Arbeitstagen des Teams ohne Feiertage, gekürzt auf den Zeitraum.
- Export: Excel (.xlsx, ein Blatt je Ansicht, echte Zahlen und Daten, Filter), CSV (angezeigte Ansicht; deutsch mit Semikolon und Dezimalkomma, UTF-8), PDF (A4 quer, angezeigte Ansicht mit Zusammenfassung) und JSON. Erzeugt werden die Dateien im Server ohne zusätzliche Bibliotheken.

### Benachrichtigungen

- Jede Nachricht erscheint in der Webseite unter der Glocke. Pro Anlass wählt jede Person, ob sie zusätzlich eine E-Mail bekommt (später auch Push in den Apps). Standard: E-Mail an, Erinnerung an kommende Schichten aus.
- Die Erinnerung an kommende Schichten hat einen wählbaren Vorlauf (30 Minuten bis 24 Stunden) und kommt pro Einsatz nur einmal.
- E-Mails laufen über eine Warteschlange in der Datenbank. Jeder API-Server holt sich Arbeit mit `FOR UPDATE SKIP LOCKED`, so geht auch der Betrieb mit mehreren Web-Servern ohne doppelte E-Mails. Fehlgeschlagene E-Mails werden bis zu fünfmal mit wachsendem Abstand erneut versucht.
- Wer selbst etwas ändert, bekommt dazu keine Nachricht. Platzhalter bekommen nie Nachrichten.
- Anlässe: kommende Schicht (Vorlauf einstellbar), Tauschanfrage und Antwort, Urlaub freigegeben/abgelehnt, Planänderung bei eigenen Einsätzen; für Admins: Krankmeldung, neuer Urlaubsantrag, unbesetzte wichtige Schicht.

### Weitere Vorschläge

Nicht Teil der ersten Etappen, aber im Datenmodell berücksichtigt:

- **Kalender-Abo (iCal):** eigene Schichten im Kalender des Handys oder in Outlook
- **Wunsch- und Sperrzeiten** der Mitglieder, als Hinweis für Admins
- **Änderungsverlauf** pro Einsatz (wer hat wann was geändert)
- **PDF-Export** des Plans für den Aushang
- **Selbstregistrierung von Firmen** (mit Testphase und ggf. Bezahlung); bis dahin legt der System-Admin Firmen an

## Wie der Plan entsteht

Der Plan wird **nicht** für Monate im Voraus als fertige Tabelle gespeichert. Gespeichert werden nur die **Regeln** (Schichten, Rotationen, Aufgaben) und die **Ausnahmen** (Tausch, Abwesenheit, manuelle Änderung). Für einen Zeitraum berechnet die API den Plan so:

1. Für jeden Tag alle gültigen Schichten bestimmen (Wochentag, gültig von/bis). An einem Feiertag der Team-Region entscheidet der Feiertagsmodus des Teams, welche normalen Schichten entfallen und welche Feiertagsschichten gelten.
2. Besetzung bestimmen:
   - fest zugewiesen: die Person
   - Rotation: am Start bekommt die n-te Schicht die n-te Person; vorwärts wechselt jede Person danach von Versatz 0 zu 1 zu 2 (Details in planregeln.md)
   - Feiertagsschicht mit „andere Schicht“: die Person, die die angegebene Schicht an diesem Tag ohne Feiertag gehabt hätte (vor Ausnahmen)
   - Feiertagsrotation: Position = (Anzahl Feiertage seit Startdatum, für die die Schicht gilt) mod Anzahl Personen
3. Ausnahmen anwenden, in dieser Reihenfolge: manuelle Änderung, Tausch, Abwesenheit (Urlaub, Krankheit).
4. Ist die Person abwesend, rückt niemand automatisch nach:
   - normale Schicht: Der Einsatz **fällt aus**, ohne Vertretung.
   - wichtige Schicht: Der Einsatz ist **unbesetzt** und wird hervorgehoben, bis ein Team-Admin eine **Vertretung** einträgt. Die Seite schlägt dafür Personen vor, die an dem Tag da sind und keinen anderen Einsatz haben.
5. Aufgaben den Einsätzen bzw. Personen zuordnen; an jedem Tag einer Krankmeldung die Aufgaben der kranken Person auf die anwesenden Personen neu verteilen.

Vorteile: Änderungen an Regeln wirken sofort, ohne dass Daten neu erzeugt werden müssen, und der Plan ist beliebig weit in die Zukunft sichtbar. Damit die Vergangenheit stabil bleibt, gelten Regeländerungen immer erst ab einem Stichtag (alte Fassung bekommt ein Enddatum, neue Fassung ein Startdatum).

Die Berechnung liegt nur im Server. Web und Apps zeigen das Ergebnis an und rechnen nicht selbst.

Die genauen Rechenregeln mit Prüfwerten stehen in [`planregeln.md`](planregeln.md), ähnlich `docs/planungsseite.md` bei Pfadra. Die Server-Tests prüfen genau diese Werte.

## Datenmodell

Vereinfachte Übersicht der Tabellen (PostgreSQL). Alle firmenbezogenen Tabellen tragen `organization_id`, damit jede Abfrage nach Firma gefiltert werden kann.

```
organizations        id, name, slug, timezone, locale, logo_light, logo_dark,
                     color_primary, color_accent, holiday_country, holiday_subdivision,
                     status, created_at
users                id, organization_id (null nur beim System-Admin), email, name,
                     password_hash, is_system_admin, is_org_admin, locale, created_at
user_identities      user_id, provider ('microsoft'), subject, tenant_id
invitations          id, organization_id, team_id?, email, role, token_hash, expires_at, accepted_at
refresh_tokens       wie bei Pfadra

teams                id, organization_id, name, color, holiday_country?, holiday_subdivision?,
                     holiday_mode ('holiday_shifts' | 'off' | 'regular' | 'per_shift'),
                     workdays (bitmask, Standard Mo–Fr, für die Urlaubszählung),
                     sick_report_policy
                     ('self_and_admins' | 'members' | 'admins', Standard 'members'),
                     created_at
team_members         team_id, user_id, is_admin, is_scheduled, color, joined_at, left_at

shifts               id, team_id, name, color, start_time, end_time, weekdays (bitmask), day_times (jsonb, Zeiten je Wochentag),
                     breaks (jsonb), valid_from, valid_to, is_critical,
                     kind ('regular' | 'holiday'), on_holiday ('skip' | 'run', nur bei 'per_shift'),
                     holiday_scope ('all' | 'selected'), holiday_works (bool),
                     assignment ('fixed' | 'rotation' | 'shift'), user_id?, rotation_group_id?,
                     source_shift_id?, rotation_offset
shift_holidays       shift_id, holiday_key (z. B. 'easter_monday') oder custom_holiday_id
rotation_groups      id, team_id, name, period_unit ('day' | 'week' | 'holiday'), period_length, start_date
rotation_entries     rotation_group_id, position, user_id? | shift_id?, valid_from, valid_to

custom_holidays      id, organization_id, team_id? (leer = ganze Firma), date, name,
                     kind ('extra' | 'suppress')

tasks                id, team_id, name, description, weekdays, on_holiday ('skip' | 'run'),
                     requires_confirmation (bool),
                     valid_from, valid_to,
                     target ('shift' | 'rotation'), shift_id?, rotation_group_id?
task_completions     task_id, date, user_id, completed_at

absences             id, user_id, kind ('vacation' | 'sick'), start_date, end_date,
                     status ('requested' | 'approved' | 'rejected' | 'active' | 'ended'),
                     created_by, decided_by, decided_at, note
absence_approvals    absence_id, team_id, status, decided_by, decided_at

swap_requests        id, team_id, from_user_id, to_user_id, status, created_at, answered_at
swap_items           swap_request_id, shift_id, date, direction ('give' | 'take')
plan_overrides       id, team_id, shift_id, date, user_id?, reason ('swap' | 'manual' | 'cover'),
                     source_id, created_by, created_at

notification_prefs   user_id, channel ('push' | 'email'), event, lead_minutes
devices              user_id, platform, push_token, last_seen
notifications        id, user_id, event, payload, sent_at, read_at
audit_log            id, organization_id, actor_id, action, entity, entity_id, data, created_at
```

## Architektur und Technik

Wie bei Pfadra:

```
  Web (React)     Android (Compose)     iOS (SwiftUI)
        └───────────────┬────────────────────┘
                        │ HTTPS
               vorgeschalteter Reverse-Proxy (Zertifikat)
                        │ HTTP
          ┌─────────────▼──────────────┐
          │ shifts-web                  │  Caddy: Webseite, /v1 → API
          │ API (Node.js) 127.0.0.1:8080│  Konten, Firmen, Teams, Plan
          └─────────────┬───────────────┘
                        │ PostgreSQL (verschlüsselt, wenn auf anderem Rechner)
              ┌─────────▼─────────┐
              │ shifts-db          │  PostgreSQL, tägliche Sicherung
              └────────────────────┘
```

| Teil | Technik |
| --- | --- |
| API | Node.js (≥ 22), TypeScript, Fastify, `pg`, `jose`, `nodemailer` |
| Webseite | TypeScript, React 19, Vite, Vitest |
| Android | Kotlin, Jetpack Compose |
| iOS | Swift, SwiftUI |
| Datenbank | PostgreSQL |
| Gemeinsam | `shared/api/openapi.yaml` (OpenAPI 3.1), `shared/design/` (Design-Tokens), `shared/localization/` |
| Webserver | Caddy (nur HTTP, HTTPS macht der vorgeschaltete Proxy) |
| Push | APNs (iOS) direkt; Android über Firebase Cloud Messaging. Push-Nachrichten enthalten nur kurze Texte ohne Gesundheitsdaten (z. B. „Planänderung im Team X“). |

**Branding und Design-Tokens:** Die Grundfarben kommen wie bei Pfadra aus `shared/design/`. Die Firmenfarben überschreiben zur Laufzeit nur Primär- und Akzentfarbe (Web: CSS-Variablen, Apps: Theme). Alles andere (Abstände, Schrift, Status-Farben wie „unbesetzt“) bleibt fest, damit der Plan überall gleich lesbar ist.

**Repo-Aufbau** (wie Pfadra):

```
server/   API
web/      Webseite
android/  Android-App
ios/      iOS-App
shared/   API-Spezifikation, Design-Tokens, Übersetzungen
infra/    Install-Skripte und shifts.env.example
docs/     Konzept, Planregeln, Bilder
```

## Betrieb ohne Docker

Ubuntu Server LTS, eingerichtet mit Skripten aus `infra/`, die man mehrfach ausführen kann. Eine gemeinsame Datei `/etc/shifts/shifts.env` legt fest, wo welcher Teil läuft:

```sh
# Rollen dieses Rechners: web, db (oder beide)
# Auf getrennten Servern ist der Wert je Rechner verschieden, alles andere gleich.
SHIFTS_ROLES="web db"

SHIFTS_WEB_IP=192.168.1.210
# Gleiche IP wie SHIFTS_WEB_IP (oder 127.0.0.1) = Datenbank auf demselben Rechner
SHIFTS_DB_IP=192.168.1.210
```

- **Ein Rechner:** `SHIFTS_ROLES="web db"`, beide IPs gleich. Die API verbindet sich lokal über einen Unix-Socket, die Datenbank ist von außen nicht erreichbar.
- **Getrennt:** auf dem DB-Server `SHIFTS_ROLES=db`, auf dem Web-Server `SHIFTS_ROLES=web`. Die Datenbank nimmt dann nur TLS-Verbindungen von `SHIFTS_WEB_IP` an.
- `infra/install.sh` liest `SHIFTS_ROLES` und richtet die passenden Teile ein (Firewall, Dienste, Sicherung). Ausrollen mit `sudo shifts-deploy` wie bei Pfadra.
- **Updates:** System-Admins sehen auf der Seite „Update“, was es auf GitHub Neues gibt, wählen die Quelle (Zweig `main` oder letzte Version) und starten das Update. Die API legt dafür nur eine leere Datei an; eine systemd-Path-Unit startet das feste Skript als root. Ein Update geht nie auf einen älteren Stand zurück. Details: `infra/README.md`.
- Später erweiterbar um mehrere Web-Server hinter dem Proxy (die API speichert keinen Zustand im Speicher; Benachrichtigungen laufen über eine Warteschlange in der Datenbank).

## Datenschutz

Weil die Software anderen Firmen angeboten wird, gilt die DSGVO von Anfang an:

- **Strikte Trennung der Firmen** in jeder Abfrage (`organization_id`), mit Tests, die Zugriffe über Firmengrenzen ausschließen.
- **Krankmeldungen** sind Gesundheitsdaten (Art. 9 DSGVO). Gespeichert wird nur „krank von–bis“, nie ein Grund. Normale Mitglieder sehen im Plan nur „fällt aus“, den Grund sehen nur Team-Admins und die Person selbst.
- **Löschen und Export:** Firmen-Admins können Personen entfernen (mit ihnen verschwinden Abwesenheiten, Mitgliedschaften, Tauschanfragen und Benachrichtigungen); System-Admins können Firmen samt allen Daten löschen. Jede Person kann unter „Konto“ alle zu ihr gespeicherten Daten als JSON herunterladen (Art. 15 und 20 DSGVO).
- **Löschfristen:** Beendete Abwesenheiten werden nach einer Frist gelöscht, die die Firma einstellt (6 bis 120 Monate oder nie, Standard 24 Monate). Benachrichtigungen werden nach 180 Tagen gelöscht. Die API prüft das beim Start und danach alle sechs Stunden.
- **Protokoll** aller Admin-Änderungen (`audit_log`).
- Für den Betrieb für andere Firmen braucht es einen Auftragsverarbeitungsvertrag (AVV), Impressum und Datenschutzerklärung. Das ist eine organisatorische Aufgabe, keine technische.

## Umsetzung in Etappen

| Etappe | Inhalt |
| --- | --- |
| **1 Konzept** | dieses Dokument, Planregeln mit Prüfwerten, Issues pro Feature |
| **2 MVP Backend und Web** | Repo-Gerüst, Install-Skripte (ein oder zwei Rechner), Anmeldung (E-Mail, Microsoft), Einladungen, System-/Firmen-/Team-Verwaltung, Branding, Feiertage, Schichten, Rotationen, Plan-Berechnung, „Meine Schichten“ und Team-Übersicht |
| **3 Team-Funktionen** | Tausch, Urlaub mit Freigabe und Hinweis, Krankmeldung mit Admin-Nachricht und Neuverteilung, Aufgaben, E-Mail-Benachrichtigungen |
| **4 Apps** | Android und iOS mit allen Funktionen, Push-Benachrichtigungen |

## Offene Fragen

Zurzeit keine. Alle Fragen aus der ersten Fassung sind entschieden und oben eingearbeitet.
