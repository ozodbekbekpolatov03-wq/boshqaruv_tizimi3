import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import express from "express";
import session from "express-session";
import multer from "multer";

import {
  db,
  WEEKDAYS,
  TURLAR,
  addDays,
  changeUserPassword,
  createGroup,
  createLesson,
  createSchedule,
  createSemester,
  createStudent,
  createUserAndTeacher,
  deleteGroupCascade,
  deleteLesson,
  deleteSchedule,
  deleteSemester,
  deleteStudentCascade,
  diffDays,
  formatDateUz,
  formatDayMonth,
  generatePin,
  getGroupById,
  getLessonById,
  getOrCreateAttendance,
  getPinFails,
  getScheduleById,
  getSemesterById,
  getStudentAttendanceHistory,
  getStudentById,
  getTeacherById,
  getTeacherByUserId,
  getUserById,
  getUserByUsername,
  getVisibleAuthors,
  hasAttendanceOnDate,
  hasOtherTeacherSchedules,
  hydrateLesson,
  hydrateSchedule,
  hydrateStudent,
  incrPinFails,
  isTeacherUser,
  localDateStr,
  localTimeStr,
  markGroupAttendanceAll,
  parseDateStr,
  parseTimeStr,
  removeAttendance,
  renameGroup,
  resetPinFails,
  saveDb,
  saveTeacherFace,
  toggleSababli,
  toggleSemester,
  updateLesson,
  updateSchedule,
  updateStudent,
  updateTeacherProfile,
  validateScheduleSlot,
  verifyPassword,
  weekdayOf,
} from "./src/store.js";
import {
  buildGroupRows,
  buildTrendStats,
  finalizeDueLessons,
  getOrCreateLesson,
  markAttendance,
  pickSlot,
  semesterRange,
} from "./src/attendanceService.js";
import { buildTimetable } from "./src/timetable.js";
import { sendPdfTable } from "./src/pdfService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";
const IS_DEBUG = process.env.NODE_ENV !== "production";
const TEACHER_REGISTRATION_OPEN = (process.env.TEACHER_REGISTRATION_OPEN ?? "1") === "1";
const TRUST_PROXY_HEADERS = (process.env.TRUST_PROXY_HEADERS ?? "0") === "1";

const THRESHOLD = 0.5;
const MARGIN = 0.05;
const TEACHER_THRESHOLD = 0.5;
const TEACHER_SESSION_MS = 15 * 60 * 1000;
const MAX_FAILS = 5;
const LOCK_SECONDS = 300;
const MAX_PHOTO_SIZE = 5 * 1024 * 1024;
const WEEKDAYS_SHORT = ["Du", "Se", "Ch", "Pa", "Ju", "Sh", "Ya"];

// Ensure media directories exist for uploaded student/teacher photos
const MEDIA_ROOT = path.join(__dirname, "media");
const STUDENTS_MEDIA = path.join(MEDIA_ROOT, "students");
const TEACHERS_MEDIA = path.join(MEDIA_ROOT, "teachers");
fs.mkdirSync(STUDENTS_MEDIA, { recursive: true });
fs.mkdirSync(TEACHERS_MEDIA, { recursive: true });

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PHOTO_SIZE },
});

const app = express();
app.disable("x-powered-by");
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.set("trust proxy", 1);

// Baseline security headers (keeping iframe preview compatible)
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  next();
});

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

app.use(
  session({
    secret: process.env.SESSION_SECRET || "dev-davomat-session-secret-change-me",
    proxy: true,
    resave: false,
    saveUninitialized: true,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: false,
    },
  })
);

function applyHttpsCookie(req) {
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  const isHttps = req.secure || proto === "https";
  if (isHttps && req.session && req.session.cookie) {
    req.session.cookie.secure = true;
    req.session.cookie.sameSite = "none";
    req.session.cookie.partitioned = true;
  }
}

// Enable cross-site iframe session cookies when served over HTTPS proxy (e.g. AI Studio preview)
app.use((req, res, next) => {
  applyHttpsCookie(req);
  next();
});

app.get("/favicon.ico", (_req, res) => res.status(204).end());

// Static assets & uploaded media (revalidate immediately so UI updates never load stale CSS/JS)
app.use("/static", express.static(path.join(__dirname, "static"), {
  maxAge: 0,
  etag: true,
  setHeaders: (res) => {
    res.setHeader("Cache-Control", "no-cache");
  },
}));
app.use("/media", express.static(MEDIA_ROOT));

// ---------- helpers ----------

function clientIp(req) {
  if (TRUST_PROXY_HEADERS) {
    const fwd = req.headers["x-forwarded-for"];
    if (typeof fwd === "string" && fwd.trim()) {
      return fwd.split(",")[0].trim();
    }
  }
  return req.ip || req.socket.remoteAddress || "unknown";
}

