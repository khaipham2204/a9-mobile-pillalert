from machine import Pin, I2C, ADC
import os
import sys
import gc
import time
import ujson
import ota
from ds1302 import DS1302
from pill_logic import (
    ACK_MAX_BYTES,
    DAY_PERIODS,
    DEFAULT_ALARM_DURATION_MS,
    DEFAULT_TIMEZONE_OFFSET_MINUTES,
    MAX_DRUG_SLOTS,
    RX_OVERFLOW,
    build_ack,
    build_alarm_plan,
    decode_ble_message,
    format_date,
    format_hhmm,
    normalize_drug_slots,
    plan_from_state,
    rx_check_idle,
    rx_feed,
    rx_reset,
    to_ascii,
    validate_duration_ms,
    validate_timezone_offset,
    to_int,
    minute_of_day,
    alarm_minutes_ago,
    alarm_day,
)

# Thư viện OTA được: lỗi import không được giết app (alarm vẫn phải chạy)
try:
    import sh1106
except Exception as _err:
    print("sh1106 import failed:", _err)
    sh1106 = None

try:
    from ble_server import BLEServer
except Exception as _err:
    print("ble_server import failed:", _err)
    BLEServer = None

# ---------- CONFIG ----------
# Build note: 2026-11-30 reliability (framing+ACK, alarm/RTC/state hardening)
SETTING_TIME = "SETTING_TIME"
SETTING_ALARM_TIME = "SETTING_ALARM_TIME"
STATE_FILE = "/pill_alert_state.json"
STATE_TMP_FILE = "/pill_alert_state.json.tmp"
STATE_BAK_FILE = "/pill_alert_state.json.bak"
OLED_Y_OFFSET = 4  # Biến toàn cục quy định tọa độ y bắt đầu cho OLED

# Chân theo sơ đồ Pillbox_new (Pico W):
# - OLED 1.3" SH1106: I2C1, SDA GP2, SCL GP3
# - RTC DS1302 (3 dây): CE/RST GP10, I/O GP11, SCLK GP12
# - Buzzer active 3V qua NPN S8050: GP15 (mức 1 = kêu)
# - 6 LED slot thuốc: slot 1..6 = GP6, GP7, GP8, GP9, GP13, GP14
# - Pin: GP26 đo điện áp pin, GP27 đo +5V của TP4056, GP28 = STDBY
#   (xem BATTERY_ADC_PIN / USB_IN_ADC_PIN / CHARGE_FULL_PIN)
# Mạch không có LED trạng thái riêng -> dùng LED onboard của Pico W: luôn
# sáng khi firmware đang chạy (kể cả lúc báo thức), tắt = board không chạy.
# (main.py có bản sao các chân buzzer/LED cho vòng alarm tối thiểu ở safe mode)
OLED_I2C_ID = 1
OLED_SDA_PIN = 2
OLED_SCL_PIN = 3
DISPLAY_RETRY_MS = 10_000  # OLED lỗi -> thử khởi tạo lại sau bấy nhiêu ms

DS1302_CE_PIN = 10
DS1302_IO_PIN = 11
DS1302_SCLK_PIN = 12
# Số lần đọc RTC hỏng liên tiếp (~10 lần/giây) trước khi báo lỗi trên OLED
RTC_ERROR_THRESHOLD = 30
# Giây đọc từ RTC không đổi quá lâu = dao động (thạch anh) không chạy: chip
# vẫn trả giờ hợp lệ nhưng đứng yên -> coi như đọc lỗi, dùng ticks_ms thay.
RTC_STALL_MS = 5000

LED_PIN = "LED"

# Định nghĩa các chân LED theo từng slot cụ thể
# Slot 1..6 = LED 1..6 = GP6, GP7, GP8, GP9, GP13, GP14 (xác nhận 16/12/2026).
# safe mode trong main.py dùng cùng thứ tự (SAFE_SLOT_LED_PINS).
SLOT1_LED_PIN = 6
SLOT2_LED_PIN = 7
SLOT3_LED_PIN = 8
SLOT4_LED_PIN = 9
SLOT5_LED_PIN = 13
SLOT6_LED_PIN = 14

# Thứ tự slot 1 đến slot 6, khớp với drug_slots[0..5]
PILL_SLOT_LED_PINS = (
    SLOT1_LED_PIN, SLOT2_LED_PIN, SLOT3_LED_PIN,
    SLOT4_LED_PIN, SLOT5_LED_PIN, SLOT6_LED_PIN,
)

BUZZER_PIN = 15
BUZZER_TOGGLE_INTERVAL_MS = 300
# Board khởi động lại trong vòng bấy nhiêu phút sau giờ alarm -> vẫn kêu bù
ALARM_CATCHUP_MINUTES = 5
MAX_PENDING_ALARMS = 6

# Pin LiPo đo qua cầu phân áp 2 điện trở bằng nhau (vd 100k + 100k) nối vào
# GP26 (ADC0, chân vật lý 31): khối MEASURE của bản vẽ (R1 + R2 100k, C1
# 104) lấy từ lưới 3.7v sau công tắc. Không được nối thẳng pin vào GP26 vì pin đầy
# ~4.2V trong khi ADC chỉ chịu tối đa 3.3V.
BATTERY_ADC_PIN = 26
BATTERY_VOLTAGE_DIVIDER = 2.0  # 2 điện trở bằng nhau -> chia đôi điện áp
BATTERY_READ_INTERVAL_MS = 5000  # đo mỗi 5s, không cần đo liên tục
# Pin dưới BATTERY_LOW_PERCENT (và không sạc) thì icon pin nhấp nháy:
# hiện BATTERY_BLINK_MS rồi ẩn BATTERY_BLINK_MS.
BATTERY_LOW_PERCENT = 20
BATTERY_BLINK_MS = 500
# Ngoài khoảng này = không có pin/cầu phân áp (chân ADC thả nổi) -> "không rõ"
BATTERY_MIN_PLAUSIBLE_V = 2.5
BATTERY_MAX_PLAUSIBLE_V = 4.5
# 16 mẫu trong 1 lần đo lệch nhau quá mức này = nhiễu/thả nổi -> "không rõ"
BATTERY_MAX_SPREAD_V = 0.4
BATTERY_AVERAGE_COUNT = 5  # trung bình trượt 5 lần đo (~25 s)

# Trạng thái sạc, đọc từ module sạc TP4056 (bản vẽ Pillbox_new rev B). Cổng
# type-C cấp điện thẳng vào TP4056, không đi qua VBUS của Pico, nên không
# dùng được chân báo VBUS của Pico W để biết đang sạc.
# - GP27 (ADC1, chân 32): điện áp +5V của TP4056 (chân 5 của U2, từ cổng
#   type-C) qua cầu phân áp R5 10k (trên) + R6 15k (dưới) -> 5V thành 3.0V.
#   Có điện sạc khi điện áp +5V > USB_IN_MIN_V.
# - GP28 (chân 34): chân STDBY của TP4056 (catot LED xanh "đầy") qua R7 4.7k.
#   Firmware bật điện trở kéo lên trong. STDBY = 0 khi đã sạc đầy.
#   (STDBY/CHRG chỉ có nghĩa khi TP4056 có điện, nên chỉ đọc STDBY khi có +5V.)
# Chưa hàn: GP27 thả nổi đo < 1V, GP28 kéo lên = 1 -> "không sạc".
# Đặt None để tắt từng phần.
USB_IN_ADC_PIN = 27
USB_IN_VOLTAGE_DIVIDER = (10 + 15) / 15  # (R5 + R6) / R6
USB_IN_MIN_V = 4.0
CHARGE_FULL_PIN = 28
CHARGE_READ_INTERVAL_MS = 1000

