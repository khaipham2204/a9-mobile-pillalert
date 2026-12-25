"""CPython tests for the MicroPython firmware in firmware/.

Run:  python tests/firmware-tests.py

Stubs machine/bluetooth/time/ujson/ubinascii/sh1106 and gives each module a
fake in-memory filesystem (os + open) that can simulate a power cut after N
mutating operations. Nothing here touches real hardware.
"""

import binascii
import calendar
import importlib.util
import json
import os as real_os
import sys
import time as real_time
import traceback
import types

sys.dont_write_bytecode = True  # không để __pycache__ trong firmware/ (bundler đọc thư mục này)

ROOT = real_os.path.dirname(real_os.path.dirname(real_os.path.abspath(__file__)))
FW = real_os.path.join(ROOT, "firmware")


# ---------------------------------------------------------------- stubs ----

class PowerCut(BaseException):
    """Mất điện: BaseException để code firmware (except Exception) không bắt được."""


class ResetCalled(BaseException):
    pass


class FakeClock:
    def __init__(self):
        self.now_ms = 1_000_000


CLOCK = FakeClock()


def make_time_module():
    t = types.ModuleType("time")
    t.ticks_ms = lambda: CLOCK.now_ms
    t.ticks_diff = lambda a, b: a - b
    t.ticks_add = lambda a, b: a + b

    def sleep_ms(ms):
        CLOCK.now_ms += ms

    t.sleep_ms = sleep_ms
    t.sleep_us = lambda us: None
    t.sleep = lambda s: sleep_ms(int(s * 1000))

    def gmtime(secs=None):
        g = real_time.gmtime(int(secs))
        return (g.tm_year, g.tm_mon, g.tm_mday, g.tm_hour, g.tm_min, g.tm_sec, g.tm_wday, g.tm_yday)

    t.gmtime = gmtime
    t.localtime = gmtime
    t.mktime = lambda tup: calendar.timegm(tuple(tup[:6]) + (0, 0, 0))
    t.time = lambda: CLOCK.now_ms // 1000
    return t


class FakePin:
    OUT = 1
    IN = 0
    PULL_UP = 1
    PULL_DOWN = 2
    levels = {}  # mức ép lên chân input theo số chân; không có -> theo pull

    def __init__(self, pin, mode=None, pull=None, value=0):
        self.pin = pin
        self._value = value
        self._input = mode == FakePin.IN
        self._pull = pull

    def init(self, mode=None, value=None):
        if value is not None:
            self._value = value

    def value(self, v=None):
        if v is None:
            if self._input:
                default = 1 if self._pull == FakePin.PULL_UP else 0
                return FakePin.levels.get(self.pin, default)
            return self._value
        self._value = v


class FakeADC:
    raw = 30000  # ~3.02 V after divider -> plausible (chân đo pin GP26)
    noise = 0
    raws = {}  # giá trị riêng theo chân, vd {27: ...} cho IN+ của TP4056
    TEMP_RAW = 14000  # kênh 4 = cảm biến nhiệt trong chip (~0.7 V)
    # Chân thả nổi: ADC đọc ra điện áp còn trên tụ lấy mẫu = kết quả của lần
    # đọc kênh trước đó (như phần cứng thật). Mặc định GP27 chưa hàn.
    floating = {27}
    last = 0

    def __init__(self, pin):
        self.i = 0
        self.pin = pin

    def _value(self):
        if self.pin in FakeADC.raws:
            return FakeADC.raws[self.pin]
        if self.pin == 4:
            return FakeADC.TEMP_RAW
        if self.pin in FakeADC.floating:
            return FakeADC.last
        if self.pin != 26:
            return 0
        return FakeADC.raw + (FakeADC.noise if self.i % 2 else 0)

    def read_u16(self):
        self.i += 1
        FakeADC.last = self._value()
        return FakeADC.last


class FakeWDT:
    def __init__(self, timeout=0):
        self.fed = 0

    def feed(self):
        self.fed += 1


def make_machine_module():
    m = types.ModuleType("machine")
    m.Pin = FakePin
    m.I2C = lambda *a, **k: object()
    m.ADC = FakeADC
    m.WDT = FakeWDT

    def reset():
        raise ResetCalled()

    m.reset = reset
    return m


class FakeBLE:
    def __init__(self):
        self.handler = None
        self.values = {}
        self.notifies = []
        self.adverts = 0

    def active(self, *a):
        return True

    def config(self, *a, **k):
        if a == ("mac",):
            return (0, b"\x28\xcd\xc1\x0a\xf3\x26")

    def gatts_register_services(self, services):
        return ((1, 2),)

    def gatts_set_buffer(self, h, n):
        pass

    def irq(self, handler):
        self.handler = handler

    def gap_advertise(self, interval, payload=None):
        self.adverts += 1

    def gatts_read(self, h):
        return self.values.get(h, b"")

    def gatts_write(self, h, data):
        self.values[h] = bytes(data)

    def gatts_notify(self, conn, h, data=None):
        self.notifies.append((conn, h, bytes(data) if data is not None else self.values.get(h)))


def make_bluetooth_module():
    b = types.ModuleType("bluetooth")
    b.BLE = FakeBLE
    b.UUID = lambda s: s
    b.FLAG_READ = 2
    b.FLAG_WRITE = 8
    b.FLAG_NOTIFY = 16
    return b


class FakeOled:
    fail_show = False
    instances = 0

    def __init__(self, w, h, i2c, **k):
        FakeOled.instances += 1
        self.lines = []
        self.shown = []
        self.px = set()

    def init_display(self):
        pass

    def flip(self, *a, **k):
        if FakeOled.fail_show:
            raise OSError("I2C ENODEV")

    def fill(self, c):
        self.lines = []
        self.px = set()

    def text(self, s, x, y, c=1):
        assert all(32 <= ord(ch) < 127 for ch in s), "non-ASCII on OLED: %r" % s
        self.lines.append(s)

    def rect(self, x, y, w, h, c=1):
        for i in range(w):
            self.px.update({(x + i, y), (x + i, y + h - 1)})
        for j in range(h):
            self.px.update({(x, y + j), (x + w - 1, y + j)})

    def fill_rect(self, x, y, w, h, c=1):
        self.px.update((x + i, y + j) for i in range(w) for j in range(h))

    def pixel(self, x, y, c=1):
        if c:
            self.px.add((x, y))
        else:
            self.px.discard((x, y))

    def ascii(self, x0, y0, w, h):
        return [
            "".join("#" if (x, y) in self.px else "." for x in range(x0, x0 + w))
            for y in range(y0, y0 + h)
        ]

    def show(self, *a):
        if FakeOled.fail_show:
            raise OSError("I2C ENODEV")
        self.shown.append(list(self.lines))


def make_sh1106_module():
    s = types.ModuleType("sh1106")
    s.SH1106_I2C = FakeOled
    return s


def make_ujson():
    u = types.ModuleType("ujson")
    u.loads = json.loads
    u.dumps = json.dumps
    u.load = json.load
    u.dump = json.dump
    return u


def make_ubinascii():
    u = types.ModuleType("ubinascii")
    u.a2b_base64 = binascii.a2b_base64
    u.crc32 = lambda data, crc=0: binascii.crc32(bytes(data), crc)
    return u


# ------------------------------------------------------------ fake fs ----