function dist(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

function validDescriptor(desc) {
  return (
    Array.isArray(desc) &&
    desc.length === 128 &&
    desc.every((x) => typeof x === "number" && Number.isFinite(x))
  );
}

function isRealImageBuffer(buf, mimetype) {
  if (!buf || !mimetype || !mimetype.startsWith("image/")) return false;
  if (buf.length < 4) return false;
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isGif = buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46;
  const isWebp = buf.length >= 12 && buf.slice(0, 4).toString("ascii") === "RIFF" && buf.slice(8, 12).toString("ascii") === "WEBP";
  return isJpeg || isPng || isGif || isWebp;
}

function addMessage(req, tags, text) {
  if (!req.session.messages) req.session.messages = [];
  req.session.messages.push({ tags, text });
}

function safeNextUrl(next) {
  if (typeof next !== "string") return "";
  const trimmed = next.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return "";
  if (/^\/logout(\/|\?|$)/i.test(trimmed)) return "";
  return trimmed;
}

function homeUrl(user) {
  if (isTeacherUser(user)) {
    return `/board/?date=${localDateStr()}`;
  }
  if (user && user.is_staff) {
    return "/admin-panel/";
  }
  return "/";
}

function loginUser(req, user, maxAgeMs = null, done = null) {
  const prevMessages = req.session.messages || [];
  req.session.regenerate((err) => {
    if (err) {
      req.session.userId = user.id;
      req.session.cookie.maxAge = maxAgeMs || null;
      applyHttpsCookie(req);
      return done ? req.session.save(done) : undefined;
    }
    req.session.userId = user.id;
    req.session.csrfToken = crypto.randomBytes(24).toString("hex");
    req.session.messages = prevMessages;
    req.session.cookie.maxAge = maxAgeMs || null;
    applyHttpsCookie(req);
    if (done) return req.session.save(done);
  });
}

function getCurrentUser(req) {
  if (!req.session || !req.session.userId) return null;
  const u = getUserById(req.session.userId);
  if (!u || !u.is_active) return null;
  const teacher = getTeacherByUserId(u.id);
  return {
    ...u,
    teacher_profile: teacher && teacher.is_active ? { ...teacher, has_face: Boolean(teacher.face) } : null,
  };
}

function isTeacher(user) {
  return Boolean(user && user.teacher_profile && user.teacher_profile.is_active);
}

function csvCell(val) {
  const s = String(val ?? "");
  // Prevent CSV formula injection
  const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

// Per-request locals, CSRF token, flash messages, site_authors
app.use((req, res, next) => {
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(24).toString("hex");
  }
  const user = getCurrentUser(req);
  req.user = user;
  res.locals.user = user;
  res.locals.csrfToken = req.session.csrfToken;
  res.locals.messages = req.session.messages || [];
  req.session.messages = [];
  res.locals.site_authors = getVisibleAuthors();
  res.locals.formatDateUz = formatDateUz;
  res.locals.today = localDateStr();
  res.locals.show_teachers = !isTeacher(user);
  next();
});

function verifyCsrf(req, res, next) {
  if (req.method !== "POST") return next();
  const token =
    req.headers["x-csrftoken"] ||
    req.headers["x-csrf-token"] ||
    (req.body && req.body.csrfmiddlewaretoken);
  if (token && token === req.session.csrfToken) {
    return next();
  }
  if (req.is("application/json") || req.path.endsWith("/save/") || req.path.startsWith("/api/")) {
    return res.status(403).json({ ok: false, error: "CSRF tekshiruvi muvaffaqiyatsiz. Sahifani yangilang." });
  }
  addMessage(req, "error", "So'rov eskirgan. Qayta urinib ko'ring.");
  let refPath = "";
  if (req.headers.referer) {
    try {
      refPath = new URL(req.headers.referer, "http://localhost").pathname;
    } catch {
      refPath = "";
    }
  }
  const target = safeNextUrl(refPath || req.path) || "/";
  return req.session.save(() => res.redirect(target));
}

function requireStaffOrTeacher(req, res, next) {
  const u = req.user;
  if (isTeacher(u) || (u && u.is_staff)) {
    finalizeDueLessons();
    return next();
  }
  if (req.path.startsWith("/api/")) {
    return res.status(401).json({ ok: false, error: "Avtorizatsiya talab qilinadi." });
  }
  const nextUrl = encodeURIComponent(req.originalUrl);
  return res.redirect(`/login/?next=${nextUrl}`);
}

function requireTeacher(req, res, next) {
  const u = req.user;
  if (isTeacher(u)) {
    finalizeDueLessons();
    return next();
  }
  if (u && u.is_staff) {
    return res.redirect("/board/");
  }
  const nextUrl = encodeURIComponent(req.originalUrl);
  return res.redirect(`/login/?next=${nextUrl}`);
}

function requireStaff(req, res, next) {
  if (!req.user) {
    const nextUrl = encodeURIComponent(req.originalUrl);
    return res.redirect(`/login/?next=${nextUrl}`);
  }
  if (req.user.is_staff) {
    return next();
  }
  const switchUrl = `/logout/?next=${encodeURIComponent("/login/?next=" + encodeURIComponent(req.originalUrl))}`;
  return res.status(403).render("errors/error", {
    status: 403,
    heading: "Ruxsat berilmagan",
    message: `Siz hozir «${req.user.username}» akkauntidasiz. Ushbu bo'lim faqat administratorlar uchun ochiq.`,
    switchUrl,
    switchLabel: "Chiqish va admin bilan kirish",
  });
}

function getScopedGroups(user) {
  const list = [...db.groups].sort((a, b) => a.name.localeCompare(b.name));
  if (isTeacher(user)) {
    return list.filter((g) => g.teacher_id === user.teacher_profile.id);
  }
  return list;
}

function getScopedStudents(user) {
  const list = db.students.filter((s) => s.is_active);
  if (isTeacher(user)) {
    const teacherGroupIds = new Set(getScopedGroups(user).map((g) => g.id));
    return list.filter((s) => s.group_id != null && teacherGroupIds.has(s.group_id));
  }
  return list;
}

function getSelectedGroupId(req) {
  const raw = String(req.query.group || "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const gid = Number(raw);
  return getScopedGroups(req.user).some((g) => g.id === gid) ? gid : null;
}

function getGroupStudents(req) {
  const students = getScopedStudents(req.user);
  const gid = getSelectedGroupId(req);
  return gid ? students.filter((s) => s.group_id === gid) : students;
}

function getDayParam(req) {
  return parseDateStr(String(req.query.date || "")) || localDateStr();
}

function getLessonsForDay(req, day) {
  const teacherGroupIds = isTeacher(req.user)
    ? new Set(getScopedGroups(req.user).map((g) => g.id))
    : null;
  const gid = getSelectedGroupId(req);
  return db.lessons
    .filter((l) => {
      if (l.date !== day) return false;
      if (teacherGroupIds && !teacherGroupIds.has(l.group_id)) return false;
      if (gid && l.group_id !== gid) return false;
      return true;
    })
    .sort((a, b) => (b.start_time || "").localeCompare(a.start_time || ""))
    .map(hydrateLesson);
}

function getGroupRowsForDay(req, day, onlySelected = false) {
  let groups = getScopedGroups(req.user);
  const gid = getSelectedGroupId(req);
  if (onlySelected && gid) {
    groups = groups.filter((g) => g.id === gid);
  }
  return buildGroupRows(groups, getScopedStudents(req.user), [day])[day];
}

// ---------- Auth routes ----------

app.get("/login", (req, res) => {
  if (req.user) return res.redirect(homeUrl(req.user));
  res.render("users/login", {
    error: null,
    next: safeNextUrl(req.query.next),
    registration_open: TEACHER_REGISTRATION_OPEN,
  });
});

app.post("/login", verifyCsrf, (req, res) => {
  const username = String(req.body.username || "").trim();
  const password = String(req.body.password || "");
  const nextUrl = safeNextUrl(req.body.next || req.query.next);
  const user = getUserByUsername(username);
  if (!user || !user.is_active || !verifyPassword(user, password)) {
    return res.render("users/login", {
      error: "Login yoki parol noto'g'ri.",
      next: nextUrl,
      registration_open: TEACHER_REGISTRATION_OPEN,
    });
  }
  const dest = nextUrl || homeUrl(user);
  return loginUser(req, user, null, () => res.redirect(dest));
});

app.all("/logout", (req, res) => {
  const dest = safeNextUrl(req.query.next) || "/";
  req.session.destroy(() => {
    res.redirect(dest);
  });
});

app.get("/register", (req, res) => {
  if (!TEACHER_REGISTRATION_OPEN) {
    addMessage(req, "error", "Hozircha ro'yxatdan o'tish yopiq. Administrator bilan bog'laning.");
    return req.session.save(() => res.redirect("/login/"));
  }
  if (req.user) return res.redirect(homeUrl(req.user));
  res.render("users/register", { errors: {}, values: {} });
});

app.post("/register", verifyCsrf, (req, res) => {
  if (!TEACHER_REGISTRATION_OPEN) {
    addMessage(req, "error", "Hozircha ro'yxatdan o'tish yopiq. Administrator bilan bog'laning.");
    return req.session.save(() => res.redirect("/login/"));
  }
  if (req.user) return res.redirect(homeUrl(req.user));

  const fullName = String(req.body.full_name || "").split(/\s+/).filter(Boolean).join(" ");
  const phone = String(req.body.phone || "").trim().slice(0, 20);
  const username = String(req.body.username || "").trim();
  const password1 = String(req.body.password1 || "");
  const password2 = String(req.body.password2 || "");

  const errors = {};
  if (!fullName) errors.full_name = "Ushbu maydon majburiy.";
  else if (fullName.length < 3) errors.full_name = "F.I.SH. ni to'liq kiriting.";

  if (!username) errors.username = "Login kiriting.";
  else if (!/^[\w.@+-]+$/.test(username)) errors.username = "Login noto'g'ri belgilardan iborat.";
  else if (getUserByUsername(username)) errors.username = "Bu login band.";

  if (!password1) errors.password1 = "Parol kiriting.";
  else if (password1.length < 8) errors.password1 = "Parol kamida 8 belgidan iborat bo'lishi kerak.";
  else if (/^\d+$/.test(password1)) errors.password1 = "Parol faqat raqamlardan iborat bo'lmasin.";

  if (password1 !== password2) errors.password2 = "Ikkala parol bir xil emas.";

  if (Object.keys(errors).length > 0) {
    return res.render("users/register", {
      errors,
      values: { full_name: fullName, phone, username },
    });
  }

  const { user } = createUserAndTeacher({
    username,
    password: password1,
    fullName,
    phone,
  });
  addMessage(req, "success", "Ro'yxatdan o'tdingiz. Xush kelibsiz!");
  const dest = homeUrl(user);
  return loginUser(req, user, null, () => res.redirect(dest));
});

// ---------- Kiosk & Face Login ----------

app.get("/", (req, res) => {
  res.render("davomat/kiosk");
});

app.get("/face-login", (req, res) => {
  res.render("davomat/face_login");
});

app.post("/checkin", verifyCsrf, (req, res) => {
  const data = req.body;
  if (!data || typeof data !== "object") {
    return res.status(400).json({ ok: false, error: "Noto'g'ri so'rov" });
  }

  const pin = String(data.pin || "").trim();
  if (pin) {
    const ip = clientIp(req);
    if (getPinFails(ip) >= MAX_FAILS) {
      return res.status(429).json({
        ok: false,
        error: "Juda ko'p xato urinish. Birozdan keyin urinib ko'ring.",
      });
    }
    const student = db.students.find((s) => s.pin === pin && s.is_active);
    if (!student) {
      incrPinFails(ip, LOCK_SECONDS);
      return res.json({ ok: false, error: "PIN topilmadi" });
    }
    resetPinFails(ip);
    return res.json(markAttendance(student));
  }

  const desc = data.descriptor;
  if (!validDescriptor(desc)) {
    return res.json({ ok: false, error: "Yuz aniqlanmadi" });
  }

  const teacherOnly = data.teacher_only === true;
  const candidates = [];
  if (!teacherOnly) {
    for (const st of db.students) {
      if (st.is_active && Array.isArray(st.face) && st.face.length === 128) {
        candidates.push({ d: dist(desc, st.face), kind: "student", obj: st });
      }
    }
  }
  for (const t of db.teachers) {
    if (!t.is_active || !Array.isArray(t.face) || t.face.length !== 128) continue;
    const u = getUserById(t.user_id);
    if (u && u.is_active) {
      candidates.push({ d: dist(desc, t.face), kind: "teacher", obj: t, user: u });
    }
  }
  if (candidates.length === 0) {
    return res.json({ ok: false, error: teacherOnly ? "Ustoz yuzi topilmadi" : "Tanilmadi" });
  }

  candidates.sort((a, b) => a.d - b.d);
  const best = candidates[0];
  let secondD = 9.0;
  for (let i = 1; i < candidates.length; i++) {
    const c = candidates[i];
    if (
      !(c.kind === best.kind && c.obj.id === best.obj.id) &&
      c.obj.full_name !== best.obj.full_name
    ) {
      secondD = c.d;
      break;
    }
  }
  const limit = best.kind === "teacher" ? TEACHER_THRESHOLD : THRESHOLD;

  if (best.d < limit && secondD - best.d >= MARGIN) {
    if (best.kind === "teacher") {
      return loginUser(req, best.user, TEACHER_SESSION_MS, () =>
        res.json({
          ok: true,
          teacher: true,
          name: best.obj.full_name,
          redirect: `/board/?date=${localDateStr()}`,
        })
      );
    }
    return res.json(markAttendance(best.obj));
  }

  const resp = { ok: false, error: teacherOnly ? "Ustoz yuzi tanilmadi" : "Tanilmadi" };
  if (IS_DEBUG) {
    resp.debug = `eng yaqin: ${best.kind}, masofa=${best.d.toFixed(2)}, chegara=${limit}, ikkinchi=${secondD.toFixed(2)}, nomzodlar=${candidates.length}`;
  }
  return res.json(resp);
});

// ---------- Face enrollment ----------

app.get("/enroll/teacher/:teacherId", requireStaffOrTeacher, (req, res) => {
  const teacherId = Number(req.params.teacherId);
  let target = null;
  if (isTeacher(req.user)) {
    if (req.user.teacher_profile.id !== teacherId) return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "Boshqa ustoz profiliga kirish taqiqlangan." });
    target = getTeacherById(teacherId);
  } else {
    target = getTeacherById(teacherId);
  }
  if (!target) return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "Ustoz topilmadi." });
  res.render("davomat/enroll_teacher", { teacher: target });
});

