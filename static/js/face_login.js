// Ustoz: yuz orqali kirish
(async () => {
// Agar modellarni o'z serveringizda saqlasangiz, shu manzilni o'zgartiring
const MODEL_URL = "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.12/model/";
const video = document.getElementById("video");
const statusEl = document.getElementById("status");
const csrf = document.querySelector("[name=csrfmiddlewaretoken]").value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  await faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL);
  await faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL);
  await faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL);
  video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" } });
} catch (e) {
  statusEl.textContent = "Kamera yoki modellarni yuklab bo'lmadi: " + e.message;
  return;
}
statusEl.textContent = "Kameraga qarang...";

while (true) {
  try {
    const det = await faceapi
      .detectSingleFace(video, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.6 }))
      .withFaceLandmarks()
      .withFaceDescriptor();

    if (det) {
      const res = await fetch(CHECKIN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRFToken": csrf },
        body: JSON.stringify({ descriptor: Array.from(det.descriptor), teacher_only: true }),
      });
      const data = await res.json();

      if (data.ok && data.teacher) {
        statusEl.style.color = "#12805c";
        statusEl.textContent = "Xush kelibsiz, " + data.name + "!";
        video.srcObject.getTracks().forEach((t) => t.stop());
        window.location.href = data.redirect;
        return;
      }
      if (data.ok) {
        // o'quvchi tanildi: davomati belgilandi, lekin bu sahifa ustozlar uchun
        statusEl.style.color = "#b45309";
        statusEl.textContent =
          data.name + ": davomat belgilandi. Bu sahifa ustozlar uchun.";
        await sleep(4000);
      } else {
        statusEl.style.color = "";
        statusEl.textContent = data.error || "Tanilmadi";
      }
    } else {
      statusEl.textContent = "Yuz topilmadi, kameraga qarang...";
    }
  } catch (e) {
    statusEl.textContent = "Xato: " + e.message;
  }
  await sleep(1000);
}
})();