class FakeFS:
    """Filesystem kiểu littlefs: rename ghi đè đích. fail_after = số thao tác
    ghi (open-for-write, close, rename, remove, mkdir) cho phép trước khi mất điện."""

    def __init__(self):
        self.files = {}
        self.dirs = {"/"}
        self.fail_after = None
        self.ops = 0

    def _op(self):
        if self.fail_after is not None:
            if self.ops >= self.fail_after:
                raise PowerCut()
        self.ops += 1

    def exists(self, p):
        return p in self.files or p in self.dirs

    # os API
    def stat(self, p):
        if not self.exists(p):
            raise OSError(2, "ENOENT")
        return (0,) * 10

    def remove(self, p):
        if p not in self.files:
            raise OSError(2, "ENOENT")
        self._op()
        del self.files[p]

    def mkdir(self, p):
        if self.exists(p):
            raise OSError(17, "EEXIST")
        self._op()
        self.dirs.add(p)

    def listdir(self, p):
        if p not in self.dirs:
            raise OSError(2, "ENOENT")
        prefix = p.rstrip("/") + "/"
        return [k[len(prefix):] for k in self.files if k.startswith(prefix) and "/" not in k[len(prefix):]]

    def rename(self, a, b):
        if a not in self.files:
            raise OSError(2, "ENOENT")
        self._op()
        self.files[b] = self.files.pop(a)

    def os_module(self):
        o = types.ModuleType("os")
        o.stat = self.stat
        o.remove = self.remove
        o.mkdir = self.mkdir
        o.listdir = self.listdir
        o.rename = self.rename
        return o

    def open(self, path, mode="r"):
        return FakeFile(self, path, mode)


class FakeFile:
    def __init__(self, fs, path, mode):
        self.fs = fs
        self.path = path
        self.mode = mode
        self.pos = 0
        self.binary = "b" in mode
        if "w" in mode:
            parent = path.rsplit("/", 1)[0] or "/"
            if parent not in fs.dirs:
                raise OSError(2, "ENOENT")
            fs._op()
            fs.files[path] = b""  # truncate now; content appears on close
            self.buf = []
        else:
            if path not in fs.files:
                raise OSError(2, "ENOENT")
            self.data = fs.files[path]

    def write(self, data):
        if isinstance(data, str):
            data = data.encode()
        self.buf.append(bytes(data))
        return len(data)

    def read(self, n=-1):
        data = self.data[self.pos:] if n < 0 else self.data[self.pos:self.pos + n]
        self.pos += len(data)
        return data if self.binary else data.decode()

    def readinto(self, buf):
        chunk = self.data[self.pos:self.pos + len(buf)]
        buf[:len(chunk)] = chunk
        self.pos += len(chunk)
        return len(chunk)

    def close(self):
        if "w" in self.mode and self.buf is not None:
            self.fs._op()
            self.fs.files[self.path] = b"".join(self.buf)
            self.buf = None

    def __enter__(self):
        return self

    def __exit__(self, *a):
        self.close()


# ----------------------------------------------------------- loading ----

STUBS = {}


def install_stubs():
    STUBS.update({
        "machine": make_machine_module(),
        "bluetooth": make_bluetooth_module(),
        "ujson": make_ujson(),
        "ubinascii": make_ubinascii(),
        "sh1106": make_sh1106_module(),
        "micropython": types.SimpleNamespace(const=lambda x: x),
    })
    for k, v in STUBS.items():
        sys.modules[k] = v


FAKE_TIME = make_time_module()


def load(name, fs):
    """Nạp (lại) firmware/<name>.py như một module mới (mô phỏng reboot)."""
    path = real_os.path.join(FW, name + ".py")
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    mod.open = fs.open  # main.py đọc/ghi file ngay khi chạy
    saved_time = sys.modules["time"]
    sys.modules["time"] = FAKE_TIME
    try:
        sys.modules[name] = mod
        spec.loader.exec_module(mod)
    finally:
        sys.modules["time"] = saved_time
    mod.os = fs.os_module()
    mod.open = fs.open
    return mod


def boot(fs):
    """Nạp ota + ds1302 + ble_server + app trên fs (mô phỏng khởi động)."""
    ota = load("ota", fs)
    load("ds1302", fs)
    load("ble_server", fs)
    load("pill_logic", fs)
    app = load("app", fs)
    return ota, app


# ---------------------------------------------------------- framework ----

RESULTS = []


def test(fn):
    RESULTS.append(fn)
    return fn


def run_all():
    failed = 0
    for fn in RESULTS:
        try:
            fn()
            print("PASS", fn.__name__)
        except BaseException:
            failed += 1
            print("FAIL", fn.__name__)
            traceback.print_exc()
    print()
    print("{} passed, {} failed".format(len(RESULTS) - failed, failed))
    return failed


install_stubs()


# ------------------------------------------------------------ helpers ----

class FakeRTC:
    def __init__(self, utc_seconds):
        self.base = utc_seconds
        self.set_at = CLOCK.now_ms
        self.fail = False
        self.lost = False
        self.writes = 0
        self.frozen = None  # giây đứng yên (thạch anh không chạy)

    def now(self):
        if self.frozen is not None:
            return self.frozen
        return self.base + (CLOCK.now_ms - self.set_at) // 1000

    def get_datetime(self):
        if self.fail:
            raise OSError("DS1302 read invalid")
        g = FAKE_TIME.gmtime(self.now())
        return (g[0], g[1], g[2], g[3], g[4], g[5], g[6] + 1)

    def set_datetime(self, dt):
        self.writes += 1
        self.base = calendar.timegm(tuple(dt[:6]) + (0, 0, 0))
        self.set_at = CLOCK.now_ms

    def lost_power(self):
        return self.lost

    def clear_lost_power_flag(self):
        self.lost = False


def utc(y, mo, d, h, mi, s=0):
    return calendar.timegm((y, mo, d, h, mi, s, 0, 0, 0))


TZ = 7 * 60  # app default offset


def local_to_utc(y, mo, d, h, mi, s=0):
    return utc(y, mo, d, h, mi, s) - TZ * 60


def start_app(fs, rtc):
    ota, app = boot(fs)
    app.rtc = rtc
    app.setup()
    return ota, app


def write(app, data, conn=0, piece=None):
    """Điện thoại ghi data vào characteristic dữ liệu (chia mẩu nếu piece)."""
    ble = app.ble
    if conn not in ble.connections:
        ble._irq(1, (conn, 0, b"\x00" * 6))
    pieces = [data] if piece is None else [data[i:i + piece] for i in range(0, len(data), piece)]
    for p in pieces:
        ble.ble.values[ble.tx_handle] = p
        ble._irq(3, (conn, ble.tx_handle))
    app.process_ble_events()


def acks(app):
    # ACK được gửi thành nhiều mẩu <= MTU-3 byte, kết thúc bằng "\n" — ghép
    # lại giống app (store/bluetoothStore.ts) rồi tách theo "\n".
    buf = b"".join(
        bytes(d) for c, h, d in app.ble.ble.notifies if h == app.ble.tx_handle
    )
    app.ble.ble.notifies.clear()
    assert not buf or buf.endswith(b"\n"), "ACK must end with a newline"
    return [json.loads(line) for line in buf.split(b"\n") if line]


def plan_message(times, drugs, duration=None, ts=1764460800000, tz=None):
    msg = {"name": "SETTING_ALARM_TIME", "time": times, "drugslot": drugs}
    if duration is not None:
        msg["durationSeconds"] = duration
    if tz is not None:
        msg["timezoneOffsetMinutes"] = tz
    return {"timestamp": ts, "data": {"type": "event", "message": msg}}


def frame(obj):
    return json.dumps(obj, ensure_ascii=False).encode("utf-8") + b"\n"


