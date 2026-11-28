import { Dialog } from "./Dialog";

type BluetoothRequiredModalProps = {
  visible: boolean;
  /** "Connect Bluetooth" — navigates to the device list. */
  onConnect: () => void;
  /** "Undo changes" — restores drug quantities to before Edit, exits editing. */
  onRevert: () => void;
  /** Tap-outside / back — hides the popup, keeps editing untouched. */
  onClose: () => void;
};

export function BluetoothRequiredModal({
  visible,
  onConnect,
  onRevert,
  onClose,
}: BluetoothRequiredModalProps) {
  return (
    <Dialog
      visible={visible}
      title="Pillbox not connected"
      body="The plan is saved only after it is sent to the pillbox. Connect the pillbox, or undo the changes."
      primary={{ label: "Connect pillbox", onPress: onConnect }}
      secondary={{ label: "Undo changes", onPress: onRevert }}
      onClose={onClose}
    />
  );
}
