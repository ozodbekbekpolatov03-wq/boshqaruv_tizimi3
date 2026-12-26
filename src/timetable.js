import { timeToMinutes, WEEKDAY_MAP } from "./store.js";

export const PARA_SLOTS = [
  [1, "08:30", "09:50"],
  [2, "10:00", "11:20"],
  [3, "11:30", "12:50"],
  [4, "13:30", "14:50"],
  [5, "15:00", "16:20"],
  [6, "16:30", "17:50"],
  [7, "18:00", "19:20"],
  [8, "19:30", "20:50"],
];

const DAYS = [
  [0, "Du"],
  [1, "Se"],
  [2, "Ch"],
  [3, "Pa"],
  [4, "Ju"],
  [5, "Sh"],
];

const TUR_PREFIX = { maruza: "M", amaliy: "A", lab: "L" };
const GROUP_COLORS = 8;

// Standard CRC32 matching Python's zlib.crc32
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(str) {
  const buf = Buffer.from(str, "utf8");
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function groupCls(name) {
  return `tt-g${crc32(name.toLowerCase()) % GROUP_COLORS}`;
}

function slotOf(s) {
  let best = null;
  let bestDiff = null;
  for (const [num, start, end] of PARA_SLOTS) {
    if (s.start_time < end && s.end_time > start) {
      const diff = Math.abs(timeToMinutes(s.start_time) - timeToMinutes(start));
      if (best === null || diff < bestDiff) {
        best = num;
        bestDiff = diff;
      }
    }
  }
  return best;
}

export function buildTimetable(scheduleList) {
  const merged = new Map();
  const others = [];

  for (const s of scheduleList) {
    const slot = slotOf(s);
    if (slot === null || s.weekday > 5) {
      others.push({
        ...s,
        weekday_display: s.weekday_display || WEEKDAY_MAP[s.weekday] || "",
      });
      continue;
    }
    const subject = (s.subject || "").trim();
    const room = (s.room || "").trim();
    const key = JSON.stringify([s.weekday, slot, subject, room, s.tur]);
    if (!merged.has(key)) {
      merged.set(key, {
        weekday: s.weekday,
        slot,
        groups: new Set(),
        subject,
        room,
        tur: s.tur,
      });
    }
    if (s.group && s.group.name) {
      merged.get(key).groups.add(s.group.name);
    }
  }

  const cells = new Map();
  for (const item of merged.values()) {
    const name = item.subject || "Dars";
    const groups = Array.from(item.groups).sort();
    const bands = Array.from(new Set(groups.map(groupCls)));
    const prefix = TUR_PREFIX[item.tur] || "";
    const title = prefix ? `(${prefix}) ${name}` : name;
    const cellKey = `${item.weekday}|${item.slot}`;
    if (!cells.has(cellKey)) cells.set(cellKey, []);
    cells.get(cellKey).push({
      title,
      room: item.room,
      groups: groups.join("/"),
      bands,
      multi: bands.length > 1,
    });
  }

  return {
    slots: PARA_SLOTS.map(([num, a, b]) => ({ num, time: `${a} - ${b}` })),
    rows: DAYS.map(([wd, label]) => ({
      day: label,
      cells: PARA_SLOTS.map(([n]) => cells.get(`${wd}|${n}`) || []),
    })),
    others,
    has_items: merged.size > 0,
    institution: process.env.INSTITUTION_NAME || "",
  };
}