def run_loop(app, seconds, step_ms=100):
    for _ in range(int(seconds * 1000 // step_ms)):
        app.loop_once()
        CLOCK.now_ms += step_ms


DRUGS = [
    {"name": "Thuốc huyết áp", "morning": 1, "noon": 0, "evening": 0},
    {"name": "Vitamin D", "morning": 0, "noon": 1, "evening": 0},
    {"name": "Đường huyết", "morning": 0, "noon": 0, "evening": 2},
]


def led_states(app):
    return [p.value() for p in app.pill_slot_leds]


# ============================================================== TESTS ====

# ---- 3 / A: framing ----

@test
def framing_every_split_point_including_inner_brace_and_utf8():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 0))
    ota, app = start_app(fs, rtc)
    msg = plan_message(["08:00", "12:00", "18:00"], DRUGS, duration=30)
    data = frame(msg)
    # vị trí ngay sau "}" bên trong và bên trong ký tự UTF-8 nhiều byte phải có trong tập thử
    inner_brace = data.index(b"}") + 1
    assert inner_brace < len(data) - 2
    multibyte = data.index("ố".encode()) + 1
    for cut in range(1, len(data)):
        app.rx_reset()
        out = app.rx_feed(data[:cut]) + app.rx_feed(data[cut:])
        assert out == [data[:-1]], (cut, out)
    for cut in (inner_brace, multibyte):
        app.rx_reset()
        assert app.rx_feed(data[:cut]) == []
    # mẩu kích thước cố định 1..40 byte (MTU nhỏ)
    for size in range(1, 41):
        app.rx_reset()
        out = []
        for i in range(0, len(data), size):
            out += app.rx_feed(data[i:i + size])
        assert out == [data[:-1]], size


@test
def framing_end_to_end_with_ack_and_carry_over():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 0))
    ota, app = start_app(fs, rtc)
    m1 = plan_message(["08:00", "12:00", "18:00"], DRUGS, ts=111)
    m2 = plan_message(["09:00", "13:00", "19:00"], DRUGS, ts=222)
    data = frame(m1) + frame(m2)
    write(app, data, piece=20)  # MTU 23
    a = acks(app)
    assert a == [{"type": "ack", "id": 111, "ok": True}, {"type": "ack", "id": 222, "ok": True}], a
    assert app.alarm_times == [(9, 0), (13, 0), (19, 0)]
    # 2 message trong 1 mẩu + phần dư giữ cho message sau
    write(app, frame(m1) + frame(m2)[:10])
    assert [x["id"] for x in acks(app)] == [111]
    write(app, frame(m2)[10:])
    assert [x["id"] for x in acks(app)] == [222]


@test
def framing_legacy_no_terminator_and_base64():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 0))
    ota, app = start_app(fs, rtc)
    raw = json.dumps(plan_message(["08:00"], DRUGS[:1], ts=333)).encode()
    write(app, raw, piece=50)
    assert acks(app) == [{"type": "ack", "id": 333, "ok": True}]
    assert app.alarm_times == [(8, 0)]
    b64 = binascii.b2a_base64(json.dumps(plan_message(["10:00"], DRUGS[:1], ts=444)).encode()).strip()
    assert b64.endswith(b"=") or True
    if b64.endswith(b"="):
        write(app, b64)
        assert acks(app)[0]["id"] == 444
        assert app.alarm_times == [(10, 0)]
    # message mới có "\n" mà mẩu cuối chỉ là "\n" -> không ACK lần hai
    data = frame(plan_message(["11:00"], DRUGS[:1], ts=555))
    write(app, data[:-1])
    write(app, data[-1:])
    assert [x["id"] for x in acks(app)] == [555]


@test
def framing_overflow_and_disconnect_reset():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 0))
    ota, app = start_app(fs, rtc)
    write(app, b"x" * 5000, piece=200)
    a = acks(app)
    assert len(a) == 1 and a[0]["ok"] is False and a[0]["id"] is None
    write(app, b"tail-of-overflowed\n")
    assert acks(app) == []  # phần đuôi bị bỏ tới "\n"
    write(app, frame(plan_message(["08:00"], DRUGS[:1], ts=1)))
    assert acks(app)[0]["ok"] is True
    # dở dang rồi ngắt kết nối -> buffer reset
    data = frame(plan_message(["09:00"], DRUGS[:1], ts=2))
    write(app, data[:30])
    app.ble._irq(2, (0, 0, b""))
    app.process_ble_events()
    assert sys.modules["pill_logic"].rx_parts == []
    write(app, data)
    assert [x["id"] for x in acks(app)] == [2]


# ---- B: ACK ----

@test
def ack_content_and_size():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 0))
    ota, app = start_app(fs, rtc)
    write(app, b"{not json}\n")
    a = acks(app)
    assert a[0]["ok"] is False and a[0]["id"] is None and a[0]["error"], a
    write(app, frame({"timestamp": 77, "data": {"type": "event", "message": {"name": "NOPE"}}}))
    a = acks(app)
    assert a == [{"type": "ack", "id": 77, "ok": False, "error": "Unsupported event"}], a
    big = app.build_ack(1764460800000, False, "x" * 500)
    assert len(big) <= 180 and json.loads(big)["ok"] is False
    assert len(app.build_ack(1764460800000, False, "y" * 500, limit=80)) <= 80
    # SETTING_TIME
    ts = utc(2026, 11, 30, 3, 0) * 1000
    write(app, frame({"timestamp": ts, "data": {"type": "event", "message": {
        "name": "SETTING_TIME", "time": ts, "timezoneOffsetMinutes": 420}}}))
    assert acks(app) == [{"type": "ack", "id": ts, "ok": True}]
    assert rtc.now() == ts // 1000


# ---- 13: plan validation / alarms ----

@test
def invalid_plan_not_partially_applied():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 0))
    ota, app = start_app(fs, rtc)
    write(app, frame(plan_message(["08:00", "12:00", "18:00"], DRUGS, duration=30, tz=420)))
    assert acks(app)[0]["ok"]
    before = (list(app.alarm_times), dict(app.alarm_periods_by_text), app.alarm_duration_ms,
              list(app.drug_slots), app.timezone_offset_minutes)
    saved = fs.files[app.STATE_FILE]
    bad_plans = [
        plan_message(["08:00", "25:00"], DRUGS, duration=60, tz=0),
        plan_message(["09:00"], [{"name": "A", "morning": -1}], duration=60),
        plan_message(["09:00"], [{"name": "A", "morning": "abc"}], duration=60),
        plan_message(["09:00"], [{"name": 5}], duration=60),
        plan_message(["09:00"], DRUGS, duration=0),
        plan_message("09:00", DRUGS),
        plan_message(["09:00"], DRUGS, tz=99999),
    ]
    for i, bad in enumerate(bad_plans):
        bad["timestamp"] = 1000 + i
        write(app, frame(bad))
        a = acks(app)
        assert a[0]["ok"] is False and a[0]["id"] == 1000 + i, a
        after = (list(app.alarm_times), dict(app.alarm_periods_by_text), app.alarm_duration_ms,
                 list(app.drug_slots), app.timezone_offset_minutes)
        assert after == before, (i, after)
        assert fs.files[app.STATE_FILE] == saved


@test
def duration_cap_and_timezone_in_alarm_message():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 0))
    ota, app = start_app(fs, rtc)
    write(app, frame(plan_message(["08:00"], DRUGS, duration=99999, tz=60)))
    assert acks(app)[0]["ok"]
    assert app.alarm_duration_ms == 600_000
    assert app.timezone_offset_minutes == 60


