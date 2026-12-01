# OTA (cập nhật firmware qua BLE) + backup/rollback.
#
# File LÕI: không được cập nhật qua OTA (chỉ nạp qua USB). Nếu sửa file này
# hoặc main.py thì phải nạp lại bằng Thonny/mpremote (nạp cả hai cùng lúc).
#
# Giao thức (ghi vào OTA characteristic, board trả lời bằng notify):
#   request : [op][payload...]
#   response: [op][status][payload...]   status 0 = OK, 1 = lỗi (payload = text)
#
#   0x01 BEGIN   payload = JSON {"version": "...", "build": 12, "files": [...]}
#   0x02 FILE    payload = JSON {"name": "app.py", "size": 123, "crc": 456}
#   0x03 DATA    payload = u32 LE offset + bytes  -> trả về u32 offset kế tiếp
#   0x04 END     kết thúc file hiện tại, kiểm tra size + CRC32
#   0x05 COMMIT  backup bản cũ, thay file mới, khởi động lại để chạy thử
#   0x06 ABORT   huỷ phiên đang nạp
#   0x07 INFO    payload = JSON ["app.py", ...] (tuỳ chọn)
#                -> JSON trạng thái (version, build, state, last_error, crcs)
#
# Xác nhận bản chạy thử (trial): khi nhận INFO lúc đang trial, đã chạy >= 5s
# và vòng lặp app vẫn gọi tick() đều (BLE + app đều sống) -> confirm, reply
# INFO đó đã báo state "ok". Dự phòng: chạy liên tục 10 phút không crash cũng
# confirm (điện thoại không quay lại thì lần mất điện sau không bị rollback).
#
# Commit có journal (state "committing") để mất điện giữa chừng vẫn khôi
# phục được: boot_check() làm nốt commit hoặc hoàn tác. Rollback có journal
# "rolling_back" và chỉ xoá các file MỚI (new_files), không bao giờ xoá file
# đã khôi phục.

import os
import time
import ujson
import struct
import machine

try:
    from ubinascii import crc32 as _crc32
except ImportError:
    _crc32 = None

OP_BEGIN = 0x01
OP_FILE = 0x02
OP_DATA = 0x03
OP_END = 0x04
OP_COMMIT = 0x05
OP_ABORT = 0x06
OP_INFO = 0x07

STATUS_OK = 0
STATUS_ERR = 1

STATE_FILE = "/ota_state.json"
STATE_TMP_FILE = "/ota_state.json.tmp"
ERROR_FILE = "/ota_last_error.txt"
CRASH_FILE = "/crash_count.txt"  # main.py đếm số lần app crash liên tiếp
STAGING_DIR = "/ota_new"
BACKUP_DIR = "/ota_bak"

# File lõi không cho ghi đè qua OTA
PROTECTED_FILES = ("main.py", "ota.py", "boot.py")
# Chỉ cho ghi code .py (không cho ghi state/data: *.json, *.txt, ...)
ALLOWED_EXTENSIONS = (".py",)
ALLOWED_NAME_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-."
MAX_SESSION_FILES = 16

# Số lần khởi động thử tối đa trước khi rollback
MAX_TRIAL_BOOTS = 2
# INFO chỉ confirm khi board đã chạy ít nhất bấy nhiêu ms
CONFIRM_ON_INFO_MIN_UPTIME_MS = 5_000
# ... và vòng lặp app đã gọi tick() ít nhất bấy nhiêu lần, lần gần nhất
# cách đây không quá CONFIRM_TICK_FRESH_MS (chứng minh app loop còn chạy)
CONFIRM_MIN_TICKS = 10
CONFIRM_TICK_FRESH_MS = 2_000
# Dự phòng: chạy liên tục bấy nhiêu ms không crash -> confirm
CONFIRM_FALLBACK_MS = 10 * 60 * 1000
# App chạy ổn bấy nhiêu ms -> xoá bộ đếm crash của main.py
CRASH_COUNTER_CLEAR_MS = 60_000
# Phiên OTA không nhận gói nào trong bấy nhiêu ms -> huỷ
SESSION_IDLE_TIMEOUT_MS = 60_000
WDT_TIMEOUT_MS = 8_000
RESET_DELAY_MS = 500

# Giữ tên cũ cho code tham chiếu (không còn dùng để confirm)
CONFIRM_AFTER_MS = CONFIRM_ON_INFO_MIN_UPTIME_MS


# ---------- CRC32 ----------

_crc_table = None


