import { useState } from 'react'
import type { FormEvent } from 'react'
import { api } from '../lib/api'
import type { EventFeedback, Result } from '../lib/api'

export default function EventFeedbackForm({ eventId, token, feedback, onSaved }: {
  eventId: number
  token: string
  feedback: EventFeedback | null
  onSaved: (feedback: EventFeedback) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await api<Result<EventFeedback>>(`/registrations/${eventId}/feedback`, {
        method: 'POST', token, body: { rating: Number(form.get('rating')), comments: String(form.get('comments') ?? '') },
      })
      onSaved({ rating: result.data.rating, comments: result.data.comments })
      setNotice('Feedback saved.')
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Feedback could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  return <form className="proposal-review" onSubmit={submit}>
    <h3>Event feedback</h3>
    <label>Rating<select name="rating" defaultValue={feedback?.rating ?? ''} disabled={busy} required>
      <option value="" disabled>Choose a rating</option>
      {[5, 4, 3, 2, 1].map(rating => <option value={rating} key={rating}>{rating} out of 5</option>)}
    </select></label>
    <label>Comment (optional)<textarea name="comments" defaultValue={feedback?.comments ?? ''} disabled={busy} maxLength={2000} rows={3}/></label>
    {error ? <p className="form-error" role="alert">{error}</p> : null}
    {notice ? <p className="muted" role="status">{notice}</p> : null}
    <button className="button primary" disabled={busy}>{busy ? 'Saving…' : feedback ? 'Update feedback' : 'Submit feedback'}</button>
  </form>
}
