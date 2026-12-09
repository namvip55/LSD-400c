#!/usr/bin/env python3
"""
Công cụ tạo và quản lý key truy cập thủ công ở local cho web Ôn tập Lịch sử Đảng.
- Key gốc (plaintext) chỉ lưu ở local trong `local_keys.txt` (đã thêm vào .gitignore).
- Hash của key được đẩy trực tiếp lên Upstash Redis (cấu hình trong `.env.local`).
- Mỗi key chỉ kích hoạt được trên 1 thiết bị duy nhất.

Cách dùng:
  python gen_key.py                        # Tạo 1 key ngẫu nhiên
  python gen_key.py -n 5 --note "Lớp A"    # Tạo 5 key ngẫu nhiên kèm ghi chú
  python gen_key.py --custom MYKEY1        # Tạo key tùy chỉnh theo ý muốn
  python gen_key.py --reset-device KEY     # Mở khóa thiết bị để người dùng kích hoạt máy mới
  python gen_key.py --revoke KEY           # Thu hồi (xóa) key khỏi Redis
  python gen_key.py --list                 # Xem danh sách key đã tạo ở local
"""

import argparse
import hashlib
import json
import os
import secrets
import urllib.error
import urllib.request
from datetime import datetime, timezone

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ENV_LOCAL_PATH = os.path.join(BASE_DIR, ".env.local")
LOCAL_KEYS_PATH = os.path.join(BASE_DIR, "local_keys.txt")
KEY_SALT = "ontap_lsd_2026_salt_v1"
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # Bỏ O, 0, I, 1 để tránh nhầm lẫn


def load_env_local() -> dict[str, str]:
    env: dict[str, str] = {}
    if os.path.exists(ENV_LOCAL_PATH):
        with open(ENV_LOCAL_PATH, "r", encoding="utf-8") as f:
            for raw in f:
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                v = v.strip().strip('"').strip("'")
                env[k.strip()] = v
    for k in ("KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"):
        if os.environ.get(k):
            env[k] = os.environ[k]
    return env


def get_redis_creds() -> tuple[str, str]:
    env = load_env_local()
    url = (env.get("KV_REST_API_URL") or env.get("UPSTASH_REDIS_REST_URL") or "").rstrip("/")
    token = env.get("KV_REST_API_TOKEN") or env.get("UPSTASH_REDIS_REST_TOKEN") or ""
    if not url or not token:
        raise RuntimeError(
            "Thiếu KV_REST_API_URL hoặc KV_REST_API_TOKEN trong file .env.local.\n"
            "Hãy mở Vercel -> Settings -> Environment Variables, copy 2 giá trị đó dán vào .env.local."
        )
    return url, token


def redis_cmd(args: list) -> object:
    url, token = get_redis_creds()
    req = urllib.request.Request(
        url,
        data=json.dumps(args).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            if "error" in data and data["error"]:
                raise RuntimeError(data["error"])
            return data.get("result")
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="ignore")
        raise RuntimeError(f"Redis HTTP {e.code}: {body}") from e


def normalize_key(key: str) -> str:
    return key.strip().upper()


def hash_key(key: str) -> str:
    payload = f"{KEY_SALT}:{normalize_key(key)}".encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def generate_random_key() -> str:
    parts = ["".join(secrets.choice(ALPHABET) for _ in range(4)) for _ in range(3)]
    return f"LSD-{'-'.join(parts)}"


def append_local_log(key: str, note: str) -> None:
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    note_str = f" | note: {note}" if note else ""
    line = f"{normalize_key(key)} | created: {ts}{note_str}\n"
    with open(LOCAL_KEYS_PATH, "a", encoding="utf-8") as f:
        f.write(line)


def create_key_in_redis(key: str) -> bool:
    h = hash_key(key)
    redis_key = f"lsd:key:{h}"
    existing = redis_cmd(["GET", redis_key])
    if existing:
        return False
    record = {
        "active": True,
        "deviceId": None,
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }
    redis_cmd(["SET", redis_key, json.dumps(record)])
    return True


