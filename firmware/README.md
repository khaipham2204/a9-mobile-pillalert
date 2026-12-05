# Firmware PillAlert (Pico W + MicroPython)

| File | Vai trò | Cập nhật qua app (OTA)? |
| --- | --- | --- |
| `main.py` | Launcher: kiểm tra rollback, chạy `app.py`, safe mode khi lỗi | Không (chỉ USB) |
| `ota.py` | Nhận firmware qua BLE, backup, rollback | Không (chỉ USB) |
| `app.py` | Code chính (OLED, RTC, alarm, LED, buzzer) | Có |
| `pill_logic.py` | Logic thuần của app (ghép message BLE, ACK, kiểm tra kế hoạch, chữ ASCII) — tách riêng để mỗi file biên dịch trên board nhỏ hơn | Có |
| `ble_server.py`, `sh1106.py`, `ds3231.py` | Thư viện | Có |

## Chân (bo mạch DS3231)

| Linh kiện | Chân Pico W |
| --- | --- |
| OLED SH1106 (I2C0) | SDA GP4, SCL GP5 |
| RTC DS3231 (I2C1, địa chỉ 0x68) | SDA GP2, SCL GP3 |
| LED trạng thái | GP15 |
| Buzzer thụ động (PWM, 3 kHz) | GP16 |
| 6 LED slot thuốc (slot 1..6) | GP6, GP7, GP8, GP9, GP13, GP14 |
| Đo điện áp pin (ADC0, khối MEASURE: R1/R2 100k + C1 104) | GP26 (chân 31) |
| Báo có điện sạc: +5V của TP4056 (ADC1, cầu R5 10k / R6 15k) | GP27 (chân 32) |
| Báo sạc đầy: STDBY của TP4056 (qua R7 4.7k) | GP28 (chân 34) |

## Đo pin và báo sạc

Theo bản vẽ Pillbox_new 15/11/2026; phần thêm (rev B) vẽ ở trang 2 của
[docs/hardware/PCB_rev-pin-sac.pdf](../docs/hardware/PCB_rev-pin-sac.pdf).
Cổng type-C *3 cấp điện vào chân +5V/GND (5/6) của module TP4056 (U2); Output+
đi qua công tắc *1 ra lưới `3.7v` rồi vào VSYS. VBUS của Pico để trống, nên
firmware chỉ biết đang sạc nhờ 2 dây thêm vào GP27/GP28.

| Chân | Nối với | Linh kiện | Firmware |
| --- | --- | --- | --- |
| GP26 / ADC0 (31) | lưới `3.7v` (sau công tắc *1) | R1 100k, R2 100k, C1 104 — **đã có** (khối MEASURE) | `BATTERY_ADC_PIN = 26` |
| GP27 / ADC1 (32) | **+5V** của TP4056 (chân 5 của U2, nối cổng type-C) | **thêm** R5 10k, R6 15k | `USB_IN_ADC_PIN = 27` |
| GP28 (34) | **STDBY** của TP4056 (chân 6 của IC trên module) | **thêm** R7 4.7k | `CHARGE_FULL_PIN = 28` |
| VSYS (39) | lưới `3.7v` qua diode | **thêm** D1 SS14 / 1N5817 (anode 3.7v, cathode VSYS) | — |

```
 3.7v ──[R1 100k]──┬──[R2 100k]──┬── GND        (đã có - MEASURE)
                   ├──[C1 104]───┘
                   └─────────────────────► GP26 (chân 31)

 +5V (U2 chân 5) ──[R5 10k]──┬──[R6 15k]── GND   (thêm)
                             └───────────► GP27 (chân 32)

 STDBY (chân 6 IC) ──[R7 4.7k]───────────► GP28 (chân 34)   (thêm, kéo lên trong Pico)

 3.7v ──►|── VSYS (chân 39)                     (thêm D1, SS14)
```

**Cách firmware đọc**

