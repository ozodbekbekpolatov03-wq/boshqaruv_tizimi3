import {
  db,
  addDays,
  awareDateTime,
  formatDayMonth,
  localDateStr,
  localTimeStr,
  weekdayOf,
  getGroupById,
  createLesson,
  getOrCreateAttendance,
  getTeacherById,
  saveDb,
} from "./store.js";

const EARLY_MINUTES = Number(process.env.ATT_EARLY_MINUTES ?? 10);

export function activeSlots(groupId, dateStr) {
  const wd = weekdayOf(dateStr);
  const activeSemIds = new Set(
    db.semesters
      .filter((s) => s.is_active && s.start_date <= dateStr && s.end_date >= dateStr)
      .map((s) => s.id)
  );
  return db.schedules
    .filter((s) => s.group_id === Number(groupId) && s.weekday === wd && activeSemIds.has(s.semester_id))
    .sort((a, b) => a.start_time.localeCompare(b.start_time));
}

export function findCurrentSlot(groupId, now = new Date()) {
  const day = localDateStr(now);
  const nowMs = now.getTime();
  for (const slot of activeSlots(groupId, day)) {
    const opensMs = awareDateTime(day, slot.start_time).getTime() - EARLY_MINUTES * 60000;
    const closesMs = awareDateTime(day, slot.end_time).getTime();
    if (opensMs <= nowMs && nowMs < closesMs) {
      return slot;
    }
  }
  return null;
}

export function pickSlot(groupId, dateStr, now = new Date()) {
  const slots = activeSlots(groupId, dateStr);
  if (slots.length === 0) return null;
  if (dateStr === localDateStr(now)) {
    const running = findCurrentSlot(groupId, now);
    if (running) return running;
    const nowMs = now.getTime();
    const upcoming = slots.filter((s) => awareDateTime(dateStr, s.start_time).getTime() > nowMs);
    return upcoming.length > 0 ? upcoming[0] : slots[slots.length - 1];
  }
  for (const s of slots) {
    const hasTopic = db.lessons.some(
      (l) => l.group_id === Number(groupId) && l.date === dateStr && l.start_time === s.start_time && l.topic !== ""
    );
    if (!hasTopic) return s;
  }
  return slots[0];
}

export function getOrCreateLesson(slot, dateStr) {
  let lesson = db.lessons.find(
    (l) => l.group_id === slot.group_id && l.date === dateStr && l.start_time === slot.start_time
  );
  if (!lesson) {
    const group = getGroupById(slot.group_id);
    lesson = createLesson({
      group_id: slot.group_id,
      date: dateStr,
      start_time: slot.start_time,
      end_time: slot.end_time,
      schedule_id: slot.id,
      teacher_id: slot.teacher_id || (group ? group.teacher_id : null),
      topic: "",
    });
  }
  return lesson;
}

function formatResult(att, student, already, lesson = null) {
  const group = student.group_id ? getGroupById(student.group_id) : null;
  return {
    ok: true,
    name: student.full_name,
    already,
    time: localTimeStr(att.checked_at),
    group: group ? group.name : "",
    lesson_start: lesson && lesson.start_time ? lesson.start_time : "",
    lesson_end: lesson && lesson.end_time ? lesson.end_time : "",
  };
}

export function markAttendance(student, now = new Date()) {
  const day = localDateStr(now);
  const groupId = student.group_id;

  const hasAnyActiveSchedule =
    groupId != null &&
    db.schedules.some((s) => {
      if (s.group_id !== groupId) return false;
      const sem = db.semesters.find((sm) => sm.id === s.semester_id);
      return sem && sem.is_active && sem.start_date <= day && sem.end_date >= day;
    });

  if (groupId == null || !hasAnyActiveSchedule) {
    const { att, created } = getOrCreateAttendance({
      studentId: student.id,
      date: day,
      lessonId: null,
    });
    return formatResult(att, student, !created);
  }

  const slot = findCurrentSlot(groupId, now);
  if (!slot) {
    const times = activeSlots(groupId, day)
      .map((s) => `${s.start_time}-${s.end_time}`)
      .join(", ");
    const msg = times
      ? `Hozir guruhingizning darsi yo'q. Bugungi dars: ${times}`
      : "Bugun guruhingizda dars yo'q";
    return { ok: false, error: msg };
  }

  const lesson = getOrCreateLesson(slot, day);
  const { att, created } = getOrCreateAttendance({
    studentId: student.id,
    date: day,
    lessonId: lesson.id,
  });
  return formatResult(att, student, !created, lesson);
}

export function finalizeLesson(lesson, now = new Date()) {
  if (lesson.finalized_at) return false;
  const students = db.students.filter((s) => s.is_active && s.group_id === lesson.group_id);
  const studentIds = new Set(students.map((s) => s.id));
  const attIds = new Set(
    db.attendances.filter((a) => a.lesson_id === lesson.id).map((a) => a.student_id)
  );
  const excusedIds = new Set(
    db.sababli
      .filter((x) => x.date === lesson.date && studentIds.has(x.student_id))
      .map((x) => x.student_id)
  );
  const absentIds = students
    .filter((s) => !attIds.has(s.id) && !excusedIds.has(s.id))
    .map((s) => s.id);
  const excusedCount = students.filter((s) => !attIds.has(s.id) && excusedIds.has(s.id)).length;

  lesson.summary = {
    total: students.length,
    came: attIds.size,
    excused: excusedCount,
    absent: absentIds.length,
    absent_ids: absentIds,
  };
  lesson.finalized_at = now;
  return true;
}

