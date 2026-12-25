import bluetooth
import struct
import ujson
import ota

_IRQ_CENTRAL_CONNECT = 1
_IRQ_CENTRAL_DISCONNECT = 2
_IRQ_GATTS_WRITE = 3
_IRQ_MTU_EXCHANGED = 21

# MTU lớn để gửi firmware nhanh hơn (app sẽ xin MTU 247)
_PREFERRED_MTU = 247
_DEFAULT_MTU = 23
_CHAR_BUFFER_SIZE = 512
# Notify chở tối đa MTU - 3 byte. INFO dài hơn buộc app phải ATT long-read,
# có stack/điện thoại từ chối ("Characteristic ... read failed").
_NOTIFY_MAX = _PREFERRED_MTU - 3
# MTU quá nhỏ (chưa đàm phán = 23 -> 20 byte) thì INFO không thể vừa 1 notify:
# chỉ giới hạn theo buffer giá trị (512) và để app dùng read fallback.
_MIN_USEFUL_NOTIFY = 64
# Hàng đợi sự kiện IRQ -> main loop. Quá giới hạn thì bỏ, đánh dấu tràn.
_MAX_EVENTS = 128

EVENT_CONNECT = "c"
EVENT_DISCONNECT = "d"
EVENT_WRITE = "w"
EVENT_OVERFLOW = "o"


def info_limit(mtu):
    """Số byte tối đa của 1 reply INFO với MTU đã đàm phán (None = chưa biết)."""
    if mtu is None:
        return _CHAR_BUFFER_SIZE
    payload = mtu - 3
    if payload < _MIN_USEFUL_NOTIFY:
        return _CHAR_BUFFER_SIZE
    return min(payload, _CHAR_BUFFER_SIZE)


def _fit_info(response, limit=_NOTIFY_MAX):
    """Rút gọn INFO để vừa `limit` byte, giữ nguyên version/state/build/crcs.

    Thứ tự bỏ: last_error/reason (giữ phần cuối traceback) -> bỏ hẳn
    last_error, reason, failed_version. Luôn đo lại số byte đã encode sau mỗi
    lần cắt (chuỗi UTF-8 có thể dài hơn số ký tự)."""
    if len(response) <= limit or response[:2] != bytes([ota.OP_INFO, ota.STATUS_OK]):
        return response
    try:
        info = ujson.loads(response[2:])
    except Exception:
        return response

    def over():
        return 2 + len(ujson.dumps(info).encode()) - limit

    for key in ("last_error", "reason"):
        text = info.get(key) or ""
        while text:
            n = over()
            if n <= 0:
                break
            # Giữ phần cuối traceback: dòng lỗi thật nằm ở cuối
            text = text[n + 3:]
            if text:
                info[key] = "..." + text
            else:
                info.pop(key, None)
    for key in ("last_error", "reason", "failed_version"):
        if over() <= 0:
            break
        info.pop(key, None)
    return bytes(response[:2]) + ujson.dumps(info).encode()


