"""Chẩn đoán DS1302 trên board Pillbox_new (chạy trên Pico, không cần app).

Cách chạy (board cắm USB, đóng Thonny/serial khác):
    python -m mpremote connect auto run scripts/ds1302_diag.py
    python -m mpremote connect auto reset      # chạy lại firmware sau khi xong

Hoặc mở file này trong Thonny và bấm Run.

Script dừng firmware đang chạy, nói chuyện trực tiếp với DS1302 qua
CE/RST GP10, I/O GP11, SCLK GP12 (theo bản vẽ) và in kết luận ở cuối.
Có thể ghi vào RAM của DS1302 (ô RAM 1, không đụng ô đánh dấu RAM 0); nếu chân
bị đảo, bước thử hoán vị có thể làm mất giờ trong chip -> app tự đặt lại giờ
khi kết nối.
"""

from machine import Pin
import time

CE, IO, SCLK = 10, 11, 12   # theo bản vẽ Pillbox_new

NAMES = ("sec", "min", "hour", "date", "month", "day", "year", "ctrl")


class Bus:
    def __init__(self, ce, io, sclk):
        self.ce = Pin(ce, Pin.OUT, value=0)
        self.io = Pin(io, Pin.OUT, value=0)
        self.sclk = Pin(sclk, Pin.OUT, value=0)

    def _begin(self):
        self.sclk.value(0)
        self.ce.value(1)
        time.sleep_us(4)

    def _end(self):
        self.ce.value(0)
        self.sclk.value(0)
        self.io.init(Pin.OUT, value=0)
        time.sleep_us(4)

    def _w(self, v):
        self.io.init(Pin.OUT)
        for i in range(8):
            self.io.value((v >> i) & 1)
            self.sclk.value(1)
            self.sclk.value(0)

    def _r(self):
        self.io.init(Pin.IN)
        v = 0
        for i in range(8):
            v |= self.io.value() << i
            self.sclk.value(1)
            self.sclk.value(0)
        return v

    def read(self, cmd):
        self._begin()
        self._w(cmd)
        v = self._r()
        self._end()
        return v

    def write(self, cmd, v):
        self._begin()
        self._w(cmd)
        self._w(v)
        self._end()

    def burst(self):
        self._begin()
        self._w(0xBF)
        data = [self._r() for _ in range(8)]
        self._end()
        return data

    def ram_test(self):
        """Ghi 2 mẫu vào RAM 1 rồi đọc lại. True = giao tiếp 2 chiều OK."""
        self.write(0x8E, 0x00)            # tắt write-protect
        old = self.read(0xC3)
        ok = True
        for pattern in (0x5A, 0xA5, 0x00, 0xFF):
            self.write(0xC2, pattern)
            got = self.read(0xC3)
            if got != pattern:
                ok = False
        self.write(0xC2, old)
        return ok

    def release(self):
        for p in (self.ce, self.io, self.sclk):
            p.init(Pin.IN)


def hexs(values):
    return " ".join("%02X" % v for v in values)


def bcd(v):
    return (v >> 4) * 10 + (v & 0x0F)


print("=" * 50)
print("DS1302 diag: CE=GP%d  I/O=GP%d  SCLK=GP%d" % (CE, IO, SCLK))
findings = []

# 1. Mức nghỉ của I/O (DS1302 có điện trở kéo xuống ~40k bên trong)
io_idle = Pin(IO, Pin.IN)
Pin(CE, Pin.OUT, value=0)
idle = [io_idle.value() for _ in range(20)]
print("1. I/O idle (CE=0):", idle.count(1), "/ 20 lần đọc = 1")
if idle.count(1) > 10:
    findings.append("I/O (GP11) luôn mức 1 khi chip im lặng: chạm 3.3V hoặc chip không nối đúng.")

bus = Bus(CE, IO, SCLK)

