import { useState, type FormEvent } from 'react'
import { del, get, patch, post } from '../api'
import { Dialog, ErrorMessage, Field, Loading, useAction, useLoad } from '../components'
import { formatDate } from '../dates'
import { useI18n } from '../i18n'
import { useApp } from '../state'
import type { Invitation, InviteResult, Organization, OrgUser } from '../types'
import { HolidayRegionSelect, InvitationLink } from './TeamAdmin'

/** System-Admins: Firmen anlegen, sperren, löschen und Firmen-Admins einladen */
export function SystemPage() {
  const { t, locale } = useI18n()
  const { me } = useApp()
  const orgs = useLoad(() => get<Organization[]>('/v1/organizations'), [])
  const [name, setName] = useState('')
  const [orgLocale, setOrgLocale] = useState<'de' | 'en'>('de')
  const [subdivision, setSubdivision] = useState<string | null>(null)
  const [selected, setSelected] = useState<Organization>()
  const action = useAction()
  if (!me?.user.systemAdmin) return <p className="error">{t('error.forbidden')}</p>

  const create = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      const org = await post<Organization>('/v1/organizations', { name, locale: orgLocale, holidaySubdivision: subdivision })
      setName('')
      orgs.reload()
      setSelected(org)
    })
  }
  const block = (org: Organization) =>
    void action.run(async () => {
      await patch(`/v1/organizations/${org.id}`, { blocked: !org.blocked })
      orgs.reload()
    })
  const remove = (org: Organization) => {
    const typed = prompt(t('system.deleteConfirm', { name: org.name }))
    if (typed !== org.name) return
    void action.run(async () => {
      await del(`/v1/organizations/${org.id}`)
      orgs.reload()
    })
  }

  return (
    <section className="stack">
      <h1>{t('system.title')}</h1>
      <ErrorMessage error={action.error ?? orgs.error} />
      {orgs.data ? (
        <table className="list">
          <thead>
            <tr>
              <th>{t('common.name')}</th>
              <th>{t('system.people')}</th>
              <th>{t('company.teams')}</th>
              <th>{t('system.created')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {orgs.data.map((org) => (
              <tr key={org.id} className={org.blocked ? 'blocked' : undefined}>
                <td>
                  <strong>{org.name}</strong> {org.blocked ? <span className="badge critical">{t('system.blocked')}</span> : null}
                </td>
                <td>{org.userCount}</td>
                <td>{org.teamCount}</td>
                <td>{formatDate(org.createdAt.slice(0, 10), locale, { day: 'numeric', month: 'short', year: 'numeric' })}</td>
                <td className="right nowrap">
                  <button type="button" className="link" onClick={() => setSelected(org)}>
                    {t('system.admins')}
                  </button>
                  <button type="button" className="link" onClick={() => block(org)}>
                    {org.blocked ? t('system.unblock') : t('system.block')}
                  </button>
                  <button type="button" className="link danger" onClick={() => remove(org)}>
                    {t('common.remove')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Loading />
      )}
      {orgs.data?.length === 0 ? <p className="muted">{t('system.none')}</p> : null}
      <form className="card stack" onSubmit={create}>
        <h2>{t('system.newOrg')}</h2>
        <Field label={t('common.name')}>
          <input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <div className="inline">
          <Field label={t('company.defaultLanguage')}>
            <select value={orgLocale} onChange={(e) => setOrgLocale(e.target.value as 'de' | 'en')}>
              <option value="de">Deutsch</option>
              <option value="en">English</option>
            </select>
          </Field>
          <Field label={t('company.holidayRegion')}>
            <HolidayRegionSelect value={subdivision} onChange={setSubdivision} inheritLabel={t('company.nationalOnly')} />
          </Field>
        </div>
        <div className="actions">
          <button type="submit" disabled={action.busy}>
            {t('common.create')}
          </button>
        </div>
      </form>
      {selected ? <AdminsDialog org={selected} onClose={() => { setSelected(undefined); orgs.reload() }} /> : null}
    </section>
  )
}

function AdminsDialog({ org, onClose }: { org: Organization; onClose: () => void }) {
  const { t, locale } = useI18n()
  const admins = useLoad(() => get<OrgUser[]>(`/v1/organizations/${org.id}/users`), [org.id])
  const invitations = useLoad(() => get<Invitation[]>(`/v1/organizations/${org.id}/invitations`), [org.id])
  const [email, setEmail] = useState('')
  const [message, setMessage] = useState('')
  const action = useAction()
  const invite = (e: FormEvent) => {
    e.preventDefault()
    setMessage('')
    void action.run(async () => {
      const r = await post<InviteResult>(`/v1/organizations/${org.id}/invitations`, { email, orgAdmin: true })
      setMessage(r.status === 'added' ? t('invite.added', { email }) : t('invite.sent', { email }))
      setEmail('')
      admins.reload()
      invitations.reload()
    })
  }
  const revoke = (id: string) =>
    void action.run(async () => {
      await del(`/v1/invitations/${id}`)
      invitations.reload()
    })
  return (
    <Dialog title={t('system.adminsOf', { name: org.name })} onClose={onClose}>
      <div className="stack">
        {admins.data ? (
          admins.data.length ? (
            <ul className="plain">
              {admins.data.map((u) => (
                <li key={u.id} className="row">
                  <span className="grow">{u.displayName}</span>
                  <span className="muted">{u.email}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="notice">{t('system.noAdmins')}</p>
          )
        ) : (
          <Loading />
        )}
        {invitations.data?.filter((i) => i.orgAdmin).map((i) => (
          <p key={i.id} className="row small">
            <span className="grow">
              {i.email} · {t('invite.expires', { date: formatDate(i.expiresAt.slice(0, 10), locale) })}
            </span>
            <InvitationLink invitation={i} onRenewed={invitations.reload} />
            <button type="button" className="link danger" onClick={() => revoke(i.id)}>
              {t('invite.revoke')}
            </button>
          </p>
        ))}
        <form className="stack" onSubmit={invite}>
          <Field label={t('system.inviteAdmin')}>
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t('common.email')} />
          </Field>
          <ErrorMessage error={action.error} />
          {message ? <p className="success">{message}</p> : null}
          <div className="actions">
            <button type="submit" disabled={action.busy}>
              {t('invite.send')}
            </button>
          </div>
        </form>
      </div>
    </Dialog>
  )
}
