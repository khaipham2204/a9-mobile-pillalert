"""Logic thuần (không đụng phần cứng) của app.py, tách ra để mỗi file nhỏ hơn:
MicroPython biên dịch .py ngay trên board và giữ cả cây cú pháp của MỘT file
trong RAM lúc import -> file quá lớn dễ MemoryError.

- Ghép message BLE (UTF-8 JSON + "
", tương thích app cũ không có "
")
- ACK, decode, chuyển tên tiếng Việt về ASCII cho OLED
- Kiểm tra kế hoạch alarm / state đã lưu (raise ValueError nếu sai)
"""

import time
import ujson
import ubinascii

DEFAULT_TIMEZONE_OFFSET_MINUTES = 7 * 60  # Vietnam UTC+7
MIN_TIMEZONE_OFFSET_MINUTES = -12 * 60
MAX_TIMEZONE_OFFSET_MINUTES = 14 * 60
MAX_BLE_BUFFER_SIZE = 4096
# Message dở dang không nhận thêm byte nào trong bấy nhiêu ms -> bỏ
RX_IDLE_RESET_MS = 5_000
# ACK notify phải ngắn (app đọc trong 1 notify)
ACK_MAX_BYTES = 180
MAX_DRUG_SLOTS = 6  # 6 LED slot thuốc
MAX_PILL_QTY = 99
DEFAULT_ALARM_DURATION_MS = 15_000  # 15 giây
MAX_ALARM_DURATION_SECONDS = 10 * 60  # app gửi lớn hơn -> cắt về 10 phút
MAX_ALARM_TIMES = 24
DAY_PERIODS = ("morning", "noon", "evening")


# Font OLED chỉ có ASCII: chuyển chữ tiếng Việt về không dấu, ký tự lạ -> "?"
_VN_LOWER = "àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ"
_VN_SRC = _VN_LOWER + "ÀÁẢÃẠĂẰẮẲẴẶÂẦẤẨẪẬÈÉẺẼẸÊỀẾỂỄỆÌÍỈĨỊÒÓỎÕỌÔỒỐỔỖỘƠỜỚỞỠỢÙÚỦŨỤƯỪỨỬỮỰỲÝỶỸỴĐ"
_VN_BASE = "a" * 17 + "e" * 11 + "i" * 5 + "o" * 17 + "u" * 11 + "y" * 5 + "d"
_VN_DST = _VN_BASE + _VN_BASE.upper()


def to_ascii(text):
    if not isinstance(text, str):
        text = str(text)
    for ch in text:
        if ord(ch) > 126:
            break
    else:
        return text

    out = []
    for ch in text:
        code = ord(ch)
        if 32 <= code < 127:
            out.append(ch)
        elif 0x300 <= code <= 0x36F:
            continue  # dấu tổ hợp (Unicode dạng tách) -> bỏ
        elif code < 32:
            out.append(" ")
        else:
            index = _VN_SRC.find(ch)
            out.append(_VN_DST[index] if index >= 0 else "?")
    return "".join(out)


def decode_ble_message(raw_message):
    """bytes (1 message hoàn chỉnh) -> object. JSON thuần hoặc Base64 (app cũ)."""

    if isinstance(raw_message, str):
        text = raw_message
    else:
        try:
            text = bytes(raw_message).decode("utf-8")
        except Exception:
            raise ValueError("invalid utf-8")

    text = text.strip()

    # JSON thuần
    if text.startswith("{"):
        return ujson.loads(text)

    # Base64: btoa(JSON.stringify(message))
    decoded = ubinascii.a2b_base64(text)
    json_text = decoded.decode("utf-8")
    return ujson.loads(json_text)


def to_int(value, name):
    if isinstance(value, bool) or value is None:
        raise ValueError("Invalid " + name)
    try:
        return int(value)
    except Exception:
        raise ValueError("Invalid " + name)


def validate_timezone_offset(offset_minutes):
    if offset_minutes is None:
        return None
    offset_minutes = to_int(offset_minutes, "timezoneOffsetMinutes")
    if not MIN_TIMEZONE_OFFSET_MINUTES <= offset_minutes <= MAX_TIMEZONE_OFFSET_MINUTES:
        raise ValueError("Invalid timezoneOffsetMinutes")
    return offset_minutes


def parse_alarm_time(value):
    if not isinstance(value, str):
        raise ValueError("Alarm time must be HH:MM")

    parts = value.strip().split(":")
    if len(parts) != 2:
        raise ValueError("Invalid alarm time: " + value[:8])

    try:
        hour = int(parts[0])
        minute = int(parts[1])
    except Exception:
        raise ValueError("Invalid alarm time: " + value[:8])

    if hour < 0 or hour > 23 or minute < 0 or minute > 59:
        raise ValueError("Invalid alarm time: " + value[:8])

    return hour, minute


