// Davomat kioski: yuz tanish va PIN bilan kirish
(async () => {
const MODEL_URL = "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.12/model/";
const cfg = document.getElementById("cfg").dataset;
const PROFILE_URL = cfg.profileUrl;
const CHECKIN_URL = cfg.checkinUrl;
const video = document.getElementById("video");
const msg = document.getElementById("msg");
const csrf = document.querySelector("[name=csrfmiddlewaretoken]").value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let busy = false;

const clock = document.getElementById("clock");
const dateEl = document.getElementById("kiosk-date");
const tick = () => {
  const now = new Date();
  clock.textContent = now.toLocaleTimeString("uz-UZ", { timeZone: "Asia/Tashkent", hour: "2-digit", minute: "2-digit" });
  if (dateEl) {
    dateEl.textContent = now.toLocaleDateString("uz-UZ", { timeZone: "Asia/Tashkent", day: "2-digit", month: "2-digit", year: "numeric" });
  }
};
tick(); setInterval(tick, 1000);

function esc(t) { const d = document.createElement("div"); d.textContent = t == null ? "" : t; return d.innerHTML; }
function show(kind, html) { video.className = kind || ""; msg.innerHTML = html; }
const idle = () => show("", `<div class="sub">Kameraga qarang...</div>`);

function showResult(data) {
  if (!data.ok) {
    show("err", `<div class="name">${esc(data.error || "Xato")}</div>` +
      (data.debug ? `<div class="sub">${esc(data.debug)}</div>` : ""));
    return;
  }
  if (data.teacher) {
    show("ok", `<div class="name">Xush kelibsiz, ${esc(data.name)}!</div><div class="sub">Profil ochilmoqda...</div>`);
    if (video.srcObject) video.srcObject.getTracks().forEach((t) => t.stop());
    window.location.href = data.redirect || PROFILE_URL;
    return;
  }
  const lesson = data.lesson_start ? `${esc(data.lesson_start)}–${esc(data.lesson_end)}` : "";
  show("ok",
    `<div class="name">${esc(data.name)}</div>
     <div class="sub">${data.already ? "Davomat avval belgilangan" : "Davomat belgilandi"} · ${esc(data.time)}${lesson ? " · dars " + lesson : ""}</div>
     <span class="tag ok">Keldi</span>`);
}

async function send(payload) {
  const res = await fetch(CHECKIN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRFToken": csrf },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch (e) {
    console.error("Server javobi:", res.status, text.slice(0, 500));
    return { ok: false, error: "Server xatosi (" + res.status + ")",
             debug: "Server jurnallariga qarang" };
  }
}

// PIN (yuz modeliga bog'liq emas)
const pinInput = document.getElementById("pin");
async function submitPin() {
  const pin = pinInput.value.trim();
  if (!pin || busy) return;
  pinInput.value = "";
  busy = true;
  try { showResult(await send({ pin })); } catch (e) { show("err", `<div class="name">Tarmoq xatosi</div>`); }
  await sleep(4000);
  idle();
  busy = false;
}
document.getElementById("pinBtn").addEventListener("click", submitPin);
pinInput.addEventListener("keydown", (e) => { if (e.key === "Enter") submitPin(); });

// yuz
try {
  await faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL);
  await faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL);
  await faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL);
  video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" } });
} catch (e) {
  show("err", `<div class="name">Kamera ishlamadi</div><div class="sub">${esc(e.message)}. PIN bilan kiring.</div>`);
  return;
}
try { await video.play(); } catch (e) {}
for (let i = 0; i < 50 && !(video.videoWidth > 0 && video.readyState >= 2); i++) await sleep(100);
idle();

let misses = 0;
while (true) {
  if (!busy && document.activeElement !== pinInput) {
    try {
      const det = await faceapi
        .detectSingleFace(video, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 }))
        .withFaceLandmarks()
        .withFaceDescriptor();
      if (!det) {
        misses++;
        if (misses === 3) show("", `<div class="sub">Yuz topilmadi. Kameraga to'g'ri qarang, yuzingiz yorug' bo'lsin.</div>`);
      }
      if (det) {
        misses = 0;
        busy = true;
        show("", `<div class="sub">Yuz topildi, tekshirilmoqda...</div>`);
        let data;
        try {
          data = await send({ descriptor: Array.from(det.descriptor) });
        } catch (e) {
          console.error(e);
          data = { ok: false, error: "Tarmoq xatosi", debug: String(e.message || e) };
        }
        showResult(data);
        await sleep(data.ok ? 4000 : 2500);
        idle();
        busy = false;
      }
    } catch (e) {
      console.error("Yuzni aniqlashda xato:", e);
      show("err", `<div class="name">Yuzni aniqlashda xato</div><div class="sub">${esc(e.message || e)}</div>`);
      busy = false;
      await sleep(2000);
    }
  }
  await sleep(900);
}
})();