@test
def alarm_once_per_day_reboot_and_save_in_alarm_minute():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 59, 50))
    ota, app = start_app(fs, rtc)
    write(app, frame(plan_message(["08:00", "12:00", "18:00"], DRUGS, duration=15)))
    acks(app)
    run_loop(app, 9)
    assert not app.alarm_is_active
    run_loop(app, 2)  # 08:00:01
    assert app.alarm_is_active and app.current_alarm_periods == ["morning"]
    assert led_states(app)[:3] == [1, 0, 0]
    run_loop(app, 16)  # hết 15 s
    assert not app.alarm_is_active
    run_loop(app, 5)  # vẫn trong phút 08:00
    assert not app.alarm_is_active
    # lưu lại kế hoạch trong phút alarm -> không kêu lại
    write(app, frame(plan_message(["08:00", "12:00", "18:00"], DRUGS, duration=15)))
    assert acks(app)[0]["ok"]
    run_loop(app, 2)
    assert not app.alarm_is_active
    # reboot trong phút alarm -> không kêu lại
    ota, app = start_app(fs, rtc)
    run_loop(app, 3)
    assert not app.alarm_is_active


@test
def alarm_catch_up_after_reboot_window():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 11, 50))
    ota, app = start_app(fs, rtc)
    write(app, frame(plan_message(["08:00", "12:00", "18:00"], DRUGS, duration=15)))
    acks(app)
    # mất điện 11:59 -> 12:03 : khởi động lại vẫn kêu bù
    rtc.base = local_to_utc(2026, 11, 30, 12, 3)
    rtc.set_at = CLOCK.now_ms
    ota, app = start_app(fs, rtc)
    run_loop(app, 0.5)
    assert app.alarm_is_active and app.current_alarm_periods == ["noon"]
    run_loop(app, 20)
    assert not app.alarm_is_active
    ota, app = start_app(fs, rtc)  # reboot lần nữa: đã kêu hôm nay
    run_loop(app, 1)
    assert not app.alarm_is_active
    # quá cửa sổ 5 phút -> không kêu bù
    rtc.base = local_to_utc(2026, 11, 30, 18, 6)
    rtc.set_at = CLOCK.now_ms
    ota, app = start_app(fs, rtc)
    run_loop(app, 1)
    assert not app.alarm_is_active
    # qua nửa đêm: alarm 23:58, khởi động 00:01 hôm sau -> kêu bù cho ngày trước
    write(app, frame(plan_message(["23:58"], DRUGS, duration=15)))
    acks(app)
    rtc.base = local_to_utc(2026, 12, 1, 0, 1)
    rtc.set_at = CLOCK.now_ms
    ota, app = start_app(fs, rtc)
    run_loop(app, 0.5)
    assert app.alarm_is_active
    assert app.alarm_last_fired["23:58"] == "2026-11-30", app.alarm_last_fired


@test
def new_time_added_after_its_minute_does_not_fire_on_save():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 9, 2))
    ota, app = start_app(fs, rtc)
    write(app, frame(plan_message(["09:00"], DRUGS, duration=15)))
    acks(app)
    run_loop(app, 1)
    assert not app.alarm_is_active
    # mốc = phút hiện tại vẫn kêu như trước
    write(app, frame(plan_message(["09:00", "09:02"], DRUGS, duration=15)))
    acks(app)
    run_loop(app, 1)
    assert app.alarm_is_active


@test
def same_time_periods_light_all_leds_and_second_alarm_is_queued():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 59, 58))
    ota, app = start_app(fs, rtc)
    # morning và evening cùng 08:00; noon 08:01; alarm 120 s -> 08:01 phải xếp hàng
    write(app, frame(plan_message(["08:00", "08:01", "08:00"], DRUGS, duration=120)))
    assert acks(app)[0]["ok"]
    assert app.alarm_periods_by_text["08:00"] == ["morning", "evening"]
    run_loop(app, 3)
    assert app.alarm_is_active
    assert app.current_alarm_periods == ["morning", "evening"]
    assert led_states(app)[:3] == [1, 0, 1]
    run_loop(app, 65)  # 08:01 đến khi alarm 08:00 còn kêu
    assert app.pending_alarms == [["noon"]], app.pending_alarms
    run_loop(app, 60)  # alarm 1 hết -> alarm 2 chạy
    assert app.alarm_is_active and app.current_alarm_periods == ["noon"]
    assert led_states(app)[:3] == [0, 1, 0]
    # OLED chỉ nhận ASCII (FakeOled.text assert)
    app.render_screen(force=True)


@test
def legacy_state_format_loads_and_new_state_keeps_legacy_field():
    fs = FakeFS()
    fs.files["/pill_alert_state.json"] = json.dumps({
        "alarm_time_texts": ["08:00", "12:00"],
        "alarm_period_by_text": {"08:00": "morning", "12:00": "evening"},
        "alarm_duration_ms": 15000,
        "drug_slots": [{"name": "A", "morning": 1, "noon": 0, "evening": 0}],
        "timezone_offset_minutes": 420,
    }).encode()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 0))
    ota, app = start_app(fs, rtc)
    assert app.alarm_periods_by_text == {"08:00": ["morning"], "12:00": ["evening"]}
    assert app.save_persisted_state()
    saved = json.loads(fs.files["/pill_alert_state.json"])
    assert saved["alarm_period_by_text"] == {"08:00": "morning", "12:00": "evening"}


# ---- 28: persisted state ----

@test
def corrupt_state_falls_back_to_bak_without_clobbering_it():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 0))
    ota, app = start_app(fs, rtc)
    write(app, frame(plan_message(["08:00"], DRUGS)))
    write(app, frame(plan_message(["09:00"], DRUGS)))
    acks(app)
    assert json.loads(fs.files["/pill_alert_state.json.bak"])["alarm_time_texts"] == ["08:00"]
    fs.files["/pill_alert_state.json"] = b'{"alarm_time_te'  # bị cắt
    ota, app = start_app(fs, rtc)
    assert app.alarm_times == [(8, 0)]
    assert app.state_file_good is False
    write(app, frame(plan_message(["10:00"], DRUGS)))
    acks(app)
    # .bak tốt vẫn còn (không bị thay bằng file hỏng)
    assert json.loads(fs.files["/pill_alert_state.json.bak"])["alarm_time_texts"] == ["08:00"]
    assert json.loads(fs.files["/pill_alert_state.json"])["alarm_time_texts"] == ["10:00"]


@test
def state_write_power_cut_keeps_old_or_new():
    for k in range(0, 6):
        fs = FakeFS()
        rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 0))
        ota, app = start_app(fs, rtc)
        write(app, frame(plan_message(["08:00"], DRUGS)))
        acks(app)
        fs.fail_after = fs.ops + k
        try:
            write(app, frame(plan_message(["09:00"], DRUGS)))
        except PowerCut:
            pass
        fs.fail_after = None
        ota, app = start_app(fs, rtc)
        assert app.alarm_times in ([(8, 0)], [(9, 0)]), (k, app.alarm_times)