app.post("/enroll/teacher/:teacherId/save", requireStaffOrTeacher, upload.none(), verifyCsrf, (req, res) => {
  const teacherId = Number(req.params.teacherId);
  let target = null;
  if (isTeacher(req.user)) {
    if (req.user.teacher_profile.id !== teacherId) return res.status(404).json({ ok: false, error: "Topilmadi" });
    target = getTeacherById(teacherId);
  } else {
    target = getTeacherById(teacherId);
  }
  if (!target) return res.status(404).json({ ok: false, error: "Topilmadi" });

  let descriptor = null;
  try {
    descriptor = JSON.parse(req.body.descriptor || "");
  } catch {
    descriptor = null;
  }
  if (!validDescriptor(descriptor)) {
    return res.status(400).json({ ok: false, error: "Yuz ma'lumoti noto'g'ri" });
  }
  saveTeacherFace(target.id, descriptor);
  return res.json({ ok: true });
});

app.get("/enroll/:studentId", requireStaffOrTeacher, (req, res) => {
  const studentId = Number(req.params.studentId);
  const student = getScopedStudents(req.user).find((s) => s.id === studentId);
  if (!student) return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "O'quvchi topilmadi." });
  res.render("davomat/enroll", { student, teacher: null });
});

app.post(
  "/enroll/:studentId/save",
  requireStaffOrTeacher,
  (req, res, next) => {
    upload.single("photo")(req, res, (err) => {
      if (err) return res.status(400).json({ ok: false, error: "Rasm 5 MB dan katta" });
      next();
    });
  },
  verifyCsrf,
  (req, res) => {
    const studentId = Number(req.params.studentId);
    const student = getScopedStudents(req.user).find((s) => s.id === studentId);
    if (!student) return res.status(404).json({ ok: false, error: "Topilmadi" });

    let descriptor = null;
    try {
      descriptor = JSON.parse(req.body.descriptor || "");
    } catch {
      descriptor = null;
    }
    if (!validDescriptor(descriptor)) {
      return res.status(400).json({ ok: false, error: "Yuz ma'lumoti noto'g'ri" });
    }

    const updates = { face: descriptor };
    if (req.file) {
      if (!isRealImageBuffer(req.file.buffer, req.file.mimetype)) {
        return res.status(400).json({ ok: false, error: "Faqat rasm yuklang" });
      }
      const filename = `student_${student.id}.jpg`;
      fs.writeFileSync(path.join(STUDENTS_MEDIA, filename), req.file.buffer);
      updates.photo_url = `/media/students/${filename}`;
    }

    updateStudent(student.id, updates);
    return res.json({ ok: true });
  }
);

// ---------- Teacher profile, password, schedule & lessons ----------

app.get("/profile", requireTeacher, (req, res) => {
  const teacher = getTeacherById(req.user.teacher_profile.id);
  const teacherView = { ...teacher, has_face: Boolean(teacher.face) };
  const groups = getScopedGroups(req.user);
  const today = localDateStr();

  const activeSemIds = new Set(db.semesters.filter((s) => s.is_active).map((s) => s.id));
  const rawSchedule = db.schedules
    .filter((s) => {
      if (!activeSemIds.has(s.semester_id)) return false;
      if (s.teacher_id === teacher.id) return true;
      if (!s.teacher_id) {
        const g = getGroupById(s.group_id);
        return Boolean(g && g.teacher_id === teacher.id);
      }
      return false;
    })
    .sort((a, b) => a.semester_id - b.semester_id || a.weekday - b.weekday || a.start_time.localeCompare(b.start_time));

  const schedule = rawSchedule.map(hydrateSchedule);
  const semList = db.semesters.filter((s) => s.is_active);
  const todayMonday = addDays(today, -weekdayOf(today));

  let minOffset = -52;
  let maxOffset = 52;
  if (semList.length > 0) {
    const first = semList.reduce((acc, s) => (s.start_date < acc ? s.start_date : acc), semList[0].start_date);
    const last = semList.reduce((acc, s) => (s.end_date > acc ? s.end_date : acc), semList[0].end_date);
    const firstMonday = addDays(first, -weekdayOf(first));
    const lastMonday = addDays(last, -weekdayOf(last));
    minOffset = Math.floor(diffDays(firstMonday, todayMonday) / 7);
    maxOffset = Math.floor(diffDays(lastMonday, todayMonday) / 7);
  }

  let weekOffset = parseInt(String(req.query.week || "0"), 10);
  if (Number.isNaN(weekOffset)) weekOffset = 0;
  weekOffset = Math.max(Math.min(weekOffset, maxOffset), minOffset);

  const monday = addDays(todayMonday, weekOffset * 7);
  const sunday = addDays(monday, 6);

  const weekSchedule = schedule.filter(
    (s) => s.semester && s.semester.start_date <= sunday && s.semester.end_date >= monday
  );
  const timetable = buildTimetable(weekSchedule);
  timetable.rows.forEach((row, i) => {
    const d = addDays(monday, i);
    const inSem = semList.length > 0 ? semList.some((s) => s.start_date <= d && d <= s.end_date) : true;
    row.date = d;
    row.is_today = d === today;
    if (!inSem) {
      row.cells = row.cells.map(() => []);
    }
  });

  const weekUrl = (n) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(req.query)) {
      if (v != null && v !== "") params.set(k, String(v));
    }
    params.set("week", String(n));
    return `?${params.toString()}`;
  };

  const oneDay = parseDateStr(String(req.query.date || ""));
  const groupId = getSelectedGroupId(req);

  let blocks = [];
  if (oneDay) {
    const lessons = db.lessons
      .filter((l) => {
        if (l.date !== oneDay) return false;
        const g = getGroupById(l.group_id);
        if (!g || g.teacher_id !== teacher.id) return false;
        if (groupId && l.group_id !== groupId) return false;
        return true;
      })
      .sort((a, b) => (b.start_time || "").localeCompare(a.start_time || ""))
      .map(hydrateLesson);
    blocks = [{ date: oneDay, lessons }];
  }

  res.render("davomat/profile", {
    teacher: teacherView,
    groups,
    group_id: groupId,
    schedule,
    timetable,
    week_offset: weekOffset,
    week_prev: weekOffset > minOffset ? weekUrl(weekOffset - 1) : "",
    week_next: weekOffset < maxOffset ? weekUrl(weekOffset + 1) : "",
    week_now: weekUrl(0),
    week_label: `${formatDateUz(monday)} – ${formatDateUz(addDays(monday, 5))}`,
    semesters: semList,
    weekdays: WEEKDAYS,
    turlar: TURLAR,
    one_day: oneDay,
    blocks,
  });
});

