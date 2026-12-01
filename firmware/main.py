# Launcher LÕI: không cập nhật qua OTA (chỉ nạp qua USB, nạp cùng ota.py).
#
# 1. ota.boot_check(): làm nốt commit/rollback dở dang; bản mới đang chạy thử
#    mà boot lỗi quá số lần -> rollback. Lỗi ở bước này không chặn app.
# 2. import app: chạy code chính (app.py).
# 3. App crash: đang chạy thử -> rollback về bản cũ. Không thì đếm số lần
#    crash liên tiếp (file /crash_count.txt, ota.tick() xoá sau 60 s chạy ổn)
#    và machine.reset() thử lại tối đa MAX_CRASH_RESETS lần; quá số lần thì
#    vào SAFE MODE: OLED báo lỗi, BLE chạy để nhận OTA sửa lỗi, và một vòng
#    alarm tối thiểu (buzzer + LED theo lịch đã lưu) để không bỏ lỡ giờ uống thuốc.

import time
import machine

CRASH_FILE = "/crash_count.txt"
MAX_CRASH_RESETS = 3
CRASH_RESET_DELAY_MS = 2000

try:
    import ota
except Exception as _ota_err:
    print("ota import failed:", _ota_err)
    ota = None


def _read_crash_count():
    try:
        with open(CRASH_FILE) as f:
            return int(f.read().strip() or 0)
    except Exception:
        return 0


def _write_crash_count(count):
    try:
        with open(CRASH_FILE, "w") as f:
            f.write(str(count))
    except Exception as err:
        print("Cannot write crash counter:", err)


if ota is not None:
    try:
        ota.boot_check()
    except Exception as _boot_err:
        print("OTA boot_check failed:", _boot_err)
        try:
            ota.log_error(_boot_err)
        except Exception:
            pass


# ---------- Safe mode: vòng alarm tối thiểu ----------
# Bản sao chân/định dạng state của app.py (main.py không được import app.py
# vì app.py chính là thứ vừa crash).
STATE_FILES = (
    "/pill_alert_state.json",
    "/pill_alert_state.json.tmp",
    "/pill_alert_state.json.bak",
)
SAFE_STATUS_LED_PIN = 15
SAFE_BUZZER_PIN = 16  # buzzer thụ động -> PWM
SAFE_BUZZER_FREQ = 3000
SAFE_BUZZER_VOLUME = 32768
SAFE_SLOT_LED_PINS = (6, 7, 8, 9, 13, 14)  # slot 1..6
SAFE_RTC_I2C = (1, 2, 3, 0x68)  # I2C id, SDA, SCL, địa chỉ DS3231
SAFE_PERIODS = ("morning", "noon", "evening")