| +5V (GP27) | STDBY (GP28) | Trạng thái | Icon |
| --- | --- | --- | --- |
| < 4 V | (bỏ qua) | không cắm sạc | ruột tô theo % pin (GP26); chưa đo được % thì ẩn |
| ≥ 4 V | 1 | đang sạc | vỏ pin + tia sét ở giữa |
| ≥ 4 V | 0 | sạc đầy | ruột tô kín + dấu tick |

- **GP26:** pin 4.2 V → GP26 nhận 2.1 V (`BATTERY_VOLTAGE_DIVIDER = 2.0`,
  vì R1 = R2). Cầu nằm sau công tắc nên tắt máy thì không tốn pin.
- **GP27:** 5 V × 15 / (10 + 15) = 3.0 V (5.5 V → 3.3 V, vẫn an toàn). Đọc bằng
  ADC nên khi chưa hàn (chân thả nổi) vẫn ra "không sạc".
- **GP28:** STDBY là open-drain: kéo xuống 0 khi sạc xong, thả nổi khi đang
  sạc. Module TP4056 không đưa STDBY ra pad: hàn dây vào chân 6 của IC, hoặc vào
  chân LED xanh/"đầy" phía nối với IC (không phải phía điện trở 1 k). Kiểm tra
  bằng đồng hồ: cắm type-C với pin đã đầy thì điểm đó ≈ 0 V. R7 hạn dòng vì phía
  LED được kéo lên 5 V. Không cần dây CHRG: +5V và STDBY đã đủ phân biệt 3 trạng
  thái.
- STDBY chỉ có nghĩa khi TP4056 có điện, nên firmware chỉ đọc GP28 khi GP27
  ≥ 4 V.
- **D1:** không có D1 thì khi cắm USB vào cổng của Pico (nạp code), 5 V từ VBUS
  qua diode trong Pico ra VSYS rồi chạy ngược vào pin, không qua TP4056. GP26
  vẫn đo ở phía anode (lưới `3.7v`) nên đo đúng điện áp pin.

## Nạp lần đầu (USB) — chỉ làm 1 lần

```sh
pip install mpremote
mpremote connect auto fs cp firmware/main.py firmware/ota.py firmware/app.py firmware/pill_logic.py firmware/ble_server.py firmware/sh1106.py firmware/ds3231.py : + reset
```

Hoặc dùng Thonny: mở từng file và chọn *Save as → Raspberry Pi Pico* với đúng tên file.

## Cập nhật qua app

1. Sửa code trong `firmware/` (ví dụ đổi chân OLED, đổi chữ trên màn hình trong `app.py`).
2. `npm run firmware:bundle` (tự chạy khi `npm start` / `npm run android`) → sinh `constants/firmwareBundle.ts`.
3. Reload app → màn hình **BLE devices** → kết nối board → **Update firmware**.

App chỉ gửi những file khác với file trên board (so sánh CRC32).

## Giao thức dữ liệu (characteristic `abcdefab-...-abcdefabcdef`)

- App gửi mỗi message = UTF-8 JSON + `"
"`, chia mẩu ≤ (MTU−3) byte, ghi có response, đúng thứ tự.
  Board ghép **bytes thô** (không decode từng mẩu), gặp `"
"` mới decode + parse. App cũ không có
  `"
"`: buffer bắt đầu `{` và parse được thì coi là đủ. Buffer > 4096 byte bị bỏ tới `"
"` kế tiếp;
  message dở dang quá 5 s hoặc ngắt kết nối thì bị xoá.
- Sau mỗi message board notify ACK trên cùng characteristic (< 180 byte):
  `{"type":"ack","id":<timestamp của message hoặc null>,"ok":true}` hoặc `..."ok":false,"error":"..."}`.
- IRQ BLE chỉ xếp hàng bytes; parse/kiểm tra/ghi RTC/lưu state/vẽ OLED/gửi ACK chạy trong main loop.
  OTA vẫn xử lý trong IRQ để trả lời từng gói nhanh.
