# PillAlert — Theo dõi xử lý issue

Nguồn: rà soát toàn bộ project ngày 2026-11-30 (firmware, BLE/OTA, nhắc thuốc, native module Android).
Nhánh: `ds1302`. Trang chia sẻ: xem link trong tin nhắn bàn giao (bản HTML của file này).

## Chú thích

| Trạng thái | Ý nghĩa |
|---|---|
| ⬜ Todo | Chưa làm |
| ✅ Đã sửa | Đã giao, đang sửa |
| ✅ Đã sửa | Đã sửa trong code, chưa test trên thiết bị thật |
| 🧪 Đã test | Đã kiểm tra trên điện thoại/board thật |
| ⏸ Chờ quyết định | Cần quyết định sản phẩm trước khi làm |
| ⏭ Hoãn | Đã quyết định chưa làm ở đợt này |

| Nhóm | Phụ trách | Phạm vi file |
|---|---|---|
| FW | Agent firmware | `firmware/*.py` |
| BLE | Agent BLE/OTA | `store/bluetoothStore.ts`, `store/firmwareStore.ts`, màn BLE, `scripts/build-firmware.js` |
| REM | Agent nhắc thuốc | `store/homeStore.ts`, `components/home/**`, `modules/pillalert-alarms/**`, `app.json`, `App.tsx` |

## Hợp đồng giao thức mới (app ↔ board)

Thay đổi đồng thời ở firmware và app — **phải nạp firmware mới và cài app mới cùng lúc**.

- **Khung message (dữ liệu điện thoại → hộp):** JSON mã hoá UTF-8 + ký tự `\n` kết thúc, chia thành các gói ≤ MTU−3 byte. Board ghép byte thô tới `\n` rồi mới decode/parse. Vẫn nhận message cũ không có `\n` nếu parse được JSON.
- **ACK (hộp → điện thoại):** sau mỗi message board notify `{"type":"ack","id":<timestamp>,"ok":true|false,"error":"..."}`. App chỉ báo "đã lưu" khi nhận ACK `ok:true`.
- **OTA BEGIN** có thêm `build` (số nguyên tăng dần); INFO trả về `build`. App chỉ đề xuất cập nhật khi bundle mới hơn board.
- **Xác nhận bản thử:** board xác nhận khi nhận INFO sau ≥5 s chạy (chứng minh BLE còn sống); dự phòng tự xác nhận sau ~10 phút chạy ổn định.
- **INFO** được cắt theo MTU thật của kết nối (không cố định 244 byte).

## Danh sách issue

### 🔴 Ưu tiên 1 — có thể làm mất lần nhắc thuốc / hiểu sai

| # | Issue | Hướng xử lý | Nhóm | Trạng thái |
|---|---|---|---|---|
| 1 | Lỗi bất kỳ trong vòng lặp chính → SAFE MODE, hộp ngừng báo thức, BLE bị khởi động lại | try/except từng vòng lặp; lỗi OLED/pin không chết app; đếm crash + reset trước khi vào safe mode; safe mode vẫn báo thức tối thiểu | FW | ✅ Đã sửa |
| 2 | Lỗi trong callback BLE làm board ngừng phát sóng | try/except từng callback, `_advertise()` trong `finally` | FW | ✅ Đã sửa |
| 3 | Lưu kế hoạch: app báo "đã lưu" nhưng board có thể bỏ qua (ghép message theo `{…}` sai khi gói bị cắt sau `}`) | Khung `\n` + chia gói + ACK (xem hợp đồng) | FW + BLE | ✅ Đã sửa |
| 4 | "Remind me later" chỉ nhắc lại khi app đang mở | Alarm native một lần cho snooze; tự nhắc lại nếu chưa trả lời | REM | ✅ Đã sửa |
| 5 | Bật lại quyền thông báo không đặt lại lịch; Home không cảnh báo | Luôn đặt alarm native; đồng bộ khi app active; banner cảnh báo trên Home | REM | ✅ Đã sửa |
| 6 | Sửa giờ bỏ qua Lưu/Hoàn tác → điện thoại và hộp lệch giờ | Sửa trên bản nháp, chỉ áp dụng khi gửi thành công; Undo khôi phục giờ | REM | ✅ Đã sửa |
| 7 | Tự kết nối lại bỏ cuộc sau 5 lần, không nhớ hộp; connect không có timeout | Thử lại không giới hạn khi app mở (backoff ≤30–60 s); lưu id hộp; timeout 15 s; chỉ đặt mục tiêu sau khi connect thành công | BLE | ✅ Đã sửa |
| 8 | Board cũ có file lỗi không OTA được (INFO quá lớn) | Chế độ "cài lại toàn bộ" bỏ qua so CRC | BLE | ✅ Đã sửa |