def _crc32_soft(data, crc=0):
    global _crc_table

    if _crc_table is None:
        _crc_table = []
        for i in range(256):
            c = i
            for _ in range(8):
                c = (c >> 1) ^ 0xEDB88320 if c & 1 else c >> 1
            _crc_table.append(c)

    crc ^= 0xFFFFFFFF
    for b in data:
        crc = _crc_table[(crc ^ b) & 0xFF] ^ (crc >> 8)
    return crc ^ 0xFFFFFFFF


def crc32(data, crc=0):
    if _crc32 is not None:
        return _crc32(data, crc) & 0xFFFFFFFF
    return _crc32_soft(data, crc)


# ---------- FS helpers ----------

def _exists(path):
    try:
        os.stat(path)
        return True
    except OSError:
        return False


def _remove(path):
    try:
        os.remove(path)
    except OSError:
        pass


def _ensure_dir(path):
    if not _exists(path):
        os.mkdir(path)


def _clear_dir(path):
    if not _exists(path):
        return
    for name in os.listdir(path):
        _remove(path + "/" + name)


def _replace(src, dst):
    """Đổi tên src -> dst, ghi đè dst nếu có (littlefs rename đã ghi đè được,
    FAT thì không -> xoá dst rồi thử lại)."""
    try:
        os.rename(src, dst)
    except OSError:
        _remove(dst)
        os.rename(src, dst)


def _read_json(path):
    try:
        with open(path) as f:
            value = ujson.load(f)
        return value if isinstance(value, dict) else None
    except Exception:
        return None


def _load_state():
    state = _read_json(STATE_FILE)
    if state is None:
        # Mất điện giữa lúc ghi state: file tạm (nếu parse được) là bản đầy đủ
        state = _read_json(STATE_TMP_FILE)
    if state is None:
        return {"state": "ok", "version": "usb"}
    return state


def _save_state(state):
    # Ghi file tạm rồi rename: không bao giờ để STATE_FILE bị cắt dở
    with open(STATE_TMP_FILE, "w") as f:
        ujson.dump(state, f)
    _replace(STATE_TMP_FILE, STATE_FILE)


def _valid_name(name):
    if not isinstance(name, str) or not name or len(name) > 32:
        return False
    if name in PROTECTED_FILES or name.startswith("."):
        return False
    for ch in name:
        if ch not in ALLOWED_NAME_CHARS:
            return False
    for ext in ALLOWED_EXTENSIONS:
        if name.endswith(ext) and len(name) > len(ext):
            return True
    return False


def log_error(err):
    try:
        import sys
        import io

        buf = io.StringIO()
        sys.print_exception(err, buf)
        text = buf.getvalue()
    except Exception:
        text = repr(err)

    print("App error:", text)

    try:
        with open(ERROR_FILE, "w") as f:
            f.write(text[-1000:])
    except Exception:
        pass


def _read_last_error():
    try:
        with open(ERROR_FILE) as f:
            return f.read()
    except Exception:
        return None


# ---------- Boot / rollback ----------

_wdt = None
_boot_ms = time.ticks_ms()
_reset_at = None
# Cache cờ trial: None = chưa đọc file. Sau confirm/rollback không đọc lại
# state file mỗi 100 ms nữa.
_trial = None
_confirm_allowed = True
_tick_count = 0
_last_tick_ms = None
_crash_counter_cleared = False
_ble_ready = False


def _uptime_ms():
    return time.ticks_diff(time.ticks_ms(), _boot_ms)


def _files_of(state):
    files = state.get("files") or []
    out = []
    for name in files:
        if _valid_name(name) and name not in out:
            out.append(name)
    return out


def _apply_commit(journal):
    """Làm (tiếp) bước commit. Idempotent: chạy lại sau mất điện ở bất kỳ
    bước nào đều cho cùng kết quả. Raise nếu không thể hoàn tất."""

    new_files = journal.get("new_files") or []
    for name in _files_of(journal):
        live = "/" + name
        staged = STAGING_DIR + "/" + name
        bak = BACKUP_DIR + "/" + name
        if _exists(staged):
            if name not in new_files and _exists(live) and not _exists(bak):
                os.rename(live, bak)                 # (a) cũ -> backup
            _replace(staged, live)                   # (b) mới -> live
        elif not _exists(live) or (name not in new_files and not _exists(bak)):
            # Bản mới đã mất (staging bị xoá) mà chưa vào live -> không làm nốt được
            raise OSError("Staged file missing: " + name)