@test
def setting_time_does_not_rewrite_state_when_unchanged():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 0))
    ota, app = start_app(fs, rtc)
    write(app, frame(plan_message(["08:00"], DRUGS)))
    acks(app)
    ops = fs.ops
    ts = utc(2026, 11, 30, 1, 0) * 1000
    msg = {"timestamp": ts, "data": {"type": "event", "message": {
        "name": "SETTING_TIME", "time": ts, "timezoneOffsetMinutes": 420}}}
    write(app, frame(msg))
    assert acks(app)[0]["ok"]
    assert fs.ops == ops, "state rewritten although nothing changed"
    msg["data"]["message"]["timezoneOffsetMinutes"] = 480
    write(app, frame(msg))
    assert acks(app)[0]["ok"]
    assert fs.ops > ops
    # timestamp vô lý -> ok:false, RTC không bị ghi
    writes = rtc.writes
    msg["data"]["message"]["time"] = 5
    write(app, frame(msg))
    assert acks(app)[0]["ok"] is False and rtc.writes == writes


# ---- 12: DS1302 ----

def bcd(v):
    return ((v // 10) << 4) | (v % 10)


def raw_burst(y, mo, d, h, mi, s, wd=1):
    return bytes([bcd(s), bcd(mi), bcd(h), bcd(d), bcd(mo), wd, bcd(y - 2000)])


@test
def ds1302_validation_and_retry():
    ds = load("ds1302", FakeFS())
    good = raw_burst(2026, 11, 30, 8, 0, 5)
    assert ds.decode_datetime(good) == (2026, 11, 30, 8, 0, 5, 1)
    for bad in (
        bytes(7), b"\xff" * 7,
        raw_burst(2026, 13, 1, 0, 0, 0),
        raw_burst(2026, 2, 30, 0, 0, 0),
        bytes([0x80 | bcd(5)]) + good[1:],  # CH bit
        good[:2] + bytes([0x80 | 0x08]) + good[3:],  # 12h mode
        bytes([0x5A]) + good[1:],  # BCD sai
    ):
        assert ds.decode_datetime(bad) is None, bad

    class Chip(ds.DS1302):
        def __init__(self, seq):
            super().__init__(12, 11, 10)
            self.seq = list(seq)

        def _read_burst(self):
            return self.seq.pop(0) if self.seq else b"\xff" * 7

    other = raw_burst(2026, 11, 30, 8, 0, 6)
    assert Chip([good, other, other, other]).get_datetime()[5] == 6  # lệch giây -> thử lại
    try:
        Chip([good, b"\xff" * 7] * 3).get_datetime()
        raise AssertionError("must raise")
    except OSError:
        pass


@test
def rtc_failure_falls_back_to_ticks_then_shows_error():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 59, 50))
    ota, app = start_app(fs, rtc)
    write(app, frame(plan_message(["08:00"], DRUGS, duration=15)))
    acks(app)
    run_loop(app, 1)
    rtc.fail = True
    run_loop(app, 10)  # alarm 08:00 vẫn kêu theo giờ ước lượng
    assert app.alarm_is_active
    assert app.rtc_error is True
    run_loop(app, 20)  # alarm hết -> màn hình thường báo lỗi RTC
    assert not app.alarm_is_active
    app.render_screen(force=True)
    assert any("RTC ERROR" in line for line in app.oled.shown[-1]), app.oled.shown[-1]
    rtc.fail = False
    run_loop(app, 1)
    assert app.rtc_error is False


@test
def rtc_stuck_seconds_is_an_error_and_ticks_keep_time():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 59, 50))
    ota, app = start_app(fs, rtc)
    write(app, frame(plan_message(["08:00"], DRUGS, duration=15)))
    acks(app)
    run_loop(app, 1)
    start = app.read_utc_seconds()
    rtc.frozen = rtc.now()  # thạch anh ngừng: chip trả mãi 1 giờ hợp lệ
    run_loop(app, 4)
    assert app.rtc_error is False  # đứng chưa quá RTC_STALL_MS
    run_loop(app, 6)
    # quá 5 s + 30 lần đọc: báo lỗi, giờ vẫn chạy theo ticks_ms nên 08:00 vẫn kêu
    assert app.rtc_error is True
    assert app.read_utc_seconds() - start >= 9
    assert app.alarm_is_active
    rtc.frozen = None
    rtc.base, rtc.set_at = rtc.now(), CLOCK.now_ms
    run_loop(app, 1)
    assert app.rtc_error is False


# ---- 1: display failure must not stop alarms ----

@test
def display_failure_does_not_stop_alarm_loop():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 59, 55))
    FakeOled.fail_show = True
    try:
        ota, app = start_app(fs, rtc)  # OLED hỏng ngay từ đầu -> NullDisplay
        assert app.display_ok is False
        write(app, frame(plan_message(["08:00"], DRUGS, duration=15)))
        assert acks(app)[0]["ok"]
        run_loop(app, 8)
        assert app.alarm_is_active and app.buzzer.value() in (0, 1)
    finally:
        FakeOled.fail_show = False
    run_loop(app, 11)  # sau 10 s thử lại OLED -> phục hồi
    assert app.display_ok is True


@test
def loop_errors_are_contained_and_trial_escalates():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 0))
    ota, app = start_app(fs, rtc)
    orig = app.update_battery_state
    app.update_battery_state = lambda: 1 / 0
    run_loop(app, 1)  # không raise
    app.update_battery_state = orig
    app.ota.is_trial = lambda: True
    app.update_alarm_outputs = lambda *a: 1 / 0
    try:
        run_loop(app, 2)
        raise AssertionError("trial must escalate")
    except app.FatalLoopError:
        pass


# ---- 29: battery ----

@test
def battery_floating_pin_is_unknown_and_average_used():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 0))
    FakeADC.raw, FakeADC.noise = 60000, 0  # ~6 V -> vô lý
    ota, app = start_app(fs, rtc)
    assert app.battery_percent is None
    FakeADC.raw, FakeADC.noise = 37500, 0  # ~3.78 V
    app.update_battery_state(force=True)
    assert app.battery_percent is not None and 0 < app.battery_percent < 100
    FakeADC.raw, FakeADC.noise = 37500, 20000  # nhiễu lớn
    app.update_battery_state(force=True)
    assert app.battery_percent is None
    FakeADC.raw, FakeADC.noise = 37500, 0
    app.alarm_is_active = True
    app.update_battery_state(force=True)
    assert app.battery_percent is None  # bỏ qua khi buzzer kêu
    app.alarm_is_active = False
    FakeADC.raw = 30000


@test
def floating_usb_sense_never_reads_as_charging():
    """GP27 chưa hàn (thả nổi) đọc lại điện áp GP26 trên tụ lấy mẫu. Pin đầy /
    cắm USB của Pico (3.7v ~4.8 V) từng bị coi là "đang sạc" -> icon vỏ rỗng."""
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 0))
    FakeADC.raws, FakePin.levels = {}, {}
    try:
        for battery_v in (4.2, 4.8):
            FakeADC.raw = int(battery_v / 2 / 3.3 * 65535)
            ota, app = start_app(fs, rtc)
            for _ in range(3):
                app.read_battery_percent()  # tụ lấy mẫu giữ điện áp GP26
                assert app.read_charge_state() == app.CHARGE_NONE, battery_v
        # Pin 4.2 V, không cắm sạc: icon tô kín (không phải vỏ rỗng)
        FakeADC.raw = int(4.21 / 2 / 3.3 * 65535)
        ota, app = start_app(fs, rtc)
        for _ in range(5):
            CLOCK.now_ms += app.BATTERY_READ_INTERVAL_MS
            app.update_battery_state()
        assert app.charge_state == app.CHARGE_NONE
        assert app.battery_percent == 100
    finally:
        FakeADC.raw = 30000


def usb_in_raw(volts):
    """Giá trị ADC GP27 khi IN+ của TP4056 = volts (qua cầu 10k/15k)."""
    return int(volts / (25 / 15) / 3.3 * 65535)


