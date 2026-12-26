// Ustoz: yuz orqali kirish
(async () => {
  const MODEL_URL = "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.12/model/";
  const cfg = document.getElementById("cfg").dataset;
  const CHECKIN_URL = cfg.checkinUrl;
  const video = document.getElementById("video");
  const statusEl = document.getElementById("status");
  const csrf = document.querySelector("[name=csrfmiddlewaretoken]").value;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function setStatus(text, kind) {
    statusEl.textContent = text;
    statusEl.className = "cam-status" + (kind === "ok" ? " txt-ok" : kind === "err" ? " txt-danger" : kind === "warn" ? " txt-warn" : "");
    video.className = "cam-video" + (kind === "ok" ? " ok" : kind === "err" ? " err" : "");
  }

  try {
    await faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL);
    await faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL);
    await faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL);
    video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" } });
    try { await video.play(); } catch (e) {}
    for (let i = 0; i < 50 && !(video.videoWidth > 0 && video.readyState >= 2); i++) await sleep(100);
  } catch (e) {
    setStatus("Kamera yoki modellarni yuklab bo'lmadi: " + e.message, "err");
    return;
  }

  setStatus("Kameraga qarang...", "");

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
          setStatus("Xush kelibsiz, " + data.name + "!", "ok");
          if (video.srcObject) video.srcObject.getTracks().forEach((t) => t.stop());
          window.location.href = data.redirect;
          return;
        }
        setStatus(data.error || "Ustoz yuzi tanilmadi", "err");
        await sleep(1600);
      } else {
        setStatus("Yuz topilmadi, kameraga qarang...", "");
      }
    } catch (e) {
      setStatus("Xato: " + e.message, "err");
      await sleep(1600);
    }
    await sleep(950);
  }
})();
