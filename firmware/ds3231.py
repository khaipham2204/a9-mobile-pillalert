"""Driver tối giản cho RTC DS3231 (I2C).

Chỉ hỗ trợ đọc/ghi ngày giờ (chế độ 24h) và cờ mất nguồn (OSF) - đủ dùng
cho việc đồng bộ đồng hồ hệ thống, không cài đặt alarm/square-wave của chip.
"""

REG_TIME = 0x00
REG_STATUS = 0x0F
OSF_BIT = 0x80

READ_RETRIES = 3
_DAYS_IN_MONTH = (31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)


def _bcd2dec(bcd):
    return (bcd >> 4) * 10 + (bcd & 0x0F)


def _dec2bcd(dec):
    return ((dec // 10) << 4) | (dec % 10)


def _bcd_ok(value):
    return (value & 0x0F) <= 9 and (value >> 4) <= 9


def _is_leap(year):
    return year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)


def decode_datetime(data):
    """Giải mã 7 thanh ghi 0x00-0x06. Trả về None nếu dữ liệu không hợp lệ.

    Thanh ghi DS3231: giây, phút, giờ (bit6 = 12h, bit5 = PM/20h), thứ (1-7),
    ngày, tháng (bit7 = thế kỷ), năm. Bit không dùng phải bằng 0."""

    if data is None or len(data) < 7:
        return None
    sec_raw, min_raw, hour_raw, weekday_raw, day_raw, month_raw, year_raw = data[:7]

    # Bit luôn bằng 0 trên chip thật: khác 0 = đọc sai (I2C nhiễu, bus treo 0xFF)
    if sec_raw & 0x80 or min_raw & 0x80 or hour_raw & 0x80:
        return None
    if weekday_raw & 0xF8 or day_raw & 0xC0 or month_raw & 0x60:
        return None
    for value in (sec_raw, min_raw, day_raw, month_raw & 0x1F, year_raw):
        if not _bcd_ok(value):
            return None

    if hour_raw & 0x40:
        # Chế độ 12h (firmware luôn ghi 24h, nhưng vẫn giải mã đúng nếu gặp)
        if not _bcd_ok(hour_raw & 0x1F):
            return None
        hour12 = _bcd2dec(hour_raw & 0x1F)
        if hour12 < 1 or hour12 > 12:
            return None
        hour = hour12 % 12 + (12 if hour_raw & 0x20 else 0)
    else:
        if not _bcd_ok(hour_raw & 0x3F):
            return None
        hour = _bcd2dec(hour_raw & 0x3F)

    second = _bcd2dec(sec_raw)
    minute = _bcd2dec(min_raw)
    day = _bcd2dec(day_raw)
    month = _bcd2dec(month_raw & 0x1F)
    century = 1 if month_raw & 0x80 else 0
    year = _bcd2dec(year_raw) + 2000 + century * 100
    weekday = weekday_raw

    if second > 59 or minute > 59 or hour > 23:
        return None
    if month < 1 or month > 12 or day < 1 or day > _DAYS_IN_MONTH[month - 1]:
        return None
    if month == 2 and day == 29 and not _is_leap(year):
        return None
    if weekday < 1 or weekday > 7:
        return None

    return (year, month, day, hour, minute, second, weekday)


class DS3231:
    def __init__(self, i2c, addr=0x68):
        self.i2c = i2c
        self.addr = addr

    def _read_regs(self):
        return bytes(self.i2c.readfrom_mem(self.addr, REG_TIME, 7))

    def _read_status(self):
        return self.i2c.readfrom_mem(self.addr, REG_STATUS, 1)[0]

    def get_datetime(self, retries=READ_RETRIES):
        """Trả về (year, month, day, hour, minute, second, weekday).

        weekday là giá trị thô 1-7 lưu trong chip (không có ý nghĩa chuẩn
        Thứ-Hai/Chủ-Nhật cố định, chỉ dùng nội bộ để đổi qua lại với
        time.gmtime()/time.mktime()).

        Mỗi lần đọc 2 lượt liên tiếp, cả hai phải giống nhau VÀ hợp lệ (BCD,
        khoảng giá trị, bit không dùng = 0). Hai lượt khác nhau thường do đọc
        đúng lúc chip sang giây mới -> thử lại. Lỗi I2C hoặc hết lượt thử ->
        OSError, app tự dùng giờ tốt gần nhất + ticks_ms."""

        last_err = None
        for _ in range(retries):
            try:
                first = self._read_regs()
                second = self._read_regs()
            except OSError as err:
                last_err = err
                continue
            if first == second:
                dt = decode_datetime(first)
                if dt is not None:
                    return dt
        if last_err is not None:
            raise OSError("DS3231 read failed: {}".format(last_err))
        raise OSError("DS3231 read invalid")

    def set_datetime(self, dt):
        """Ghi (year, month, day, hour, minute, second, weekday) vào chip (24h).

        weekday: 1-7, tuỳ ý miễn nhất quán với lúc đọc lại."""

        year, month, day, hour, minute, second, weekday = dt

        if not 2000 <= year <= 2199:
            raise ValueError("DS3231 year out of range")

        data = bytearray(7)
        data[0] = _dec2bcd(second) & 0x7F
        data[1] = _dec2bcd(minute) & 0x7F
        data[2] = _dec2bcd(hour) & 0x3F  # bit6 = 0 -> chế độ 24h
        data[3] = weekday if 1 <= weekday <= 7 else 1
        data[4] = _dec2bcd(day) & 0x3F

        year_offset = year - 2000
        century_bit = 0x80 if year_offset >= 100 else 0x00
        data[5] = (_dec2bcd(month) & 0x1F) | century_bit
        data[6] = _dec2bcd(year_offset % 100)

        self.i2c.writeto_mem(self.addr, REG_TIME, bytes(data))

    def lost_power(self, retries=READ_RETRIES):
        """True nếu chip từng mất nguồn (pin CR2032 hết/chưa lắp) - nghĩa
        là giờ đang lưu không còn tin cậy.

        Đọc thanh ghi trạng thái 2 lần, cờ OSF phải giống nhau, tránh 1 lần
        đọc nhiễu làm "mất giờ" oan. Không ổn định sau vài lần -> OSError."""

        for _ in range(retries):
            try:
                status_a = self._read_status()
                status_b = self._read_status()
            except OSError:
                continue
            if (status_a & OSF_BIT) == (status_b & OSF_BIT):
                return bool(status_a & OSF_BIT)
        raise OSError("DS3231 status read unstable")

    def clear_lost_power_flag(self):
        status = self._read_status()
        status &= ~OSF_BIT
        self.i2c.writeto_mem(self.addr, REG_STATUS, bytes([status & 0xFF]))