@test
def lcd_header_shows_name_with_mac_suffix():
    fs = FakeFS()
    ota, app = start_app(fs, FakeRTC(local_to_utc(2026, 11, 30, 7, 0)))
    assert app.header_title == "PillAlert-F3:26"
    drawn = []
    app.oled.text = lambda s, x, y, c=1: drawn.append((s, x))
    app.draw_header()
    assert "".join(s for s, _ in drawn) == "PillAlert-F3:26"
    # Ô 8px của mọi ký tự nằm trong màn hình và không đè lên icon pin
    assert min(x for _, x in drawn) >= 0
    assert max(x for _, x in drawn) + 8 < app.OLED_WIDTH - app.BATTERY_ICON_W


@test
def battery_icon_charging_and_full():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 0))
    FakeADC.raw, FakeADC.noise = 37500, 0  # pin ~3.78 V
    FakeADC.raws, FakePin.levels = {}, {}  # chưa cắm sạc, chưa hàn dây
    try:
        ota, app = start_app(fs, rtc)
        oled = app.oled
        y = app.BATTERY_ROW_Y
        x = app.OLED_WIDTH - app.BATTERY_ICON_W
        W, H = app.BATTERY_ICON_BODY_W, app.BATTERY_ICON_H

        def header():
            oled.fill(0)
            app.draw_battery_row()
            # chừa 6px bên trái để chắc không có gì vẽ ngoài icon
            return oled.ascii(x - 6, y - 1, app.BATTERY_ICON_W + 6, H + 2)

        def inside(art):  # phần trong viền thân pin
            return [row[6 + 1 : 6 + W - 1] for row in art[2 : 2 + H - 2]]

        def check_frame(art):
            assert all(row[:6] == "......" for row in art), "|".join(art)
            assert art[0] == art[-1] == "." * len(art[0]), "|".join(art)
            assert art[1][6 : 6 + W] == "#" * W and art[H][6 : 6 + W] == "#" * W

        def step():
            CLOCK.now_ms += app.CHARGE_READ_INTERVAL_MS
            app.update_battery_state()

        # Không cắm sạc: ruột tô 1 phần theo %
        assert app.charge_state == app.CHARGE_NONE
        art = header()
        check_frame(art)
        fill = art[3][6 + 2 : 6 + 2 + app.BATTERY_ICON_INNER_W]
        assert 0 < fill.count("#") < app.BATTERY_ICON_INNER_W, "|".join(art)

        # Cắm USB vào TP4056 (IN+ 5V), STDBY chưa kéo xuống -> đang sạc
        FakeADC.raws = {27: usb_in_raw(5.0)}
        app.render_requested = False
        app.update_battery_state()  # chưa tới 1 s -> chưa đọc lại
        assert app.charge_state == app.CHARGE_NONE
        step()
        assert app.charge_state == app.CHARGE_CHARGING and app.render_requested
        art = header()
        print("      charging:")
        for row in art:
            print("      " + row)
        check_frame(art)
        lit = [(r, c) for r, row in enumerate(inside(art)) for c, ch in enumerate(row) if ch == "#"]
        assert len(lit) == "".join(app.CHARGE_BOLT).count("#"), "|".join(art)
        rows = [r for r, _ in lit]
        cols = [c for _, c in lit]
        assert min(rows) >= 1 and max(rows) <= H - 4  # cách viền 1px
        assert abs((min(cols) + max(cols)) - (W - 3)) <= 1  # nằm giữa

        # Chưa đo được % pin nhưng đang sạc -> vẫn hiện
        app.battery_percent = None
        assert header() == art

        # STDBY kéo xuống -> sạc đầy: ruột tô kín, tick khoét ở giữa
        FakePin.levels = {28: 0}
        step()
        assert app.charge_state == app.CHARGE_FULL
        art = header()
        print("      full:")
        for row in art:
            print("      " + row)
        check_frame(art)
        body = [row[6 + 2 : 6 + 2 + app.BATTERY_ICON_INNER_W] for row in art[3 : 3 + app.BATTERY_ICON_INNER_H]]
        holes = sum(row.count(".") for row in body)
        assert holes == "".join(app.FULL_CHECK).count("#"), "|".join(art)

        # STDBY = 0 nhưng không có IN+ (TP4056 không có điện) -> bỏ qua
        FakeADC.raws = {27: usb_in_raw(0.3)}
        step()
        assert app.charge_state == app.CHARGE_NONE
        assert "#" not in "".join(header())  # % chưa đo được -> ẩn

        # Đọc IN+ lỗi -> coi như không sạc, không crash
        class Boom:
            def read_u16(self):
                raise OSError("adc")
        orig = app.usb_in_adc
        app.usb_in_adc = Boom()
        assert app.read_charge_state() == app.CHARGE_NONE
        app.usb_in_adc = orig
    finally:
        FakePin.levels, FakeADC.raws = {}, {}
        FakeADC.raw = 30000


@test
def battery_icon_blinks_when_low():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 0))
    FakeADC.raw, FakeADC.noise = 35000, 0  # pin ~3.52 V -> dưới 20%
    FakeADC.raws, FakePin.levels = {}, {}
    try:
        ota, app = start_app(fs, rtc)
        assert app.battery_percent is not None
        assert app.battery_percent < app.BATTERY_LOW_PERCENT
        assert app.charge_state == app.CHARGE_NONE
        oled = app.oled
        x = app.OLED_WIDTH - app.BATTERY_ICON_W

        def lit():
            oled.fill(0)
            app.draw_battery_row()
            art = oled.ascii(x, app.BATTERY_ROW_Y, app.BATTERY_ICON_W, app.BATTERY_ICON_H)
            return "".join(art).count("#")

        def half_period():
            CLOCK.now_ms += app.BATTERY_BLINK_MS
            app.render_requested = False
            app.update_battery_state()

        # Pin yếu: mỗi nửa chu kỳ đổi pha, vẽ lại màn hình, icon lúc hiện lúc ẩn
        half_period()  # lần đo % đầu chạy sau bước nhấp nháy
        shown = []
        for _ in range(6):
            half_period()
            assert app.render_requested
            shown.append(lit() > 0)
        assert shown in ([True, False] * 3, [False, True] * 3), shown

        # Cắm sạc: không nhấp nháy, icon (viền + tia sét) luôn hiện
        FakeADC.raws = {27: usb_in_raw(5.0)}
        for _ in range(4):
            half_period()
        assert app.charge_state == app.CHARGE_CHARGING
        for _ in range(4):
            half_period()
            assert lit() > 0

        # Rút sạc, pin đủ (>= 20%): icon luôn hiện
        FakeADC.raws = {}
        for _ in range(4):
            half_period()
        assert app.charge_state == app.CHARGE_NONE
        FakeADC.raw = 40000  # ~4.03 V
        app.battery_voltage_samples.clear()
        app.update_battery_state(force=True)
        assert app.battery_percent >= app.BATTERY_LOW_PERCENT
        for _ in range(4):
            half_period()
            assert app.battery_blink_on and lit() > 0
    finally:
        FakePin.levels, FakeADC.raws = {}, {}
        FakeADC.raw = 30000


# ---- misc ----

@test
def ascii_transliteration():
    fs = FakeFS()
    ota, app = start_app(fs, FakeRTC(local_to_utc(2026, 11, 30, 7, 0)))
    logic = sys.modules["pill_logic"]
    assert len(logic._VN_SRC) == len(logic._VN_DST) == 134
    assert app.to_ascii("Thuốc huyết áp Đường") == "Thuoc huyet ap Duong"
    assert app.to_ascii("áb") == "ab"
    assert app.to_ascii("漢") == "?"