class BLEServer:

    SERVICE_UUID = bluetooth.UUID(
        "12345678-1234-1234-1234-1234567890ab"
    )

    CHARACTERISTIC_UUID = bluetooth.UUID(
        "abcdefab-1234-5678-1234-abcdefabcdef"
    )

    # Characteristic riêng cho OTA (nhị phân), tách khỏi kênh JSON
    OTA_CHARACTERISTIC_UUID = bluetooth.UUID(
        "abcdefab-1234-5678-1234-abcdefab0a7a"
    )

    def __init__(
        self,
        on_message=None,
        on_connect=None,
        on_disconnect=None,
        name="PillAlert",
    ):
        """on_message/on_connect/on_disconnect (nếu có) được gọi NGAY trong
        IRQ BLE -> chỉ nên đặt cờ. App chính không dùng callback mà lấy sự
        kiện bằng take_events() trong main loop (IRQ chỉ xếp hàng bytes)."""

        self.name = name
        self.on_message = on_message
        self.on_connect = on_connect
        self.on_disconnect = on_disconnect

        self.connections = set()
        self.mtus = {}
        self._events = []

        self.ble = bluetooth.BLE()
        self.ble.active(True)

        try:
            self.ble.config(mtu=_PREFERRED_MTU)
        except Exception as err:
            print("MTU config not supported:", err)

        (
            (self.tx_handle, self.ota_handle),
        ) = self.ble.gatts_register_services(
            (
                (
                    self.SERVICE_UUID,
                    (
                        (
                            self.CHARACTERISTIC_UUID,
                            bluetooth.FLAG_READ
                            | bluetooth.FLAG_WRITE
                            | bluetooth.FLAG_NOTIFY,
                        ),
                        (
                            self.OTA_CHARACTERISTIC_UUID,
                            bluetooth.FLAG_READ
                            | bluetooth.FLAG_WRITE
                            | bluetooth.FLAG_NOTIFY,
                        ),
                    ),
                ),
            )
        )

        self.ble.gatts_set_buffer(self.tx_handle, _CHAR_BUFFER_SIZE)
        self.ble.gatts_set_buffer(self.ota_handle, _CHAR_BUFFER_SIZE)

        self.ble.irq(self._irq)

        self._advertise()

        # ota.py cũ (chưa nạp lại qua USB) không có hàm này
        note_ready = getattr(ota, "note_ble_ready", None)
        if note_ready is not None:
            note_ready()

    def _advertise(self):
        try:
            name = self.name

            payload = bytearray()

            payload += struct.pack(
                "BB",
                len(name) + 1,
                0x09,
            )

            payload += name.encode()

            self.ble.gap_advertise(
                100000,
                payload,
            )

            print("Advertising...")
        except Exception as err:
            print("Advertise failed:", err)

    # ---------- Hàng đợi sự kiện (IRQ -> main loop) ----------

    def _push(self, event):
        events = self._events
        if len(events) >= _MAX_EVENTS:
            # Main loop không kịp lấy (bị treo?) -> bỏ, báo tràn để app
            # xoá buffer ghép dở thay vì ghép sai.
            if not events or events[-1][0] != EVENT_OVERFLOW:
                events.append((EVENT_OVERFLOW, None, None))
            return
        events.append(event)

    def take_events(self):
        """Gọi từ main loop: lấy toàn bộ sự kiện đã xếp hàng (list, có thể rỗng).

        Đổi list bằng phép gán: IRQ chen vào giữa vẫn ghi vào list cũ mà ta
        đang giữ tham chiếu, không mất sự kiện."""
        events = self._events
        if not events:
            # Không trả list đang dùng: IRQ chen vào sẽ bị xử lý 2 lần
            return ()
        self._events = []
        return events

    def mac(self):
        """6 byte địa chỉ Bluetooth của board."""
        return self.ble.config("mac")[1]

    def mtu(self, conn_handle):
        return self.mtus.get(conn_handle)

    def notify_data(self, conn_handle, payload):
        """Notify trên characteristic dữ liệu (ACK). Không ghi đè giá trị
        characteristic (đó là chỗ BTstack đặt dữ liệu điện thoại ghi vào).

        Gửi payload + "\\n", chia thành các mẩu <= MTU-3 byte: ACK (~45-60
        byte) không vừa 1 notify khi MTU = 23 (điện thoại xin MTU lớn thất
        bại, hoặc chưa nhận được sự kiện MTU). App ghép các mẩu tới "\\n".
        """
        if conn_handle is None or conn_handle not in self.connections:
            return False
        data = bytes(payload) + b"\n"
        step = (self.mtus.get(conn_handle) or _DEFAULT_MTU) - 3
        try:
            for start in range(0, len(data), step):
                self.ble.gatts_notify(
                    conn_handle, self.tx_handle, data[start:start + step]
                )
            return True
        except Exception as err:
            print("Data notify failed:", err)
            return False

    @staticmethod
    def _call(callback, *args):
        if callback is None:
            return
        try:
            callback(*args)
        except Exception as err:
            print("BLE callback error:", err)

    # ---------- IRQ ----------

    def _handle_ota(self, conn_handle):

        value = self.ble.gatts_read(self.ota_handle)
        response = ota.handle(value)

        if response is None:
            return

        response = _fit_info(response, info_limit(self.mtus.get(conn_handle)))

        # Ghi giá trị (app vẫn đọc lại được nếu MTU nhỏ hơn mong muốn), rồi notify
        self.ble.gatts_write(self.ota_handle, response)

        try:
            self.ble.gatts_notify(conn_handle, self.ota_handle)
        except Exception as err:
            print("OTA notify failed:", err)

    def _irq(self, event, data):
        # Không để exception nào thoát khỏi IRQ: mất advertise = hộp "biến mất"
        try:
            self._irq_inner(event, data)
        except Exception as err:
            print("BLE IRQ error:", event, err)

    def _irq_inner(self, event, data):

        if event == _IRQ_CENTRAL_CONNECT:

            conn_handle = data[0]

            self.connections.add(conn_handle)
            self.mtus.pop(conn_handle, None)

            print("Connected")

            self._push((EVENT_CONNECT, conn_handle, None))
            self._call(self.on_connect)

        elif event == _IRQ_CENTRAL_DISCONNECT:

            conn_handle = data[0]

            try:
                self.connections.discard(conn_handle)
                self.mtus.pop(conn_handle, None)

                print("Disconnected")

                # Mất kết nối giữa chừng -> huỷ phiên OTA dở dang
                try:
                    if ota.is_active():
                        ota.handle(bytes([ota.OP_ABORT]))
                except Exception as err:
                    print("OTA abort failed:", err)

                self._push((EVENT_DISCONNECT, conn_handle, None))
                self._call(self.on_disconnect)
            finally:
                self._advertise()

        elif event == _IRQ_MTU_EXCHANGED:

            conn_handle, mtu = data
            self.mtus[conn_handle] = mtu
            print("MTU:", mtu)

        elif event == _IRQ_GATTS_WRITE:

            conn_handle, value_handle = data[0], data[1]

            if value_handle == self.ota_handle:
                # OTA giữ trong IRQ để mỗi gói DATA được trả lời ngay (latency
                # thấp); việc nặng (CRC file) có feed WDT. Không đụng DS1302.
                self._handle_ota(conn_handle)
                return

            if value_handle != self.tx_handle:
                return

            # Chỉ copy bytes thô vào hàng đợi, không decode/strip/parse ở đây
            value = bytes(self.ble.gatts_read(self.tx_handle))
            self._push((EVENT_WRITE, conn_handle, value))
            self._call(self.on_message, value)