app.post(
  "/profile/edit",
  requireTeacher,
  (req, res, next) => {
    upload.single("photo")(req, res, (err) => {
      if (err) {
        addMessage(req, "error", "Rasm noto'g'ri yoki 5 MB dan katta.");
        return req.session.save(() => res.redirect("/profile/"));
      }
      next();
    });
  },
  verifyCsrf,
  (req, res) => {
    const t = getTeacherById(req.user.teacher_profile.id);
    const name = String(req.body.full_name || "").trim();
    const updates = {
      fullName: name || t.full_name,
      phone: req.body.phone !== undefined ? req.body.phone : t.phone,
    };
    if (req.file) {
      if (isRealImageBuffer(req.file.buffer, req.file.mimetype)) {
        const ext = req.file.mimetype === "image/png" ? "png" : "jpg";
        const filename = `teacher_${t.id}.${ext}`;
        fs.writeFileSync(path.join(TEACHERS_MEDIA, filename), req.file.buffer);
        updates.photoUrl = `/media/teachers/${filename}`;
      } else {
        addMessage(req, "error", "Rasm noto'g'ri yoki 5 MB dan katta.");
      }
    }
    updateTeacherProfile(t.id, updates);
    addMessage(req, "success", "Profil yangilandi.");
    return req.session.save(() => res.redirect("/profile/"));
  }
);

app.post("/profile/password", requireTeacher, verifyCsrf, (req, res) => {
  const user = getUserById(req.user.id);
  const cur = String(req.body.current_password || "");
  const n1 = String(req.body.new_password1 || "");
  const n2 = String(req.body.new_password2 || "");

  if (!verifyPassword(user, cur)) {
    addMessage(req, "error", "Joriy parol noto'g'ri.");
  } else if (n1.length < 8 || /^\d+$/.test(n1)) {
    addMessage(req, "error", "Yangi parol kamida 8 belgidan iborat bo'lishi va faqat raqam bo'lmasligi kerak.");
  } else if (n1 !== n2) {
    addMessage(req, "error", "Yangi parollar mos emas.");
  } else {
    changeUserPassword(user.id, n1);
    addMessage(req, "success", "Parol muvaffaqiyatli yangilandi.");
  }
  return req.session.save(() => res.redirect("/profile/"));
});

app.post("/schedule/add", requireTeacher, verifyCsrf, (req, res) => {
  const teacher = req.user.teacher_profile;
  const sem = getSemesterById(req.body.semester);
  const group = getGroupById(req.body.group);
  const weekday = Number(req.body.weekday);
  const startTime = parseTimeStr(req.body.start_time);
  const endTime = parseTimeStr(req.body.end_time);
  const tur = String(req.body.tur || "amaliy");

  if (
    !sem || !sem.is_active || !group || group.teacher_id !== teacher.id ||
    !Number.isInteger(weekday) || weekday < 0 || weekday > 6 ||
    !["maruza", "amaliy", "lab"].includes(tur) || !startTime || !endTime
  ) {
    addMessage(req, "error", "Semestr, guruh, hafta kuni va vaqtni to'g'ri to'ldiring.");
    return req.session.save(() => res.redirect("/profile/"));
  }

  const candidate = {
    id: -1,
    semester_id: sem.id,
    group_id: group.id,
    teacher_id: teacher.id,
    weekday,
    start_time: startTime,
    end_time: endTime,
    subject: String(req.body.subject || "").trim().slice(0, 150),
    room: String(req.body.room || "").trim().slice(0, 50),
    tur,
  };
  const errMsg = validateScheduleSlot(candidate);
  if (errMsg) {
    addMessage(req, "error", errMsg);
    return req.session.save(() => res.redirect("/profile/"));
  }
  createSchedule(candidate);
  addMessage(req, "success", "Dars jadvalga qo'shildi.");
  return req.session.save(() => res.redirect("/profile/"));
});

app.post("/schedule/:pk/edit", requireTeacher, verifyCsrf, (req, res) => {
  const teacher = req.user.teacher_profile;
  const slot = getScheduleById(req.params.pk);
  if (!slot) return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "Jadval qatori topilmadi." });
  const existingGroup = getGroupById(slot.group_id);
  if (slot.teacher_id !== teacher.id && (!existingGroup || existingGroup.teacher_id !== teacher.id)) {
    return res.status(403).render("errors/error", { status: 403, heading: "Ruxsat yo'q", message: "Bu dars sizga tegishli emas." });
  }

  const sem = getSemesterById(req.body.semester);
  const group = getGroupById(req.body.group);
  const weekday = Number(req.body.weekday);
  const startTime = parseTimeStr(req.body.start_time);
  const endTime = parseTimeStr(req.body.end_time);
  const tur = String(req.body.tur || "amaliy");

  if (
    !sem || !group || group.teacher_id !== teacher.id ||
    !Number.isInteger(weekday) || weekday < 0 || weekday > 6 ||
    !["maruza", "amaliy", "lab"].includes(tur) || !startTime || !endTime
  ) {
    addMessage(req, "error", "Semestr, guruh, hafta kuni va vaqtni to'g'ri to'ldiring.");
    return req.session.save(() => res.redirect("/profile/"));
  }

  const candidate = {
    id: slot.id,
    semester_id: sem.id,
    group_id: group.id,
    teacher_id: teacher.id,
    weekday,
    start_time: startTime,
    end_time: endTime,
    subject: String(req.body.subject || "").trim().slice(0, 150),
    room: String(req.body.room || "").trim().slice(0, 50),
    tur,
  };
  const errMsg = validateScheduleSlot(candidate);
  if (errMsg) {
    addMessage(req, "error", errMsg);
    return req.session.save(() => res.redirect("/profile/"));
  }
  updateSchedule(slot.id, candidate);
  addMessage(req, "success", "Jadval darsi yangilandi.");
  return req.session.save(() => res.redirect("/profile/"));
});

app.post("/schedule/:pk/delete", requireTeacher, verifyCsrf, (req, res) => {
  const teacher = req.user.teacher_profile;
  const slot = getScheduleById(req.params.pk);
  if (!slot) return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "Jadval qatori topilmadi." });
  const g = getGroupById(slot.group_id);
  if (slot.teacher_id !== teacher.id && (!g || g.teacher_id !== teacher.id)) {
    return res.status(403).render("errors/error", { status: 403, heading: "Ruxsat yo'q", message: "Bu dars sizga tegishli emas." });
  }
  deleteSchedule(slot.id);
  addMessage(req, "success", "Jadvaldan o'chirildi.");
  return req.session.save(() => res.redirect("/profile/"));
});

app.post("/lessons/save", requireTeacher, verifyCsrf, (req, res) => {
  const teacher = req.user.teacher_profile;
  const topic = String(req.body.topic || "").trim();
  const lessonId = String(req.body.lesson_id || "").trim();
  const groupId = String(req.body.group_id || "").trim();
  const rawDate = String(req.body.date || "").trim();
  const day = rawDate ? parseDateStr(rawDate) : localDateStr();

  if (!topic || !day || !(/^\d+$/.test(lessonId) || /^\d+$/.test(groupId))) {
    addMessage(req, "error", "Guruh, sana va mavzuni to'g'ri to'ldiring.");
    return req.session.save(() => res.redirect("/profile/"));
  }

  let lesson = null;
  if (/^\d+$/.test(lessonId)) {
    lesson = getLessonById(lessonId);
    const g = lesson ? getGroupById(lesson.group_id) : null;
    if (!lesson || !g || g.teacher_id !== teacher.id) {
      return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "Dars topilmadi." });
    }
  } else {
    const group = getGroupById(groupId);
    if (!group || group.teacher_id !== teacher.id) {
      return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "Guruh topilmadi." });
    }
    const slot = pickSlot(group.id, day, new Date());
    if (slot) {
      lesson = getOrCreateLesson(slot, day);
    } else {
      lesson =
        db.lessons.find((l) => l.group_id === group.id && l.date === day && !l.start_time) ||
        createLesson({ group_id: group.id, date: day, teacher_id: teacher.id });
    }
  }

  updateLesson(lesson.id, { topic: topic.slice(0, 255), teacher_id: teacher.id });
  addMessage(req, "success", "Dars mavzusi saqlandi.");
  return req.session.save(() => res.redirect(`/profile/?date=${lesson.date}&group=${lesson.group_id}`));
});

app.post("/lessons/:pk/delete", requireTeacher, verifyCsrf, (req, res) => {
  const teacher = req.user.teacher_profile;
  const lesson = getLessonById(req.params.pk);
  const g = lesson ? getGroupById(lesson.group_id) : null;
  if (!lesson || !g || g.teacher_id !== teacher.id) {
    return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "Dars topilmadi." });
  }
  const hasAtt = db.attendances.some((a) => a.lesson_id === lesson.id);
  if (lesson.finalized_at || hasAtt) {
    addMessage(req, "error", "Davomat yozilgan yoki yakunlangan darsni o'chirib bo'lmaydi.");
  } else {
    deleteLesson(lesson.id);
    addMessage(req, "success", "Dars o'chirildi.");
  }
  return req.session.save(() => res.redirect(`/profile/?date=${lesson.date}&group=${lesson.group_id}`));
});

