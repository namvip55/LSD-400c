const { redisCmd, hashKey, signToken, verifyToken } = require("./_redis");

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const deviceId = String(body.deviceId || "").trim();

    if (!deviceId || deviceId.length < 8) {
      return res.status(400).json({ ok: false, error: "Thiếu mã định danh thiết bị." });
    }

    // Mode 1: Verify existing session token
    if (body.token) {
      const payload = verifyToken(body.token);
      if (!payload || payload.deviceId !== deviceId || !payload.keyHash) {
        return res.status(401).json({ ok: false, error: "Phiên đăng nhập không hợp lệ." });
      }
      const rawRecord = await redisCmd(["GET", `lsd:key:${payload.keyHash}`]);
      if (!rawRecord) {
        return res.status(401).json({ ok: false, error: "Key đã bị thu hồi." });
      }
      const record = JSON.parse(rawRecord);
      if (!record.active || record.deviceId !== deviceId) {
        return res.status(403).json({ ok: false, error: "Key không khớp với thiết bị này." });
      }
      return res.status(200).json({ ok: true, token: body.token });
    }

    // Mode 2: Activate / login with access key
    const rawKey = String(body.key || "").trim();
    if (!rawKey) {
      return res.status(400).json({ ok: false, error: "Vui lòng nhập key." });
    }

    const keyHash = hashKey(rawKey);
    const redisKey = `lsd:key:${keyHash}`;
    const rawRecord = await redisCmd(["GET", redisKey]);

    if (!rawRecord) {
      return res.status(401).json({ ok: false, error: "Key không hợp lệ hoặc đã bị thu hồi." });
    }

    const record = JSON.parse(rawRecord);
    if (!record.active) {
      return res.status(403).json({ ok: false, error: "Key đã bị vô hiệu hóa." });
    }

    if (record.deviceId && record.deviceId !== deviceId) {
      return res.status(403).json({
        ok: false,
        error: "Key này đã được kích hoạt trên thiết bị khác.",
      });
    }

    if (!record.deviceId) {
      // Atomic claim: try to acquire a short-lived lock so two devices can't claim simultaneously
      const lockKey = `lsd:lock:${keyHash}`;
      const locked = await redisCmd(["SET", lockKey, deviceId, "NX", "EX", 10]);
      if (!locked) {
        return res.status(409).json({
          ok: false,
          error: "Key đang được kích hoạt ở nơi khác, vui lòng thử lại.",
        });
      }
      try {
        const freshRaw = await redisCmd(["GET", redisKey]);
        const fresh = freshRaw ? JSON.parse(freshRaw) : null;
        if (!fresh || (fresh.deviceId && fresh.deviceId !== deviceId)) {
          return res.status(403).json({
            ok: false,
            error: "Key này đã được kích hoạt trên thiết bị khác.",
          });
        }
        fresh.deviceId = deviceId;
        fresh.activatedAt = new Date().toISOString();
        await redisCmd(["SET", redisKey, JSON.stringify(fresh)]);
      } finally {
        await redisCmd(["DEL", lockKey]).catch(() => {});
      }
    }

    const token = signToken({ keyHash, deviceId });
    return res.status(200).json({ ok: true, token });
  } catch (err) {
    console.error("verify-key error:", err);
    return res.status(500).json({ ok: false, error: "Lỗi máy chủ khi xác thực key." });
  }
};