CHARGE_NONE = 0      # không cắm sạc
CHARGE_CHARGING = 1  # đang sạc
CHARGE_FULL = 2      # cắm sạc, pin đã đầy

# (điện áp, %) ước lượng cho LiPo 1 cell (3.7V danh định) khi xả nhẹ.
# Chỉnh lại bằng đồng hồ vạn năng nếu sai lệch nhiều.
BATTERY_LIPO_CURVE = (
    (4.20, 100), (4.15, 95), (4.11, 90), (4.08, 85), (4.02, 80),
    (3.98, 75), (3.95, 70), (3.91, 65), (3.87, 60), (3.85, 55),
    (3.84, 50), (3.82, 45), (3.80, 40), (3.79, 35), (3.77, 30),
    (3.75, 25), (3.73, 20), (3.71, 15), (3.69, 10), (3.61, 5),
    (3.27, 0),
)

LOOP_SLEEP_MS = 100
LOOP_ERROR_LOG_INTERVAL_MS = 30_000
# Lỗi liên tiếp ở phần alarm/BLE quá bấy nhiêu vòng -> để main.py xử lý
# (reset/safe mode). Đang chạy thử bản OTA thì ngưỡng thấp để rollback sớm.
MAX_CONSECUTIVE_LOOP_ERRORS = 300
MAX_TRIAL_LOOP_ERRORS = 10

# Kiểm tra epoch của MicroPython: rp2 >= 1.22 dùng 1970, bản cũ dùng 2000.
# Timestamp từ app là Unix (1970) nên bù chênh lệch nếu firmware dùng 2000.
EPOCH_2000_DELTA = 946684800
try:
    EPOCH_DELTA = 0 if time.gmtime(0)[0] == 1970 else EPOCH_2000_DELTA
except Exception:
    EPOCH_DELTA = 0
# Timestamp hợp lệ: 2020-01-01 .. 2099-12-31 (DS1302 chỉ lưu năm 2000-2099)
MIN_VALID_UNIX_SECONDS = 1577836800
MAX_VALID_UNIX_SECONDS = 4102444799

# ---------- OUTPUT ----------
led = Pin(LED_PIN, Pin.OUT, value=1)  # luôn sáng: board đang chạy
pill_slot_leds = [Pin(pin, Pin.OUT, value=0) for pin in PILL_SLOT_LED_PINS]
# Buzzer active: tự tạo âm, chỉ cần bật/tắt chân (không dùng PWM)
buzzer = Pin(BUZZER_PIN, Pin.OUT, value=0)


def buzzer_on():
    buzzer.value(1)


def buzzer_off():
    buzzer.value(0)


# ---------- LOG ----------
_last_error_log_ms = {}  # nơi lỗi -> ticks lần log gần nhất


def log_error(where, err, persist=True):
    """In lỗi; ghi file lỗi (ota.log_error) tối đa 1 lần / 30 s cho mỗi nơi
    lỗi để không spam USB/mòn flash khi lỗi lặp lại mỗi vòng."""

    now = time.ticks_ms()
    last = _last_error_log_ms.get(where)
    if last is not None and time.ticks_diff(now, last) < LOOP_ERROR_LOG_INTERVAL_MS:
        return
    _last_error_log_ms[where] = now
    print("Error in", where, ":", repr(err))
    if persist:
        try:
            ota.log_error(err)
        except Exception:
            pass


# ---------- OLED ----------
class _NullDisplay:
    """OLED hỏng/không có: mọi lệnh vẽ thành no-op để alarm vẫn chạy."""

    def __getattr__(self, name):
        return _noop


def _noop(*args, **kwargs):
    return None


oled = _NullDisplay()
display_ok = False
display_retry_at_ms = None


def init_display():
    global oled
    global display_ok
    global display_retry_at_ms
    global last_rendered_second

    try:
        if sh1106 is None:
            raise OSError("no sh1106 driver")
        if isinstance(oled, _NullDisplay):
            i2c = I2C(
                OLED_I2C_ID,
                sda=Pin(OLED_SDA_PIN),
                scl=Pin(OLED_SCL_PIN),
                freq=400000,
            )
            display = sh1106.SH1106_I2C(128, 64, i2c)
        else:
            # Dùng lại object cũ (không cấp phát framebuffer mới)
            display = oled
            display.init_display()
        display.flip(180)
        oled = display
        display_ok = True
        display_retry_at_ms = None
        last_rendered_second = -1
        request_render()
    except Exception as err:
        display_ok = False
        display_retry_at_ms = time.ticks_add(time.ticks_ms(), DISPLAY_RETRY_MS)
        log_error("display init", err, persist=False)


def _display_ready():
    if display_ok:
        return True
    if (
        display_retry_at_ms is not None
        and time.ticks_diff(time.ticks_ms(), display_retry_at_ms) < 0
    ):
        return False
    init_display()
    return display_ok


def _display_failed(err):
    global display_ok
    global display_retry_at_ms

    display_ok = False
    display_retry_at_ms = time.ticks_add(time.ticks_ms(), DISPLAY_RETRY_MS)
    log_error("display", err, persist=False)


# ---------- RTC ----------
rtc = DS1302(
    clk=DS1302_SCLK_PIN,
    dio=DS1302_IO_PIN,
    cs=DS1302_CE_PIN,
)

# ---------- BATTERY ----------
battery_adc = ADC(BATTERY_ADC_PIN)


def read_battery_voltage(samples=16):
    """Đọc điện áp pin thật (đã bù hệ số chia). Trả về (trung bình, độ lệch max-min)."""

    total = 0
    low = 65535
    high = 0
    for _ in range(samples):
        value = battery_adc.read_u16()
        total += value
        if value < low:
            low = value
        if value > high:
            high = value

    scale = 3.3 * BATTERY_VOLTAGE_DIVIDER / 65535
    return total / samples * scale, (high - low) * scale


def battery_voltage_to_percent(voltage):
    curve = BATTERY_LIPO_CURVE

    if voltage >= curve[0][0]:
        return 100
    if voltage <= curve[-1][0]:
        return 0

    for i in range(len(curve) - 1):
        v_hi, p_hi = curve[i]
        v_lo, p_lo = curve[i + 1]
        if v_lo <= voltage <= v_hi:
            return int(p_lo + (voltage - v_lo) / (v_hi - v_lo) * (p_hi - p_lo))

    return 0


battery_voltage_samples = []


def read_battery_percent():
    """% pin (trung bình trượt) hoặc None nếu không đo được/không hợp lý."""

    try:
        voltage, spread = read_battery_voltage()
    except Exception as err:
        print("Failed to read battery:", err)
        battery_voltage_samples.clear()
        return None

    if (
        voltage < BATTERY_MIN_PLAUSIBLE_V
        or voltage > BATTERY_MAX_PLAUSIBLE_V
        or spread > BATTERY_MAX_SPREAD_V
    ):
        # Chân thả nổi (chưa hàn cầu phân áp) hoặc nhiễu -> không hiện icon
        battery_voltage_samples.clear()
        return None

    battery_voltage_samples.append(voltage)
    if len(battery_voltage_samples) > BATTERY_AVERAGE_COUNT:
        del battery_voltage_samples[0]

    average = sum(battery_voltage_samples) / len(battery_voltage_samples)
    return battery_voltage_to_percent(average)