def revoke_key(key: str) -> None:
    norm = normalize_key(key)
    h = hash_key(norm)
    deleted = redis_cmd(["DEL", f"lsd:key:{h}"])
    if not deleted:
        print(f"[!] Không tìm thấy key '{norm}' trên Redis.")
        return

    if os.path.exists(LOCAL_KEYS_PATH):
        with open(LOCAL_KEYS_PATH, "r", encoding="utf-8") as f:
            lines = f.readlines()
        new_lines = []
        for line in lines:
            if line.startswith(f"{norm} |") and "[REVOKED]" not in line:
                new_lines.append(line.rstrip("\n") + " | [REVOKED]\n")
            else:
                new_lines.append(line)
        with open(LOCAL_KEYS_PATH, "w", encoding="utf-8") as f:
            f.writelines(new_lines)

    print(f"[OK] Đã thu hồi key trên Redis: {norm}")


def reset_device(key: str) -> None:
    norm = normalize_key(key)
    h = hash_key(norm)
    redis_key = f"lsd:key:{h}"
    raw = redis_cmd(["GET", redis_key])
    if not raw:
        print(f"[!] Không tìm thấy key '{norm}' trên Redis.")
        return
    record = json.loads(raw)
    record["deviceId"] = None
    record.pop("activatedAt", None)
    redis_cmd(["SET", redis_key, json.dumps(record)])
    print(f"[OK] Đã xóa khóa thiết bị cho key {norm}. Người dùng có thể kích hoạt lại trên thiết bị mới.")


def list_keys() -> None:
    if not os.path.exists(LOCAL_KEYS_PATH):
        print("(Chưa có file local_keys.txt)")
        return
    print("Danh sách key đã lưu ở local (local_keys.txt):")
    with open(LOCAL_KEYS_PATH, "r", encoding="utf-8") as f:
        for line in f:
            print(" ", line.rstrip("\n"))


def main() -> None:
    parser = argparse.ArgumentParser(description="Tạo & quản lý key truy cập trên Upstash Redis")
    parser.add_argument("-n", "--count", type=int, default=1, help="Số lượng key cần tạo (mặc định: 1)")
    parser.add_argument("--custom", type=str, help="Tạo một key tùy chỉnh thay vì ngẫu nhiên")
    parser.add_argument("--note", type=str, default="", help="Ghi chú cho key (lưu trong local_keys.txt)")
    parser.add_argument("--revoke", type=str, help="Thu hồi (xóa) một key khỏi Redis")
    parser.add_argument("--reset-device", type=str, help="Reset thiết bị đã gắn để kích hoạt trên máy mới")
    parser.add_argument("--list", action="store_true", help="Xem danh sách key ở local")
    args = parser.parse_args()

    if args.list:
        list_keys()
        return

    try:
        if args.revoke:
            revoke_key(args.revoke)
            return

        if args.reset_device:
            reset_device(args.reset_device)
            return

        created = []
        if args.custom:
            key = normalize_key(args.custom)
            if len(key) < 4:
                print("[!] Key tùy chỉnh cần dài ít nhất 4 ký tự.")
                return
            if not create_key_in_redis(key):
                print(f"[!] Key '{key}' đã tồn tại trên Redis.")
                return
            append_local_log(key, args.note)
            created.append(key)
        else:
            count = max(1, args.count)
            for _ in range(count):
                key = generate_random_key()
                while not create_key_in_redis(key):
                    key = generate_random_key()
                append_local_log(key, args.note)
                created.append(key)

        print(f"[OK] Đã tạo {len(created)} key mới (đã lưu vào local_keys.txt & đẩy lên Upstash Redis):")
        for k in created:
            print(f"  -> {k}")
    except RuntimeError as e:
        print(f"[LỖI] {e}")


if __name__ == "__main__":
    main()
