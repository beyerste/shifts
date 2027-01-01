import type { FastifyReply } from 'fastify'

/** Fehler im Format application/problem+json (RFC 9457). Die Clients übersetzen `code`. */
export class Problem extends Error {
  status: number
  code: string
  title: string
  detail: string | undefined
  /** Zusätzliche Antwort-Header, z. B. Retry-After bei 429 */
  headers: Record<string, string>
  /** Zusätzliche Felder in der Antwort, z. B. ein Farbvorschlag */
  extra: Record<string, unknown>

  constructor(status: number, code: string, title: string, detail?: string, headers: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
    super(title)
    this.status = status
    this.code = code
    this.title = title
    this.detail = detail
    this.headers = headers
    this.extra = extra
  }
}

export function sendProblem(reply: FastifyReply, problem: Problem): FastifyReply {
  return reply
    .headers(problem.headers)
    .code(problem.status)
    .type('application/problem+json')
    .send({
      type: `about:blank#${problem.code}`,
      title: problem.title,
      status: problem.status,
      code: problem.code,
      ...(problem.detail ? { detail: problem.detail } : {}),
      ...problem.extra,
    })
}

export const problems = {
  invalidInput: (detail?: string) => new Problem(400, 'invalid_input', 'Ungültige Eingabe', detail),
  unauthorized: () => new Problem(401, 'unauthorized', 'Nicht angemeldet oder Anmeldung abgelaufen'),
  forbidden: () => new Problem(403, 'forbidden', 'Dafür fehlen die Rechte'),
  notFound: () => new Problem(404, 'not_found', 'Nicht gefunden'),
  organizationBlocked: () => new Problem(403, 'organization_blocked', 'Diese Firma ist gesperrt'),
  invalidCredentials: () => new Problem(401, 'invalid_credentials', 'E-Mail-Adresse oder Passwort falsch'),
  wrongPassword: () => new Problem(400, 'wrong_password', 'Das aktuelle Passwort stimmt nicht'),
  invalidToken: () => new Problem(401, 'invalid_token', 'Link oder Token ungültig oder abgelaufen'),
  emailTaken: () => new Problem(409, 'email_taken', 'Für diese E-Mail-Adresse gibt es schon ein Konto'),
  emailInOtherOrganization: () =>
    new Problem(409, 'email_in_other_organization', 'Diese E-Mail-Adresse gehört schon zu einer anderen Firma'),
  lastOrgAdmin: () => new Problem(409, 'last_org_admin', 'Es muss mindestens ein Firmen-Admin bleiben'),
  lastSystemAdmin: () => new Problem(409, 'last_system_admin', 'Es muss mindestens ein System-Admin bleiben'),
  conflict: (detail: string) => new Problem(409, 'conflict', 'Konflikt', detail),
  lowContrast: (field: string, suggestion: string) =>
    new Problem(400, 'low_contrast', 'Die Farbe hat zu wenig Kontrast', `${field}: weiße Schrift ist darauf schlecht lesbar.`, {}, { field, suggestion }),
  identityNotLinked: () =>
    new Problem(
      401,
      'identity_not_linked',
      'Dieses Microsoft-Konto ist mit keinem Konto verbunden',
      'Nimm eine Einladung mit Microsoft an oder verbinde Microsoft in deinem Konto.',
    ),
  identityTaken: () => new Problem(409, 'identity_taken', 'Dieses Microsoft-Konto ist schon mit einem anderen Konto verbunden'),
  providerNotConfigured: () => new Problem(503, 'provider_not_configured', 'Die Anmeldung mit Microsoft ist auf dem Server nicht eingerichtet'),
  updateNotInstalled: () => new Problem(409, 'update_not_installed', 'Der Update-Dienst ist auf dem Server nicht eingerichtet'),
  updateRunning: () => new Problem(409, 'update_running', 'Es läuft schon ein Update'),
  /** `retryAfter` in Sekunden; steht im Header Retry-After (RFC 9110) und, gerundet auf Minuten, im Text. */
  tooManyRequests: (retryAfter: number) => {
    const seconds = Math.max(1, Math.ceil(retryAfter))
    return new Problem(429, 'too_many_requests', 'Zu viele Versuche', `Bitte in ${Math.ceil(seconds / 60)} Minuten erneut versuchen.`, {
      'Retry-After': String(seconds),
    })
  },
}