def format_hhmm(hour, minute):
    return "{:02d}:{:02d}".format(hour, minute)


def format_date(date_time):
    return "{:04d}-{:02d}-{:02d}".format(date_time[0], date_time[1], date_time[2])


def parse_alarm_time_list(values):
    """Parse danh sách chuỗi "HH:MM" -> list (hour, minute) đã dedupe + sort."""

    return sorted(set(parse_alarm_time(value) for value in values))


def _normalize_qty(value):
    if value is None:
        return 0
    qty = to_int(value, "quantity")
    if qty < 0:
        raise ValueError("Invalid quantity")
    return min(qty, MAX_PILL_QTY)


def normalize_drug_slots(values):
    if not isinstance(values, list):
        raise ValueError("drugslot must be an array")

    normalized = []

    # Chỉ có 6 LED/slot; phần dư bỏ qua
    for item in values[:MAX_DRUG_SLOTS]:
        if not isinstance(item, dict):
            raise ValueError("Invalid drugslot item")

        name = item.get("name")
        if name is None:
            name = ""
        if not isinstance(name, str):
            raise ValueError("drugslot item missing name")

        normalized.append({
            "name": name[:32],
            "morning": _normalize_qty(item.get("morning")),
            "noon": _normalize_qty(item.get("noon")),
            "evening": _normalize_qty(item.get("evening")),
        })

    return normalized


def build_alarm_plan(values):
    """time[] -> (alarm_times đã sort, {"HH:MM": [buổi,...]}). Raise nếu sai."""

    if not isinstance(values, list):
        raise ValueError("time must be an array")
    if len(values) > MAX_ALARM_TIMES:
        raise ValueError("Too many alarm times")

    parsed_values = [parse_alarm_time(value) for value in values]

    # Vị trí GỐC trong "values" quyết định buổi: values[0]=morning,
    # values[1]=noon, values[2]=evening (lặp lại nếu có hơn 3 phần tử).
    # KHÔNG dựa vào thứ tự sau khi sort theo giờ. Hai buổi trùng giờ -> giữ cả hai.
    periods_by_text = {}
    for index, (hour, minute) in enumerate(parsed_values):
        text = format_hhmm(hour, minute)
        period = DAY_PERIODS[index % len(DAY_PERIODS)]
        periods = periods_by_text.get(text)
        if periods is None:
            periods_by_text[text] = [period]
        elif period not in periods:
            periods.append(period)

    # Không lưu giờ trùng nhau
    return sorted(set(parsed_values)), periods_by_text


def validate_duration_ms(duration_seconds):
    duration_seconds = to_int(duration_seconds, "durationSeconds")
    if duration_seconds <= 0:
        raise ValueError("durationSeconds must be greater than 0")
    return min(duration_seconds, MAX_ALARM_DURATION_SECONDS) * 1000


def minute_of_day(local_seconds):
    now = time.gmtime(local_seconds)
    return now[3] * 60 + now[4]


def alarm_minutes_ago(hour, minute, now_minutes):
    diff = now_minutes - (hour * 60 + minute)
    if diff < 0:
        diff += 24 * 60
    return diff


def alarm_day(diff_minutes, local_seconds):
    """Ngày (địa phương) của lần kêu cách đây diff_minutes phút."""
    return format_date(time.gmtime(local_seconds - diff_minutes * 60))


def plan_from_state(state):
    """Kiểm tra state đã lưu -> tuple giá trị. Raise nếu hỏng."""

    times, periods = build_alarm_plan(state.get("alarm_time_texts", []))

    stored_periods = state.get("alarm_periods_by_text")
    if isinstance(stored_periods, dict):
        for text in list(periods.keys()):
            value = stored_periods.get(text)
            if isinstance(value, list) and value and all(p in DAY_PERIODS for p in value):
                periods[text] = list(value)
    else:
        # Định dạng cũ: {"HH:MM": "morning"}
        legacy = state.get("alarm_period_by_text")
        if isinstance(legacy, dict):
            for text in list(periods.keys()):
                value = legacy.get(text)
                if value in DAY_PERIODS:
                    periods[text] = [value]

    duration_ms = to_int(
        state.get("alarm_duration_ms", DEFAULT_ALARM_DURATION_MS), "alarm_duration_ms"
    )
    if duration_ms <= 0:
        duration_ms = DEFAULT_ALARM_DURATION_MS
    duration_ms = min(duration_ms, MAX_ALARM_DURATION_SECONDS * 1000)

    slots = normalize_drug_slots(state.get("drug_slots", []))

    offset = validate_timezone_offset(
        state.get("timezone_offset_minutes", DEFAULT_TIMEZONE_OFFSET_MINUTES)
    )

    last_fired = {}
    stored_fired = state.get("last_fired")
    if isinstance(stored_fired, dict):
        for text, day in stored_fired.items():
            if isinstance(text, str) and isinstance(day, str) and len(day) == 10:
                last_fired[text] = day

    return times, periods, duration_ms, slots, offset, last_fired


