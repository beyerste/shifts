export type Locale = 'de' | 'en'

export type User = {
  id: string
  organizationId: string | null
  email: string
  displayName: string
  locale: Locale | null
  systemAdmin: boolean
  orgAdmin: boolean
  providers: string[]
}

export type Organization = {
  id: string
  name: string
  timezone: string
  locale: Locale
  holidayCountry: string
  holidaySubdivision: string | null
  colorPrimary: string | null
  colorAccent: string | null
  logos: string[]
  absenceRetentionMonths: number | null
  blocked: boolean
  createdAt: string
  userCount?: number
  teamCount?: number
}

export type TeamSummary = { id: string; name: string; color: string; member: boolean; admin: boolean; scheduled: boolean }

export type Me = { user: User; organization: Organization | null; teams: TeamSummary[]; microsoft: boolean }

export type HolidayMode = 'holiday_shifts' | 'off' | 'regular' | 'per_shift'
export type SickPolicy = 'self_and_admins' | 'members' | 'admins'

export type Team = {
  id: string
  organizationId: string
  name: string
  color: string
  holidaySubdivision: string | null
  holidayMode: HolidayMode
  workdays: number
  /** erster Tag der Wochenansicht, 0 = Montag … 6 = Sonntag */
  weekStart: number
  officeHours?: OfficeDay[]
  sickReportPolicy: SickPolicy
  admin?: boolean
  member?: boolean
  memberCount?: number
}

export type Member = { userId: string; displayName: string; email?: string; admin: boolean; scheduled: boolean; placeholder: boolean; color: string }

export type Invitation = {
  id: string
  email: string
  orgAdmin: boolean
  teamId: string | null
  teamName: string | null
  teamAdmin: boolean
  scheduled: boolean
  replacesUserId: string | null
  expiresAt: string
  /** Link aus der Einladungs-E-Mail; null bei älteren Einladungen, dann neuen Link erzeugen */
  link: string | null
}

export type DayTime = { weekday: number; startTime: string; endTime: string }

export type Shift = {
  id: string
  name: string
  color: string
  kind: 'regular' | 'holiday'
  startTime: string
  endTime: string
  weekdays: number
  /** Abweichende Zeiten pro Wochentag (0 = Montag); leer = jeden Tag gleich */
  dayTimes: DayTime[]
  breaks: { minutes: number; start?: string }[]
  validFrom: string
  validTo: string | null
  critical: boolean
  onHoliday: 'skip' | 'run'
  holidayScope: 'all' | 'selected'
  holidayKeys: string[]
  holidayWorks: boolean
  assignment: 'fixed' | 'rotation' | 'shift' | 'none'
  userId: string | null
  rotationGroupId: string | null
  sourceShiftId: string | null
  rotationOffset: number
}

export type RotationGroup = {
  id: string
  name: string
  unit: 'day' | 'week' | 'holiday'
  length: number
  /** nur wöchentlich: 0 = Montag … 6 = Sonntag */
  changeWeekday: number
  direction: 'forward' | 'backward'
  startDate: string
  segments: { validFrom: string; userIds: string[] }[]
}

export type LocalizedName = { de: string; en: string } | string

export type Holiday = { date: string; key: string; name: LocalizedName; custom: boolean }

/** Kalendereintrag der Firma (teamId null) oder eines Teams */
export type CalendarEntry = { id: string; teamId: string | null; teamName: string | null; from: string; to: string; title: string; note: string | null; startTime: string | null; endTime: string | null }

export type CustomHoliday =
  | { id: string; teamId: string | null; kind: 'extra'; date: string; yearly: boolean; name: string }
  | { id: string; teamId: string | null; kind: 'suppress'; holidayKey: string }

export type EntryStatus = 'assigned' | 'dropped' | 'unstaffed' | 'open'

export type Entry = {
  date: string
  shiftId: string
  kind: 'regular' | 'holiday'
  start: string
  end: string
  durationMinutes: number
  workMinutes: number
  critical: boolean
  userId: string | null
  plannedUserId: string | null
  status: EntryStatus
  reason?: 'manual' | 'swap' | 'cover'
  absence?: { userId: string; kind?: 'vacation' | 'sick' }
}

export type TeamPlan = {
  from: string
  to: string
  holidays: Holiday[]
  entries: Entry[]
  shifts: { id: string; name: string; color: string; kind: 'regular' | 'holiday'; critical: boolean; startTime: string; endTime: string }[]
  people: { id: string; displayName: string; color: string }[]
  /** Eingeplante Mitglieder, alphabetisch */
  members: string[]
  /** kind nur für Admins und die Person selbst */
  absences: { userId: string; from: string; to: string; kind?: 'vacation' | 'sick' }[]
  tasks: PlannedTask[]
  calendar: CalendarEntry[]
}

export type Task = {
  id: string
  name: string
  description: string | null
  weekdays: number
  validFrom: string
  validTo: string | null
  onHoliday: 'skip' | 'run'
  requiresConfirmation: boolean
  target: 'shift' | 'rotation' | 'shift_rotation'
  shiftId: string | null
  rotationGroupId: string | null
  shiftIds: string[]
  startTime: string | null
  endTime: string | null
}

export type PlannedTask = {
  taskId: string
  date: string
  userId: string | null
  plannedUserId: string | null
  status: 'assigned' | 'open'
  reassigned?: true
  shiftId?: string
  movedToShiftId?: string
  manual?: true
  name: string
  requiresConfirmation: boolean
  startTime: string | null
  endTime: string | null
  done: boolean
  doneBy: string | null
}