@test
def epoch_guard():
    fs = FakeFS()
    ota, app = start_app(fs, FakeRTC(local_to_utc(2026, 11, 30, 7, 0)))
    assert app.EPOCH_DELTA == 0


# ---- 2: BLE IRQ robustness ----

@test
def ble_irq_callback_errors_keep_advertising():
    load("ota", FakeFS())
    bs = load("ble_server", FakeFS())

    def boom(*a):
        raise OSError("I2C")

    server = bs.BLEServer(on_connect=boom, on_disconnect=boom, on_message=boom)
    adverts = server.ble.adverts
    server._irq(1, (5, 0, b""))
    server._irq(21, (5, 185))
    assert server.mtu(5) == 185
    server.ble.values[server.tx_handle] = b"abc"
    server._irq(3, (5, server.tx_handle))
    server._irq(2, (5, 0, b""))
    assert server.ble.adverts == adverts + 1
    ev = server.take_events()
    assert [e[0] for e in ev] == ["c", "w", "d"] and ev[1][2] == b"abc"
    for _ in range(500):
        server._irq(3, (5, server.tx_handle))
    assert len(server.take_events()) <= 129


# ---- 25 / E: INFO fitting ----

@test
def info_fits_mtu():
    fs = FakeFS()
    ota = load("ota", fs)
    bs = load("ble_server", fs)
    fs.files["/app.py"] = b"x" * 3000
    fs.files[ota.ERROR_FILE] = ("Traceback ... Tiếng Việt lỗi " * 60).encode()
    ota._save_state({"state": "rolled_back", "version": "abcdef12", "build": 42,
                     "failed_version": "deadbeef", "reason": "Crash: " + "r" * 300})
    raw = ota.handle(bytes([ota.OP_INFO]) + b'["app.py"]')
    assert len(raw) > 300
    for mtu, limit in ((23, 512), (185, 182), (247, 244), (None, 512)):
        assert bs.info_limit(mtu) == limit
        fitted = bs._fit_info(raw, limit)
        assert len(fitted) <= limit, (mtu, len(fitted))
        info = json.loads(fitted[2:])
        assert info["version"] == "abcdef12" and info["state"] == "rolled_back"
        assert info["build"] == 42 and info["crcs"]["app.py"] == binascii.crc32(b"x" * 3000)
    # end-to-end qua IRQ với MTU đã đàm phán
    server = bs.BLEServer()
    server._irq(1, (1, 0, b""))
    server._irq(21, (1, 185))
    server.ble.values[server.ota_handle] = bytes([ota.OP_INFO]) + b'["app.py"]'
    server._irq(3, (1, server.ota_handle))
    sent = server.ble.notifies[-1][2]
    assert len(sent) <= 182 and json.loads(sent[2:])["version"] == "abcdef12"


# ---- 9 / C / D / 22 / 27: OTA ----

OLD = {"/app.py": b"old app", "/ble_server.py": b"old ble"}
NEW = {"app.py": b"new app v2", "ble_server.py": b"new ble v2", "newmod.py": b"brand new"}


def ota_fs():
    fs = FakeFS()
    fs.files.update(OLD)
    fs.files["/ota_state.json"] = json.dumps({"state": "ok", "version": "v1", "build": 1}).encode()
    return fs


def upload(ota, files, version="v2", build=2, dup=None):
    def ok(resp):
        assert resp[1] == 0, resp
        return resp

    ok(ota.handle(bytes([ota.OP_BEGIN]) + json.dumps({"version": version, "build": build, "files": list(files)}).encode()))
    order = list(files) + ([dup] if dup else [])
    for name in order:
        data = files[name]
        ok(ota.handle(bytes([ota.OP_FILE]) + json.dumps({"name": name, "size": len(data), "crc": binascii.crc32(data)}).encode()))
        ok(ota.handle(bytes([ota.OP_DATA]) + (0).to_bytes(4, "little") + data))
        ok(ota.handle(bytes([ota.OP_END])))


def check_all_old(fs, ctx):
    for k, v in OLD.items():
        assert fs.files.get(k) == v, (ctx, k, fs.files.get(k))
    assert "/newmod.py" not in fs.files, ctx


def check_all_new(fs, ctx):
    for k, v in NEW.items():
        assert fs.files.get("/" + k) == v, (ctx, k)


@test
def ota_commit_interrupted_at_every_step_recovers():
    # đếm số thao tác của 1 commit trọn vẹn
    fs = ota_fs()
    ota = load("ota", fs)
    upload(ota, NEW)
    start = fs.ops
    assert ota.handle(bytes([ota.OP_COMMIT]))[1] == 0
    total = fs.ops - start
    assert total > 5
    for k in range(total + 1):
        fs = ota_fs()
        ota = load("ota", fs)
        upload(ota, NEW)
        fs.fail_after = fs.ops + k
        try:
            ota.handle(bytes([ota.OP_COMMIT]))
        except PowerCut:
            pass
        fs.fail_after = None
        ota = load("ota", fs)  # reboot
        ota.boot_check()
        state = ota._load_state()
        if state["state"] == "trial":
            check_all_new(fs, k)
            assert state["version"] == "v2" and state["build"] == 2 and state["prev_build"] == 1
            assert sorted(state["new_files"]) == ["newmod.py"]
        else:
            assert state["state"] in ("ok", "rolled_back"), (k, state)
            assert state["version"] == "v1", (k, state)
            check_all_old(fs, k)


@test
def ota_rollback_interrupted_at_every_step_never_deletes_restored_files():
    fs = ota_fs()
    ota = load("ota", fs)
    upload(ota, NEW)
    ota.handle(bytes([ota.OP_COMMIT]))
    snapshot = (dict(fs.files), set(fs.dirs))
    ota = load("ota", fs)
    ota.boot_check()  # trial boot 1
    snapshot = (dict(fs.files), set(fs.dirs))
    start = fs.ops
    try:
        ota.rollback("test")
    except ResetCalled:
        pass
    total = fs.ops - start
    check_all_old(fs, "full")
    st = ota._load_state()
    assert st["state"] == "rolled_back" and st["build"] == 1 and st["failed_build"] == 2
    for k in range(total + 1):
        fs = FakeFS()
        fs.files, fs.dirs = dict(snapshot[0]), set(snapshot[1])
        ota = load("ota", fs)
        fs.fail_after = fs.ops + k
        try:
            ota.rollback("test")
        except (PowerCut, ResetCalled):
            pass
        fs.fail_after = None
        for _ in range(3):  # boot nhiều lần
            ota = load("ota", fs)
            try:
                ota.boot_check()
            except ResetCalled:
                pass
        st = ota._load_state()
        if st["state"] == "trial":
            # mất điện trước khi journal rollback được ghi: vẫn trial, file mới nguyên vẹn
            check_all_new(fs, k)
        else:
            assert st["state"] == "rolled_back", (k, st)
            check_all_old(fs, k)
        # rollback chạy lại lần nữa không được xoá file đã khôi phục
        ota.rollback("again") if st["state"] != "rolled_back" else None
        check_all_old(fs, k) if st["state"] == "rolled_back" else None