- Kế hoạch (`SETTING_ALARM_TIME`) được kiểm tra toàn bộ trước khi áp dụng: sai một chỗ là giữ nguyên
  kế hoạch cũ và ACK `ok:false`. `durationSeconds` tối đa 600 s. Hai buổi trùng giờ thì bật LED cả hai buổi.
- Mỗi mốc alarm kêu tối đa 1 lần/ngày (ngày đã kêu được lưu flash). Reboot trong phút alarm không kêu lại;
  reboot qua giờ alarm thì kêu bù nếu chưa quá 5 phút. Alarm đến hạn khi alarm khác đang kêu được xếp hàng.
- Tên thuốc tiếng Việt được chuyển về không dấu khi hiện trên OLED (font chỉ có ASCII).

## Cơ chế an toàn

- Bản mới được nạp vào `/ota_new`, kiểm tra kích thước + CRC32, bản cũ chuyển vào `/ota_bak`.
  Chỉ nhận file `*.py` (không nhận `main.py`, `ota.py`, `boot.py`, `*.json`, `*.txt`...).
- Commit có journal (`state: "committing"` ghi trước khi đổi tên file): mất điện giữa chừng thì lần
  boot sau làm nốt (hoặc hoàn tác). Rollback cũng có journal (`rolling_back`) và chỉ xoá file **mới**.
  State OTA và state app đều ghi file tạm rồi rename.
- Board khởi động lại ở chế độ **chạy thử** (có watchdog 8s). Bản thử được xác nhận khi app hỏi INFO
  (board đã chạy ≥ 5 s và vòng lặp app vẫn chạy); reply INFO đó đã báo `state: "ok"`. Dự phòng: chạy
  liên tục 10 phút (BLE đã khởi tạo) cũng xác nhận. INFO trả thêm `build` (số build từ BEGIN).
- Crash hoặc treo khi chạy thử (hoặc lỗi lặp lại liên tục trong vòng lặp) → tự khôi phục bản cũ; app báo "rolled back" kèm lỗi.
- Lỗi OLED/pin không làm dừng app (OLED hỏng → bỏ qua vẽ, thử khởi tạo lại mỗi 10 s); alarm chạy độc lập.
  DS3231 đọc 2 lần phải khớp và hợp lệ (BCD, khoảng giá trị, ngày trong tháng, 12/24h); đọc lỗi thì dùng
  giờ tốt gần nhất + ticks, lỗi kéo dài hiện `RTC ERROR`. Cờ OSF (pin RTC hết) → coi như chưa đặt giờ.
- App crash khi không chạy thử → `main.py` reset lại tối đa 3 lần (bộ đếm `/crash_count.txt`, tự xoá
  sau 60 s chạy ổn). Quá 3 lần → **SAFE MODE**: OLED hiện thông báo, BLE vẫn chạy để nạp bản sửa lỗi,
  và vòng alarm tối thiểu (buzzer + LED theo lịch đã lưu) vẫn kêu đúng giờ.
- Sửa `main.py` hoặc `ota.py` thì phải nạp lại qua USB (nạp **cả hai** cùng lúc). Màn hình safe mode
  và vòng alarm safe mode dùng cố định chân trong `main.py` (OLED I2C0 GP4/GP5, buzzer PWM GP16, LED trạng thái
  GP15, LED slot, DS3231 I2C1 GP2/GP3).
- Chưa có pairing/ký firmware: ai kết nối BLE được cũng gửi được lệnh/OTA (cần quyết định sản phẩm).

## Kiểm thử trên PC

```sh
python tests/firmware-tests.py
```

Chạy firmware bằng CPython với `machine`/`bluetooth`/`time` giả và filesystem giả (mô phỏng mất điện
ở từng bước OTA). Không thay cho kiểm thử trên board thật.