export function finalizeDueLessons(now = new Date()) {
  const today = localDateStr(now);
  const curTime = localTimeStr(now);
  let count = 0;
  for (const lesson of db.lessons) {
    if (lesson.finalized_at || !lesson.end_time) continue;
    if (lesson.date < today || (lesson.date === today && lesson.end_time <= curTime)) {
      if (finalizeLesson(lesson, now)) count += 1;
    }
  }
  if (count > 0) saveDb();
  return count;
}

export function buildGroupRows(groups, studentsList, days) {
  const studentIds = new Set(studentsList.map((s) => s.id));
  const studentGroup = new Map(studentsList.map((s) => [s.id, s.group_id]));

  const totals = new Map();
  for (const s of studentsList) {
    totals.set(s.group_id, (totals.get(s.group_id) || 0) + 1);
  }

  const daysSet = new Set(days);
  const attendedKeys = new Set();
  const cameByDayGroup = new Map();
  for (const a of db.attendances) {
    if (!daysSet.has(a.date) || !studentIds.has(a.student_id)) continue;
    const key = `${a.date}|${a.student_id}`;
    if (attendedKeys.has(key)) continue;
    attendedKeys.add(key);
    const gid = studentGroup.get(a.student_id);
    const dgKey = `${a.date}|${gid}`;
    cameByDayGroup.set(dgKey, (cameByDayGroup.get(dgKey) || 0) + 1);
  }

  const groupIds = new Set(groups.map((g) => g.id));
  const topicsByDayGroup = new Map();
  for (const l of db.lessons) {
    if (!daysSet.has(l.date) || !groupIds.has(l.group_id) || !l.topic) continue;
    const dgKey = `${l.date}|${l.group_id}`;
    if (!topicsByDayGroup.has(dgKey)) topicsByDayGroup.set(dgKey, []);
    topicsByDayGroup.get(dgKey).push(l.topic);
  }

  const excusedByDayGroup = new Map();
  for (const x of db.sababli) {
    if (!daysSet.has(x.date) || !studentIds.has(x.student_id)) continue;
    const key = `${x.date}|${x.student_id}`;
    if (attendedKeys.has(key)) continue;
    const gid = studentGroup.get(x.student_id);
    const dgKey = `${x.date}|${gid}`;
    excusedByDayGroup.set(dgKey, (excusedByDayGroup.get(dgKey) || 0) + 1);
  }

  const result = {};
  for (const d of days) {
    result[d] = groups.map((g) => {
      const total = totals.get(g.id) || 0;
      const came = cameByDayGroup.get(`${d}|${g.id}`) || 0;
      const excused = excusedByDayGroup.get(`${d}|${g.id}`) || 0;
      const topics = topicsByDayGroup.get(`${d}|${g.id}`) || [];
      return {
        group: g,
        teacher: g.teacher_id ? getTeacherById(g.teacher_id) : null,
        total,
        came,
        absent: Math.max(total - came - excused, 0),
        excused,
        rate: total > 0 ? Math.round((came * 100) / total) : 0,
        topics,
        held: topics.length > 0 || came > 0,
      };
    });
  }
  return result;
}

export function buildTrendStats(groups, studentsList, endDayStr, numDays = 7) {
  const days = [];
  for (let i = numDays - 1; i >= 0; i--) {
    days.push(addDays(endDayStr, -i));
  }
  const byDay = buildGroupRows(groups, studentsList, days);
  const series = days.map((d) => {
    const rows = byDay[d] || [];
    const total = rows.reduce((s, r) => s + r.total, 0);
    const came = rows.reduce((s, r) => s + r.came, 0);
    const excused = rows.reduce((s, r) => s + r.excused, 0);
    const absent = rows.reduce((s, r) => s + r.absent, 0);
    return { date: d, label: formatDayMonth(d), total, came, excused, absent };
  });
  return series;
}

export function semesterRange(dayStr, sem = 0) {
  if (sem !== 1 && sem !== 2) {
    const matched = db.semesters
      .filter((s) => s.start_date <= dayStr && s.end_date >= dayStr)
      .sort((a, b) => Number(b.is_active) - Number(a.is_active) || b.start_date.localeCompare(a.start_date))[0];
    if (matched) {
      return { start: matched.start_date, end: matched.end_date, name: matched.name };
    }
    const month = Number(dayStr.split("-")[1]);
    sem = month >= 9 || month === 1 ? 1 : 2;
  }
  const [year, month] = dayStr.split("-").map(Number);
  if (sem === 1) {
    const y = month >= 9 ? year : year - 1;
    return { start: `${y}-09-01`, end: `${y + 1}-01-31`, name: "1-semestr" };
  }
  const y = month >= 9 ? year + 1 : year;
  return { start: `${y}-02-01`, end: `${y}-06-30`, name: "2-semestr" };
}