class SafeAlarm:

    def __init__(self):
        import ujson
        from machine import Pin, I2C, PWM
        from ds3231 import DS3231

        state = None
        for path in STATE_FILES:
            try:
                with open(path) as f:
                    state = ujson.load(f)
                if isinstance(state, dict):
                    break
            except Exception:
                pass
            state = None
        if state is None:
            raise ValueError("no alarm state")

        new_periods = state.get("alarm_periods_by_text") or {}
        legacy_periods = state.get("alarm_period_by_text") or {}
        self.periods = {}
        for index, text in enumerate(state.get("alarm_time_texts") or []):
            periods = new_periods.get(text) or legacy_periods.get(text)
            if isinstance(periods, str):
                periods = [periods]
            if not isinstance(periods, list) or not periods:
                periods = [SAFE_PERIODS[index % 3]]
            self.periods[text] = periods
        self.slots = state.get("drug_slots") or []
        self.last_fired = state.get("last_fired") or {}
        duration = int(state.get("alarm_duration_ms") or 15000)
        self.duration_ms = max(1000, min(duration, 600000))
        self.offset_s = int(state.get("timezone_offset_minutes", 420)) * 60

        bus, sda, scl, addr = SAFE_RTC_I2C
        self.rtc = DS3231(I2C(bus, sda=Pin(sda), scl=Pin(scl), freq=400000), addr)
        if self.rtc.lost_power():
            raise ValueError("RTC not set")
        self.buzzer = PWM(Pin(SAFE_BUZZER_PIN))
        self.buzzer.freq(SAFE_BUZZER_FREQ)
        self.buzzer.duty_u16(0)
        self.status_led = Pin(SAFE_STATUS_LED_PIN, Pin.OUT, value=0)
        self.leds = [Pin(pin, Pin.OUT, value=0) for pin in SAFE_SLOT_LED_PINS]

        self.active = False
        self.started = 0
        self.toggled = 0
        self.level = 0
        self.last_key = None
        self.last_check = None

    def _buzz(self, level):
        if level:
            self.buzzer.freq(SAFE_BUZZER_FREQ)
            self.buzzer.duty_u16(SAFE_BUZZER_VOLUME)
        else:
            self.buzzer.duty_u16(0)

    def _off(self):
        self._buzz(0)
        self.status_led.value(0)
        for pin in self.leds:
            pin.value(0)
        self.level = 0

    def _start(self, periods, now):
        for index, pin in enumerate(self.leds):
            qty = 0
            if index < len(self.slots) and isinstance(self.slots[index], dict):
                for period in periods:
                    try:
                        qty += int(self.slots[index].get(period) or 0)
                    except Exception:
                        pass
            pin.value(1 if qty >= 1 else 0)
        self.active = True
        self.started = now
        self.toggled = now
        self.level = 1
        self.status_led.value(1)
        self._buzz(1)
        print("SAFE ALARM ON", periods)

    def step(self):
        now = time.ticks_ms()
        if self.active:
            if time.ticks_diff(now, self.started) >= self.duration_ms:
                self.active = False
                self._off()
            elif time.ticks_diff(now, self.toggled) >= 300:
                self.level = 0 if self.level else 1
                self._buzz(self.level)
                self.toggled = now

        # Đọc RTC mỗi giây là đủ
        if self.last_check is not None and time.ticks_diff(now, self.last_check) < 1000:
            return
        self.last_check = now
        try:
            dt = self.rtc.get_datetime()
        except Exception:
            return
        local = time.gmtime(
            time.mktime((dt[0], dt[1], dt[2], dt[3], dt[4], dt[5], 0, 0)) + self.offset_s
        )
        text = "{:02d}:{:02d}".format(local[3], local[4])
        day = "{:04d}-{:02d}-{:02d}".format(local[0], local[1], local[2])
        periods = self.periods.get(text)
        if not periods or self.active:
            return
        key = day + " " + text
        if key == self.last_key or self.last_fired.get(text) == day:
            return
        self.last_key = key
        self._start(periods, now)


def _show_safe_mode():
    try:
        from machine import Pin, I2C
        import sh1106

        # Chân OLED của bo mạch DS3231: I2C0, SDA GP4, SCL GP5
        oled = sh1106.SH1106_I2C(128, 64, I2C(0, sda=Pin(4), scl=Pin(5)))
        oled.flip(180)
        oled.fill(0)
        oled.text("SAFE MODE", 0, 0)
        oled.text("App error.", 0, 16)
        oled.text("Update firmware", 0, 32)
        oled.text("from the app", 0, 42)
        oled.show()
    except Exception as oled_err:
        print("Safe mode OLED failed:", oled_err)


def _safe_mode():
    print("SAFE MODE")

    if ota is not None:
        try:
            ota.disable_confirm()
        except Exception:
            pass

    _show_safe_mode()

    try:
        from ble_server import BLEServer

        BLEServer(name="PillAlert")
    except Exception as ble_err:
        if ota is not None:
            ota.log_error(ble_err)
        print("Safe mode BLE failed, use USB to recover")

    alarm = None
    try:
        alarm = SafeAlarm()
    except Exception as alarm_err:
        print("Safe mode alarm disabled:", alarm_err)

    while True:
        try:
            if ota is not None:
                ota.tick(allow_confirm=False)
        except Exception as tick_err:
            print("Safe mode tick failed:", tick_err)
        if alarm is not None:
            try:
                alarm.step()
            except Exception as step_err:
                print("Safe mode alarm failed:", step_err)
        time.sleep_ms(100)


try:
    import app  # noqa: F401  (app.py chạy vòng lặp chính khi import)
except Exception as err:
    if ota is not None:
        try:
            ota.on_crash(err)  # đang chạy thử -> rollback + reset (không quay lại)
        except Exception as crash_err:
            print("on_crash failed:", crash_err)

    crash_count = _read_crash_count() + 1
    _write_crash_count(crash_count)

    if crash_count <= MAX_CRASH_RESETS:
        # Lỗi thoáng qua (I2C, MemoryError do phân mảnh...) thường hết sau reset
        print("App crashed ({}/{}), resetting".format(crash_count, MAX_CRASH_RESETS))
        time.sleep_ms(CRASH_RESET_DELAY_MS)
        machine.reset()

    _safe_mode()
