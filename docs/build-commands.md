# Các lệnh build trong project

Chạy tất cả lệnh từ thư mục gốc project. Project dùng `pnpm` (có `pnpm-lock.yaml`);
`npm run <script>` cũng chạy được các script dưới đây.

## Cài đặt

| Lệnh | Tác dụng |
|---|---|
| `pnpm install` | Cài `node_modules` |
| `pip install mpremote` | Công cụ nạp firmware qua USB cho Pico |

## App (Expo / React Native)

| Lệnh | Tác dụng |
|---|---|
| `pnpm start` | Đóng gói firmware rồi chạy Metro (`expo start`) cho dev client |
| `pnpm android` | Đóng gói firmware rồi `expo run:android`: build bản debug và cài lên điện thoại/emulator đang cắm |
| `pnpm ios` | `expo run:ios` (cần macOS) |
| `pnpm web` | Chạy bản web |
| `pnpm build:android` | Đóng gói firmware rồi build **APK release** bằng Gradle (`scripts/build-android.js`) |

`pnpm build:android` thực hiện:

1. `node scripts/build-firmware.js`
2. Nếu chưa có `android/gradlew`: `expo prebuild --platform android --no-install`
3. `android/gradlew.bat assembleRelease "-Dorg.gradle.jvmargs=-Xmx2048m -XX:MaxMetaspaceSize=1536m" --max-workers=4`
4. Copy APK ra `dist/app-release.apk` và ghi `dist/app-release.apk.sha256`

Bản release hiện ký bằng **debug keystore** (`android/app/build.gradle`).

### Cài APK lên điện thoại qua USB

Bật *Gỡ lỗi USB* trên điện thoại, cắm cáp, bấm *Cho phép* khi điện thoại hỏi.
`adb` nằm ở `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe` (chưa có trong PATH).

```powershell
$adb = "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe"
& $adb devices -l                       # phải thấy "device", không phải "unauthorized"
& $adb install -r dist\app-release.apk  # -r: cài đè, giữ dữ liệu
& $adb shell monkey -p com.anonymous.iot -c android.intent.category.LAUNCHER 1   # mở app
```

Nếu báo `INSTALL_FAILED_UPDATE_INCOMPATIBLE` (bản cũ ký khác key):
`& $adb uninstall com.anonymous.iot` rồi cài lại (mất dữ liệu app).

### EAS (build trên cloud)

Profile trong `eas.json`: `development`, `preview`, `production` (APK).

```sh
npx eas build --platform android --profile production
```

## Firmware (MicroPython trên Pico)

| Lệnh | Tác dụng |
|---|---|
| `pnpm firmware:bundle` | Đóng gói `firmware/*.py` (trừ `main.py`, `ota.py`, `boot.py`) thành `constants/firmwareBundle.ts` để app gửi OTA qua BLE |
| `mpremote connect auto fs cp firmware/main.py firmware/ota.py firmware/app.py firmware/pill_logic.py firmware/ble_server.py firmware/sh1106.py firmware/ds1302.py : + reset` | Nạp toàn bộ firmware qua USB (lần đầu, hoặc khi đổi `main.py`/`ota.py`) |
| `python -m mpremote connect auto run scripts/ds1302_diag.py` | Chẩn đoán DS1302 (sau đó `python -m mpremote connect auto reset`) |

Sau khi commit thay đổi firmware, chạy lại `pnpm firmware:bundle` để số `build`
lấy theo thời điểm commit thay vì thời điểm hiện tại.

## Kiểm tra

| Lệnh | Tác dụng |
|---|---|
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm lint` | ESLint |
| `pnpm test:reliability` | Test Node trong `tests/*.test.cjs` |
| `python tests/firmware-tests.py` | Test firmware trên PC |
