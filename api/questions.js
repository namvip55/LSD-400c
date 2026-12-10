const fs = require("fs");
const path = require("path");
const { redisCmd, verifyToken } = require("./_redis");

let cachedQuestions = null;
let cachedForgettable = null;

function loadQuestions() {
  if (!cachedQuestions) {
    const filePath = path.join(__dirname, "_questions.json");
    cachedQuestions = JSON.parse(fs.readFileSync(filePath, "utf8"));
  }
  return cachedQuestions;
}

function loadForgettable() {
  if (!cachedForgettable) {
    const filePath = path.join(__dirname, "_forgettable.json");
    cachedForgettable = JSON.parse(fs.readFileSync(filePath, "utf8"));
  }
  return cachedForgettable;
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    const authHeader = req.headers.authorization || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const deviceId = String(req.headers["x-device-id"] || "").trim();

    const payload = verifyToken(token);
    if (!payload || !deviceId || payload.deviceId !== deviceId) {
      return res.status(401).json({ ok: false, error: "Chưa xác thực thiết bị." });
    }

    const rawRecord = await redisCmd(["GET", `lsd:key:${payload.keyHash}`]);
    if (!rawRecord) {
      return res.status(401).json({ ok: false, error: "Key không tồn tại hoặc đã bị thu hồi." });
    }

    const record = JSON.parse(rawRecord);
    if (!record.active || record.deviceId !== deviceId) {
      return res.status(403).json({ ok: false, error: "Thiết bị không được phép truy cập." });
    }

    const questions = loadQuestions();
    const forgettableQuestions = loadForgettable();
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ ok: true, questions, forgettableQuestions });
  } catch (err) {
    console.error("questions error:", err);
    return res.status(500).json({ ok: false, error: "Không thể tải danh sách câu hỏi." });
  }
};