usb_in_adc = None
charge_full_pin = None
if USB_IN_ADC_PIN is not None:
    try:
        usb_in_adc = ADC(USB_IN_ADC_PIN)
    except Exception as err:
        print("USB-in sense unavailable:", err)
if CHARGE_FULL_PIN is not None:
    try:
        charge_full_pin = Pin(CHARGE_FULL_PIN, Pin.IN, Pin.PULL_UP)
    except Exception as err:
        print("Charge-full pin unavailable:", err)


# ADC của RP2040/RP2350 dùng chung 1 tụ lấy mẫu cho mọi kênh. Chân thả nổi
# (GP27 chưa hàn R5/R6) không có gì nạp/xả tụ nên đọc ra điện áp của kênh đọc
# trước đó - tức GP26 (~2.1-2.4 V khi pin đầy / cắm USB của Pico) -> từng bị
# coi là "đang sạc" và vẽ vỏ pin rỗng. Đọc kênh 4 (cảm biến nhiệt, ~0.7 V)
# ngay trước mỗi mẫu GP27 để xả tụ: chân thả nổi đọc ~0.7 V, cầu phân áp thật
# (trở kháng ~6k) vẫn nạp tụ đúng giá trị.
ADC_FLUSH_CHANNEL = 4
USB_IN_MAX_SPREAD_V = 0.6  # 8 mẫu lệch nhau hơn mức này = nhiễu/thả nổi

usb_in_flush_adc = None
if usb_in_adc is not None:
    try:
        usb_in_flush_adc = ADC(ADC_FLUSH_CHANNEL)
    except Exception as err:
        print("ADC flush channel unavailable:", err)


def read_usb_in_voltage(samples=8):
    """Điện áp +5V của TP4056 (đã bù hệ số chia). Trả về (trung bình, độ lệch)."""

    total = 0
    low = 65535
    high = 0
    for _ in range(samples):
        if usb_in_flush_adc is not None:
            usb_in_flush_adc.read_u16()
        value = usb_in_adc.read_u16()
        total += value
        if value < low:
            low = value
        if value > high:
            high = value
    scale = 3.3 * USB_IN_VOLTAGE_DIVIDER / 65535
    return total / samples * scale, (high - low) * scale


def read_charge_state():
    """CHARGE_NONE / CHARGE_CHARGING / CHARGE_FULL. Lỗi đọc -> CHARGE_NONE."""

    if usb_in_adc is None:
        return CHARGE_NONE
    try:
        voltage, spread = read_usb_in_voltage()
        if voltage < USB_IN_MIN_V or spread > USB_IN_MAX_SPREAD_V:
            return CHARGE_NONE
    except Exception as err:
        print("Failed to read USB-in:", err)
        return CHARGE_NONE

    if charge_full_pin is not None:
        try:
            if charge_full_pin.value() == 0:
                return CHARGE_FULL
        except Exception as err:
            print("Failed to read charge-full pin:", err)
    return CHARGE_CHARGING


# ---------- STATE ----------
is_connected = False

# True khi DS1302 đang giữ giờ tin cậy (đã từng SETTING_TIME và pin RTC
# chưa từng hết). Giờ thực tế đọc từ chip; chip đọc lỗi thì dùng giờ tốt
# gần nhất + ticks_ms.
clock_is_set = False
timezone_offset_minutes = DEFAULT_TIMEZONE_OFFSET_MINUTES
last_rendered_second = -1
render_requested = True

rtc_last_good_seconds = None   # epoch (của firmware) lần đọc RTC tốt gần nhất
rtc_last_good_ticks_ms = 0
rtc_fail_count = 0
rtc_error = False
rtc_seen_seconds = None        # giá trị giây RTC lần cuối thấy thay đổi
rtc_seen_ticks_ms = 0

alarm_times = []          # [(17, 30), (18, 0), ...] - đã sort, dùng để trigger/next-alarm
# Vị trí GỐC trong mảng "time" gửi lên quyết định buổi, vd time[0]=morning,
# time[1]=noon, time[2]=evening - bất kể sau đó có sort lại theo giờ hay không.
# Hai buổi cùng giờ -> cả hai buổi: {"HH:MM": ["morning", "noon"]}
alarm_periods_by_text = {}
alarm_duration_ms = DEFAULT_ALARM_DURATION_MS
# Ngày (giờ địa phương) mỗi mốc đã kêu: {"HH:MM": "YYYY-MM-DD"}. Lưu xuống
# flash để reboot trong phút alarm không kêu lại, reboot qua phút alarm thì
# kêu bù (trong ALARM_CATCHUP_MINUTES).
alarm_last_fired = {}
alarm_is_active = False
alarm_started_at_ticks_ms = 0
last_buzzer_toggle_ms = 0
buzzer_level = 0
current_alarm_periods = []  # các buổi của alarm đang kêu
pending_alarms = []         # alarm đến hạn khi alarm khác đang kêu -> kêu tiếp sau

battery_percent = None  # None = chưa đo được / không rõ
last_battery_read_ms = None
charge_state = CHARGE_NONE
battery_blink_on = True  # pha nhấp nháy của icon pin khi pin yếu
last_charge_read_ms = None

# Nhãn hiển thị cho dòng thông báo trên OLED (rút gọn để vừa 16 ký tự/dòng)
DAY_PERIOD_LABELS = {
    "morning": "morning",
    "noon": "noon",
    "evening": "evening",
}
DAY_PERIOD_SHORT_LABELS = {
    "morning": "morn",
    "noon": "noon",
    "evening": "eve",
}

# [{"name": "Drug #1", "morning": 3, "noon": 1, "evening": 1}, ...]
drug_slots = []

# True khi STATE_FILE hiện tại là bản tốt (đọc được lúc boot hoặc do mình ghi)
# -> được phép chuyển nó thành .bak trước khi ghi bản mới.
state_file_good = False

ble = None


def set_outputs_off():
    global buzzer_level

    led.value(1)  # LED onboard luôn sáng, chỉ tắt LED slot/buzzer
    for slot_led in pill_slot_leds:
        slot_led.value(0)
    buzzer_off()
    buzzer_level = 0


def slot_quantity(slot, periods):
    total = 0
    for period in periods:
        total += slot.get(period, 0)
    return total


def update_pill_slot_leds(periods):
    """Bật LED của slot có thuốc (số lượng >= 1) ở BẤT KỲ buổi nào của alarm."""

    for index, slot_led in enumerate(pill_slot_leds):
        qty = slot_quantity(drug_slots[index], periods) if index < len(drug_slots) else 0
        slot_led.value(1 if qty >= 1 else 0)