### 🟠 Ưu tiên 2 — lỗi thật, ít gặp hơn

| # | Issue | Hướng xử lý | Nhóm | Trạng thái |
|---|---|---|---|---|
| 9 | OTA commit không nguyên tử; rollback có thể xoá file vừa khôi phục | Journal state `committing` + `new_files`; `boot_check` hoàn tất/hoàn tác; bọc lỗi | FW | ✅ Đã sửa |
| 10 | Bản mới được xác nhận sau 15 s, không kiểm tra BLE | Xác nhận khi nhận INFO từ app (+ dự phòng 10 phút) | FW + BLE | ✅ Đã sửa |
| 11 | Xử lý message trong IRQ BLE chen ngang vòng lặp chính (đọc DS1302 sai, crash `.index()`) | IRQ chỉ đẩy byte vào hàng đợi; xử lý trong vòng lặp chính | FW | ✅ Đã sửa |
| 12 | Giá trị đọc DS1302 không được kiểm tra | Kiểm tra khoảng, đọc 2 lần; lỗi thì dùng giờ tốt gần nhất + ticks | FW | ✅ Đã sửa |
| 13 | Báo thức trên hộp: mất/nổ đôi khi reboot, lưu kế hoạch đúng phút báo, trùng giờ 2 buổi, kế hoạch lỗi áp dụng một phần, bỏ qua offset múi giờ | Lưu ngày đã nổ, cửa sổ bắt kịp, giới hạn thời lượng, validate trước khi gán | FW | ✅ Đã sửa |
| 14 | Bấm thông báo Android không mở đúng buổi | Native trả slot từ intent; gọi `openDoseAlert(slot)` | REM | ✅ Đã sửa |
| 15 | Chế độ sửa / hộp thoại còn mở chặn popup nhắc vô thời hạn | Popup nhắc ưu tiên hơn chế độ sửa; hàng đợi nhiều buổi; tính cả Disclaimer | REM | ✅ Đã sửa |
| 16 | Reboot / đổi giờ: liều trong lúc tắt máy không báo, chờ mở khoá, chỉnh giờ lùi báo đôi | `lastFiredDay`, báo bù, `LOCKED_BOOT_COMPLETED` + direct boot, request code cố định | REM | ✅ Đã sửa |
| 17 | Đã trả lời trong app nhưng thông báo vẫn còn / nổ lại → nguy cơ uống trùng | Huỷ thông báo theo tag; truyền buổi đã trả lời xuống native | REM | ✅ Đã sửa |
| 18 | Trả lời sau nửa đêm bị ghi vào ngày hôm sau | Lưu ngày lúc mở popup, ghi nhận theo ngày đó | REM | ✅ Đã sửa |
| 19 | "Check reminders" / test notification cho kết quả an tâm giả | Kiểm tra alarm thật (`FLAG_NO_CREATE`), hiện trạng thái exact alarm, test qua đường native | REM | ✅ Đã sửa |
| 20 | Race khi kết nối và OTA (listener muộn, rò rỉ kết nối, OTA nhầm hộp, ACK DATA trùng, dùng link chết sau COMMIT) | Xem chi tiết trong review; sửa từng điểm | BLE | ✅ Đã sửa |
| 21 | So phiên bản firmware bằng "khác" → 2 điện thoại hạ cấp qua lại | Số `build` tăng dần, chỉ cập nhật khi bundle mới hơn | BLE + FW | ✅ Đã sửa |
| 22 | Không có bảo mật BLE: ai trong tầm sóng cũng đẩy được code / sửa lịch | Đã làm: OTA chỉ ghi file `.py` không thuộc file lõi, tối đa 16 file/phiên. Pairing + ký bundle: **cần quyết định** | FW | ✅ một phần / ⏭ Hoãn |
| 23 | iOS: bấm thông báo không mở popup (giây vs mili-giây); thiếu quyền Bluetooth trong Info.plist | Chuẩn hoá thời gian; thêm config plugin ble-plx | REM | ✅ Đã sửa |

### 🟡 Ưu tiên 3 — cải thiện

