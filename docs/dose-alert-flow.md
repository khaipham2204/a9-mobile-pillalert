# Dose Alert & History — Luồng hoạt động

Tài liệu này mô tả luồng nhắc uống thuốc (`DoseAlertModal`) và ghi lịch sử
(`DoseHistory`), cùng các lỗi đã được sửa trong lần cập nhật này.

Các file liên quan:

- [screens/home.tsx](../screens/home.tsx) — timer, AppState, notification listeners, render modal
- [store/homeStore.ts](../store/homeStore.ts) — toàn bộ state + logic quyết định khi nào hiện modal
- [components/home/helpers.ts](../components/home/helpers.ts) — storage, time, speech, notification helpers
- [components/home/types.ts](../components/home/types.ts) — types + hằng số cấu hình
- [components/home/DoseAlertModal.tsx](../components/home/DoseAlertModal.tsx) — UI modal
- [components/home/DoseHistory.tsx](../components/home/DoseHistory.tsx) — UI danh sách lịch sử

---

## 1. Vấn đề đã gặp

> "Sau 1 khoảng thời gian vào app sẽ không hiện modal này nên không thể record
> history được."

### Nguyên nhân chính — so sánh `HH:mm` tuyệt đối + JS timer bị đóng băng

Logic cũ:

```ts
const currentMinute = nowAsTimeString();           // "08:30"
const matchedIndex = times.findIndex(
  (t, i) => t === currentMinute && !_alertedToday[`${i}`],
);
if (matchedIndex === -1) return;
```

Điều này chỉ đúng khi **có một tick của `setInterval(30s)` rơi đúng vào phút
`08:30`**. Cửa sổ trigger rộng đúng 60 giây.

Nhưng JS timer trong React Native bị **dừng hoàn toàn** khi app ở background
(Android Doze / iOS suspend), và bị **throttle** khi JS thread đang bận (BLE
monitor, render). Vì vậy:

1. App bị đưa xuống background lúc 08:00 → timer ngưng chạy.
2. 08:30 trôi qua, không có tick nào.
3. 08:35 người dùng mở app lại → `nowAsTimeString()` = `"08:35"` ≠ `"08:30"`
   → **không bao giờ khớp nữa trong ngày** → không có modal → không có history.

Đây chính là triệu chứng "sau một khoảng thời gian thì không hiện modal".

### Các nguyên nhân phụ (cũng chặn việc record history)

| # | Vấn đề | Hệ quả |
|---|--------|--------|
| 2 | `_alertedToday` được set **ngay khi hiện modal**, trước khi người dùng trả lời | Tap ra ngoài overlay để tắt modal → slot bị coi là "đã nhắc" → không nhắc lại trong ngày → không record được |
| 3 | `_alertedToday` chỉ ở memory, không persist | Restart app → mất → có thể nhắc lại slot đã uống (trùng history) |
| 4 | Không có `AppState` listener | Không có gì kiểm tra lại khi app quay lại foreground |
| 5 | `scheduleSlotNotifications` chỉ được gọi trong `subscribe((s) => s.times, …)` | Subscription chỉ chạy khi `times` **thay đổi**. Người dùng chưa từng sửa giờ (dùng `DEFAULT_TIMES`) → **không có notification nào được đặt, và không có xin quyền notification** → mất luôn đường fallback của OS |
| 6 | Chỉ lắng nghe `addNotificationResponseReceivedListener` | Chỉ chạy khi người dùng **tap** notification. Nếu app bị kill, response đã được gửi trước khi listener mount → mất. Nếu notification nổ lúc app đang foreground → không có gì mở modal |
| 7 | `if (editing) return` + exact match | Đang ở chế độ EDIT lúc đến giờ → bỏ qua tick, và vì exact match nên giờ đó mất luôn |
| 8 | Modal render bên trong `ScrollView` | Không phải nguyên nhân chính nhưng là anti-pattern trên Android |

---

## 2. Luồng hoạt động sau khi sửa

### 2.1 Bốn nguồn kích hoạt (trigger)