// ---------- Semesters management ----------

app.get("/semesters", requireStaffOrTeacher, (req, res) => {
  const list = [...db.semesters].sort((a, b) => b.start_date.localeCompare(a.start_date));
  res.render("davomat/semesters", { semesters: list });
});

app.post("/semesters/create", requireStaffOrTeacher, verifyCsrf, (req, res) => {
  const name = String(req.body.name || "").trim().slice(0, 100);
  const startDate = parseDateStr(req.body.start_date);
  const endDate = parseDateStr(req.body.end_date);
  if (!name || !startDate || !endDate) {
    addMessage(req, "error", "Nom va sanalarni to'g'ri to'ldiring.");
  } else if (endDate < startDate) {
    addMessage(req, "error", "Tugash sanasi boshlanish sanasidan oldin bo'lishi mumkin emas.");
  } else {
    createSemester({ name, start_date: startDate, end_date: endDate, is_active: true });
    addMessage(req, "success", `«${name}» semestri yaratildi.`);
  }
  return req.session.save(() => res.redirect("/semesters/"));
});

app.post("/semesters/:pk/toggle", requireStaffOrTeacher, verifyCsrf, (req, res) => {
  const existing = getSemesterById(req.params.pk);
  if (!existing) {
    addMessage(req, "error", "Semestr topilmadi.");
    return req.session.save(() => res.redirect("/semesters/"));
  }
  if (
    !req.user.is_staff &&
    isTeacher(req.user) &&
    hasOtherTeacherSchedules(existing.id, req.user.teacher_profile.id)
  ) {
    addMessage(req, "error", "Bu semestrda boshqa ustozlarning darslari bor — uni o'zgartirish faqat administratorga ruxsat etilgan.");
    return req.session.save(() => res.redirect("/semesters/"));
  }
  const sem = toggleSemester(existing.id);
  addMessage(req, "success", `«${sem.name}» ${sem.is_active ? "faollashtirildi" : "nofaol qilindi"}.`);
  return req.session.save(() => res.redirect("/semesters/"));
});

app.post("/semesters/:pk/delete", requireStaffOrTeacher, verifyCsrf, (req, res) => {
  const sem = getSemesterById(req.params.pk);
  if (!sem) {
    addMessage(req, "error", "Semestr topilmadi.");
  } else if (
    !req.user.is_staff &&
    isTeacher(req.user) &&
    hasOtherTeacherSchedules(sem.id, req.user.teacher_profile.id)
  ) {
    addMessage(req, "error", "Bu semestrda boshqa ustozlarning darslari bor — uni o'chirish faqat administratorga ruxsat etilgan.");
  } else {
    const name = sem.name;
    deleteSemester(sem.id);
    addMessage(req, "success", `«${name}» semestri o'chirildi.`);
  }
  return req.session.save(() => res.redirect("/semesters/"));
});

// ---------- Admin Panel (Staff only) ----------

app.get("/admin", (_req, res) => res.redirect("/admin-panel/"));

app.get("/admin-panel", requireStaff, (req, res) => {
  const teachers = db.teachers.map((t) => {
    const u = getUserById(t.user_id);
    return {
      ...t,
      username: u ? u.username : "—",
      has_face: Boolean(t.face),
      group_count: db.groups.filter((g) => g.teacher_id === t.id).length,
    };
  });
  res.render("davomat/admin_panel", {
    teachers,
    total_groups: db.groups.length,
    total_students: db.students.filter((s) => s.is_active).length,
    total_attendance: db.attendances.length,
  });
});

// ---------- Groups & Students ----------

app.get("/groups", requireTeacher, (req, res) => {
  const teacher = req.user.teacher_profile;
  const groups = getScopedGroups(req.user).map((g) => ({
    ...g,
    students: db.students
      .filter((s) => s.group_id === g.id)
      .sort((a, b) => a.full_name.localeCompare(b.full_name)),
  }));
  const freeStudents = db.students
    .filter((s) => s.is_active && s.group_id == null)
    .sort((a, b) => a.full_name.localeCompare(b.full_name));

  const totalStudents = groups.reduce((acc, g) => acc + g.students.length, 0);
  const faceCount = groups.reduce((acc, g) => acc + g.students.filter((s) => Boolean(s.face)).length, 0);

  res.render("davomat/groups", {
    groups,
    free_students: freeStudents,
    teacher,
    total_students: totalStudents,
    face_count: faceCount,
  });
});

app.post("/groups/create", requireTeacher, verifyCsrf, (req, res) => {
  const teacher = req.user.teacher_profile;
  const name = String(req.body.name || "").trim().slice(0, 100);
  if (!name) {
    addMessage(req, "error", "Guruh nomini yozing.");
  } else if (
    db.groups.some((g) => g.teacher_id === teacher.id && g.name.toLowerCase() === name.toLowerCase())
  ) {
    addMessage(req, "error", "Bunday guruh sizda allaqachon bor.");
  } else {
    createGroup({ name, teacherId: teacher.id });
    addMessage(req, "success", `«${name}» guruhi yaratildi.`);
  }
  const dest = req.body.next === "profile" ? `/profile/?date=${localDateStr()}` : "/groups/";
  return req.session.save(() => res.redirect(dest));
});

app.post("/groups/:pk/rename", requireTeacher, verifyCsrf, (req, res) => {
  const teacher = req.user.teacher_profile;
  const group = getGroupById(req.params.pk);
  if (!group || group.teacher_id !== teacher.id) {
    return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "Guruh topilmadi." });
  }
  const name = String(req.body.name || "").trim().slice(0, 100);
  if (!name) {
    addMessage(req, "error", "Guruh nomini yozing.");
  } else if (
    db.groups.some(
      (g) => g.teacher_id === teacher.id && g.id !== group.id && g.name.toLowerCase() === name.toLowerCase()
    )
  ) {
    addMessage(req, "error", "Bunday guruh sizda allaqachon bor.");
  } else {
    renameGroup(group.id, name);
    addMessage(req, "success", "Guruh nomi o'zgartirildi.");
  }
  return req.session.save(() => res.redirect("/groups/"));
});

app.post("/groups/:pk/delete", requireTeacher, verifyCsrf, (req, res) => {
  const teacher = req.user.teacher_profile;
  const group = getGroupById(req.params.pk);
  if (!group || group.teacher_id !== teacher.id) {
    return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "Guruh topilmadi." });
  }
  if (db.lessons.some((l) => l.group_id === group.id && l.finalized_at)) {
    addMessage(req, "error", "Dars tarixi (qotirilgan davomat) bor guruhni o'chirib bo'lmaydi.");
    return req.session.save(() => res.redirect("/groups/"));
  }
  const name = group.name;
  deleteGroupCascade(group.id);
  addMessage(req, "success", `«${name}» guruhi o'chirildi.`);
  return req.session.save(() => res.redirect("/groups/"));
});

app.post("/students/add", requireTeacher, verifyCsrf, (req, res) => {
  const teacher = req.user.teacher_profile;
  const fullName = String(req.body.full_name || "").trim().slice(0, 200);
  const groupId = String(req.body.group_id || "").trim();
  if (!fullName || !/^\d+$/.test(groupId)) {
    addMessage(req, "error", "F.I.SH. va guruhni tanlang.");
    return req.session.save(() => res.redirect("/groups/"));
  }
  const group = getGroupById(groupId);
  if (!group || group.teacher_id !== teacher.id) {
    return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "Guruh topilmadi." });
  }
  const student = createStudent({ fullName, groupId: group.id, createdById: teacher.id });
  addMessage(req, "success", `${student.full_name} qo'shildi. PIN: ${student.pin}`);
  return req.session.save(() => res.redirect(`/enroll/${student.id}/`));
});

app.post("/students/assign", requireTeacher, verifyCsrf, (req, res) => {
  const teacher = req.user.teacher_profile;
  const studentId = String(req.body.student_id || "").trim();
  const groupId = String(req.body.group_id ?? "").trim();
  if (!/^\d+$/.test(studentId)) return res.redirect("/groups/");
  const student = getStudentById(studentId);
  if (!student || !student.is_active) {
    return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "O'quvchi topilmadi." });
  }

  if (student.group_id != null) {
    const curGroup = getGroupById(student.group_id);
    if (curGroup && curGroup.teacher_id !== teacher.id) {
      addMessage(req, "error", "Bu talaba boshqa ustozning guruhida.");
      return req.session.save(() => res.redirect("/groups/"));
    }
  }

  if (groupId === "") {
    updateStudent(student.id, { group_id: null });
  } else if (/^\d+$/.test(groupId)) {
    const target = getGroupById(groupId);
    if (!target || target.teacher_id !== teacher.id) {
      return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "Guruh topilmadi." });
    }
    updateStudent(student.id, { group_id: target.id });
  } else {
    return res.redirect("/groups/");
  }
  addMessage(req, "success", `${student.full_name} saqlandi.`);
  return req.session.save(() => res.redirect("/groups/"));
});

