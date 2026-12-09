import { useEffect, useState } from 'react'
import { api, attendanceLabels, dateLabel } from '../lib/api'
import type { Attendee, AttendanceStatus, CampusEvent, EventFeedback, Result } from '../lib/api'

type Roster = Result<Attendee[]> & { feedback?: (EventFeedback & { id: number })[] }

export default function EventAttendance({ event, token }: { event: CampusEvent; token: string }) {
  const path = `/registrations/event/${event.id}`
  const [roster, setRoster] = useState<Roster | null>(null)
  const [error, setError] = useState('')
  const [checkInError, setCheckInError] = useState('')
  const [checkingIn, setCheckingIn] = useState<number | null>(null)
  const [revision, setRevision] = useState(0)
  const canCheckIn = (event.status === 'published' || event.status === 'completed') &&
    Date.now() >= Date.parse(`${event.event_date}T${event.start_time || '00:00:00'}+05:30`)

  useEffect(() => {
    const controller = new AbortController()
    api<Roster>(path, { token, signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return
      setRoster(result)
      setError('')
    }).catch(error => {
      if (!controller.signal.aborted) setError(error.message)
    })
    return () => controller.abort()
  }, [path, token, revision])

  async function checkIn(student: Attendee) {
    setCheckingIn(student.registration_id)
    setCheckInError('')
    try {
      const { data } = await api<Result<{ registrationId: number; attendance_status: AttendanceStatus }>>(`${path}/check-in`, {
        method: 'POST', token, body: { studentUserId: student.student_user_id },
      })
      setRoster(previous => previous && {
        ...previous,
        data: previous.data.map(row => row.registration_id === data.registrationId ? { ...row, attendance_status: data.attendance_status } : row),
      })
    } catch (error) {
      setCheckInError(error instanceof Error ? error.message : 'Check-in could not be saved.')
      setRevision(value => value + 1)
    } finally {
      setCheckingIn(null)
    }
  }

  const attendees = roster?.data ?? []
  const feedback = roster?.feedback ?? []
  const present = attendees.filter(row => row.attendance_status === 'present').length
  const average = feedback.length ? (feedback.reduce((sum, row) => sum + row.rating, 0) / feedback.length).toFixed(1) : null

  return <div className="attendees">
    <div className="section-heading"><h3>On the guest list</h3>{roster ? <span className="count-chip">{attendees.length} registered</span> : null}</div>
    {error ? <div><p className="form-error" role="alert">{error}</p><button type="button" className="button secondary" onClick={() => { setError(''); setRevision(value => value + 1) }}>Retry</button></div> : null}
    {!roster && !error ? <p className="muted" role="status">Loading registrations…</p> : null}
    {roster ? <>
      <div className="attendee-list">
        {attendees.length && !canCheckIn ? <p className="muted">Check-in opens when the published event starts.</p> : null}
        {checkInError ? <p className="form-error" role="alert">{checkInError}</p> : null}
        {attendees.length ? attendees.map(student => <div className="attendee" key={student.registration_id}>
          <span className="avatar">{student.name.slice(0, 1)}</span>
          <div><b>{student.name}</b><small>{student.student_id} · {student.email}</small></div>
          <time className="attendee-date" dateTime={student.registered_at.slice(0, 10)}>{dateLabel(student.registered_at)}</time>
          <div className="attendance-actions">
            <span className="count-chip">{attendanceLabels[student.attendance_status ?? 'pending']}</span>
            {canCheckIn && student.attendance_status !== 'present' ? <button type="button" className="button secondary" disabled={checkingIn !== null} aria-label={`Mark present for ${student.name}`} onClick={() => checkIn(student)}>{checkingIn === student.registration_id ? 'Saving…' : 'Mark present'}</button> : null}
          </div>
        </div>) : <p className="muted">No registrations yet.</p>}
      </div>
      <section className="event-report" aria-label="Event report">
        <h3>Event report</h3>
        <dl className="event-report-metrics">
          <div><dt>Registrations</dt><dd>{attendees.length}</dd></div>
          <div><dt>Checked in</dt><dd>{present}</dd></div>
          <div><dt>Attendance rate</dt><dd>{attendees.length ? `${Math.round(present / attendees.length * 100)}%` : '—'}</dd></div>
          <div><dt>Average rating</dt><dd>{average ? `${average} / 5 (${feedback.length})` : 'No ratings yet'}</dd></div>
        </dl>
        {feedback.some(row => row.comments) ? <ul className="event-feedback-comments" aria-label="Feedback comments">
          {feedback.filter(row => row.comments).map(row => <li key={row.id}><b>{row.rating} / 5</b><p>{row.comments}</p></li>)}
        </ul> : null}
      </section>
    </> : null}
  </div>
}