```
┌─────────────────────────────────────────────────────────────────────┐
│ A. In-app clock          setInterval(DOSE_CHECK_INTERVAL_MS = 30s)  │
│                                                    → checkDoseAlerts()│
├─────────────────────────────────────────────────────────────────────┤
│ A'. First mount ever      chạy 1 lần duy nhất thay cho tick đầu tiên │
│    (fresh install)                          → checkInitialDoseAlert()│
│    ← bỏ qua DOSE_CATCH_UP_MINUTES, xem mục 2.2b                     │
├─────────────────────────────────────────────────────────────────────┤
│ B. AppState "active"     app quay lại foreground   → checkDoseAlerts()│
│    ← đây là thứ bù lại khoảng thời gian timer bị đóng băng            │
├─────────────────────────────────────────────────────────────────────┤
│ C. OS notification (expo-notifications, DAILY trigger)               │
│    C1. useLastNotificationResponse()  → tap (cả cold start & warm)   │
│    C2. addNotificationReceivedListener() → nổ lúc app ở foreground   │
│                                                   → openDoseAlert(i) │
└─────────────────────────────────────────────────────────────────────┘
```

A, A' và B đi qua `checkDoseAlerts()` (có kiểm tra cửa sổ due).
C đi qua `openDoseAlert(slotIndex)` (mở trực tiếp, chỉ chặn nếu slot đã trả lời).

### 2.2 `checkDoseAlerts()` — thuật toán quyết định

```
1. rollOverDay(_slotState)
   → nếu _slotState.date !== hôm nay: reset { date: today, resolved: {} }
     và xoá _snoozedUntil.   (session sống qua nửa đêm vẫn hoạt động)

2. Nếu isDoseAlertBlocked() → return
   (đang sửa / đang gửi BLE / đang mở BẤT KỲ popup nào khác)
   ⚠️ KHÔNG mark gì cả. Khi màn hình rảnh lại, subscription "flush" tự gọi
   lại checkDoseAlerts() sau MODAL_SETTLE_MS (400ms) → không mất slot nào.
   openDoseAlert() (đường notification) dùng chung điều kiện này: nếu bị chặn
   thì lưu slot vào _pendingDoseAlert, flush sẽ mở nó sau.

3. nowMin = giờ hiện tại tính theo phút-từ-nửa-đêm (minutesOfDay())

4. Với mỗi slot i:
      slotMin = timeToMinutes(times[i])        // null nếu dữ liệu lỗi → bỏ qua
      lateBy  = nowMin - slotMin

      bỏ qua nếu lateBy < 0                       (chưa đến giờ)
      bỏ qua nếu lateBy > DOSE_CATCH_UP_MINUTES   (quá muộn, 180 phút)
      bỏ qua nếu _slotState.resolved[i]           (đã Taken / Skip hôm nay)
      bỏ qua nếu _snoozedUntil[i] > now          (vừa tap ra ngoài để tắt)

   → chọn slot có slotMin LỚN NHẤT (gần hiện tại nhất) nếu có nhiều slot due.

5. set doseAlertIndex = slot đó  → modal hiện
6. speakDoseReminder(slot, drugs)  → đọc TTS danh sách thuốc
```

**Điểm cốt lõi của bản sửa:** thay so sánh bằng (`===`) bằng **cửa sổ due**
`0 ≤ lateBy ≤ DOSE_CATCH_UP_MINUTES`. Mở app muộn 2 tiếng vẫn nhận được modal và
vẫn record được history (modal hiển thị thêm dòng `⏰ X min late`).

### 2.2b `checkInitialDoseAlert()` — alert bắt buộc ở lần mở app đầu tiên

> Yêu cầu bổ sung: **sau khi cài đặt xong, lần đầu tiên vào app phải luôn có
> một popup alert**, tuỳ theo thời điểm cài đặt/mở app — cụ thể là slot có giờ
> gần nhất **đã qua** so với hiện tại, kể cả khi đã trễ hơn
> `DOSE_CATCH_UP_MINUTES` (180 phút).

Cách hiện thực (không đổi hành vi những lần mở app sau):

1. `home:firstLaunchDone` (MMKV boolean) — cờ đánh dấu app đã từng chạy qua
   bước check này.