app.post("/students/:pk/edit", requireTeacher, verifyCsrf, (req, res) => {
  const teacher = req.user.teacher_profile;
  const student = getStudentById(req.params.pk);
  const curGroup = student && student.group_id != null ? getGroupById(student.group_id) : null;
  if (!student || !curGroup || curGroup.teacher_id !== teacher.id) {
    return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "O'quvchi topilmadi." });
  }

  const updates = {};
  const fullName = String(req.body.full_name || "").trim().slice(0, 200);
  const groupId = String(req.body.group_id || "").trim();
  if (fullName) updates.full_name = fullName;
  if (/^\d+$/.test(groupId)) {
    const target = getGroupById(groupId);
    if (!target || target.teacher_id !== teacher.id) {
      return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "Guruh topilmadi." });
    }
    updates.group_id = target.id;
  }
  if (req.body.new_pin) {
    const newPin = generatePin();
    updates.pin = newPin;
    addMessage(req, "info", `Yangi PIN: ${newPin}`);
  }
  updateStudent(student.id, updates);
  addMessage(req, "success", "O'quvchi ma'lumoti saqlandi.");
  return req.session.save(() => res.redirect("/groups/"));
});

app.post("/students/:pk/delete", requireTeacher, verifyCsrf, (req, res) => {
  const teacher = req.user.teacher_profile;
  const student = getStudentById(req.params.pk);
  const curGroup = student && student.group_id != null ? getGroupById(student.group_id) : null;
  if (!student || !curGroup || curGroup.teacher_id !== teacher.id) {
    return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "O'quvchi topilmadi." });
  }
  const name = student.full_name;
  deleteStudentCascade(student.id);
  addMessage(req, "success", `${name} o'chirildi.`);
  return req.session.save(() => res.redirect("/groups/"));
});

app.post("/students/:pk/excuse", requireTeacher, verifyCsrf, (req, res) => {
  const teacher = req.user.teacher_profile;
  const student = getStudentById(req.params.pk);
  const curGroup = student && student.group_id != null ? getGroupById(student.group_id) : null;
  if (!student || !student.is_active || !curGroup || curGroup.teacher_id !== teacher.id) {
    return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "O'quvchi topilmadi." });
  }
  const day = parseDateStr(String(req.body.date || "")) || localDateStr();
  if (db.attendances.some((a) => a.student_id === student.id && a.date === day)) {
    addMessage(req, "error", `${student.full_name} shu kuni davomatdan o'tgan.`);
  } else {
    const { created } = toggleSababli({
      studentId: student.id,
      date: day,
      markedByUserId: req.user.id,
    });
    addMessage(
      req,
      created ? "success" : "info",
      created ? `${student.full_name} sababli deb belgilandi.` : `${student.full_name} uchun sababli belgisi olib tashlandi.`
    );
  }
  return req.session.save(() => res.redirect(`/absent/?date=${day}&group=${student.group_id}`));
});

app.post("/students/:pk/attendance-mark", requireTeacher, verifyCsrf, (req, res) => {
  const teacher = req.user.teacher_profile;
  const student = getStudentById(req.params.pk);
  const curGroup = student && student.group_id != null ? getGroupById(student.group_id) : null;
  if (!student || !student.is_active || !curGroup || curGroup.teacher_id !== teacher.id) {
    return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "O'quvchi topilmadi." });
  }
  const day = parseDateStr(String(req.body.date || "")) || localDateStr();
  if (hasAttendanceOnDate(student.id, day)) {
    addMessage(req, "info", `${student.full_name} allaqachon belgilangan.`);
    return req.session.save(() => res.redirect(`/absent/?date=${day}&group=${student.group_id}`));
  }
  // Remove excuse if previously marked excused
  const excIdx = db.sababli.findIndex((x) => x.student_id === student.id && x.date === day);
  if (excIdx >= 0) {
    db.sababli.splice(excIdx, 1);
    saveDb();
  }
  const { created } = getOrCreateAttendance({ studentId: student.id, date: day, lessonId: null });
  addMessage(
    req,
    created ? "success" : "info",
    created ? `${student.full_name} keldi deb belgilandi.` : `${student.full_name} allaqachon belgilangan.`
  );
  return req.session.save(() => res.redirect(`/absent/?date=${day}&group=${student.group_id}`));
});

app.post("/groups/:pk/attendance-mark-all", requireTeacher, verifyCsrf, (req, res) => {
  const teacher = req.user.teacher_profile;
  const group = getGroupById(req.params.pk);
  if (!group || group.teacher_id !== teacher.id) {
    return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "Guruh topilmadi." });
  }
  const day = parseDateStr(String(req.body.date || "")) || localDateStr();
  const count = markGroupAttendanceAll(group.id, day);
  addMessage(
    req,
    count > 0 ? "success" : "info",
    count > 0 ? `${count} nafar o'quvchi keldi deb belgilandi.` : "Barcha o'quvchilar allaqachon belgilangan."
  );
  return req.session.save(() => res.redirect(`/absent/?date=${day}&group=${group.id}`));
});

app.post("/students/:pk/attendance-remove", requireTeacher, verifyCsrf, (req, res) => {
  const teacher = req.user.teacher_profile;
  const student = getStudentById(req.params.pk);
  const curGroup = student && student.group_id != null ? getGroupById(student.group_id) : null;
  if (!student || !student.is_active || !curGroup || curGroup.teacher_id !== teacher.id) {
    return res.status(404).render("errors/error", { status: 404, heading: "Topilmadi", message: "O'quvchi topilmadi." });
  }
  const day = parseDateStr(String(req.body.date || "")) || localDateStr();
  const removed = removeAttendance(student.id, day);
  addMessage(req, removed ? "info" : "error", removed ? `${student.full_name} davomati bekor qilindi.` : "Yozuv topilmadi.");
  return req.session.save(() => res.redirect(`/present/?date=${day}&group=${student.group_id}`));
});

// ---------- JSON API: Student Attendance History ----------

app.get("/api/students/:pk/history", requireStaffOrTeacher, (req, res) => {
  const studentId = Number(req.params.pk);
  const student = getScopedStudents(req.user).find((s) => s.id === studentId);
  if (!student) {
    return res.status(404).json({ ok: false, error: "O'quvchi topilmadi" });
  }
  return res.json({
    ok: true,
    student: { id: student.id, full_name: student.full_name, pin: student.pin },
    history: getStudentAttendanceHistory(student.id, 40),
  });
});

// ---------- Present / Absent / Board / Report ----------

app.get("/present", requireStaffOrTeacher, (req, res) => {
  const day = getDayParam(req);
  const groups = getScopedGroups(req.user);
  const groupId = getSelectedGroupId(req);
  const groupStudents = getGroupStudents(req);
  const studentIds = new Set(groupStudents.map((s) => s.id));

  const came = db.attendances
    .filter((a) => a.date === day && studentIds.has(a.student_id))
    .sort((a, b) => new Date(a.checked_at) - new Date(b.checked_at))
    .map((a) => ({
      ...a,
      checked_time: localTimeStr(a.checked_at),
      student: hydrateStudent(getStudentById(a.student_id)),
      lesson: a.lesson_id ? getLessonById(a.lesson_id) : null,
    }));
  const cameIds = new Set(came.map((a) => a.student_id));
  const excused = db.sababli
    .filter((e) => e.date === day && studentIds.has(e.student_id) && !cameIds.has(e.student_id))
    .map((e) => ({ ...e, student: hydrateStudent(getStudentById(e.student_id)) }))
    .sort((a, b) => a.student.full_name.localeCompare(b.student.full_name));

  res.render("davomat/present", {
    day,
    prev_day: addDays(day, -1),
    next_day: addDays(day, 1),
    is_today: day === localDateStr(),
    groups,
    group_id: groupId,
    group_rows: getGroupRowsForDay(req, day, true),
    lessons: getLessonsForDay(req, day),
    came,
    excused,
  });
});