def _restore(journal):
    """Khôi phục bản cũ theo journal. Idempotent, chỉ xoá file MỚI. Trả về
    danh sách lỗi (không raise) để vẫn ghi được state cuối."""

    errors = []
    new_files = journal.get("new_files") or []
    for name in _files_of(journal):
        live = "/" + name
        bak = BACKUP_DIR + "/" + name
        try:
            if _exists(bak):
                _replace(bak, live)
            elif name in new_files:
                _remove(live)
            # File cũ không có backup: live vẫn là bản cũ (chưa bị đổi
            # hoặc đã khôi phục ở lần chạy trước) -> giữ nguyên, KHÔNG xoá.
        except Exception as err:
            errors.append("{}: {}".format(name, err))
    try:
        _clear_dir(STAGING_DIR)
    except Exception:
        pass
    return errors


def _finish_rollback(journal, reason):
    global _trial

    errors = _restore(journal)
    if errors:
        reason = "{} (restore errors: {})".format(reason, "; ".join(errors))[:200]
    state = {
        "state": "rolled_back",
        "version": journal.get("prev_version", "unknown"),
        "failed_version": journal.get("version"),
        "reason": reason,
    }
    if journal.get("prev_build") is not None:
        state["build"] = journal.get("prev_build")
    if journal.get("build") is not None:
        state["failed_build"] = journal.get("build")
    _save_state(state)
    _trial = False


def boot_check():
    """Gọi từ main.py trước khi import app.

    - "committing": mất điện giữa commit -> làm nốt (hoặc hoàn tác nếu không được).
    - "rolling_back": mất điện giữa rollback -> làm nốt.
    - "trial": đếm số lần boot, quá MAX_TRIAL_BOOTS -> rollback.
    """

    global _wdt, _trial

    state = _load_state()
    st = state.get("state")

    if st == "rolling_back":
        print("OTA: finishing interrupted rollback")
        _finish_rollback(state, state.get("reason") or "Rollback interrupted")
        return

    if st == "committing":
        print("OTA: finishing interrupted commit")
        try:
            _apply_commit(state)
            state["state"] = "trial"
            state["boots"] = 0
            _save_state(state)
            st = "trial"
        except Exception as err:
            print("OTA: cannot finish commit:", err)
            state["state"] = "rolling_back"
            state["reason"] = "Commit interrupted"
            _save_state(state)
            _finish_rollback(state, "Commit interrupted")
            return

    if st != "trial":
        _trial = False
        return

    state["boots"] = state.get("boots", 0) + 1
    _save_state(state)

    if state["boots"] > MAX_TRIAL_BOOTS:
        print("OTA: trial failed, rolling back")
        rollback("Trial boot failed", reset=False)
        return

    _trial = True
    # App treo khi chạy thử -> watchdog reset -> boots tăng -> rollback
    _wdt = machine.WDT(timeout=WDT_TIMEOUT_MS)
    print("OTA: trial boot", state["boots"], "version", state.get("version"))


def is_trial():
    global _trial

    if _trial is None:
        _trial = _load_state().get("state") == "trial"
    return _trial


def confirm():
    global _trial

    state = _load_state()
    if state.get("state") != "trial":
        _trial = False
        return False
    state["state"] = "ok"
    state.pop("boots", None)
    _save_state(state)
    _trial = False
    _remove(ERROR_FILE)
    print("OTA: version confirmed", state.get("version"))
    return True


def disable_confirm():
    """Safe mode: không bao giờ xác nhận bản đang chạy thử."""
    global _confirm_allowed
    _confirm_allowed = False


def rollback(reason, reset=True):
    """Khôi phục các file từ backup (rồi khởi động lại nếu reset=True).
    Trả về False nếu không có gì để rollback."""

    state = _load_state()
    files = _files_of(state)

    if state.get("state") not in ("trial", "committing", "rolling_back") or not files:
        return False

    state["state"] = "rolling_back"
    state["reason"] = reason
    try:
        _save_state(state)
    except Exception as err:
        print("OTA: cannot write rollback journal:", err)
    _finish_rollback(state, reason)

    if reset:
        machine.reset()
    return True


def on_crash(err):
    """App crash: đang chạy thử thì rollback, không thì trả về để main.py vào safe mode."""

    log_error(err)

    try:
        if is_trial():
            rollback("Crash: " + repr(err)[:80])
    except Exception as rb_err:
        print("OTA: rollback failed:", rb_err)


def feed():
    if _wdt is not None:
        _wdt.feed()


def _clear_crash_counter():
    global _crash_counter_cleared
    _crash_counter_cleared = True
    _remove(CRASH_FILE)


def note_ble_ready():
    """ble_server gọi sau khi BLE advertise được: điều kiện cho confirm dự phòng."""
    global _ble_ready
    _ble_ready = True