| # | Issue | Hướng xử lý | Nhóm | Trạng thái |
|---|---|---|---|---|
| 24 | Popup/trạng thái trong app trễ tới 30 s | Tick khớp đầu phút | REM | ✅ Đã sửa |
| 25 | INFO cắt cố định theo MTU 247 | Board ghi nhận MTU thật (`_IRQ_MTU_EXCHANGED`) | FW | ✅ Đã sửa |
| 26 | Nút "Bật Bluetooth" không tác dụng trên Android 12+ | Tự gửi intent; `Unauthorized` = thiếu quyền | BLE | ✅ Đã sửa |
| 27 | Lỗi nhỏ OTA: huỷ vẫn COMMIT, `trial` báo "up to date", INFO trễ, rò rỉ listener, đổi hộp không check; phiên OTA không timeout | Sửa từng điểm (app + board) | BLE + FW | ✅ Đã sửa |
| 28 | Ghi state trên board không nguyên tử | Ghi file tạm + rename, giữ bản `.bak` | FW | ✅ Đã sửa |
| 29 | Đọc pin không tin cậy (GP26 chưa có cầu phân áp) | Bỏ giá trị phi lý, trung bình trượt, bỏ mẫu lúc buzzer kêu | FW | ✅ Đã sửa |
| 30 | `bypassDnd` không có tác dụng; `USE_EXACT_ALARM` có thể bị Google Play từ chối | Đã làm: mục tuỳ chọn "Ring during Do Not Disturb"; `SCHEDULE_EXACT_ALARM` có `maxSdkVersion=32`. Chính sách Play với `USE_EXACT_ALARM`: **cần quyết định** | REM | ✅ một phần / ⏭ Hoãn |
| 31 | `btoa`/`atob` không hỗ trợ UTF-8 (tiềm ẩn, khi cho đặt tên thuốc) | Mã hoá UTF-8 đúng chuẩn (thuộc hợp đồng giao thức) | BLE | ✅ Đã sửa |
| 32 | Nhắc nhở theo `savedData`, bảng hiển thị `data` | Ghi rõ trên UI hoặc đổi cách làm | REM | ✅ Đã sửa |
| 33 | Accessibility cho người lớn tuổi (không hoàn tác, Skip sát "nhắc sau", nút nhỏ, thiếu nhãn) | Snackbar Undo, tách nút, nút ≥48 dp + nhãn, `accessibilityRole` | REM | ✅ Đã sửa |
| 34 | Test chủ yếu chạy trên mock | Thêm test cho homeStore, framing, OTA, firmware (CPython) | Cả 3 | ✅ Đã sửa |
| 35 | Biến `useEffect` thừa; `node_modules` cần cài lại | Xoá import; `pnpm install` | REM / dev | ✅ Đã sửa |

## Kết quả kiểm tra tự động (2026-11-30)

- Test Node (`npm run test:reliability`): **87/87 pass** (thêm test framing/ACK/reconnect/OTA, homeStore, logic nhắc thuốc).
- Test firmware trên PC (`python tests/firmware-tests.py`, giả lập `machine`/`bluetooth`/filesystem): **32/32 pass**, gồm mất điện ở mọi bước của OTA commit/rollback.
- Type-check: chỉ còn 2 lỗi môi trường (thiếu gói trong `node_modules` cũ — chạy `pnpm install`).
- **Chưa build/chạy trên thiết bị thật.** Code Kotlin chưa được biên dịch (máy rà soát không có Android SDK).

## Rủi ro cần kiểm tra trên thiết bị trước tiên

1. **RAM khi import `app.py` trên Pico W** — file ~44 KB (đã tách logic sang `pill_logic.py`). Nếu báo `MemoryError` lúc khởi động: biên dịch sẵn bằng `mpy-cross` (cần thêm `.mpy` vào danh sách cho phép của OTA).
2. **Kotlin chưa biên dịch** — build Android có thể lỗi compile; sửa theo log Gradle.
3. **Direct boot** (`LOCKED_BOOT_COMPLETED`, `directBootAware`): khởi động lại máy, *không mở khoá*, xem logcat. Nếu app crash → bỏ `directBootAware` và `LOCKED_BOOT_COMPLETED` khỏi manifest của module.
4. **Giả định về BTstack** chưa kiểm chứng: sự kiện MTU (21) có được phát; `gatts_notify` với dữ liệu tự truyền; đổi tên file đè lên file cũ trên littlefs.
5. **Số `build` của firmware**: bundle hiện tạo từ code *chưa commit* nên `build` = thời điểm hiện tại. **Sau khi commit phải chạy lại `pnpm firmware:bundle`** để `build` lấy theo thời điểm commit.

## Hoãn (quyết định 2026-11-30)

- **#22 Bảo mật BLE — chưa làm.** Đã có: OTA chỉ ghi file `.py` không thuộc file lõi. Chưa có: pairing (LE Secure Connections), ký bundle firmware → ai trong tầm Bluetooth vẫn gửi được lệnh và OTA. Cần làm trước khi phát hành rộng.
- **#30 Chính sách Google Play — chưa làm.** Vẫn khai báo `USE_EXACT_ALARM` (Play chỉ cho app báo thức/lịch). Nếu sau này phát hành lên Play và bỏ quyền này, phải bỏ luôn `maxSdkVersion="32"` của `SCHEDULE_EXACT_ALARM` trong manifest của module.

