const pool = require("../config/db");
const { fail } = require("../utils/validation");

const feedbackOpen = `(e.status IN ('published', 'completed') AND NOW() >=
  COALESCE(TIMESTAMP(e.event_date, e.end_time), e.event_date + INTERVAL 1 DAY))`;

async function register(studentId, eventId) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    // Lock before the first consistent read so waiters count already committed registrations.
    const [events] = await connection.execute(
      `SELECT *, 
        (event_date > CURDATE() OR (event_date = CURDATE() AND (start_time IS NULL OR start_time > CURTIME()))) AS upcoming, 
        (registration_deadline IS NULL OR registration_deadline > NOW()) AS deadline_open 
       FROM events WHERE id = ? FOR UPDATE`,
      [eventId]
    );
    const event = events[0];
    if (!event || event.status !== "published") fail("Event not found", 404);
    if (!event.upcoming) fail("This event has already started or passed", 409);
    if (!event.deadline_open) fail("Registration deadline has passed", 409);

    const [students] = await connection.execute("SELECT role, department, academic_year, status FROM users WHERE id = ?", [studentId]);
    const student = students[0];
    if (!student || student.role !== "student" || student.status !== "active") {
      fail("Account is suspended or invalid", 403);
    }
    if (event.department && event.department.toLowerCase() !== student.department?.toLowerCase()) {
      fail(`This event is restricted to students of the ${event.department} department`, 403);
    }
    if (event.target_year && event.target_year !== student.academic_year) {
      fail(`This event is restricted to Year ${event.target_year} students`, 403);
    }

    // 4. Duplicate registration check (active registrations only)
    const [existing] = await connection.execute(
      "SELECT id, status FROM event_registrations WHERE student_id = ? AND event_id = ?",
      [studentId, eventId]
    );
    if (existing.length && existing[0].status === "registered") {
      fail("You have already registered for this event", 409);
    }

    // 5. Capacity check
    const [[{ count }]] = await connection.execute(
      "SELECT COUNT(*) AS count FROM event_registrations WHERE event_id = ? AND status = 'registered'",
      [eventId]
    );
    if (event.capacity !== null && count >= event.capacity) {
      fail("Event capacity has been reached", 409);
    }

    let regId;
    if (existing.length && existing[0].status === "cancelled") {
      // Re-activate previously cancelled registration
      await connection.execute(
        "UPDATE event_registrations SET status = 'registered', cancelled_at = NULL, registered_at = NOW() WHERE id = ?",
        [existing[0].id]
      );
      regId = existing[0].id;
    } else {
      const [result] = await connection.execute(
        "INSERT INTO event_registrations (student_id, event_id, status) VALUES (?, ?, 'registered')",
        [studentId, eventId]
      );
      regId = result.insertId;
    }

    await connection.commit();
    return { id: regId, eventId, studentId, status: "registered" };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function cancel(studentId, registrationId) {
  const [rows] = await pool.execute(
    `SELECT r.status, TIMESTAMP(e.event_date, COALESCE(e.start_time, '00:00:00')) >= NOW() + INTERVAL 48 HOUR AS can_cancel
     FROM event_registrations r 
     JOIN events e ON e.id = r.event_id 
     WHERE r.id = ? AND r.student_id = ?`,
    [registrationId, studentId]
  );
  const reg = rows[0];
  if (!reg) fail("Registration not found", 404);
  if (reg.status === "cancelled") fail("Registration is already cancelled", 400);

  // Both times are campus-local. The connection uses the campus timezone.
  if (!reg.can_cancel) {
    fail("Registrations can only be cancelled at least 48 hours before the event starts", 400);
  }

  const [result] = await pool.execute(
    "UPDATE event_registrations SET status = 'cancelled', cancelled_at = NOW() WHERE id = ? AND status = 'registered'",
    [registrationId]
  );
  if (!result.affectedRows) fail("The registration changed. Refresh before trying again.", 409);

  return { id: registrationId, status: "cancelled" };
}