# 2. Đọc thanh ghi
b1 = bus.burst()
b2 = bus.burst()
print("2. burst #1:", hexs(b1))
print("   burst #2:", hexs(b2))
single = [bus.read(0x81 + 2 * i) for i in range(8)]
print("   từng ô  :", hexs(single))
if all(v == 0x00 for v in b1 + b2):
    findings.append("Đọc toàn 0x00: chip không trả lời (VCC2 3.3V, GND, CE GP10, SCLK GP12 hoặc chip/hàn).")
elif all(v == 0xFF for v in b1 + b2):
    findings.append("Đọc toàn 0xFF: I/O (GP11) bị kéo lên/chạm 3.3V hoặc chip không lái được I/O.")
else:
    ch = b1[0] & 0x80
    wp = b1[7] & 0x80
    print("   CH (dừng dao động) =", 1 if ch else 0, " WP (khoá ghi) =", 1 if wp else 0)
    if not (b1[2] & 0x80):
        print("   giờ: 20%02d-%02d-%02d %02d:%02d:%02d" % (
            bcd(b1[6]), bcd(b1[4] & 0x1F), bcd(b1[3] & 0x3F),
            bcd(b1[2] & 0x3F), bcd(b1[1] & 0x7F), bcd(b1[0] & 0x7F)))
    if b1 != b2 and b1[1:] != b2[1:]:
        findings.append("2 lần đọc liền nhau khác nhau ở cả phút/giờ: tín hiệu nhiễu/chập chờn (dây/hàn I/O, SCLK).")

# 3. Giao tiếp 2 chiều qua RAM
ram_ok = bus.ram_test()
print("3. RAM ghi/đọc:", "OK" if ram_ok else "SAI")
if not ram_ok:
    findings.append("Ghi RAM rồi đọc lại sai: giao tiếp với DS1302 hỏng.")

# 4. Dao động thạch anh
if ram_ok:
    s1 = bus.read(0x81)
    if s1 & 0x80:
        print("4. CH = 1: dao động đang dừng (chip mới/mất pin). Bật thử...")
        bus.write(0x8E, 0x00)
        bus.write(0x80, s1 & 0x7F)
        s1 = bus.read(0x81)
    time.sleep_ms(2500)
    s2 = bus.read(0x81)
    print("4. giây: %02X -> %02X sau 2.5 s" % (s1, s2))
    if (s1 & 0x7F) == (s2 & 0x7F):
        findings.append("Giây không chạy: thạch anh 32.768 kHz không dao động "
                        "(hàn X1/X2, thạch anh hỏng hoặc sai loại - DS1302 cần thạch anh tải 6 pF).")

# 5. Nếu giao tiếp hỏng: thử các cách gán chân khác (phát hiện đảo dây trên PCB)
if not ram_ok:
    bus.release()
    print("5. Thử hoán vị CE / I/O / SCLK trên GP10-GP12...")
    pins = (10, 11, 12)
    working = []
    for ce in pins:
        for io in pins:
            for sclk in pins:
                if len({ce, io, sclk}) < 3 or (ce, io, sclk) == (CE, IO, SCLK):
                    continue
                b = Bus(ce, io, sclk)
                try:
                    if b.ram_test():
                        working.append((ce, io, sclk))
                finally:
                    b.release()
    if working:
        for ce, io, sclk in working:
            print("   CHẠY với CE=GP%d I/O=GP%d SCLK=GP%d" % (ce, io, sclk))
        findings.append("Dây trên board khác bản vẽ: sửa DS1302_CE_PIN / DS1302_IO_PIN / "
                        "DS1302_SCLK_PIN trong firmware/app.py (và main.py) theo dòng 'CHẠY' ở trên.")
    else:
        print("   không cách gán nào chạy")

bus.release()
print("-" * 50)
if findings:
    print("KẾT LUẬN:")
    for f in findings:
        print(" -", f)
else:
    print("KẾT LUẬN: DS1302 trả lời đúng, RAM ghi/đọc OK, giây có chạy.")
    print("Nếu firmware vẫn báo RTC ERROR, gửi lại toàn bộ log này.")
print("=" * 50)
print("Xong. Chạy 'mpremote reset' (hoặc rút/cắm lại) để firmware chạy lại.")