## Kiểm thử trên thiết bị (sau khi sửa)

- [ ] Nạp toàn bộ `firmware/*.py` qua USB (bao gồm `main.py`, `ota.py` — file lõi, và file mới `pill_logic.py`), xoá `ota_last_error.txt`. Lệnh mới trong `firmware/README.md`.
- [ ] Lưu kế hoạch 6 thuốc nhiều lần → hộp hiển thị đúng, app chỉ báo "đã lưu" khi hộp ACK.
- [ ] Rút điện / reset board đúng phút báo thức → không mất, không nổ đôi.
- [ ] Đi ra khỏi tầm Bluetooth 5 phút rồi quay lại → app tự kết nối lại.
- [ ] Nhắc thuốc khi app ở nền / bị vuốt tắt / sau khởi động lại máy.
- [ ] "Remind me later" rồi khoá máy → được nhắc lại.
- [ ] OTA từ board có file lỗi cũ → "Reinstall firmware" chạy được.
- [ ] Hai điện thoại khác phiên bản app → không hạ cấp firmware qua lại.

## Nhật ký

- 2026-11-30: Rà soát toàn bộ project, lập danh sách 35 issue. Giao 3 agent sửa song song (FW / BLE / REM).
- 2026-11-30: 3 agent hoàn thành. Điều phối viên sửa thêm: ACK của board được chia mẩu theo MTU và kết thúc bằng `
` (trước đó không tới được app khi MTU = 23); cập nhật 2 test cũ theo hành vi mới của #5; Home hiện "Reconnecting…" giữa các lần thử. Tạo lại firmware bundle (`de506af9`). Toàn bộ test tự động pass. Trạng thái: 33 issue ✅ Đã sửa (chưa test thiết bị), 2 issue ✅ một phần (#22, #30).
- 2026-11-30: Quyết định hoãn phần còn lại của #22 (pairing, ký firmware) và #30 (chính sách Play). Commit lên `ds1302` và port sang `ds3231`.
- 2026-12-02: Sửa 3 lỗi phát hiện khi test `0efae11` trên máy thật (Android 13), commit `bc0f5ce` (`ds3231`), port sang `ds1302`:
  - **Liều qua nửa đêm bị ghi sang ngày mới (nghiêm trọng).** Hàng đợi popup chỉ lưu số buổi, khi mở lại sau 00:00 lấy ngày hôm nay → Skip liều sáng 01/12 thành "Skipped" cho sáng 02/12 (im luôn nhắc sáng nay). Nay mọi alert mang **ngày của liều** (hàng đợi, snooze, notification, tap cold/warm start, event native, Undo); app giữ thêm bảng trả lời của hôm qua (`home:slotStatePrev`), trả lời ghi vào đúng ngày đó. Liều hôm qua chỉ hỏi lại trong cửa sổ catch-up (180 phút).
  - **Liều đã trả lời sau nửa đêm vẫn nổ lại (nguy cơ uống trùng).** App chỉ gửi bảng của hôm nay xuống native, native chỉ lưu một ngày và chỉ huỷ khi ngày = hôm nay → nhắc lại +10 phút của liều 23:58 vẫn nổ lúc 00:08, notification không bị huỷ, popup hỏi lại như liều hôm nay. Nay app gửi cả hai ngày; native lưu câu trả lời theo ngày (3 ngày gần nhất, `resolvedByDay`), ghi occurrence của follow-up và ngày của notification, chỉ huỷ follow-up/notification **của đúng ngày đó** (không đụng liều tối nay); event `onReminder` và `snooze` mang ngày; popup ghi "… yesterday" và tính trễ đúng qua nửa đêm.
  - **Alert "Bluetooth problem — disconnected" đè lên Today.** Kết nối xong `navigate("Tabs")` (React Navigation 7) **đẩy thêm** một Tabs lên trên màn "Connect your pillbox" (màn này vẫn mounted, có 2 Home) → lỗi mất kết nối hiện alert từ màn bị che, và vẫn còn sau khi tự kết nối lại. Nay `navigate` dùng `pop: true` (cả màn Camera), mất kết nối khi đang tự kết nối lại không đặt `error` (banner "Reconnecting…" là đủ), màn thiết bị chỉ hiện alert khi đang ở trước.
  - `test:reliability` chạy toàn bộ `tests/*.test.cjs` (bỏ `require` chéo để không chạy 2 lần); thêm test hồi quy cho 3 lỗi. Kotlin đã biên dịch (`compileReleaseKotlin`). Test trên máy thật (board DS3231): lỗi Bluetooth, cài đè bản cũ, nhắc/snooze/tap/Taken trong ngày đều đạt; tình huống qua nửa đêm chỉ có test tự động, cần kiểm tra lại vào nửa đêm.