def _app_loop_alive():
    return (
        _tick_count >= CONFIRM_MIN_TICKS
        and _last_tick_ms is not None
        and time.ticks_diff(time.ticks_ms(), _last_tick_ms) <= CONFIRM_TICK_FRESH_MS
    )


def tick(allow_confirm=True):
    """Gọi đều đặn trong vòng lặp chính."""

    global _tick_count, _last_tick_ms

    feed()

    now = time.ticks_ms()
    if _reset_at is not None and time.ticks_diff(now, _reset_at) >= 0:
        machine.reset()

    s = _session
    if s is not None and time.ticks_diff(now, s.last_ms) > SESSION_IDLE_TIMEOUT_MS:
        print("OTA: session idle, aborting")
        _abort()

    if not allow_confirm:
        # Safe mode: không confirm, không xoá bộ đếm crash
        disable_confirm()
        return

    _last_tick_ms = now
    if _tick_count < 1_000_000:
        _tick_count += 1

    uptime = time.ticks_diff(now, _boot_ms)

    if not _crash_counter_cleared and uptime >= CRASH_COUNTER_CLEAR_MS:
        _clear_crash_counter()

    # Dự phòng: chạy liên tục 10 phút không crash (và BLE đã khởi tạo được,
    # để bản làm hỏng BLE không tự confirm rồi mất đường OTA) -> coi như tốt
    if _confirm_allowed and _ble_ready and uptime >= CONFIRM_FALLBACK_MS and is_trial():
        confirm()


def _maybe_confirm_on_info():
    if (
        _confirm_allowed
        and is_trial()
        and _uptime_ms() >= CONFIRM_ON_INFO_MIN_UPTIME_MS
        and _app_loop_alive()
    ):
        confirm()


# ---------- Receiving ----------

class _Session:

    def __init__(self, version, build=None):
        self.version = version
        self.build = build
        self.files = []
        self.file_name = None
        self.file_size = 0
        self.file_crc = 0
        self.received = 0
        self.crc = 0
        self.fh = None
        self.last_ms = time.ticks_ms()

    def close_file(self):
        if self.fh is not None:
            try:
                self.fh.close()
            except Exception:
                pass
        self.fh = None


_session = None


def is_active():
    return _session is not None


