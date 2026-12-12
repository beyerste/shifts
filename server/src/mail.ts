import nodemailer from 'nodemailer'
import type { Config } from './config.ts'
import type { Locale } from './validate.ts'

export type Mail = { to: string; subject: string; text: string }
export type Mailer = (mail: Mail) => Promise<void>

/**
 * Verschickt E-Mails über SHIFTS_SMTP_URL. Ohne Mailserver landet die Nachricht nur im
 * Protokoll (journalctl -u shifts-api), damit man Einladungslinks trotzdem findet.
 */
export function createMailer(config: Config['mail'], log: (msg: string) => void): Mailer {
  if (!config.smtpUrl) {
    return async (mail) => log(`E-Mail (kein Mailserver eingerichtet) an ${mail.to}: ${mail.subject}\n${mail.text}`)
  }
  const transport = nodemailer.createTransport(config.smtpUrl)
  return async (mail) => {
    const info = await transport.sendMail({ from: config.from, ...mail })
    log(`E-Mail verschickt an ${mail.to}: ${mail.subject} – Mailserver: ${info.response}`)
  }
}

type Texts = Record<Locale, { subject: string; body: string }>
const fill = (template: string, vars: Record<string, string>) => template.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '')
const make = (texts: Texts) => (to: string, locale: Locale, vars: Record<string, string>): Mail => {
  const t = texts[locale] ?? texts.de
  return { to, subject: fill(t.subject, vars), text: fill(t.body, vars) }
}

export const invitationMail = make({
  de: {
    subject: 'Einladung zu {organization}',
    body:
      'Hallo,\n\n{inviter} hat dich zur Schichtplanung von {organization} eingeladen{team}.\n\n' +
      'Mit diesem Link legst du dein Konto an:\n\n{link}\n\n' +
      'Der Link gilt {days} Tage. Wenn du die Einladung nicht erwartet hast, kannst du diese E-Mail ignorieren.',
  },
  en: {
    subject: 'Invitation to {organization}',
    body:
      'Hi,\n\n{inviter} invited you to the shift planning of {organization}{team}.\n\n' +
      'Use this link to create your account:\n\n{link}\n\n' +
      "The link is valid for {days} days. If you weren't expecting this invitation, you can ignore this email.",
  },
})

export const addedToTeamMail = make({
  de: {
    subject: 'Du bist jetzt im Team {team}',
    body: 'Hallo {name},\n\n{inviter} hat dich in das Team {team} aufgenommen. Deine Schichten findest du hier:\n\n{link}',
  },
  en: {
    subject: 'You are now in the team {team}',
    body: 'Hi {name},\n\n{inviter} added you to the team {team}. You can find your shifts here:\n\n{link}',
  },
})

export const passwordResetMail = make({
  de: {
    subject: 'Passwort zurücksetzen',
    body:
      'Hallo {name},\n\nmit diesem Link legst du ein neues Passwort fest:\n\n{link}\n\n' +
      'Der Link gilt eine Stunde und nur einmal. Wenn du kein neues Passwort angefordert hast, kannst du diese E-Mail ignorieren.',
  },
  en: {
    subject: 'Reset your password',
    body:
      'Hi {name},\n\nuse this link to set a new password:\n\n{link}\n\n' +
      "The link is valid for one hour and can be used once. If you didn't ask for a new password, you can ignore this email.",
  },
})

export const passwordChangedMail = make({
  de: {
    subject: 'Dein Passwort wurde geändert',
    body:
      'Hallo {name},\n\ndas Passwort deines Kontos wurde gerade geändert. Andere Geräte sind dadurch abgemeldet.\n\n' +
      'Warst du das nicht? Dann setze dein Passwort sofort zurück: {link}',
  },
  en: {
    subject: 'Your password was changed',
    body:
      'Hi {name},\n\nthe password of your account was just changed. Other devices have been signed out.\n\n' +
      "Wasn't you? Reset your password right away: {link}",
  },
})
