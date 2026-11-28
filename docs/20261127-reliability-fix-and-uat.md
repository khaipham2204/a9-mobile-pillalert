# PillAlert — Bản sửa cài đặt, thông báo, OTA và Bluetooth

Ngày 27/11/2026. Áp dụng biến thể **DS1302**. Baseline source
`519cb42fc2c465bf47be976db6d78e60cc35f595`, bundle `f307d46b` khớp chữ
App trong ảnh báo lỗi. Không dùng firmware DS3231 cho hộp DS1302.

## 1. Bốn phản hồi và bản sửa

| Phản hồi | Đã sửa trong source | Còn phải kiểm trên máy thật |
| --- | --- | --- |
| Khó cài, phải gửi file | Build script tự tạo Android native khi chưa có, xuất APK và SHA-256; quy trình link cài ở mục 2. EAS preview đã có internal distribution | Build/ký đúng key/version, publish APK hoặc EAS install URL và thử bằng trình duyệt tester. Chưa có URL phát hành mới từ lượt sửa này |
| Chỉ 1/4 lần nhắc trên điện thoại | Tạo channel trước xin quyền, kiểm channel có bị tắt, serialize lịch, ID cố định từng buổi, không cancel toàn bộ notification trước ghi; thêm plugin và Phone reminders card để kiểm/test/settings | Đo đủ bốn lần trên từng điều kiện foreground/background/khóa màn hình, đối chiếu hộp. Chưa kết luận nguyên nhân duy nhất từ ảnh hoặc unit test |
| OTA báo characteristic read failed | Hỏi CRC từng file để tránh reply tổng vượt MTU; INFO notify đầy đủ không bị ép ATT long-read; chỉ fallback read khi thiếu/truncated, kiểm version/state/CRC; dọn waiter/timer khi write lỗi, single-flight check và kiểm DATA offset | Upload→reboot→confirm/rollback trên hộp thật; BLE GATT cache/firmware cũ thiếu OTA cần kỹ thuật kiểm riêng |
| Bluetooth tự ngắt | Bounded foreground reconnect, recheck khi resume, đúng service PillAlert, cleanup lỗi; manual disconnect/OTA reboot giữ quyền điều khiển riêng; epoch chặn callback cũ | Khoảng cách/nhiễu/pin/nguồn/OS background phải đo. Đây không phải Android foreground service hoặc bảo đảm giữ BLE khi app bị OS kill |

Các test chạy actual TypeScript modules với fake native adapters, không gọi
điện thoại/hộp. Không đổi liều thuốc, lịch sử đã uống/bỏ qua hoặc tự xóa trạng
thái answered để ép nhắc lại. Reminder thử ghi rõ là test, không ghi nhận uống thuốc.

## 2. Cài bằng link

**Cho tester:** nhận **một link HTTPS cài bản đã duyệt**, mở bằng Chrome trên
Android → Download APK → mở file → cho phép trình duyệt cài ứng dụng từ nguồn
này nếu Android yêu cầu → Install. Không yêu cầu tester nhận source, ZIP,
chạy Expo Go hoặc cài Metro. Nếu Android báo xung đột chữ ký/phiên bản, dừng và
báo dev; **không gỡ app/xóa dữ liệu để vượt lỗi**, tránh mất lịch sử.

**Cho người build/phát hành:**

1. Dùng signing key hiện tại và versionCode không thấp hơn bản đã cài. Keystore,
   password và token giữ ngoài Git; không tạo key mới để thay bản đang dùng.
2. Cài Node/toolchain Android, pnpm 10 và dependency từ lockfile:

   ```sh
   pnpm install --frozen-lockfile
   pnpm typecheck
   pnpm lint
   pnpm test:reliability
   pnpm build:android
   ```

   Máy không có pnpm có thể dùng `npm exec --yes --package pnpm@10 -- pnpm
   install --frozen-lockfile`. Build local cần JAVA_HOME/ANDROID_HOME đúng;
   script tạo native bằng Expo prebuild nếu thiếu, không restore native từ repo khác.
   APK local sinh từ native template có thể dùng debug signing; build thành
   công **không chứng minh** nó có cùng chứng thư với bản tester đang cài.
   Máy build hiện dùng Android Studio JBR **25.0.4**; CMake ban đầu FAIL ở
   native modules do cảnh báo restricted native access. Recheck cùng source
   với `JAVA_TOOL_OPTIONS=--enable-native-access=ALL-UNNAMED` PASS bước CMake.
   Đây là cấu hình shell máy build cho JDK mới, không tắt TLS/lint/checks của app.
   Build tiếp theo bắt lỗi **Metaspace 512 MB** khi Kotlin snapshot/Android lint.
   Script đã nâng Metaspace lên **1536 MB**, giữ heap 2048 MB và giới hạn bốn
   Gradle worker; lần chạy lại từ cache PASS, không bỏ Android lint hoặc ABI.
