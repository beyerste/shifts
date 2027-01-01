import { useEffect, type ReactNode } from 'react'
import { applyBranding } from './branding'
import { I18nProvider, browserLocale, useI18n } from './i18n'
import { Link, match, navigate, useLocation } from './router'
import { AppStateProvider, useApp } from './state'
import type { Locale } from './types'
import { Loading } from './components'
import { LoginPage, ForgotPasswordPage, ResetPasswordPage } from './pages/Login'
import { InvitationPage } from './pages/Invitation'
import { MicrosoftReturnPage } from './pages/MicrosoftReturn'
import { MyShiftsPage } from './pages/MyShifts'
import { TeamPlanPage } from './pages/TeamPlan'
import { TeamAdminPage } from './pages/TeamAdmin'
import { CompanyPage } from './pages/Company'
import { SystemPage } from './pages/System'
import { UpdatePage, useUpdateAvailable } from './pages/Update'
import { AccountPage } from './pages/Account'
import { NotificationsPage, useUnread } from './pages/Notifications'
import { AbsencesPage } from './pages/Absences'

/** Seiten ohne Anmeldung */
const PUBLIC: { pattern: string; render: (p: Record<string, string>) => ReactNode }[] = [
  { pattern: '/anmelden', render: () => <LoginPage /> },
  { pattern: '/passwort-vergessen', render: () => <ForgotPasswordPage /> },
  { pattern: '/passwort/:token', render: (p) => <ResetPasswordPage token={p.token!} /> },
  { pattern: '/einladung/:token', render: (p) => <InvitationPage token={p.token!} /> },
  { pattern: '/anmelden/microsoft', render: () => <MicrosoftReturnPage /> },
]

const PRIVATE: { pattern: string; render: (p: Record<string, string>) => ReactNode }[] = [
  { pattern: '/', render: () => <MyShiftsPage /> },
  { pattern: '/teams/:id', render: (p) => <TeamPlanPage teamId={p.id!} /> },
  { pattern: '/teams/:id/verwaltung', render: (p) => <TeamAdminPage teamId={p.id!} /> },
  { pattern: '/firma', render: () => <CompanyPage /> },
  { pattern: '/system', render: () => <SystemPage /> },
  { pattern: '/update', render: () => <UpdatePage /> },
  { pattern: '/konto', render: () => <AccountPage /> },
  { pattern: '/benachrichtigungen', render: () => <NotificationsPage /> },
  { pattern: '/abwesenheiten', render: () => <AbsencesPage /> },
]

function find(routes: typeof PUBLIC, path: string) {
  for (const r of routes) {
    const params = match(r.pattern, path)
    if (params) return () => r.render(params)
  }
  return undefined
}

export function App() {
  return (
    <AppStateProvider>
      <Localized />
    </AppStateProvider>
  )
}

function Localized() {
  const { me } = useApp()
  const locale: Locale = me?.user.locale ?? browserLocale() ?? me?.organization?.locale ?? 'de'
  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])
  useEffect(() => {
    applyBranding(me?.organization?.colorPrimary, me?.organization?.colorAccent)
  }, [me?.organization?.colorPrimary, me?.organization?.colorAccent])
  return (
    <I18nProvider locale={locale}>
      <Routes />
    </I18nProvider>
  )
}

function Routes() {
  const { me, loading } = useApp()
  const { path } = useLocation()
  const { t } = useI18n()
  const publicPage = find(PUBLIC, path)
  if (publicPage) return <main className="narrow">{publicPage()}</main>
  if (loading) return <main className="narrow"><Loading /></main>
  if (!me) return <Redirect to={`/anmelden?weiter=${encodeURIComponent(path)}`} />
  const page = find(PRIVATE, path)
  // System-Admins ohne Firma landen in der Systemverwaltung
  if (path === '/' && !me.organization && me.user.systemAdmin) return <Redirect to="/system" />
  return (
    <Shell>
      {page ? page() : (
        <section>
          <h1>{t('common.notFound')}</h1>
          <Link href="/">{t('nav.myShifts')}</Link>
        </section>
      )}
    </Shell>
  )
}

function Shell({ children }: { children: ReactNode }) {
  const { me, logout } = useApp()
  const { t } = useI18n()
  const { path } = useLocation()
  const [unread] = useUnread()
  const updateAvailable = useUpdateAvailable(!!me?.user.systemAdmin)
  if (!me) return null
  const org = me.organization
  const logo = org?.logos.includes('light') ? `/v1/organizations/${org.id}/logo/light` : null
  const nav = (href: string, label: ReactNode, active = path === href) => (
    <Link href={href} className={active ? 'active' : undefined} aria-current={active ? 'page' : undefined}>
      {label}
    </Link>
  )
  return (
    <>
      <header className="top">
        <div className="brand">
          {logo ? <img src={logo} alt={org!.name} className="logo" /> : <span className="brand-name">{org?.name ?? 'Shifts'}</span>}
        </div>
        <nav className="main-nav">
          {org ? nav('/', t('nav.myShifts')) : null}
          {org ? nav('/abwesenheiten', t('nav.absences')) : null}
          {me.teams.map((team) => (
            <Link key={team.id} href={`/teams/${team.id}`} className={path.startsWith(`/teams/${team.id}`) ? 'active' : undefined}>
              <span className="dot" style={{ background: team.color }} aria-hidden="true" />
              {team.name}
            </Link>
          ))}
          {me.user.orgAdmin ? nav('/firma', t('nav.company')) : null}
          {me.user.systemAdmin ? nav('/system', t('nav.system')) : null}
          {me.user.systemAdmin
            ? nav('/update', <>{t('nav.update')}{updateAvailable ? <span className="badge new">{t('update.new')}</span> : null}</>)
            : null}
        </nav>
        <div className="user-nav">
          <Link
            href="/benachrichtigungen"
            className={path === '/benachrichtigungen' ? 'bell active' : 'bell'}
            aria-label={unread ? t('notifications.unread', { count: String(unread) }) : t('notifications.title')}
            title={t('notifications.title')}
          >
            <span aria-hidden="true">🔔</span>
            {unread ? <span className="bell-count">{unread > 99 ? '99+' : unread}</span> : null}
          </Link>
          {nav('/konto', me.user.displayName)}
          <button type="button" className="link" onClick={() => void logout().then(() => navigate('/anmelden'))}>
            {t('nav.logout')}
          </button>
        </div>
      </header>
      <main>{children}</main>
    </>
  )
}

/** Weiterleiten, nachdem die Seite steht (nicht während des Renderns) */
function Redirect({ to }: { to: string }) {
  useEffect(() => navigate(to, true), [to])
  return null
}
