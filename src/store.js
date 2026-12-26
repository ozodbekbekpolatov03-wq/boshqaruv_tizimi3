import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import bcrypt from "bcryptjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT, "data");
const DB_FILE = path.join(DATA_DIR, "db.json");
const DB_TMP = path.join(DATA_DIR, "db.json.tmp");

// ---------- Tashkent timezone helpers (UTC+5, no DST) ----------
export const TZ = "Asia/Tashkent";
const TZ_OFFSET_MS = 5 * 60 * 60 * 1000;

export function nowDate() {
  return new Date();
}

function shiftedDate(d = new Date()) {
  const dt = d instanceof Date ? d : new Date(d);
  return new Date(dt.getTime() + TZ_OFFSET_MS);
}

/** Returns YYYY-MM-DD in Asia/Tashkent timezone */
export function localDateStr(d = new Date()) {
  const s = shiftedDate(d);
  const y = s.getUTCFullYear();
  const m = String(s.getUTCMonth() + 1).padStart(2, "0");
  const day = String(s.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Returns HH:MM in Asia/Tashkent timezone */
export function localTimeStr(d = new Date()) {
  const s = shiftedDate(d);
  const h = String(s.getUTCHours()).padStart(2, "0");
  const min = String(s.getUTCMinutes()).padStart(2, "0");
  return `${h}:${min}`;
}

/** Parses YYYY-MM-DD strictly, returns normalized YYYY-MM-DD or null */
export function parseDateStr(str) {
  if (!str || typeof str !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/** Parses HH:MM or HH:MM:SS, returns normalized HH:MM or null */
export function parseTimeStr(str) {
  if (!str || typeof str !== "string") return null;
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(str.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/** Python weekday: 0=Monday .. 6=Sunday */
export function weekdayOf(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const jsDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return (jsDay + 6) % 7;
}

export function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function diffDays(dateStrA, dateStrB) {
  const [ya, ma, da] = dateStrA.split("-").map(Number);
  const [yb, mb, db] = dateStrB.split("-").map(Number);
  const a = Date.UTC(ya, ma - 1, da);
  const b = Date.UTC(yb, mb - 1, db);
  return Math.round((a - b) / 86400000);
}

/** YYYY-MM-DD -> DD.MM.YYYY */
export function formatDateUz(dateStr) {
  if (!dateStr) return "";
  const [y, m, d] = dateStr.split("-");
  return `${d}.${m}.${y}`;
}

/** YYYY-MM-DD -> DD.MM */
export function formatDayMonth(dateStr) {
  if (!dateStr) return "";
  const [, m, d] = dateStr.split("-");
  return `${d}.${m}`;
}

/** Converts Tashkent date + HH:MM to a UTC Date instance */
export function awareDateTime(dateStr, timeStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const [h, min] = timeStr.split(":").map(Number);
  return new Date(Date.UTC(y, m - 1, d, h, min) - TZ_OFFSET_MS);
}

export function timeToMinutes(timeStr) {
  const [h, m] = timeStr.split(":").map(Number);
  return h * 60 + m;
}

// ---------- Constants from Django models ----------
export const WEEKDAYS = [
  [0, "Dushanba"],
  [1, "Seshanba"],
  [2, "Chorshanba"],
  [3, "Payshanba"],
  [4, "Juma"],
  [5, "Shanba"],
  [6, "Yakshanba"],
];
export const WEEKDAY_MAP = Object.fromEntries(WEEKDAYS);

export const TURLAR = [
  ["maruza", "Maruza"],
  ["amaliy", "Amaliy"],
  ["lab", "Laboratoriya"],
];
export const TUR_MAP = Object.fromEntries(TURLAR);

// ---------- Persistent JSON Storage ----------
const DEFAULT_SEQ = {
  user: 1,
  teacher: 1,
  group: 1,
  semester: 1,
  schedule: 1,
  student: 1,
  attendance: 1,
  lesson: 1,
  author: 1,
  sababli: 1,
};

let seq = { ...DEFAULT_SEQ };

export const db = {
  users: [],
  teachers: [],
  groups: [],
  semesters: [],
  schedules: [],
  students: [],
  attendances: [],
  lessons: [],
  authors: [],
  sababli: [],
};

function reviveDates(records, fields) {
  if (!Array.isArray(records)) return [];
  return records.map((r) => {
    const copy = { ...r };
    for (const f of fields) {
      if (copy[f] && typeof copy[f] === "string") {
        copy[f] = new Date(copy[f]);
      }
    }
    return copy;
  });
}

function seedDefaultSemester() {
  const today = localDateStr();
  const [year, month] = today.split("-").map(Number);
  let name, startDate, endDate;
  if (month >= 9 || month === 1) {
    const startYear = month >= 9 ? year : year - 1;
    name = `${startYear}-${startYear + 1}, 1-semestr`;
    startDate = `${startYear}-09-01`;
    endDate = `${startYear + 1}-01-31`;
  } else {
    name = `${year - 1}-${year}, 2-semestr`;
    startDate = `${year}-02-01`;
    endDate = `${year}-06-30`;
  }
  db.semesters.push({
    id: seq.semester++,
    name,
    start_date: startDate,
    end_date: endDate,
    is_active: true,
  });
}

export function saveDb() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const payload = JSON.stringify({ seq, db }, null, 2);
    fs.writeFileSync(DB_TMP, payload, "utf8");
    fs.renameSync(DB_TMP, DB_FILE);
  } catch (err) {
    console.error("[DB] Failed to persist database:", err.message);
  }
}

function loadDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    seedDefaultSemester();
    saveDb();
    return;
  }
  try {
    const raw = fs.readFileSync(DB_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !parsed.db) {
      throw new Error("Invalid database schema");
    }
    seq = { ...DEFAULT_SEQ, ...(parsed.seq || {}) };
    db.users = reviveDates(parsed.db.users, ["created_at"]);
    db.teachers = Array.isArray(parsed.db.teachers) ? parsed.db.teachers : [];
    db.groups = Array.isArray(parsed.db.groups) ? parsed.db.groups : [];
    db.semesters = Array.isArray(parsed.db.semesters) ? parsed.db.semesters : [];
    db.schedules = Array.isArray(parsed.db.schedules) ? parsed.db.schedules : [];
    db.students = Array.isArray(parsed.db.students) ? parsed.db.students : [];
    db.attendances = reviveDates(parsed.db.attendances, ["checked_at"]);
    db.lessons = reviveDates(parsed.db.lessons, ["finalized_at"]);
    db.authors = Array.isArray(parsed.db.authors) ? parsed.db.authors : [];
    db.sababli = reviveDates(parsed.db.sababli, ["created_at"]);
    if (db.semesters.length === 0) {
      seedDefaultSemester();
      saveDb();
    }
  } catch (err) {
    const backup = path.join(DATA_DIR, `db.corrupt.${Date.now()}.json`);
    try {
      fs.copyFileSync(DB_FILE, backup);
    } catch {
      // ignore backup copy error
    }
    console.error("[DB] Corrupted DB file backed up and reinitialized:", err.message);
    seedDefaultSemester();
    saveDb();
  }
}

loadDb();

// Optional admin seeding via environment variables (no hardcoded credentials)
if (process.env.ADMIN_USERNAME && process.env.ADMIN_PASSWORD) {
  const existing = db.users.find((u) => u.username === process.env.ADMIN_USERNAME);
  if (!existing) {
    const passwordHash = bcrypt.hashSync(process.env.ADMIN_PASSWORD, 10);
    db.users.push({
      id: seq.user++,
      username: process.env.ADMIN_USERNAME,
      password_hash: passwordHash,
      is_staff: true,
      is_active: true,
      created_at: new Date(),
    });
    saveDb();
  }
}

// Rate-limiting cache for PIN attempts
const pinFailCache = new Map();

export function getPinFails(ip) {
  const entry = pinFailCache.get(ip);
  if (!entry) return 0;
  if (Date.now() > entry.expiresAt) {
    pinFailCache.delete(ip);
    return 0;
  }
  return entry.count;
}

export function incrPinFails(ip, lockSeconds) {
  const entry = pinFailCache.get(ip);
  if (!entry || Date.now() > entry.expiresAt) {
    pinFailCache.set(ip, { count: 1, expiresAt: Date.now() + lockSeconds * 1000 });
    return 1;
  }
  entry.count += 1;
  return entry.count;
}

export function resetPinFails(ip) {
  pinFailCache.delete(ip);
}

// ---------- Helpers & CRUD ----------
export function generatePin() {
  while (true) {
    const pin = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
    if (!db.students.some((s) => s.pin === pin)) {
      return pin;
    }
  }
}

export function getUserById(id) {
  return db.users.find((u) => u.id === Number(id)) || null;
}

export function getUserByUsername(username) {
  return db.users.find((u) => u.username.toLowerCase() === String(username || "").toLowerCase()) || null;
}

export function getTeacherByUserId(userId) {
  return db.teachers.find((t) => t.user_id === Number(userId)) || null;
}

export function getTeacherById(id) {
  return db.teachers.find((t) => t.id === Number(id)) || null;
}

export function getGroupById(id) {
  return db.groups.find((g) => g.id === Number(id)) || null;
}

export function getSemesterById(id) {
  return db.semesters.find((s) => s.id === Number(id)) || null;
}

export function getScheduleById(id) {
  return db.schedules.find((s) => s.id === Number(id)) || null;
}

export function getStudentById(id) {
  return db.students.find((s) => s.id === Number(id)) || null;
}

export function getLessonById(id) {
  return db.lessons.find((l) => l.id === Number(id)) || null;
}

export function createUserAndTeacher({ username, password, fullName, phone = "", isStaff = false }) {
  const passwordHash = bcrypt.hashSync(password, 10);
  const user = {
    id: seq.user++,
    username,
    password_hash: passwordHash,
    is_staff: isStaff,
    is_active: true,
    created_at: new Date(),
  };
  db.users.push(user);
  const teacher = {
    id: seq.teacher++,
    user_id: user.id,
    full_name: fullName,
    phone,
    photo_url: null,
    face: null,
    is_active: true,
  };
  db.teachers.push(teacher);
  saveDb();
  return { user, teacher };
}

export function updateTeacherProfile(id, { fullName, phone, photoUrl }) {
  const t = getTeacherById(id);
  if (!t) return null;
  const cleanedName = typeof fullName === "string" ? fullName.trim().slice(0, 200) : "";
  if (cleanedName) t.full_name = cleanedName;
  if (phone !== undefined) t.phone = String(phone).trim().slice(0, 20);
  if (photoUrl !== undefined) t.photo_url = photoUrl;
  saveDb();
  return t;
}

export function saveTeacherFace(id, descriptor) {
  const t = getTeacherById(id);
  if (!t) return null;
  t.face = descriptor;
  saveDb();
  return t;
}

export function verifyPassword(user, password) {
  if (!user || !user.password_hash) return false;
  return bcrypt.compareSync(password, user.password_hash);
}

export function changeUserPassword(userId, newPassword) {
  const u = getUserById(userId);
  if (!u) return false;
  u.password_hash = bcrypt.hashSync(newPassword, 10);
  saveDb();
  return true;
}

export function isTeacherUser(user) {
  if (!user) return false;
  const teacher = getTeacherByUserId(user.id);
  return Boolean(teacher && teacher.is_active);
}

export function createGroup({ name, teacherId }) {
  const group = {
    id: seq.group++,
    name,
    teacher_id: teacherId ?? null,
  };
  db.groups.push(group);
  saveDb();
  return group;
}

export function renameGroup(groupId, name) {
  const g = getGroupById(groupId);
  if (!g) return null;
  g.name = name;
  saveDb();
  return g;
}

export function deleteGroupCascade(groupId) {
  const gid = Number(groupId);
  for (const s of db.students) {
    if (s.group_id === gid) s.group_id = null;
  }
  const deletedLessonIds = new Set(
    db.lessons.filter((l) => l.group_id === gid).map((l) => l.id)
  );
  db.lessons = db.lessons.filter((l) => l.group_id !== gid);
  db.attendances = db.attendances.filter((a) => !deletedLessonIds.has(a.lesson_id));
  db.schedules = db.schedules.filter((s) => s.group_id !== gid);
  db.groups = db.groups.filter((g) => g.id !== gid);
  saveDb();
}

export function createSemester({ name, start_date, end_date, is_active = true }) {
  const sem = {
    id: seq.semester++,
    name: String(name || "").trim().slice(0, 100),
    start_date,
    end_date,
    is_active: Boolean(is_active),
  };
  db.semesters.push(sem);
  saveDb();
  return sem;
}

export function toggleSemester(id) {
  const sem = getSemesterById(id);
  if (!sem) return null;
  sem.is_active = !sem.is_active;
  saveDb();
  return sem;
}

export function deleteSemester(id) {
  const sid = Number(id);
  db.schedules = db.schedules.filter((s) => s.semester_id !== sid);
  db.semesters = db.semesters.filter((s) => s.id !== sid);
  saveDb();
}

export function hasOtherTeacherSchedules(semesterId, teacherId) {
  const sid = Number(semesterId);
  const tid = Number(teacherId);
  return db.schedules.some((s) => {
    if (s.semester_id !== sid) return false;
    if (s.teacher_id != null) return s.teacher_id !== tid;
    const g = getGroupById(s.group_id);
    return Boolean(g && g.teacher_id != null && g.teacher_id !== tid);
  });
}

export function createStudent({ fullName, groupId, createdById }) {
  const student = {
    id: seq.student++,
    full_name: fullName,
    group_id: groupId ?? null,
    pin: generatePin(),
    photo_url: null,
    face: null,
    created_by_id: createdById ?? null,
    is_active: true,
  };
  db.students.push(student);
  saveDb();
  return student;
}

export function updateStudent(id, updates) {
  const s = getStudentById(id);
  if (!s) return null;
  Object.assign(s, updates);
  saveDb();
  return s;
}

export function deleteStudentCascade(studentId) {
  const sid = Number(studentId);
  db.attendances = db.attendances.filter((a) => a.student_id !== sid);
  db.sababli = db.sababli.filter((x) => x.student_id !== sid);
  db.students = db.students.filter((s) => s.id !== sid);
  saveDb();
}

export function createSchedule(data) {
  const slot = {
    id: seq.schedule++,
    semester_id: Number(data.semester_id),
    group_id: Number(data.group_id),
    teacher_id: data.teacher_id ? Number(data.teacher_id) : null,
    weekday: Number(data.weekday),
    start_time: data.start_time,
    end_time: data.end_time,
    subject: (data.subject || "").trim().slice(0, 150),
    room: (data.room || "").trim().slice(0, 50),
    tur: data.tur || "amaliy",
  };
  db.schedules.push(slot);
  saveDb();
  return slot;
}

export function updateSchedule(id, data) {
  const slot = getScheduleById(id);
  if (!slot) return null;
  slot.semester_id = Number(data.semester_id);
  slot.group_id = Number(data.group_id);
  slot.teacher_id = data.teacher_id ? Number(data.teacher_id) : slot.teacher_id;
  slot.weekday = Number(data.weekday);
  slot.start_time = data.start_time;
  slot.end_time = data.end_time;
  slot.subject = (data.subject || "").trim().slice(0, 150);
  slot.room = (data.room || "").trim().slice(0, 50);
  slot.tur = data.tur || "amaliy";
  saveDb();
  return slot;
}

export function validateScheduleSlot(slot) {
  if (!slot.start_time || !slot.end_time) {
    return "Semestr, guruh, hafta kuni va vaqtni to'g'ri to'ldiring.";
  }
  if (slot.end_time <= slot.start_time) {
    return "Tugash vaqti boshlanish vaqtidan keyin bo'lishi kerak.";
  }
  const overlapping = db.schedules.filter(
    (o) =>
      o.id !== slot.id &&
      o.semester_id === slot.semester_id &&
      o.weekday === slot.weekday &&
      o.start_time < slot.end_time &&
      o.end_time > slot.start_time
  );

  if (overlapping.some((o) => o.group_id === slot.group_id)) {
    return "Bu guruhda shu vaqtda boshqa dars bor.";
  }

  const withoutSharedLecture = (list) => {
    if (slot.tur !== "maruza") return list;
    const subj = (slot.subject || "").trim().toLowerCase();
    const room = (slot.room || "").trim().toLowerCase();
    return list.filter(
      (o) =>
        !(
          o.tur === "maruza" &&
          (o.subject || "").trim().toLowerCase() === subj &&
          (o.room || "").trim().toLowerCase() === room &&
          o.start_time === slot.start_time &&
          o.end_time === slot.end_time
        )
    );
  };

  const group = getGroupById(slot.group_id);
  const teacherId = slot.teacher_id || (group ? group.teacher_id : null);
  if (teacherId) {
    const sameTeacher = overlapping.filter((o) => {
      const og = getGroupById(o.group_id);
      return o.teacher_id === teacherId || (!o.teacher_id && og && og.teacher_id === teacherId);
    });
    if (withoutSharedLecture(sameTeacher).length > 0) {
      return "Bu ustozda shu vaqtda boshqa dars bor.";
    }
  }

  const roomLower = (slot.room || "").trim().toLowerCase();
  if (roomLower) {
    const sameRoom = overlapping.filter(
      (o) => (o.room || "").trim().toLowerCase() === roomLower
    );
    if (withoutSharedLecture(sameRoom).length > 0) {
      return "Bu xona shu vaqtda band.";
    }
  }

  return null;
}

export function deleteSchedule(id) {
  const sid = Number(id);
  db.schedules = db.schedules.filter((s) => s.id !== sid);
  saveDb();
}

export function createLesson(data) {
  const lesson = {
    id: seq.lesson++,
    group_id: Number(data.group_id),
    teacher_id: data.teacher_id ?? null,
    schedule_id: data.schedule_id ?? null,
    date: data.date,
    start_time: data.start_time ?? null,
    end_time: data.end_time ?? null,
    topic: data.topic || "",
    finalized_at: null,
    summary: {},
  };
  db.lessons.push(lesson);
  saveDb();
  return lesson;
}

export function updateLesson(id, updates) {
  const l = getLessonById(id);
  if (!l) return null;
  Object.assign(l, updates);
  saveDb();
  return l;
}

export function deleteLesson(id) {
  const lid = Number(id);
  db.lessons = db.lessons.filter((l) => l.id !== lid);
  saveDb();
}

export function getOrCreateAttendance({ studentId, date, lessonId = null }) {
  const sid = Number(studentId);
  const existing = db.attendances.find((a) =>
    lessonId != null
      ? a.student_id === sid && a.lesson_id === Number(lessonId)
      : a.student_id === sid && a.date === date && a.lesson_id == null
  );
  if (existing) return { att: existing, created: false };
  const att = {
    id: seq.attendance++,
    student_id: sid,
    lesson_id: lessonId != null ? Number(lessonId) : null,
    date,
    checked_at: new Date(),
  };
  db.attendances.push(att);
  saveDb();
  return { att, created: true };
}

export function hasAttendanceOnDate(studentId, date) {
  const sid = Number(studentId);
  return db.attendances.some((a) => a.student_id === sid && a.date === date);
}

export function markGroupAttendanceAll(groupId, date) {
  const gid = Number(groupId);
  const students = db.students.filter((s) => s.is_active && s.group_id === gid);
  let marked = 0;
  for (const s of students) {
    if (hasAttendanceOnDate(s.id, date)) continue;
    const excIdx = db.sababli.findIndex((x) => x.student_id === s.id && x.date === date);
    if (excIdx >= 0) db.sababli.splice(excIdx, 1);
    db.attendances.push({
      id: seq.attendance++,
      student_id: s.id,
      lesson_id: null,
      date,
      checked_at: new Date(),
    });
    marked += 1;
  }
  if (marked > 0) saveDb();
  return marked;
}

export function removeAttendance(studentId, date) {
  const sid = Number(studentId);
  const before = db.attendances.length;
  db.attendances = db.attendances.filter((a) => !(a.student_id === sid && a.date === date));
  if (db.attendances.length !== before) {
    saveDb();
    return true;
  }
  return false;
}

export function toggleSababli({ studentId, date, markedByUserId }) {
  const sid = Number(studentId);
  const idx = db.sababli.findIndex((x) => x.student_id === sid && x.date === date);
  if (idx >= 0) {
    db.sababli.splice(idx, 1);
    saveDb();
    return { created: false };
  }
  const obj = {
    id: seq.sababli++,
    student_id: sid,
    date,
    marked_by_id: markedByUserId ?? null,
    created_at: new Date(),
  };
  db.sababli.push(obj);
  saveDb();
  return { created: true, obj };
}

export function getStudentAttendanceHistory(studentId, limit = 30) {
  const sid = Number(studentId);
  const atts = db.attendances
    .filter((a) => a.student_id === sid)
    .sort((a, b) => b.date.localeCompare(a.date) || new Date(b.checked_at) - new Date(a.checked_at))
    .slice(0, limit)
    .map((a) => {
      const lesson = a.lesson_id ? getLessonById(a.lesson_id) : null;
      const lessonTime = lesson && lesson.start_time
        ? (lesson.end_time ? `${lesson.start_time}–${lesson.end_time}` : lesson.start_time)
        : "—";
      return {
        date: a.date,
        date_uz: formatDateUz(a.date),
        time: localTimeStr(a.checked_at),
        status: "Keldi",
        lesson_time: lessonTime,
        topic: lesson && lesson.topic ? lesson.topic : "—",
      };
    });
  const attDates = new Set(atts.map((a) => a.date));
  const exc = db.sababli
    .filter((x) => x.student_id === sid && !attDates.has(x.date))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, limit)
    .map((x) => ({
      date: x.date,
      date_uz: formatDateUz(x.date),
      time: "—",
      status: "Sababli",
      lesson_time: "—",
      topic: "—",
    }));
  return [...atts, ...exc].sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit);
}