3. Chọn một kênh đã được duyệt:
   - **EAS internal:** `pnpm exec eas build --platform android --profile preview`.
     Kiểm quyền truy cập build và gửi install URL do EAS trả về. Không lấy URL
     repo private/raw GitHub làm link APK cho người chưa có quyền.
   - **Host HTTPS của dự án:** upload đúng `dist/app-release.apk` cùng
     `dist/app-release.apk.sha256`, đặt tên bản bất biến và link tải cụ thể.
     Server trả APK thật (`application/vnd.android.package-archive` và filename
     tải xuống), không trang login/HTML. Không đổi nội dung một URL version cũ.
4. Dùng điện thoại tester/chế độ trình duyệt chưa đăng nhập để thử download,
   đối chiếu checksum, package/version/certificate rồi cài đè và kiểm dữ liệu
   còn nguyên. Ghi URL/build/SHA/signing certificate fingerprint trong report.
   Chưa có link được kiểm thì mục cài đặt vẫn OPEN, không gửi link mẫu như link thật.

Lệnh EAS ở đây là hướng dẫn cho owner release; lượt sửa source không tự khởi
chạy build cloud, đổi quyền public hoặc publish APK. Theo
[Expo Internal distribution](https://docs.expo.dev/build/internal-distribution/),
profile internal cung cấp install URL; owner kiểm thiết lập truy cập trước chia sẻ.

## 3. Kiểm thông báo trên điện thoại

1. Mở Home → **Phone reminders** → **Check phone reminders**. Cho phép
   Notifications; nếu app/channel bị tắt thì bật trong **Notification settings**.
2. Trên Android 12+, mở **Alarm settings** và cho phép Alarms & reminders nếu
   máy có màn hình quyền này. Kiểm âm lượng/chế độ im lặng, DND và cấu hình pin
   theo đúng ca test. Khai báo permission trong APK không tự cấp special access.
3. Bấm **Test phone notification**, chờ 5 giây. Test không xác nhận uống thuốc
   và không tự ra lệnh cho buzzer của hộp. Thử bốn lần, lưu giờ expected/actual;
   tiếp tục test lịch đồng bộ thật ở mục 5.
4. "3 phone reminders registered" chỉ chứng minh OS đã đăng ký lịch; không phải
   bằng chứng cả ba đã phát đúng giờ. Phone notification không phụ thuộc BLE.
5. Khi báo thiếu, chụp cả Phone reminders, quyền/channel/alarm và ghi lúc app
   mở/nền/bị force-stop. Force-stop/OS kill không được coi là cùng điều kiện
   với foreground; chưa có native BLE background service ở bản sửa này.

Theo [Expo Notifications SDK 57](https://docs.expo.dev/versions/v57.0.0/sdk/notifications/),
Android cần cấu hình permission/channel phù hợp; test bằng APK native thực.

## 4. OTA và kết nối

- **Bổ sung 28/11/2026 (firmware `ble_server.py`, cập nhật được qua OTA):** INFO
  reply được rút gọn `last_error`/`reason` (giữ phần cuối traceback) để luôn
  ≤ 244 byte = vừa một notify ở MTU 247, giữ nguyên `version`/`state`/`crcs`.
  Trước đó board vừa rollback có INFO ~455 byte (gộp CRC có thể >512 byte, quá
  giới hạn giá trị BLE) nên app phải long-read → "Characteristic … read failed".
  Đã test live trên hộp DS3231 + Realme RMX3370 (Android 13): OTA `ble_server.py`
  qua app → state ok; INFO với `last_error` 1000 ký tự chạy được ngay lần đầu.
  Nếu điện thoại không đàm phán được MTU 247 thì vẫn cần read fallback.

- Kết nối đúng hộp PillAlert DS1302, nguồn ổn định, ở gần điện thoại; dùng bản
  app đã có bản sửa. OTA thành công chỉ sau upload/reboot và board xác nhận
  state **ok** đúng version; upload hết byte hoặc HTTP/build thành công không đủ.
- OTA INFO notify hợp lệ được dùng trực tiếp. Truncated/mất notify mới cần
  read fallback; lỗi khác vẫn phải ghi FAIL/unknown, không báo cập nhật thành công.
- Nếu board không có OTA characteristic hoặc bootstrap không tương thích,
  kỹ thuật kiểm package/GATT/firmware đang chạy. `main.py` và `ota.py` là file
  lõi protected, **không cập nhật qua app**; thay chúng cần quy trình USB đúng
  board của [firmware README](../firmware/README.md). Bản sửa này không thay hai file đó.
- Mất BLE bất ngờ khi app foreground: thử reconnect tối đa năm lần, backoff
  1/2/4/8/16 giây. Manual Disconnect không tự nối lại; OTA tự quản lý reboot/
  reconnect nên không tranh với retry thông thường. Ra khỏi tầm xa hoặc tắt
  Bluetooth vẫn có thể mất kết nối; khi resume app xác minh lại trạng thái.

## 5. Bộ retest chung và DoD

Dùng hộp/điện thoại bench, dữ liệu test và người quan sát; không thay lịch dùng
thuốc của người đang sử dụng để thử lỗi. Ghi mỗi ca expected/actual, source SHA,
APK package/version/checksum/certificate, Android/model, board/version, quyền,
giờ điện thoại/hộp, BLE status và ảnh/video/log đã che dữ liệu cá nhân.
Tất cả ca thiết bị thật dưới đây **NOT_RUN** tại lúc viết, không lấy unit PASS thay.

| ID | Cách kiểm | Mong đợi / DoD |
| --- | --- | --- |
| PA-01 | Mở link cài ở Chrome chưa đăng nhập, tải/install APK trên tester | URL tải đúng APK, checksum/certificate/version khớp, không cần gửi file qua chat hoặc cấp quyền repo |
| PA-02 | Cài đè bản cũ cùng signing key; mở lịch/lịch sử trước và sau | Update thành công, dữ liệu giữ nguyên; khác key/downgrade phải báo rõ, không yêu cầu gỡ app |
| PA-03 | Tắt/bật notification permission và channel rồi Check phone reminders | Disabled không báo ready; khi cấp đủ quyền thì đủ ba registered IDs, không xóa notification ngoài PillAlert |
| PA-04 | Test phone notification bốn lần riêng khi app foreground | Đủ 4/4 alert điện thoại, giờ thực đo/âm thanh được ghi; không thêm bản ghi đã uống hoặc giả board beep |
| PA-05 | Lập bốn occurrence trên fixture riêng, sync/lưu thành công rồi quan sát phone và hộp | Đủ từng occurrence có phone alert + board buzzer theo lịch đúng, không dùng trạng thái taken của test trước để suy slot mới. Modal answered và OS notification ghi riêng |
| PA-06 | Chạy lịch với app background/khóa màn hình và sau resume | Có expected/actual độc lập với foreground; quyền alarm/pin/DND ghi rõ; miss thì FAIL, không cho PASS bằng mở lại app |
| PA-07 | Đổi giờ nhanh nhiều lần rồi đọc lại ba scheduled IDs và giờ cuối | Chỉ ba lịch hiện hành cuối cùng, không trùng/biến mất hoặc cancel toàn bộ lịch khác; dữ liệu không hợp lệ không thay lịch cũ |
| PA-08 | Giữ notification schedule, tắt BLE hoặc ra khỏi tầm hộp | Phone vẫn phát notification theo quyền/OS; không báo hộp đã nhận hoặc kết nối ready giả |
| PA-09 | OTA INFO khi notify đầy đủ và khi notify bị cắt/mất | Đầy đủ không cần long-read; fallback kiểm đúng response, lỗi vẫn được báo, không dùng stale request bytes làm info |
| PA-10 | Update firmware khác CRC, đợi reboot và xác nhận | Board state ok đúng bundle, file CRC đúng, progress/confirmation phản ánh thật; không flash sai RTC |
| PA-11 | Ngắt kết nối/nguồn giữa upload và thử lỗi trial trên bench | Không báo done giả; reconnect kiểm state, partial staging/rollback xử lý theo contract, app/hộp không mắc kẹt |
| PA-12 | Mất BLE bất ngờ khi foreground rồi cho hộp về tầm | UI cập nhật disconnected, reconnect có giới hạn và khôi phục listener; quá năm lần dừng retry, operator vẫn có thể nối thủ công |
| PA-13 | Manual Disconnect, chuyển hộp khi response/disconnect cũ về trễ | Không tự nối lại sau manual, callback cũ không clear hộp mới hoặc nhận nhầm dịch vụ BLE khác |
| PA-14 | OTA reboot trong lúc reconnect, BT off/on, background/resume | Không hai connection owner tranh nhau, không retry storm hoặc báo connected giả; đo và ghi rõ giới hạn background |

**Đóng bốn phản hồi:** install cần PA-01/02 PASS và URL thật; reminders cần
PA-03…08 PASS theo điều kiện được yêu cầu; OTA cần PA-09…11; BLE cần PA-12…14.
Mỗi lỗi có defect/retest/reviewer. Chưa đủ hardware/install/link evidence thì
chỉ ghi source verified, không ghi cả bốn phản hồi đã giải quyết trên máy tester.

## 6. Kiểm chứng source

`pnpm test:reliability`: **17 PASS** tại checkpoint source này, gồm scheduling
concurrency/permission/channel, OTA notify/read/write và BLE reconnect/identity/
manual/OTA ownership, CRC từng file/invalid CRC/version đổi khi đang kiểm.
Đã chạy lại test tại `E:\PillAlerts\Mobile\a9-mobile-pillalert`: 17 PASS;
typecheck bắt một lỗi suy luận kiểu CRC map, đã sửa và chạy lại PASS.
Full ESLint ở checkout kiểm chứng không có error, còn năm warning
hiện hữu ở DrugNoteModal và UI styles (không tắt rule để tạo PASS).

**Build APK tại đúng repo: PASS**, `assembleRelease` 2m27s ở lần chạy lại,
1036 tasks (68 executed/968 up-to-date), gồm Android `lintVitalRelease`.
File `dist/app-release.apk`, **60.690.378 bytes**, có JavaScript bundle và đủ
`arm64-v8a` / `armeabi-v7a`. `apksigner verify` PASS APK Signature Scheme v2.
Native merged release manifest có POST_NOTIFICATIONS/SCHEDULE_EXACT_ALARM/
RECEIVE_BOOT_COMPLETED/Bluetooth permissions và Expo notification components.

```text
APK SHA-256: 0920f9b71ea4c1e495b50e5d2e2c40e0e740bcbf82087fd698d2498e0dfc2c73
Package: com.anonymous.iot
versionName: 1.0.0
versionCode: 1
targetSdkVersion: 36
Signing: generated debug signing configuration, chưa là key release được đối chiếu
Branch: fix/pillalert-ds1302-reliability-20261127
Base SHA: 519cb42fc2c465bf47be976db6d78e60cc35f595
```

Checksum riêng nằm ở `dist/app-release.apk.sha256`. APK local chưa publish và
chưa được xác nhận tương thích chữ ký/version của bản tester đang cài. Repo
chưa có GitHub Release/APK khi kiểm ngày 27/11; lựa chọn kênh phát hành đang
chờ owner. **PA-01/02 và 12 ca native/hardware còn lại vẫn NOT_RUN**.
Không tự cài đè, uninstall/xóa dữ liệu, flash hoặc dùng app để gửi alarm thật.
Git delivery checkpoint (27/11/2026): owner requested merging this verified source candidate into `ds1302`. Verify the resulting branch HEAD for delivery. Source merge does not change hardware/target cases from NOT_RUN to PASS or authorize publishing the debug-signed APK.

Các thay đổi type/theme/CSS và JSX escape đi kèm sửa lỗi kiểm tra SDK 57 ở
baseline; không nâng phiên bản dependency hoặc bỏ strict/lint rules.