# Dòng đầu: tên hộp ("PillAlert-F3:26") bên trái, 1 icon pin bên phải.
# - Dùng pin: ruột được tô theo pixel tỉ lệ với % pin.
# - Đang sạc: chỉ vẽ vỏ pin + tia sét ở giữa, không tô ruột (lúc sạc điện áp
#   pin bị đẩy lên nên % đo được không đúng).
# - Sạc đầy (vẫn cắm sạc): ruột tô kín, dấu tick khoét ở giữa.
#
#   ######################    ######################    ######################
#   #                    #    #                    #    #                    #
#   # ##########         ###  #          ##        ###  # ###########.###### ###
#   # ##########         ###  #         ##         ###  # ##########..###### ###
#   # ##########         ###  #        ####        ###  # #####.###..####### ###
#   # ##########         ###  #         ##         ###  # #####..#..######## ###
#   # ##########         ###  #        ##          ###  # ######...######### ###
#   #                    #    #                    #    #                    #
#   ######################    ######################    ######################
#        đang dùng pin               đang sạc                  sạc đầy
# Tên hộp trên LCD; có BLE thì thêm 4 ký tự cuối MAC (xem set_header_mac)
HEADER_NAME = "PillAlert"
header_title = HEADER_NAME
# Font 8x8 vẽ thường thì 15 ký tự = 120px, đè lên icon pin -> vẽ sít lại
HEADER_CHAR_W = 7
HEADER_NARROW_CHARS = "il:"  # nét chỉ nằm giữa ô 8px
HEADER_NARROW_CHAR_W = 5
OLED_WIDTH = 128
BATTERY_ICON_BODY_W = 22    # px, thân pin (gồm viền)
BATTERY_ICON_H = 9          # px; dòng nội dung kế tiếp cách 10px nên còn 1px trống
BATTERY_ICON_NUB_W = 2      # px, cực dương
BATTERY_ICON_NUB_H = 5      # px
# Ruột: cách viền 1px mỗi bên -> rộng = thân - 2 viền - 2 khe
BATTERY_ICON_INNER_W = BATTERY_ICON_BODY_W - 4
BATTERY_ICON_INNER_H = BATTERY_ICON_H - 4
BATTERY_ICON_W = BATTERY_ICON_BODY_W + BATTERY_ICON_NUB_W
# Tia sét nằm giữa thân pin, cách viền trên/dưới 1px
CHARGE_BOLT = (
    "..##",
    ".##.",
    "####",
    ".##.",
    "##..",
)
# Dấu tick (pixel tắt) khoét giữa ruột đã tô kín khi sạc đầy
FULL_CHECK = (
    "......#",
    ".....##",
    "#...##.",
    "##.##..",
    ".###...",
)
CHARGE_BOLT_W = len(CHARGE_BOLT[0])
CHARGE_BOLT_H = len(CHARGE_BOLT)
# Dòng chữ đầu tiên (y=OLED_Y_OFFSET) dành cho header, nội dung bắt đầu từ dòng 2
BATTERY_ROW_Y = OLED_Y_OFFSET


def draw_battery_icon(x, y, fill_px):
    oled.rect(x, y, BATTERY_ICON_BODY_W, BATTERY_ICON_H, 1)
    oled.fill_rect(
        x + BATTERY_ICON_BODY_W,
        y + (BATTERY_ICON_H - BATTERY_ICON_NUB_H) // 2,
        BATTERY_ICON_NUB_W,
        BATTERY_ICON_NUB_H,
        1,
    )
    if fill_px > 0:
        oled.fill_rect(x + 2, y + 2, fill_px, BATTERY_ICON_INNER_H, 1)


def draw_bitmap_centered(x, y, bitmap, color):
    """Vẽ bitmap ("#" = pixel) vào giữa thân pin có góc trái trên (x, y)."""

    x += (BATTERY_ICON_BODY_W - len(bitmap[0])) // 2
    y += (BATTERY_ICON_H - len(bitmap)) // 2
    for row, bits in enumerate(bitmap):
        for col, bit in enumerate(bits):
            if bit == "#":
                oled.pixel(x + col, y + row, color)


def battery_is_low():
    """Pin yếu = đang dùng pin (không sạc) và % đo được dưới ngưỡng."""

    return (
        charge_state == CHARGE_NONE
        and battery_percent is not None
        and battery_percent < BATTERY_LOW_PERCENT
    )