2. `checkInitialDoseAlert()` được gọi **thay cho tick đầu tiên** của
   `checkDoseAlerts()` khi màn hình Home mount (xem `screens/home.tsx`):
   - Nếu cờ đã bật → gọi `checkDoseAlerts()` bình thường (có catch-up cap).
   - Nếu cờ **chưa** bật (fresh install, hoặc user xoá app data) → set cờ
     ngay, rồi gọi `checkDoseAlerts({ ignoreCatchUp: true })`.
3. `checkDoseAlerts(opts)` nhận thêm `opts.ignoreCatchUp`: khi bật, cận trên
   của cửa sổ due (`catchUpCap`) là `+Infinity` thay vì `DOSE_CATCH_UP_MINUTES`
   — thuật toán chọn slot (mục 2.2, bước 4) không đổi, chỉ nới lỏng điều kiện
   `lateBy > catchUpCap`.

Hệ quả:

- Nếu có ít nhất một slot đã qua giờ trong ngày → modal hiện ngay cho slot đó
  (slot gần hiện tại nhất trong số các slot đã qua), bất kể trễ bao lâu.
- Nếu tất cả slot đều **chưa tới giờ** (vd cài đặt lúc 6h sáng, slot đầu là
  08:30) → không có slot nào due → không ép hiện modal; luồng bình thường
  (A/B/C) sẽ tự nhắc khi tới giờ.
- Cờ `home:firstLaunchDone` chỉ được set **một lần trong đời cài đặt** (persist
  qua MMKV) → những lần mở app sau đó luôn dùng `DOSE_CATCH_UP_MINUTES` như cũ.

### 2.3 Ba cách đóng modal — ba ý nghĩa khác nhau

| Hành động | Store action | `_slotState.resolved` | History | Hiện lại hôm nay? |
|-----------|--------------|----------------------|---------|-------------------|
| Nút **✓ Taken** | `handleDoseConfirm` | `"taken"` | ✅ ghi 1 `DoseRecord` | Không |
| Nút **Skip** | `handleDoseSkip` | `"skipped"` | ❌ không ghi | Không |
| Nút **Remind me in 5 min** / back | `snoozeDoseAlert` | *không đổi* | ❌ | **Có**, sau `DOSE_SNOOZE_MINUTES` (5 phút) — kể cả khi app ở nền (alarm native, mục 6) |

> Cập nhật 30/11/2026: tap ra vùng tối **không** còn đóng/snooze modal (mục 6.6).

Trước đây cả ba đều chạy chung `onDismiss` → mọi cách đóng đều "đốt" luôn slot
của ngày hôm đó. Đây là lý do thứ hai khiến history không được ghi.

Cả ba đều gọi `Speech.stop()` để tắt TTS.

### 2.4 Persistence (MMKV, `store/storage.ts`)

Ghi qua `useHomeStore.subscribe(selector, …)`:

| Key | State | Ghi chú |
|-----|-------|---------|
| `home:drugData` | `savedData` | |
| `home:photos` | `photos` | |
| `home:time` | `times` (**chỉ giờ đã commit** — nháp `draftTimes` không persist, mục 6.3) | reset snooze của slot bị đổi giờ và gọi `syncSlotNotifications()` |
| `home:doseHistory` | `history` | |
| `home:slotState` | `_slotState` | **mới** — bảng trả lời theo ngày |
| `home:firstLaunchDone` | — (đọc/ghi trực tiếp, không phải Zustand state) | **mới** — cờ boolean, chỉ set 1 lần khi `checkInitialDoseAlert()` chạy lần đầu |

`loadSlotState()` khi khởi động sẽ **bỏ qua** dữ liệu nếu `date` không phải hôm
nay, nên câu trả lời của hôm qua không thể làm im lặng hôm nay.

### 2.5 OS notifications

`syncSlotNotifications(times)` = `requestNotificationPermission()` +
`scheduleSlotNotifications(times)` (cancel all → đặt lại 3 `DAILY` trigger, mỗi
notification mang `data: { slotIndex, slotKey }`).

Được gọi ở **hai** nơi:

1. `useEffect(…, [])` trong [screens/home.tsx](../screens/home.tsx) → mỗi lần
   app khởi động (sửa nguyên nhân #5).
2. Subscription của `times` → mỗi khi người dùng đổi giờ.

#### Độ trễ notification trên Android (đã sửa)

`expo-notifications` chỉ dùng alarm **chính xác** (`setExactAndAllowWhileIdle`)
khi app có quyền exact alarm; nếu không, trên Android 12+ nó dùng
`setAndAllowWhileIdle` — alarm **không chính xác**, OS gom nhóm và có thể nổ
trễ vài phút (nặng hơn khi máy ở Doze). Trước đây manifest không có quyền này
→ mọi nhắc nhở đều bị trễ.

- `app.json` thêm `SCHEDULE_EXACT_ALARM`, `USE_EXACT_ALARM`,
  `RECEIVE_BOOT_COMPLETED` (cần chạy lại `npx expo prebuild` vì `android/` là
  thư mục generate).
- `scheduleSlotNotifications()` tạo channel `dose-reminders` với importance
  `MAX` (hiện heads-up, có âm thanh/rung, bỏ qua DND) và gắn `channelId` vào
  trigger. Trước đây notification rơi vào channel mặc định nên chỉ hiện im lặng
  trong thanh thông báo.
- Một số hãng (Xiaomi, Oppo, Samsung…) vẫn có thể chặn alarm nếu app bị tối ưu
  pin — người dùng cần tắt battery optimization cho app.

---

## 3. Danh sách thay đổi

### `components/home/types.ts`

- Thêm type `SlotResolution` (`"taken" | "skipped"`) và `SlotDayState`
  (`{ date, resolved }`).
- Thêm hằng số: `STORAGE_KEY_SLOT_STATE`, `STORAGE_KEY_FIRST_LAUNCH_DONE`
  (**mới**), `DOSE_CATCH_UP_MINUTES` (180), `DOSE_SNOOZE_MINUTES` (5),
  `DOSE_CHECK_INTERVAL_MS` (30 000).

### `components/home/helpers.ts`

- Thêm `todayKey()`, `minutesOfDay()`, `timeToMinutes()` (trả `null` khi dữ liệu
  giờ bị lỗi thay vì `NaN`).
- Thêm `loadSlotState()` — chỉ trả về dữ liệu của đúng ngày hôm nay.
- Thêm `syncSlotNotifications()` = xin quyền + schedule, an toàn khi gọi lại.
- `scheduleSlotNotifications()` bỏ qua các slot có giờ không parse được.
- **Thêm** `hasCompletedFirstLaunch()` / `markFirstLaunchDone()` — đọc/ghi cờ
  `home:firstLaunchDone` (mục 2.2b).

### `store/homeStore.ts`

- **Bỏ** `_alertedToday` / `_lastAlertDate`.
- **Thêm** `_slotState` (persist) và `_snoozedUntil` (memory).
- `checkDoseAlerts()` viết lại theo cửa sổ due + catch-up (mục 2.2); nay nhận
  thêm `opts?: { ignoreCatchUp?: boolean }` để nới cận trên của cửa sổ due
  thành `+Infinity`.
- **Thêm** `checkInitialDoseAlert()` (mục 2.2b) — gọi một lần khi Home mount;
  bỏ qua catch-up cap nếu đây là lần chạy đầu tiên trong đời cài đặt.
- `handleDoseConfirm()` nay cũng mark slot là `"taken"`.
- **Thêm** `handleDoseSkip()`, `snoozeDoseAlert()`, `openDoseAlert()`.
- **Bỏ** `setDoseAlertIndex()` — setter thô này bỏ qua toàn bộ kiểm tra
  resolved/snooze; dùng `openDoseAlert()` / `snoozeDoseAlert()` thay thế.
- Thêm subscription persist `_slotState`; subscription `times` dùng
  `syncSlotNotifications` và reset snooze.

### `screens/home.tsx`

- Thêm `AppState` listener → `checkDoseAlerts()` khi app trở lại `"active"`.
- Đổi sang `Notifications.useLastNotificationResponse()` (xử lý cả cold start)
  + thêm `addNotificationReceivedListener` cho trường hợp foreground; có kiểm
  tra "tuổi" của notification để không replay tap của ngày hôm trước.
- Gọi `syncSlotNotifications()` một lần khi mount.
- **Thêm** — tick đầu tiên của `useEffect` mount gọi `checkInitialDoseAlert()`
  thay vì `checkDoseAlerts()` (mục 2.2b); các tick sau (interval, AppState)
  vẫn dùng `checkDoseAlerts()` như cũ.
- Truyền `onSkip` / `onSnooze` / `scheduledTime` cho `DoseAlertModal`.
- Đưa các `Modal` ra ngoài `ScrollView` (bọc trong một `View flex-1`).

### `components/home/DoseAlertModal.tsx`

- `onDismiss` → tách thành `onSkip` (nút Skip) và `onSnooze` (tap ngoài / back).
- Nhận thêm `scheduledTime`, hiển thị giờ dự kiến và `⏰ X min late` khi trễ.

---

## 4. Cấu hình / tinh chỉnh

Tất cả ở [components/home/types.ts](../components/home/types.ts):

- `DOSE_CATCH_UP_MINUTES = 180` — mở app muộn quá 3 tiếng thì không nhắc nữa.
  Muốn "nhắc đến hết ngày" thì đặt `24 * 60`.
- `DOSE_SNOOZE_MINUTES = 5` — khoảng im lặng sau khi tap ra ngoài.
- `DOSE_CHECK_INTERVAL_MS = 30_000` — tần suất tick. Không cần nhỏ nữa vì logic
  đã dùng cửa sổ chứ không còn khớp phút tuyệt đối.
- `STORAGE_KEY_FIRST_LAUNCH_DONE` — key MMKV giữ cờ "đã chạy alert lần đầu".
  Xoá key này (hoặc xoá toàn bộ app data) để giả lập lại trạng thái fresh
  install khi test mục 2.2b.

---

## 5. Cách kiểm thử

1. **Catch-up (bug gốc):** đặt giờ slot = hiện tại + 2 phút → đưa app xuống
   background (nút Home) → đợi qua giờ đó 3–4 phút → mở lại app.
   → Modal phải hiện kèm `⏰ X min late`; bấm **✓ Taken** → thấy bản ghi mới
   trong Dose History.
2. **Snooze:** khi modal hiện, tap ra vùng tối bên ngoài → modal đóng → sau 5
   phút (hoặc tạm hạ `DOSE_SNOOZE_MINUTES`) modal hiện lại.
3. **Skip:** bấm **Skip** → modal đóng và **không** hiện lại trong ngày, không
   có bản ghi history.
4. **Chống trùng sau restart:** bấm **✓ Taken**, kill app, mở lại trong cửa sổ
   catch-up → modal **không** hiện lại (nhờ `home:slotState`).
5. **Qua nửa đêm:** sửa ngày hệ thống sang ngày mai → tick tiếp theo phải reset
   `resolved` và nhắc lại các slot của ngày mới.
6. **Alert lần đầu sau cài đặt (mục 2.2b):** xoá app data (hoặc cài mới) để
   `home:firstLaunchDone` không tồn tại → chỉnh giờ hệ thống qua ít nhất 1 slot
   (vd 10:00 sáng, slot MORNING = 08:30) → mở app.
   → Modal phải hiện **ngay lập tức** cho slot 08:30 dù đã trễ hơn
   `DOSE_CATCH_UP_MINUTES`, kèm dòng `⏰ X min late`.
   → Kill app, mở lại lần nữa (không xoá data) → modal **không** ép hiện nữa
   nếu đã ngoài catch-up cap (cờ `home:firstLaunchDone` đã set).
7. **Alert lần đầu, chưa tới slot nào:** xoá app data, chỉnh giờ hệ thống về
   trước slot đầu tiên (vd 06:00, slot đầu 08:30) → mở app → không có modal
   nào bị ép hiện (vì chưa slot nào due) — alert sẽ đến bình thường qua
   trigger A/B/C khi tới 08:30.

---

## 6. Cập nhật 30/11/2026 — nhắc nhở native, snooze, nháp giờ, a11y

Số trong ngoặc là số issue trong danh sách theo dõi của team.

### 6.1 Module native `modules/pillalert-alarms` (Android)

| Alarm | Request code | Action | Ghi chú |
|-------|--------------|--------|---------|
| Hằng ngày | `0x5A1000 + slot` | `DAILY` | `setAlarmClock`; trước đây là 16 bit `hashCode` (alarm cũ `FIRE` được huỷ khi re-arm) |
| Snooze / nhắc lại | `0x5A2000 + slot` | `FOLLOW_UP` | một alarm/slot; gắn với *occurrence* `yyyy-MM-dd@HH:mm` |
| Test | `0x5A3000` | `TEST` | cùng đường alarm → receiver → channel |

- **Một notification tag cho mỗi slot** (`pillalert-slot-<i>`) cho cả lần nhắc
  chính, snooze, nhắc lại và catch-up → bản mới thay bản cũ, huỷ được theo tag.
- **Nhắc lại khi chưa trả lời (4):** sau lần nhắc chính, cứ 10 phút nhắc lại,
  tối đa 3 lần (`RENOTIFY_MS`, `MAX_RENOTIFY`). Snooze từ app
  (`snooze(slot, atMillis)`) dùng cùng alarm, sau đó cũng nhắc lại tối đa 3 lần.
  Follow-up chỉ hợp lệ cho occurrence nó được đặt — đổi giờ / sang ngày mới thì bỏ.
- **Đã trả lời (17):** app đẩy danh sách slot đã Taken/Skip của hôm nay **và
  hôm qua** (`setResolvedSlots(day, slots)`, mỗi ngày một lần gọi) mỗi khi
  `_slotState` / `_prevSlotState` đổi → native lưu theo ngày (`resolvedByDay`,
  3 ngày gần nhất), huỷ notification + follow-up **của liều thuộc ngày đó**
  (không đụng liều cùng buổi của ngày hôm sau), và không nhắc liều đó nữa (kể
  cả khi slot bị dời giờ muộn hơn). *(Cập nhật 02/12/2026.)*
- **Một lần cho mỗi occurrence (16):** native lưu `lastFired[slot]`. Nhắc chính
  và catch-up đều kiểm tra → không bao giờ nhắc hai lần cùng occurrence (đặt lại
  đồng hồ lùi, alarm trùng…).
- **Reboot / đổi giờ (16):** `RearmReceiver` re-arm khi `LOCKED_BOOT_COMPLETED`,
  `BOOT_COMPLETED`, `TIME_SET`, `TIMEZONE_CHANGED`, `MY_PACKAGE_REPLACED`, đổi
  quyền exact alarm. Với boot / đổi giờ / múi giờ: liều đã qua ≤ 3 h, chưa nhắc,
  chưa trả lời → hiện 1 notification "Missed while the phone was off". Không
  catch-up khi cập nhật app (bản cũ không có `lastFired` → có thể nhắc trùng).
- **Direct boot:** danh sách nhắc nằm ở *device-protected storage* (tự chuyển từ
  bản cũ khi máy đã mở khoá); hai receiver `directBootAware` → alarm chạy cả
  trước lần mở khoá đầu sau reboot (khi đó notification không có tap action vì
  activity chưa chạy được). Ghi `SharedPreferences` bằng `commit()` trước khi arm.
- **Tap notification (14):** intent mở app mang `pillalertSlotIndex` +
  `pillalertDay`. JS đọc **một lần** qua `consumeTappedReminder()` (cold start:
  intent của activity; đang chạy: `OnNewIntent` + event `onReminderTap`) →
  `openDoseAlert(slot, day)`. Tap notification của hôm qua mở **liều hôm qua**
  nếu còn trong cửa sổ catch-up, cũ hơn thì bỏ qua. Event `onReminder` cũng
  mang `day`. *(Cập nhật 02/12/2026.)*
- **Chẩn đoán (5, 19):** `getStatus(channelId)` (notifications, importance của
  channel, exact alarm, quyền DND), `getDailyReminders()` thêm `armed`
  (PendingIntent `FLAG_NO_CREATE`) và `lastFired`, `scheduleTest()`.
- Quy tắc thời gian thuần nằm ở `ReminderTime` (Kotlin) và được **sao chép** sang
  [`modules/pillalert-alarms/schedule.ts`](../modules/pillalert-alarms/schedule.ts)
  để unit test — sửa một bên phải sửa bên kia.

iOS / build không có module: snooze là notification `TIME_INTERVAL`
(`pillalert-snooze-<slot>`), trả lời thì huỷ snooze và dismiss notification đang
hiện. **Chưa có nhắc lại tự động trên iOS.**

### 6.2 Luôn arm + cảnh báo trên Home (5)

- Android native: `syncSlotNotifications()` **luôn** arm alarm, kể cả khi chưa có
  quyền / channel bị chặn (receiver tự kiểm `areNotificationsEnabled()`), và trả
  `false` = "chưa sẵn sàng". Bật quyền sau đó là đủ, không cần mở lại app.
  Expo fallback giữ hành vi cũ (không đặt khi chưa có quyền).
- `AppState "active"` → `syncRemindersFromStore({ prompt: false })` (idempotent,
  không bật hộp thoại xin quyền), `checkDoseAlerts()` và đọc tap đang chờ.
- `ReminderHealthBanner` trên Home (khi plan có thuốc): notifications tắt →
  *App notification settings*; channel "Dose reminders" bị chặn → *Channel
  settings*; exact alarm không được phép → *Alarms & reminders*
  (`REQUEST_SCHEDULE_EXACT_ALARM`). Tự ẩn khi quay lại app đã sửa xong.

### 6.3 Giờ là nháp cho tới khi hộp nhận (6, 32)

- `times` = giờ **đã commit** (persist, dùng để arm nhắc nhở, tính "Today").
  Khi bấm Edit, `draftTimes` = bản sao; TimePicker chỉ sửa nháp.
- `handleSave()` gửi `draftTimes`; chỉ khi `sendPayload` trả `true` (board ACK)
  mới commit **cùng lúc** `savedData` + `times` → một lần re-arm.
- `revertPendingEdit()` / thoát edit bỏ nháp. Giờ không hợp lệ không gửi.
- Home ghi rõ: *"Phone reminders follow the plan saved to the pillbox"* (khi đang
  sửa: *"— your changes count once you save them."*). Lý do chọn: nhắc nhở điện
  thoại và còi của hộp luôn theo **cùng một** kế hoạch; sửa dở không làm điện
  thoại nhắc giờ mà hộp không biết.

### 6.4 Hàng đợi alert và chế độ sửa (15, 18)

- Edit mode **không** chặn dose alert nữa: liều tới giờ được ưu tiên, bản sửa dở
  vẫn nằm trong store bên dưới, trả lời xong quay lại sửa tiếp. Chỉ chặn khi có
  popup khác đang mở (time picker, popup số viên — nay ở store `qtyPopup`, label,
  note, preview, BLE prompt, send success/error), đang gửi BLE, hoặc
  `DisclaimerModal` đang hiện (`externalModals`, modal tự đăng ký).
- `_pendingDoseAlerts` là **hàng đợi** (không trùng, giữ thứ tự); flush mở lần
  lượt từng slot còn hỏi được, hết hàng đợi thì chạy `checkDoseAlerts()`.
- `doseAlertDate` = ngày **của liều** (không phải ngày lúc hiện popup). Mỗi mục
  trong hàng đợi là `{ slot, date }`, nên liều 23:52 xếp hàng rồi hiện sau nửa
  đêm vẫn là liều hôm qua. Trả lời ghi vào bảng của đúng ngày đó (`_slotState`
  hôm nay / `_prevSlotState` hôm qua, persist `home:slotStatePrev`), lịch sử có
  `scheduledFor` = ngày đó, và **không** đánh dấu liều cùng giờ của ngày mới.
  *(Cập nhật 02/12/2026.)*

### 6.5 Tick theo phút (24)

`startMinuteTicker()` (today.ts) đặt `setTimeout` tới ngay sau ranh giới phút
(`60_000 − now % 60_000 + 250 ms`), tối đa 30 s, đặt lại sau mỗi tick. Dùng cho
`useNow()` và `checkDoseAlerts()` → liều 08:30 hiện lúc 08:30:00, không trễ tới 30 s.

### 6.6 Người lớn tuổi (33)

- Sau **I took them / Skip**: snackbar *Undo* ~5 s (không chặn alert khác); Undo
  xoá bản ghi / câu trả lời và hỏi lại. Snooze hiện giờ sẽ nhắc lại.
- *Remind me in 5 min* (viền xanh) tách khỏi *Skip this dose* (màu cảnh báo, hàng
  riêng, có vạch ngăn). Tap vùng tối **không** làm gì; nút back Android = snooze
  và snackbar nói rõ.
- Nút ▲/▼ 64×56 dp, có `accessibilityLabel`, giữ để tăng/giảm liên tục; ô số là
  `adjustable` cho TalkBack/VoiceOver. Các nút dose sheet / "Record this dose" có
  `accessibilityRole` + nhãn.

### 6.7 Quyền & chính sách

- `SCHEDULE_EXACT_ALARM` chỉ khai báo trong manifest của module với
  `android:maxSdkVersion="32"` (bỏ khỏi `app.json` để thuộc tính này không bị mất
  khi merge). Android 13+ dùng `USE_EXACT_ALARM`. **Lưu ý Google Play:**
  `USE_EXACT_ALARM` chỉ được duyệt cho app báo thức/lịch — giữ hay bỏ là quyết
  định sản phẩm; nếu bỏ, phải bỏ `maxSdkVersion` của `SCHEDULE_EXACT_ALARM`.
- `bypassDnd` của channel chỉ có hiệu lực khi app có quyền *Do Not Disturb access*.
  Settings → *Ring during Do Not Disturb* mở màn hình cấp quyền (tuỳ chọn); lần
  sync kế tiếp (khi quay lại app) cập nhật channel. Không cấp thì nhắc nhở vẫn là
  `CATEGORY_ALARM` + âm thanh kênh báo thức, thường vẫn kêu khi DND cho phép báo thức.
- iOS: plugin `react-native-ble-plx` thêm `NSBluetoothAlwaysUsageDescription`;
  `notification.date` của iOS tính bằng **giây** → chuẩn hoá sang ms.

### 6.8 Kiểm thử thêm trên máy thật

1. **Snooze khi app ở nền:** alert hiện → *Remind me in 5 min* → về màn hình chính
   / khoá máy → sau 5 phút phải có notification (cùng tag) và tap mở đúng liều.
2. **Nhắc lại:** để notification chính không trả lời → nhận lại sau 10/20/30 phút,
   không có lần thứ 4. Trả lời trong app → notification biến mất, không nhắc nữa.
3. **Tap notification:** app bị kill → tap notification buổi trưa → alert *Noon*
   mở. App đang chạy ở tab Settings → tap notification → alert mở.
4. **Reboot:** đặt liều = hiện tại + 2 phút, tắt máy qua giờ đó, bật lại **chưa
   mở khoá** → có notification "Missed while the phone was off" (≤ 3 h). Mở khoá:
   không có notification thứ hai. Kiểm logcat không có crash app khi direct boot.
5. **Đổi giờ hệ thống:** chỉnh lùi qua liều đã nhắc → không nhắc lại; chỉnh tới
   qua liều chưa nhắc → nhắc 1 lần.
6. **Quyền:** tắt notifications → Home hiện banner; bật lại trong Settings → quay
   lại app, banner biến mất, không cần bấm gì để arm lại. Tương tự với channel
   "Dose reminders" và *Alarms & reminders*.
7. **Nháp giờ:** sửa giờ rồi *Undo changes* / mất BLE → giờ trên Today và nhắc
   nhở không đổi. Lưu thành công → nhắc theo giờ mới.
8. **Check reminders / test:** báo từng liều + giờ nhắc kế tiếp và trạng thái
   exact alarm; *Send a test reminder* kêu sau ~10 s kể cả khi khoá máy.