def progress_text():
    s = _session
    if s is None:
        return ""
    if s.file_name is None:
        return "Preparing..."
    pct = (s.received * 100 // s.file_size) if s.file_size else 100
    return "{}\n{}%".format(s.file_name[:16], pct)


def _abort():
    global _session

    if _session is not None:
        _session.close_file()
    _session = None
    _clear_dir(STAGING_DIR)


def _ok(op, payload=b""):
    return bytes([op, STATUS_OK]) + payload


def _err(op, msg):
    print("OTA error:", msg)
    return bytes([op, STATUS_ERR]) + str(msg).encode()[:180]


def _file_crc(path):
    crc = 0
    buf = bytearray(512)
    with open(path, "rb") as f:
        while True:
            n = f.readinto(buf)
            if not n:
                break
            crc = crc32(memoryview(buf)[:n], crc)
            feed()
    return crc


def _info(payload):
    # payload (tuỳ chọn) = JSON danh sách tên file cần trả về CRC
    crcs = {}
    if payload:
        names = ujson.loads(payload)
        if not isinstance(names, list):
            raise ValueError("INFO payload must be a list")
        for name in names[:MAX_SESSION_FILES]:
            if _valid_name(name) and _exists("/" + name):
                crcs[name] = _file_crc("/" + name)

    _maybe_confirm_on_info()

    state = _load_state()
    st = state.get("state")
    if st not in ("ok", "trial", "rolled_back"):
        # Trạng thái trung gian (committing/rolling_back) chỉ tồn tại trong
        # lúc board đang xử lý; với app coi như đang chạy thử.
        st = "trial"
    info = {
        "version": state.get("version"),
        "state": st,
        "crcs": crcs,
    }
    # Field không có giá trị thì bỏ hẳn để reply ngắn (vừa MTU nhỏ)
    build = state.get("build")
    if isinstance(build, int):
        info["build"] = build
    for key in ("failed_version", "reason"):
        if state.get(key):
            info[key] = state.get(key)
    last_error = (_read_last_error() or "")[-300:]
    if last_error:
        info["last_error"] = last_error
    return ujson.dumps(info).encode()


def _commit():
    global _session, _reset_at

    s = _session
    s.close_file()

    if s.file_name is not None:
        raise ValueError("File not finished")
    if not s.files:
        raise ValueError("No files")

    files = []
    for name in s.files:
        if name not in files:
            files.append(name)
    for name in files:
        if not _exists(STAGING_DIR + "/" + name):
            raise ValueError("Staged file missing: " + name)

    prev = _load_state()
    if prev.get("state") in ("committing", "rolling_back"):
        raise ValueError("Previous update not finished, reboot first")

    _ensure_dir(BACKUP_DIR)
    _clear_dir(BACKUP_DIR)

    journal = {
        "state": "committing",
        "version": s.version,
        "prev_version": prev.get("version", "unknown"),
        "files": files,
        "new_files": [name for name in files if not _exists("/" + name)],
    }
    if s.build is not None:
        journal["build"] = s.build
    if prev.get("build") is not None:
        journal["prev_build"] = prev.get("build")

    # Journal ghi TRƯỚC khi đổi tên bất kỳ file nào
    _save_state(journal)

    try:
        _apply_commit(journal)
    except Exception as err:
        # Hoàn tác ngay, trả lại state cũ, app báo lỗi COMMIT
        journal["state"] = "rolling_back"
        try:
            _save_state(journal)
            errors = _restore(journal)
            if not errors:
                _save_state(prev)
        except Exception as undo_err:
            print("OTA: undo failed:", undo_err)
        _session = None
        raise err

    journal["state"] = "trial"
    journal["boots"] = 0
    _save_state(journal)
    _remove(ERROR_FILE)
    _remove(CRASH_FILE)

    _session = None
    _reset_at = time.ticks_add(time.ticks_ms(), RESET_DELAY_MS)


def handle(data):
    """Xử lý 1 gói OTA từ BLE, trả về bytes để notify lại cho app."""

    global _session

    if not data:
        return None

    op = data[0]
    payload = bytes(data[1:])

    if _session is not None:
        _session.last_ms = time.ticks_ms()

    try:
        if op == OP_INFO:
            return _ok(op, _info(payload))

        if op == OP_ABORT:
            _abort()
            return _ok(op)

        if op == OP_BEGIN:
            _abort()
            meta = ujson.loads(payload)
            if not isinstance(meta, dict):
                raise ValueError("Invalid BEGIN")
            build = meta.get("build")
            if not isinstance(build, int) or isinstance(build, bool):
                build = None
            _ensure_dir(STAGING_DIR)
            _session = _Session(str(meta.get("version", "unknown"))[:32], build)
            print("OTA: begin", _session.version, "build", build)
            return _ok(op)

        s = _session
        if s is None:
            return _err(op, "No OTA session")

        if op == OP_FILE:
            s.close_file()
            meta = ujson.loads(payload)
            name = meta.get("name")
            if not _valid_name(name):
                return _err(op, "Invalid file name: {}".format(name))
            if name not in s.files and len(s.files) >= MAX_SESSION_FILES:
                return _err(op, "Too many files")
            s.file_name = name
            s.file_size = int(meta["size"])
            s.file_crc = int(meta["crc"]) & 0xFFFFFFFF
            s.received = 0
            s.crc = 0
            s.fh = open(STAGING_DIR + "/" + name, "wb")
            print("OTA: file", name, s.file_size)
            return _ok(op)

        if op == OP_DATA:
            if s.fh is None:
                return _err(op, "No open file")
            offset = struct.unpack("<I", payload[:4])[0]
            chunk = payload[4:]
            # Gói gửi lại (app retry) -> bỏ qua, báo offset hiện tại
            if offset == s.received:
                if s.received + len(chunk) > s.file_size:
                    return _err(op, "Data beyond file size")
                s.fh.write(chunk)
                s.crc = crc32(chunk, s.crc)
                s.received += len(chunk)
            elif offset > s.received:
                return _err(op, "Offset {} > {}".format(offset, s.received))
            return _ok(op, struct.pack("<I", s.received))

        if op == OP_END:
            s.close_file()
            if s.file_name is None:
                return _err(op, "No open file")
            if s.received != s.file_size:
                return _err(op, "Size mismatch {}/{}".format(s.received, s.file_size))
            if s.crc != s.file_crc:
                return _err(op, "CRC mismatch")
            if s.file_name not in s.files:
                s.files.append(s.file_name)
            s.file_name = None
            return _ok(op)

        if op == OP_COMMIT:
            _commit()
            return _ok(op)

        return _err(op, "Unknown op")

    except Exception as err:
        # Lỗi giữa commit: _commit() đã tự hoàn tác; nếu không hoàn tác được
        # thì state vẫn là journal và staging phải giữ nguyên cho boot_check().
        st = None
        try:
            st = _load_state().get("state")
        except Exception:
            pass
        if st in ("committing", "rolling_back"):
            if _session is not None:
                _session.close_file()
            _session = None
        else:
            _abort()
        return _err(op, err)