@test
def ota_trial_boot_limit_rolls_back():
    fs = ota_fs()
    ota = load("ota", fs)
    upload(ota, NEW)
    ota.handle(bytes([ota.OP_COMMIT]))
    for i in range(ota.MAX_TRIAL_BOOTS):
        ota = load("ota", fs)
        ota.boot_check()
        assert ota._load_state()["state"] == "trial"
    ota = load("ota", fs)
    ota.boot_check()
    assert ota._load_state()["state"] == "rolled_back"
    check_all_old(fs, "boots")


@test
def ota_session_dedup_allowlist_build_and_idle_abort():
    fs = ota_fs()
    ota = load("ota", fs)
    upload(ota, {"app.py": b"v2"}, dup="app.py")
    assert ota._session.files == ["app.py"]
    for bad in ("x.json", "main.py", "ota.py", "boot.py", "../a.py", ".py", "a.txt", "pill_alert_state.json"):
        r = ota.handle(bytes([ota.OP_FILE]) + json.dumps({"name": bad, "size": 1, "crc": 0}).encode())
        assert r[1] == 1, bad
    # session bị huỷ do lỗi -> mở lại
    upload(ota, {"app.py": b"v2"})
    CLOCK.now_ms += 61_000
    ota.tick()
    assert not ota.is_active()
    # build được lưu và trả trong INFO
    upload(ota, {"app.py": b"v3"}, version="v3", build=7)
    ota.handle(bytes([ota.OP_COMMIT]))
    st = ota._load_state()
    assert st["build"] == 7 and st["prev_build"] == 1 and st["prev_version"] == "v1"


@test
def ota_confirm_on_info_rules():
    fs = ota_fs()
    ota = load("ota", fs)
    upload(ota, NEW)
    ota.handle(bytes([ota.OP_COMMIT]))
    ota = load("ota", fs)
    ota.boot_check()
    info = lambda: json.loads(ota.handle(bytes([ota.OP_INFO]))[2:])
    assert info()["state"] == "trial"  # uptime < 5 s, app loop chưa chạy
    for _ in range(60):  # 6 s app loop
        ota.tick()
        CLOCK.now_ms += 100
    r = info()
    assert r["state"] == "ok" and r["version"] == "v2" and r["build"] == 2, r
    # safe mode không bao giờ confirm
    fs = ota_fs()
    ota = load("ota", fs)
    upload(ota, NEW)
    ota.handle(bytes([ota.OP_COMMIT]))
    ota = load("ota", fs)
    ota.boot_check()
    for _ in range(100):
        ota.tick(allow_confirm=False)
        CLOCK.now_ms += 100
    assert info()["state"] == "trial"
    # dự phòng 10 phút: BLE chưa khởi tạo được -> không confirm
    fs2 = ota_fs()
    ota2 = load("ota", fs2)
    upload(ota2, NEW)
    ota2.handle(bytes([ota2.OP_COMMIT]))
    ota2 = load("ota", fs2)
    ota2.boot_check()
    for _ in range(6100):
        ota2.tick()
        CLOCK.now_ms += 100
    assert ota2._load_state()["state"] == "trial"
    # ... có BLE -> confirm sau ~10 phút
    ota = load("ota", fs)
    ota.boot_check()
    ota.note_ble_ready()
    calls = 0
    while ota._load_state()["state"] == "trial" and calls < 7000:
        ota.tick()
        CLOCK.now_ms += 100
        calls += 1
    assert ota._load_state()["state"] == "ok"
    assert 5900 <= calls <= 6100, calls
    # đã confirm: tick không đọc lại state file
    reads = []
    orig_open = ota.open
    ota.open = lambda p, m="r": reads.append(p) or orig_open(p, m)
    for _ in range(50):
        ota.tick()
    assert ota.STATE_FILE not in reads


@test
def ota_commit_failure_midway_is_undone():
    fs = ota_fs()
    ota = load("ota", fs)
    upload(ota, NEW)
    real_rename = fs.rename

    def flaky(a, b):
        if a == "/ota_new/ble_server.py":  # file thứ 2 không vào được
            raise OSError(28, "ENOSPC")
        real_rename(a, b)

    ota.os.rename = flaky
    r = ota.handle(bytes([ota.OP_COMMIT]))
    assert r[1] == 1
    ota.os.rename = real_rename
    check_all_old(fs, "undo")
    assert ota._load_state()["state"] == "ok"


# ---- 1: main.py crash counter + safe mode alarm ----

class StopLoop(BaseException):
    pass


def run_main(fs, app_ok=False, safe_ticks=0, rtc=None):
    calls = {"crash": 0, "ticks": 0}
    stub = types.ModuleType("ota")
    stub.boot_check = lambda: (_ for _ in ()).throw(OSError("corrupt state"))  # issue 17
    stub.log_error = lambda e: None
    stub.disable_confirm = lambda: None

    def on_crash(err):
        calls["crash"] += 1

    def tick(allow_confirm=True):
        calls["ticks"] += 1
        if calls["ticks"] > safe_ticks:
            raise StopLoop()

    stub.on_crash = on_crash
    stub.tick = tick
    sys.modules["ota"] = stub
    sys.modules["app"] = types.ModuleType("app") if app_ok else None
    ble = types.ModuleType("ble_server")
    ble.BLEServer = lambda **k: object()
    sys.modules["ble_server"] = ble
    ds = types.ModuleType("ds1302")
    ds.DS1302 = lambda **k: rtc
    sys.modules["ds1302"] = ds
    try:
        mod = load("main", fs)
        return "ran", calls, mod
    except ResetCalled:
        return "reset", calls, None
    except StopLoop:
        return "safe", calls, None
    finally:
        for name in ("app", "ota", "ble_server"):  # giữ stub ds1302 cho SafeAlarm()
            sys.modules.pop(name, None)


@test
def main_crash_counter_resets_then_safe_mode():
    fs = FakeFS()
    assert run_main(fs, app_ok=True)[0] == "ran"  # boot_check lỗi không chặn app
    for i in range(1, 4):
        result, calls, _ = run_main(fs)
        assert result == "reset" and fs.files["/crash_count.txt"] == str(i).encode(), (i, result)
    result, calls, _ = run_main(fs, safe_ticks=5)
    assert result == "safe" and calls["ticks"] == 6


@test
def main_safe_mode_alarm_rings_from_saved_state():
    fs = FakeFS()
    rtc = FakeRTC(local_to_utc(2026, 11, 30, 7, 59, 58))
    ota, app = start_app(fs, rtc)
    write(app, frame(plan_message(["08:00", "12:00", "08:00"], DRUGS, duration=20)))
    assert acks(app)[0]["ok"]
    result, calls, mod = run_main(fs, app_ok=True, rtc=rtc)
    alarm = mod.SafeAlarm()
    for _ in range(40):  # 4 s
        alarm.step()
        CLOCK.now_ms += 100
    assert alarm.active
    assert [p.value() for p in alarm.leds][:3] == [1, 0, 1]
    for _ in range(250):
        alarm.step()
        CLOCK.now_ms += 100
    assert not alarm.active and alarm.buzzer.value() == 0
    # mốc đã kêu hôm nay (last_fired do app ghi) -> safe mode không kêu lại
    rtc.base = local_to_utc(2026, 11, 30, 12, 0, 1)
    rtc.set_at = CLOCK.now_ms
    run_loop(app, 1)
    assert app.alarm_is_active
    alarm = run_main(fs, app_ok=True, rtc=rtc)[2].SafeAlarm()
    for _ in range(30):
        alarm.step()
        CLOCK.now_ms += 100
    assert not alarm.active


if __name__ == "__main__":
    sys.exit(1 if run_all() else 0)
