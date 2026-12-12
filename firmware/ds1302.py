"""Driver tối giản cho RTC DS1302 (giao tiếp 3 dây: CE/RST, I/O, SCLK).

Cùng API với driver DS3231 cũ (get_datetime/set_datetime/lost_power/
clear_lost_power_flag) để app.py không phải đổi logic.

DS1302 không có cờ mất nguồn như DS3231, nên coi là "mất giờ" khi:
- bit Clock Halt (CH) đang bật: chip vừa có nguồn lại mà pin backup hết, hoặc
- byte đánh dấu trong RAM (có pin backup) không còn đúng.
"""

from machine import Pin
import time

_CMD_CLOCK_BURST_READ = 0xBF
_CMD_CLOCK_BURST_WRITE = 0xBE
_CMD_WP_WRITE = 0x8E
_CMD_SECONDS_READ = 0x81
_CMD_RAM0_READ = 0xC1
_CMD_RAM0_WRITE = 0xC0

_CH_BIT = 0x80
_RAM_MARKER = 0xA5


def _bcd2dec(bcd):
    return (bcd >> 4) * 10 + (bcd & 0x0F)


def _dec2bcd(dec):
    return ((dec // 10) << 4) | (dec % 10)


READ_RETRIES = 3
_DAYS_IN_MONTH = (31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)


def _hex(data):
    return " ".join("%02X" % b for b in data)


def _bcd_ok(value):
    return (value & 0x0F) <= 9 and (value >> 4) <= 9


def decode_datetime(data):
    """Giải mã 7 byte burst. Trả về None nếu dữ liệu không hợp lệ."""

    if len(data) < 7:
        return None
    sec_raw, min_raw, hour_raw, day_raw, month_raw, weekday_raw, year_raw = data[:7]

    # CH = 1: dao động đang dừng -> giờ không chạy, không tin được.
    # Bit 7 giờ = 1: chế độ 12h, firmware luôn ghi 24h -> đọc sai/chip bị ghi bậy.
    if sec_raw & _CH_BIT or hour_raw & 0x80:
        return None
    if min_raw & 0x80 or day_raw & 0xC0 or month_raw & 0xE0:
        return None
    for value in (sec_raw, min_raw, hour_raw, day_raw, month_raw, year_raw):
        if not _bcd_ok(value):
            return None

    second = _bcd2dec(sec_raw)
    minute = _bcd2dec(min_raw)
    hour = _bcd2dec(hour_raw & 0x3F)
    day = _bcd2dec(day_raw & 0x3F)
    month = _bcd2dec(month_raw & 0x1F)
    weekday = weekday_raw & 0x07
    year = _bcd2dec(year_raw) + 2000

    if second > 59 or minute > 59 or hour > 23:
        return None
    if month < 1 or month > 12 or day < 1 or day > _DAYS_IN_MONTH[month - 1]:
        return None
    if month == 2 and day == 29 and year % 4:
        return None
    if weekday < 1 or weekday > 7 or weekday_raw & 0xF8:
        return None

    return (year, month, day, hour, minute, second, weekday)


class DS1302:
    def __init__(self, clk, dio, cs):
        self.clk = Pin(clk, Pin.OUT, value=0)
        self.dio = Pin(dio, Pin.OUT, value=0)
        self.cs = Pin(cs, Pin.OUT, value=0)

    # ---------- Tầng bit ----------

    def _begin(self):
        self.clk.value(0)
        self.cs.value(1)
        time.sleep_us(4)

    def _end(self):
        self.cs.value(0)
        self.clk.value(0)
        self.dio.init(Pin.OUT, value=0)
        time.sleep_us(4)

    def _write_byte(self, value):
        # Chip chốt dữ liệu ở sườn lên SCLK, LSB trước
        self.dio.init(Pin.OUT)
        for i in range(8):
            self.dio.value((value >> i) & 1)
            self.clk.value(1)
            self.clk.value(0)

    def _read_byte(self):
        # Chip xuất bit ở sườn xuống SCLK, LSB trước
        self.dio.init(Pin.IN)
        value = 0
        for i in range(8):
            value |= self.dio.value() << i
            self.clk.value(1)
            self.clk.value(0)
        return value

    def _read_reg(self, cmd):
        self._begin()
        self._write_byte(cmd)
        value = self._read_byte()
        self._end()
        return value

    def _write_reg(self, cmd, value):
        self._begin()
        self._write_byte(cmd)
        self._write_byte(value)
        self._end()

    # ---------- API ----------

    def _read_burst(self):
        self._begin()
        self._write_byte(_CMD_CLOCK_BURST_READ)
        data = bytes(self._read_byte() for _ in range(7))
        self._end()
        return data

    def get_datetime(self, retries=READ_RETRIES):
        """Trả về (year, month, day, hour, minute, second, weekday).

        weekday là giá trị thô 1-7 lưu trong chip, chỉ dùng nội bộ.

        Bit-bang 3 dây dễ đọc sai (nhiễu, dây lỏng, I/O treo 0/1), nên mỗi lần
        đọc 2 burst liên tiếp, cả hai phải giống nhau VÀ hợp lệ (BCD, khoảng
        giá trị, CH = 0, chế độ 24h). Hai burst khác nhau thường do đọc đúng
        lúc chip sang giây mới -> thử lại. Hết lượt thử -> OSError, app tự
        dùng giờ tốt gần nhất + ticks_ms."""

        first = second = b""
        for _ in range(retries):
            first = self._read_burst()
            second = self._read_burst()
            if first == second:
                dt = decode_datetime(first)
                if dt is not None:
                    return dt
        # Kèm byte thô để log chỉ ra lỗi gì: toàn 00 = chip không trả lời,
        # toàn FF = I/O bị kéo lên, byte đầu >= 80 = dao động dừng (CH = 1)...
        raise OSError("DS1302 read invalid: %s / %s" % (_hex(first), _hex(second)))

    def set_datetime(self, dt):
        """Ghi (year, month, day, hour, minute, second, weekday) và chạy dao động."""

        year, month, day, hour, minute, second, weekday = dt

        self._write_reg(_CMD_WP_WRITE, 0x00)  # tắt write-protect

        self._begin()
        self._write_byte(_CMD_CLOCK_BURST_WRITE)
        self._write_byte(_dec2bcd(second) & 0x7F)  # CH = 0 -> dao động chạy
        self._write_byte(_dec2bcd(minute) & 0x7F)
        self._write_byte(_dec2bcd(hour) & 0x3F)  # bit7 = 0 -> chế độ 24h
        self._write_byte(_dec2bcd(day) & 0x3F)
        self._write_byte(_dec2bcd(month) & 0x1F)
        self._write_byte(weekday if 1 <= weekday <= 7 else 1)
        self._write_byte(_dec2bcd(year % 100))
        self._write_byte(0x00)  # thanh ghi control (WP = 0)
        self._end()

        self._write_reg(_CMD_RAM0_WRITE, _RAM_MARKER)

    def lost_power(self):
        """True nếu giờ trong chip không còn tin cậy (pin backup hết/chưa lắp)."""

        # Đọc 2 lần, phải giống nhau, tránh 1 lần đọc nhiễu làm "mất giờ" oan
        for _ in range(READ_RETRIES):
            sec_a = self._read_reg(_CMD_SECONDS_READ)
            ram_a = self._read_reg(_CMD_RAM0_READ)
            sec_b = self._read_reg(_CMD_SECONDS_READ)
            ram_b = self._read_reg(_CMD_RAM0_READ)
            if ram_a == ram_b and (sec_a & _CH_BIT) == (sec_b & _CH_BIT):
                return bool(sec_a & _CH_BIT) or ram_a != _RAM_MARKER
        raise OSError("DS1302 status read unstable")

    def clear_lost_power_flag(self):
        # set_datetime() đã xoá CH và ghi byte đánh dấu, không cần làm gì thêm
        pass