app.get("/absent", requireStaffOrTeacher, (req, res) => {
  const day = getDayParam(req);
  const groups = getScopedGroups(req.user);
  const groupId = getSelectedGroupId(req);
  const groupStudents = getGroupStudents(req);
  const studentIds = new Set(groupStudents.map((s) => s.id));
  const cameIds = new Set(db.attendances.filter((a) => a.date === day).map((a) => a.student_id));
  const excusedIds = new Set(
    db.sababli.filter((e) => e.date === day && studentIds.has(e.student_id)).map((e) => e.student_id)
  );
  const absent = groupStudents
    .filter((s) => !cameIds.has(s.id))
    .sort((a, b) => a.full_name.localeCompare(b.full_name))
    .map(hydrateStudent);

  res.render("davomat/absent", {
    day,
    prev_day: addDays(day, -1),
    next_day: addDays(day, 1),
    is_today: day === localDateStr(),
    groups,
    group_id: groupId,
    group_rows: getGroupRowsForDay(req, day, false),
    group_total: groupStudents.length,
    lessons: getLessonsForDay(req, day),
    excused_ids: excusedIds,
    excused_count: excusedIds.size,
    absent,
  });
});

app.get("/board", requireStaffOrTeacher, (req, res) => {
  const day = getDayParam(req);
  const groups = getScopedGroups(req.user);
  const groupId = getSelectedGroupId(req);
  const groupStudents = getGroupStudents(req);
  const studentIds = new Set(groupStudents.map((s) => s.id));

  const came = db.attendances
    .filter((a) => a.date === day && studentIds.has(a.student_id))
    .sort((a, b) => new Date(b.checked_at) - new Date(a.checked_at));
  const cameIds = new Set(came.map((a) => a.student_id));
  const excusedIds = new Set(
    db.sababli.filter((e) => e.date === day && studentIds.has(e.student_id)).map((e) => e.student_id)
  );
  const excusedCount = Array.from(excusedIds).filter((id) => !cameIds.has(id)).length;
  const absentCount = groupStudents.filter((s) => !cameIds.has(s.id) && !excusedIds.has(s.id)).length;
  const totalCount = groupStudents.length;
  const attendanceRate = totalCount > 0 ? Math.round((cameIds.size * 100) / totalCount) : 0;

  const trendGroups = groupId ? groups.filter((g) => g.id === groupId) : groups;
  const trendStats = buildTrendStats(trendGroups, groupStudents, day, 7);

  res.render("davomat/board", {
    day,
    prev_day: addDays(day, -1),
    next_day: addDays(day, 1),
    is_today: day === localDateStr(),
    groups,
    group_id: groupId,
    group_rows: getGroupRowsForDay(req, day, false),
    lessons: getLessonsForDay(req, day),
    came_count: cameIds.size,
    excused_count: excusedCount,
    absent_count: absentCount,
    total_count: totalCount,
    attendance_rate: attendanceRate,
    trend_stats: trendStats,
  });
});

app.get("/report", requireStaffOrTeacher, (req, res) => {
  return res.redirect("/board/");
});

// ---------- CSV & PDF exports ----------

function pdfScope(req) {
  const students = getGroupStudents(req);
  let groupName = "Barcha guruhlar";
  const gid = getSelectedGroupId(req);
  if (gid) {
    const g = getScopedGroups(req.user).find((x) => x.id === gid);
    if (g) groupName = g.name;
  }
  const sorted = students
    .map(hydrateStudent)
    .sort((a, b) => {
      const ga = a.group ? a.group.name : "";
      const gb = b.group ? b.group.name : "";
      return ga.localeCompare(gb) || a.full_name.localeCompare(b.full_name);
    });
  return { students: sorted, groupName };
}

app.get("/export-csv", requireStaffOrTeacher, (req, res) => {
  const day = getDayParam(req);
  const { students } = pdfScope(req);
  const studentIds = new Set(students.map((s) => s.id));
  const atts = new Map();
  for (const a of db.attendances.filter((x) => x.date === day && studentIds.has(x.student_id))) {
    if (!atts.has(a.student_id)) atts.set(a.student_id, a);
  }
  const excused = new Set(
    db.sababli.filter((x) => x.date === day && studentIds.has(x.student_id)).map((x) => x.student_id)
  );

  const lines = [
    ["T/r", "F.I.SH.", "Guruh", "PIN", "Sana", "Holati", "O'tgan vaqti"].map(csvCell).join(","),
  ];
  students.forEach((s, idx) => {
    const att = atts.get(s.id);
    const status = att ? "Keldi" : excused.has(s.id) ? "Sababli" : "Kelmagan";
    const time = att ? localTimeStr(att.checked_at) : "";
    lines.push(
      [idx + 1, s.full_name, s.group ? s.group.name : "-", s.pin, formatDateUz(day), status, time]
        .map(csvCell)
        .join(",")
    );
  });

  // UTF-8 BOM so Microsoft Excel displays Uzbek characters cleanly
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="davomat_${day}.csv"`);
  res.send("\uFEFF" + lines.join("\r\n"));
});

app.get("/daily-pdf", requireStaffOrTeacher, (req, res) => {
  const day = getDayParam(req);
  const { students, groupName } = pdfScope(req);
  const showTeachers = !isTeacher(req.user);
  const studentIds = new Set(students.map((s) => s.id));

  const atts = new Map();
  for (const a of db.attendances
    .filter((x) => x.date === day && studentIds.has(x.student_id))
    .sort((x, y) => new Date(x.checked_at) - new Date(y.checked_at))) {
    if (!atts.has(a.student_id)) atts.set(a.student_id, []);
    atts.get(a.student_id).push(a);
  }
  const excused = new Set(
    db.sababli.filter((x) => x.date === day && studentIds.has(x.student_id)).map((x) => x.student_id)
  );

  const headers = ["T/r", "F.I.SH.", "Guruh"];
  if (showTeachers) headers.push("Ustoz");
  headers.push("Dars vaqti", "O'tgan vaqti", "Holati");
  const lastCol = headers.length - 1;

  const rows = [];
  const cellStyles = {};
  let nCame = 0, nExc = 0, nAbs = 0;

  students.forEach((s, i) => {
    const lead = [String(i + 1), s.full_name, s.group ? s.group.name : "-"];
    if (showTeachers) lead.push(s.group && s.group.teacher ? s.group.teacher.full_name : "-");
    const items = atts.get(s.id);
    if (items && items.length) {
      nCame += 1;
      items.forEach((a, idx) => {
        const lesson = a.lesson_id ? getLessonById(a.lesson_id) : null;
        const lessonTime = lesson && lesson.start_time && lesson.end_time ? `${lesson.start_time} - ${lesson.end_time}` : "-";
        rows.push((idx === 0 ? lead : lead.map(() => "")).concat([lessonTime, localTimeStr(a.checked_at), "Keldi"]));
        const rIdx = rows.length;
        cellStyles[`${rIdx},${lastCol}`] = { bg: "#d9f2e0", align: "center" };
        cellStyles[`${rIdx},${lastCol - 1}`] = { align: "center" };
        cellStyles[`${rIdx},${lastCol - 2}`] = { align: "center" };
      });
    } else if (excused.has(s.id)) {
      nExc += 1;
      rows.push(lead.concat(["-", "-", "Sababli"]));
      const rIdx = rows.length;
      cellStyles[`${rIdx},${lastCol}`] = { bg: "#fde7b0", align: "center" };
      cellStyles[`${rIdx},${lastCol - 1}`] = { align: "center" };
      cellStyles[`${rIdx},${lastCol - 2}`] = { align: "center" };
    } else {
      nAbs += 1;
      rows.push(lead.concat(["-", "-", "Kelmagan"]));
      const rIdx = rows.length;
      cellStyles[`${rIdx},${lastCol}`] = { color: "#b42318", align: "center" };
      cellStyles[`${rIdx},${lastCol - 1}`] = { align: "center" };
      cellStyles[`${rIdx},${lastCol - 2}`] = { align: "center" };
    }
  });

  const colWidths = showTeachers
    ? [30, 198, 102, 140, 90, 80, 80]
    : [30, 260, 130, 110, 95, 95];

  sendPdfTable(res, {
    title: `Kunlik davomat ${formatDateUz(day)}`,
    filename: `kunlik_davomat_${day}.pdf`,
    infoLines: [
      `Sana: ${formatDateUz(day)}  |  Guruh: ${groupName}  |  O'quvchilar: ${students.length}`,
      `O'tgan: ${nCame}  |  Sababli: ${nExc}  |  Kelmagan: ${nAbs}`,
    ],
    headers,
    rows,
    colWidths,
    cellStyles,
  });
});

