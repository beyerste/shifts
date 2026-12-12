import type { Locale } from '../validate.ts'

/** Anlässe für Benachrichtigungen; die letzten drei bekommen nur Admins */
export const EVENTS = ['upcoming_shift', 'plan_changed', 'swap_request', 'swap_answer', 'vacation_decided', 'sick_report', 'vacation_requested', 'unstaffed_critical'] as const
export type NotificationEvent = (typeof EVENTS)[number]
export const ADMIN_EVENTS: readonly NotificationEvent[] = ['sick_report', 'vacation_requested', 'unstaffed_critical']

/**
 * Inhalt einer Nachricht. Namen werden beim Anlegen eingetragen, damit die Nachricht auch später
 * noch lesbar ist, wenn sich etwas umbenennt.
 */
export type NotificationData = {
  team?: string
  teamId?: string
  shift?: string
  date?: string
  /** "HH:MM–HH:MM" */
  time?: string
  person?: string
  from?: string
  to?: string
  /** Für Antworten und Entscheidungen */
  accepted?: boolean
  count?: number
  /** Pfad in der Webseite, z. B. /teams/… */
  link?: string
}

const formatDate = (date: string | undefined, locale: Locale) =>
  date
    ? new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'de-DE', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
    : ''

type Render = (d: NotificationData, date: (s?: string) => string) => { title: string; text: string }

const TEXTS: Record<NotificationEvent, Record<Locale, Render>> = {
  upcoming_shift: {
    de: (d, f) => ({ title: `Bald: ${d.shift} am ${f(d.date)}`, text: `Deine Schicht ${d.shift} (${d.team}) beginnt am ${f(d.date)} um ${d.time?.slice(0, 5)}.` }),
    en: (d, f) => ({ title: `Coming up: ${d.shift} on ${f(d.date)}`, text: `Your shift ${d.shift} (${d.team}) starts on ${f(d.date)} at ${d.time?.slice(0, 5)}.` }),
  },
  plan_changed: {
    de: (d, f) =>
      d.accepted
        ? { title: `Neu für dich: ${d.shift} am ${f(d.date)}`, text: `${d.person} hat dich im Team ${d.team} für ${d.shift} am ${f(d.date)} (${d.time}) eingeteilt.` }
        : { title: `Änderung: ${d.shift} am ${f(d.date)}`, text: `${d.person} hat den Plan im Team ${d.team} geändert: ${d.shift} am ${f(d.date)} ist nicht mehr bei dir.` },
    en: (d, f) =>
      d.accepted
        ? { title: `New for you: ${d.shift} on ${f(d.date)}`, text: `${d.person} assigned you to ${d.shift} on ${f(d.date)} (${d.time}) in the team ${d.team}.` }
        : { title: `Change: ${d.shift} on ${f(d.date)}`, text: `${d.person} changed the plan in the team ${d.team}: ${d.shift} on ${f(d.date)} is no longer yours.` },
  },
  swap_request: {
    de: (d, f) => ({ title: `Tauschanfrage von ${d.person}`, text: `${d.person} fragt dich im Team ${d.team}, ob du ${d.shift} am ${f(d.date)} übernimmst.` }),
    en: (d, f) => ({ title: `Swap request from ${d.person}`, text: `${d.person} asks you in the team ${d.team} to take over ${d.shift} on ${f(d.date)}.` }),
  },
  swap_answer: {
    de: (d, f) => ({ title: d.accepted ? `${d.person} hat den Tausch angenommen` : `${d.person} hat den Tausch abgelehnt`, text: `Deine Anfrage für ${d.shift} am ${f(d.date)} (Team ${d.team}) wurde ${d.accepted ? 'angenommen. Der Plan ist schon angepasst.' : 'abgelehnt.'}` }),
    en: (d, f) => ({ title: d.accepted ? `${d.person} accepted the swap` : `${d.person} declined the swap`, text: `Your request for ${d.shift} on ${f(d.date)} (team ${d.team}) was ${d.accepted ? 'accepted. The plan has already been updated.' : 'declined.'}` }),
  },
  vacation_decided: {
    de: (d, f) => ({ title: d.accepted ? 'Urlaub freigegeben' : 'Urlaub abgelehnt', text: `${d.person} hat deinen Urlaub vom ${f(d.from)} bis ${f(d.to)} im Team ${d.team} ${d.accepted ? 'freigegeben' : 'abgelehnt'}.` }),
    en: (d, f) => ({ title: d.accepted ? 'Vacation approved' : 'Vacation declined', text: `${d.person} ${d.accepted ? 'approved' : 'declined'} your vacation from ${f(d.from)} to ${f(d.to)} in the team ${d.team}.` }),
  },
  sick_report: {
    de: (d, f) => ({ title: `Krankmeldung: ${d.person}`, text: `${d.person} ist vom ${f(d.from)} bis ${f(d.to)} krank gemeldet. Bitte prüfe die Planung im Team ${d.team}${d.count ? `: ${d.count} wichtige Schicht(en) sind unbesetzt` : ''}.` }),
    en: (d, f) => ({ title: `Sick report: ${d.person}`, text: `${d.person} is reported sick from ${f(d.from)} to ${f(d.to)}. Please review the plan of the team ${d.team}${d.count ? `: ${d.count} critical shift(s) are unstaffed` : ''}.` }),
  },
  vacation_requested: {
    de: (d, f) => ({ title: `Urlaubsantrag von ${d.person}`, text: `${d.person} beantragt Urlaub vom ${f(d.from)} bis ${f(d.to)} im Team ${d.team}${d.count ? `. Dabei würden ${d.count} wichtige Schicht(en) unbesetzt` : ''}.` }),
    en: (d, f) => ({ title: `Vacation request from ${d.person}`, text: `${d.person} requests vacation from ${f(d.from)} to ${f(d.to)} in the team ${d.team}${d.count ? `. ${d.count} critical shift(s) would be unstaffed` : ''}.` }),
  },
  unstaffed_critical: {
    de: (d, f) => ({ title: `Unbesetzt: ${d.shift} am ${f(d.date)}`, text: `Die wichtige Schicht ${d.shift} am ${f(d.date)} im Team ${d.team} ist nicht besetzt. Bitte trage eine Vertretung ein.` }),
    en: (d, f) => ({ title: `Unstaffed: ${d.shift} on ${f(d.date)}`, text: `The critical shift ${d.shift} on ${f(d.date)} in the team ${d.team} is unstaffed. Please assign a substitute.` }),
  },
}

export function renderNotification(event: string, data: NotificationData, locale: Locale): { title: string; text: string } {
  const render = TEXTS[event as NotificationEvent]?.[locale] ?? TEXTS[event as NotificationEvent]?.de
  if (!render) return { title: event, text: '' }
  return render(data, (s) => formatDate(s, locale))
}