def update_battery_blink(now_ticks):
    """Đổi pha nhấp nháy mỗi BATTERY_BLINK_MS khi pin yếu và vẽ lại màn hình.
    Hết pin yếu thì đưa icon về trạng thái hiện."""

    global battery_blink_on

    if battery_is_low():
        phase = (now_ticks // BATTERY_BLINK_MS) % 2 == 0
    else:
        phase = True

    if phase != battery_blink_on:
        battery_blink_on = phase
        request_render()


def draw_battery_row(y=BATTERY_ROW_Y):
    """Vẽ 1 icon pin theo charge_state / battery_percent (xem hình ở trên).
    Đang sạc hay sạc đầy thì vẽ kể cả khi chưa đo được % pin. Dùng pin mà
    chưa đo được % (chưa hàn cầu phân áp/nhiễu) thì ẩn icon."""

    x = OLED_WIDTH - BATTERY_ICON_W  # căn phải

    if charge_state == CHARGE_CHARGING:
        draw_battery_icon(x, y, 0)
        draw_bitmap_centered(x, y, CHARGE_BOLT, 1)
        return

    if charge_state == CHARGE_FULL:
        draw_battery_icon(x, y, BATTERY_ICON_INNER_W)
        draw_bitmap_centered(x, y, FULL_CHECK, 0)
        return

    if battery_percent is None:
        return

    if battery_is_low() and not battery_blink_on:
        return  # pin yếu: pha tắt của nhấp nháy

    percent = max(0, min(100, battery_percent))
    filled_px = (percent * BATTERY_ICON_INNER_W + 50) // 100
    # pin còn >0% thì vẫn hiện ít nhất 1 vạch
    if percent > 0 and filled_px == 0:
        filled_px = 1
    draw_battery_icon(x, y, filled_px)


def set_header_mac(mac):
    """Tên trên LCD = PillAlert-XX:YY, XX:YY là 2 byte cuối MAC Bluetooth
    (trùng địa chỉ app hiện trong danh sách thiết bị)."""

    global header_title

    header_title = "{}-{:02X}:{:02X}".format(HEADER_NAME, mac[-2], mac[-1])
    request_render()


def draw_header():
    """Dòng đầu: tên hộp bên trái, pin bên phải."""

    x = 0
    for char in header_title:
        if char in HEADER_NARROW_CHARS:
            oled.text(char, x - 1, BATTERY_ROW_Y)
            x += HEADER_NARROW_CHAR_W
        else:
            oled.text(char, x, BATTERY_ROW_Y)
            x += HEADER_CHAR_W
    draw_battery_row()


def show_message(msg, show_battery=False):
    """show_battery=True: dòng đầu là header (PillAlert + pin), msg bắt đầu từ dòng 2.

    Không bao giờ raise: OLED lỗi I2C chỉ được ghi log và thử lại sau."""

    if not _display_ready():
        return

    try:
        oled.fill(0)

        msg = str(msg)
        msg = msg.replace("\r\n", "\n")
        msg = msg.replace("\\n", "\n")

        lines = msg.split("\n")

        y = OLED_Y_OFFSET
        max_lines = 6
        if show_battery:
            draw_header()
            y = OLED_Y_OFFSET + 10
            max_lines = 5

        for line in lines[:max_lines]:
            oled.text(to_ascii(line)[:16], 0, y)
            y += 10

        oled.show()
    except Exception as err:
        _display_failed(err)


def show_waiting():
    show_message("\nWaiting...", show_battery=True)


def request_render():
    global render_requested
    render_requested = True


# ---------- TIME ----------


def _rtc_tuple_to_seconds(dt):
    year, month, day, hour, minute, second = dt[0], dt[1], dt[2], dt[3], dt[4], dt[5]
    return time.mktime((year, month, day, hour, minute, second, 0, 0))


def read_utc_seconds():
    """Giây UTC (epoch của firmware) từ DS1302. Đọc lỗi -> giờ tốt gần nhất +
    ticks_ms; chưa từng đọc được -> None."""

    global rtc_last_good_seconds
    global rtc_last_good_ticks_ms
    global rtc_fail_count
    global rtc_error
    global rtc_seen_seconds
    global rtc_seen_ticks_ms

    now_ticks = time.ticks_ms()
    try:
        seconds = _rtc_tuple_to_seconds(rtc.get_datetime())
        if seconds != rtc_seen_seconds:
            rtc_seen_seconds = seconds
            rtc_seen_ticks_ms = now_ticks
        elif time.ticks_diff(now_ticks, rtc_seen_ticks_ms) > RTC_STALL_MS:
            raise OSError("RTC clock not running (stuck at %d)" % seconds)
    except Exception as err:
        rtc_fail_count += 1
        if rtc_fail_count >= RTC_ERROR_THRESHOLD and not rtc_error:
            rtc_error = True
            request_render()
            log_error("rtc", err)
        if rtc_last_good_seconds is None:
            return None
        return rtc_last_good_seconds + time.ticks_diff(now_ticks, rtc_last_good_ticks_ms) // 1000

    # Neo tại lúc giây này xuất hiện lần đầu (không phải lần đọc mới nhất):
    # nếu chip đứng giây, giờ dự phòng vẫn chạy đúng từ thời điểm đó.
    rtc_last_good_seconds = rtc_seen_seconds
    rtc_last_good_ticks_ms = rtc_seen_ticks_ms
    rtc_fail_count = 0
    if rtc_error:
        rtc_error = False
        request_render()
    return seconds


def read_local_seconds():
    """Giây giờ địa phương hiện tại hoặc None nếu chưa có giờ tin cậy."""

    if not clock_is_set:
        return None
    utc_seconds = read_utc_seconds()
    if utc_seconds is None:
        return None
    return utc_seconds + timezone_offset_minutes * 60


def get_local_datetime():
    local_seconds = read_local_seconds()
    if local_seconds is None:
        raise OSError("Clock not available")
    return time.gmtime(local_seconds)


def set_board_time(timestamp_ms, offset_minutes=None):
    global clock_is_set
    global timezone_offset_minutes
    global last_rendered_second
    global rtc_last_good_seconds
    global rtc_last_good_ticks_ms
    global rtc_seen_seconds

    # Kiểm tra hết trước khi ghi bất cứ thứ gì
    if timestamp_ms is None:
        raise ValueError("Missing timestamp")

    timestamp_ms = to_int(timestamp_ms, "timestamp")
    unix_seconds = timestamp_ms // 1000

    if not MIN_VALID_UNIX_SECONDS <= unix_seconds <= MAX_VALID_UNIX_SECONDS:
        raise ValueError("Invalid timestamp")

    offset_minutes = validate_timezone_offset(offset_minutes)

    # DS1302 lưu giờ UTC (dạng lịch), offset múi giờ chỉ áp dụng lúc hiển thị.
    board_seconds = unix_seconds - EPOCH_DELTA
    year, month, day, hour, minute, second, weekday, _ = time.gmtime(board_seconds)
    rtc_write_error = None
    try:
        rtc.set_datetime((year, month, day, hour, minute, second, weekday + 1))
        rtc.clear_lost_power_flag()
        # Đọc lại để chắc chip đã nhận giờ (bit-bang có thể ghi hỏng)
        read_back = _rtc_tuple_to_seconds(rtc.get_datetime())
        if abs(read_back - board_seconds) > 2:
            rtc_write_error = "RTC write mismatch"
    except Exception as err:
        rtc_write_error = "RTC write failed: {}".format(err)

    # Kể cả khi RTC hỏng: dùng giờ điện thoại + ticks_ms cho tới lần reboot sau
    rtc_last_good_seconds = board_seconds
    rtc_last_good_ticks_ms = time.ticks_ms()
    rtc_seen_seconds = None  # giờ mới: tính lại thời gian đứng giây từ đầu
    clock_is_set = True
    last_rendered_second = -1
    request_render()

    print(
        "Clock synchronized:",
        timestamp_ms,
        "offset:",
        offset_minutes,
    )

    # Chỉ ghi flash khi offset thực sự đổi
    # (lưu flash lỗi: vẫn dùng offset mới trong RAM vì giờ đã được đặt, báo ok:false)
    if offset_minutes is not None and offset_minutes != timezone_offset_minutes:
        timezone_offset_minutes = offset_minutes
        if not save_persisted_state():
            raise OSError("Failed to save state")

    if rtc_write_error:
        raise OSError(rtc_write_error)


def set_alarm_times(values, duration_seconds=None, drugslot_values=None, offset_minutes=None):
    """Kiểm tra TOÀN BỘ kế hoạch vào biến cục bộ rồi mới gán một lượt: kế
    hoạch sai không được áp dụng một phần (và trả ACK ok:false)."""

    global alarm_times
    global alarm_periods_by_text
    global alarm_duration_ms
    global drug_slots
    global timezone_offset_minutes
    global alarm_last_fired
    global last_rendered_second

    new_times, new_periods = build_alarm_plan(values)

    new_duration_ms = alarm_duration_ms
    if duration_seconds is not None:
        new_duration_ms = validate_duration_ms(duration_seconds)

    new_drug_slots = drug_slots
    if drugslot_values is not None:
        new_drug_slots = normalize_drug_slots(drugslot_values)

    new_offset = validate_timezone_offset(offset_minutes)
    if new_offset is None:
        new_offset = timezone_offset_minutes

    # Mốc MỚI thêm vào mà giờ đã qua (trong cửa sổ kêu bù) thì không kêu bù
    # ngay lúc lưu; mốc trùng phút hiện tại vẫn kêu như trước. Mốc cũ đã kêu
    # hôm nay giữ nguyên alarm_last_fired -> lưu lại trong phút alarm không kêu lại.
    new_last_fired = dict(alarm_last_fired)
    if clock_is_set:
        utc_seconds = read_utc_seconds()
        if utc_seconds is not None:
            local_seconds = utc_seconds + new_offset * 60
            now_minutes = minute_of_day(local_seconds)
            for hour, minute in new_times:
                if (hour, minute) in alarm_times:
                    continue
                diff = alarm_minutes_ago(hour, minute, now_minutes)
                if 0 < diff < ALARM_CATCHUP_MINUTES:
                    new_last_fired[format_hhmm(hour, minute)] = alarm_day(diff, local_seconds)

    old = (
        alarm_times, alarm_periods_by_text, alarm_duration_ms,
        drug_slots, timezone_offset_minutes, alarm_last_fired,
    )

    alarm_times = new_times
    alarm_periods_by_text = new_periods
    alarm_duration_ms = new_duration_ms
    drug_slots = new_drug_slots
    timezone_offset_minutes = new_offset
    alarm_last_fired = new_last_fired

    if not save_persisted_state():
        (
            alarm_times, alarm_periods_by_text, alarm_duration_ms,
            drug_slots, timezone_offset_minutes, alarm_last_fired,
        ) = old
        raise OSError("Failed to save state")

    last_rendered_second = -1
    request_render()

    print(
        "Alarm times updated:",
        [format_hhmm(hour, minute) for hour, minute in alarm_times],
        "periods:",
        alarm_periods_by_text,
        "duration_ms:",
        alarm_duration_ms,
        "drug_slots:",
        len(drug_slots),
    )


# ---------- PERSISTED STATE ----------

def _replace_file(src, dst):
    try:
        os.rename(src, dst)
    except OSError:
        try:
            os.remove(dst)
        except OSError:
            pass
        os.rename(src, dst)


def _read_state_file(path):
    try:
        with open(path, "r") as f:
            state = ujson.load(f)
        return state if isinstance(state, dict) else None
    except Exception:
        return None


def load_persisted_state():
    """Đọc lại alarm/drugslot đã lưu và kiểm tra giờ RTC để không mất dữ liệu
    sau khi reload/mất điện.

    Thử lần lượt: file chính -> file tạm (mất điện giữa 2 lần rename) -> .bak.
    File hỏng thì dùng mặc định nhưng KHÔNG ghi đè .bak tốt (state_file_good).

    Lưu ý: giờ thực tế do DS1302 giữ (có pin backup riêng) nên vẫn đúng qua
    các lần mất điện của board, miễn pin RTC còn sống. Nếu pin RTC hết/chưa
    lắp, chip tự báo qua cờ CH/byte RAM và board coi như chưa từng SETTING_TIME.
    """

    global clock_is_set
    global timezone_offset_minutes
    global alarm_times
    global alarm_periods_by_text
    global alarm_duration_ms
    global drug_slots
    global alarm_last_fired
    global state_file_good

    try:
        clock_is_set = not rtc.lost_power()
    except Exception as err:
        print("Failed to read RTC status:", err)
        clock_is_set = False

    for path in (STATE_FILE, STATE_TMP_FILE, STATE_BAK_FILE):
        state = _read_state_file(path)
        if state is None:
            continue
        try:
            plan = plan_from_state(state)
        except Exception as err:
            print("Invalid persisted state in", path, ":", err)
            continue

        (
            alarm_times, alarm_periods_by_text, alarm_duration_ms,
            drug_slots, timezone_offset_minutes, alarm_last_fired,
        ) = plan
        state_file_good = path == STATE_FILE
        print("Loaded persisted state from", path)
        return True

    print("No persisted state found, using defaults")
    return False


def save_persisted_state():
    """Ghi file tạm rồi rename (không bao giờ để file chính bị cắt dở). Trả về True/False."""

    global state_file_good

    state = {
        "alarm_time_texts": [
            format_hhmm(hour, minute) for hour, minute in alarm_times
        ],
        # Định dạng cũ (1 buổi/mốc) giữ lại để firmware cũ (sau rollback) đọc được
        "alarm_period_by_text": {
            text: periods[0] for text, periods in alarm_periods_by_text.items() if periods
        },
        "alarm_periods_by_text": alarm_periods_by_text,
        "alarm_duration_ms": alarm_duration_ms,
        "drug_slots": drug_slots,
        "timezone_offset_minutes": timezone_offset_minutes,
        "last_fired": alarm_last_fired,
    }

    try:
        with open(STATE_TMP_FILE, "w") as f:
            ujson.dump(state, f)
        if state_file_good:
            try:
                _replace_file(STATE_FILE, STATE_BAK_FILE)
            except OSError:
                pass
        _replace_file(STATE_TMP_FILE, STATE_FILE)
        state_file_good = True
        print("State saved")
        return True
    except Exception as err:
        log_error("save state", err)
        return False


# ---------- ALARM ----------

def get_next_alarm_text(hour, minute):
    if not alarm_times:
        return "--:--"

    now_minutes = hour * 60 + minute

    # Chỉ lấy mốc nằm SAU phút hiện tại.
    # Mốc bằng giờ/phút hiện tại đã hoặc đang được xử lý bởi alarm,
    # nên không được tiếp tục hiển thị là "Next" sau khi alarm tắt.
    for alarm_hour, alarm_minute in alarm_times:
        alarm_minutes = alarm_hour * 60 + alarm_minute
        if alarm_minutes > now_minutes:
            return format_hhmm(alarm_hour, alarm_minute)

    # Tất cả alarm hôm nay đã qua, lấy alarm đầu tiên của ngày mai.
    return format_hhmm(*alarm_times[0])


def periods_for_alarm(hour, minute):
    text = format_hhmm(hour, minute)
    periods = alarm_periods_by_text.get(text)
    if periods:
        return list(periods)
    # Thiếu thông tin buổi (state rất cũ) -> theo vị trí sau khi sort
    if (hour, minute) in alarm_times:
        return [DAY_PERIODS[alarm_times.index((hour, minute)) % len(DAY_PERIODS)]]
    return []


def find_due_alarms(local_seconds):
    """[(hour, minute, ngày)] các mốc đến hạn (trong cửa sổ kêu bù) chưa kêu."""

    due = []
    now_minutes = minute_of_day(local_seconds)
    for hour, minute in alarm_times:
        diff = alarm_minutes_ago(hour, minute, now_minutes)
        if diff >= ALARM_CATCHUP_MINUTES:
            continue
        day = alarm_day(diff, local_seconds)
        if alarm_last_fired.get(format_hhmm(hour, minute)) == day:
            continue
        due.append((hour, minute, day))
    return due


def _prune_last_fired(local_seconds):
    keep = (
        format_date(time.gmtime(local_seconds)),
        format_date(time.gmtime(local_seconds - 24 * 3600)),
    )
    for text in list(alarm_last_fired.keys()):
        if alarm_last_fired[text] not in keep:
            del alarm_last_fired[text]


def start_alarm(periods, now_ticks):
    global alarm_is_active
    global alarm_started_at_ticks_ms
    global last_buzzer_toggle_ms
    global buzzer_level
    global last_rendered_second
    global current_alarm_periods

    alarm_is_active = True
    alarm_started_at_ticks_ms = now_ticks
    last_buzzer_toggle_ms = now_ticks
    current_alarm_periods = periods
    buzzer_level = 1
    led.value(1)
    buzzer_on()
    update_pill_slot_leds(periods)
    last_rendered_second = -1
    request_render()

    print(
        "ALARM ON - duration_ms:", alarm_duration_ms,
        "periods:", periods,
    )


def stop_alarm():
    global alarm_is_active
    global current_alarm_periods
    global last_rendered_second

    alarm_is_active = False
    current_alarm_periods = []
    set_outputs_off()
    last_rendered_second = -1
    request_render()
    print("ALARM OFF - duration reached")


def update_alarm_outputs(local_seconds=None):
    """Chạy buzzer/LED. Không phụ thuộc OLED (chỉ request_render)."""

    global last_buzzer_toggle_ms
    global buzzer_level

    now_ticks = time.ticks_ms()

    if alarm_is_active:
        elapsed_ms = time.ticks_diff(now_ticks, alarm_started_at_ticks_ms)
        if elapsed_ms >= alarm_duration_ms:
            stop_alarm()
            if pending_alarms:
                start_alarm(pending_alarms.pop(0), now_ticks)
        else:
            # LED sáng liên tục, buzzer kêu ngắt quãng.
            led.value(1)
            if time.ticks_diff(now_ticks, last_buzzer_toggle_ms) >= BUZZER_TOGGLE_INTERVAL_MS:
                buzzer_level = 0 if buzzer_level else 1
                if buzzer_level:
                    buzzer_on()
                else:
                    buzzer_off()
                last_buzzer_toggle_ms = now_ticks
    else:
        set_outputs_off()

    if not clock_is_set or local_seconds is None or not alarm_times:
        return

    due = find_due_alarms(local_seconds)
    if not due:
        return

    # Mỗi mốc chỉ kêu 1 lần/ngày: ghi nhớ (và lưu flash) TRƯỚC khi kêu
    periods = []
    for hour, minute, day in due:
        alarm_last_fired[format_hhmm(hour, minute)] = day
        for period in periods_for_alarm(hour, minute):
            if period not in periods:
                periods.append(period)
    _prune_last_fired(local_seconds)
    save_persisted_state()

    if alarm_is_active:
        # Không làm mất alarm thứ hai: kêu tiếp khi alarm hiện tại hết giờ
        if len(pending_alarms) < MAX_PENDING_ALARMS:
            pending_alarms.append(periods)
        print("ALARM queued - periods:", periods)
    else:
        start_alarm(periods, now_ticks)


def update_battery_state(force=False):
    """Đọc lại trạng thái sạc mỗi CHARGE_READ_INTERVAL_MS và % pin mỗi
    BATTERY_READ_INTERVAL_MS. Bỏ qua đo % khi buzzer/alarm đang chạy (sụt áp
    do buzzer làm sai số đo)."""

    global battery_percent
    global last_battery_read_ms
    global charge_state
    global last_charge_read_ms

    now_ticks = time.ticks_ms()

    if (
        force
        or last_charge_read_ms is None
        or time.ticks_diff(now_ticks, last_charge_read_ms) >= CHARGE_READ_INTERVAL_MS
    ):
        last_charge_read_ms = now_ticks
        state = read_charge_state()
        if state != charge_state:
            charge_state = state
            request_render()

    update_battery_blink(now_ticks)

    if (
        not force
        and last_battery_read_ms is not None
        and time.ticks_diff(now_ticks, last_battery_read_ms) < BATTERY_READ_INTERVAL_MS
    ):
        return

    if alarm_is_active or buzzer_level:
        return

    last_battery_read_ms = now_ticks
    new_percent = read_battery_percent()
    if new_percent != battery_percent:
        battery_percent = new_percent
        request_render()


OLED_LINE_WIDTH = 16
DRUG_SLOTS_PER_ROW = 2
# Mỗi ô "<tên>:<số viên>" chiếm bao nhiêu ký tự trên 1 dòng (có 1 khoảng
# trắng ngăn cách giữa các ô), để 2 thuốc/hàng không tràn dòng OLED.
DRUG_CELL_WIDTH = (OLED_LINE_WIDTH - (DRUG_SLOTS_PER_ROW - 1)) // DRUG_SLOTS_PER_ROW


def smart_truncate(text, width):
    """Cắt ngắn nhưng giữ lại phần đầu + phần cuối (thường chứa số/ký hiệu
    phân biệt như 'Drug #1' vs 'Drug #2'), thay vì cắt thẳng từ đầu."""

    text = text.strip()

    if len(text) <= width or width <= 0:
        return text[:width] if width > 0 else ""

    if width == 1:
        return text[-1:]

    head_len = width - (width // 2)
    tail_len = width - head_len

    return text[:head_len] + text[-tail_len:]


def format_drug_cell(slot, periods, width):
    # Chuyển về ASCII TRƯỚC khi cắt để đếm đúng số ký tự trên OLED
    name = to_ascii(slot.get("name", ""))
    qty = slot_quantity(slot, periods)
    suffix = ":{}".format(qty)

    max_name_len = max(1, width - len(suffix))
    trimmed_name = smart_truncate(name, max_name_len)

    return "{}{}".format(trimmed_name, suffix)


def build_drug_slot_lines(periods):
    """Ghép DRUG_SLOTS_PER_ROW thuốc / hàng để không tràn màn hình OLED."""

    lines = []
    slots = drug_slots[:MAX_DRUG_SLOTS]

    for i in range(0, len(slots), DRUG_SLOTS_PER_ROW):
        row_slots = slots[i:i + DRUG_SLOTS_PER_ROW]
        cells = [
            format_drug_cell(slot, periods, DRUG_CELL_WIDTH)
            for slot in row_slots
        ]
        lines.append(" ".join(cells))

    return lines


def alarm_period_label(periods):
    if len(periods) == 1:
        return DAY_PERIOD_LABELS.get(periods[0], "your")
    if not periods:
        return "your"
    return "+".join(DAY_PERIOD_SHORT_LABELS.get(p, p) for p in periods)


_UNSET = object()


def render_screen(force=False, local_seconds=_UNSET):
    global last_rendered_second
    global render_requested

    if render_requested:
        force = True
        render_requested = False

    if local_seconds is _UNSET:
        local_seconds = read_local_seconds()

    if local_seconds is None:
        if not force:
            return
        alarm_summary = (
            "Alarm: " + format_hhmm(*alarm_times[0])
            if alarm_times
            else "Alarm: --:--"
        )

        if clock_is_set and rtc_error:
            status = "RTC ERROR"
        elif rtc_error:
            status = "RTC ERROR/unset"
        else:
            status = "Waiting time"

        show_message(
            ("Connected\n" if is_connected else "BLE: Offline\n")
            + status + "\n"
            + alarm_summary,
            show_battery=True,
        )
        return

    date_time = time.gmtime(local_seconds)
    year, month, day = date_time[0], date_time[1], date_time[2]
    hour, minute, second = date_time[3], date_time[4], date_time[5]

    if not force and second == last_rendered_second:
        return

    last_rendered_second = second

    if alarm_is_active:
        slot_lines = build_drug_slot_lines(current_alarm_periods)

        if slot_lines:
            period_label = alarm_period_label(current_alarm_periods)
            period_line = "{} meds".format(period_label)
            if len(period_line) > OLED_LINE_WIDTH:
                period_line = period_label

            # 2 thuốc/hàng chỉ chiếm tối đa 3 dòng -> còn chỗ hiện thông báo
            # "Take your <buổi> medicines" thay vì giờ, chia thành 2 dòng
            # ngắn để không tràn 16 ký tự/dòng của OLED.
            header_lines = [
                "*** ALARM ***",
                "Take your",
                period_line,
            ]
            screen = "\n".join(header_lines + slot_lines)
        else:
            screen = (
                "*** ALARM ***\n"
                "{:02d}:{:02d}:{:02d}\n"
                "TAKE MEDICINE"
            ).format(hour, minute, second)
    else:
        if rtc_error:
            connection_text = "RTC ERROR"
        else:
            connection_text = "BLE: Connected" if is_connected else "BLE: Offline"
        next_alarm = get_next_alarm_text(hour, minute)

        screen = (
            "{:02d}:{:02d}:{:02d}\n"
            "{:02d}/{:02d}/{:04d}\n"
            "Next: {}\n"
            "{}"
        ).format(
            hour,
            minute,
            second,
            day,
            month,
            year,
            next_alarm,
            connection_text,
        )

    # Màn hình thường: header (PillAlert + pin) ở dòng đầu. Màn alarm không hiện.
    show_message(screen, show_battery=not alarm_is_active)


TYPE_EVENT = "event"
TYPE_DATA = "data"


def handle_setting_time(message_data, root_timestamp=None):
    # SETTING_TIME mới được phép cập nhật thời gian hiện tại
    timestamp_ms = message_data.get("time")

    if timestamp_ms is None:
        timestamp_ms = root_timestamp

    offset_minutes = message_data.get(
        "timezoneOffsetMinutes"
    )

    set_board_time(
        timestamp_ms,
        offset_minutes,
    )


def handle_setting_alarm_time(message_data, root_timestamp=None):
    # Chỉ cập nhật danh sách alarm, không đồng bộ lại đồng hồ.
    set_alarm_times(
        message_data.get("time"),
        message_data.get("durationSeconds"),
        message_data.get("drugslot"),
        message_data.get("timezoneOffsetMinutes"),
    )


def handle_event(message_data, root_timestamp=None):
    if not isinstance(message_data, dict):
        raise ValueError("Invalid event message")

    event_name = message_data.get("name")

    event_handlers = {
        SETTING_TIME: handle_setting_time,
        SETTING_ALARM_TIME: handle_setting_alarm_time,
    }

    if event_name is None:
        raise ValueError("Event missing name")

    handler = event_handlers.get(event_name)

    if handler is None:
        raise ValueError("Unsupported event")

    handler(message_data, root_timestamp)


def handle_data(message_data, root_timestamp=None):
    if not isinstance(message_data, dict):
        raise ValueError("Invalid data message")

    data_name = message_data.get("name")

    data_handlers = {
        # "MEDICINE_LIST": handle_medicine_list,
        # "OLED_TEXT": handle_oled_text,
    }

    handler = data_handlers.get(data_name)

    if handler is None:
        raise ValueError("Unsupported data")

    handler(message_data)


def route_payload(payload, root_timestamp=None):
    if not isinstance(payload, dict):
        raise ValueError("Missing payload data")

    payload_type = payload.get("type")
    message_data = payload.get("message")

    # Tương thích cấu trúc cũ dùng payload.data
    if message_data is None:
        message_data = payload.get("data")

    if payload_type is None:
        raise ValueError("Payload missing type")

    type_handlers = {
        TYPE_EVENT: handle_event,
        TYPE_DATA: handle_data,
    }

    handler = type_handlers.get(payload_type)

    if handler is None:
        raise ValueError("Unsupported payload type")

    handler(message_data, root_timestamp)


# ---------- ACK ----------


def process_complete_message(raw_message, limit=ACK_MAX_BYTES):
    """Xử lý 1 message hoàn chỉnh (bytes). Luôn trả về ACK (bytes), không raise."""

    msg_id = None
    try:
        message = decode_ble_message(raw_message)

        if not isinstance(message, dict):
            raise ValueError("Root message must be object")

        msg_id = message.get("timestamp")
        print("BLE message id:", msg_id)

        route_payload(
            message.get("data"),
            msg_id,
        )
    except MemoryError as err:
        gc.collect()
        print("Invalid BLE message:", repr(err))
        return build_ack(msg_id, False, "out of memory", limit)
    except Exception as err:
        print("Invalid BLE message:", repr(err))
        return build_ack(msg_id, False, err, limit)

    return build_ack(msg_id, True, None, limit)


def ack_limit(conn_handle):
    # ACK được chia mẩu theo MTU trong ble.notify_data, nên chỉ cần giới hạn
    # tổng độ dài (không cắt theo MTU-3: ACK "ok" ~45 byte vốn đã > 20).
    return ACK_MAX_BYTES


def send_ack(conn_handle, payload):
    if ble is None:
        return
    ble.notify_data(conn_handle, payload)


def handle_rx_chunk(conn_handle, chunk):
    for message in rx_feed(chunk):
        limit = ack_limit(conn_handle)
        if message is RX_OVERFLOW:
            ack = build_ack(None, False, "message too long", limit)
        else:
            ack = process_complete_message(message, limit)
        send_ack(conn_handle, ack)


def process_ble_events():
    """Main loop: lấy sự kiện IRQ đã xếp hàng và xử lý tuần tự (không race
    với alarm/RTC vì cùng chạy trong main loop)."""

    global is_connected

    if ble is None:
        return

    for kind, conn_handle, value in ble.take_events():
        if kind == "w":
            handle_rx_chunk(conn_handle, value)
        elif kind == "c":
            is_connected = True
            rx_reset()
            request_render()
        elif kind == "d":
            is_connected = bool(ble.connections)
            rx_reset()
            request_render()
        elif kind == "o":
            rx_reset()

    rx_check_idle()


# ---------- MAIN LOOP ----------

class FatalLoopError(Exception):
    pass


consecutive_loop_errors = 0
trial_loop_errors = 0
last_ota_text = None


def _is_trial():
    try:
        return ota.is_trial()
    except Exception:
        return False


def handle_loop_error(where, err, critical):
    """Ghi log (giới hạn tần suất). Lỗi critical (alarm/BLE) lặp lại quá
    nhiều -> FatalLoopError để main.py rollback (đang trial) hoặc reset."""

    global consecutive_loop_errors
    global trial_loop_errors

    if isinstance(err, MemoryError):
        gc.collect()

    log_error(where, err)

    if _is_trial():
        trial_loop_errors += 1
        if trial_loop_errors >= MAX_TRIAL_LOOP_ERRORS:
            raise FatalLoopError("Too many errors in trial: " + repr(err)[:60])

    if critical:
        consecutive_loop_errors += 1
        if consecutive_loop_errors >= MAX_CONSECUTIVE_LOOP_ERRORS:
            raise FatalLoopError("Main loop keeps failing: " + repr(err)[:60])


def render_ota_progress():
    global last_ota_text

    text = "FIRMWARE UPDATE\n\n" + ota.progress_text()
    if text != last_ota_text:
        last_ota_text = text
        show_message(text)


def loop_once():
    global consecutive_loop_errors
    global last_ota_text

    try:
        ota.tick()
    except Exception as err:
        handle_loop_error("ota", err, False)

    critical_ok = True
    local_seconds = None

    try:
        process_ble_events()
    except Exception as err:
        critical_ok = False
        handle_loop_error("ble", err, True)

    # Alarm (buzzer/LED) tách riêng, không phụ thuộc OLED/pin
    try:
        local_seconds = read_local_seconds()
        update_alarm_outputs(local_seconds)
    except Exception as err:
        critical_ok = False
        handle_loop_error("alarm", err, True)

    if critical_ok:
        consecutive_loop_errors = 0

    try:
        update_battery_state()
    except Exception as err:
        handle_loop_error("battery", err, False)

    try:
        if ota.is_active():
            render_ota_progress()
        else:
            if last_ota_text is not None:
                last_ota_text = None
                request_render()
            render_screen(local_seconds=local_seconds)
    except Exception as err:
        handle_loop_error("display", err, False)


def setup():
    global ble

    set_outputs_off()
    init_display()
    try:
        load_persisted_state()
    except Exception as err:
        log_error("load state", err)
    try:
        update_battery_state(force=True)  # đọc pin trước để màn hình chờ hiện đúng icon
    except Exception as err:
        log_error("battery", err, persist=False)
    show_waiting()

    if BLEServer is not None:
        try:
            ble = BLEServer()
        except Exception as err:
            # Không có BLE vẫn chạy alarm theo lịch đã lưu
            log_error("ble init", err)
            ble = None

    if ble is not None:
        try:
            set_header_mac(ble.mac())
        except Exception as err:
            # Không đọc được MAC -> LCD chỉ hiện "PillAlert"
            log_error("ble mac", err, persist=False)


def run():
    setup()

    while True:
        try:
            loop_once()
        except FatalLoopError:
            raise
        except Exception as err:
            handle_loop_error("loop", err, True)
        time.sleep_ms(LOOP_SLEEP_MS)


# Trên board: import app = chạy luôn (main.py). Trên PC (test) chỉ nạp hàm.
if sys.implementation.name == "micropython":
    run()