def _ack_id(value):
    if isinstance(value, bool):
        return None
    if isinstance(value, int) or isinstance(value, float):
        return value
    if isinstance(value, str) and len(value) <= 40:
        return value
    return None


def _error_text(err):
    text = str(err) if not isinstance(err, str) else err
    if not text:
        text = type(err).__name__
    return to_ascii(text)[:80]


def build_ack(msg_id, ok, error=None, limit=ACK_MAX_BYTES):
    """{"type":"ack","id":...,"ok":...[,"error":...]} vừa `limit` byte."""

    ack = {"type": "ack", "id": _ack_id(msg_id), "ok": bool(ok)}
    if not ok:
        ack["error"] = _error_text(error if error is not None else "error")
    data = ujson.dumps(ack).encode()
    while not ok and len(data) > limit and ack["error"]:
        ack["error"] = ack["error"][: max(0, len(ack["error"]) - (len(data) - limit))]
        data = ujson.dumps(ack).encode()
    return data


# ---------- RX FRAMING ----------
# Điện thoại gửi: UTF-8 JSON + "\n", chia thành các mẩu <= MTU-3 byte.
# Ghép BYTES thô (không decode/strip từng mẩu: mẩu có thể cắt giữa ký tự
# UTF-8 nhiều byte hoặc ngay sau một "}" bên trong JSON).

rx_parts = []
rx_length = 0
rx_discarding = False  # tràn buffer -> bỏ tới "\n" kế tiếp
rx_last_ms = None

RX_OVERFLOW = object()


def rx_reset():
    global rx_length
    global rx_discarding
    global rx_last_ms

    rx_parts.clear()
    rx_length = 0
    rx_discarding = False
    rx_last_ms = None


def _rx_legacy_complete():
    """App cũ không có "\n": buffer là 1 JSON (hoặc Base64) hoàn chỉnh?"""

    if not rx_parts:
        return None
    first = rx_parts[0][:1]
    last_part = rx_parts[-1].rstrip()
    if not last_part:
        return None
    last = last_part[-1:]

    if first == b"{" and last == b"}":
        data = b"".join(rx_parts)
        try:
            ujson.loads(data.decode("utf-8"))
        except Exception:
            return None
        return data

    if first != b"{" and last == b"=":
        data = b"".join(rx_parts)
        try:
            decode_ble_message(data)
        except Exception:
            return None
        return data

    return None


def rx_feed(chunk):
    """Thêm 1 mẩu bytes, trả về list message hoàn chỉnh (bytes) hoặc RX_OVERFLOW."""

    global rx_length
    global rx_discarding
    global rx_last_ms

    out = []
    chunk = bytes(chunk)
    rx_last_ms = time.ticks_ms()

    while chunk:
        index = chunk.find(b"\n")

        if rx_discarding:
            if index < 0:
                return out
            rx_discarding = False
            chunk = chunk[index + 1:]
            continue

        if index < 0:
            rx_parts.append(chunk)
            rx_length += len(chunk)
            if rx_length > MAX_BLE_BUFFER_SIZE:
                print("BLE buffer overflow")
                rx_reset()
                rx_discarding = True
                out.append(RX_OVERFLOW)
                return out
            legacy = _rx_legacy_complete()
            if legacy is not None:
                rx_reset()
                out.append(legacy)
            return out

        if rx_length + index > MAX_BLE_BUFFER_SIZE:
            rx_reset()
            out.append(RX_OVERFLOW)
        else:
            rx_parts.append(chunk[:index])
            message = b"".join(rx_parts)
            rx_reset()
            if message.strip():
                out.append(message)
        chunk = chunk[index + 1:]

    return out


def rx_check_idle():
    """Message dở dang quá lâu (app chết giữa chừng) -> bỏ để message sau sạch."""

    if rx_last_ms is None or (not rx_parts and not rx_discarding):
        return
    if time.ticks_diff(time.ticks_ms(), rx_last_ms) > RX_IDLE_RESET_MS:
        print("BLE partial message timed out")
        rx_reset()