export function getVisibleAuthors() {
  return db.authors
    .filter((a) => a.is_visible)
    .sort((a, b) => a.order - b.order || a.full_name.localeCompare(b.full_name));
}

export function hydrateSchedule(slot) {
  if (!slot) return null;
  const semester = getSemesterById(slot.semester_id);
  const group = getGroupById(slot.group_id);
  const teacher = slot.teacher_id ? getTeacherById(slot.teacher_id) : null;
  return {
    ...slot,
    semester,
    group,
    teacher,
    weekday_display: WEEKDAY_MAP[slot.weekday] || "",
    tur_display: TUR_MAP[slot.tur] || slot.tur,
  };
}

export function hydrateLesson(lesson) {
  if (!lesson) return null;
  return {
    ...lesson,
    group: getGroupById(lesson.group_id),
    teacher: lesson.teacher_id ? getTeacherById(lesson.teacher_id) : null,
  };
}

export function hydrateStudent(student) {
  if (!student) return null;
  const group = student.group_id ? getGroupById(student.group_id) : null;
  const groupTeacher = group && group.teacher_id ? getTeacherById(group.teacher_id) : null;
  const createdBy = student.created_by_id ? getTeacherById(student.created_by_id) : null;
  return {
    ...student,
    has_face: Boolean(student.photo_url && student.face),
    group: group ? { ...group, teacher: groupTeacher } : null,
    created_by: createdBy,
  };
}