app.get("/weekly-pdf", requireStaffOrTeacher, (req, res) => {
  let day = getDayParam(req);
  if (req.query.week === "prev") day = addDays(day, -6);
  const monday = addDays(day, -weekdayOf(day));
  const week = Array.from({ length: 6 }, (_, i) => addDays(monday, i));
  const weekSet = new Set(week);

  const { students, groupName } = pdfScope(req);
  const studentIds = new Set(students.map((s) => s.id));
  const groupOf = new Map(students.map((s) => [s.id, s.group_id]));

  const came = new Map();
  const cameDays = new Map();
  const held = new Map();
  for (const a of db.attendances
    .filter((x) => weekSet.has(x.date) && studentIds.has(x.student_id))
    .sort((x, y) => new Date(x.checked_at) - new Date(y.checked_at))) {
    const k = `${a.student_id}|${a.date}`;
    if (came.has(k)) continue;
    came.set(k, localTimeStr(a.checked_at));
    if (!cameDays.has(a.student_id)) cameDays.set(a.student_id, new Set());
    cameDays.get(a.student_id).add(a.date);
    const gid = groupOf.get(a.student_id);
    if (!held.has(gid)) held.set(gid, new Set());
    held.get(gid).add(a.date);
  }
  const scopedGroupIds = new Set(getScopedGroups(req.user).map((g) => g.id));
  for (const l of db.lessons) {
    if (weekSet.has(l.date) && scopedGroupIds.has(l.group_id) && l.topic) {
      if (!held.has(l.group_id)) held.set(l.group_id, new Set());
      held.get(l.group_id).add(l.date);
    }
  }
  const excused = new Set(
    db.sababli
      .filter((x) => weekSet.has(x.date) && studentIds.has(x.student_id))
      .map((x) => `${x.student_id}|${x.date}`)
  );

  const headers = ["T/r", "F.I.SH.", "Guruh", ...week.map((d, i) => `${WEEKDAYS_SHORT[i]}\n${formatDayMonth(d)}`), "Jami"];
  const rows = [];
  const cellStyles = {};
  const dayTotals = [0, 0, 0, 0, 0, 0];

  students.forEach((s, idx) => {
    const row = [String(idx + 1), s.full_name, s.group ? s.group.name : "-"];
    const rIdx = idx + 1;
    let count = 0;
    week.forEach((d, i) => {
      const t = came.get(`${s.id}|${d}`);
      if (t) {
        row.push(t);
        count += 1;
        dayTotals[i] += 1;
        cellStyles[`${rIdx},${3 + i}`] = { bg: "#d9f2e0", align: "center" };
      } else if (excused.has(`${s.id}|${d}`)) {
        row.push("Sababli");
        cellStyles[`${rIdx},${3 + i}`] = { bg: "#fde7b0", color: "#8a5200", align: "center" };
      } else {
        row.push("-");
        cellStyles[`${rIdx},${3 + i}`] = { color: "#b42318", align: "center" };
      }
    });
    const combined = new Set([...(held.get(s.group_id) || []), ...(cameDays.get(s.id) || [])]);
    row.push(`${count}/${combined.size}`);
    cellStyles[`${rIdx},9`] = { align: "center" };
    rows.push(row);
  });

  rows.push({
    _footer: true,
    cells: ["", "Kunlik jami o'tganlar", "", ...dayTotals.map(String), ""],
  });
  for (let i = 0; i < 6; i++) {
    cellStyles[`${rows.length},${3 + i}`] = { align: "center" };
  }

  sendPdfTable(res, {
    title: `Haftalik davomat ${formatDateUz(monday)}`,
    filename: `haftalik_davomat_${monday}.pdf`,
    infoLines: [
      `Hafta: ${formatDateUz(week[0])} - ${formatDateUz(week[week.length - 1])}  |  Guruh: ${groupName}  |  O'quvchilar: ${students.length}`,
      `Yashil - davomatdan o'tgan vaqti  |  To'q sariq - sababli  |  - - sababsiz o'tmagan`,
    ],
    headers,
    rows,
    colWidths: [28, 176, 90, 58, 58, 58, 58, 58, 58, 50],
    cellStyles,
  });
});

app.get("/semester-pdf", requireStaffOrTeacher, (req, res) => {
  const day = getDayParam(req);
  const sem = parseInt(String(req.query.sem || "0"), 10) || 0;
  const { start, end, name: semName } = semesterRange(day, sem);
  const { students, groupName } = pdfScope(req);
  const studentIds = new Set(students.map((s) => s.id));
  const groupOf = new Map(students.map((s) => [s.id, s.group_id]));

  const came = new Map();
  const held = new Map();
  for (const a of db.attendances) {
    if (a.date < start || a.date > end || !studentIds.has(a.student_id)) continue;
    if (!came.has(a.student_id)) came.set(a.student_id, new Set());
    came.get(a.student_id).add(a.date);
    const gid = groupOf.get(a.student_id);
    if (!held.has(gid)) held.set(gid, new Set());
    held.get(gid).add(a.date);
  }
  const scopedGroupIds = new Set(getScopedGroups(req.user).map((g) => g.id));
  for (const l of db.lessons) {
    if (l.date >= start && l.date <= end && scopedGroupIds.has(l.group_id) && l.topic) {
      if (!held.has(l.group_id)) held.set(l.group_id, new Set());
      held.get(l.group_id).add(l.date);
    }
  }
  const excused = new Map();
  for (const x of db.sababli) {
    if (x.date < start || x.date > end || !studentIds.has(x.student_id)) continue;
    if (!excused.has(x.student_id)) excused.set(x.student_id, new Set());
    excused.get(x.student_id).add(x.date);
  }

  const headers = ["T/r", "F.I.SH.", "Guruh", "Dars kuni", "O'tgan", "Sababli", "O'tmagan", "Foiz"];
  const rows = [];
  const cellStyles = {};
  let totCame = 0, totExc = 0, totAbs = 0;

  students.forEach((s, idx) => {
    const cd = came.get(s.id) || new Set();
    const hd = held.get(s.group_id) || new Set();
    const totalDays = new Set([...hd, ...cd]).size;
    const nCame = cd.size;
    const nExc = Array.from(excused.get(s.id) || []).filter((d) => !cd.has(d) && hd.has(d)).length;
    const nAbs = Math.max(totalDays - nCame - nExc, 0);
    const pct = totalDays ? Math.round((nCame * 100) / totalDays) : 0;

    rows.push([
      String(idx + 1),
      s.full_name,
      s.group ? s.group.name : "-",
      String(totalDays),
      String(nCame),
      String(nExc),
      String(nAbs),
      `${pct}%`,
    ]);
    const rIdx = idx + 1;
    for (let c = 3; c <= 7; c++) cellStyles[`${rIdx},${c}`] = { align: "center" };
    if (totalDays) {
      const bg = pct >= 80 ? "#d9f2e0" : pct >= 60 ? "#fff4c2" : "#ffd9b3";
      cellStyles[`${rIdx},7`] = { bg, align: "center" };
    }
    if (nAbs) {
      cellStyles[`${rIdx},6`] = { color: "#b42318", align: "center" };
    }
    totCame += nCame;
    totExc += nExc;
    totAbs += nAbs;
  });

  rows.push({
    _footer: true,
    cells: ["", "Jami", "", "", String(totCame), String(totExc), String(totAbs), ""],
  });
  for (let c = 4; c <= 6; c++) cellStyles[`${rows.length},${c}`] = { align: "center" };

  sendPdfTable(res, {
    title: `${semName} davomati ${formatDateUz(start)} - ${formatDateUz(end)}`,
    filename: `semestr_davomat_${start}_${end}.pdf`,
    infoLines: [
      `Davr: ${formatDateUz(start)} - ${formatDateUz(end)}  |  Guruh: ${groupName}  |  O'quvchilar: ${students.length}`,
    ],
    headers,
    rows,
    colWidths: [30, 226, 114, 68, 68, 68, 74, 62],
    cellStyles,
  });
});

// ---------- 404 & Error Handlers ----------

app.use((req, res) => {
  if (req.path.startsWith("/api/") || req.path === "/checkin") {
    return res.status(404).json({ ok: false, error: "Manzil topilmadi" });
  }
  return res.status(404).render("errors/error", {
    status: 404,
    heading: "Sahifa topilmadi",
    message: "So'ralgan sahifa mavjud emas yoki ko'chirilgan.",
  });
});

app.use((err, req, res, _next) => {
  console.error("[SERVER ERROR]", err);
  if (req.path.startsWith("/api/") || req.path === "/checkin") {
    return res.status(500).json({ ok: false, error: "Serverda kutilmagan xatolik yuz berdi." });
  }
  return res.status(500).render("errors/error", {
    status: 500,
    heading: "Server xatosi",
    message: "Kutilmagan xatolik yuz berdi. Birozdan keyin qayta urinib ko'ring.",
  });
});

app.listen(PORT, HOST, () => {
  console.log(`Davomat server listening on http://${HOST}:${PORT}`);
});