async function mine(studentId) {
  const [rows] = await pool.execute(
    `SELECT e.*, r.id AS registration_id, r.registered_at, r.status AS registration_status, r.attendance_status,
            ${feedbackOpen} AS feedback_open, f.rating AS feedback_rating, f.comments AS feedback_comments
     FROM event_registrations r 
     JOIN events e ON e.id = r.event_id 
     LEFT JOIN event_feedback f ON f.event_id = r.event_id AND f.student_id = r.student_id
     WHERE r.student_id = ? AND r.status = 'registered'
     ORDER BY e.event_date, e.start_time`,
    [studentId]
  );
  return rows.map(({ feedback_open, feedback_rating, feedback_comments, ...row }) => ({
    ...row,
    feedback_open: Boolean(feedback_open),
    feedback: feedback_rating === null ? null : { rating: feedback_rating, comments: feedback_comments }
  }));
}

async function forEvent(eventId) {
  const [rows] = await pool.execute(
    `SELECT r.id AS registration_id, r.status AS registration_status, r.attendance_status, r.checked_in_at,
            u.id AS student_user_id, u.student_id, u.name, u.email, u.department, r.registered_at 
     FROM event_registrations r 
     JOIN users u ON u.id = r.student_id 
     WHERE r.event_id = ? AND r.status = 'registered'
     ORDER BY r.registered_at, r.id`,
    [eventId]
  );
  return rows;
}

async function recordCheckIn(eventId, studentUserId, organizerId) {
  const [registrations] = await pool.execute(
    `SELECT r.id, r.status, r.attendance_status, e.status AS event_status,
            TIMESTAMP(e.event_date, COALESCE(e.start_time, '00:00:00')) <= NOW() AS started
     FROM event_registrations r JOIN events e ON e.id = r.event_id
     WHERE r.event_id = ? AND r.student_id = ?`,
    [eventId, studentUserId]
  );
  const reg = registrations[0];
  if (!reg || reg.status !== "registered") {
    fail("Student does not have an active registration for this event", 400);
  }
  if (reg.attendance_status === "present") {
    fail("Student is already checked in", 409);
  }
  if (!reg.started || !["published", "completed"].includes(reg.event_status)) {
    fail("Check-in opens when the published event starts", 409);
  }

  const [result] = await pool.execute(
    `UPDATE event_registrations r JOIN events e ON e.id = r.event_id
     SET r.attendance_status = 'present', r.checked_in_at = NOW(), r.checked_in_by = ?
     WHERE r.id = ? AND r.status = 'registered' AND r.attendance_status <> 'present'
       AND e.status IN ('published', 'completed')
       AND TIMESTAMP(e.event_date, COALESCE(e.start_time, '00:00:00')) <= NOW()`,
    [organizerId, reg.id]
  );
  if (!result.affectedRows) fail("The registration has already been checked in or is no longer active", 409);

  return { registrationId: reg.id, attendance_status: "present" };
}

async function addFeedback(studentId, eventId, rating, comments) {
  const [[registration]] = await pool.execute(
    `SELECT r.attendance_status, ${feedbackOpen} AS feedback_open
     FROM event_registrations r JOIN events e ON e.id = r.event_id
     WHERE r.student_id = ? AND r.event_id = ? AND r.status = 'registered'`,
    [studentId, eventId]
  );
  if (registration?.attendance_status !== "present") {
    fail("Only attendees who attended the event can submit feedback", 403);
  }
  if (!registration.feedback_open) fail("Feedback opens after the event ends", 409);

  const [result] = await pool.execute(
    "INSERT INTO event_feedback (event_id, student_id, rating, comments) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE rating = VALUES(rating), comments = VALUES(comments)",
    [eventId, studentId, rating, comments || null]
  );
  return { id: result.insertId, eventId, studentId, rating, comments };
}

async function feedbackForEvent(eventId) {
  const [rows] = await pool.execute(
    "SELECT id, rating, comments FROM event_feedback WHERE event_id = ? ORDER BY id DESC",
    [eventId]
  );
  return rows;
}

module.exports = { register, cancel, mine, forEvent, recordCheckIn, addFeedback, feedbackForEvent };