export type MyEntry = Entry & { teamId: string; teamName: string; teamColor: string; shiftName: string; shiftColor: string }
export type MyTask = PlannedTask & { teamId: string; teamName: string }
export type MyPlan = { from: string; to: string; entries: MyEntry[]; tasks: MyTask[]; holidays: Record<string, Holiday[]>; calendar: CalendarEntry[]; teams: { id: string; name: string; color: string }[] }

export type Regions = { regions: { code: string; name: { de: string; en: string } }[]; holidays: { key: string; name: { de: string; en: string } }[] }

export type OrgUser = {
  id: string
  email: string | null
  displayName: string
  orgAdmin: boolean
  placeholder: boolean
  providers: string[]
  createdAt: string
  teams?: { id: string; name: string; admin: boolean; scheduled: boolean }[]
}

export type AuditEntry = { id: string; actor: string | null; action: string; entity: string; entityId: string | null; data: unknown; createdAt: string }

export type InvitationInfo = {
  email: string
  organization: { id: string; name: string; locale: Locale; colorPrimary: string | null; colorAccent: string | null; logos: string[] }
  team: { id: string; name: string } | null
  orgAdmin: boolean
  teamAdmin: boolean
  existingAccount: boolean
  microsoft: boolean
}

export type InviteResult = { status: 'added'; userId: string } | { status: 'invited'; invitation: Invitation }

export type NotificationEvent =
  | 'upcoming_shift'
  | 'plan_changed'
  | 'swap_request'
  | 'swap_answer'
  | 'vacation_decided'
  | 'sick_report'
  | 'vacation_requested'
  | 'unstaffed_critical'

export type NotificationItem = { id: string; event: NotificationEvent; title: string; text: string; link: string | null; createdAt: string; read: boolean }
export type NotificationList = { unread: number; items: NotificationItem[] }
export type NotificationSettings = {
  channels: Record<NotificationEvent, 'email' | 'off'>
  upcomingLeadMinutes: number | null
  events: NotificationEvent[]
  leadOptions: number[]
}

export type AbsenceKind = 'vacation' | 'sick'
export type AbsenceStatus = 'requested' | 'approved' | 'rejected' | 'cancelled'
export type Approval = { teamId: string; teamName: string; status: 'pending' | 'approved' | 'rejected'; decidedBy: string | null }
export type Absence = {
  id: string
  userId: string
  displayName: string
  kind: AbsenceKind
  from: string
  to: string
  status: AbsenceStatus
  note: string | null
  createdAt: string
  approvals: Approval[]
}
export type AbsenceImpact = { teamId: string; teamName: string; days: number; criticalShifts: { shiftId: string; shiftName: string; date: string }[] }
export type TeamAbsence = Absence & { impact: AbsenceImpact }
export type CoverCandidate = { userId: string; displayName: string }

export type SwapStatus = 'open' | 'accepted' | 'declined' | 'withdrawn' | 'expired'
export type SwapItem = { shiftId: string; date: string; direction: 'give' | 'take'; shiftName: string }
export type Swap = {
  id: string
  teamId: string
  teamName: string
  from: { userId: string; displayName: string }
  to: { userId: string; displayName: string }
  status: SwapStatus
  message: string | null
  createdAt: string
  answeredAt: string | null
  items: SwapItem[]
}

export type OfficeDay = { weekday: number; startTime: string; endTime: string }

/** Auswertung eines Teams (GET /v1/teams/{id}/report) */
export type Report = {
  from: string
  to: string
  shiftId: string | null
  userId: string | null
  totals: { entries: number; staffed: number; open: number; dropped: number; unstaffed: number; workMinutes: number; vacationDays: number; sickDays: number }
  shifts: {
    shiftId: string
    name: string
    color: string
    critical: boolean
    days: number
    staffed: number
    open: number
    dropped: number
    unstaffed: number
    workMinutes: number
    changes: { manual: number; swap: number; cover: number }
    people: { userId: string; displayName: string; count: number; workMinutes: number }[]
  }[]
  people: {
    userId: string
    displayName: string
    color: string
    placeholder: boolean
    shifts: number
    workMinutes: number
    weekendShifts: number
    holidayShifts: number
    covers: number
    swapsTaken: number
    missed: number
    vacationDays: number
    sickDays: number
    tasks: number
    tasksDone: number
    perShift: { shiftId: string; count: number; workMinutes: number }[]
  }[]
  entries: {
    date: string
    shiftId: string
    shiftName: string
    start: string
    end: string
    workMinutes: number
    userId: string | null
    displayName: string | null
    plannedUserId: string | null
    plannedName: string | null
    status: 'assigned' | 'dropped' | 'unstaffed' | 'open'
    reason: 'manual' | 'swap' | 'cover' | null
    absence: 'vacation' | 'sick' | null
    holiday: boolean
  }[]
}

export type UpdateRun = {
  status: 'none' | 'waiting' | 'running' | 'done' | 'failed'
  reason: 'no_response' | 'interrupted' | null
  log: string
  at: string | null
}

/** Installierte Version und was es auf GitHub Neues gibt (nur System-Admins) */
export type UpdateState = {
  version: string
  commit: string | null
  commitUrl: string | null
  branch: string
  source: 'main' | 'version'
  available: boolean
  result: {
    changes: { kind: 'feature' | 'fix'; text: string; url: string; date: string }[]
    internal: number
    release: string | null
    newer: boolean
  } | null
  checkedAt: string | null
  error: string | null
  checking: boolean
  autoCheck: boolean
  canInstall: boolean
  run: UpdateRun
}
